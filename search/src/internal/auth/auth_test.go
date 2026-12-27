package auth

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"dootask/search-dashboard/internal/dootask"
)

type stubUserClient struct {
	calls atomic.Int32
	fn    func(token string) (*dootask.UserInfo, error)
}

func (s *stubUserClient) GetUserInfo(_ context.Context, token string) (*dootask.UserInfo, error) {
	s.calls.Add(1)
	return s.fn(token)
}

func TestRequireAdminAndCaching(t *testing.T) {
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
	stub := &stubUserClient{
		fn: func(token string) (*dootask.UserInfo, error) {
			switch token {
			case "dta_admin":
				return &dootask.UserInfo{UserID: 1, Nickname: "Root", Identity: []string{"member", "admin"}}, nil
			case "dta_user":
				return &dootask.UserInfo{UserID: 2, Nickname: "Normal", Identity: []string{"member"}}, nil
			default:
				return nil, errors.New("bad token")
			}
		},
	}

	a := NewAuthenticator(stub).WithNow(func() time.Time { return now })

	// 1. Missing Authorization header -> 401 unauthorized
	req := httptest.NewRequest(http.MethodGet, "/apps/search/api/status", nil)
	if _, code, msg := a.RequireAdmin(context.Background(), req); code != 401 || msg != "unauthorized" {
		t.Fatalf("missing header: got %d %q", code, msg)
	}

	// 2. Invalid token -> 401 invalid token
	req = httptest.NewRequest(http.MethodGet, "/apps/search/api/status", nil)
	req.Header.Set("Authorization", "Bearer dta_bad")
	if _, code, msg := a.RequireAdmin(context.Background(), req); code != 401 || msg != "invalid token" {
		t.Fatalf("bad token: got %d %q", code, msg)
	}

	// 3. Non-admin -> 403 admin only
	req = httptest.NewRequest(http.MethodGet, "/apps/search/api/status", nil)
	req.Header.Set("Authorization", "Bearer dta_user")
	if _, code, msg := a.RequireAdmin(context.Background(), req); code != 403 || msg != "admin only" {
		t.Fatalf("non-admin: got %d %q", code, msg)
	}

	// 4. Admin -> 200 and cached for 60s
	before := stub.calls.Load()
	req = httptest.NewRequest(http.MethodGet, "/apps/search/api/status", nil)
	req.Header.Set("Authorization", "bearer dta_admin")
	u, code, _ := a.RequireAdmin(context.Background(), req)
	if code != 200 || u == nil || u.UserID != 1 || !u.IsAdmin {
		t.Fatalf("admin auth failed: code=%d user=%+v", code, u)
	}
	// Second call within 60s uses cache
	now = now.Add(30 * time.Second)
	_, code, _ = a.RequireAdmin(context.Background(), req)
	if code != 200 {
		t.Fatalf("cached admin call failed: %d", code)
	}
	if stub.calls.Load() != before+1 {
		t.Fatalf("expected 1 upstream call with cache, got %d", stub.calls.Load()-before)
	}

	// After 61s cache expires -> calls upstream again
	now = now.Add(31 * time.Second)
	_, code, _ = a.RequireAdmin(context.Background(), req)
	if code != 200 || stub.calls.Load() != before+2 {
		t.Fatalf("expected cache expiry refresh, calls=%d", stub.calls.Load()-before)
	}
}
