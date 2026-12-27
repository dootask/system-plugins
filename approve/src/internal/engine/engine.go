package engine

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"dootask-approve/internal/model"
	"dootask-approve/internal/repo"
)

// Starter represents the initiator context when starting an approval.
type Starter struct {
	UserID int64
	DeptID *int64
}

// ActOptions holds optional parameters for task actions.
type ActOptions struct {
	Comment     string
	HasComment  bool
	Attachments []model.CommentImage
	TransferTo  int64
	AddsignTo   []int64
	ReturnTo    string
}

// Engine executes approval state-machine transitions atomically inside SQLite transactions.
type Engine struct {
	db   *sql.DB
	deps Deps
}

// New creates an Engine operating on db with optional leader/role resolvers.
func New(db *sql.DB, deps Deps) *Engine {
	return &Engine{db: db, deps: deps}
}

func nowStr() string {
	return time.Now().UTC().Format("2006-01-02 15:04:05")
}

func dueAtStr(hours float64) string {
	d := time.Duration(hours * float64(time.Hour))
	return time.Now().UTC().Add(d).Format("2006-01-02 15:04:05")
}

func normalizeTitle(v any) string {
	s, ok := v.(string)
	if !ok {
		return ""
	}
	s = strings.TrimSpace(s)
	runes := []rune(s)
	if len(runes) > 200 {
		s = string(runes[:200])
	}
	return s
}

func parseSeq(raw string) []model.NodeInfo {
	if raw == "" {
		return []model.NodeInfo{}
	}
	var seq []model.NodeInfo
	if err := json.Unmarshal([]byte(raw), &seq); err != nil || seq == nil {
		return []model.NodeInfo{}
	}
	for i := range seq {
		if seq[i].ApproverIDs == nil {
			seq[i].ApproverIDs = []int64{}
		}
	}
	return seq
}

func strPtr(s string) *string {
	return &s
}

func commentPtr(opts ActOptions) *string {
	if !opts.HasComment && opts.Comment == "" {
		return nil
	}
	s := opts.Comment
	return &s
}

// Start expands flow_nodes into linear NodeInfo[], creates proc_inst, and advances to the first real pending node.
func (e *Engine) Start(defID int64, formData map[string]any, starter Starter, title string) (int64, error) {
	tx, err := e.db.Begin()
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()

	def, err := repo.GetDef(tx, defID)
	if err != nil {
		return 0, err
	}
	if def == nil {
		return 0, NewError("engine.defMissing", map[string]any{"id": defID})
	}
	if def.Status != "enabled" {
		return 0, NewError("engine.defDisabled")
	}

	var root model.FlowNode
	if def.FlowNodes != "" {
		if err := json.Unmarshal([]byte(def.FlowNodes), &root); err != nil {
			return 0, NewError("engine.flow.invalid")
		}
	}
	if formData == nil {
		formData = map[string]any{}
	}
	seq, err := ExpandFlow(&root, ExpandContext{
		StarterID:     starter.UserID,
		FormData:      formData,
		ResolveLeader: e.deps.ResolveLeader,
		ResolveRole:   e.deps.ResolveRole,
	})
	if err != nil {
		return 0, err
	}

	resolvedTitle := normalizeTitle(title)
	if resolvedTitle == "" {
		resolvedTitle = normalizeTitle(formData["title"])
	}
	if resolvedTitle == "" {
		resolvedTitle = def.Name
	}

	fdJSON, _ := json.Marshal(formData)
	seqJSON, _ := json.Marshal(seq)
	var firstNodeID *string
	if len(seq) > 0 {
		v := seq[0].NodeID
		firstNodeID = &v
	}

	inst, err := repo.CreateInst(tx, repo.ProcInstInput{
		DefID:         def.ID,
		DefVersion:    def.Version,
		Title:         resolvedTitle,
		FormData:      string(fdJSON),
		InitiatorID:   starter.UserID,
		DeptID:        starter.DeptID,
		Status:        "running",
		State:         model.InstStateRunning,
		NodeSequence:  string(seqJSON),
		CurNodeSeqIdx: 0,
		CurNodeID:     firstNodeID,
	})
	if err != nil {
		return 0, err
	}

	if _, err := repo.AddEvent(tx, repo.ProcEventInput{
		InstID:  inst.ID,
		ActorID: starter.UserID,
		Action:  "submit",
	}); err != nil {
		return 0, err
	}
	if _, err := repo.CreateActor(tx, repo.ProcActorInput{
		InstID:     inst.ID,
		NodeSeqIdx: 0,
		UserID:     starter.UserID,
		Role:       "approver",
		Action:     "approved",
		IsSystem:   1,
	}); err != nil {
		return 0, err
	}

	if err := e.settleFrom(tx, inst, seq, 1); err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return inst.ID, nil
}

