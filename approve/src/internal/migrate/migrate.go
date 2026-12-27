package migrate

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"strconv"
	"strings"
	"time"

	"dootask-approve/internal/config"
	"dootask-approve/internal/model"
	"dootask-approve/internal/repo"
)

// Result summarizes a legacy MySQL -> SQLite migration run.
type Result struct {
	Migrated      bool   `json:"migrated"`
	Reason        string `json:"reason,omitempty"`
	Defs          int    `json:"defs"`
	InstsFinished int    `json:"instsFinished"`
	InstsRunning  int    `json:"instsRunning"`
	Tasks         int    `json:"tasks"`
	Actors        int    `json:"actors"`
	Events        int    `json:"events"`
}

func nowStr() string {
	return time.Now().UTC().Format("2006-01-02 15:04:05")
}

// AlreadyMigrated returns true if sys_settings.migrated_at is set.
func AlreadyMigrated(db *sql.DB) bool {
	val, ok, err := repo.GetSetting(db, repo.SettingMigratedAt)
	return err == nil && ok && val != ""
}

// EnsureMigrated runs one-shot boot migration if unmigrated and legacy MySQL is configured.
// Never panics or blocks startup.
func EnsureMigrated(db *sql.DB, cfg config.Config) {
	if AlreadyMigrated(db) {
		return
	}
	mcfg := ConfigFromAppConfig(cfg)
	if mcfg == nil {
		log.Printf("[approve-migrate] 未配置旧库连接（DB_HOST/DB_DATABASE/DB_USERNAME 缺失），跳过迁移")
		return
	}
	log.Printf("[approve-migrate] 检测到未迁移且配置了旧库，开始数据迁移…")
	src, err := OpenMySQLSource(*mcfg)
	if err != nil {
		log.Printf("[approve-migrate] 连接旧库失败（不阻断启动，可稍后手动重试）：%v", err)
		return
	}
	defer func() { _ = src.Close() }()
	res, err := RunMigration(src, db, false)
	if err != nil {
		log.Printf("[approve-migrate] 迁移失败（不阻断启动，可稍后手动重试）：%v", err)
		return
	}
	b, _ := json.Marshal(res)
	log.Printf("[approve-migrate] 迁移完成：%s", string(b))
}

type instBundle struct {
	inst          LegacyProcInst
	execution     *LegacyExecution
	tasks         []LegacyTask
	identitylinks []LegacyIdentitylink
}

