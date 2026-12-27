package notify

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"dootask-approve/internal/dootask"
	"dootask-approve/internal/i18n"
	"dootask-approve/internal/model"
	"dootask-approve/internal/repo"
)

var datePrefixRE = regexp.MustCompile(`^(\d{4})-(\d{2})-(\d{2})`)

var cardFrom = map[string]string{
	"reviewer": "/todo",
	"cc":       "/cc",
	"result":   "/mine",
}

// Notifier dispatches approval-alert bot cards to DooTask and records proc_msg rows.
type Notifier struct {
	client *dootask.Client
}

// New creates a Notifier.
func New(client *dootask.Client) *Notifier {
	return &Notifier{client: client}
}

func weekOf(s string, t i18n.TFunc) string {
	m := datePrefixRE.FindStringSubmatch(s)
	if len(m) != 4 {
		return ""
	}
	y, _ := strconv.Atoi(m[1])
	mo, _ := strconv.Atoi(m[2])
	d, _ := strconv.Atoi(m[3])
	dt := time.Date(y, time.Month(mo), d, 0, 0, 0, 0, time.Local)
	return t(fmt.Sprintf("server.week.%d", int(dt.Weekday())))
}

func strField(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	if s, ok := m[key].(string); ok {
		return s
	}
	return ""
}

func formLines(inst *model.ProcInstRow, t i18n.TFunc) []string {
	var form map[string]any
	_ = json.Unmarshal([]byte(inst.FormData), &form)

	lines := make([]string, 0, 4)
	typ := strField(form, "leaveType")
	if typ == "" {
		typ = strField(form, "type")
	}
	if typ != "" {
		lines = append(lines, t("server.notify.type", i18n.Params{"value": typ}))
	}
	if st := strField(form, "startTime"); st != "" {
		w := weekOf(st, t)
		val := st
		if w != "" {
			val = fmt.Sprintf("%s (%s)", st, w)
		}
		lines = append(lines, t("server.notify.start", i18n.Params{"value": val}))
	}
	if et := strField(form, "endTime"); et != "" {
		w := weekOf(et, t)
		val := et
		if w != "" {
			val = fmt.Sprintf("%s (%s)", et, w)
		}
		lines = append(lines, t("server.notify.end", i18n.Params{"value": val}))
	}
	desc := strField(form, "reason")
	if desc == "" {
		desc = strField(form, "description")
	}
	if desc != "" {
		lines = append(lines, t("server.notify.reason", i18n.Params{"value": desc}))
	}
	return lines
}

func (n *Notifier) nameOf(ctx context.Context, userID int64, token string) string {
	if n.client == nil {
		return fmt.Sprintf("用户#%d", userID)
	}
	m := n.client.ResolveUsers(ctx, []int64{userID}, token)
	if u, ok := m[userID]; ok {
		return u.Nickname
	}
	return fmt.Sprintf("用户#%d", userID)
}

func (n *Notifier) sendCard(
	ctx context.Context,
	conn *sql.DB,
	inst *model.ProcInstRow,
	userid int64,
	title string,
	bodyLines []string,
	kind string,
	token string,
	t i18n.TFunc,
	taskID *int64,
) {
	if n.client == nil || token == "" {
		return
	}
	parts := make([]string, 0, 3)
	parts = append(parts, "**"+title+"**")
	if body := strings.Join(bodyLines, "\n"); body != "" {
		parts = append(parts, body)
	}
	parts = append(parts, dootask.BuildDetailCard(inst.ID, t("server.notify.viewDetail"), cardFrom[kind]))
	text := strings.Join(parts, "\n\n")

	sent := n.client.SendApprovalCard(ctx, userid, text, token)
	if sent != nil {
		_ = repo.AddMsg(conn, repo.ProcMsgInput{
			InstID:   inst.ID,
			TaskID:   taskID,
			UserID:   userid,
			DialogID: sent.DialogID,
			MsgID:    sent.MsgID,
			Kind:     kind,
		})
	}
}

func uniqueCcUserIDs(conn *sql.DB, instID int64, excludeUserID int64) []int64 {
	actors, err := repo.ListActorsByInst(conn, instID)
	if err != nil {
		return nil
	}
	seen := make(map[int64]bool)
	out := make([]int64, 0)
	for _, a := range actors {
		if a.Role != "cc" {
			continue
		}
		if excludeUserID != 0 && a.UserID == excludeUserID {
			continue
		}
		if seen[a.UserID] {
			continue
		}
		seen[a.UserID] = true
		out = append(out, a.UserID)
	}
	return out
}

