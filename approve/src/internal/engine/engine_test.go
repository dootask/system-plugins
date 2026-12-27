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

func TestBug01RouteMergedPostNodes(t *testing.T) {
	mgr := setupTestDB(t)
	// Nested route inside outer route, both having post-route common nodes (approver + cc).
	defID := createTestDef(t, mgr, "合流测试", model.FlowNode{
		NodeID: "start", Type: "start",
		ChildNode: &model.FlowNode{
			NodeID: "route-outer", Type: "route",
			ConditionNodes: []model.ConditionBranch{
				{
					NodeID:     "branch-a",
					Conditions: []model.Condition{{Field: "amount", Op: "gt", Value: 100}},
					ChildNode: &model.FlowNode{
						NodeID: "route-inner", Type: "route",
						ConditionNodes: []model.ConditionBranch{
							{
								NodeID:     "branch-a1",
								Conditions: []model.Condition{{Field: "urgent", Op: "eq", Value: true}},
								ChildNode: &model.FlowNode{
									NodeID: "a1", Type: "approver", SetType: "specific", ApproveMode: "or", UserIDs: []int64{2},
								},
							},
							{
								NodeID:     "branch-a2",
								Conditions: []model.Condition{},
								ChildNode: &model.FlowNode{
									NodeID: "a2", Type: "approver", SetType: "specific", ApproveMode: "or", UserIDs: []int64{3},
								},
							},
						},
						ChildNode: &model.FlowNode{
							NodeID: "inner-post", Type: "approver", SetType: "specific", ApproveMode: "or", UserIDs: []int64{4},
						},
					},
				},
				{
					NodeID:     "branch-b",
					Conditions: []model.Condition{},
					ChildNode: &model.FlowNode{
						NodeID: "b1", Type: "approver", SetType: "specific", ApproveMode: "or", UserIDs: []int64{5},
					},
				},
			},
			ChildNode: &model.FlowNode{
				NodeID: "post-route-approver", Type: "approver", SetType: "specific", ApproveMode: "or", UserIDs: []int64{6},
				ChildNode: &model.FlowNode{
					NodeID: "post-route-cc", Type: "notifier", SetType: "specific", UserIDs: []int64{7},
				},
			},
		},
	})

	eng := New(mgr.DB(), Deps{})
	instID, err := eng.Start(defID, map[string]any{"amount": 500, "urgent": true}, Starter{UserID: 1}, "合流单")
	if err != nil {
		t.Fatalf("start: %v", err)
	}
	inst, _ := repo.GetInst(mgr.DB(), instID)
	seq := parseSeq(inst.NodeSequence)
	want := []string{"start", "a1", "inner-post", "post-route-approver", "post-route-cc"}
	if len(seq) != len(want) {
		t.Fatalf("expected %v, got %+v", want, seq)
	}
	for i, id := range want {
		if seq[i].NodeID != id {
			t.Fatalf("seq[%d]: expected %s, got %s", i, id, seq[i].NodeID)
		}
	}

	// Walk all the way through post-route-approver and verify post-route-cc triggers
	for _, uid := range []int64{2, 4, 6} {
		if err := eng.Act(instID, uid, "approve", ActOptions{}); err != nil {
			t.Fatalf("approve by %d: %v", uid, err)
		}
	}
	after, _ := repo.GetInst(mgr.DB(), instID)
	if after.Status != "approved" {
		t.Fatalf("expected approved, got %s", after.Status)
	}
	ccs, _ := repo.ListCcForUser(mgr.DB(), 7)
	if len(ccs) != 1 || ccs[0].InstID != instID {
		t.Fatalf("expected post-route-cc delivered to user 7, got %+v", ccs)
	}
}

func TestBug03AddsignOrSignAndDoneAndNoDirtyPending(t *testing.T) {
	mgr := setupTestDB(t)
	defID := createTestDef(t, mgr, "或签加签", model.FlowNode{
		NodeID: "start", Type: "start",
		ChildNode: &model.FlowNode{
			NodeID: "n1", Type: "approver", SetType: "specific", ApproveMode: "or", UserIDs: []int64{2},
		},
	})

	eng := New(mgr.DB(), Deps{})
	instID, err := eng.Start(defID, map[string]any{}, Starter{UserID: 1}, "加签测试")
	if err != nil {
		t.Fatal(err)
	}
	// Original approver 2 adds user 3 via addsign on an or-mode node
	if err := eng.Act(instID, 2, "addsign", ActOptions{AddsignTo: []int64{3}}); err != nil {
		t.Fatalf("addsign: %v", err)
	}
	// Addsign user 3 approves -> MUST NOT skip original approver 2
	if err := eng.Act(instID, 3, "approve", ActOptions{Comment: "加签同意", HasComment: true}); err != nil {
		t.Fatalf("addsign approve: %v", err)
	}
	inst, _ := repo.GetInst(mgr.DB(), instID)
	if inst.Status != "running" {
		t.Fatalf("expected still running waiting for original approver 2, got %s", inst.Status)
	}
	// Addsign user 3 MUST appear in ListDoneForUser!
	done3, _ := repo.ListDoneForUser(mgr.DB(), 3)
	if len(done3) != 1 || done3[0].InstID != instID {
		t.Fatalf("expected addsign user 3 in ListDoneForUser, got %+v", done3)
	}
	// Original approver 2 approves -> completes cleanly with zero pending actors left
	if err := eng.Act(instID, 2, "approve", ActOptions{Comment: "最终同意", HasComment: true}); err != nil {
		t.Fatalf("orig approve: %v", err)
	}
	inst, _ = repo.GetInst(mgr.DB(), instID)
	if inst.Status != "approved" {
		t.Fatalf("expected approved, got %s", inst.Status)
	}
	actors, _ := repo.ListActorsByInst(mgr.DB(), instID)
	for _, a := range actors {
		if a.Action == "pending" {
			t.Fatalf("found dirty pending actor after completion: %+v", a)
		}
	}

	// Pure or-sign (2 approvers, no addsign): user 10 approves -> user 11 marked skipped (not pending, not done)
	defOrID := createTestDef(t, mgr, "纯或签", model.FlowNode{
		NodeID: "start", Type: "start",
		ChildNode: &model.FlowNode{
			NodeID: "o1", Type: "approver", SetType: "specific", ApproveMode: "or", UserIDs: []int64{10, 11},
		},
	})
	instOr, err := eng.Start(defOrID, map[string]any{}, Starter{UserID: 1}, "纯或签测试")
	if err != nil {
		t.Fatal(err)
	}
	if err := eng.Act(instOr, 10, "approve", ActOptions{}); err != nil {
		t.Fatal(err)
	}
	actorsOr, _ := repo.ListActorsByInst(mgr.DB(), instOr)
	var u11Action string
	for _, a := range actorsOr {
		if a.UserID == 11 {
			u11Action = a.Action
		}
	}
	if u11Action != "skipped" {
		t.Fatalf("expected non-acting or-sign peer 11 marked skipped, got %q", u11Action)
	}
	done11, _ := repo.ListDoneForUser(mgr.DB(), 11)
	if len(done11) != 0 {
		t.Fatalf("expected skipped peer 11 NOT in ListDoneForUser, got %+v", done11)
	}
}