// Act handles approve / reject / return / withdraw / transfer / addsign atomically.
func (e *Engine) Act(instID, actorID int64, action string, opts ActOptions) error {
	tx, err := e.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	row, err := repo.GetInst(tx, instID)
	if err != nil {
		return err
	}
	if row == nil {
		return NewError("engine.instNotFound")
	}
	if row.State != model.InstStatePending && row.State != model.InstStateRunning {
		return NewError("engine.instFinished")
	}

	seq := parseSeq(row.NodeSequence)
	task, err := repo.GetActiveTask(tx, instID)
	if err != nil {
		return err
	}

	switch action {
	case "approve":
		err = e.doApprove(tx, row, seq, task, actorID, opts)
	case "reject":
		err = e.doReject(tx, row, task, actorID, opts)
	case "return":
		err = e.doReturn(tx, row, seq, task, actorID, opts)
	case "withdraw":
		err = e.doWithdraw(tx, row, task, actorID, opts)
	case "transfer":
		err = e.doTransfer(tx, row, task, actorID, opts)
	case "addsign":
		err = e.doAddsign(tx, row, task, actorID, opts)
	default:
		return NewError("engine.badAction", map[string]any{"action": action})
	}
	if err != nil {
		return err
	}
	return tx.Commit()
}

// Void lets an admin void a running or approved instance with a mandatory reason.
func (e *Engine) Void(instID, by int64, reason string) error {
	tx, err := e.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	row, err := repo.GetInst(tx, instID)
	if err != nil {
		return err
	}
	if row == nil {
		return NewError("engine.instNotFound")
	}
	canVoidRunning := row.Status == "running" && (row.State == model.InstStatePending || row.State == model.InstStateRunning)
	canVoidApproved := row.Status == "approved" && row.State == model.InstStateApproved
	if !canVoidRunning && !canVoidApproved {
		return NewError("engine.voidUnfinishedOnly")
	}
	remark := strings.TrimSpace(reason)
	if remark == "" || utf8.RuneCountInString(remark) > 1000 {
		return NewError("engine.voidReasonRequired")
	}

	tasks, err := repo.ListTasksByInst(tx, instID)
	if err != nil {
		return err
	}
	for _, t := range tasks {
		if t.IsFinished == 0 {
			if err := repo.FinishTask(tx, t.ID, "voided", &remark); err != nil {
				return err
			}
		}
	}

	actors, err := repo.ListActorsByInst(tx, instID)
	if err != nil {
		return err
	}
	for _, a := range actors {
		if a.Action == "pending" && (a.Role == "approver" || a.Role == "addsign") {
			if err := repo.SetActorAction(tx, a.ID, "voided", nil); err != nil {
				return err
			}
		}
	}

	st := "voided"
	state := model.InstStateVoided
	fin := nowStr()
	if _, err := repo.UpdateInst(tx, instID, repo.ProcInstPatch{
		Status:        &st,
		State:         &state,
		FinishedAtSet: true,
		FinishedAt:    &fin,
	}); err != nil {
		return err
	}
	if _, err := repo.AddEvent(tx, repo.ProcEventInput{
		InstID:  instID,
		ActorID: by,
		Action:  "void",
		Remark:  &remark,
	}); err != nil {
		return err
	}
	return tx.Commit()
}

