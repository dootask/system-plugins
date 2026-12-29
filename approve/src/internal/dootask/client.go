package dootask

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"dootask-approve/internal/model"
)

const (
	userCacheTTL  = 5 * time.Minute
	userBatchSize = 50
)

// UserInfo matches GET /api/users/info data payload.
type UserInfo struct {
	UserID     int64    `json:"userid"`
	Nickname   string   `json:"nickname"`
	Email      string   `json:"email"`
	Identity   []string `json:"identity"`
	Department []int64  `json:"department"`
}

// DeptRow matches GET /api/users/info/departments element.
type DeptRow struct {
	ID            int64   `json:"id"`
	Name          string  `json:"name"`
	ParentID      int64   `json:"parent_id"`
	OwnerUserID   int64   `json:"owner_userid"`
	DeputyUserIDs []int64 `json:"deputy_userids"`
}

type userBasicRow struct {
	UserID   int64  `json:"userid"`
	Nickname string `json:"nickname"`
	Email    string `json:"email"`
	UserImg  string `json:"userimg"`
}

type cachedUser struct {
	value     model.UserLite
	expiresAt time.Time
}

// Client talks directly to DooTask's internal HTTP API (http://nginx by default).
type Client struct {
	server     string
	httpClient *http.Client

	mu        sync.RWMutex
	userCache map[int64]cachedUser
}

// NewClient creates a DooTask HTTP API client.
func NewClient(server string, httpClient *http.Client) *Client {
	if server == "" {
		server = "http://nginx"
	}
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 8 * time.Second}
	}
	return &Client{
		server:     strings.TrimRight(server, "/"),
		httpClient: httpClient,
		userCache:  make(map[int64]cachedUser),
	}
}

type apiEnvelope struct {
	Ret  *int            `json:"ret"`
	Msg  string          `json:"msg"`
	Data json.RawMessage `json:"data"`
}

func (c *Client) doRequest(ctx context.Context, method, pathWithQuery, token string, payload any) (json.RawMessage, error) {
	var bodyReader io.Reader
	if payload != nil {
		buf, err := json.Marshal(payload)
		if err != nil {
			return nil, err
		}
		bodyReader = bytes.NewReader(buf)
	}

	req, err := http.NewRequestWithContext(ctx, method, c.server+pathWithQuery, bodyReader)
	if err != nil {
		return nil, err
	}
	// App tokens (dta_) and PATs (dtp_) go in Authorization: Bearer; legacy user tokens go in Token.
	if token != "" {
		if strings.HasPrefix(token, "dta_") || strings.HasPrefix(token, "dtp_") {
			req.Header.Set("Authorization", "Bearer "+token)
		} else {
			req.Header.Set("Token", token)
		}
	}
	req.Header.Set("User-Agent", "DooTask-Go-Client/1.0")
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("HTTP %d %s", resp.StatusCode, resp.Status)
	}

	var env apiEnvelope
	if err := json.Unmarshal(raw, &env); err != nil {
		return nil, fmt.Errorf("invalid response format: %w", err)
	}
	if env.Ret == nil {
		return nil, errors.New("invalid response format")
	}
	if *env.Ret != 1 {
		msg := env.Msg
		if msg == "" {
			msg = "API error"
		}
		return nil, errors.New(msg)
	}
	return env.Data, nil
}

// VerifyUserToken verifies token against /api/users/info and returns the verified user info.
func (c *Client) VerifyUserToken(ctx context.Context, token string) (*UserInfo, error) {
	if token == "" {
		return nil, errors.New("empty token")
	}
	data, err := c.doRequest(ctx, http.MethodGet, "/api/users/info", token, nil)
	if err != nil {
		return nil, err
	}
	var info UserInfo
	if err := json.Unmarshal(data, &info); err != nil {
		return nil, err
	}
	if info.UserID <= 0 {
		return nil, errors.New("invalid userid")
	}
	if info.Nickname == "" {
		info.Nickname = fmt.Sprintf("用户#%d", info.UserID)
	}
	return &info, nil
}

// GetUserPrimaryDept returns the user's primary department ID, or nil if unavailable.
func (c *Client) GetUserPrimaryDept(ctx context.Context, token string) *int64 {
	if token == "" {
		return nil
	}
	info, err := c.VerifyUserToken(ctx, token)
	if err != nil || len(info.Department) == 0 || info.Department[0] <= 0 {
		return nil
	}
	deptID := info.Department[0]
	return &deptID
}