func TestBug04ReturnToPredecessorAndBug07TransferComment(t *testing.T) {
	mgr := setupTestDB(t)
	defID := createTestDef(t, mgr, "多级审批", model.FlowNode{
		NodeID: "start", Type: "start",
		ChildNode: &model.FlowNode{
			NodeID: "n1", Type: "approver", Name: "主管", SetType: "specific", ApproveMode: "or", UserIDs: []int64{2},
			ChildNode: &model.FlowNode{
				NodeID: "n2", Type: "approver", Name: "财务", SetType: "specific", ApproveMode: "or", UserIDs: []int64{3},
				ChildNode: &model.FlowNode{
					NodeID: "n3", Type: "approver", Name: "总监", SetType: "specific", ApproveMode: "or", UserIDs: []int64{4},
				},
			},
		},
	})

	eng := New(mgr.DB(), Deps{})
	instID, err := eng.Start(defID, map[string]any{}, Starter{UserID: 1}, "三级审批")
	if err != nil {
		t.Fatal(err)
	}
	// BUG-07: User 2 transfers to 22 with custom comment
	if err := eng.Act(instID, 2, "transfer", ActOptions{TransferTo: 22, Comment: "我休假请代审", HasComment: true}); err != nil {
		t.Fatalf("transfer: %v", err)
	}
	actors, _ := repo.ListActorsByInst(mgr.DB(), instID)
	var a2 *model.ProcActorRow
	for i := range actors {
		if actors[i].UserID == 2 && actors[i].NodeSeqIdx == 1 {
			a2 = &actors[i]
		}
	}
	if a2 == nil || a2.Action != "transferred" || a2.Comment == nil || *a2.Comment != "转交给 22：我休假请代审" {
		t.Fatalf("expected transferred actor with preserved comment, got %+v", a2)
	}
	events, _ := repo.ListEventsByInst(mgr.DB(), instID)
	lastEv := events[len(events)-1]
	if lastEv.Action != "transfer" || lastEv.Remark == nil || *lastEv.Remark != "转交给 22：我休假请代审" {
		t.Fatalf("expected transfer event remark to preserve comment, got %+v", lastEv)
	}

	// Progress to n3
	if err := eng.Act(instID, 22, "approve", ActOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := eng.Act(instID, 3, "approve", ActOptions{}); err != nil {
		t.Fatal(err)
	}

	// BUG-04: invalid returnTo (current or unknown node) must fail
	if err := eng.Act(instID, 4, "return", ActOptions{ReturnTo: "n3"}); err == nil {
		t.Fatalf("expected error returning to current node n3")
	}
	if err := eng.Act(instID, 4, "return", ActOptions{ReturnTo: "nonexistent"}); err == nil {
		t.Fatalf("expected error returning to nonexistent node")
	}

	// Valid returnTo predecessor node "n1"
	if err := eng.Act(instID, 4, "return", ActOptions{ReturnTo: "n1", Comment: "退回主管重审", HasComment: true}); err != nil {
		t.Fatalf("return to n1: %v", err)
	}
	inst, _ := repo.GetInst(mgr.DB(), instID)
	if inst.State != model.InstStateRunning || inst.CurNodeID == nil || *inst.CurNodeID != "n1" || inst.CurNodeSeqIdx != 1 {
		t.Fatalf("expected inst reopened at n1 (idx 1), got state=%d idx=%d node=%v", inst.State, inst.CurNodeSeqIdx, inst.CurNodeID)
	}
	activeTask, _ := repo.GetActiveTask(mgr.DB(), instID)
	if activeTask == nil || activeTask.NodeID != "n1" {
		t.Fatalf("expected fresh active task at n1, got %+v", activeTask)
	}
	pending, _ := repo.ListPendingByTask(mgr.DB(), activeTask.ID)
	if len(pending) != 1 || pending[0].UserID != 2 {
		t.Fatalf("expected user 2 pending on reopened n1, got %+v", pending)
	}
}
