package repo

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/google/uuid"

	"dootask-approve/internal/categories"
	"dootask-approve/internal/model"
)

// DBTX abstracts *sql.DB and *sql.Tx so repository methods work identically inside and outside transactions.
type DBTX interface {
	Exec(query string, args ...any) (sql.Result, error)
	Query(query string, args ...any) (*sql.Rows, error)
	QueryRow(query string, args ...any) *sql.Row
}

// Setting keys stored in sys_settings.
const (
	SettingBotToken      = "bot_token"
	SettingBotUserID     = "bot_userid"
	SettingBotName       = "bot_name"
	SettingNotifyEnabled = "notify_enabled"
	SettingMigratedAt    = "migrated_at"
	SettingBuiltinSeeded = "builtin_seeded"
)

// ───────────────────────── proc_def ─────────────────────────

type ProcDefInput struct {
	Name       string
	Category   string
	Icon       *string
	FormSchema string
	FlowNodes  string
	StartScope *string
	Status     string
	SortOrder  int64
}

type ProcDefPatch struct {
	Name       *string
	Category   *string
	IconSet    bool
	Icon       *string
	FormSchema *string
	FlowNodes  *string
	StartScope *string
	Status     *string
	SortOrder  *int64
}

func scanDef(scanner interface{ Scan(...any) error }) (*model.ProcDefRow, error) {
	var d model.ProcDefRow
	var icon, scope sql.NullString
	err := scanner.Scan(
		&d.ID, &d.Name, &d.Category, &icon, &d.FormSchema, &d.FlowNodes,
		&scope, &d.Version, &d.Status, &d.SortOrder, &d.CreatedBy, &d.CreatedAt, &d.UpdatedAt,
	)
	if err != nil {
		return nil, err
	}
	if icon.Valid {
		v := icon.String
		d.Icon = &v
	}
	if scope.Valid {
		v := scope.String
		d.StartScope = &v
	}
	return &d, nil
}

func ListDefs(q DBTX, onlyEnabled bool) ([]model.ProcDefRow, error) {
	sqlStr := "SELECT id, name, category, icon, form_schema, flow_nodes, start_scope, version, status, sort_order, created_by, created_at, updated_at FROM proc_def"
	if onlyEnabled {
		sqlStr += " WHERE status = 'enabled'"
	}
	sqlStr += " ORDER BY sort_order ASC, id ASC"
	rows, err := q.Query(sqlStr)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]model.ProcDefRow, 0)
	for rows.Next() {
		d, err := scanDef(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *d)
	}
	return out, rows.Err()
}

func GetDef(q DBTX, id int64) (*model.ProcDefRow, error) {
	row := q.QueryRow(
		"SELECT id, name, category, icon, form_schema, flow_nodes, start_scope, version, status, sort_order, created_by, created_at, updated_at FROM proc_def WHERE id = ?",
		id,
	)
	d, err := scanDef(row)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return d, err
}

