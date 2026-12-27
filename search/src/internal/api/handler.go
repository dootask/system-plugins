package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"dootask/search-dashboard/internal/auth"
	"dootask/search-dashboard/internal/config"
	"dootask/search-dashboard/internal/conventions"
	"dootask/search-dashboard/internal/db"
	"dootask/search-dashboard/internal/engine"
	"dootask/search-dashboard/internal/status"
)

// EngineOps abstracts Manticore operations used by API handlers.
type EngineOps interface {
	KVDel(ctx context.Context, key string) error
	KVSet(ctx context.Context, key, value string) error
	TruncateTable(ctx context.Context, dt conventions.DataType) error
	SearchTest(ctx context.Context, dt conventions.DataType, query, mode string) ([]engine.TestHit, error)
}

// StatusProvider abstracts dashboard status retrieval.
type StatusProvider interface {
	GetStatus(ctx context.Context) (*status.DashboardStatus, error)
}

// Authenticator abstracts admin request verification.
type Authenticator interface {
	RequireAdmin(ctx context.Context, r *http.Request) (*auth.VerifiedUser, int, string)
}

// Handler serves all 8 dashboard API endpoints.
type Handler struct {
	cfg     *config.Config
	auth    Authenticator
	status  StatusProvider
	engine  EngineOps
	mariadb db.SQLClient
	redis   db.RedisClient
	now     func() time.Time
	loc     *time.Location
}

// NewHandler creates the API handler.
func NewHandler(
	cfg *config.Config,
	authenticator Authenticator,
	statusSvc StatusProvider,
	eng EngineOps,
	mariadb db.SQLClient,
	redisClient db.RedisClient,
) *Handler {
	return &Handler{
		cfg:     cfg,
		auth:    authenticator,
		status:  statusSvc,
		engine:  eng,
		mariadb: mariadb,
		redis:   redisClient,
		now:     time.Now,
		loc:     time.Local,
	}
}

// WithClock overrides time source and location for deterministic tests.
func (h *Handler) WithClock(now func() time.Time, loc *time.Location) *Handler {
	if now != nil {
		h.now = now
	}
	if loc != nil {
		h.loc = loc
	}
	return h
}

// ServeHTTP routes API paths (after stripping basePath if present) to handlers.
func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Path
	if h.cfg.BasePath != "" && h.cfg.BasePath != "/" {
		if strings.HasPrefix(p, h.cfg.BasePath+"/") {
			p = strings.TrimPrefix(p, h.cfg.BasePath)
		}
	}

	switch {
	case p == "/api/ping":
		if r.Method != http.MethodGet {
			writeMethodNotAllowed(w, http.MethodGet)
			return
		}
		h.handlePing(w)
	case p == "/api/status":
		if r.Method != http.MethodGet {
			writeMethodNotAllowed(w, http.MethodGet)
			return
		}
		h.withAdmin(h.handleStatus)(w, r)
	case p == "/api/failures":
		switch r.Method {
		case http.MethodGet:
			h.withAdmin(h.handleFailuresList)(w, r)
		case http.MethodPost:
			h.withAdmin(h.handleFailuresRetryAll)(w, r)
		case http.MethodDelete:
			h.withAdmin(h.handleFailuresClear)(w, r)
		default:
			writeMethodNotAllowed(w, "GET, POST, DELETE")
		}
	case strings.HasPrefix(p, "/api/failures/"):
		seg := strings.TrimPrefix(p, "/api/failures/")
		if strings.Contains(seg, "/") {
			writeError(w, http.StatusNotFound, "not found")
			return
		}
		switch r.Method {
		case http.MethodPost:
			h.withAdmin(func(w http.ResponseWriter, r *http.Request, user *auth.VerifiedUser) error {
				return h.handleFailureRetryOne(w, r, seg)
			})(w, r)
		case http.MethodDelete:
			h.withAdmin(func(w http.ResponseWriter, r *http.Request, user *auth.VerifiedUser) error {
				return h.handleFailureDeleteOne(w, r, seg)
			})(w, r)
		default:
			writeMethodNotAllowed(w, "POST, DELETE")
		}
	case p == "/api/locks/clear":
		if r.Method != http.MethodPost {
			writeMethodNotAllowed(w, http.MethodPost)
			return
		}
		h.withAdmin(h.handleLocksClear)(w, r)
	case p == "/api/rebuild":
		if r.Method != http.MethodPost {
			writeMethodNotAllowed(w, http.MethodPost)
			return
		}
		h.withAdmin(h.handleRebuild)(w, r)
	case p == "/api/refill":
		if r.Method != http.MethodPost {
			writeMethodNotAllowed(w, http.MethodPost)
			return
		}
		h.withAdmin(h.handleRefill)(w, r)
	case p == "/api/search-test":
		if r.Method != http.MethodGet {
			writeMethodNotAllowed(w, http.MethodGet)
			return
		}
		h.withAdmin(h.handleSearchTest)(w, r)
	default:
		writeError(w, http.StatusNotFound, "not found")
	}
}