// Archive transitions an approved instance to archived status.
func (e *Engine) Archive(instID, by int64) error {
	tx, err := e.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	row, err := repo.GetInst(tx, instID)
	if err != nil {
		return err
	}
	if row == nil {
		return NewError("engine.instNotFound")
	}
	if row.State != model.InstStateApproved {
		return NewError("engine.archiveApprovedOnly")
	}
	st := "archived"
	if _, err := repo.UpdateInst(tx, instID, repo.ProcInstPatch{Status: &st}); err != nil {
		return err
	}
	if _, err := repo.AddEvent(tx, repo.ProcEventInput{
		InstID:  instID,
		ActorID: by,
		Action:  "archive",
	}); err != nil {
		return err
	}
	return tx.Commit()
}

// Resubmit re-expands the flow after return/withdraw and resumes from node index 1.
func (e *Engine) Resubmit(instID int64, formData map[string]any, title string) error {
	tx, err := e.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	row, err := repo.GetInst(tx, instID)
	if err != nil {
		return err
	}
	if row == nil {
		return NewError("engine.instNotFound")
	}
	if row.State != model.InstStatePending && row.State != model.InstStateWithdrawn {
		return NewError("engine.resubmitReturnedOnly")
	}
	def, err := repo.GetDef(tx, row.DefID)
	if err != nil {
		return err
	}
	if def == nil {
		return NewError("engine.defNotFound")
	}

	fd := formData
	if fd == nil {
		fd = map[string]any{}
		if row.FormData != "" {
			_ = json.Unmarshal([]byte(row.FormData), &fd)
		}
	}
	var root model.FlowNode
	if def.FlowNodes != "" {
		if err := json.Unmarshal([]byte(def.FlowNodes), &root); err != nil {
			return NewError("engine.flow.invalid")
		}
	}
	seq, err := ExpandFlow(&root, ExpandContext{
		StarterID:     row.InitiatorID,
		FormData:      fd,
		ResolveLeader: e.deps.ResolveLeader,
		ResolveRole:   e.deps.ResolveRole,
	})
	if err != nil {
		return err
	}

	fdJSON, _ := json.Marshal(fd)
	seqJSON, _ := json.Marshal(seq)
	fdStr := string(fdJSON)
	seqStr := string(seqJSON)
	zero := 0
	var firstNodeID *string
	if len(seq) > 0 {
		v := seq[0].NodeID
		firstNodeID = &v
	}
	state := model.InstStateRunning
	status := "running"
	patch := repo.ProcInstPatch{
		FormData:      &fdStr,
		NodeSequence:  &seqStr,
		CurNodeSeqIdx: &zero,
		CurNodeIDSet:  true,
		CurNodeID:     firstNodeID,
		State:         &state,
		Status:        &status,
		FinishedAtSet: true,
		FinishedAt:    nil,
	}
	if nt := normalizeTitle(title); nt != "" {
		patch.Title = &nt
	}
	fresh, err := repo.UpdateInst(tx, instID, patch)
	if err != nil {
		return err
	}

	remark := "退回后重新提交"
	if row.State == model.InstStateWithdrawn {
		remark = "撤回后重新提交"
	}
	if _, err := repo.AddEvent(tx, repo.ProcEventInput{
		InstID:  instID,
		ActorID: row.InitiatorID,
		Action:  "submit",
		Remark:  &remark,
	}); err != nil {
		return err
	}

	if err := e.settleFrom(tx, fresh, seq, 1); err != nil {
		return err
	}
	return tx.Commit()
}

// ───────────────────────── internal action handlers ─────────────────────────

func (e *Engine) requirePendingActor(tx repo.DBTX, taskID, actorID int64) (*model.ProcActorRow, error) {
	pending, err := repo.ListPendingByTask(tx, taskID)
	if err != nil {
		return nil, err
	}
	for i := range pending {
		if pending[i].UserID == actorID {
			return &pending[i], nil
		}
	}
	return nil, NewError("engine.notPending")
}

func closePendingActorsAsSkipped(tx repo.DBTX, taskID int64) error {
	pending, err := repo.ListPendingByTask(tx, taskID)
	if err != nil {
		return err
	}
	for _, a := range pending {
		if err := repo.SetActorAction(tx, a.ID, "skipped", nil); err != nil {
			return err
		}
	}
	return nil
}