func CreateDef(q DBTX, in ProcDefInput, createdBy int64) (*model.ProcDefRow, error) {
	cat := in.Category
	if cat == "" {
		cat = "custom"
	}
	fs := in.FormSchema
	if fs == "" {
		fs = "[]"
	}
	fn := in.FlowNodes
	if fn == "" {
		fn = "{}"
	}
	st := in.Status
	if st == "" {
		st = "enabled"
	}
	res, err := q.Exec(
		`INSERT INTO proc_def (name, category, icon, form_schema, flow_nodes, start_scope, status, sort_order, created_by)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		in.Name, cat, in.Icon, fs, fn, in.StartScope, st, in.SortOrder, createdBy,
	)
	if err != nil {
		return nil, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return nil, err
	}
	return GetDef(q, id)
}

func UpdateDef(q DBTX, id int64, patch ProcDefPatch, bumpVersion bool) (*model.ProcDefRow, error) {
	sets := make([]string, 0, 10)
	args := make([]any, 0, 10)
	if patch.Name != nil {
		sets = append(sets, "name = ?")
		args = append(args, *patch.Name)
	}
	if patch.Category != nil {
		sets = append(sets, "category = ?")
		args = append(args, *patch.Category)
	}
	if patch.IconSet {
		sets = append(sets, "icon = ?")
		args = append(args, patch.Icon)
	}
	if patch.FormSchema != nil {
		sets = append(sets, "form_schema = ?")
		args = append(args, *patch.FormSchema)
	}
	if patch.FlowNodes != nil {
		sets = append(sets, "flow_nodes = ?")
		args = append(args, *patch.FlowNodes)
	}
	if patch.StartScope != nil {
		sets = append(sets, "start_scope = ?")
		args = append(args, *patch.StartScope)
	}
	if patch.Status != nil {
		sets = append(sets, "status = ?")
		args = append(args, *patch.Status)
	}
	if patch.SortOrder != nil {
		sets = append(sets, "sort_order = ?")
		args = append(args, *patch.SortOrder)
	}
	if bumpVersion {
		sets = append(sets, "version = version + 1")
	}
	if len(sets) > 0 {
		sets = append(sets, "updated_at = datetime('now')")
		args = append(args, id)
		if _, err := q.Exec("UPDATE proc_def SET "+strings.Join(sets, ", ")+" WHERE id = ?", args...); err != nil {
			return nil, err
		}
	}
	return GetDef(q, id)
}

func DeleteDef(q DBTX, id int64) (bool, error) {
	res, err := q.Exec("DELETE FROM proc_def WHERE id = ?", id)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

func CountInstsByDef(q DBTX, defID int64) (int, error) {
	var c int
	err := q.QueryRow("SELECT COUNT(*) FROM proc_inst WHERE def_id = ?", defID).Scan(&c)
	return c, err
}

// ───────────────────────── proc_inst ─────────────────────────

type ProcInstInput struct {
	DefID         int64
	DefVersion    int64
	Title         string
	FormData      string
	InitiatorID   int64
	DeptID        *int64
	Status        string
	State         int
	NodeSequence  string
	CurNodeSeqIdx int
	CurNodeID     *string
}

type ProcInstPatch struct {
	Title            *string
	FormData         *string
	Status           *string
	State            *int
	NodeSequence     *string
	CurNodeSeqIdx    *int
	CurNodeIDSet     bool
	CurNodeID        *string
	FinishedAtSet    bool
	FinishedAt       *string
}

func scanInst(scanner interface{ Scan(...any) error }) (*model.ProcInstRow, error) {
	var r model.ProcInstRow
	var deptID sql.NullInt64
	var curNodeID, finishedAt sql.NullString
	err := scanner.Scan(
		&r.ID, &r.DefID, &r.DefVersion, &r.Title, &r.FormData, &r.InitiatorID,
		&deptID, &r.Status, &r.State, &r.NodeSequence, &r.CurNodeSeqIdx, &curNodeID,
		&r.CreatedAt, &r.UpdatedAt, &finishedAt,
	)
	if err != nil {
		return nil, err
	}
	if deptID.Valid {
		v := deptID.Int64
		r.DeptID = &v
	}
	if curNodeID.Valid {
		v := curNodeID.String
		r.CurNodeID = &v
	}
	if finishedAt.Valid {
		v := finishedAt.String
		r.FinishedAt = &v
	}
	return &r, nil
}

const instCols = "id, def_id, def_version, title, form_data, initiator_id, dept_id, status, state, node_sequence, cur_node_seq_idx, cur_node_id, created_at, updated_at, finished_at"

func GetInst(q DBTX, id int64) (*model.ProcInstRow, error) {
	r, err := scanInst(q.QueryRow("SELECT "+instCols+" FROM proc_inst WHERE id = ?", id))
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return r, err
}

func CreateInst(q DBTX, in ProcInstInput) (*model.ProcInstRow, error) {
	fd := in.FormData
	if fd == "" {
		fd = "{}"
	}
	st := in.Status
	if st == "" {
		st = "running"
	}
	ns := in.NodeSequence
	if ns == "" {
		ns = "[]"
	}
	res, err := q.Exec(
		`INSERT INTO proc_inst
		 (def_id, def_version, title, form_data, initiator_id, dept_id, status, state, node_sequence, cur_node_seq_idx, cur_node_id)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		in.DefID, in.DefVersion, in.Title, fd, in.InitiatorID, in.DeptID, st,
		in.State, ns, in.CurNodeSeqIdx, in.CurNodeID,
	)
	if err != nil {
		return nil, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return nil, err
	}
	return GetInst(q, id)
}