// IsAPIPath reports whether the request path targets an API endpoint (with or without basePath).
func IsAPIPath(urlPath, basePath string) bool {
	if urlPath == "/api" || strings.HasPrefix(urlPath, "/api/") {
		return true
	}
	if basePath != "" && basePath != "/" {
		pref := basePath + "/api"
		if urlPath == pref || strings.HasPrefix(urlPath, pref+"/") {
			return true
		}
	}
	return false
}

func (h *Handler) withAdmin(fn func(w http.ResponseWriter, r *http.Request, user *auth.VerifiedUser) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		user, code, errMsg := h.auth.RequireAdmin(r.Context(), r)
		if code != http.StatusOK {
			writeError(w, code, errMsg)
			return
		}
		if err := fn(w, r, user); err != nil {
			log.Printf("[search-dashboard] api error: %v", err)
			writeError(w, http.StatusInternalServerError, err.Error())
		}
	}
}

func (h *Handler) handlePing(w http.ResponseWriter) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"app":     "search-dashboard",
		"version": h.cfg.PluginVersion,
	})
}

func (h *Handler) handleStatus(w http.ResponseWriter, r *http.Request, _ *auth.VerifiedUser) error {
	st, err := h.status.GetStatus(r.Context())
	if err != nil {
		return err
	}
	writeOK(w, st)
	return nil
}

type failureItem struct {
	ID                 int64   `json:"id"`
	DataType           string  `json:"data_type"`
	DataID             int64   `json:"data_id"`
	Action             string  `json:"action"`
	ErrorMessage       *string `json:"error_message"`
	RetryCount         int     `json:"retry_count"`
	LastRetryAt        *string `json:"last_retry_at"`
	CreatedAt          string  `json:"created_at"`
	NextRetryInMinutes int     `json:"nextRetryInMinutes"`
}

func (h *Handler) handleFailuresList(w http.ResponseWriter, r *http.Request, _ *auth.VerifiedUser) error {
	limit := 50
	if raw := r.URL.Query().Get("limit"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil {
			limit = n
		}
	}
	if limit < 1 {
		limit = 1
	}
	if limit > 200 {
		limit = 200
	}

	tbl := conventions.FailuresTable(h.cfg.DBPrefix)
	rows, err := h.mariadb.QueryContext(
		r.Context(),
		fmt.Sprintf(
			"SELECT id, data_type, data_id, action, error_message, retry_count, last_retry_at, created_at FROM %s ORDER BY updated_at DESC LIMIT %d",
			tbl,
			limit,
		),
	)
	if err != nil {
		return err
	}
	defer rows.Close()

	now := h.now()
	out := make([]failureItem, 0)
	for rows.Next() {
		var (
			id          int64
			dataType    string
			dataID      int64
			action      string
			errMsg      sql.NullString
			retryCount  int
			lastRetryAt any
			createdAt   any
		)
		if err := rows.Scan(&id, &dataType, &dataID, &action, &errMsg, &retryCount, &lastRetryAt, &createdAt); err != nil {
			return err
		}

		var errMsgPtr *string
		if errMsg.Valid {
			s := errMsg.String
			errMsgPtr = &s
		}

		var lastRetryPtr *string
		nextRetryInMinutes := 0
		if t, ok := parseDBTime(lastRetryAt, h.loc); ok {
			formatted := t.UTC().Format(time.RFC3339Nano)
			lastRetryPtr = &formatted
			delay := conventions.NextRetryDelayMinutes(retryCount)
			elapsed := int(math.Round(now.Sub(t).Minutes()))
			if diff := delay - elapsed; diff > 0 {
				nextRetryInMinutes = diff
			}
		}

		createdStr := ""
		if t, ok := parseDBTime(createdAt, h.loc); ok {
			createdStr = t.UTC().Format(time.RFC3339Nano)
		} else if createdAt != nil {
			createdStr = fmt.Sprint(createdAt)
		}

		out = append(out, failureItem{
			ID:                 id,
			DataType:           dataType,
			DataID:             dataID,
			Action:             action,
			ErrorMessage:       errMsgPtr,
			RetryCount:         retryCount,
			LastRetryAt:        lastRetryPtr,
			CreatedAt:          createdStr,
			NextRetryInMinutes: nextRetryInMinutes,
		})
	}
	if err := rows.Err(); err != nil {
		return err
	}
	writeOK(w, out)
	return nil
}

