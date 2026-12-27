package engine

import (
	"encoding/json"
	"path/filepath"
	"testing"

	"dootask-approve/internal/db"
	"dootask-approve/internal/dootask"
	"dootask-approve/internal/i18n"
	"dootask-approve/internal/model"
	"dootask-approve/internal/repo"
)

func setupTestDB(t *testing.T) *db.Manager {
	t.Helper()
	mgr, err := db.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatalf("open test db: %v", err)
	}
	t.Cleanup(func() { _ = mgr.Close() })
	return mgr
}

func createTestDef(t *testing.T, mgr *db.Manager, name string, flow model.FlowNode) int64 {
	t.Helper()
	fn, _ := json.Marshal(flow)
	d, err := repo.CreateDef(mgr.DB(), repo.ProcDefInput{
		Name:       name,
		Category:   "attendance",
		FormSchema: "[]",
		FlowNodes:  string(fn),
	}, 1)
	if err != nil {
		t.Fatalf("create def: %v", err)
	}
	return d.ID
}

func TestCosignOrSequenceAndCC(t *testing.T) {
	mgr := setupTestDB(t)
	due := 24.0
	defID := createTestDef(t, mgr, "复杂审批", model.FlowNode{
		NodeID: "start", Type: "start",
		ChildNode: &model.FlowNode{
			NodeID: "n1", Type: "approver", Name: "会签", SetType: "specific", ApproveMode: "cosign",
			UserIDs: []int64{2, 3}, DueHours: &due,
			ChildNode: &model.FlowNode{
				NodeID: "cc1", Type: "notifier", Name: "抄送", SetType: "specific", UserIDs: []int64{9},
				ChildNode: &model.FlowNode{
					NodeID: "n2", Type: "approver", Name: "依次", SetType: "specific", ApproveMode: "sequence",
					UserIDs: []int64{4, 5},
					ChildNode: &model.FlowNode{
						NodeID: "n3", Type: "approver", Name: "或签", SetType: "specific", ApproveMode: "or",
						UserIDs: []int64{6, 7},
					},
				},
			},
		},
	})

	eng := New(mgr.DB(), Deps{})
	instID, err := eng.Start(defID, map[string]any{}, Starter{UserID: 1}, "测试单")
	if err != nil {
		t.Fatalf("start: %v", err)
	}

	task1, _ := repo.GetActiveTask(mgr.DB(), instID)
	if task1 == nil || task1.NodeID != "n1" || task1.PendingCount != 2 || task1.DueAt == nil {
		t.Fatalf("unexpected task1: %+v", task1)
	}

	// First cosign approve: still running on n1, pending_count=1
	if err := eng.Act(instID, 2, "approve", ActOptions{Comment: "ok1", HasComment: true}); err != nil {
		t.Fatalf("approve 2: %v", err)
	}
	// Withdraw should fail once someone acted
	if err := eng.Act(instID, 1, "withdraw", ActOptions{}); err == nil {
		t.Fatalf("expected withdraw to fail after partial approval")
	}
	// Second cosign approve -> auto-processes cc1 -> opens sequence n2 (only user 4 pending)
	if err := eng.Act(instID, 3, "approve", ActOptions{}); err != nil {
		t.Fatalf("approve 3: %v", err)
	}

	task2, _ := repo.GetActiveTask(mgr.DB(), instID)
	if task2 == nil || task2.NodeID != "n2" {
		t.Fatalf("expected task2 on n2, got %+v", task2)
	}
	pending2, _ := repo.ListPendingByTask(mgr.DB(), task2.ID)
	if len(pending2) != 1 || pending2[0].UserID != 4 {
		t.Fatalf("expected only user 4 pending in sequence mode, got %+v", pending2)
	}
	// User 5 cannot act yet
	if err := eng.Act(instID, 5, "approve", ActOptions{}); err == nil {
		t.Fatalf("expected user 5 blocked before user 4")
	}
	// User 4 approves -> activates user 5
	if err := eng.Act(instID, 4, "approve", ActOptions{}); err != nil {
		t.Fatalf("approve 4: %v", err)
	}
	pending2b, _ := repo.ListPendingByTask(mgr.DB(), task2.ID)
	if len(pending2b) != 1 || pending2b[0].UserID != 5 {
		t.Fatalf("expected user 5 activated, got %+v", pending2b)
	}
	// User 5 approves -> moves to or-sign n3 (6 and 7)
	if err := eng.Act(instID, 5, "approve", ActOptions{}); err != nil {
		t.Fatalf("approve 5: %v", err)
	}
	// User 7 approves or-sign -> instance approved!
	if err := eng.Act(instID, 7, "approve", ActOptions{}); err != nil {
		t.Fatalf("approve 7: %v", err)
	}
	inst, _ := repo.GetInst(mgr.DB(), instID)
	if inst.Status != "approved" || inst.State != model.InstStateApproved || inst.FinishedAt == nil {
		t.Fatalf("expected approved inst, got %+v", inst)
	}
	// Verify CC actor recorded
	ccs, _ := repo.ListCcForUser(mgr.DB(), 9)
	if len(ccs) != 1 || ccs[0].InstID != instID {
		t.Fatalf("expected cc actor for user 9, got %+v", ccs)
	}
	// Archive approved instance
	if err := eng.Archive(instID, 1); err != nil {
		t.Fatalf("archive: %v", err)
	}
	inst, _ = repo.GetInst(mgr.DB(), instID)
	if inst.Status != "archived" {
		t.Fatalf("expected archived, got %s", inst.Status)
	}
}

