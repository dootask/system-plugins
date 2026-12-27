package api

import (
	"bytes"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/xuri/excelize/v2"

	"dootask-approve/internal/auth"
	"dootask-approve/internal/config"
	"dootask-approve/internal/db"
	"dootask-approve/internal/dootask"
)

type mockDooTask struct {
	server *httptest.Server

	mu       sync.Mutex
	botCalls []map[string]any
}

func newMockDooTask(t *testing.T) *mockDooTask {
	t.Helper()
	m := &mockDooTask{}
	m.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		if token == "" {
			token = r.Header.Get("Token")
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/users/info":
			switch token {
			case "dta_admin":
				_ = json.NewEncoder(w).Encode(map[string]any{
					"ret": 1,
					"data": map[string]any{
						"userid": 1, "nickname": "管理员", "email": "admin@test.com",
						"identity": []string{"admin"}, "department": []int64{10},
					},
				})
			case "dta_user":
				_ = json.NewEncoder(w).Encode(map[string]any{
					"ret": 1,
					"data": map[string]any{
						"userid": 2, "nickname": "张三", "email": "u2@test.com",
						"identity": []string{}, "department": []int64{10},
					},
				})
			case "dta_approver":
				_ = json.NewEncoder(w).Encode(map[string]any{
					"ret": 1,
					"data": map[string]any{
						"userid": 3, "nickname": "李经理", "email": "u3@test.com",
						"identity": []string{}, "department": []int64{10},
					},
				})
			case "dta_outsider":
				_ = json.NewEncoder(w).Encode(map[string]any{
					"ret": 1,
					"data": map[string]any{
						"userid": 99, "nickname": "路人", "identity": []string{},
					},
				})
			default:
				_ = json.NewEncoder(w).Encode(map[string]any{"ret": -1, "msg": "invalid token"})
			}
		case "/api/users/basic":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ret": 1,
				"data": []map[string]any{
					{"userid": 1, "nickname": "管理员", "userimg": "http://nginx/uploads/a.png"},
					{"userid": 2, "nickname": "张三", "userimg": "{{RemoteURL}}/uploads/b.png"},
					{"userid": 3, "nickname": "李经理"},
				},
			})
		case "/api/users/info/departments":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ret": 1,
				"data": []map[string]any{
					{"id": 10, "name": "研发部", "parent_id": 0, "owner_userid": 3},
				},
			})
		case "/api/contacts/departments":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ret": 1,
				"data": map[string]any{
					"departments": []map[string]any{
						{"id": 10, "name": "研发部", "parent_id": 0, "level": 0},
					},
				},
			})
		case "/api/dialog/msg/sendbot":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			m.mu.Lock()
			m.botCalls = append(m.botCalls, body)
			m.mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{"ret": 1, "data": map[string]any{"id": 500, "dialog_id": 88}})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(m.server.Close)
	return m
}

func setupAPI(t *testing.T) (*Handler, *mockDooTask) {
	t.Helper()
	dataDir := t.TempDir()
	cfg := config.Config{
		Port:          "3000",
		DataDir:       dataDir,
		UploadDir:     filepath.Join(dataDir, "uploads"),
		Version:       "0.4.0-test",
		MaxUploadMB:   1,
	}
	mgr, err := db.Open(cfg.DBFilePath())
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	t.Cleanup(func() { _ = mgr.Close() })

	mock := newMockDooTask(t)
	dt := dootask.NewClient(mock.server.URL, mock.server.Client())
	authenticator := auth.New(dt, nil)
	return NewHandler(cfg, mgr, authenticator, dt), mock
}