func (h *Handler) handleFailuresRetryAll(w http.ResponseWriter, r *http.Request, _ *auth.VerifiedUser) error {
	res, err := h.mariadb.ExecContext(
		r.Context(),
		fmt.Sprintf("UPDATE %s SET last_retry_at = NULL", conventions.FailuresTable(h.cfg.DBPrefix)),
	)
	if err != nil {
		return err
	}
	affected, _ := res.RowsAffected()
	writeOK(w, map[string]int64{"requeued": affected})
	return nil
}

func (h *Handler) handleFailuresClear(w http.ResponseWriter, r *http.Request, _ *auth.VerifiedUser) error {
	dt := r.URL.Query().Get("type")
	if dt != "" && !conventions.IsValidDataType(dt) {
		writeError(w, http.StatusBadRequest, "invalid type")
		return nil
	}

	tbl := conventions.FailuresTable(h.cfg.DBPrefix)
	var deleted int64
	for {
		var (
			res db.Result
			err error
		)
		if dt != "" {
			res, err = h.mariadb.ExecContext(
				r.Context(),
				fmt.Sprintf("DELETE FROM %s WHERE data_type = ? LIMIT %d", tbl, conventions.ClearChunkSize),
				dt,
			)
		} else {
			res, err = h.mariadb.ExecContext(
				r.Context(),
				fmt.Sprintf("DELETE FROM %s LIMIT %d", tbl, conventions.ClearChunkSize),
			)
		}
		if err != nil {
			return err
		}
		n, _ := res.RowsAffected()
		deleted += n
		if n < conventions.ClearChunkSize {
			break
		}
	}
	writeOK(w, map[string]int64{"deleted": deleted})
	return nil
}

func (h *Handler) handleFailureRetryOne(w http.ResponseWriter, r *http.Request, seg string) error {
	id := parsePositiveID(seg)
	if id == 0 {
		writeError(w, http.StatusBadRequest, "invalid id")
		return nil
	}
	_, err := h.mariadb.ExecContext(
		r.Context(),
		fmt.Sprintf("UPDATE %s SET last_retry_at = NULL WHERE id = ?", conventions.FailuresTable(h.cfg.DBPrefix)),
		id,
	)
	if err != nil {
		return err
	}
	writeOK(w, map[string]int64{"requeued": id})
	return nil
}

func (h *Handler) handleFailureDeleteOne(w http.ResponseWriter, r *http.Request, seg string) error {
	id := parsePositiveID(seg)
	if id == 0 {
		writeError(w, http.StatusBadRequest, "invalid id")
		return nil
	}
	_, err := h.mariadb.ExecContext(
		r.Context(),
		fmt.Sprintf("DELETE FROM %s WHERE id = ?", conventions.FailuresTable(h.cfg.DBPrefix)),
		id,
	)
	if err != nil {
		return err
	}
	writeOK(w, map[string]int64{"deleted": id})
	return nil
}

func (h *Handler) handleLocksClear(w http.ResponseWriter, r *http.Request, user *auth.VerifiedUser) error {
	keys := make([]string, 0, len(conventions.SyncCommands)+1)
	for _, c := range conventions.SyncCommands {
		keys = append(keys, conventions.LockRedisKey(h.cfg.CacheKeyPrefix, c.Signature))
	}
	keys = append(keys, conventions.CheckTimeRedisKey(h.cfg.CacheKeyPrefix))

	cleared, err := h.redis.Del(r.Context(), keys...)
	if err != nil {
		return err
	}
	log.Printf("[search-dashboard] locks cleared by admin %d: %d keys", user.UserID, cleared)
	writeOK(w, map[string]int64{"cleared": cleared})
	return nil
}

func (h *Handler) handleRebuild(w http.ResponseWriter, r *http.Request, user *auth.VerifiedUser) error {
	var body struct {
		Confirm string `json:"confirm"`
	}
	_ = decodeJSONBody(r, &body)
	if body.Confirm != "REBUILD" {
		writeError(w, http.StatusBadRequest, "confirm required")
		return nil
	}
	if err := h.engine.KVDel(r.Context(), conventions.KVSchemaKey); err != nil {
		return err
	}
	log.Printf("[search-dashboard] full rebuild triggered by admin %d", user.UserID)
	writeOK(w, map[string]bool{"rebuilding": true})
	return nil
}

