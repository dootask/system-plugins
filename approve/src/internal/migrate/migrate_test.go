package migrate

import (
	"path/filepath"
	"testing"

	"dootask-approve/internal/db"
	"dootask-approve/internal/engine"
	"dootask-approve/internal/model"
	"dootask-approve/internal/repo"
)

type fakeLegacySource struct {
	defs   []LegacyProcdef
	insts  []LegacyProcInst
	execs  map[int64]*LegacyExecution
	tasks  map[int64][]LegacyTask
	ilinks map[int64][]LegacyIdentitylink
}

func (f *fakeLegacySource) Procdefs() ([]LegacyProcdef, error)              { return f.defs, nil }
func (f *fakeLegacySource) ProcInsts() ([]LegacyProcInst, error)            { return f.insts, nil }
func (f *fakeLegacySource) ExecutionByInst(id int64) (*LegacyExecution, error) { return f.execs[id], nil }
func (f *fakeLegacySource) TasksByInst(id int64) ([]LegacyTask, error)      { return f.tasks[id], nil }
func (f *fakeLegacySource) IdentitylinksByInst(id int64) ([]LegacyIdentitylink, error) {
	return f.ilinks[id], nil
}
func (f *fakeLegacySource) Close() error { return nil }

func TestRunMigrationAndContinueRunningInstance(t *testing.T) {
	mgr, err := db.Open(filepath.Join(t.TempDir(), "mig.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer mgr.Close()

	src := &fakeLegacySource{
		defs: []LegacyProcdef{
			{
				ID:      10,
				Name:    "请假申请",
				Version: 2,
				UserID:  "1",
				Resource: `{"type":"start","nodeId":"sid-start","childNode":{"type":"approver","nodeId":"n1","settype":1,"examineMode":2,"nodeUserList":[{"targetId":"20"}]}}`,
			},
		},
		insts: []LegacyProcInst{
			{
				ID:          100,
				ProcDefID:   10,
				ProcDefName: "请假申请",
				Title:       "小明请年假",
				StartUserID: "5",
				State:       1, // running
				IsFinished:  false,
				Var:         `{"type":"年假","startTime":"2026-01-01","endTime":"2026-01-02","description":"休假"}`,
				StartTime:   "2026-01-01 09:00:00",
			},
			{
				ID:          101,
				ProcDefID:   999, // old version ID missing, falls back to name
				ProcDefName: "请假申请",
				Title:       "小红历史请假",
				StartUserID: "6",
				State:       2, // approved
				IsFinished:  true,
				Var:         `{"type":"事假"}`,
				StartTime:   "2025-12-01 09:00:00",
				EndTime:     "2025-12-01 10:00:00",
			},
		},
		execs: map[int64]*LegacyExecution{
			100: {
				ID:         1,
				ProcInstID: 100,
				NodeInfos:  `[{"nodeId":"0","type":"starter","aproverId":"5"},{"nodeId":"n1","type":"approver","aproverId":"20","memberCount":1,"actType":"or"},{"nodeId":"end","type":"","aproverType":"end"}]`,
			},
		},
		tasks: map[int64][]LegacyTask{
			100: {
				{ID: 1, NodeID: "0", Step: 0, ProcInstID: 100, IsFinished: true},
				{ID: 2, NodeID: "n1", Step: 1, ProcInstID: 100, Assignee: "20", MemberCount: 1, UnCompleteNum: 1, AgreeNum: 0, ActType: "or", IsFinished: false},
			},
		},
		ilinks: map[int64][]LegacyIdentitylink{
			100: {
				{ID: 1, Type: "candidate", UserID: "20", Step: 1, ProcInstID: 100, State: 0},
			},
			101: {
				{ID: 2, Type: "candidate", UserID: "20", Step: 1, ProcInstID: 101, State: 1, Comment: "同意"},
			},
		},
	}

	res, err := RunMigration(src, mgr.DB(), false)
	if err != nil {
		t.Fatalf("RunMigration: %v", err)
	}
	if !res.Migrated || res.Defs != 1 || res.InstsRunning != 1 || res.InstsFinished != 1 || res.Tasks != 1 {
		t.Fatalf("unexpected migration result: %+v", res)
	}

	// Second call must be idempotent.
	res2, err := RunMigration(src, mgr.DB(), false)
	if err != nil {
		t.Fatalf("second RunMigration: %v", err)
	}
	if res2.Migrated || res2.Reason != "already-migrated" {
		t.Fatalf("expected already-migrated, got %+v", res2)
	}

	// Verify running instance migrated cleanly and actor link works for continuation.
	insts, _ := repo.ListInstsByInitiator(mgr.DB(), 5, "")
	if len(insts) != 1 || insts[0].Status != "running" || insts[0].CurNodeSeqIdx != 1 {
		t.Fatalf("unexpected migrated running inst: %+v", insts)
	}
	task, _ := repo.GetActiveTask(mgr.DB(), insts[0].ID)
	if task == nil || task.NodeID != "n1" {
		t.Fatalf("expected active task n1, got %+v", task)
	}
	// Bind actor task_id if needed & approve via new Go engine
	if _, err := mgr.DB().Exec("UPDATE proc_actor SET task_id = ? WHERE inst_id = ? AND node_seq_idx = 1", task.ID, insts[0].ID); err != nil {
		t.Fatalf("bind actor task_id: %v", err)
	}
	eng := engine.New(mgr.DB(), engine.Deps{})
	if err := eng.Act(insts[0].ID, 20, "approve", engine.ActOptions{Comment: "继续审批通过", HasComment: true}); err != nil {
		t.Fatalf("continue migrated instance: %v", err)
	}
	after, _ := repo.GetInst(mgr.DB(), insts[0].ID)
	if after.Status != "approved" || after.State != model.InstStateApproved {
		t.Fatalf("expected migrated inst approved after continuation, got %+v", after)
	}
}
