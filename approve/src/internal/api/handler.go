package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"dootask-approve/internal/auth"
	"dootask-approve/internal/backup"
	"dootask-approve/internal/categories"
	"dootask-approve/internal/config"
	"dootask-approve/internal/db"
	"dootask-approve/internal/dootask"
	"dootask-approve/internal/download"
	"dootask-approve/internal/engine"
	"dootask-approve/internal/export"
	"dootask-approve/internal/form"
	"dootask-approve/internal/i18n"
	"dootask-approve/internal/migrate"
	"dootask-approve/internal/model"
	"dootask-approve/internal/notify"
	"dootask-approve/internal/repo"
	"dootask-approve/internal/seed"
	"dootask-approve/internal/uploads"
)

const apiPrefix = "/apps/approve/api"

var (
	categoryCodeRE = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,40}$`)
	validActions   = map[string]bool{
		"approve": true, "reject": true, "return": true,
		"withdraw": true, "transfer": true, "addsign": true,
	}
	deletableStatuses = map[string]bool{
		"voided": true, "withdrawn": true, "rejected": true,
	}
)

// Handler serves all /apps/approve/api/* endpoints.
type Handler struct {
	cfg      config.Config
	dbMgr    *db.Manager
	auth     *auth.Authenticator
	dootask  *dootask.Client
	uploads  *uploads.Store
	download *download.Store
	backup   *backup.Service
	notifier *notify.Notifier
	mux      *http.ServeMux
}

// NewHandler wires all 27 API routes and dependencies.
func NewHandler(
	cfg config.Config,
	dbMgr *db.Manager,
	authenticator *auth.Authenticator,
	dtClient *dootask.Client,
) *Handler {
	upStore := uploads.NewStore(cfg.UploadDir)
	dlStore := download.NewStore()
	bkSvc := backup.NewService(dbMgr, cfg.DataDir, cfg.UploadDir)
	ntf := notify.New(dtClient)

	h := &Handler{
		cfg:      cfg,
		dbMgr:    dbMgr,
		auth:     authenticator,
		dootask:  dtClient,
		uploads:  upStore,
		download: dlStore,
		backup:   bkSvc,
		notifier: ntf,
		mux:      http.NewServeMux(),
	}
	h.registerRoutes()
	return h
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h.mux.ServeHTTP(w, r)
}

func (h *Handler) registerRoutes() {
	m := h.mux

	// Healthcheck (no auth)
	m.HandleFunc("GET /api/ping", h.handlePing)
	m.HandleFunc("GET "+apiPrefix+"/ping", h.handlePing)

	// High-entropy random downloads / local uploads (no auth)
	m.HandleFunc("GET "+apiPrefix+"/downloads/{id}", h.handleDownload)
	m.HandleFunc("GET "+apiPrefix+"/uploads/{name}", h.handleServeUpload)

	// Identity & overview
	m.HandleFunc("GET "+apiPrefix+"/me", h.handleMe)
	m.HandleFunc("GET "+apiPrefix+"/counts", h.handleCounts)
	m.HandleFunc("GET "+apiPrefix+"/stats", h.handleStats)

	// Categories
	m.HandleFunc("GET "+apiPrefix+"/categories", h.handleListCategories)
	m.HandleFunc("PUT "+apiPrefix+"/admin/categories", h.handleSaveCategories)

	// Templates (defs)
	m.HandleFunc("GET "+apiPrefix+"/defs", h.handleListDefs)
	m.HandleFunc("POST "+apiPrefix+"/defs", h.handleCreateDef)
	m.HandleFunc("GET "+apiPrefix+"/defs/{id}", h.handleGetDef)
	m.HandleFunc("PUT "+apiPrefix+"/defs/{id}", h.handleUpdateDef)
	m.HandleFunc("DELETE "+apiPrefix+"/defs/{id}", h.handleDeleteDef)

	// Users & Departments
	m.HandleFunc("GET "+apiPrefix+"/depts", h.handleDepts)
	m.HandleFunc("GET "+apiPrefix+"/users", h.handleUsers)

	// Instances & Tasks
	m.HandleFunc("GET "+apiPrefix+"/insts", h.handleListInsts)
	m.HandleFunc("POST "+apiPrefix+"/insts", h.handleCreateInst)
	m.HandleFunc("GET "+apiPrefix+"/insts/{id}", h.handleGetInst)
	m.HandleFunc("POST "+apiPrefix+"/insts/{id}/comment", h.handleCommentInst)
	m.HandleFunc("POST "+apiPrefix+"/insts/{id}/resubmit", h.handleResubmitInst)
	m.HandleFunc("POST "+apiPrefix+"/tasks/{id}/act", h.handleActTask)

	// Uploads
	m.HandleFunc("GET "+apiPrefix+"/uploads", h.handleUploadLimits)
	m.HandleFunc("POST "+apiPrefix+"/uploads", h.handleUpload)

	// Admin: Instances
	m.HandleFunc("GET "+apiPrefix+"/admin/insts", h.handleAdminListInsts)
	m.HandleFunc("DELETE "+apiPrefix+"/admin/insts/{id}", h.handleAdminDeleteInst)
	m.HandleFunc("POST "+apiPrefix+"/admin/insts/{id}/void", h.handleAdminVoidInst)

	// Admin: Export
	m.HandleFunc("GET "+apiPrefix+"/admin/export", h.handleAdminExport)

	// Admin: Backups
	m.HandleFunc("GET "+apiPrefix+"/admin/backups", h.handleListBackups)
	m.HandleFunc("POST "+apiPrefix+"/admin/backups", h.handleCreateBackup)
	m.HandleFunc("PUT "+apiPrefix+"/admin/backups", h.handleImportBackup)
	m.HandleFunc("GET "+apiPrefix+"/admin/backups/{name}", h.handleDownloadBackup)
	m.HandleFunc("POST "+apiPrefix+"/admin/backups/{name}", h.handleRestoreBackup)
	m.HandleFunc("DELETE "+apiPrefix+"/admin/backups/{name}", h.handleDeleteBackup)

	// Admin: Migrate / Presets / Seed
	m.HandleFunc("GET "+apiPrefix+"/admin/migrate", h.handleGetMigrate)
	m.HandleFunc("POST "+apiPrefix+"/admin/migrate", h.handlePostMigrate)
	m.HandleFunc("GET "+apiPrefix+"/admin/presets", h.handleGetPresets)
	m.HandleFunc("POST "+apiPrefix+"/admin/presets", h.handlePostPresets)
	m.HandleFunc("POST "+apiPrefix+"/admin/seed", h.handlePostSeed)

	// Catch-all for unknown /apps/approve/api/* paths (strictly enforce 401 first, then 404)
	m.HandleFunc(apiPrefix+"/", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := h.requireUser(w, r); !ok {
			return
		}
		writeError(w, http.StatusNotFound, "not found")
	})
}

// ───────────────────────── response & auth helpers ─────────────────────────

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeOK(w http.ResponseWriter, data any) {
	writeJSON(w, http.StatusOK, map[string]any{"data": data})
}

func writeCreated(w http.ResponseWriter, data any) {
	writeJSON(w, http.StatusCreated, map[string]any{"data": data})
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]any{"error": msg})
}

func (h *Handler) requireUser(w http.ResponseWriter, r *http.Request) (*model.AuthUser, bool) {
	u, errMsg := h.auth.RequireUser(r)
	if errMsg != "" {
		writeError(w, http.StatusUnauthorized, errMsg)
		return nil, false
	}
	return u, true
}

func (h *Handler) requireAdmin(w http.ResponseWriter, r *http.Request, msgKey string) (*model.AuthUser, bool) {
	u, ok := h.requireUser(w, r)
	if !ok {
		return nil, false
	}
	if !u.IsAdmin {
		writeError(w, http.StatusForbidden, i18n.ServerT(r)(msgKey))
		return nil, false
	}
	return u, true
}

func parsePositiveID(raw string) (int64, bool) {
	n, err := strconv.ParseInt(strings.TrimSpace(raw), 10, 64)
	return n, err == nil && n > 0
}

func parsePositiveInt(raw string, fallback int) int {
	n, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || n <= 0 {
		return fallback
	}
	return n
}

func readJSONBody(r *http.Request, dst any) error {
	defer r.Body.Close()
	data, err := io.ReadAll(io.LimitReader(r.Body, 10<<20))
	if err != nil {
		return err
	}
	if len(bytes.TrimSpace(data)) == 0 {
		return io.EOF
	}
	return json.Unmarshal(data, dst)
}

func instSummary(row model.ProcInstRow) model.InstSummary {
	return model.InstSummary{
		ID:          row.ID,
		DefID:       row.DefID,
		Title:       row.Title,
		InitiatorID: row.InitiatorID,
		Status:      row.Status,
		State:       row.State,
		CurNodeID:   row.CurNodeID,
		CreatedAt:   row.CreatedAt,
		UpdatedAt:   row.UpdatedAt,
		FinishedAt:  row.FinishedAt,
	}
}

func handleEngineErr(w http.ResponseWriter, err error, t i18n.TFunc, fallbackKey string) {
	var ee *engine.EngineError
	if errors.As(err, &ee) {
		writeError(w, http.StatusBadRequest, t(ee.Key, ee.Params))
		return
	}
	log.Printf("[approve] engine error (%s): %v", fallbackKey, err)
	writeError(w, http.StatusBadRequest, t(fallbackKey))
}

// ───────────────────────── 1. ping / me / counts / stats ─────────────────────────

func (h *Handler) handlePing(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"app":     "approve",
		"version": h.cfg.Version,
	})
}

func (h *Handler) handleMe(w http.ResponseWriter, r *http.Request) {
	u, ok := h.requireUser(w, r)
	if !ok {
		return
	}
	writeOK(w, u)
}

func (h *Handler) handleCounts(w http.ResponseWriter, r *http.Request) {
	u, ok := h.requireUser(w, r)
	if !ok {
		return
	}
	conn := h.dbMgr.DB()
	pending, _ := repo.ListPendingTasksForUser(conn, u.UserID)
	done, _ := repo.ListDoneForUser(conn, u.UserID)
	cc, _ := repo.ListCcForUser(conn, u.UserID)
	mine, _ := repo.ListInstsByInitiator(conn, u.UserID, "")

	todoSet := make(map[int64]struct{}, len(pending))
	for _, t := range pending {
		todoSet[t.InstID] = struct{}{}
	}
	doneSet := make(map[int64]struct{}, len(done))
	for _, a := range done {
		doneSet[a.InstID] = struct{}{}
	}
	ccSet := make(map[int64]struct{}, len(cc))
	for _, a := range cc {
		ccSet[a.InstID] = struct{}{}
	}

	h.SyncUserBadgesAsync(u.UserID)

	writeOK(w, map[string]int{
		"todo": len(todoSet),
		"done": len(doneSet),
		"cc":   len(ccSet),
		"mine": len(mine),
	})
}

func (h *Handler) handleStats(w http.ResponseWriter, r *http.Request) {
	u, ok := h.requireUser(w, r)
	if !ok {
		return
	}
	conn := h.dbMgr.DB()
	scope := "mine"
	if u.IsAdmin {
		scope = "all"
	}
	byStatus, _ := repo.CountByStatus(conn, scope, u.UserID)
	if byStatus == nil {
		byStatus = map[string]int{}
	}
	total := 0
	for _, c := range byStatus {
		total += c
	}
	pending, _ := repo.ListPendingTasksForUser(conn, u.UserID)
	writeOK(w, map[string]any{
		"scope":    scope,
		"total":    total,
		"byStatus": byStatus,
		"todo":     len(pending),
	})
}

// ───────────────────────── 2. categories ─────────────────────────

func (h *Handler) handleListCategories(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.requireUser(w, r); !ok {
		return
	}
	items, err := repo.ListCategories(h.dbMgr.DB())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, map[string]any{"items": items})
}

func (h *Handler) handleSaveCategories(w http.ResponseWriter, r *http.Request) {
	t := i18n.ServerT(r)
	if _, ok := h.requireAdmin(w, r, "server.err.adminOnlyTemplates"); !ok {
		return
	}
	var body struct {
		Items []struct {
			Code *string `json:"code"`
			Name *string `json:"name"`
		} `json:"items"`
	}
	if err := readJSONBody(r, &body); err != nil || len(body.Items) == 0 {
		writeError(w, http.StatusBadRequest, t("server.err.categoryListRequired"))
		return
	}
	if len(body.Items) > 50 {
		writeError(w, http.StatusBadRequest, t("server.err.categoryTooMany", i18n.Params{"max": 50}))
		return
	}

	conn := h.dbMgr.DB()
	existing, _ := repo.ListCategories(conn)
	existingMap := make(map[string]model.CategoryItem, len(existing))
	for _, c := range existing {
		existingMap[c.Code] = c
	}

	seenCodes := make(map[string]bool)
	seenLabels := make(map[string]bool)
	prepared := make([]repo.SaveCategoryInput, 0, len(body.Items))
	hasOther := false

	for _, item := range body.Items {
		codeRaw := ""
		if item.Code != nil {
			codeRaw = strings.TrimSpace(*item.Code)
		}
		if codeRaw != "" {
			if !categoryCodeRE.MatchString(codeRaw) {
				writeError(w, http.StatusBadRequest, t("server.err.categoryInvalidCode"))
				return
			}
			if seenCodes[codeRaw] {
				writeError(w, http.StatusBadRequest, t("server.err.categoryDuplicate"))
				return
			}
			seenCodes[codeRaw] = true
			if codeRaw == "other" {
				hasOther = true
			}
		}

		nameRaw := ""
		if item.Name != nil {
			nameRaw = strings.TrimSpace(*item.Name)
		}
		var storedName *string
		if nameRaw != "" {
			v := nameRaw
			storedName = &v
		}

		if codeRaw != "" && categories.IsBuiltinCategoryCode(codeRaw) {
			prev, hasPrev := existingMap[codeRaw]
			defaultLabel := t(categories.GroupLabelKey(codeRaw))
			if nameRaw == "" {
				storedName = nil
			} else if hasPrev && prev.Name == nil && nameRaw == defaultLabel {
				storedName = nil
			}
		} else if storedName == nil {
			writeError(w, http.StatusBadRequest, t("server.err.categoryNameRequired"))
			return
		}

		if storedName != nil && utf8.RuneCountInString(*storedName) > 30 {
			writeError(w, http.StatusBadRequest, t("server.err.categoryNameTooLong", i18n.Params{"max": 30}))
			return
		}

		effCode := codeRaw
		if effCode == "" {
			effCode = "custom"
		}
		effLabel := strings.ToLower(categories.DisplayName(effCode, storedName, t))
		if seenLabels[effLabel] {
			writeError(w, http.StatusBadRequest, t("server.err.categoryDuplicate"))
			return
		}
		seenLabels[effLabel] = true

		prepared = append(prepared, repo.SaveCategoryInput{Code: codeRaw, Name: storedName})
	}

	if !hasOther {
		writeError(w, http.StatusBadRequest, t("server.err.categoryOtherRequired"))
		return
	}

	saved, err := repo.SaveCategories(conn, prepared)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, map[string]any{"items": saved})
}

// ───────────────────────── 3. defs (templates) ─────────────────────────

func (h *Handler) handleListDefs(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	if q.Get("all") == "1" {
		if _, ok := h.requireAdmin(w, r, "server.err.adminOnlyTemplates"); !ok {
			return
		}
		keyword := strings.ToLower(strings.TrimSpace(q.Get("keyword")))
		status := q.Get("status")
		page := parsePositiveInt(q.Get("page"), 1)
		pageSize := min(100, parsePositiveInt(q.Get("pageSize"), 20))

		defs, err := repo.ListDefs(h.dbMgr.DB(), false)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		filtered := make([]model.ProcDefRow, 0, len(defs))
		for _, d := range defs {
			if status != "" && d.Status != status {
				continue
			}
			if keyword != "" && !strings.Contains(strings.ToLower(d.Name), keyword) {
				continue
			}
			filtered = append(filtered, d)
		}
		total := len(filtered)
		start := (page - 1) * pageSize
		items := make([]model.AdminDefSummary, 0)
		if start < total {
			end := min(total, start+pageSize)
			for _, d := range filtered[start:end] {
				items = append(items, model.AdminDefSummary{
					ID:        d.ID,
					Name:      d.Name,
					Category:  d.Category,
					Icon:      d.Icon,
					Version:   d.Version,
					Status:    d.Status,
					SortOrder: d.SortOrder,
					UpdatedAt: d.UpdatedAt,
				})
			}
		}
		writeOK(w, map[string]any{"items": items, "total": total})
		return
	}

	if _, ok := h.requireUser(w, r); !ok {
		return
	}
	defs, err := repo.ListDefs(h.dbMgr.DB(), true)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	out := make([]model.DefSummary, 0, len(defs))
	for _, d := range defs {
		out = append(out, model.DefSummary{
			ID:        d.ID,
			Name:      d.Name,
			Category:  d.Category,
			Icon:      d.Icon,
			Version:   d.Version,
			SortOrder: d.SortOrder,
		})
	}
	writeOK(w, out)
}

func (h *Handler) handleGetDef(w http.ResponseWriter, r *http.Request) {
	t := i18n.ServerT(r)
	if _, ok := h.requireUser(w, r); !ok {
		return
	}
	id, ok := parsePositiveID(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, t("server.err.missingDefId"))
		return
	}
	d, err := repo.GetDef(h.dbMgr.DB(), id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if d == nil {
		writeError(w, http.StatusNotFound, t("server.err.defNotFound"))
		return
	}

	formSchema := make(model.FormSchema, 0)
	_ = json.Unmarshal([]byte(d.FormSchema), &formSchema)
	var flowNodes *model.FlowNode
	if d.FlowNodes != "" && d.FlowNodes != "null" && d.FlowNodes != "{}" {
		var fn model.FlowNode
		if json.Unmarshal([]byte(d.FlowNodes), &fn) == nil && fn.Type != "" {
			flowNodes = &fn
		}
	}

	writeOK(w, map[string]any{
		"id":          d.ID,
		"name":        d.Name,
		"category":    d.Category,
		"icon":        d.Icon,
		"version":     d.Version,
		"status":      d.Status,
		"sort_order":  d.SortOrder,
		"form_schema": formSchema,
		"flow_nodes":  flowNodes,
	})
}

type defWriteBody struct {
	Name       *string         `json:"name"`
	Category   *string         `json:"category"`
	Icon       json.RawMessage `json:"icon"`
	FormSchema json.RawMessage `json:"form_schema"`
	FlowNodes  json.RawMessage `json:"flow_nodes"`
	Status     *string         `json:"status"`
	SortOrder  *int64          `json:"sort_order"`
}

func validateDefPayload(body *defWriteBody, t i18n.TFunc) (formSchemaJSON *string, flowNodesJSON *string, errMsg string) {
	if len(body.FormSchema) > 0 {
		trimmed := bytes.TrimSpace(body.FormSchema)
		var schema model.FormSchema
		if err := json.Unmarshal(trimmed, &schema); err != nil || schema == nil {
			return nil, nil, t("form.schema.notArray")
		}
		if e := form.ValidateFormSchema(schema, t); e != "" {
			return nil, nil, e
		}
		s := string(trimmed)
		formSchemaJSON = &s
	}
	if len(body.FlowNodes) > 0 {
		trimmed := bytes.TrimSpace(body.FlowNodes)
		if string(trimmed) == "null" {
			s := "null"
			flowNodesJSON = &s
		} else {
			var root model.FlowNode
			if err := json.Unmarshal(trimmed, &root); err != nil {
				return nil, nil, t("engine.flow.invalid")
			}
			if e := engine.ValidateFlowTree(&root, t); e != "" {
				return nil, nil, e
			}
			s := string(trimmed)
			flowNodesJSON = &s
		}
	}
	return formSchemaJSON, flowNodesJSON, ""
}

func parseOptionalStringPtr(raw json.RawMessage) (present bool, val *string) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return false, nil
	}
	if string(trimmed) == "null" {
		return true, nil
	}
	var s string
	if json.Unmarshal(trimmed, &s) == nil {
		return true, &s
	}
	return false, nil
}

func (h *Handler) handleCreateDef(w http.ResponseWriter, r *http.Request) {
	t := i18n.ServerT(r)
	u, ok := h.requireAdmin(w, r, "server.err.adminOnlyTemplates")
	if !ok {
		return
	}
	var body defWriteBody
	if err := readJSONBody(r, &body); err != nil || body.Name == nil || strings.TrimSpace(*body.Name) == "" {
		writeError(w, http.StatusBadRequest, t("server.err.missingDefName"))
		return
	}
	fsJSON, fnJSON, errMsg := validateDefPayload(&body, t)
	if errMsg != "" {
		writeError(w, http.StatusBadRequest, errMsg)
		return
	}

	in := repo.ProcDefInput{
		Name:       strings.TrimSpace(*body.Name),
		FormSchema: "[]",
		FlowNodes:  "null",
		Status:     "enabled",
	}
	if body.Category != nil {
		in.Category = *body.Category
	}
	if _, icon := parseOptionalStringPtr(body.Icon); icon != nil {
		in.Icon = icon
	}
	if fsJSON != nil {
		in.FormSchema = *fsJSON
	}
	if fnJSON != nil {
		in.FlowNodes = *fnJSON
	}
	if body.Status != nil && *body.Status != "" {
		in.Status = *body.Status
	}
	if body.SortOrder != nil {
		in.SortOrder = *body.SortOrder
	}

	d, err := repo.CreateDef(h.dbMgr.DB(), in, u.UserID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeCreated(w, map[string]any{"id": d.ID})
}

func (h *Handler) handleUpdateDef(w http.ResponseWriter, r *http.Request) {
	t := i18n.ServerT(r)
	if _, ok := h.requireAdmin(w, r, "server.err.adminOnlyTemplates"); !ok {
		return
	}
	id, ok := parsePositiveID(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, t("server.err.missingDefId"))
		return
	}
	conn := h.dbMgr.DB()
	existing, err := repo.GetDef(conn, id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if existing == nil {
		writeError(w, http.StatusNotFound, t("server.err.defNotFound"))
		return
	}

	var body defWriteBody
	if err := readJSONBody(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, t("server.err.badBody"))
		return
	}
	fsJSON, fnJSON, errMsg := validateDefPayload(&body, t)
	if errMsg != "" {
		writeError(w, http.StatusBadRequest, errMsg)
		return
	}

	var patch repo.ProcDefPatch
	if body.Name != nil {
		trimmed := strings.TrimSpace(*body.Name)
		if trimmed == "" {
			writeError(w, http.StatusBadRequest, t("server.err.emptyDefName"))
			return
		}
		patch.Name = &trimmed
	}
	if body.Category != nil {
		patch.Category = body.Category
	}
	if iconPresent, iconVal := parseOptionalStringPtr(body.Icon); iconPresent {
		patch.IconSet = true
		patch.Icon = iconVal
	}
	if body.Status != nil {
		patch.Status = body.Status
	}
	if body.SortOrder != nil {
		patch.SortOrder = body.SortOrder
	}
	structChanged := fsJSON != nil || fnJSON != nil
	patch.FormSchema = fsJSON
	patch.FlowNodes = fnJSON

	if _, err := repo.UpdateDef(conn, id, patch, structChanged); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, map[string]any{"id": id})
}

func (h *Handler) handleDeleteDef(w http.ResponseWriter, r *http.Request) {
	t := i18n.ServerT(r)
	if _, ok := h.requireAdmin(w, r, "server.err.adminOnlyTemplates"); !ok {
		return
	}
	id, ok := parsePositiveID(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, t("server.err.missingDefId"))
		return
	}
	conn := h.dbMgr.DB()
	def, err := repo.GetDef(conn, id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if def == nil {
		writeError(w, http.StatusNotFound, t("server.err.defNotFound"))
		return
	}
	if cnt, err := repo.CountInstsByDef(conn, id); err == nil && cnt > 0 {
		writeError(w, http.StatusBadRequest, t("server.err.defInUse"))
		return
	}
	deleted, err := repo.DeleteDef(conn, id)
	if err != nil {
		writeError(w, http.StatusBadRequest, t("server.err.defInUse"))
		return
	}
	if !deleted {
		writeError(w, http.StatusNotFound, t("server.err.defNotFound"))
		return
	}
	writeOK(w, map[string]any{"id": id})
}

// ───────────────────────── 4. depts / users ─────────────────────────

func (h *Handler) handleDepts(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.requireUser(w, r); !ok {
		return
	}
	depts := []model.DeptLite{}
	if h.dootask != nil {
		depts = h.dootask.FetchDepartments(r.Context(), auth.GetRequestToken(r))
	}
	writeOK(w, depts)
}

func (h *Handler) handleUsers(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.requireUser(w, r); !ok {
		return
	}
	raw := r.URL.Query().Get("ids")
	ids := make([]int64, 0)
	for _, p := range strings.Split(raw, ",") {
		if n, err := strconv.ParseInt(strings.TrimSpace(p), 10, 64); err == nil && n > 0 {
			ids = append(ids, n)
		}
	}
	if len(ids) == 0 {
		writeOK(w, []model.UserLite{})
		return
	}
	var resolved map[int64]model.UserLite
	if h.dootask != nil {
		resolved = h.dootask.ResolveUsers(r.Context(), ids, auth.GetRequestToken(r))
	} else {
		resolved = make(map[int64]model.UserLite, len(ids))
		for _, id := range ids {
			resolved[id] = model.UserLite{UserID: id, Nickname: fmt.Sprintf("用户#%d", id), Fallback: true}
		}
	}
	out := make([]model.UserLite, 0, len(resolved))
	for _, u := range resolved {
		out = append(out, u)
	}
	writeOK(w, out)
}

// ───────────────────────── 5. insts / tasks ─────────────────────────

func (h *Handler) persistAttachments(instID int64, schema model.FormSchema, formData map[string]any, uploadedBy int64) {
	conn := h.dbMgr.DB()
	type pair struct {
		fieldKey string
		url      string
		name     string
		size     *int64
		mime     *string
	}
	var collected []pair
	for _, f := range schema {
		if f.Type != "file" {
			continue
		}
		arr, ok := formData[f.Key].([]any)
		if !ok {
			continue
		}
		for _, it := range arr {
			m, ok := it.(map[string]any)
			if !ok {
				continue
			}
			u, _ := m["url"].(string)
			if u == "" {
				continue
			}
			name, _ := m["name"].(string)
			var sizePtr *int64
			if sv, ok := form.ToFloat64(m["size"]); ok {
				iv := int64(sv)
				sizePtr = &iv
			}
			var mimePtr *string
			if mv, ok := m["mime"].(string); ok && mv != "" {
				mimePtr = &mv
			}
			collected = append(collected, pair{fieldKey: f.Key, url: u, name: name, size: sizePtr, mime: mimePtr})
		}
	}
	if len(collected) == 0 {
		return
	}
	existingList, _ := repo.ListAttachmentsByInst(conn, instID)
	existing := make(map[string]bool, len(existingList))
	for _, a := range existingList {
		if a.URL != nil && *a.URL != "" {
			existing[*a.URL] = true
		}
	}
	for _, c := range collected {
		if existing[c.url] {
			continue
		}
		fk := c.fieldKey
		u := c.url
		nm := c.name
		_ = repo.AddAttachment(conn, repo.ProcAttachmentInput{
			InstID:     instID,
			FieldKey:   &fk,
			URL:        &u,
			Name:       &nm,
			Size:       c.size,
			Mime:       c.mime,
			UploadedBy: uploadedBy,
		})
	}
}

func (h *Handler) handleCreateInst(w http.ResponseWriter, r *http.Request) {
	t := i18n.ServerT(r)
	u, ok := h.requireUser(w, r)
	if !ok {
		return
	}
	var body struct {
		DefID    int64          `json:"defId"`
		Title    string         `json:"title"`
		FormData map[string]any `json:"formData"`
	}
	if err := readJSONBody(r, &body); err != nil || body.DefID <= 0 {
		writeError(w, http.StatusBadRequest, t("server.err.missingDefIdParam"))
		return
	}
	conn := h.dbMgr.DB()
	def, err := repo.GetDef(conn, body.DefID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if def == nil {
		writeError(w, http.StatusNotFound, t("server.err.defNotFound"))
		return
	}
	if def.Status != "enabled" {
		writeError(w, http.StatusBadRequest, t("server.err.defDisabled"))
		return
	}

	var schema model.FormSchema
	_ = json.Unmarshal([]byte(def.FormSchema), &schema)
	fd := body.FormData
	if fd == nil {
		fd = map[string]any{}
	}
	fd = form.DropBlankRows(schema, fd)
	if valid, errs := form.ValidateForm(schema, fd, t); !valid {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error":  t("server.err.formInvalid"),
			"errors": errs,
		})
		return
	}

	token := auth.GetRequestToken(r)
	var deptID *int64
	if h.dootask != nil {
		deptID = h.dootask.GetUserPrimaryDept(r.Context(), token)
	}
	deps := engine.BuildDeps(r.Context(), h.dootask, token, engine.RoleIDsOfDef(def.FlowNodes), u.UserID)
	eng := engine.New(conn, deps)
	id, err := eng.Start(def.ID, fd, engine.Starter{UserID: u.UserID, DeptID: deptID}, body.Title)
	if err != nil {
		handleEngineErr(w, err, t, "server.err.startFailed")
		return
	}

	h.persistAttachments(id, schema, fd, u.UserID)
	h.notifier.NotifyOnStart(r.Context(), conn, id, token, t)
	if pendingUIDs, err := repo.ListPendingUserIDsByInst(conn, id); err == nil {
		h.SyncUserBadgesAsync(pendingUIDs...)
	}
	writeCreated(w, map[string]any{"id": id})
}

func (h *Handler) handleListInsts(w http.ResponseWriter, r *http.Request) {
	u, ok := h.requireUser(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	box := q.Get("box")
	if box == "" {
		box = "mine"
	}
	keyword := strings.ToLower(strings.TrimSpace(q.Get("keyword")))
	status := q.Get("status")
	page := parsePositiveInt(q.Get("page"), 1)
	pageSize := min(100, parsePositiveInt(q.Get("pageSize"), 20))

	conn := h.dbMgr.DB()
	var rows []model.ProcInstRow
	dedupByIDs := func(ids []int64) []model.ProcInstRow {
		seen := make(map[int64]bool, len(ids))
		out := make([]model.ProcInstRow, 0, len(ids))
		for _, id := range ids {
			if seen[id] {
				continue
			}
			seen[id] = true
			if inst, _ := repo.GetInst(conn, id); inst != nil {
				out = append(out, *inst)
			}
		}
		return out
	}

	switch box {
	case "todo":
		tasks, _ := repo.ListPendingTasksForUser(conn, u.UserID)
		ids := make([]int64, len(tasks))
		for i, tk := range tasks {
			ids[i] = tk.InstID
		}
		rows = dedupByIDs(ids)
	case "done":
		actors, _ := repo.ListDoneForUser(conn, u.UserID)
		ids := make([]int64, len(actors))
		for i, a := range actors {
			ids[i] = a.InstID
		}
		rows = dedupByIDs(ids)
	case "cc":
		actors, _ := repo.ListCcForUser(conn, u.UserID)
		ids := make([]int64, len(actors))
		for i, a := range actors {
			ids[i] = a.InstID
		}
		rows = dedupByIDs(ids)
	default:
		rows, _ = repo.ListInstsByInitiator(conn, u.UserID, "")
	}

	filtered := make([]model.ProcInstRow, 0, len(rows))
	for _, row := range rows {
		if status != "" && row.Status != status {
			continue
		}
		if keyword != "" && !strings.Contains(strings.ToLower(row.Title), keyword) {
			continue
		}
		filtered = append(filtered, row)
	}
	total := len(filtered)
	start := (page - 1) * pageSize
	items := make([]model.InstSummary, 0)
	if start < total {
		end := min(total, start+pageSize)
		for _, row := range filtered[start:end] {
			items = append(items, instSummary(row))
		}
	}
	writeOK(w, map[string]any{"items": items, "total": total})
}

func (h *Handler) handleGetInst(w http.ResponseWriter, r *http.Request) {
	t := i18n.ServerT(r)
	u, ok := h.requireUser(w, r)
	if !ok {
		return
	}
	id, ok := parsePositiveID(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, t("server.err.missingInstId"))
		return
	}
	conn := h.dbMgr.DB()
	row, err := repo.GetInst(conn, id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if row == nil {
		writeError(w, http.StatusNotFound, t("server.err.instNotFound"))
		return
	}

	actors, _ := repo.ListActorsByInst(conn, id)
	isParticipant := row.InitiatorID == u.UserID
	if !isParticipant {
		for _, a := range actors {
			if a.UserID == u.UserID {
				isParticipant = true
				break
			}
		}
	}
	if !isParticipant && !u.IsAdmin {
		writeError(w, http.StatusForbidden, t("server.err.noViewPerm"))
		return
	}

	formData := make(map[string]any)
	_ = json.Unmarshal([]byte(row.FormData), &formData)

	formSchema := make(model.FormSchema, 0)
	if def, _ := repo.GetDef(conn, row.DefID); def != nil {
		_ = json.Unmarshal([]byte(def.FormSchema), &formSchema)
	}

	flow := make([]model.NodeInfo, 0)
	_ = json.Unmarshal([]byte(row.NodeSequence), &flow)
	for i := range flow {
		if flow[i].ApproverIDs == nil {
			flow[i].ApproverIDs = []int64{}
		}
	}

	activeTask, _ := repo.GetActiveTask(conn, id)
	canAct := false
	if activeTask != nil {
		for _, a := range actors {
			if a.TaskID != nil && *a.TaskID == activeTask.ID &&
				a.UserID == u.UserID &&
				(a.Role == "approver" || a.Role == "addsign") &&
				a.Action == "pending" {
				canAct = true
				break
			}
		}
	}

	events, _ := repo.ListEventsByInst(conn, id)
	tasks, _ := repo.ListTasksByInst(conn, id)

	canVoid := u.IsAdmin &&
		((row.Status == "running" && (row.State == 0 || row.State == 1)) ||
			(row.Status == "approved" && row.State == 2))
	canDelete := u.IsAdmin && deletableStatuses[row.Status]

	writeOK(w, map[string]any{
		"inst": model.InstDetailMeta{
			InstSummary: instSummary(*row),
			DefVersion:  row.DefVersion,
			DeptID:      row.DeptID,
		},
		"form_schema":      formSchema,
		"form_data":        formData,
		"events":           events,
		"tasks":            tasks,
		"active_task":      activeTask,
		"actors":           actors,
		"flow":             flow,
		"cur_node_seq_idx": row.CurNodeSeqIdx,
		"can_act":          canAct,
		"can_void":         canVoid,
		"can_delete":       canDelete,
		"is_initiator":     row.InitiatorID == u.UserID,
	})
}

func (h *Handler) handleCommentInst(w http.ResponseWriter, r *http.Request) {
	t := i18n.ServerT(r)
	u, ok := h.requireUser(w, r)
	if !ok {
		return
	}
	instID, ok := parsePositiveID(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, t("server.err.missingId"))
		return
	}
	conn := h.dbMgr.DB()
	row, _ := repo.GetInst(conn, instID)
	if row == nil {
		writeError(w, http.StatusNotFound, t("server.err.instNotFound"))
		return
	}
	actors, _ := repo.ListActorsByInst(conn, instID)
	isParticipant := row.InitiatorID == u.UserID
	if !isParticipant {
		for _, a := range actors {
			if a.UserID == u.UserID {
				isParticipant = true
				break
			}
		}
	}
	if !isParticipant && !u.IsAdmin {
		writeError(w, http.StatusForbidden, t("server.err.noCommentPerm"))
		return
	}

	var body struct {
		Comment string             `json:"comment"`
		Images  []model.Attachment `json:"images"`
	}
	_ = readJSONBody(r, &body)
	text := strings.TrimSpace(body.Comment)
	atts := uploads.SanitizeAttachments(body.Images)
	if text == "" && len(atts) == 0 {
		writeError(w, http.StatusBadRequest, t("server.err.emptyComment"))
		return
	}
	var remark *string
	if text != "" {
		remark = &text
	}
	if _, err := repo.AddEvent(conn, repo.ProcEventInput{
		InstID:      instID,
		ActorID:     u.UserID,
		Action:      "comment",
		Remark:      remark,
		Attachments: atts,
	}); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, map[string]any{"ok": true})
}

func (h *Handler) handleActTask(w http.ResponseWriter, r *http.Request) {
	t := i18n.ServerT(r)
	u, ok := h.requireUser(w, r)
	if !ok {
		return
	}
	taskID, ok := parsePositiveID(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, t("server.err.missingTaskId"))
		return
	}
	conn := h.dbMgr.DB()
	task, _ := repo.GetTask(conn, taskID)
	if task == nil {
		writeError(w, http.StatusNotFound, t("server.err.taskNotFound"))
		return
	}
	inst, _ := repo.GetInst(conn, task.InstID)
	if inst == nil {
		writeError(w, http.StatusNotFound, t("server.err.instNotFound"))
		return
	}

	var body struct {
		Action       string             `json:"action"`
		Comment      *string            `json:"comment"`
		Images       []model.Attachment `json:"images"`
		TransferTo   int64              `json:"transferTo"`
		AddsignTo    []int64            `json:"addsignTo"`
		ReturnTo     string             `json:"returnTo"`
		ResubmitForm map[string]any     `json:"resubmitForm"`
	}
	if err := readJSONBody(r, &body); err != nil || !validActions[body.Action] {
		writeError(w, http.StatusBadRequest, t("server.err.badAction"))
		return
	}

	isInitiatorResubmit := body.Action == "return" &&
		len(body.ResubmitForm) > 0 &&
		u.UserID == inst.InitiatorID &&
		inst.State == model.InstStatePending

	if body.Action == "withdraw" {
		if u.UserID != inst.InitiatorID {
			writeError(w, http.StatusForbidden, t("server.err.withdrawOwnOnly"))
			return
		}
	} else if !isInitiatorResubmit {
		pending, _ := repo.ListPendingByTask(conn, taskID)
		isPending := false
		for _, a := range pending {
			if a.UserID == u.UserID {
				isPending = true
				break
			}
		}
		if !isPending {
			writeError(w, http.StatusForbidden, t("server.err.notPendingApprover"))
			return
		}
	}

	token := auth.GetRequestToken(r)
	def, _ := repo.GetDef(conn, inst.DefID)
	var schema model.FormSchema
	var flowNodes string
	if def != nil {
		_ = json.Unmarshal([]byte(def.FormSchema), &schema)
		flowNodes = def.FlowNodes
	}

	if isInitiatorResubmit {
		fd := form.DropBlankRows(schema, body.ResubmitForm)
		if valid, errs := form.ValidateForm(schema, fd, t); !valid {
			writeJSON(w, http.StatusBadRequest, map[string]any{
				"error":  t("server.err.formInvalid"),
				"errors": errs,
			})
			return
		}
		deps := engine.BuildDeps(r.Context(), h.dootask, token, engine.RoleIDsOfDef(flowNodes), u.UserID)
		eng := engine.New(conn, deps)
		prevTask, _ := repo.GetActiveTask(conn, inst.ID)
		var prevTaskID *int64
		if prevTask != nil {
			id := prevTask.ID
			prevTaskID = &id
		}
		prevActors, _ := repo.ListActorsByInst(conn, inst.ID)
		prevCc := make(map[int64]bool)
		for _, a := range prevActors {
			if a.Role == "cc" {
				prevCc[a.UserID] = true
			}
		}
		prevPending, _ := repo.ListPendingUserIDsByInst(conn, inst.ID)
		if err := eng.Resubmit(inst.ID, fd, ""); err != nil {
			handleEngineErr(w, err, t, "server.err.resubmitFailed")
			return
		}
		h.persistAttachments(inst.ID, schema, fd, u.UserID)
		h.notifier.NotifyOnAdvance(r.Context(), conn, inst.ID, prevTaskID, token, t, prevCc)
		h.notifier.NotifyResult(r.Context(), conn, inst.ID, token, t)
		nextPending, _ := repo.ListPendingUserIDsByInst(conn, inst.ID)
		h.SyncUserBadgesAsync(append(prevPending, nextPending...)...)
		writeOK(w, map[string]any{"ok": true})
		return
	}

	deps := engine.BuildDeps(r.Context(), h.dootask, token, engine.RoleIDsOfDef(flowNodes), u.UserID)
	eng := engine.New(conn, deps)

	atts := uploads.SanitizeAttachments(body.Images)
	opts := engine.ActOptions{
		Attachments: atts,
		TransferTo:  body.TransferTo,
		AddsignTo:   body.AddsignTo,
		ReturnTo:    body.ReturnTo,
	}
	if body.Comment != nil {
		opts.HasComment = true
		opts.Comment = *body.Comment
	}

	prevTask, _ := repo.GetActiveTask(conn, inst.ID)
	var prevTaskID *int64
	if prevTask != nil {
		id := prevTask.ID
		prevTaskID = &id
	}
	prevActors, _ := repo.ListActorsByInst(conn, inst.ID)
	prevCc := make(map[int64]bool)
	for _, a := range prevActors {
		if a.Role == "cc" {
			prevCc[a.UserID] = true
		}
	}

	prevPending, _ := repo.ListPendingUserIDsByInst(conn, inst.ID)

	if err := eng.Act(inst.ID, u.UserID, body.Action, opts); err != nil {
		handleEngineErr(w, err, t, "server.err.actFailed")
		return
	}
	if body.Action == "return" && u.UserID == inst.InitiatorID && len(body.ResubmitForm) > 0 {
		fd := form.DropBlankRows(schema, body.ResubmitForm)
		if valid, errs := form.ValidateForm(schema, fd, t); !valid {
			writeJSON(w, http.StatusBadRequest, map[string]any{
				"error":  t("server.err.formInvalid"),
				"errors": errs,
			})
			return
		}
		if err := eng.Resubmit(inst.ID, fd, ""); err != nil {
			handleEngineErr(w, err, t, "server.err.actFailed")
			return
		}
		h.persistAttachments(inst.ID, schema, fd, u.UserID)
	}

	h.notifier.NotifyOnAdvance(r.Context(), conn, inst.ID, prevTaskID, token, t, prevCc)
	h.notifier.NotifyResult(r.Context(), conn, inst.ID, token, t)
	nextPending, _ := repo.ListPendingUserIDsByInst(conn, inst.ID)
	affected := make([]int64, 0, len(prevPending)+len(nextPending)+len(body.AddsignTo)+2)
	affected = append(affected, u.UserID)
	if body.TransferTo > 0 {
		affected = append(affected, body.TransferTo)
	}
	affected = append(affected, body.AddsignTo...)
	affected = append(affected, prevPending...)
	affected = append(affected, nextPending...)
	h.SyncUserBadgesAsync(affected...)
	writeOK(w, map[string]any{"ok": true})
}

func (h *Handler) handleResubmitInst(w http.ResponseWriter, r *http.Request) {
	t := i18n.ServerT(r)
	u, ok := h.requireUser(w, r)
	if !ok {
		return
	}
	instID, ok := parsePositiveID(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, t("server.err.missingId"))
		return
	}
	conn := h.dbMgr.DB()
	inst, _ := repo.GetInst(conn, instID)
	if inst == nil {
		writeError(w, http.StatusNotFound, t("server.err.instNotFound"))
		return
	}
	if u.UserID != inst.InitiatorID {
		writeError(w, http.StatusForbidden, t("server.err.resubmitInitiatorOnly"))
		return
	}

	var body struct {
		Title    string         `json:"title"`
		FormData map[string]any `json:"formData"`
	}
	_ = readJSONBody(r, &body)

	token := auth.GetRequestToken(r)
	def, _ := repo.GetDef(conn, inst.DefID)
	var schema model.FormSchema
	var flowNodes string
	if def != nil {
		_ = json.Unmarshal([]byte(def.FormSchema), &schema)
		flowNodes = def.FlowNodes
	}
	fd := body.FormData
	if fd == nil {
		fd = make(map[string]any)
		if inst.FormData != "" {
			_ = json.Unmarshal([]byte(inst.FormData), &fd)
		}
	}
	fd = form.DropBlankRows(schema, fd)
	if valid, errs := form.ValidateForm(schema, fd, t); !valid {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error":  t("server.err.formInvalid"),
			"errors": errs,
		})
		return
	}

	deps := engine.BuildDeps(r.Context(), h.dootask, token, engine.RoleIDsOfDef(flowNodes), u.UserID)
	eng := engine.New(conn, deps)

	prevTask, _ := repo.GetActiveTask(conn, instID)
	var prevTaskID *int64
	if prevTask != nil {
		id := prevTask.ID
		prevTaskID = &id
	}
	prevActors, _ := repo.ListActorsByInst(conn, instID)
	prevCc := make(map[int64]bool)
	for _, a := range prevActors {
		if a.Role == "cc" {
			prevCc[a.UserID] = true
		}
	}

	prevPending, _ := repo.ListPendingUserIDsByInst(conn, instID)
	if err := eng.Resubmit(instID, fd, body.Title); err != nil {
		handleEngineErr(w, err, t, "server.err.resubmitFailed")
		return
	}
	h.persistAttachments(instID, schema, fd, u.UserID)
	h.notifier.NotifyOnAdvance(r.Context(), conn, instID, prevTaskID, token, t, prevCc)
	h.notifier.NotifyResult(r.Context(), conn, instID, token, t)
	nextPending, _ := repo.ListPendingUserIDsByInst(conn, instID)
	h.SyncUserBadgesAsync(append(prevPending, nextPending...)...)
	writeOK(w, map[string]any{"ok": true})
}

// ───────────────────────── 6. uploads / downloads ─────────────────────────

func (h *Handler) handleUploadLimits(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.requireUser(w, r); !ok {
		return
	}
	writeOK(w, map[string]any{"maxUploadBytes": h.cfg.MaxUploadBytes()})
}

func (h *Handler) handleUpload(w http.ResponseWriter, r *http.Request) {
	t := i18n.ServerT(r)
	if _, ok := h.requireUser(w, r); !ok {
		return
	}
	limit := h.cfg.MaxUploadBytes()
	tooLarge := func(name string) {
		writeError(w, http.StatusRequestEntityTooLarge, t("server.err.fileTooLarge", i18n.Params{
			"name": name,
			"max":  limit / 1024 / 1024,
		}))
	}
	if r.ContentLength > limit+64*1024 {
		tooLarge("")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, limit+1024*1024)
	if err := r.ParseMultipartForm(8 << 20); err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			tooLarge("")
			return
		}
		writeError(w, http.StatusBadRequest, t("server.err.useMultipart"))
		return
	}
	defer func() {
		if r.MultipartForm != nil {
			_ = r.MultipartForm.RemoveAll()
		}
	}()

	file, header, err := r.FormFile("file")
	if err != nil {
		writeError(w, http.StatusBadRequest, t("server.err.missingFileField"))
		return
	}
	defer file.Close()

	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil {
		writeError(w, http.StatusBadRequest, t("server.err.useMultipart"))
		return
	}
	if len(data) == 0 {
		writeError(w, http.StatusBadRequest, t("server.err.missingFileField"))
		return
	}
	if int64(len(data)) > limit {
		tooLarge(header.Filename)
		return
	}
	mimeType := header.Header.Get("Content-Type")
	att, err := h.uploads.Save(header.Filename, mimeType, data)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeCreated(w, att)
}

func (h *Handler) handleServeUpload(w http.ResponseWriter, r *http.Request) {
	t := i18n.ServerT(r)
	name := r.PathValue("name")
	full, ok := h.uploads.ResolvePath(name)
	if !ok {
		writeError(w, http.StatusNotFound, t("server.err.fileNotFound"))
		return
	}
	data, err := os.ReadFile(full)
	if err != nil {
		writeError(w, http.StatusNotFound, t("server.err.fileNotFound"))
		return
	}
	imgType := uploads.SniffImageType(data)
	ct := imgType
	if ct == "" {
		ct = "application/octet-stream"
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	w.Header().Set("X-Content-Type-Options", "nosniff")

	q := r.URL.Query()
	if q.Has("download") || imgType == "" {
		fname := q.Get("name")
		if fname == "" {
			fname = name
		}
		encoded := strings.ReplaceAll(url.QueryEscape(fname), "+", "%20")
		w.Header().Set("Content-Disposition", "attachment; filename*=UTF-8''"+encoded)
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

func (h *Handler) handleDownload(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !h.download.Serve(w, id) {
		writeError(w, http.StatusNotFound, i18n.ServerT(r)("server.err.fileNotFound"))
	}
}

// ───────────────────────── 7. admin insts ─────────────────────────

func (h *Handler) handleAdminListInsts(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.requireAdmin(w, r, "adminInst.adminOnly"); !ok {
		return
	}
	q := r.URL.Query()
	keyword := strings.TrimSpace(q.Get("keyword"))
	status := q.Get("status")
	page := parsePositiveInt(q.Get("page"), 1)
	pageSize := min(100, parsePositiveInt(q.Get("pageSize"), 20))

	rows, total, err := repo.ListAdminInsts(h.dbMgr.DB(), keyword, status, page, pageSize)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	items := make([]model.InstSummary, 0, len(rows))
	for _, row := range rows {
		items = append(items, instSummary(row))
	}
	writeOK(w, map[string]any{"items": items, "total": total})
}

func (h *Handler) handleAdminVoidInst(w http.ResponseWriter, r *http.Request) {
	t := i18n.ServerT(r)
	u, ok := h.requireAdmin(w, r, "adminInst.adminOnly")
	if !ok {
		return
	}
	id, ok := parsePositiveID(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, t("server.err.instNotFound"))
		return
	}
	conn := h.dbMgr.DB()
	if inst, _ := repo.GetInst(conn, id); inst == nil {
		writeError(w, http.StatusNotFound, t("server.err.instNotFound"))
		return
	}
	var body struct {
		Reason any `json:"reason"`
	}
	_ = readJSONBody(r, &body)
	reasonStr, isStr := body.Reason.(string)
	reason := strings.TrimSpace(reasonStr)
	if !isStr || reason == "" || utf8.RuneCountInString(reason) > 1000 {
		writeError(w, http.StatusBadRequest, t("engine.voidReasonRequired"))
		return
	}

	prevPending, _ := repo.ListPendingUserIDsByInst(conn, id)
	eng := engine.New(conn, engine.Deps{})
	if err := eng.Void(id, u.UserID, reason); err != nil {
		handleEngineErr(w, err, t, "server.err.actFailed")
		return
	}
	h.notifier.NotifyVoided(r.Context(), conn, id, u.UserID, reason, auth.GetRequestToken(r), t)
	h.SyncUserBadgesAsync(prevPending...)
	writeOK(w, map[string]any{"ok": true})
}

func (h *Handler) handleAdminDeleteInst(w http.ResponseWriter, r *http.Request) {
	t := i18n.ServerT(r)
	if _, ok := h.requireAdmin(w, r, "adminInst.adminOnly"); !ok {
		return
	}
	id, ok := parsePositiveID(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, t("server.err.instNotFound"))
		return
	}
	conn := h.dbMgr.DB()
	row, _ := repo.GetInst(conn, id)
	if row == nil {
		writeError(w, http.StatusNotFound, t("server.err.instNotFound"))
		return
	}
	if !deletableStatuses[row.Status] {
		writeError(w, http.StatusBadRequest, t("adminInst.deleteStatusOnly"))
		return
	}

	// Collect all local upload URLs referenced by this instance before deletion.
	urlSet := make(map[string]struct{})
	for _, u := range uploads.ExtractUploadURLs(row.FormData) {
		urlSet[u] = struct{}{}
	}
	if atts, err := repo.ListAttachmentsByInst(conn, id); err == nil {
		for _, a := range atts {
			if a.URL != nil {
				for _, u := range uploads.ExtractUploadURLs(*a.URL) {
					urlSet[u] = struct{}{}
				}
			}
		}
	}
	if evs, err := repo.ListEventsByInst(conn, id); err == nil {
		for _, ev := range evs {
			for _, img := range ev.Attachments {
				for _, u := range uploads.ExtractUploadURLs(img.URL) {
					urlSet[u] = struct{}{}
				}
			}
		}
	}

	prevPending, _ := repo.ListPendingUserIDsByInst(conn, id)
	tx, err := conn.Begin()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	_ = repo.DeleteMsgsByInst(tx, id, "")
	_, err = repo.DeleteInst(tx, id)
	if err != nil {
		_ = tx.Rollback()
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if err := tx.Commit(); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	for u := range urlSet {
		if ref, _ := repo.IsUploadReferenced(conn, u); !ref {
			h.uploads.RemoveByURL(u)
		}
	}
	h.SyncUserBadgesAsync(prevPending...)
	writeOK(w, map[string]any{"ok": true})
}

// ───────────────────────── 8. admin export ─────────────────────────

func (h *Handler) handleAdminExport(w http.ResponseWriter, r *http.Request) {
	t := i18n.ServerT(r)
	if _, ok := h.requireAdmin(w, r, "server.export.adminOnly"); !ok {
		return
	}
	q := r.URL.Query()
	var defID int64
	if id, ok := parsePositiveID(q.Get("defId")); ok {
		defID = id
	}
	filter := repo.ExportFilter{
		From:     q.Get("from"),
		To:       q.Get("to"),
		Statuses: export.ParseStatuses(q.Get("statuses")),
		DefID:    defID,
		Keyword:  strings.TrimSpace(q.Get("keyword")),
		Limit:    export.ExportLimit,
	}

	conn := h.dbMgr.DB()
	if q.Get("count") == "1" {
		total, err := repo.CountForExport(conn, filter)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeOK(w, map[string]any{"total": total, "limit": export.ExportLimit})
		return
	}

	xlsxBytes, rowCount, total, err := export.BuildXLSX(r.Context(), conn, h.dootask, auth.GetRequestToken(r), filter, t)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	fname := export.SanitizeFilename(q.Get("fname"))
	if fname == "" {
		fname = "approve-export.xlsx"
	}
	link := h.download.Create(xlsxBytes, fname, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
	writeOK(w, map[string]any{"url": link, "rows": rowCount, "total": total})
}

// ───────────────────────── 9. admin backups ─────────────────────────

func writeBackupErr(w http.ResponseWriter, r *http.Request, err error) {
	t := i18n.ServerT(r)
	if be, ok := backup.IsBackupError(err); ok {
		writeError(w, be.Status, t(be.Key))
		return
	}
	log.Printf("[approve] backup operation failed: %v", err)
	writeError(w, http.StatusInternalServerError, t("backup.operationFailed"))
}

func (h *Handler) handleListBackups(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.requireAdmin(w, r, "server.err.adminOnly"); !ok {
		return
	}
	writeOK(w, map[string]any{
		"items":          h.backup.List(),
		"maxUploadBytes": backup.MaxBackupUploadBytes,
	})
}

func (h *Handler) handleCreateBackup(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.requireAdmin(w, r, "server.err.adminOnly"); !ok {
		return
	}
	ent, err := h.backup.Create()
	if err != nil {
		writeBackupErr(w, r, err)
		return
	}
	writeCreated(w, ent)
}

func (h *Handler) handleImportBackup(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.requireAdmin(w, r, "server.err.adminOnly"); !ok {
		return
	}
	if r.ContentLength > backup.MaxBackupUploadBytes {
		writeError(w, http.StatusRequestEntityTooLarge, i18n.ServerT(r)("backup.uploadTooLarge"))
		return
	}
	name := r.URL.Query().Get("name")
	ent, err := h.backup.Import(name, r.Body)
	if err != nil {
		writeBackupErr(w, r, err)
		return
	}
	writeCreated(w, ent)
}

func (h *Handler) handleDownloadBackup(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.requireAdmin(w, r, "server.err.adminOnly"); !ok {
		return
	}
	name := r.PathValue("name")
	full, ok := h.backup.ResolvePath(name)
	if !ok {
		writeError(w, http.StatusNotFound, i18n.ServerT(r)("server.err.backupNotFound"))
		return
	}
	data, err := os.ReadFile(full)
	if err != nil {
		writeError(w, http.StatusNotFound, i18n.ServerT(r)("server.err.backupNotFound"))
		return
	}
	ct := "application/octet-stream"
	if strings.HasSuffix(name, ".zip") {
		ct = "application/zip"
	}
	link := h.download.Create(data, name, ct)
	writeOK(w, map[string]any{"url": link})
}

func (h *Handler) handleRestoreBackup(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.requireAdmin(w, r, "server.err.adminOnly"); !ok {
		return
	}
	prevCounts, _ := repo.ListAllPendingCounts(h.dbMgr.DB())
	prevUsers := make([]int64, 0, len(prevCounts))
	for uid := range prevCounts {
		prevUsers = append(prevUsers, uid)
	}
	name := r.PathValue("name")
	safety, found, err := h.backup.Restore(name)
	if err != nil {
		writeBackupErr(w, r, err)
		return
	}
	if !found {
		writeError(w, http.StatusNotFound, i18n.ServerT(r)("server.err.backupNotFound"))
		return
	}
	h.SyncAllBadgesAsync(prevUsers...)
	writeOK(w, map[string]any{"restored": true, "safetyBackup": safety})
}

func (h *Handler) handleDeleteBackup(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.requireAdmin(w, r, "server.err.adminOnly"); !ok {
		return
	}
	name := r.PathValue("name")
	deleted, err := h.backup.Delete(name)
	if err != nil {
		writeBackupErr(w, r, err)
		return
	}
	if !deleted {
		writeError(w, http.StatusNotFound, i18n.ServerT(r)("server.err.backupNotFound"))
		return
	}
	writeOK(w, map[string]any{"deleted": true})
}

// ───────────────────────── 10. admin migrate / presets / seed ─────────────────────────

func (h *Handler) handleGetMigrate(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.requireAdmin(w, r, "server.err.adminOnly"); !ok {
		return
	}
	writeOK(w, map[string]any{
		"migrated":         migrate.AlreadyMigrated(h.dbMgr.DB()),
		"legacyConfigured": h.cfg.HasLegacyMySQL(),
	})
}

func (h *Handler) handlePostMigrate(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.requireAdmin(w, r, "server.err.adminOnly"); !ok {
		return
	}
	mcfg := migrate.ConfigFromAppConfig(h.cfg)
	if mcfg == nil {
		writeOK(w, map[string]any{"migrated": false, "reason": "legacy-not-configured"})
		return
	}
	var body struct {
		Force bool `json:"force"`
	}
	_ = readJSONBody(r, &body)

	src, err := migrate.OpenMySQLSource(*mcfg)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	defer func() { _ = src.Close() }()

	res, err := migrate.RunMigration(src, h.dbMgr.DB(), body.Force)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, res)
}

func (h *Handler) handleGetPresets(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.requireAdmin(w, r, "server.err.adminOnly"); !ok {
		return
	}
	locale := i18n.LocaleFromRequest(r)
	defs, _ := repo.ListDefs(h.dbMgr.DB(), false)
	existingNames := make(map[string]bool, len(defs))
	for _, d := range defs {
		existingNames[d.Name] = true
	}

	items := make([]map[string]any, 0, len(seed.BuiltinTemplates))
	for i, tpl := range seed.BuiltinTemplates {
		name := seed.LocalizeTemplateName(tpl.Name, locale)
		items = append(items, map[string]any{
			"key":      strconv.Itoa(i),
			"name":     name,
			"category": tpl.Category,
			"icon":     tpl.Icon,
			"exists":   existingNames[name] || existingNames[tpl.Name],
		})
	}
	writeOK(w, map[string]any{"items": items})
}

func (h *Handler) handlePostPresets(w http.ResponseWriter, r *http.Request) {
	t := i18n.ServerT(r)
	if _, ok := h.requireAdmin(w, r, "server.err.adminOnly"); !ok {
		return
	}
	var body struct {
		Keys []string `json:"keys"`
	}
	_ = readJSONBody(r, &body)

	seen := make(map[int]bool)
	indexes := make([]int, 0, len(body.Keys))
	for _, k := range body.Keys {
		n, err := strconv.Atoi(strings.TrimSpace(k))
		if err != nil || n < 0 || n >= len(seed.BuiltinTemplates) || seen[n] {
			continue
		}
		seen[n] = true
		indexes = append(indexes, n)
	}
	if len(indexes) == 0 {
		writeError(w, http.StatusBadRequest, t("server.err.noPresetSelected"))
		return
	}

	locale := i18n.LocaleFromRequest(r)
	conn := h.dbMgr.DB()
	tx, err := conn.Begin()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	defer func() { _ = tx.Rollback() }()

	created := make([]seed.CreatedDef, 0, len(indexes))
	for _, idx := range indexes {
		tpl := seed.BuiltinTemplates[idx]
		fsJSON, _ := json.Marshal(tpl.Schema)
		fnJSON, _ := json.Marshal(tpl.Flow)
		icon := tpl.Icon
		d, err := repo.CreateDef(tx, repo.ProcDefInput{
			Name:       seed.LocalizeTemplateName(tpl.Name, locale),
			Category:   tpl.Category,
			Icon:       &icon,
			FormSchema: string(fsJSON),
			FlowNodes:  string(fnJSON),
			SortOrder:  tpl.Sort,
		}, 0)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		created = append(created, seed.CreatedDef{ID: d.ID, Name: d.Name})
	}
	if err := tx.Commit(); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, map[string]any{"created": created, "count": len(created)})
}

func (h *Handler) handlePostSeed(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.requireAdmin(w, r, "server.err.adminOnly"); !ok {
		return
	}
	force := r.URL.Query().Get("force") == "1"
	var res seed.Result
	var err error
	if force {
		res, err = seed.SeedBuiltinTemplates(h.dbMgr.DB())
	} else {
		res, err = seed.EnsureBuiltinSeeded(h.dbMgr.DB())
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeOK(w, res)
}