// NotifyOnStart notifies pending approvers and CC recipients after an approval starts.
func (n *Notifier) NotifyOnStart(ctx context.Context, conn *sql.DB, instID int64, token string, t i18n.TFunc) {
	if !repo.IsNotifyEnabled(conn) {
		return
	}
	inst, _ := repo.GetInst(conn, instID)
	if inst == nil {
		return
	}
	def, _ := repo.GetDef(conn, inst.DefID)
	defName := ""
	if def != nil {
		defName = def.Name
	}
	task, _ := repo.GetActiveTask(conn, instID)
	var approvers []int64
	if task != nil {
		pending, _ := repo.ListPendingByTask(conn, task.ID)
		for _, a := range pending {
			approvers = append(approvers, a.UserID)
		}
	}
	ccs := uniqueCcUserIDs(conn, instID, 0)
	autoApproved := inst.State == model.InstStateApproved

	applicant := n.nameOf(ctx, inst.InitiatorID, token)
	body := make([]string, 0, 6)
	body = append(body, t("server.notify.applicant", i18n.Params{"name": applicant}))
	if autoApproved {
		body = append(body, t("server.notify.status", i18n.Params{"value": t("server.notify.approved")}))
	}
	body = append(body, formLines(inst, t)...)

	var wg sync.WaitGroup
	var taskIDPtr *int64
	if task != nil {
		id := task.ID
		taskIDPtr = &id
	}
	for _, uid := range approvers {
		wg.Add(1)
		go func(u int64) {
			defer wg.Done()
			n.sendCard(ctx, conn, inst, u, t("server.notify.toReview", i18n.Params{"applicant": applicant, "defName": defName}), body, "reviewer", token, t, taskIDPtr)
		}(uid)
	}
	for _, uid := range ccs {
		wg.Add(1)
		go func(u int64) {
			defer wg.Done()
			key := "server.notify.cc"
			if autoApproved {
				key = "server.notify.ccApproved"
			}
			n.sendCard(ctx, conn, inst, u, t(key, i18n.Params{"applicant": applicant, "defName": defName}), body, "cc", token, t, nil)
		}(uid)
	}
	wg.Wait()
}

// NotifyOnAdvance notifies new task approvers and newly added CC recipients after progression.
func (n *Notifier) NotifyOnAdvance(ctx context.Context, conn *sql.DB, instID int64, prevTaskID *int64, token string, t i18n.TFunc, prevCc map[int64]bool) {
	if !repo.IsNotifyEnabled(conn) {
		return
	}
	inst, _ := repo.GetInst(conn, instID)
	if inst == nil {
		return
	}
	task, _ := repo.GetActiveTask(conn, instID)
	var approvers []int64
	if task != nil && (prevTaskID == nil || task.ID != *prevTaskID) {
		pending, _ := repo.ListPendingByTask(conn, task.ID)
		for _, a := range pending {
			approvers = append(approvers, a.UserID)
		}
	}
	var newCcs []int64
	if inst.State != model.InstStateApproved && prevCc != nil {
		for _, uid := range uniqueCcUserIDs(conn, instID, 0) {
			if !prevCc[uid] {
				newCcs = append(newCcs, uid)
			}
		}
	}
	if len(approvers) == 0 && len(newCcs) == 0 {
		return
	}

	def, _ := repo.GetDef(conn, inst.DefID)
	defName := ""
	if def != nil {
		defName = def.Name
	}
	applicant := n.nameOf(ctx, inst.InitiatorID, token)
	body := append([]string{t("server.notify.applicant", i18n.Params{"name": applicant})}, formLines(inst, t)...)

	var wg sync.WaitGroup
	var taskIDPtr *int64
	if task != nil {
		id := task.ID
		taskIDPtr = &id
	}
	for _, uid := range approvers {
		wg.Add(1)
		go func(u int64) {
			defer wg.Done()
			n.sendCard(ctx, conn, inst, u, t("server.notify.toReview", i18n.Params{"applicant": applicant, "defName": defName}), body, "reviewer", token, t, taskIDPtr)
		}(uid)
	}
	for _, uid := range newCcs {
		wg.Add(1)
		go func(u int64) {
			defer wg.Done()
			n.sendCard(ctx, conn, inst, u, t("server.notify.cc", i18n.Params{"applicant": applicant, "defName": defName}), body, "cc", token, t, nil)
		}(uid)
	}
	wg.Wait()
}