func (e *Engine) doApprove(tx repo.DBTX, row *model.ProcInstRow, seq []model.NodeInfo, task *model.ProcTaskRow, actorID int64, opts ActOptions) error {
	if task == nil {
		return NewError("engine.noActiveTask")
	}
	actor, err := e.requirePendingActor(tx, task.ID, actorID)
	if err != nil {
		return err
	}
	mode := task.ApproveMode
	if task.NodeSeqIdx >= 0 && task.NodeSeqIdx < len(seq) && seq[task.NodeSeqIdx].ApproveMode != "" {
		mode = seq[task.NodeSeqIdx].ApproveMode
	}
	hasAddsign, err := repo.TaskHasAddsign(tx, task.ID)
	if err != nil {
		return err
	}

	cPtr := commentPtr(opts)
	if err := repo.SetActorAction(tx, actor.ID, "approved", cPtr); err != nil {
		return err
	}
	if _, err := repo.AddEvent(tx, repo.ProcEventInput{
		InstID:      row.ID,
		TaskID:      &task.ID,
		ActorID:     actorID,
		Action:      "approve",
		Remark:      cPtr,
		Attachments: opts.Attachments,
	}); err != nil {
		return err
	}

	updated, err := repo.RecordAgree(tx, task.ID)
	if err != nil {
		return err
	}
	// Pure or-sign completes on first approval; however if runtime addsign actors were added
	// to this task, all pending approvers (original + addsign) must approve via pending_count decrement.
	if mode == "or" && !hasAddsign && updated.PendingCount > 0 {
		if _, err := tx.Exec("UPDATE proc_task SET pending_count = 0 WHERE id = ?", task.ID); err != nil {
			return err
		}
		updated, err = repo.GetTask(tx, task.ID)
		if err != nil {
			return err
		}
	}

	if !NodeFinished(updated.PendingCount, false) {
		if mode == "sequence" {
			return e.activateNextSequential(tx, row.ID, task, seq)
		}
		return nil
	}

	// Close any remaining pending actors (e.g. non-acting peers on an or-sign node) as skipped.
	if err := closePendingActorsAsSkipped(tx, task.ID); err != nil {
		return err
	}
	if err := repo.FinishTask(tx, task.ID, "approved", cPtr); err != nil {
		return err
	}
	return e.settleFrom(tx, row, seq, task.NodeSeqIdx+1)
}

func (e *Engine) doReject(tx repo.DBTX, row *model.ProcInstRow, task *model.ProcTaskRow, actorID int64, opts ActOptions) error {
	if task == nil {
		return NewError("engine.noActiveTask")
	}
	actor, err := e.requirePendingActor(tx, task.ID, actorID)
	if err != nil {
		return err
	}
	cPtr := commentPtr(opts)
	if err := repo.SetActorAction(tx, actor.ID, "rejected", cPtr); err != nil {
		return err
	}
	if err := closePendingActorsAsSkipped(tx, task.ID); err != nil {
		return err
	}
	if err := repo.FinishTask(tx, task.ID, "rejected", cPtr); err != nil {
		return err
	}
	if _, err := repo.AddEvent(tx, repo.ProcEventInput{
		InstID:      row.ID,
		TaskID:      &task.ID,
		ActorID:     actorID,
		Action:      "reject",
		Remark:      cPtr,
		Attachments: opts.Attachments,
	}); err != nil {
		return err
	}
	state := model.InstStateRejected
	status := "rejected"
	fin := nowStr()
	_, err = repo.UpdateInst(tx, row.ID, repo.ProcInstPatch{
		State:         &state,
		Status:        &status,
		FinishedAtSet: true,
		FinishedAt:    &fin,
	})
	return err
}