func TestRouteReturnResubmitTransferAddsignWithdrawVoid(t *testing.T) {
	mgr := setupTestDB(t)
	lvl := 2
	defID := createTestDef(t, mgr, "报销", model.FlowNode{
		NodeID: "start", Type: "start",
		ChildNode: &model.FlowNode{
			NodeID: "route", Type: "route",
			ConditionNodes: []model.ConditionBranch{
				{
					NodeID:     "high",
					Conditions: []model.Condition{{Field: "amount", Op: "gt", Value: 5000}},
					ChildNode: &model.FlowNode{
						NodeID: "mgr", Type: "approver", SetType: "leader", ApproveMode: "or", DirectorLevel: &lvl,
					},
				},
				{
					NodeID:     "low",
					Conditions: []model.Condition{},
					ChildNode: &model.FlowNode{
						NodeID: "fin", Type: "approver", SetType: "specific", ApproveMode: "or", UserIDs: []int64{20},
					},
				},
			},
		},
	})

	deps := Deps{
		ResolveLeader: func(level int) []int64 {
			if level == 1 {
				return []int64{10}
			}
			if level == 2 {
				return []int64{11}
			}
			return nil
		},
	}
	eng := New(mgr.DB(), deps)

	// Start with high amount (>5000) -> expands to mgr-1 (10) and mgr-2 (11)
	instID, err := eng.Start(defID, map[string]any{"amount": 8000}, Starter{UserID: 1}, "高额报销")
	if err != nil {
		t.Fatalf("start high: %v", err)
	}
	task, _ := repo.GetActiveTask(mgr.DB(), instID)
	if task.NodeID != "mgr-1" {
		t.Fatalf("expected mgr-1, got %s", task.NodeID)
	}

	// Transfer 10 -> 12
	if err := eng.Act(instID, 10, "transfer", ActOptions{TransferTo: 12}); err != nil {
		t.Fatalf("transfer: %v", err)
	}
	// Addsign 13 on same task -> pending_count becomes 2
	if err := eng.Act(instID, 12, "addsign", ActOptions{AddsignTo: []int64{13}}); err != nil {
		t.Fatalf("addsign: %v", err)
	}
	task, _ = repo.GetActiveTask(mgr.DB(), instID)
	if task.PendingCount != 2 || task.TotalApprovers != 2 {
		t.Fatalf("expected pending=2 total=2 after addsign, got %+v", task)
	}
	// User 13 returns to initiator
	if err := eng.Act(instID, 13, "return", ActOptions{Comment: "金额写错了", HasComment: true}); err != nil {
		t.Fatalf("return: %v", err)
	}
	inst, _ := repo.GetInst(mgr.DB(), instID)
	if inst.State != model.InstStatePending || inst.CurNodeSeqIdx != 0 {
		t.Fatalf("expected pending at idx 0 after return, got state=%d idx=%d", inst.State, inst.CurNodeSeqIdx)
	}

	// Resubmit with lower amount (3000) -> re-evaluates route to "fin" (user 20)!
	if err := eng.Resubmit(instID, map[string]any{"amount": 3000}, "调整后报销"); err != nil {
		t.Fatalf("resubmit: %v", err)
	}
	task, _ = repo.GetActiveTask(mgr.DB(), instID)
	if task == nil || task.NodeID != "fin" {
		t.Fatalf("expected fin after low-amount resubmit, got %+v", task)
	}

	// Withdraw before anyone acts -> then resubmit again
	if err := eng.Act(instID, 1, "withdraw", ActOptions{}); err != nil {
		t.Fatalf("withdraw: %v", err)
	}
	inst, _ = repo.GetInst(mgr.DB(), instID)
	if inst.Status != "withdrawn" || inst.State != model.InstStateWithdrawn {
		t.Fatalf("expected withdrawn, got %+v", inst)
	}
	if err := eng.Resubmit(instID, map[string]any{"amount": 3000}, ""); err != nil {
		t.Fatalf("resubmit after withdraw: %v", err)
	}
	// Admin voids running instance
	if err := eng.Void(instID, 99, "重复提交作废"); err != nil {
		t.Fatalf("void: %v", err)
	}
	inst, _ = repo.GetInst(mgr.DB(), instID)
	if inst.Status != "voided" || inst.State != model.InstStateVoided {
		t.Fatalf("expected voided, got %+v", inst)
	}
	// Cannot act or void again
	if err := eng.Void(instID, 99, "again"); err == nil {
		t.Fatalf("expected void on voided to fail")
	}
}

