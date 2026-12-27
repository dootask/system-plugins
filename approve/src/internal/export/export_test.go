package export

import (
	"bytes"
	"context"
	"encoding/json"
	"path/filepath"
	"testing"
	"time"

	"github.com/xuri/excelize/v2"

	"dootask-approve/internal/db"
	"dootask-approve/internal/engine"
	"dootask-approve/internal/i18n"
	"dootask-approve/internal/model"
	"dootask-approve/internal/repo"
)

func TestBuildXLSXWithDynamicFieldsAndVoidFilter(t *testing.T) {
	mgr, err := db.Open(filepath.Join(t.TempDir(), "exp.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer mgr.Close()

	schema := model.FormSchema{
		{Key: "leaveType", Type: "select", Label: "请假类型", Options: []model.FieldOption{{Label: "年假", Value: "annual"}}},
		{Key: "days", Type: "number", Label: "天数"},
		{Key: "files", Type: "file", Label: "附件"},
		{Key: "items", Type: "table", Label: "明细", Columns: []model.FieldDef{{Key: "k", Type: "text", Label: "项"}}},
	}
	flow := model.FlowNode{
		NodeID: "start", Type: "start",
		ChildNode: &model.FlowNode{
			NodeID: "a1", Type: "approver", SetType: "specific", ApproveMode: "or", UserIDs: []int64{2},
		},
	}
	fsJSON, _ := json.Marshal(schema)
	fnJSON, _ := json.Marshal(flow)
	def, err := repo.CreateDef(mgr.DB(), repo.ProcDefInput{
		Name: "请假", Category: "attendance", FormSchema: string(fsJSON), FlowNodes: string(fnJSON),
	}, 1)
	if err != nil {
		t.Fatal(err)
	}

	eng := engine.New(mgr.DB(), engine.Deps{})
	id1, err := eng.Start(def.ID, map[string]any{
		"leaveType": "annual",
		"days":      2,
		"files":     []any{map[string]any{"name": "proof.png", "url": "/apps/approve/api/uploads/11111111-1111-1111-1111-111111111111"}},
		"items":     []any{map[string]any{"k": "row1"}, map[string]any{"k": "row2"}},
	}, engine.Starter{UserID: 10}, "年假申请")
	if err != nil {
		t.Fatal(err)
	}
	if err := eng.Act(id1, 2, "approve", engine.ActOptions{Comment: "准假", HasComment: true}); err != nil {
		t.Fatal(err)
	}

	id2, err := eng.Start(def.ID, map[string]any{"leaveType": "annual", "days": 1}, engine.Starter{UserID: 10}, "作废申请")
	if err != nil {
		t.Fatal(err)
	}
	if err := eng.Void(id2, 99, "误提"); err != nil {
		t.Fatal(err)
	}

	// Default export excludes voided
	data, rowCount, total, err := BuildXLSX(context.Background(), mgr.DB(), nil, "", repo.ExportFilter{DefID: def.ID}, i18n.MakeT("zh"))
	if err != nil {
		t.Fatalf("BuildXLSX: %v", err)
	}
	if rowCount != 1 || total != 1 {
		t.Fatalf("expected 1 non-voided row, got rows=%d total=%d", rowCount, total)
	}

	wb, err := excelize.OpenReader(bytes.NewReader(data))
	if err != nil {
		t.Fatalf("open generated xlsx: %v", err)
	}
	defer wb.Close()

	rows, err := wb.GetRows("审批数据")
	if err != nil || len(rows) != 2 {
		t.Fatalf("expected 2 rows (header+1), got %d (err=%v)", len(rows), err)
	}
	// Check dynamic columns appended after 12 base columns
	if len(rows[0]) != 16 || rows[0][12] != "请假类型" || rows[0][15] != "明细" {
		t.Fatalf("unexpected headers: %+v", rows[0])
	}
	if rows[1][1] != "年假申请" || rows[1][12] != "年假" || rows[1][14] != "proof.png" || rows[1][15] != "2 行" {
		t.Fatalf("unexpected data row: %+v", rows[1])
	}

	// Explicit voided filter includes voided record
	_, rowCount2, total2, err := BuildXLSX(context.Background(), mgr.DB(), nil, "", repo.ExportFilter{Statuses: []string{"voided"}}, i18n.MakeT("en"))
	if err != nil || rowCount2 != 1 || total2 != 1 {
		t.Fatalf("expected 1 voided row, got rows=%d total=%d err=%v", rowCount2, total2, err)
	}
}

func TestBug08NumericCellsAndLocalTimezoneExport(t *testing.T) {
	origLocal := time.Local
	cst := time.FixedZone("CST", 8*3600)
	time.Local = cst
	t.Cleanup(func() { time.Local = origLocal })

	mgr, err := db.Open(filepath.Join(t.TempDir(), "exp_num.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer mgr.Close()

	schema := model.FormSchema{
		{Key: "amount", Type: "money", Label: "金额"},
		{Key: "days", Type: "number", Label: "天数"},
	}
	flow := model.FlowNode{
		NodeID: "start", Type: "start",
		ChildNode: &model.FlowNode{
			NodeID: "a1", Type: "approver", SetType: "specific", ApproveMode: "or", UserIDs: []int64{2},
		},
	}
	fsJSON, _ := json.Marshal(schema)
	fnJSON, _ := json.Marshal(flow)
	def, err := repo.CreateDef(mgr.DB(), repo.ProcDefInput{
		Name: "报销", Category: "finance", FormSchema: string(fsJSON), FlowNodes: string(fnJSON),
	}, 1)
	if err != nil {
		t.Fatal(err)
	}

	eng := engine.New(mgr.DB(), engine.Deps{})
	id1, err := eng.Start(def.ID, map[string]any{"amount": 120.5, "days": 2}, engine.Starter{UserID: 10}, "报销1")
	if err != nil {
		t.Fatal(err)
	}
	id2, err := eng.Start(def.ID, map[string]any{"amount": "79.5", "days": "3"}, engine.Starter{UserID: 10}, "报销2")
	if err != nil {
		t.Fatal(err)
	}
	// Pin UTC timestamps in SQLite to verify UTC -> CST (+8h) conversion.
	_, _ = mgr.DB().Exec("UPDATE proc_inst SET created_at = '2026-06-01 01:30:00', finished_at = '2026-06-01 02:30:00' WHERE id IN (?, ?)", id1, id2)

	data, rowCount, _, err := BuildXLSX(context.Background(), mgr.DB(), nil, "", repo.ExportFilter{DefID: def.ID}, i18n.MakeT("zh"))
	if err != nil || rowCount != 2 {
		t.Fatalf("BuildXLSX: rows=%d err=%v", rowCount, err)
	}

	wb, err := excelize.OpenReader(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	defer wb.Close()

	// Verify numeric cell type on M2 (amount) & N2 (days) and formula =SUM(M2:M3) == 200
	ct, err := wb.GetCellType("审批数据", "M2")
	if err != nil || ct == excelize.CellTypeSharedString || ct == excelize.CellTypeInlineString {
		t.Fatalf("expected numeric cell type for money column M2, got %v (err=%v)", ct, err)
	}
	_ = wb.SetCellFormula("审批数据", "M4", "SUM(M2:M3)")
	sumVal, err := wb.CalcCellValue("审批数据", "M4")
	if err != nil || sumVal != "200" {
		t.Fatalf("expected SUM(M2:M3)=200, got %q (err=%v)", sumVal, err)
	}

	// Verify created_at (H2) and finished_at (I2) converted from UTC 01:30 / 02:30 -> CST 09:30 / 10:30
	createdCell, _ := wb.GetCellValue("审批数据", "H2")
	finishedCell, _ := wb.GetCellValue("审批数据", "I2")
	if createdCell != "2026-06-01 09:30:00" || finishedCell != "2026-06-01 10:30:00" {
		t.Fatalf("expected CST local times 09:30/10:30, got created=%q finished=%q", createdCell, finishedCell)
	}
}