func (e *Engine) doReturn(tx repo.DBTX, row *model.ProcInstRow, seq []model.NodeInfo, task *model.ProcTaskRow, actorID int64, opts ActOptions) error {
	if task == nil {
		return NewError("engine.noActiveTask")
	}
	actor, err := e.requirePendingActor(tx, task.ID, actorID)
	if err != nil {
		return err
	}

	target := strings.TrimSpace(opts.ReturnTo)
	targetIdx := -1
	if target != "" && target != "start" && target != "initiator" {
		for i := 0; i < task.NodeSeqIdx && i < len(seq); i++ {
			n := seq[i]
			if n.NodeID == target && n.Type == "approver" && !n.IsSystem && len(n.ApproverIDs) > 0 {
				targetIdx = i
				break
			}
		}
		if targetIdx < 0 {
			return NewError("engine.returnInvalidTarget", map[string]any{"target": target})
		}
	}

	cPtr := commentPtr(opts)
	if err := repo.SetActorAction(tx, actor.ID, "returned", cPtr); err != nil {
		return err
	}
	if err := closePendingActorsAsSkipped(tx, task.ID); err != nil {
		return err
	}
	if err := repo.FinishTask(tx, task.ID, "rejected", cPtr); err != nil {
		return err
	}
	if _, err := repo.AddEvent(tx, repo.ProcEventInput{
		InstID:      row.ID,
		TaskID:      &task.ID,
		ActorID:     actorID,
		Action:      "return",
		Remark:      cPtr,
		Attachments: opts.Attachments,
	}); err != nil {
		return err
	}

	if targetIdx >= 0 {
		// Return to specified predecessor approver node: reopen it with fresh task & pending actors.
		return e.openNode(tx, row, seq, targetIdx)
	}

	state := model.InstStatePending
	status := "running"
	zero := 0
	var firstID *string
	if len(seq) > 0 {
		v := seq[0].NodeID
		firstID = &v
	}
	_, err = repo.UpdateInst(tx, row.ID, repo.ProcInstPatch{
		State:         &state,
		Status:        &status,
		CurNodeSeqIdx: &zero,
		CurNodeIDSet:  true,
		CurNodeID:     firstID,
	})
	return err
}

func (e *Engine) doWithdraw(tx repo.DBTX, row *model.ProcInstRow, task *model.ProcTaskRow, actorID int64, opts ActOptions) error {
	if actorID != row.InitiatorID {
		return NewError("engine.withdrawOwnOnly")
	}
	if row.CurNodeSeqIdx == 0 {
		return NewError("engine.withdrawAtStart")
	}
	if task != nil {
		if task.IsFinished != 0 {
			return NewError("engine.withdrawFinished")
		}
		if task.PendingCount != task.TotalApprovers {
			return NewError("engine.withdrawActed")
		}
		if err := repo.FinishTask(tx, task.ID, "skipped", nil); err != nil {
			return err
		}
		pending, err := repo.ListPendingByTask(tx, task.ID)
		if err != nil {
			return err
		}
		for _, a := range pending {
			if err := repo.SetActorAction(tx, a.ID, "withdrawn", nil); err != nil {
				return err
			}
		}
	}
	if _, err := repo.AddEvent(tx, repo.ProcEventInput{
		InstID:      row.ID,
		ActorID:     actorID,
		Action:      "withdraw",
		Remark:      commentPtr(opts),
		Attachments: opts.Attachments,
	}); err != nil {
		return err
	}
	state := model.InstStateWithdrawn
	status := "withdrawn"
	fin := nowStr()
	_, err := repo.UpdateInst(tx, row.ID, repo.ProcInstPatch{
		State:         &state,
		Status:        &status,
		FinishedAtSet: true,
		FinishedAt:    &fin,
	})
	return err
}

func (e *Engine) doTransfer(tx repo.DBTX, row *model.ProcInstRow, task *model.ProcTaskRow, actorID int64, opts ActOptions) error {
	if task == nil {
		return NewError("engine.noActiveTask")
	}
	if opts.TransferTo <= 0 {
		return NewError("engine.transferNeedTarget")
	}
	actor, err := e.requirePendingActor(tx, task.ID, actorID)
	if err != nil {
		return err
	}
	trimmedComment := strings.TrimSpace(opts.Comment)
	actorMsg := fmt.Sprintf("转交给 %d", opts.TransferTo)
	eventRem := strconv.FormatInt(opts.TransferTo, 10)
	if trimmedComment != "" {
		actorMsg = fmt.Sprintf("转交给 %d：%s", opts.TransferTo, trimmedComment)
		eventRem = actorMsg
	}
	if err := repo.SetActorAction(tx, actor.ID, "transferred", &actorMsg); err != nil {
		return err
	}
	if _, err := repo.CreateActor(tx, repo.ProcActorInput{
		InstID:     row.ID,
		TaskID:     &task.ID,
		NodeSeqIdx: task.NodeSeqIdx,
		UserID:     opts.TransferTo,
		Role:       "approver",
		Action:     "pending",
	}); err != nil {
		return err
	}
	_, err = repo.AddEvent(tx, repo.ProcEventInput{
		InstID:      row.ID,
		TaskID:      &task.ID,
		ActorID:     actorID,
		Action:      "transfer",
		Remark:      &eventRem,
		Attachments: opts.Attachments,
	})
	return err
}

