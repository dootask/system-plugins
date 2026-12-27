package auth

import (
	"context"
	"net/http"
	"regexp"
	"slices"
	"sync"
	"time"

	"dootask/search-dashboard/internal/dootask"
)

// VerifiedUser holds the authenticated user's identity summary.
type VerifiedUser struct {
	UserID   int64
	Nickname string
	IsAdmin  bool
}

// UserInfoClient is the minimal dependency needed to verify tokens with DooTask.
type UserInfoClient interface {
	GetUserInfo(ctx context.Context, token string) (*dootask.UserInfo, error)
}

type cacheEntry struct {
	user VerifiedUser
	exp  time.Time
}

const (
	cacheTTL     = 60 * time.Second
	maxCacheSize = 500
)

var bearerPattern = regexp.MustCompile(`(?i)^Bearer\s+(\S+)$`)

// Authenticator validates DooTask app tokens and caches verified users for 60s.
type Authenticator struct {
	client UserInfoClient
	now    func() time.Time

	mu    sync.RWMutex
	cache map[string]cacheEntry
}

// NewAuthenticator creates an Authenticator backed by the given DooTask client.
func NewAuthenticator(client UserInfoClient) *Authenticator {
	return &Authenticator{
		client: client,
		now:    time.Now,
		cache:  make(map[string]cacheEntry),
	}
}

// WithNow overrides the clock (for deterministic tests).
func (a *Authenticator) WithNow(fn func() time.Time) *Authenticator {
	a.now = fn
	return a
}

// ExtractBearerToken extracts the Bearer token from the Authorization header.
func ExtractBearerToken(r *http.Request) string {
	m := bearerPattern.FindStringSubmatch(r.Header.Get("Authorization"))
	if len(m) != 2 {
		return ""
	}
	return m[1]
}

// Verify resolves a token to a VerifiedUser (or nil if invalid/unreachable).
func (a *Authenticator) Verify(ctx context.Context, token string) *VerifiedUser {
	now := a.now()

	a.mu.RLock()
	if hit, ok := a.cache[token]; ok && hit.exp.After(now) {
		u := hit.user
		a.mu.RUnlock()
		return &u
	}
	a.mu.RUnlock()

	info, err := a.client.GetUserInfo(ctx, token)
	if err != nil || info == nil || info.UserID == 0 {
		return nil
	}

	user := VerifiedUser{
		UserID:   info.UserID,
		Nickname: info.Nickname,
		IsAdmin:  slices.Contains(info.Identity, "admin"),
	}

	a.mu.Lock()
	if len(a.cache) > maxCacheSize {
		clear(a.cache)
	}
	a.cache[token] = cacheEntry{user: user, exp: now.Add(cacheTTL)}
	a.mu.Unlock()

	return &user
}

// RequireAdmin verifies that the request carries a valid administrator Bearer token.
// Returns (user, 200, "") on success, or (nil, 401/403, errorMessage) on failure.
func (a *Authenticator) RequireAdmin(ctx context.Context, r *http.Request) (*VerifiedUser, int, string) {
	token := ExtractBearerToken(r)
	if token == "" {
		return nil, http.StatusUnauthorized, "unauthorized"
	}
	user := a.Verify(ctx, token)
	if user == nil {
		return nil, http.StatusUnauthorized, "invalid token"
	}
	if !user.IsAdmin {
		return nil, http.StatusForbidden, "admin only"
	}
	return user, http.StatusOK, ""
}