func UpdateInst(q DBTX, id int64, patch ProcInstPatch) (*model.ProcInstRow, error) {
	sets := make([]string, 0, 9)
	args := make([]any, 0, 9)
	if patch.Title != nil {
		sets = append(sets, "title = ?")
		args = append(args, *patch.Title)
	}
	if patch.FormData != nil {
		sets = append(sets, "form_data = ?")
		args = append(args, *patch.FormData)
	}
	if patch.Status != nil {
		sets = append(sets, "status = ?")
		args = append(args, *patch.Status)
	}
	if patch.State != nil {
		sets = append(sets, "state = ?")
		args = append(args, *patch.State)
	}
	if patch.NodeSequence != nil {
		sets = append(sets, "node_sequence = ?")
		args = append(args, *patch.NodeSequence)
	}
	if patch.CurNodeSeqIdx != nil {
		sets = append(sets, "cur_node_seq_idx = ?")
		args = append(args, *patch.CurNodeSeqIdx)
	}
	if patch.CurNodeIDSet {
		sets = append(sets, "cur_node_id = ?")
		args = append(args, patch.CurNodeID)
	}
	if patch.FinishedAtSet {
		sets = append(sets, "finished_at = ?")
		args = append(args, patch.FinishedAt)
	}
	if len(sets) > 0 {
		sets = append(sets, "updated_at = datetime('now')")
		args = append(args, id)
		if _, err := q.Exec("UPDATE proc_inst SET "+strings.Join(sets, ", ")+" WHERE id = ?", args...); err != nil {
			return nil, err
		}
	}
	return GetInst(q, id)
}

func ListInstsByInitiator(q DBTX, initiatorID int64, status string) ([]model.ProcInstRow, error) {
	where := []string{"initiator_id = ?"}
	args := []any{initiatorID}
	if status != "" {
		where = append(where, "status = ?")
		args = append(args, status)
	}
	rows, err := q.Query("SELECT "+instCols+" FROM proc_inst WHERE "+strings.Join(where, " AND ")+" ORDER BY id DESC", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]model.ProcInstRow, 0)
	for rows.Next() {
		r, err := scanInst(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *r)
	}
	return out, rows.Err()
}