func (e *Engine) doAddsign(tx repo.DBTX, row *model.ProcInstRow, task *model.ProcTaskRow, actorID int64, opts ActOptions) error {
	if task == nil {
		return NewError("engine.noActiveTask")
	}
	if len(opts.AddsignTo) == 0 {
		return NewError("engine.addsignNeedTarget")
	}
	if _, err := e.requirePendingActor(tx, task.ID, actorID); err != nil {
		return err
	}
	// Deduplicate addsign targets while preserving order.
	seen := make(map[int64]bool, len(opts.AddsignTo))
	targets := make([]int64, 0, len(opts.AddsignTo))
	for _, uid := range opts.AddsignTo {
		if uid > 0 && !seen[uid] {
			seen[uid] = true
			targets = append(targets, uid)
		}
	}
	if len(targets) == 0 {
		return NewError("engine.addsignNeedTarget")
	}
	parts := make([]string, 0, len(targets))
	for _, uid := range targets {
		if _, err := repo.CreateActor(tx, repo.ProcActorInput{
			InstID:     row.ID,
			TaskID:     &task.ID,
			NodeSeqIdx: task.NodeSeqIdx,
			UserID:     uid,
			Role:       "addsign",
			Action:     "pending",
		}); err != nil {
			return err
		}
		parts = append(parts, strconv.FormatInt(uid, 10))
	}
	n := len(targets)
	if _, err := tx.Exec(
		"UPDATE proc_task SET total_approvers = total_approvers + ?, pending_count = pending_count + ? WHERE id = ?",
		n, n, task.ID,
	); err != nil {
		return err
	}
	rem := strings.Join(parts, ",")
	_, err := repo.AddEvent(tx, repo.ProcEventInput{
		InstID:      row.ID,
		TaskID:      &task.ID,
		ActorID:     actorID,
		Action:      "addsign",
		Remark:      &rem,
		Attachments: opts.Attachments,
	})
	return err
}

// ───────────────────────── settle / open / sequential ─────────────────────────

func (e *Engine) settleFrom(tx repo.DBTX, row *model.ProcInstRow, seq []model.NodeInfo, fromIdx int) error {
	idx := fromIdx
	for idx < len(seq) {
		node := seq[idx]
		if node.IsSystem {
			if node.Type == "notifier" {
				for _, uid := range node.ApproverIDs {
					if _, err := repo.CreateActor(tx, repo.ProcActorInput{
						InstID:     row.ID,
						NodeSeqIdx: idx,
						UserID:     uid,
						Role:       "cc",
						Action:     "approved",
						IsSystem:   1,
					}); err != nil {
						return err
					}
				}
			}
			idx++
			continue
		}
		if node.Type != "approver" || len(node.ApproverIDs) == 0 {
			idx++
			continue
		}
		if IsAutoPass(seq, idx, row.InitiatorID) {
			zero := 0
			mode := node.ApproveMode
			if mode == "" {
				mode = "or"
			}
			var nodeName *string
			if node.Name != "" {
				v := node.Name
				nodeName = &v
			}
			t, err := repo.CreateTask(tx, repo.ProcTaskInput{
				InstID:         row.ID,
				NodeID:         node.NodeID,
				NodeSeqIdx:     idx,
				NodeName:       nodeName,
				ApproveMode:    mode,
				TotalApprovers: node.MemberCount,
				PendingCount:   &zero,
			})
			if err != nil {
				return err
			}
			if err := repo.FinishTask(tx, t.ID, "skipped", strPtr("自动通过（审批人为发起人或已审过）")); err != nil {
				return err
			}
			for _, uid := range node.ApproverIDs {
				if _, err := repo.CreateActor(tx, repo.ProcActorInput{
					InstID:     row.ID,
					TaskID:     &t.ID,
					NodeSeqIdx: idx,
					UserID:     uid,
					Role:       "approver",
					Action:     "approved",
					IsSystem:   1,
				}); err != nil {
					return err
				}
			}
			idx++
			continue
		}
		return e.openNode(tx, row, seq, idx)
	}

	state := model.InstStateApproved
	status := "approved"
	endIdx := len(seq)
	fin := nowStr()
	_, err := repo.UpdateInst(tx, row.ID, repo.ProcInstPatch{
		State:         &state,
		Status:        &status,
		CurNodeSeqIdx: &endIdx,
		CurNodeIDSet:  true,
		CurNodeID:     nil,
		FinishedAtSet: true,
		FinishedAt:    &fin,
	})
	return err
}