// GetUserDepartments fetches GET /api/users/info/departments.
func (c *Client) GetUserDepartments(ctx context.Context, token string) []DeptRow {
	if token == "" {
		return nil
	}
	data, err := c.doRequest(ctx, http.MethodGet, "/api/users/info/departments", token, nil)
	if err != nil {
		return nil
	}
	var rows []DeptRow
	if err := json.Unmarshal(data, &rows); err != nil {
		return nil
	}
	return rows
}

var (
	remoteURLPrefixRE = regexp.MustCompile(`^\{\{RemoteURL\}\}/?`)
	internalOriginRE  = regexp.MustCompile(`(?i)^https?://(nginx|localhost|127\.0\.0\.1)(:\d+)?`)
)

// NormalizeAvatar strips internal origins and {{RemoteURL}} so browsers can load same-origin avatars.
func (c *Client) NormalizeAvatar(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	s = remoteURLPrefixRE.ReplaceAllString(s, "/")
	if c.server != "" && strings.HasPrefix(s, c.server) {
		s = strings.TrimPrefix(s, c.server)
	}
	s = internalOriginRE.ReplaceAllString(s, "")
	return s
}

// ResolveUsers batch-resolves user nicknames (50 per batch, 5-minute TTL cache).
// Missing or failed entries fall back to "用户#<id>" with Fallback=true and are NOT cached.
func (c *Client) ResolveUsers(ctx context.Context, ids []int64, token string) map[int64]model.UserLite {
	result := make(map[int64]model.UserLite, len(ids))
	seen := make(map[int64]struct{}, len(ids))
	missing := make([]int64, 0, len(ids))
	now := time.Now()

	c.mu.Lock()
	for _, id := range ids {
		if id <= 0 {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		if hit, ok := c.userCache[id]; ok && hit.expiresAt.After(now) {
			result[id] = hit.value
		} else {
			if ok {
				delete(c.userCache, id)
			}
			missing = append(missing, id)
		}
	}
	c.mu.Unlock()

	if len(missing) > 0 && token != "" {
		var wg sync.WaitGroup
		var resMu sync.Mutex
		for i := 0; i < len(missing); i += userBatchSize {
			end := i + userBatchSize
			if end > len(missing) {
				end = len(missing)
			}
			chunk := missing[i:end]
			wg.Add(1)
			go func(batch []int64) {
				defer wg.Done()
				q := make([]string, 0, len(batch))
				for _, uid := range batch {
					q = append(q, "userid[]="+strconv.FormatInt(uid, 10))
				}
				data, err := c.doRequest(ctx, http.MethodGet, "/api/users/basic?"+strings.Join(q, "&"), token, nil)
				if err != nil {
					return
				}
				var list []userBasicRow
				if err := json.Unmarshal(data, &list); err != nil {
					return
				}
				exp := time.Now().Add(userCacheTTL)
				resMu.Lock()
				defer resMu.Unlock()
				c.mu.Lock()
				defer c.mu.Unlock()
				for _, u := range list {
					nick := strings.TrimSpace(u.Nickname)
					if u.UserID <= 0 || nick == "" {
						continue
					}
					lite := model.UserLite{
						UserID:   u.UserID,
						Nickname: nick,
						Email:    u.Email,
						Avatar:   c.NormalizeAvatar(u.UserImg),
					}
					c.userCache[u.UserID] = cachedUser{value: lite, expiresAt: exp}
					result[u.UserID] = lite
				}
			}(chunk)
		}
		wg.Wait()
	}

	for _, id := range missing {
		if _, ok := result[id]; !ok {
			result[id] = model.UserLite{
				UserID:   id,
				Nickname: fmt.Sprintf("用户#%d", id),
				Fallback: true,
			}
		}
	}
	return result
}

// ResolveRoleMembers resolves users belonging to the given identity keys via GET /api/users/lists.
func (c *Client) ResolveRoleMembers(ctx context.Context, identities []string, token string) []int64 {
	if len(identities) == 0 || token == "" {
		return nil
	}
	var mu sync.Mutex
	set := make(map[int64]struct{})
	var wg sync.WaitGroup
	for _, identity := range identities {
		if identity == "" {
			continue
		}
		wg.Add(1)
		go func(idKey string) {
			defer wg.Done()
			q := url.Values{}
			q.Set("keys[identity]", idKey)
			q.Set("pagesize", "100")
			data, err := c.doRequest(ctx, http.MethodGet, "/api/users/lists?"+q.Encode(), token, nil)
			if err != nil {
				return
			}
			var resp struct {
				Data []struct {
					UserID int64 `json:"userid"`
				} `json:"data"`
			}
			if err := json.Unmarshal(data, &resp); err != nil {
				return
			}
			mu.Lock()
			for _, r := range resp.Data {
				if r.UserID > 0 {
					set[r.UserID] = struct{}{}
				}
			}
			mu.Unlock()
		}(identity)
	}
	wg.Wait()

	out := make([]int64, 0, len(set))
	for uid := range set {
		out = append(out, uid)
	}
	return out
}

// FetchDepartments fetches all departments via GET /api/contacts/departments.
func (c *Client) FetchDepartments(ctx context.Context, token string) []model.DeptLite {
	if token == "" {
		return []model.DeptLite{}
	}
	data, err := c.doRequest(ctx, http.MethodGet, "/api/contacts/departments", token, nil)
	if err != nil {
		return []model.DeptLite{}
	}
	var resp struct {
		Departments []model.DeptLite `json:"departments"`
	}
	if err := json.Unmarshal(data, &resp); err != nil {
		return []model.DeptLite{}
	}
	out := make([]model.DeptLite, 0, len(resp.Departments))
	for _, d := range resp.Departments {
		if d.ID != 0 && d.Name != "" {
			out = append(out, d)
		}
	}
	return out
}

// FetchDepartmentNames returns a map of department ID -> department name.
func (c *Client) FetchDepartmentNames(ctx context.Context, token string) map[int64]string {
	depts := c.FetchDepartments(ctx, token)
	m := make(map[int64]string, len(depts))
	for _, d := range depts {
		m[d.ID] = d.Name
	}
	return m
}

// SentCard holds the dialog/message IDs returned by sendbot.
type SentCard struct {
	DialogID *int64
	MsgID    *int64
}

// SendApprovalCard sends a markdown card using the approval-alert bot. Never panics; returns nil on error.
func (c *Client) SendApprovalCard(ctx context.Context, toUserID int64, text, operatorToken string) *SentCard {
	if operatorToken == "" {
		return nil
	}
	payload := map[string]any{
		"userid":   toUserID,
		"text":     text,
		"bot_type": "approval-alert",
	}
	data, err := c.doRequest(ctx, http.MethodPost, "/api/dialog/msg/sendbot", operatorToken, payload)
	if err != nil {
		return nil
	}
	var res struct {
		ID       int64 `json:"id"`
		DialogID int64 `json:"dialog_id"`
	}
	if err := json.Unmarshal(data, &res); err != nil {
		return &SentCard{}
	}
	var dlgID, msgID *int64
	if res.DialogID > 0 {
		v := res.DialogID
		dlgID = &v
	}
	if res.ID > 0 {
		v := res.ID
		msgID = &v
	}
	return &SentCard{DialogID: dlgID, MsgID: msgID}
}

// SetAppBadge pushes an absolute app menu badge count to DooTask via POST /api/apps/badge/set.
func (c *Client) SetAppBadge(ctx context.Context, appID, secret string, userID int64, count int, menuKey string) error {
	if appID == "" || secret == "" || userID <= 0 {
		return nil
	}
	if count < 0 {
		count = 0
	}
	payload := map[string]any{
		"appid":    appID,
		"secret":   secret,
		"userid":   userID,
		"menu_key": menuKey,
		"count":    count,
		"dot":      false,
	}
	_, err := c.doRequest(ctx, http.MethodPost, "/api/apps/badge/set", "", payload)
	return err
}

// BuildDetailCard formats the open-micro-app markdown quote line identical to dootask-server.ts.
func BuildDetailCard(instID int64, label, from string) string {
	query, _ := json.Marshal(struct {
		Detail int64  `json:"detail"`
		From   string `json:"from"`
	}{Detail: instID, From: from})
	return fmt.Sprintf(`> <div class="open-micro-app" data-app-id="approve" data-app-key="home" data-app-query='%s'>%s</div>`, string(query), label)
}
