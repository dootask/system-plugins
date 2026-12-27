package export

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/xuri/excelize/v2"

	"dootask-approve/internal/categories"
	"dootask-approve/internal/dootask"
	"dootask-approve/internal/form"
	"dootask-approve/internal/i18n"
	"dootask-approve/internal/model"
	"dootask-approve/internal/repo"
)

const ExportLimit = 10000

var validStatuses = map[string]bool{
	"voided": true, "running": true, "approved": true,
	"rejected": true, "withdrawn": true, "archived": true, "draft": true,
}

var statusKeys = map[string]bool{
	"draft": true, "running": true, "approved": true,
	"rejected": true, "withdrawn": true, "archived": true,
}

var decisionKeys = map[string]bool{
	"approve": true, "reject": true, "return": true, "withdraw": true, "archive": true,
}

// ParseStatuses parses a comma-separated status query string against the allowlist.
func ParseStatuses(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		s := strings.TrimSpace(p)
		if validStatuses[s] {
			out = append(out, s)
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func statusLabel(s string, t i18n.TFunc) string {
	if s == "voided" {
		return t("adminInst.voided")
	}
	if statusKeys[s] {
		return t("server.export.status." + s)
	}
	return s
}

func decisionLabel(a string, t i18n.TFunc) string {
	if a == "void" {
		return t("adminInst.voidEvent")
	}
	if decisionKeys[a] {
		return t("server.export.decision." + a)
	}
	return a
}

func parseTS(s string) (time.Time, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return time.Time{}, false
	}
	for _, layout := range []string{
		"2006-01-02 15:04:05",
		"2006-01-02T15:04:05",
	} {
		if ts, err := time.ParseInLocation(layout, s, time.UTC); err == nil {
			return ts, true
		}
	}
	if ts, err := time.Parse(time.RFC3339, s); err == nil {
		return ts, true
	}
	return time.Time{}, false
}

// formatLocalTime converts a stored UTC timestamp string into the process's local timezone (TZ).
func formatLocalTime(s string) string {
	ts, ok := parseTS(s)
	if !ok {
		return s
	}
	return ts.In(time.Local).Format("2006-01-02 15:04:05")
}

func fmtDuration(from string, to *string, t i18n.TFunc) string {
	if to == nil || *to == "" {
		return ""
	}
	a, okA := parseTS(from)
	b, okB := parseTS(*to)
	if !okA || !okB || b.Before(a) {
		return ""
	}
	mins := int(math.Round(b.Sub(a).Minutes()))
	d := mins / 1440
	mins -= d * 1440
	h := mins / 60
	m := mins - h*60
	parts := make([]string, 0, 3)
	if d > 0 {
		parts = append(parts, t("server.export.dur.day", i18n.Params{"n": d}))
	}
	if h > 0 {
		parts = append(parts, t("server.export.dur.hour", i18n.Params{"n": h}))
	}
	if m > 0 || len(parts) == 0 {
		parts = append(parts, t("server.export.dur.min", i18n.Params{"n": m}))
	}
	return strings.Join(parts, "")
}

type fmtCtx struct {
	nick      func(int64) string
	deptNames map[int64]string
	t         i18n.TFunc
}

func optMatch(optVal, actual any) bool {
	if optVal == actual {
		return true
	}
	if fa, okA := form.ToFloat64(optVal); okA {
		if fb, okB := form.ToFloat64(actual); okB {
			return fa == fb
		}
	}
	return false
}

func formatField(f model.FieldDef, val any, ctx fmtCtx) any {
	if val == nil {
		return ""
	}
	if s, ok := val.(string); ok && s == "" {
		return ""
	}
	switch f.Type {
	case "number", "money":
		if n, ok := form.ToFloat64(val); ok {
			return n
		}
		return fmt.Sprint(val)
	case "select":
		for _, o := range f.Options {
			if optMatch(o.Value, val) {
				return o.Label
			}
		}
		return fmt.Sprint(val)
	case "multiselect":
		arr, ok := val.([]any)
		if !ok {
			arr = []any{val}
		}
		parts := make([]string, 0, len(arr))
		for _, v := range arr {
			lbl := fmt.Sprint(v)
			for _, o := range f.Options {
				if optMatch(o.Value, v) {
					lbl = o.Label
					break
				}
			}
			parts = append(parts, lbl)
		}
		return strings.Join(parts, "、")
	case "daterange":
		if arr, ok := val.([]any); ok {
			parts := make([]string, 0, len(arr))
			for _, v := range arr {
				if v != nil && fmt.Sprint(v) != "" {
					parts = append(parts, fmt.Sprint(v))
				}
			}
			return strings.Join(parts, " ~ ")
		}
		return fmt.Sprint(val)
	case "user":
		arr, ok := val.([]any)
		if !ok {
			arr = []any{val}
		}
		parts := make([]string, 0, len(arr))
		for _, v := range arr {
			if n, ok := form.ToFloat64(v); ok {
				parts = append(parts, ctx.nick(int64(n)))
			}
		}
		return strings.Join(parts, "、")
	case "dept":
		arr, ok := val.([]any)
		if !ok {
			arr = []any{val}
		}
		parts := make([]string, 0, len(arr))
		for _, v := range arr {
			idStr := fmt.Sprint(v)
			if n, ok := form.ToFloat64(v); ok {
				if name, found := ctx.deptNames[int64(n)]; found {
					parts = append(parts, name)
					continue
				}
			}
			parts = append(parts, ctx.t("server.export.deptFallback", i18n.Params{"id": idStr}))
		}
		return strings.Join(parts, "、")
	case "file":
		arr, ok := val.([]any)
		if !ok {
			return ""
		}
		parts := make([]string, 0, len(arr))
		for _, item := range arr {
			if m, ok := item.(map[string]any); ok {
				if name, ok := m["name"].(string); ok && name != "" {
					parts = append(parts, name)
				}
			}
		}
		return strings.Join(parts, "、")
	case "table":
		arr, ok := val.([]any)
		if !ok || len(arr) == 0 {
			return ""
		}
		return ctx.t("server.export.tableRows", i18n.Params{"n": len(arr)})
	default:
		return fmt.Sprint(val)
	}
}

var unsafeFilenameRE = regexp.MustCompile(`[\\/:*?"<>|\x00-\x1f]`)

// SanitizeFilename removes path/header injection characters and limits length to 120 runes.
func SanitizeFilename(name string) string {
	s := strings.TrimSpace(unsafeFilenameRE.ReplaceAllString(name, ""))
	runes := []rune(s)
	if len(runes) > 120 {
		s = string(runes[:120])
	}
	return s
}

// BuildXLSX generates the XLSX workbook for the filtered instances and returns (bytes, rowCount, total, error).
func BuildXLSX(
	ctx context.Context,
	conn *sql.DB,
	dt *dootask.Client,
	token string,
	filter repo.ExportFilter,
	t i18n.TFunc,
) ([]byte, int, int, error) {
	if filter.Limit <= 0 {
		filter.Limit = ExportLimit
	}
	total, err := repo.CountForExport(conn, filter)
	if err != nil {
		return nil, 0, 0, err
	}
	rows, err := repo.ListForExport(conn, filter)
	if err != nil {
		return nil, 0, 0, err
	}

	var expandFields []model.FieldDef
	var selectedDef *model.ProcDefRow
	if filter.DefID > 0 {
		selectedDef, _ = repo.GetDef(conn, filter.DefID)
		if selectedDef != nil {
			var schema model.FormSchema
			if json.Unmarshal([]byte(selectedDef.FormSchema), &schema) == nil {
				for _, f := range schema {
					if f.Type != "desc" {
						expandFields = append(expandFields, f)
					}
				}
			}
		}
	}

	decisions, _ := repo.LastDecisionByInst(conn)
	userIDSet := make(map[int64]bool)
	formDataCache := make(map[int64]map[string]any, len(rows))
	for _, r := range rows {
		userIDSet[r.InitiatorID] = true
		if dec, ok := decisions[r.ID]; ok {
			userIDSet[dec.ActorID] = true
		}
		if len(expandFields) > 0 {
			fd := make(map[string]any)
			_ = json.Unmarshal([]byte(r.FormData), &fd)
			formDataCache[r.ID] = fd
			for _, f := range expandFields {
				if f.Type == "user" {
					v := fd[f.Key]
					var arr []any
					if a, ok := v.([]any); ok {
						arr = a
					} else if v != nil {
						arr = []any{v}
					}
					for _, x := range arr {
						if n, ok := form.ToFloat64(x); ok && n > 0 {
							userIDSet[int64(n)] = true
						}
					}
				}
			}
		}
	}

	userIDs := make([]int64, 0, len(userIDSet))
	for uid := range userIDSet {
		userIDs = append(userIDs, uid)
	}
	var users map[int64]model.UserLite
	var deptNames map[int64]string
	if dt != nil {
		users = dt.ResolveUsers(ctx, userIDs, token)
		deptNames = dt.FetchDepartmentNames(ctx, token)
	} else {
		users = map[int64]model.UserLite{}
		deptNames = map[int64]string{}
	}

	nick := func(id int64) string {
		if u, ok := users[id]; ok {
			return u.Nickname
		}
		return t("server.export.userFallback", i18n.Params{"id": id})
	}
	fctx := fmtCtx{nick: nick, deptNames: deptNames, t: t}

	f := excelize.NewFile()
	defer func() { _ = f.Close() }()

	sheet := t("server.export.sheet")
	if sheet == "" {
		sheet = "Approval Data"
	}
	defaultSheet := f.GetSheetName(0)
	_ = f.SetSheetName(defaultSheet, sheet)

	headers := []string{
		t("server.export.h.id"),
		t("server.export.h.title"),
		t("server.export.h.template"),
		t("server.export.h.category"),
		t("server.export.h.initiator"),
		t("server.export.h.dept"),
		t("server.export.h.status"),
		t("server.export.h.createdAt"),
		t("server.export.h.finishedAt"),
		t("server.export.h.duration"),
		t("server.export.h.lastHandler"),
		t("server.export.h.lastComment"),
	}
	for _, ef := range expandFields {
		headers = append(headers, ef.Label)
	}

	headerVals := make([]any, len(headers))
	for i, h := range headers {
		headerVals[i] = h
	}
	_ = f.SetSheetRow(sheet, "A1", &headerVals)
	boldStyle, _ := f.NewStyle(&excelize.Style{Font: &excelize.Font{Bold: true}})
	lastCol, _ := excelize.ColumnNumberToName(len(headers))
	_ = f.SetCellStyle(sheet, "A1", lastCol+"1", boldStyle)
	_ = f.SetPanes(sheet, &excelize.Panes{
		Freeze: true,
		YSplit: 1,
		ActivePane: "bottomLeft",
		TopLeftCell: "A2",
	})
	_ = f.AutoFilter(sheet, "A1:"+lastCol+"1", nil)

	cats, _ := repo.ListCategories(conn)
	defCache := make(map[int64]*model.ProcDefRow)
	getDefCached := func(id int64) *model.ProcDefRow {
		if d, ok := defCache[id]; ok {
			return d
		}
		d, _ := repo.GetDef(conn, id)
		defCache[id] = d
		return d
	}

	for idx, r := range rows {
		d := selectedDef
		if filter.DefID <= 0 {
			d = getDefCached(r.DefID)
		}
		fd, ok := formDataCache[r.ID]
		if !ok {
			fd = make(map[string]any)
			_ = json.Unmarshal([]byte(r.FormData), &fd)
		}
		defName := ""
		catLabel := ""
		if d != nil {
			defName = d.Name
			catLabel = categories.ResolveLabel(d.Category, cats, t)
		}
		deptName := ""
		if r.DeptID != nil {
			deptName = deptNames[*r.DeptID]
		}
		finStr := ""
		if r.FinishedAt != nil && *r.FinishedAt != "" {
			finStr = formatLocalTime(*r.FinishedAt)
		}
		lastHandler := ""
		lastComment := ""
		if dec, hasDec := decisions[r.ID]; hasDec {
			lastHandler = t("server.export.decisionWrap", i18n.Params{
				"name":     nick(dec.ActorID),
				"decision": decisionLabel(dec.Action, t),
			})
			if dec.Remark != nil {
				lastComment = *dec.Remark
			}
		}

		rowVals := make([]any, 0, len(headers))
		rowVals = append(rowVals,
			r.ID,
			r.Title,
			defName,
			catLabel,
			nick(r.InitiatorID),
			deptName,
			statusLabel(r.Status, t),
			formatLocalTime(r.CreatedAt),
			finStr,
			fmtDuration(r.CreatedAt, r.FinishedAt, t),
			lastHandler,
			lastComment,
		)
		for _, ef := range expandFields {
			rowVals = append(rowVals, formatField(ef, fd[ef.Key], fctx))
		}
		_ = f.SetSheetRow(sheet, "A"+strconv.Itoa(idx+2), &rowVals)
	}

	// Column widths matching export.ts (0-indexed: 1,11 -> 32; 2,7,8,10 -> 20; others -> 14)
	for i := 0; i < len(headers); i++ {
		colName, _ := excelize.ColumnNumberToName(i + 1)
		w := 14.0
		switch i {
		case 1, 11:
			w = 32.0
		case 2, 7, 8, 10:
			w = 20.0
		}
		_ = f.SetColWidth(sheet, colName, colName, w)
	}

	var buf bytes.Buffer
	if err := f.Write(&buf); err != nil {
		return nil, 0, 0, err
	}
	return buf.Bytes(), len(rows), total, nil
}
