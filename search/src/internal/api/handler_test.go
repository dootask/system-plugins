package api

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"dootask/search-dashboard/internal/auth"
	"dootask/search-dashboard/internal/config"
	"dootask/search-dashboard/internal/conventions"
	"dootask/search-dashboard/internal/db"
	"dootask/search-dashboard/internal/engine"
	"dootask/search-dashboard/internal/status"
)

type stubAuth struct {
	code int
	msg  string
	user *auth.VerifiedUser
}

func (a *stubAuth) RequireAdmin(_ context.Context, r *http.Request) (*auth.VerifiedUser, int, string) {
	if a.code != 0 {
		return a.user, a.code, a.msg
	}
	tok := auth.ExtractBearerToken(r)
	if tok == "" {
		return nil, http.StatusUnauthorized, "unauthorized"
	}
	if tok == "user-tok" {
		return nil, http.StatusForbidden, "admin only"
	}
	if tok != "admin-tok" {
		return nil, http.StatusUnauthorized, "invalid token"
	}
	return &auth.VerifiedUser{UserID: 42, Nickname: "Admin", IsAdmin: true}, http.StatusOK, ""
}

type stubStatusSvc struct {
	st  *status.DashboardStatus
	err error
}

func (s *stubStatusSvc) GetStatus(context.Context) (*status.DashboardStatus, error) {
	return s.st, s.err
}

type stubEngineOps struct {
	mu           sync.Mutex
	deletedKeys  []string
	setKVs       map[string]string
	truncated    []conventions.DataType
	searchHits   []engine.TestHit
	lastSearchDt conventions.DataType
	lastQuery    string
	lastMode     string
}

func (e *stubEngineOps) KVDel(_ context.Context, key string) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.deletedKeys = append(e.deletedKeys, key)
	return nil
}
func (e *stubEngineOps) KVSet(_ context.Context, key, value string) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.setKVs == nil {
		e.setKVs = map[string]string{}
	}
	e.setKVs[key] = value
	return nil
}
func (e *stubEngineOps) TruncateTable(_ context.Context, dt conventions.DataType) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.truncated = append(e.truncated, dt)
	return nil
}
func (e *stubEngineOps) SearchTest(_ context.Context, dt conventions.DataType, q, mode string) ([]engine.TestHit, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.lastSearchDt = dt
	e.lastQuery = q
	e.lastMode = mode
	return e.searchHits, nil
}

type mockFailureRows struct {
	rows [][]any
	idx  int
}

func (r *mockFailureRows) Columns() ([]string, error) {
	return []string{"id", "data_type", "data_id", "action", "error_message", "retry_count", "last_retry_at", "created_at"}, nil
}
func (r *mockFailureRows) Next() bool {
	if r.idx >= len(r.rows) {
		return false
	}
	r.idx++
	return true
}
func (r *mockFailureRows) Scan(dest ...any) error {
	row := r.rows[r.idx-1]
	*(dest[0].(*int64)) = row[0].(int64)
	*(dest[1].(*string)) = row[1].(string)
	*(dest[2].(*int64)) = row[2].(int64)
	*(dest[3].(*string)) = row[3].(string)
	*(dest[4].(*sql.NullString)) = row[4].(sql.NullString)
	*(dest[5].(*int)) = row[5].(int)
	*(dest[6].(*any)) = row[6]
	*(dest[7].(*any)) = row[7]
	return nil
}
func (r *mockFailureRows) Err() error   { return nil }
func (r *mockFailureRows) Close() error { return nil }

type mockExecRes int64

func (r mockExecRes) RowsAffected() (int64, error) { return int64(r), nil }

type mockMariaDB struct {
	queryFn func(query string, args ...any) (db.Rows, error)
	execFn  func(query string, args ...any) (db.Result, error)
}

func (m *mockMariaDB) QueryContext(_ context.Context, q string, args ...any) (db.Rows, error) {
	return m.queryFn(q, args...)
}
func (m *mockMariaDB) ExecContext(_ context.Context, q string, args ...any) (db.Result, error) {
	return m.execFn(q, args...)
}

type mockRedis struct {
	delKeys []string
	delRet  int64
}

func (r *mockRedis) Get(context.Context, string) (string, bool, error) { return "", false, nil }
func (r *mockRedis) MGet(context.Context, ...string) ([]*string, error) {
	return nil, nil
}
func (r *mockRedis) Del(_ context.Context, keys ...string) (int64, error) {
	r.delKeys = append([]string(nil), keys...)
	return r.delRet, nil
}