// RunMigration reads from source and writes everything atomically into SQLite in a single transaction.
func RunMigration(source LegacySource, db *sql.DB, force bool) (Result, error) {
	if !force && AlreadyMigrated(db) {
		return Result{Migrated: false, Reason: "already-migrated"}, nil
	}

	procdefs, err := source.Procdefs()
	if err != nil {
		return Result{}, fmt.Errorf("read procdefs: %w", err)
	}
	insts, err := source.ProcInsts()
	if err != nil {
		return Result{}, fmt.Errorf("read proc_insts: %w", err)
	}

	bundles := make([]instBundle, 0, len(insts))
	for _, inst := range insts {
		execRow, _ := source.ExecutionByInst(inst.ID)
		tasks, _ := source.TasksByInst(inst.ID)
		ils, _ := source.IdentitylinksByInst(inst.ID)
		bundles = append(bundles, instBundle{
			inst:          inst,
			execution:     execRow,
			tasks:         tasks,
			identitylinks: ils,
		})
	}

	res := Result{Migrated: true}

	tx, err := db.Begin()
	if err != nil {
		return Result{}, err
	}
	defer func() { _ = tx.Rollback() }()

	type defRef struct {
		newID   int64
		version int64
	}
	defIDMap := make(map[int64]defRef)
	defByName := make(map[string]defRef)

	preexisting := make(map[string]defRef)
	existingRows, err := tx.Query("SELECT id, name, version FROM proc_def")
	if err != nil {
		return Result{}, err
	}
	for existingRows.Next() {
		var id, ver int64
		var name string
		if err := existingRows.Scan(&id, &name, &ver); err != nil {
			existingRows.Close()
			return Result{}, err
		}
		nm := strings.TrimSpace(name)
		if nm != "" {
			if prev, ok := preexisting[nm]; !ok || ver > prev.version {
				preexisting[nm] = defRef{newID: id, version: ver}
			}
		}
	}
	existingRows.Close()

	for _, pd := range procdefs {
		nm := strings.TrimSpace(pd.Name)
		var ref defRef
		if reuse, ok := preexisting[nm]; nm != "" && ok {
			ref = reuse
		} else {
			flow := ConvertResourceToFlow(pd.Resource)
			cat, schema := InferCategoryAndSchema(pd.Name)
			schemaJSON, _ := json.Marshal(schema)
			flowJSON := "{}"
			if flow != nil {
				if b, err := json.Marshal(flow); err == nil {
					flowJSON = string(b)
				}
			}
			ver := pd.Version
			if ver <= 0 {
				ver = 1
			}
			createdBy, _ := strconv.ParseInt(strings.TrimSpace(pd.UserID), 10, 64)
			createdAt := pd.CreatedTime
			if createdAt == "" {
				createdAt = pd.DeployTime
			}
			if createdAt == "" {
				createdAt = nowStr()
			}
			r, err := tx.Exec(
				`INSERT INTO proc_def (name, category, icon, form_schema, flow_nodes, start_scope, version, status, sort_order, created_by, created_at)
				 VALUES (?, ?, NULL, ?, ?, NULL, ?, 'enabled', ?, ?, ?)`,
				pd.Name, cat, string(schemaJSON), flowJSON, ver, pd.ID, createdBy, createdAt,
			)
			if err != nil {
				return Result{}, err
			}
			newID, _ := r.LastInsertId()
			ref = defRef{newID: newID, version: ver}
			res.Defs++
		}
		defIDMap[pd.ID] = ref
		if nm != "" {
			if prev, ok := defByName[nm]; !ok || ref.version > prev.version {
				defByName[nm] = ref
			}
		}
	}

	var placeholderDefID int64
	ensurePlaceholderDef := func() (int64, error) {
		if placeholderDefID > 0 {
			return placeholderDefID, nil
		}
		r, err := tx.Exec(
			`INSERT INTO proc_def (name, category, icon, form_schema, flow_nodes, start_scope, version, status, sort_order, created_by, created_at)
			 VALUES ('（历史）未知模板', 'custom', NULL, '[]', '{}', NULL, 1, 'enabled', 9999, 0, ?)`,
			nowStr(),
		)
		if err != nil {
			return 0, err
		}
		placeholderDefID, _ = r.LastInsertId()
		return placeholderDefID, nil
	}

	for _, b := range bundles {
		inst := b.inst
		ref, ok := defIDMap[inst.ProcDefID]
		if !ok {
			ref, ok = defByName[strings.TrimSpace(inst.ProcDefName)]
		}
		defID := ref.newID
		defVer := ref.version
		if !ok {
			var err error
			defID, err = ensurePlaceholderDef()
			if err != nil {
				return Result{}, err
			}
			defVer = 1
		}

		finished := IsFinishedState(inst.State, inst.IsFinished)
		status := StateToStatus(inst.State)
		var seq []model.NodeInfo
		if b.execution != nil {
			seq = ConvertNodeInfos(b.execution.NodeInfos)
		} else {
			seq = []model.NodeInfo{}
		}

		var activeTask *LegacyTask
		for i := range b.tasks {
			if !b.tasks[i].IsFinished {
				activeTask = &b.tasks[i]
				break
			}
		}
		var curIdx int
		if finished {
			curIdx = len(seq)
		} else if activeTask != nil {
			curIdx = StepToSeqIdx(activeTask.Step)
		}

		var curNode *string
		if curIdx >= 0 && curIdx < len(seq) {
			v := seq[curIdx].NodeID
			curNode = &v
		} else if inst.NodeID != "" {
			v := inst.NodeID
			curNode = &v
		}

		title := inst.Title
		if title == "" {
			title = inst.ProcDefName
		}
		if title == "" {
			title = fmt.Sprintf("实例#%d", inst.ID)
		}
		fdJSON, _ := json.Marshal(VarToFormData(inst.Var))
		seqJSON, _ := json.Marshal(seq)
		initiatorID, _ := strconv.ParseInt(strings.TrimSpace(inst.StartUserID), 10, 64)
		var deptID *int64
		if inst.DepartmentID != 0 {
			v := inst.DepartmentID
			deptID = &v
		}
		createdAt := inst.StartTime
		if createdAt == "" {
			createdAt = nowStr()
		}
		updatedAt := inst.EndTime
		if updatedAt == "" {
			updatedAt = createdAt
		}
		var finishedAt *string
		if finished && inst.EndTime != "" {
			v := inst.EndTime
			finishedAt = &v
		}

		r, err := tx.Exec(
			`INSERT INTO proc_inst
			 (def_id, def_version, title, form_data, initiator_id, dept_id, status, state, node_sequence, cur_node_seq_idx, cur_node_id, created_at, updated_at, finished_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			defID, defVer, title, string(fdJSON), initiatorID, deptID, status,
			inst.State, string(seqJSON), curIdx, curNode, createdAt, updatedAt, finishedAt,
		)
		if err != nil {
			return Result{}, err
		}
		newInstID, _ := r.LastInsertId()
		if finished {
			res.InstsFinished++
		} else {
			res.InstsRunning++
		}

		if _, err := tx.Exec(
			"INSERT INTO proc_event (inst_id, task_id, actor_id, action, remark, created_at) VALUES (?, NULL, ?, 'submit', NULL, ?)",
			newInstID, initiatorID, createdAt,
		); err != nil {
			return Result{}, err
		}

		for _, t := range b.tasks {
			seqIdx := StepToSeqIdx(t.Step)
			if seqIdx == 0 {
				continue
			}
			total := t.MemberCount
			if total <= 0 {
				total = 1
			}
			pending := t.UnCompleteNum
			if t.IsFinished {
				pending = 0
			} else if pending < 0 {
				pending = 0
			}
			agree := t.AgreeNum
			if agree < 0 {
				agree = 0
			}
			nodeID := t.NodeID
			var nodeName *string
			if seqIdx >= 0 && seqIdx < len(seq) {
				if nodeID == "" {
					nodeID = seq[seqIdx].NodeID
				}
				if seq[seqIdx].Name != "" {
					v := seq[seqIdx].Name
					nodeName = &v
				}
			}
			var assigneeID *int64
			if aid, err := strconv.ParseInt(strings.TrimSpace(t.Assignee), 10, 64); err == nil && aid != 0 {
				assigneeID = &aid
			}
			isFinInt := 0
			tState := "pending"
			if t.IsFinished {
				isFinInt = 1
				if inst.State == 3 {
					tState = "rejected"
				} else {
					tState = "approved"
				}
			}
			tCreated := t.CreateTime
			if tCreated == "" {
				tCreated = createdAt
			}
			if _, err := tx.Exec(
				`INSERT INTO proc_task
				 (inst_id, node_id, node_seq_idx, node_name, approve_mode, assignee_id, total_approvers, pending_count, agree_count, is_finished, state, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				newInstID, nodeID, seqIdx, nodeName, ActTypeToMode(t.ActType), assigneeID,
				total, pending, agree, isFinInt, tState, tCreated,
			); err != nil {
				return Result{}, err
			}
			res.Tasks++
		}

		for _, il := range b.identitylinks {
			role, action, isSys := IdentityToActor(il)
			uid, _ := strconv.ParseInt(strings.TrimSpace(il.UserID), 10, 64)
			var comment *string
			if il.Comment != "" {
				v := il.Comment
				comment = &v
			}
			if _, err := tx.Exec(
				`INSERT INTO proc_actor (inst_id, task_id, node_seq_idx, userid, role, action, comment, is_system, created_at)
				 VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
				newInstID, StepToSeqIdx(il.Step), uid, role, action, comment, isSys, createdAt,
			); err != nil {
				return Result{}, err
			}
			res.Actors++

			evAction := IdentityToEventAction(il.State)
			if evAction != "" && len(ParseIDs(il.UserID)) > 0 {
				evAt := inst.EndTime
				if evAt == "" {
					evAt = createdAt
				}
				if _, err := tx.Exec(
					"INSERT INTO proc_event (inst_id, task_id, actor_id, action, remark, created_at) VALUES (?, NULL, ?, ?, ?, ?)",
					newInstID, uid, evAction, comment, evAt,
				); err != nil {
					return Result{}, err
				}
				res.Events++
			}
		}
	}

	res.Events += res.InstsFinished + res.InstsRunning

	if _, err := tx.Exec(
		`INSERT INTO sys_settings (key, value) VALUES (?, ?)
		 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
		repo.SettingMigratedAt, nowStr(),
	); err != nil {
		return Result{}, err
	}

	if err := tx.Commit(); err != nil {
		return Result{}, err
	}
	return res, nil
}