func doReq(h http.Handler, method, path, token string, body any) *httptest.ResponseRecorder {
	var r io.Reader
	if body != nil {
		switch b := body.(type) {
		case []byte:
			r = bytes.NewReader(b)
		case string:
			r = strings.NewReader(b)
		default:
			raw, _ := json.Marshal(body)
			r = bytes.NewReader(raw)
		}
	}
	req := httptest.NewRequest(method, path, r)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	req.Header.Set("X-Lang", "zh")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestGlobalStrict401AndAdmin403Gate(t *testing.T) {
	h, _ := setupAPI(t)

	// Healthcheck must return 200 without auth
	rec := doReq(h, http.MethodGet, "/apps/approve/api/ping", "", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("ping expected 200, got %d", rec.Code)
	}
	rec2 := doReq(h, http.MethodGet, "/api/ping", "", nil)
	if rec2.Code != http.StatusOK {
		t.Fatalf("/api/ping expected 200, got %d", rec2.Code)
	}

	// All protected business & admin endpoints must return 401 when missing or invalid token
	protected := [][2]string{
		{http.MethodGet, "/apps/approve/api/me"},
		{http.MethodGet, "/apps/approve/api/counts"},
		{http.MethodGet, "/apps/approve/api/stats"},
		{http.MethodGet, "/apps/approve/api/categories"},
		{http.MethodGet, "/apps/approve/api/defs"},
		{http.MethodGet, "/apps/approve/api/defs?all=1"},
		{http.MethodPost, "/apps/approve/api/defs"},
		{http.MethodGet, "/apps/approve/api/defs/1"},
		{http.MethodPut, "/apps/approve/api/defs/1"},
		{http.MethodDelete, "/apps/approve/api/defs/1"},
		{http.MethodGet, "/apps/approve/api/depts"},
		{http.MethodGet, "/apps/approve/api/users?ids=1,2"},
		{http.MethodGet, "/apps/approve/api/insts"},
		{http.MethodPost, "/apps/approve/api/insts"},
		{http.MethodGet, "/apps/approve/api/insts/1"},
		{http.MethodPost, "/apps/approve/api/insts/1/comment"},
		{http.MethodPost, "/apps/approve/api/insts/1/resubmit"},
		{http.MethodPost, "/apps/approve/api/tasks/1/act"},
		{http.MethodGet, "/apps/approve/api/uploads"},
		{http.MethodPost, "/apps/approve/api/uploads"},
		{http.MethodPut, "/apps/approve/api/admin/categories"},
		{http.MethodGet, "/apps/approve/api/admin/insts"},
		{http.MethodDelete, "/apps/approve/api/admin/insts/1"},
		{http.MethodPost, "/apps/approve/api/admin/insts/1/void"},
		{http.MethodGet, "/apps/approve/api/admin/export"},
		{http.MethodGet, "/apps/approve/api/admin/backups"},
		{http.MethodPost, "/apps/approve/api/admin/backups"},
		{http.MethodPut, "/apps/approve/api/admin/backups?name=a.zip"},
		{http.MethodGet, "/apps/approve/api/admin/backups/approve-20260101-000000.zip"},
		{http.MethodPost, "/apps/approve/api/admin/backups/approve-20260101-000000.zip"},
		{http.MethodDelete, "/apps/approve/api/admin/backups/approve-20260101-000000.zip"},
		{http.MethodGet, "/apps/approve/api/admin/migrate"},
		{http.MethodPost, "/apps/approve/api/admin/migrate"},
		{http.MethodGet, "/apps/approve/api/admin/presets"},
		{http.MethodPost, "/apps/approve/api/admin/presets"},
		{http.MethodPost, "/apps/approve/api/admin/seed"},
		{http.MethodGet, "/apps/approve/api/nonexistent"},
	}

	for _, ep := range protected {
		rNoTok := doReq(h, ep[0], ep[1], "", nil)
		if rNoTok.Code != http.StatusUnauthorized {
			t.Errorf("%s %s without token: expected 401, got %d", ep[0], ep[1], rNoTok.Code)
		}
		rBadTok := doReq(h, ep[0], ep[1], "dta_invalid", nil)
		if rBadTok.Code != http.StatusUnauthorized {
			t.Errorf("%s %s with invalid token: expected 401, got %d", ep[0], ep[1], rBadTok.Code)
		}
	}

	// All admin endpoints must strictly return 403 for normal authenticated user
	adminOnly := [][2]string{
		{http.MethodGet, "/apps/approve/api/defs?all=1"},
		{http.MethodPost, "/apps/approve/api/defs"},
		{http.MethodPut, "/apps/approve/api/defs/1"},
		{http.MethodDelete, "/apps/approve/api/defs/1"},
		{http.MethodPut, "/apps/approve/api/admin/categories"},
		{http.MethodGet, "/apps/approve/api/admin/insts"},
		{http.MethodDelete, "/apps/approve/api/admin/insts/1"},
		{http.MethodPost, "/apps/approve/api/admin/insts/1/void"},
		{http.MethodGet, "/apps/approve/api/admin/export"},
		{http.MethodGet, "/apps/approve/api/admin/backups"},
		{http.MethodPost, "/apps/approve/api/admin/backups"},
		{http.MethodPut, "/apps/approve/api/admin/backups?name=a.zip"},
		{http.MethodGet, "/apps/approve/api/admin/backups/approve-20260101-000000.zip"},
		{http.MethodPost, "/apps/approve/api/admin/backups/approve-20260101-000000.zip"},
		{http.MethodDelete, "/apps/approve/api/admin/backups/approve-20260101-000000.zip"},
		{http.MethodGet, "/apps/approve/api/admin/migrate"},
		{http.MethodPost, "/apps/approve/api/admin/migrate"},
		{http.MethodGet, "/apps/approve/api/admin/presets"},
		{http.MethodPost, "/apps/approve/api/admin/presets"},
		{http.MethodPost, "/apps/approve/api/admin/seed"},
	}

	for _, ep := range adminOnly {
		r := doReq(h, ep[0], ep[1], "dta_user", nil)
		if r.Code != http.StatusForbidden {
			t.Errorf("%s %s as non-admin: expected 403, got %d", ep[0], ep[1], r.Code)
		}
	}
}

func TestEndToEndWorkflowUploadExportBackup(t *testing.T) {
	h, mock := setupAPI(t)

	// 1. Seed builtin templates as admin
	rec := doReq(h, http.MethodPost, "/apps/approve/api/admin/seed", "dta_admin", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("seed failed: %d %s", rec.Code, rec.Body.String())
	}

	// 2. List defs as normal user -> should get 24 enabled templates
	rec = doReq(h, http.MethodGet, "/apps/approve/api/defs", "dta_user", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("list defs: %d", rec.Code)
	}
	var defsResp struct {
		Data []struct {
			ID   int64  `json:"id"`
			Name string `json:"name"`
		} `json:"data"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &defsResp)
	if len(defsResp.Data) != 24 {
		t.Fatalf("expected 24 seeded defs, got %d", len(defsResp.Data))
	}
	leaveDefID := defsResp.Data[0].ID

	// 3. Upload a PNG image
	var mp bytes.Buffer
	mw := multipart.NewWriter(&mp)
	part, _ := mw.CreateFormFile("file", "receipt.png")
	_, _ = part.Write([]byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00})
	_ = mw.Close()
	upReq := httptest.NewRequest(http.MethodPost, "/apps/approve/api/uploads", &mp)
	upReq.Header.Set("Authorization", "Bearer dta_user")
	upReq.Header.Set("Content-Type", mw.FormDataContentType())
	upRec := httptest.NewRecorder()
	h.ServeHTTP(upRec, upReq)
	if upRec.Code != http.StatusCreated {
		t.Fatalf("upload failed: %d %s", upRec.Code, upRec.Body.String())
	}
	var upResp struct {
		Data struct {
			URL string `json:"url"`
		} `json:"data"`
	}
	_ = json.Unmarshal(upRec.Body.Bytes(), &upResp)
	if !strings.HasPrefix(upResp.Data.URL, "/apps/approve/api/uploads/") {
		t.Fatalf("unexpected upload url: %q", upResp.Data.URL)
	}
	// Fetch uploaded PNG without auth -> inline image/png + immutable cache
	imgRec := doReq(h, http.MethodGet, upResp.Data.URL, "", nil)
	if imgRec.Code != http.StatusOK || imgRec.Header().Get("Content-Type") != "image/png" {
		t.Fatalf("serve upload failed: %d %q", imgRec.Code, imgRec.Header().Get("Content-Type"))
	}

	// 4. Submit approval with missing required fields -> 400 with errors map
	rec = doReq(h, http.MethodPost, "/apps/approve/api/insts", "dta_user", map[string]any{
		"defId":    leaveDefID,
		"formData": map[string]any{},
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 validation failure, got %d", rec.Code)
	}

	// 5. Submit valid leave approval (leader resolves to user 3 via mock /api/users/info/departments)
	rec = doReq(h, http.MethodPost, "/apps/approve/api/insts", "dta_user", map[string]any{
		"defId": leaveDefID,
		"title": "张三请年假",
		"formData": map[string]any{
			"leaveType": "年假",
			"startTime": "2026-06-01 09:00",
			"endTime":   "2026-06-02 18:00",
			"days":      2,
			"reason":    "休息两天",
		},
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("submit approval failed: %d %s", rec.Code, rec.Body.String())
	}
	var createResp struct {
		Data struct {
			ID int64 `json:"id"`
		} `json:"data"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &createResp)
	instID := createResp.Data.ID

	// Outsider cannot view detail -> 403
	rec = doReq(h, http.MethodGet, "/apps/approve/api/insts/"+strconv.FormatInt(instID, 10), "dta_outsider", nil)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected outsider 403, got %d", rec.Code)
	}

	// Approver sees it in todo & counts.todo == 1
	rec = doReq(h, http.MethodGet, "/apps/approve/api/counts", "dta_approver", nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"todo":1`) {
		t.Fatalf("expected approver todo=1, got %d %s", rec.Code, rec.Body.String())
	}

	// Get detail as approver -> extract active_task.id and approve
	rec = doReq(h, http.MethodGet, "/apps/approve/api/insts/"+strconv.FormatInt(instID, 10), "dta_approver", nil)
	var detResp struct {
		Data struct {
			CanAct     bool `json:"can_act"`
			ActiveTask struct {
				ID int64 `json:"id"`
			} `json:"active_task"`
		} `json:"data"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &detResp)
	if !detResp.Data.CanAct || detResp.Data.ActiveTask.ID <= 0 {
		t.Fatalf("expected approver can_act with active_task: %s", rec.Body.String())
	}

	// Comment with attached image
	rec = doReq(h, http.MethodPost, "/apps/approve/api/insts/"+strconv.FormatInt(instID, 10)+"/comment", "dta_user", map[string]any{
		"comment": "补充证明",
		"images":  []map[string]any{{"name": "receipt.png", "url": upResp.Data.URL, "size": 9, "mime": "image/png"}},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("comment failed: %d %s", rec.Code, rec.Body.String())
	}

	// Approve task
	rec = doReq(h, http.MethodPost, "/apps/approve/api/tasks/"+strconv.FormatInt(detResp.Data.ActiveTask.ID, 10)+"/act", "dta_approver", map[string]any{
		"action":  "approve",
		"comment": "同意",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("act approve failed: %d %s", rec.Code, rec.Body.String())
	}

	// Verify bot notifications sent (1 reviewer on start + 1 result on approve)
	mock.mu.Lock()
	botCount := len(mock.botCalls)
	mock.mu.Unlock()
	if botCount < 2 {
		t.Fatalf("expected >= 2 bot card calls, got %d", botCount)
	}

	// 6. Admin export XLSX -> download via short link -> parse with excelize
	rec = doReq(h, http.MethodGet, "/apps/approve/api/admin/export?defId="+strconv.FormatInt(leaveDefID, 10), "dta_admin", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("export failed: %d %s", rec.Code, rec.Body.String())
	}
	var expResp struct {
		Data struct {
			URL  string `json:"url"`
			Rows int    `json:"rows"`
		} `json:"data"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &expResp)
	if expResp.Data.Rows != 1 || !strings.HasPrefix(expResp.Data.URL, "/apps/approve/api/downloads/") {
		t.Fatalf("unexpected export resp: %+v", expResp.Data)
	}
	dlRec := doReq(h, http.MethodGet, expResp.Data.URL, "", nil)
	if dlRec.Code != http.StatusOK || dlRec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("download export failed: %d", dlRec.Code)
	}
	wb, err := excelize.OpenReader(bytes.NewReader(dlRec.Body.Bytes()))
	if err != nil {
		t.Fatalf("parse downloaded xlsx: %v", err)
	}
	_ = wb.Close()

	// 7. Admin backup create & download via short link
	rec = doReq(h, http.MethodPost, "/apps/approve/api/admin/backups", "dta_admin", nil)
	if rec.Code != http.StatusCreated {
		t.Fatalf("create backup failed: %d %s", rec.Code, rec.Body.String())
	}
	var bkResp struct {
		Data struct {
			Name string `json:"name"`
		} `json:"data"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &bkResp)
	rec = doReq(h, http.MethodGet, "/apps/approve/api/admin/backups/"+bkResp.Data.Name, "dta_admin", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("get backup download link failed: %d", rec.Code)
	}
	var bkDl struct {
		Data struct {
			URL string `json:"url"`
		} `json:"data"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &bkDl)
	zipRec := doReq(h, http.MethodGet, bkDl.Data.URL, "", nil)
	if zipRec.Code != http.StatusOK || zipRec.Header().Get("Content-Type") != "application/zip" {
		t.Fatalf("download zip failed: %d %q", zipRec.Code, zipRec.Header().Get("Content-Type"))
	}

	// 8. Admin void approved instance -> then delete -> unreferenced upload removed
	rec = doReq(h, http.MethodPost, "/apps/approve/api/admin/insts/"+strconv.FormatInt(instID, 10)+"/void", "dta_admin", map[string]any{
		"reason": "测试作废",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("void failed: %d %s", rec.Code, rec.Body.String())
	}
	rec = doReq(h, http.MethodDelete, "/apps/approve/api/admin/insts/"+strconv.FormatInt(instID, 10), "dta_admin", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("delete inst failed: %d %s", rec.Code, rec.Body.String())
	}
	// Upload should have been garbage-collected!
	imgAfter := doReq(h, http.MethodGet, upResp.Data.URL, "", nil)
	if imgAfter.Code != http.StatusNotFound {
		t.Fatalf("expected upload cleaned up after inst delete, got %d", imgAfter.Code)
	}
}

func TestBug02ResubmitValidationBug05OpenAPIReturnResubmitBug06DeleteDefInUse(t *testing.T) {
	h, _ := setupAPI(t)

	// Seed templates (index 0 = 请假, has days min=0.5 & required fields)
	rec := doReq(h, http.MethodPost, "/apps/approve/api/admin/seed", "dta_admin", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("seed: %d", rec.Code)
	}
	defsRec := doReq(h, http.MethodGet, "/apps/approve/api/defs", "dta_user", nil)
	var defsResp struct {
		Data []struct {
			ID int64 `json:"id"`
		} `json:"data"`
	}
	_ = json.Unmarshal(defsRec.Body.Bytes(), &defsResp)
	leaveDefID := defsResp.Data[0].ID

	// Submit valid leave approval -> approver 3 is pending
	subRec := doReq(h, http.MethodPost, "/apps/approve/api/insts", "dta_user", map[string]any{
		"defId": leaveDefID,
		"title": "请假校验测试",
		"formData": map[string]any{
			"leaveType": "年假",
			"startTime": "2026-07-01 09:00",
			"endTime":   "2026-07-02 18:00",
			"days":      2,
			"reason":    "休假",
		},
	})
	if subRec.Code != http.StatusCreated {
		t.Fatalf("submit: %d %s", subRec.Code, subRec.Body.String())
	}
	var createResp struct {
		Data struct {
			ID int64 `json:"id"`
		} `json:"data"`
	}
	_ = json.Unmarshal(subRec.Body.Bytes(), &createResp)
	instID := createResp.Data.ID

	// BUG-06: Deleting a template referenced by existing instances returns friendly 400 (no SQLite FOREIGN KEY leak)
	delDefRec := doReq(h, http.MethodDelete, "/apps/approve/api/defs/"+strconv.FormatInt(leaveDefID, 10), "dta_admin", nil)
	if delDefRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 deleting in-use def, got %d %s", delDefRec.Code, delDefRec.Body.String())
	}
	if strings.Contains(strings.ToUpper(delDefRec.Body.String()), "FOREIGN KEY") || !strings.Contains(delDefRec.Body.String(), "已有历史审批单") {
		t.Fatalf("expected friendly Chinese i18n error without FOREIGN KEY, got %s", delDefRec.Body.String())
	}

	// Fetch active task ID
	detRec := doReq(h, http.MethodGet, "/apps/approve/api/insts/"+strconv.FormatInt(instID, 10), "dta_approver", nil)
	var detResp struct {
		Data struct {
			ActiveTask struct {
				ID int64 `json:"id"`
			} `json:"active_task"`
		} `json:"data"`
	}
	_ = json.Unmarshal(detRec.Body.Bytes(), &detResp)
	taskID := detResp.Data.ActiveTask.ID

	// BUG-05 guard: while running (not yet returned), initiator calling action=return + resubmitForm MUST get 403
	rec = doReq(h, http.MethodPost, "/apps/approve/api/tasks/"+strconv.FormatInt(taskID, 10)+"/act", "dta_user", map[string]any{
		"action":       "return",
		"resubmitForm": map[string]any{"days": 2},
	})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when inst is not pending, got %d %s", rec.Code, rec.Body.String())
	}

	// Approver 3 returns to initiator
	rec = doReq(h, http.MethodPost, "/apps/approve/api/tasks/"+strconv.FormatInt(taskID, 10)+"/act", "dta_approver", map[string]any{
		"action":  "return",
		"comment": "天数需核对",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("return: %d %s", rec.Code, rec.Body.String())
	}

	// BUG-02: /insts/:id/resubmit with negative days / missing reason MUST return 400
	badResub := doReq(h, http.MethodPost, "/apps/approve/api/insts/"+strconv.FormatInt(instID, 10)+"/resubmit", "dta_user", map[string]any{
		"formData": map[string]any{
			"leaveType": "年假",
			"startTime": "2026-07-01 09:00",
			"endTime":   "2026-07-02 18:00",
			"days":      -5,
			"reason":    "",
		},
	})
	if badResub.Code != http.StatusBadRequest {
		t.Fatalf("BUG-02: expected 400 on invalid resubmit formData, got %d %s", badResub.Code, badResub.Body.String())
	}

	// BUG-05: outsider calling /tasks/:id/act action=return + resubmitForm still gets 403
	rec = doReq(h, http.MethodPost, "/apps/approve/api/tasks/"+strconv.FormatInt(taskID, 10)+"/act", "dta_outsider", map[string]any{
		"action": "return",
		"resubmitForm": map[string]any{
			"leaveType": "年假",
			"startTime": "2026-07-01 09:00",
			"endTime":   "2026-07-02 18:00",
			"days":      1,
			"reason":    "改好了",
		},
	})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("BUG-05: expected 403 for outsider, got %d", rec.Code)
	}

	// BUG-05: initiator calling /tasks/:id/act action=return + invalid resubmitForm gets 400
	rec = doReq(h, http.MethodPost, "/apps/approve/api/tasks/"+strconv.FormatInt(taskID, 10)+"/act", "dta_user", map[string]any{
		"action":       "return",
		"resubmitForm": map[string]any{"days": -1},
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("BUG-05: expected 400 for invalid resubmitForm via /tasks/:id/act, got %d %s", rec.Code, rec.Body.String())
	}

	// BUG-05: initiator calling /tasks/:id/act action=return + valid resubmitForm succeeds 200 and reopens approval!
	rec = doReq(h, http.MethodPost, "/apps/approve/api/tasks/"+strconv.FormatInt(taskID, 10)+"/act", "dta_user", map[string]any{
		"action": "return",
		"resubmitForm": map[string]any{
			"leaveType": "年假",
			"startTime": "2026-07-01 09:00",
			"endTime":   "2026-07-02 18:00",
			"days":      1.5,
			"reason":    "已修正天数",
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("BUG-05: expected 200 on initiator resubmit via /tasks/:id/act, got %d %s", rec.Code, rec.Body.String())
	}

	// BUG-03 HTTP check: approver 3 adds admin (user 1) via addsign -> user 1 approves -> appears in box=done & counts.done
	detRec2 := doReq(h, http.MethodGet, "/apps/approve/api/insts/"+strconv.FormatInt(instID, 10), "dta_approver", nil)
	_ = json.Unmarshal(detRec2.Body.Bytes(), &detResp)
	taskID2 := detResp.Data.ActiveTask.ID

	rec = doReq(h, http.MethodPost, "/apps/approve/api/tasks/"+strconv.FormatInt(taskID2, 10)+"/act", "dta_approver", map[string]any{
		"action":    "addsign",
		"addsignTo": []int64{1},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("addsign: %d %s", rec.Code, rec.Body.String())
	}
	rec = doReq(h, http.MethodPost, "/apps/approve/api/tasks/"+strconv.FormatInt(taskID2, 10)+"/act", "dta_admin", map[string]any{
		"action":  "approve",
		"comment": "加签通过",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("addsign approve: %d %s", rec.Code, rec.Body.String())
	}
	doneRec := doReq(h, http.MethodGet, "/apps/approve/api/insts?box=done", "dta_admin", nil)
	if !strings.Contains(doneRec.Body.String(), `"total":1`) {
		t.Fatalf("BUG-03: expected addsign user in box=done, got %s", doneRec.Body.String())
	}
	cntRec := doReq(h, http.MethodGet, "/apps/approve/api/counts", "dta_admin", nil)
	if !strings.Contains(cntRec.Body.String(), `"done":1`) {
		t.Fatalf("BUG-03: expected counts.done=1 for addsign user, got %s", cntRec.Body.String())
	}
}