func (e *Engine) openNode(tx repo.DBTX, row *model.ProcInstRow, seq []model.NodeInfo, idx int) error {
	node := seq[idx]
	mode := node.ApproveMode
	if mode == "" {
		mode = "or"
	}
	total := node.MemberCount
	var nodeName *string
	if node.Name != "" {
		v := node.Name
		nodeName = &v
	}
	var assigneeID *int64
	if len(node.ApproverIDs) > 0 {
		v := node.ApproverIDs[0]
		assigneeID = &v
	}
	var due *string
	if node.DueHours != nil && *node.DueHours > 0 {
		v := dueAtStr(*node.DueHours)
		due = &v
	}
	t, err := repo.CreateTask(tx, repo.ProcTaskInput{
		InstID:         row.ID,
		NodeID:         node.NodeID,
		NodeSeqIdx:     idx,
		NodeName:       nodeName,
		ApproveMode:    mode,
		AssigneeID:     assigneeID,
		TotalApprovers: total,
		PendingCount:   &total,
		DueAt:          due,
	})
	if err != nil {
		return err
	}

	if mode == "sequence" {
		if len(node.ApproverIDs) > 0 {
			if _, err := repo.CreateActor(tx, repo.ProcActorInput{
				InstID:     row.ID,
				TaskID:     &t.ID,
				NodeSeqIdx: idx,
				UserID:     node.ApproverIDs[0],
				Role:       "approver",
				Action:     "pending",
			}); err != nil {
				return err
			}
		}
	} else {
		for _, uid := range node.ApproverIDs {
			if _, err := repo.CreateActor(tx, repo.ProcActorInput{
				InstID:     row.ID,
				TaskID:     &t.ID,
				NodeSeqIdx: idx,
				UserID:     uid,
				Role:       "approver",
				Action:     "pending",
			}); err != nil {
				return err
			}
		}
	}

	state := model.InstStateRunning
	nid := node.NodeID
	_, err = repo.UpdateInst(tx, row.ID, repo.ProcInstPatch{
		State:         &state,
		CurNodeSeqIdx: &idx,
		CurNodeIDSet:  true,
		CurNodeID:     &nid,
	})
	return err
}

func (e *Engine) activateNextSequential(tx repo.DBTX, instID int64, task *model.ProcTaskRow, seq []model.NodeInfo) error {
	if task.NodeSeqIdx < 0 || task.NodeSeqIdx >= len(seq) {
		return nil
	}
	node := seq[task.NodeSeqIdx]
	actors, err := repo.ListActorsByInst(tx, instID)
	if err != nil {
		return err
	}
	acted := make(map[int64]bool)
	for _, a := range actors {
		if a.TaskID != nil && *a.TaskID == task.ID {
			acted[a.UserID] = true
		}
	}
	for _, uid := range node.ApproverIDs {
		if !acted[uid] {
			_, err := repo.CreateActor(tx, repo.ProcActorInput{
				InstID:     instID,
				TaskID:     &task.ID,
				NodeSeqIdx: task.NodeSeqIdx,
				UserID:     uid,
				Role:       "approver",
				Action:     "pending",
			})
			return err
		}
	}
	return nil
}