// NotifyResult notifies the initiator (and CCs on approval) when an instance finishes approved or rejected.
func (n *Notifier) NotifyResult(ctx context.Context, conn *sql.DB, instID int64, token string, t i18n.TFunc) {
	if !repo.IsNotifyEnabled(conn) {
		return
	}
	inst, _ := repo.GetInst(conn, instID)
	if inst == nil {
		return
	}
	var passed bool
	switch inst.State {
	case model.InstStateApproved:
		passed = true
	case model.InstStateRejected:
		passed = false
	default:
		return
	}

	def, _ := repo.GetDef(conn, inst.DefID)
	defName := ""
	if def != nil {
		defName = def.Name
	}

	events, _ := repo.ListEventsByInst(conn, instID)
	var handler string
	for i := len(events) - 1; i >= 0; i-- {
		if events[i].Action == "approve" || events[i].Action == "reject" {
			handler = n.nameOf(ctx, events[i].ActorID, token)
			break
		}
	}

	statusText := t("server.notify.rejected")
	if passed {
		statusText = t("server.notify.approved")
	}
	baseBody := []string{t("server.notify.status", i18n.Params{"value": statusText})}
	if handler != "" {
		baseBody = append(baseBody, t("server.notify.handler", i18n.Params{"name": handler}))
	}
	baseBody = append(baseBody, formLines(inst, t)...)

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		key := "server.notify.resultRejected"
		if passed {
			key = "server.notify.resultApproved"
		}
		n.sendCard(ctx, conn, inst, inst.InitiatorID, t(key, i18n.Params{"defName": defName}), baseBody, "result", token, t, nil)
	}()

	if passed {
		ccs := uniqueCcUserIDs(conn, instID, inst.InitiatorID)
		if len(ccs) > 0 {
			applicant := n.nameOf(ctx, inst.InitiatorID, token)
			ccBody := append([]string{t("server.notify.applicant", i18n.Params{"name": applicant})}, baseBody...)
			for _, uid := range ccs {
				wg.Add(1)
				go func(u int64) {
					defer wg.Done()
					n.sendCard(ctx, conn, inst, u, t("server.notify.ccApproved", i18n.Params{"applicant": applicant, "defName": defName}), ccBody, "cc", token, t, nil)
				}(uid)
			}
		}
	}
	wg.Wait()
}

// NotifyVoided notifies initiator and CC recipients when an admin voids an approval.
func (n *Notifier) NotifyVoided(ctx context.Context, conn *sql.DB, instID, operatorID int64, reason, token string, t i18n.TFunc) {
	if !repo.IsNotifyEnabled(conn) {
		return
	}
	inst, _ := repo.GetInst(conn, instID)
	if inst == nil {
		return
	}
	def, _ := repo.GetDef(conn, inst.DefID)
	defName := ""
	if def != nil {
		defName = def.Name
	}

	operator := n.nameOf(ctx, operatorID, token)
	applicant := n.nameOf(ctx, inst.InitiatorID, token)
	baseBody := []string{
		t("server.notify.status", i18n.Params{"value": t("server.notify.voidedStatus")}),
		t("server.notify.handler", i18n.Params{"name": operator}),
		t("server.notify.voidReason", i18n.Params{"value": reason}),
	}
	baseBody = append(baseBody, formLines(inst, t)...)

	ccs := uniqueCcUserIDs(conn, instID, inst.InitiatorID)
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		n.sendCard(ctx, conn, inst, inst.InitiatorID, t("server.notify.resultVoided", i18n.Params{"defName": defName}), baseBody, "result", token, t, nil)
	}()
	ccBody := append([]string{t("server.notify.applicant", i18n.Params{"name": applicant})}, baseBody...)
	for _, uid := range ccs {
		wg.Add(1)
		go func(u int64) {
			defer wg.Done()
			n.sendCard(ctx, conn, inst, u, t("server.notify.ccVoided", i18n.Params{"applicant": applicant, "defName": defName}), ccBody, "cc", token, t, nil)
		}(uid)
	}
	wg.Wait()
}