func DeleteInst(q DBTX, id int64) (bool, error) {
	res, err := q.Exec("DELETE FROM proc_inst WHERE id = ?", id)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

func ListAdminInsts(q DBTX, keyword, status string, page, pageSize int) ([]model.ProcInstRow, int, error) {
	where := make([]string, 0, 2)
	args := make([]any, 0, 4)
	if keyword != "" {
		where = append(where, "instr(lower(title), lower(?)) > 0")
		args = append(args, keyword)
	}
	if status != "" {
		where = append(where, "status = ?")
		args = append(args, status)
	}
	clause := ""
	if len(where) > 0 {
		clause = " WHERE " + strings.Join(where, " AND ")
	}
	var total int
	if err := q.QueryRow("SELECT COUNT(*) FROM proc_inst"+clause, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	offset := (page - 1) * pageSize
	if offset < 0 {
		offset = 0
	}
	queryArgs := append(append([]any{}, args...), pageSize, offset)
	rows, err := q.Query("SELECT "+instCols+" FROM proc_inst"+clause+" ORDER BY id DESC LIMIT ? OFFSET ?", queryArgs...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := make([]model.ProcInstRow, 0)
	for rows.Next() {
		r, err := scanInst(rows)
		if err != nil {
			return nil, 0, err
		}
		items = append(items, *r)
	}
	return items, total, rows.Err()
}

// ExportFilter controls admin export filtering.
type ExportFilter struct {
	From     string
	To       string
	Statuses []string
	DefID    int64
	Keyword  string
	Limit    int
}

func buildExportWhere(f ExportFilter) (string, []any) {
	where := make([]string, 0, 5)
	args := make([]any, 0, 8)
	if f.From != "" {
		where = append(where, "created_at >= ?")
		args = append(args, f.From+" 00:00:00")
	}
	if f.To != "" {
		where = append(where, "created_at <= ?")
		args = append(args, f.To+" 23:59:59")
	}
	if len(f.Statuses) > 0 {
		ph := make([]string, len(f.Statuses))
		for i, s := range f.Statuses {
			ph[i] = "?"
			args = append(args, s)
		}
		where = append(where, "status IN ("+strings.Join(ph, ", ")+")")
	} else {
		where = append(where, "status != 'voided'")
	}
	if f.DefID > 0 {
		where = append(where, "def_id = ?")
		args = append(args, f.DefID)
	}
	if f.Keyword != "" {
		where = append(where, "title LIKE ?")
		args = append(args, "%"+f.Keyword+"%")
	}
	if len(where) == 0 {
		return "", args
	}
	return " WHERE " + strings.Join(where, " AND "), args
}

func ListForExport(q DBTX, f ExportFilter) ([]model.ProcInstRow, error) {
	clause, args := buildExportWhere(f)
	limit := f.Limit
	if limit <= 0 {
		limit = 10000
	} else if limit > 50000 {
		limit = 50000
	}
	rows, err := q.Query(fmt.Sprintf("SELECT %s FROM proc_inst%s ORDER BY id DESC LIMIT %d", instCols, clause, limit), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]model.ProcInstRow, 0)
	for rows.Next() {
		r, err := scanInst(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *r)
	}
	return out, rows.Err()
}

func CountForExport(q DBTX, f ExportFilter) (int, error) {
	clause, args := buildExportWhere(f)
	var c int
	err := q.QueryRow("SELECT COUNT(*) FROM proc_inst"+clause, args...).Scan(&c)
	return c, err
}

func CountByStatus(q DBTX, scope string, initiatorID int64) (map[string]int, error) {
	var rows *sql.Rows
	var err error
	if scope == "mine" {
		rows, err = q.Query("SELECT status, COUNT(*) FROM proc_inst WHERE initiator_id = ? AND status != 'voided' GROUP BY status", initiatorID)
	} else {
		rows, err = q.Query("SELECT status, COUNT(*) FROM proc_inst WHERE status != 'voided' GROUP BY status")
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make(map[string]int)
	for rows.Next() {
		var st string
		var cnt int
		if err := rows.Scan(&st, &cnt); err != nil {
			return nil, err
		}
		out[st] = cnt
	}
	return out, rows.Err()
}

// ───────────────────────── proc_task ─────────────────────────

type ProcTaskInput struct {
	InstID         int64
	NodeID         string
	NodeSeqIdx     int
	NodeName       *string
	ApproveMode    string
	AssigneeID     *int64
	TotalApprovers int
	PendingCount   *int
	DueAt          *string
}

const taskCols = "id, inst_id, node_id, node_seq_idx, node_name, approve_mode, assignee_id, total_approvers, pending_count, agree_count, is_finished, state, comment, due_at, acted_at, created_at"

func scanTask(scanner interface{ Scan(...any) error }) (*model.ProcTaskRow, error) {
	var t model.ProcTaskRow
	var nodeName, comment, dueAt, actedAt sql.NullString
	var assigneeID sql.NullInt64
	err := scanner.Scan(
		&t.ID, &t.InstID, &t.NodeID, &t.NodeSeqIdx, &nodeName, &t.ApproveMode,
		&assigneeID, &t.TotalApprovers, &t.PendingCount, &t.AgreeCount, &t.IsFinished,
		&t.State, &comment, &dueAt, &actedAt, &t.CreatedAt,
	)
	if err != nil {
		return nil, err
	}
	if nodeName.Valid {
		v := nodeName.String
		t.NodeName = &v
	}
	if assigneeID.Valid {
		v := assigneeID.Int64
		t.AssigneeID = &v
	}
	if comment.Valid {
		v := comment.String
		t.Comment = &v
	}
	if dueAt.Valid {
		v := dueAt.String
		t.DueAt = &v
	}
	if actedAt.Valid {
		v := actedAt.String
		t.ActedAt = &v
	}
	return &t, nil
}

func GetTask(q DBTX, id int64) (*model.ProcTaskRow, error) {
	t, err := scanTask(q.QueryRow("SELECT "+taskCols+" FROM proc_task WHERE id = ?", id))
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return t, err
}

func CreateTask(q DBTX, in ProcTaskInput) (*model.ProcTaskRow, error) {
	mode := in.ApproveMode
	if mode == "" {
		mode = "or"
	}
	pending := in.TotalApprovers
	if in.PendingCount != nil {
		pending = *in.PendingCount
	}
	res, err := q.Exec(
		`INSERT INTO proc_task
		 (inst_id, node_id, node_seq_idx, node_name, approve_mode, assignee_id, total_approvers, pending_count, due_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		in.InstID, in.NodeID, in.NodeSeqIdx, in.NodeName, mode, in.AssigneeID, in.TotalApprovers, pending, in.DueAt,
	)
	if err != nil {
		return nil, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return nil, err
	}
	return GetTask(q, id)
}

func GetActiveTask(q DBTX, instID int64) (*model.ProcTaskRow, error) {
	t, err := scanTask(q.QueryRow(
		"SELECT "+taskCols+" FROM proc_task WHERE inst_id = ? AND is_finished = 0 ORDER BY node_seq_idx DESC, id DESC LIMIT 1",
		instID,
	))
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return t, err
}

func ListTasksByInst(q DBTX, instID int64) ([]model.ProcTaskRow, error) {
	rows, err := q.Query("SELECT "+taskCols+" FROM proc_task WHERE inst_id = ? ORDER BY id ASC", instID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]model.ProcTaskRow, 0)
	for rows.Next() {
		t, err := scanTask(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *t)
	}
	return out, rows.Err()
}

func RecordAgree(q DBTX, taskID int64) (*model.ProcTaskRow, error) {
	if _, err := q.Exec(
		"UPDATE proc_task SET pending_count = MAX(pending_count - 1, 0), agree_count = agree_count + 1 WHERE id = ?",
		taskID,
	); err != nil {
		return nil, err
	}
	return GetTask(q, taskID)
}

func FinishTask(q DBTX, taskID int64, state string, comment *string) error {
	_, err := q.Exec(
		"UPDATE proc_task SET is_finished = 1, state = ?, comment = COALESCE(?, comment), acted_at = datetime('now') WHERE id = ?",
		state, comment, taskID,
	)
	return err
}

func ListPendingTasksForUser(q DBTX, userid int64) ([]model.ProcTaskRow, error) {
	rows, err := q.Query(
		`SELECT DISTINCT t.id, t.inst_id, t.node_id, t.node_seq_idx, t.node_name, t.approve_mode, t.assignee_id,
		        t.total_approvers, t.pending_count, t.agree_count, t.is_finished, t.state, t.comment, t.due_at, t.acted_at, t.created_at
		 FROM proc_task t
		 JOIN proc_actor a ON a.task_id = t.id
		 WHERE a.userid = ? AND a.action = 'pending'
		   AND a.role IN ('approver', 'addsign')
		   AND t.is_finished = 0
		 ORDER BY t.id DESC`,
		userid,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]model.ProcTaskRow, 0)
	for rows.Next() {
		t, err := scanTask(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *t)
	}
	return out, rows.Err()
}

// CountPendingInstsForUser returns the distinct number of approval instances currently awaiting userid's action.
func CountPendingInstsForUser(q DBTX, userid int64) (int, error) {
	var count int
	err := q.QueryRow(
		`SELECT COUNT(DISTINCT t.inst_id)
		 FROM proc_task t
		 JOIN proc_actor a ON a.task_id = t.id
		 WHERE a.userid = ? AND a.action = 'pending'
		   AND a.role IN ('approver', 'addsign')
		   AND t.is_finished = 0`,
		userid,
	).Scan(&count)
	return count, err
}

// ListAllPendingCounts returns userid -> distinct pending instance count for all users with active todos.
func ListAllPendingCounts(q DBTX) (map[int64]int, error) {
	rows, err := q.Query(
		`SELECT a.userid, COUNT(DISTINCT t.inst_id)
		 FROM proc_task t
		 JOIN proc_actor a ON a.task_id = t.id
		 WHERE a.action = 'pending'
		   AND a.role IN ('approver', 'addsign')
		   AND t.is_finished = 0
		 GROUP BY a.userid`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make(map[int64]int)
	for rows.Next() {
		var uid int64
		var cnt int
		if err := rows.Scan(&uid, &cnt); err != nil {
			return nil, err
		}
		if uid > 0 && cnt > 0 {
			out[uid] = cnt
		}
	}
	return out, rows.Err()
}

// ListPendingUserIDsByInst returns all user IDs currently having a pending approval task on instID.
func ListPendingUserIDsByInst(q DBTX, instID int64) ([]int64, error) {
	rows, err := q.Query(
		`SELECT DISTINCT a.userid
		 FROM proc_task t
		 JOIN proc_actor a ON a.task_id = t.id
		 WHERE t.inst_id = ? AND a.action = 'pending'
		   AND a.role IN ('approver', 'addsign')
		   AND t.is_finished = 0`,
		instID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []int64
	for rows.Next() {
		var uid int64
		if err := rows.Scan(&uid); err != nil {
			return nil, err
		}
		if uid > 0 {
			out = append(out, uid)
		}
	}
	return out, rows.Err()
}

// ───────────────────────── proc_actor ─────────────────────────

type ProcActorInput struct {
	InstID     int64
	TaskID     *int64
	NodeSeqIdx int
	UserID     int64
	Role       string
	Action     string
	IsSystem   int
}

const actorCols = "id, inst_id, task_id, node_seq_idx, userid, role, action, comment, is_system, created_at"

func scanActor(scanner interface{ Scan(...any) error }) (*model.ProcActorRow, error) {
	var a model.ProcActorRow
	var taskID sql.NullInt64
	var comment sql.NullString
	err := scanner.Scan(&a.ID, &a.InstID, &taskID, &a.NodeSeqIdx, &a.UserID, &a.Role, &a.Action, &comment, &a.IsSystem, &a.CreatedAt)
	if err != nil {
		return nil, err
	}
	if taskID.Valid {
		v := taskID.Int64
		a.TaskID = &v
	}
	if comment.Valid {
		v := comment.String
		a.Comment = &v
	}
	return &a, nil
}

func CreateActor(q DBTX, in ProcActorInput) (*model.ProcActorRow, error) {
	act := in.Action
	if act == "" {
		act = "pending"
	}
	res, err := q.Exec(
		`INSERT INTO proc_actor (inst_id, task_id, node_seq_idx, userid, role, action, is_system)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`,
		in.InstID, in.TaskID, in.NodeSeqIdx, in.UserID, in.Role, act, in.IsSystem,
	)
	if err != nil {
		return nil, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return nil, err
	}
	return scanActor(q.QueryRow("SELECT "+actorCols+" FROM proc_actor WHERE id = ?", id))
}

func ListActorsByInst(q DBTX, instID int64) ([]model.ProcActorRow, error) {
	rows, err := q.Query("SELECT "+actorCols+" FROM proc_actor WHERE inst_id = ? ORDER BY id ASC", instID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]model.ProcActorRow, 0)
	for rows.Next() {
		a, err := scanActor(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *a)
	}
	return out, rows.Err()
}

func ListPendingByTask(q DBTX, taskID int64) ([]model.ProcActorRow, error) {
	rows, err := q.Query(
		"SELECT "+actorCols+" FROM proc_actor WHERE task_id = ? AND role IN ('approver', 'addsign') AND action = 'pending' ORDER BY id ASC",
		taskID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]model.ProcActorRow, 0)
	for rows.Next() {
		a, err := scanActor(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *a)
	}
	return out, rows.Err()
}

func SetActorAction(q DBTX, id int64, action string, comment *string) error {
	_, err := q.Exec("UPDATE proc_actor SET action = ?, comment = COALESCE(?, comment) WHERE id = ?", action, comment, id)
	return err
}

func ListCcForUser(q DBTX, userid int64) ([]model.ProcActorRow, error) {
	rows, err := q.Query("SELECT "+actorCols+" FROM proc_actor WHERE userid = ? AND role = 'cc' ORDER BY id DESC", userid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]model.ProcActorRow, 0)
	for rows.Next() {
		a, err := scanActor(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *a)
	}
	return out, rows.Err()
}

func ListDoneForUser(q DBTX, userid int64) ([]model.ProcActorRow, error) {
	rows, err := q.Query(
		`SELECT `+actorCols+` FROM proc_actor
		 WHERE userid = ? AND role IN ('approver', 'addsign')
		   AND action NOT IN ('pending', 'voided', 'skipped') AND is_system = 0
		 ORDER BY id DESC`,
		userid,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]model.ProcActorRow, 0)
	for rows.Next() {
		a, err := scanActor(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *a)
	}
	return out, rows.Err()
}

// TaskHasAddsign reports whether a task has any addsign actors attached.
func TaskHasAddsign(q DBTX, taskID int64) (bool, error) {
	var one int
	err := q.QueryRow("SELECT 1 FROM proc_actor WHERE task_id = ? AND role = 'addsign' LIMIT 1", taskID).Scan(&one)
	if err == sql.ErrNoRows {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

// ───────────────────────── proc_event ─────────────────────────

type ProcEventInput struct {
	InstID      int64
	TaskID      *int64
	ActorID     int64
	Action      string
	Remark      *string
	Attachments []model.CommentImage
}

func scanEvent(scanner interface{ Scan(...any) error }) (*model.ProcEventRow, error) {
	var e model.ProcEventRow
	var taskID sql.NullInt64
	var remark, atts sql.NullString
	err := scanner.Scan(&e.ID, &e.InstID, &taskID, &e.ActorID, &e.Action, &remark, &atts, &e.CreatedAt)
	if err != nil {
		return nil, err
	}
	if taskID.Valid {
		v := taskID.Int64
		e.TaskID = &v
	}
	if remark.Valid {
		v := remark.String
		e.Remark = &v
	}
	if atts.Valid && atts.String != "" {
		var parsed []model.CommentImage
		if json.Unmarshal([]byte(atts.String), &parsed) == nil && len(parsed) > 0 {
			e.Attachments = parsed
		}
	}
	return &e, nil
}

func AddEvent(q DBTX, in ProcEventInput) (*model.ProcEventRow, error) {
	var atts *string
	if len(in.Attachments) > 0 {
		raw, _ := json.Marshal(in.Attachments)
		s := string(raw)
		atts = &s
	}
	res, err := q.Exec(
		`INSERT INTO proc_event (inst_id, task_id, actor_id, action, remark, attachments)
		 VALUES (?, ?, ?, ?, ?, ?)`,
		in.InstID, in.TaskID, in.ActorID, in.Action, in.Remark, atts,
	)
	if err != nil {
		return nil, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return nil, err
	}
	return scanEvent(q.QueryRow("SELECT id, inst_id, task_id, actor_id, action, remark, attachments, created_at FROM proc_event WHERE id = ?", id))
}

func ListEventsByInst(q DBTX, instID int64) ([]model.ProcEventRow, error) {
	rows, err := q.Query(
		"SELECT id, inst_id, task_id, actor_id, action, remark, attachments, created_at FROM proc_event WHERE inst_id = ? ORDER BY created_at ASC, id ASC",
		instID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]model.ProcEventRow, 0)
	for rows.Next() {
		e, err := scanEvent(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *e)
	}
	return out, rows.Err()
}

type LastDecision struct {
	ActorID int64
	Action  string
	Remark  *string
}

func LastDecisionByInst(q DBTX) (map[int64]LastDecision, error) {
	rows, err := q.Query(
		`SELECT inst_id, actor_id, action, remark FROM proc_event
		 WHERE action IN ('approve','reject','return','withdraw','archive','void')
		 ORDER BY id ASC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make(map[int64]LastDecision)
	for rows.Next() {
		var instID, actorID int64
		var action string
		var remark sql.NullString
		if err := rows.Scan(&instID, &actorID, &action, &remark); err != nil {
			return nil, err
		}
		var rPtr *string
		if remark.Valid {
			v := remark.String
			rPtr = &v
		}
		out[instID] = LastDecision{ActorID: actorID, Action: action, Remark: rPtr}
	}
	return out, rows.Err()
}

// ───────────────────────── proc_attachment ─────────────────────────

type ProcAttachmentInput struct {
	InstID     int64
	FieldKey   *string
	FileID     *int64
	LocalPath  *string
	URL        *string
	Name       *string
	Size       *int64
	Ext        *string
	Mime       *string
	UploadedBy int64
}

func AddAttachment(q DBTX, in ProcAttachmentInput) error {
	_, err := q.Exec(
		`INSERT INTO proc_attachment (inst_id, field_key, file_id, local_path, url, name, size, ext, mime, uploaded_by)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		in.InstID, in.FieldKey, in.FileID, in.LocalPath, in.URL, in.Name, in.Size, in.Ext, in.Mime, in.UploadedBy,
	)
	return err
}

func ListAttachmentsByInst(q DBTX, instID int64) ([]model.ProcAttachmentRow, error) {
	rows, err := q.Query(
		"SELECT id, inst_id, field_key, file_id, local_path, url, name, size, ext, mime, uploaded_by, created_at FROM proc_attachment WHERE inst_id = ? ORDER BY id ASC",
		instID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]model.ProcAttachmentRow, 0)
	for rows.Next() {
		var a model.ProcAttachmentRow
		var fieldKey, localPath, u, name, ext, mime sql.NullString
		var fileID, size sql.NullInt64
		if err := rows.Scan(&a.ID, &a.InstID, &fieldKey, &fileID, &localPath, &u, &name, &size, &ext, &mime, &a.UploadedBy, &a.CreatedAt); err != nil {
			return nil, err
		}
		if fieldKey.Valid {
			v := fieldKey.String
			a.FieldKey = &v
		}
		if fileID.Valid {
			v := fileID.Int64
			a.FileID = &v
		}
		if localPath.Valid {
			v := localPath.String
			a.LocalPath = &v
		}
		if u.Valid {
			v := u.String
			a.URL = &v
		}
		if name.Valid {
			v := name.String
			a.Name = &v
		}
		if size.Valid {
			v := size.Int64
			a.Size = &v
		}
		if ext.Valid {
			v := ext.String
			a.Ext = &v
		}
		if mime.Valid {
			v := mime.String
			a.Mime = &v
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// ───────────────────────── proc_msg ─────────────────────────

type ProcMsgInput struct {
	InstID   int64
	TaskID   *int64
	UserID   int64
	DialogID *int64
	MsgID    *int64
	Kind     string
}

func AddMsg(q DBTX, in ProcMsgInput) error {
	_, err := q.Exec(
		"INSERT INTO proc_msg (inst_id, task_id, userid, dialog_id, msg_id, kind) VALUES (?, ?, ?, ?, ?, ?)",
		in.InstID, in.TaskID, in.UserID, in.DialogID, in.MsgID, in.Kind,
	)
	return err
}

func DeleteMsgsByInst(q DBTX, instID int64, kind string) error {
	if kind != "" {
		_, err := q.Exec("DELETE FROM proc_msg WHERE inst_id = ? AND kind = ?", instID, kind)
		return err
	}
	_, err := q.Exec("DELETE FROM proc_msg WHERE inst_id = ?", instID)
	return err
}

// ───────────────────────── sys_settings ─────────────────────────

func GetSetting(q DBTX, key string) (string, bool, error) {
	var val string
	err := q.QueryRow("SELECT value FROM sys_settings WHERE key = ?", key).Scan(&val)
	if err == sql.ErrNoRows {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return val, true, nil
}

func SetSetting(q DBTX, key string, value *string) error {
	if value == nil {
		_, err := q.Exec("DELETE FROM sys_settings WHERE key = ?", key)
		return err
	}
	_, err := q.Exec(
		`INSERT INTO sys_settings (key, value) VALUES (?, ?)
		 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
		key, *value,
	)
	return err
}

func IsNotifyEnabled(q DBTX) bool {
	val, ok, err := GetSetting(q, SettingNotifyEnabled)
	if err != nil || !ok {
		return true
	}
	return val != "0"
}

// ───────────────────────── proc_category ─────────────────────────

func ListCategories(q DBTX) ([]model.CategoryItem, error) {
	rows, err := q.Query("SELECT code, name, sort_order FROM proc_category ORDER BY sort_order ASC, rowid ASC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]model.CategoryItem, 0)
	for rows.Next() {
		var c model.CategoryItem
		var name sql.NullString
		if err := rows.Scan(&c.Code, &name, &c.SortOrder); err != nil {
			return nil, err
		}
		if name.Valid {
			v := name.String
			c.Name = &v
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

type SaveCategoryInput struct {
	Code string
	Name *string
}

func SaveCategories(conn *sql.DB, items []SaveCategoryInput) ([]model.CategoryItem, error) {
	tx, err := conn.Begin()
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	existing, err := ListCategories(tx)
	if err != nil {
		return nil, err
	}
	oldCodes := make(map[string]bool, len(existing))
	for _, c := range existing {
		oldCodes[c.Code] = true
	}

	type norm struct {
		code string
		name *string
		sort int
	}
	normalized := make([]norm, len(items))
	nextCodes := make(map[string]bool, len(items))
	for i, item := range items {
		code := strings.TrimSpace(item.Code)
		if code == "" {
			code = "cat_" + strings.ReplaceAll(uuid.NewString(), "-", "")[:10]
		}
		var namePtr *string
		if item.Name != nil && strings.TrimSpace(*item.Name) != "" {
			v := strings.TrimSpace(*item.Name)
			namePtr = &v
		}
		normalized[i] = norm{code: code, name: namePtr, sort: (i + 1) * 10}
		nextCodes[code] = true
	}

	removedCodes := make(map[string]bool)
	for code := range oldCodes {
		if !nextCodes[code] && code != "other" {
			removedCodes[code] = true
		}
	}

	if len(removedCodes) > 0 {
		rows, err := tx.Query("SELECT id, category FROM proc_def")
		if err != nil {
			return nil, err
		}
		var toReassign []int64
		for rows.Next() {
			var id int64
			var cat string
			if err := rows.Scan(&id, &cat); err != nil {
				rows.Close()
				return nil, err
			}
			mapped := categories.GroupOf(cat, oldCodes)
			if removedCodes[cat] || removedCodes[mapped] {
				toReassign = append(toReassign, id)
			}
		}
		rows.Close()
		for _, id := range toReassign {
			if _, err := tx.Exec("UPDATE proc_def SET category = 'other', updated_at = datetime('now') WHERE id = ?", id); err != nil {
				return nil, err
			}
		}
	}

	if _, err := tx.Exec("DELETE FROM proc_category"); err != nil {
		return nil, err
	}
	for _, c := range normalized {
		if _, err := tx.Exec("INSERT INTO proc_category (code, name, sort_order) VALUES (?, ?, ?)", c.code, c.name, c.sort); err != nil {
			return nil, err
		}
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return ListCategories(conn)
}

// IsUploadReferenced checks whether a local upload URL is still referenced in any table.
func IsUploadReferenced(q DBTX, url string) (bool, error) {
	var one int
	if err := q.QueryRow("SELECT 1 FROM proc_attachment WHERE url = ? LIMIT 1", url).Scan(&one); err == nil {
		return true, nil
	}
	if err := q.QueryRow("SELECT 1 FROM proc_event WHERE attachments IS NOT NULL AND instr(attachments, ?) > 0 LIMIT 1", url).Scan(&one); err == nil {
		return true, nil
	}
	if err := q.QueryRow("SELECT 1 FROM proc_inst WHERE instr(form_data, ?) > 0 LIMIT 1", url).Scan(&one); err == nil {
		return true, nil
	}
	return false, nil
}
