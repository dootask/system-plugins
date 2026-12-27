package dootask

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// UserInfo represents the payload returned by GET /api/users/info.
type UserInfo struct {
	UserID   int64    `json:"userid"`
	Nickname string   `json:"nickname"`
	Identity []string `json:"identity"`
}

// BadgeOptions matches @dootask/tools setAppBadge options.
type BadgeOptions struct {
	Count   int
	Dot     bool
	MenuKey string
}

// Client talks directly to DooTask's internal HTTP API (equivalent to @dootask/tools DooTaskClient).
type Client struct {
	server     string
	appID      string
	appSecret  string
	httpClient *http.Client
}

// NewClient constructs a DooTask HTTP API client.
func NewClient(server, appID, appSecret string, httpClient *http.Client) *Client {
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 8 * time.Second}
	}
	return &Client{
		server:     strings.TrimRight(server, "/"),
		appID:      appID,
		appSecret:  appSecret,
		httpClient: httpClient,
	}
}

type apiEnvelope struct {
	Ret  *int            `json:"ret"`
	Msg  string          `json:"msg"`
	Data json.RawMessage `json:"data"`
}

func (c *Client) doJSON(ctx context.Context, method, path, token string, payload any) (json.RawMessage, error) {
	var bodyReader io.Reader
	if payload != nil {
		buf, err := json.Marshal(payload)
		if err != nil {
			return nil, err
		}
		bodyReader = bytes.NewReader(buf)
	}

	req, err := http.NewRequestWithContext(ctx, method, c.server+path, bodyReader)
	if err != nil {
		return nil, err
	}
	// 应用令牌（dta_）、个人访问令牌（dtp_）放 Authorization: Bearer，用户登录 token 放 Token
	if strings.HasPrefix(token, "dta_") || strings.HasPrefix(token, "dtp_") {
		req.Header.Set("Authorization", "Bearer "+token)
	} else {
		req.Header.Set("Token", token)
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

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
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

// GetUserInfo verifies a DooTask token by calling /api/users/info.
func (c *Client) GetUserInfo(ctx context.Context, token string) (*UserInfo, error) {
	data, err := c.doJSON(ctx, http.MethodGet, "/api/users/info", token, nil)
	if err != nil {
		return nil, err
	}
	var info UserInfo
	if err := json.Unmarshal(data, &info); err != nil {
		return nil, err
	}
	return &info, nil
}

// SetAppBadge pushes or clears an app menu badge for the given user IDs.
func (c *Client) SetAppBadge(ctx context.Context, userIDs []int64, opts BadgeOptions) error {
	if c.appID == "" || c.appSecret == "" {
		return errors.New("appid or secret is empty (set APP_ID/APP_SECRET)")
	}
	payload := map[string]any{
		"appid":    c.appID,
		"secret":   c.appSecret,
		"userid":   userIDs,
		"menu_key": opts.MenuKey,
		"count":    opts.Count,
		"dot":      opts.Dot,
	}
	_, err := c.doJSON(ctx, http.MethodPost, "/api/apps/badge/set", "", payload)
	return err
}