func TestAllAPIRoutes(t *testing.T) {
	now := time.Date(2026, 12, 27, 12, 10, 0, 0, time.UTC)
	cfg := &config.Config{
		PluginVersion:  "29.9.3",
		BasePath:       "/apps/search",
		CacheKeyPrefix: "pre_",
		DBPrefix:       "dt_",
	}
	eng := &stubEngineOps{
		searchHits: []engine.TestHit{{ID: 9, Snippet: "hello", Score: 0.95, Source: "both"}},
	}
	red := &mockRedis{delRet: 3}

	var deleteCalls int
	mdb := &mockMariaDB{
		queryFn: func(q string, _ ...any) (db.Rows, error) {
			if !strings.Contains(q, "dt_manticore_sync_failures") {
				return nil, errors.New("bad table")
			}
			// retry_count=2 -> delay=5min, last_retry_at=2 min ago -> nextRetryInMinutes=3
			return &mockFailureRows{
				rows: [][]any{
					{
						int64(7), "msg", int64(101), "sync",
						sql.NullString{String: "timeout", Valid: true},
						2,
						now.Add(-2 * time.Minute),
						now.Add(-10 * time.Minute),
					},
				},
			}, nil
		},
		execFn: func(q string, args ...any) (db.Result, error) {
			if strings.HasPrefix(q, "UPDATE") {
				return mockExecRes(5), nil
			}
			if strings.HasPrefix(q, "DELETE") {
				deleteCalls++
				if strings.Contains(q, "LIMIT 5000") {
					// Simulate 2 chunks: 5000 + 120
					if deleteCalls == 1 {
						return mockExecRes(5000), nil
					}
					return mockExecRes(120), nil
				}
				return mockExecRes(1), nil
			}
			return mockExecRes(0), nil
		},
	}

	stSvc := &stubStatusSvc{
		st: &status.DashboardStatus{
			Now:       now.UnixMilli(),
			Coverage:  []status.CoverageRow{},
			SyncTasks: []status.SyncTaskRow{},
			Totals:    status.TotalsStatus{History: []status.HistoryPoint{}},
			Failures:  status.FailuresStatus{ByType: map[string]int64{}},
		},
	}

	h := NewHandler(cfg, &stubAuth{}, stSvc, eng, mdb, red).WithClock(func() time.Time { return now }, time.UTC)

	req := func(method, path, token string, body any) *httptest.ResponseRecorder {
		var rdr *bytes.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rdr = bytes.NewReader(b)
		} else {
			rdr = bytes.NewReader(nil)
		}
		r := httptest.NewRequest(method, path, rdr)
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		return rec
	}

	// 1. GET /apps/search/api/ping and /api/ping (no auth)
	for _, p := range []string{"/apps/search/api/ping", "/api/ping"} {
		rec := req(http.MethodGet, p, "", nil)
		if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"version":"29.9.3"`) {
			t.Fatalf("%s failed: %d %s", p, rec.Code, rec.Body.String())
		}
	}

	// 2. Auth checks: missing -> 401, invalid -> 401, non-admin -> 403
	if rec := req(http.MethodGet, "/apps/search/api/status", "", nil); rec.Code != 401 {
		t.Fatalf("expected 401, got %d", rec.Code)
	}
	if rec := req(http.MethodGet, "/apps/search/api/status", "bad", nil); rec.Code != 401 {
		t.Fatalf("expected 401, got %d", rec.Code)
	}
	if rec := req(http.MethodGet, "/apps/search/api/status", "user-tok", nil); rec.Code != 403 {
		t.Fatalf("expected 403, got %d", rec.Code)
	}

	// 3. GET /apps/search/api/status
	if rec := req(http.MethodGet, "/apps/search/api/status", "admin-tok", nil); rec.Code != 200 {
		t.Fatalf("status failed: %d %s", rec.Code, rec.Body.String())
	}

	// 4. GET /apps/search/api/failures
	rec := req(http.MethodGet, "/apps/search/api/failures?limit=20", "admin-tok", nil)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"nextRetryInMinutes":3`) {
		t.Fatalf("failures list failed: %d %s", rec.Code, rec.Body.String())
	}

	// 5. POST /apps/search/api/failures
	rec = req(http.MethodPost, "/apps/search/api/failures", "admin-tok", nil)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"requeued":5`) {
		t.Fatalf("failures retry all failed: %d %s", rec.Code, rec.Body.String())
	}

	// 6. DELETE /apps/search/api/failures (chunked) + invalid type
	if rec := req(http.MethodDelete, "/apps/search/api/failures?type=bogus", "admin-tok", nil); rec.Code != 400 {
		t.Fatalf("expected 400 for invalid type, got %d", rec.Code)
	}
	rec = req(http.MethodDelete, "/apps/search/api/failures?type=msg", "admin-tok", nil)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"deleted":5120`) {
		t.Fatalf("failures clear failed: %d %s", rec.Code, rec.Body.String())
	}

	// 7. POST & DELETE /apps/search/api/failures/:id
	if rec := req(http.MethodPost, "/apps/search/api/failures/abc", "admin-tok", nil); rec.Code != 400 {
		t.Fatalf("expected 400 for bad id, got %d", rec.Code)
	}
	if rec := req(http.MethodPost, "/apps/search/api/failures/77", "admin-tok", nil); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"requeued":77`) {
		t.Fatalf("retry one failed: %d %s", rec.Code, rec.Body.String())
	}
	if rec := req(http.MethodDelete, "/apps/search/api/failures/77", "admin-tok", nil); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"deleted":77`) {
		t.Fatalf("delete one failed: %d %s", rec.Code, rec.Body.String())
	}

	// 8. POST /apps/search/api/locks/clear
	rec = req(http.MethodPost, "/apps/search/api/locks/clear", "admin-tok", nil)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"cleared":3`) {
		t.Fatalf("locks clear failed: %d %s", rec.Code, rec.Body.String())
	}
	if len(red.delKeys) != len(conventions.SyncCommands)+1 {
		t.Fatalf("expected %d keys deleted, got %d", len(conventions.SyncCommands)+1, len(red.delKeys))
	}

	// 9. POST /apps/search/api/rebuild
	if rec := req(http.MethodPost, "/apps/search/api/rebuild", "admin-tok", map[string]string{"confirm": "NO"}); rec.Code != 400 {
		t.Fatalf("expected 400 without REBUILD, got %d", rec.Code)
	}
	rec = req(http.MethodPost, "/apps/search/api/rebuild", "admin-tok", map[string]string{"confirm": "REBUILD"})
	if rec.Code != 200 || len(eng.deletedKeys) != 1 || eng.deletedKeys[0] != conventions.KVSchemaKey {
		t.Fatalf("rebuild failed: %d keys=%v", rec.Code, eng.deletedKeys)
	}

	// 10. POST /apps/search/api/refill
	if rec := req(http.MethodPost, "/apps/search/api/refill", "admin-tok", map[string]string{"type": "bad"}); rec.Code != 400 {
		t.Fatalf("expected 400 invalid type, got %d", rec.Code)
	}
	rec = req(http.MethodPost, "/apps/search/api/refill", "admin-tok", map[string]string{"type": "file"})
	if rec.Code != 200 || len(eng.truncated) != 1 || eng.truncated[0] != conventions.TypeFile || eng.setKVs[conventions.KVPointerKeys[conventions.TypeFile]] != "0" {
		t.Fatalf("refill failed: %d trunc=%v kvs=%v", rec.Code, eng.truncated, eng.setKVs)
	}

	// 11. GET /apps/search/api/search-test
	if rec := req(http.MethodGet, "/apps/search/api/search-test?q=", "admin-tok", nil); rec.Code != 400 {
		t.Fatalf("expected 400 empty q, got %d", rec.Code)
	}
	if rec := req(http.MethodGet, "/apps/search/api/search-test?q=hi&mode=bad", "admin-tok", nil); rec.Code != 400 {
		t.Fatalf("expected 400 bad mode, got %d", rec.Code)
	}
	rec = req(http.MethodGet, "/apps/search/api/search-test?q=hello&type=task&mode=vector", "admin-tok", nil)
	if rec.Code != 200 || eng.lastSearchDt != conventions.TypeTask || eng.lastMode != "vector" || !strings.Contains(rec.Body.String(), `"tookMs":0`) {
		t.Fatalf("search-test failed: %d %s", rec.Code, rec.Body.String())
	}

	// 12. Unknown API route -> 404 + no-store; wrong method -> 405
	if rec := req(http.MethodGet, "/apps/search/api/nope", "admin-tok", nil); rec.Code != 404 || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("expected 404 no-store, got %d %q", rec.Code, rec.Header().Get("Cache-Control"))
	}
	if rec := req(http.MethodPost, "/apps/search/api/ping", "", nil); rec.Code != 405 {
		t.Fatalf("expected 405, got %d", rec.Code)
	}
}