func TestAutoPassAndLeaderTiersAndValidateFlowTree(t *testing.T) {
	mgr := setupTestDB(t)
	// Approver == initiator -> auto-passes immediately to approved
	defID := createTestDef(t, mgr, "自审", model.FlowNode{
		NodeID: "start", Type: "start",
		ChildNode: &model.FlowNode{
			NodeID: "self", Type: "approver", SetType: "specific", ApproveMode: "or", UserIDs: []int64{1},
		},
	})
	eng := New(mgr.DB(), Deps{})
	instID, err := eng.Start(defID, map[string]any{}, Starter{UserID: 1}, "自审单")
	if err != nil {
		t.Fatalf("start auto-pass: %v", err)
	}
	inst, _ := repo.GetInst(mgr.DB(), instID)
	if inst.Status != "approved" || inst.State != model.InstStateApproved {
		t.Fatalf("expected immediate auto-pass approved, got %+v", inst)
	}

	// LeaderTiers BFS: initiator 10 is owner of dept 2 (parent 1, owner 100, deputy 101)
	depts := map[int64]dootask.DeptRow{
		1: {ID: 1, Name: "总经办", ParentID: 0, OwnerUserID: 100, DeputyUserIDs: []int64{101}},
		2: {ID: 2, Name: "研发部", ParentID: 1, OwnerUserID: 10, DeputyUserIDs: []int64{11}},
	}
	tiers := LeaderTiers(depts, []int64{2}, 10)
	if len(tiers) != 1 || len(tiers[0]) != 2 || tiers[0][0] != 100 || tiers[0][1] != 101 {
		t.Fatalf("expected initiator-as-leader to skip own dept and get parent leaders [100,101], got %+v", tiers)
	}

	// ValidateFlowTree rejects missing default branch & missing approver
	tf := i18n.MakeT("zh")
	if msg := ValidateFlowTree(&model.FlowNode{NodeID: "start", Type: "start"}, tf); msg == "" {
		t.Fatalf("expected error for flow with no approver")
	}
	badRoute := &model.FlowNode{
		NodeID: "start", Type: "start",
		ChildNode: &model.FlowNode{
			NodeID: "r", Type: "route",
			ConditionNodes: []model.ConditionBranch{
				{NodeID: "b1", Conditions: []model.Condition{{Field: "a", Op: "gt", Value: 1}}},
				{NodeID: "b2", Conditions: []model.Condition{{Field: "a", Op: "lte", Value: 1}}},
			},
		},
	}
	if msg := ValidateFlowTree(badRoute, tf); msg == "" {
		t.Fatalf("expected error for route missing default branch")
	}
}