func (h *Handler) handleRefill(w http.ResponseWriter, r *http.Request, user *auth.VerifiedUser) error {
	var body struct {
		Type string `json:"type"`
	}
	_ = decodeJSONBody(r, &body)
	if !conventions.IsValidDataType(body.Type) {
		writeError(w, http.StatusBadRequest, "invalid type")
		return nil
	}
	dt := conventions.DataType(body.Type)
	if err := h.engine.TruncateTable(r.Context(), dt); err != nil {
		return err
	}
	if err := h.engine.KVSet(r.Context(), conventions.KVPointerKeys[dt], "0"); err != nil {
		return err
	}
	log.Printf("[search-dashboard] refill %s triggered by admin %d", dt, user.UserID)
	writeOK(w, map[string]string{"refilling": body.Type})
	return nil
}

func (h *Handler) handleSearchTest(w http.ResponseWriter, r *http.Request, _ *auth.VerifiedUser) error {
	qs := r.URL.Query()
	q := truncateRunes(strings.TrimSpace(qs.Get("q")), 500)
	dtStr := qs.Get("type")
	if dtStr == "" {
		dtStr = string(conventions.TypeMsg)
	}
	mode := qs.Get("mode")
	if mode == "" {
		mode = "hybrid"
	}

	if q == "" {
		writeError(w, http.StatusBadRequest, "q required")
		return nil
	}
	if !conventions.IsValidDataType(dtStr) {
		writeError(w, http.StatusBadRequest, "invalid type")
		return nil
	}
	if mode != "fulltext" && mode != "vector" && mode != "hybrid" {
		writeError(w, http.StatusBadRequest, "invalid mode")
		return nil
	}

	started := h.now()
	hits, err := h.engine.SearchTest(r.Context(), conventions.DataType(dtStr), q, mode)
	if err != nil {
		return err
	}
	if hits == nil {
		hits = []engine.TestHit{}
	}
	tookMs := h.now().Sub(started).Milliseconds()
	if tookMs < 0 {
		tookMs = 0
	}
	writeOK(w, map[string]any{
		"hits":   hits,
		"tookMs": tookMs,
	})
	return nil
}

func parsePositiveID(seg string) int64 {
	if seg == "" {
		return 0
	}
	// Reject trailing garbage like "12abc" to match strict positive integer ID semantics
	id, err := strconv.ParseInt(seg, 10, 64)
	if err != nil || id <= 0 {
		return 0
	}
	return id
}

func truncateRunes(s string, max int) string {
	if utf8.RuneCountInString(s) <= max {
		return s
	}
	n := 0
	for i := range s {
		if n == max {
			return s[:i]
		}
		n++
	}
	return s
}

func decodeJSONBody(r *http.Request, dst any) error {
	if r.Body == nil {
		return errors.New("empty body")
	}
	defer r.Body.Close()
	return json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(dst)
}

func parseDBTime(v any, loc *time.Location) (time.Time, bool) {
	if v == nil {
		return time.Time{}, false
	}
	if loc == nil {
		loc = time.Local
	}
	switch x := v.(type) {
	case time.Time:
		if x.IsZero() {
			return time.Time{}, false
		}
		return x, true
	case *time.Time:
		if x == nil || x.IsZero() {
			return time.Time{}, false
		}
		return *x, true
	case []byte:
		return parseTimeString(string(x), loc)
	case string:
		return parseTimeString(x, loc)
	default:
		return time.Time{}, false
	}
}

func parseTimeString(s string, loc *time.Location) (time.Time, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return time.Time{}, false
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339} {
		if t, err := time.Parse(layout, s); err == nil {
			return t, true
		}
	}
	for _, layout := range []string{"2006-01-02 15:04:05.999999", "2006-01-02 15:04:05"} {
		if t, err := time.ParseInLocation(layout, s, loc); err == nil {
			return t, true
		}
	}
	return time.Time{}, false
}

func writeOK(w http.ResponseWriter, data any) {
	writeJSON(w, http.StatusOK, map[string]any{"data": data})
}

func writeError(w http.ResponseWriter, statusCode int, msg string) {
	writeJSON(w, statusCode, map[string]string{"error": msg})
}

func writeMethodNotAllowed(w http.ResponseWriter, allow string) {
	w.Header().Set("Allow", allow)
	writeError(w, http.StatusMethodNotAllowed, "method not allowed")
}

func writeJSON(w http.ResponseWriter, statusCode int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(statusCode)
	_ = json.NewEncoder(w).Encode(payload)
}
