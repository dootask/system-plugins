package dootask

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestGetUserInfoHeaderRouting(t *testing.T) {
	var gotAuth, gotToken string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/users/info" {
			http.NotFound(w, r)
			return
		}
		gotAuth = r.Header.Get("Authorization")
		gotToken = r.Header.Get("Token")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ret": 1,
			"msg": "success",
			"data": map[string]any{
				"userid":   7,
				"nickname": "Admin",
				"identity": []string{"admin"},
			},
		})
	}))
	defer srv.Close()

	c := NewClient(srv.URL, "search", "sec", srv.Client())

	info, err := c.GetUserInfo(context.Background(), "dta_app_token_123")
	if err != nil {
		t.Fatalf("GetUserInfo failed: %v", err)
	}
	if gotAuth != "Bearer dta_app_token_123" || gotToken != "" {
		t.Fatalf("expected Bearer header for dta_ token, got auth=%q token=%q", gotAuth, gotToken)
	}
	if info.UserID != 7 || len(info.Identity) != 1 || info.Identity[0] != "admin" {
		t.Fatalf("unexpected user info: %+v", info)
	}

	// Legacy login token should go in Token header
	_, err = c.GetUserInfo(context.Background(), "legacy_tok")
	if err != nil {
		t.Fatalf("GetUserInfo legacy failed: %v", err)
	}
	if gotToken != "legacy_tok" || gotAuth != "" {
		t.Fatalf("expected Token header for legacy token, got auth=%q token=%q", gotAuth, gotToken)
	}
}

func TestSetAppBadge(t *testing.T) {
	var body map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/apps/badge/set" || r.Method != http.MethodPost {
			t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		_ = json.NewEncoder(w).Encode(map[string]any{"ret": 1, "data": map[string]any{}})
	}))
	defer srv.Close()

	c := NewClient(srv.URL, "search", "my-secret", srv.Client())
	if err := c.SetAppBadge(context.Background(), []int64{1, 2}, BadgeOptions{Dot: true, MenuKey: "status"}); err != nil {
		t.Fatalf("SetAppBadge error: %v", err)
	}
	if body["appid"] != "search" || body["secret"] != "my-secret" || body["menu_key"] != "status" || body["dot"] != true {
		t.Fatalf("unexpected payload: %+v", body)
	}

	// Missing credentials must fail
	cNoCred := NewClient(srv.URL, "", "", srv.Client())
	if err := cNoCred.SetAppBadge(context.Background(), []int64{1}, BadgeOptions{Dot: true}); err == nil {
		t.Fatal("expected error when appid/secret missing")
	}
}
