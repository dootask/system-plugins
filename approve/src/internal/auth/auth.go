package auth

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"dootask-approve/internal/dootask"
	"dootask-approve/internal/i18n"
	"dootask-approve/internal/model"
)

const tokenCacheTTL = 60 * time.Second

// Verifier verifies a bearer token against DooTask and returns user identity.
type Verifier interface {
	VerifyUserToken(ctx context.Context, token string) (*dootask.UserInfo, error)
}

type cachedEntry struct {
	user *dootask.UserInfo
	at   time.Time
}

// Authenticator validates Authorization: Bearer tokens and resolves admin status.
type Authenticator struct {
	verifier Verifier
	adminIDs []int64

	mu    sync.Mutex
	cache map[string]cachedEntry
}

// New creates an Authenticator.
func New(verifier Verifier, adminIDs []int64) *Authenticator {
	return &Authenticator{
		verifier: verifier,
		adminIDs: adminIDs,
		cache:    make(map[string]cachedEntry),
	}
}

// GetRequestToken extracts the Bearer token from the Authorization header.
func GetRequestToken(r *http.Request) string {
	raw := strings.TrimSpace(r.Header.Get("Authorization"))
	if raw == "" {
		return ""
	}
	parts := strings.Fields(raw)
	if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") {
		return ""
	}
	return parts[1]
}

// Authenticate verifies the request's Bearer token and returns AuthUser or an error message key.
func (a *Authenticator) Authenticate(r *http.Request) (*model.AuthUser, string) {
	token := GetRequestToken(r)
	if token == "" {
		return nil, "server.err.missingCred"
	}

	basic := a.readCache(token)
	if basic == nil {
		if a.verifier == nil {
			return nil, "server.err.invalidCred"
		}
		verified, err := a.verifier.VerifyUserToken(r.Context(), token)
		if err != nil || verified == nil || verified.UserID <= 0 {
			return nil, "server.err.invalidCred"
		}
		basic = verified
		a.writeCache(token, verified)
	}

	isAdmin := false
	if len(a.adminIDs) > 0 {
		isAdmin = slices.Contains(a.adminIDs, basic.UserID)
	} else {
		isAdmin = slices.Contains(basic.Identity, "admin")
	}

	return &model.AuthUser{
		UserID:   basic.UserID,
		Nickname: basic.Nickname,
		Email:    basic.Email,
		IsAdmin:  isAdmin,
	}, ""
}

// RequireUser authenticates the request; if invalid, returns (nil, errMsg) with HTTP 401 semantics.
func (a *Authenticator) RequireUser(r *http.Request) (*model.AuthUser, string) {
	u, errKey := a.Authenticate(r)
	if errKey != "" {
		return nil, i18n.ServerT(r)(errKey)
	}
	return u, ""
}

func (a *Authenticator) readCache(token string) *dootask.UserInfo {
	a.mu.Lock()
	defer a.mu.Unlock()
	hit, ok := a.cache[token]
	if !ok {
		return nil
	}
	if time.Since(hit.at) > tokenCacheTTL {
		delete(a.cache, token)
		return nil
	}
	return hit.user
}

func (a *Authenticator) writeCache(token string, user *dootask.UserInfo) {
	a.mu.Lock()
	defer a.mu.Unlock()
	now := time.Now()
	for k, v := range a.cache {
		if now.Sub(v.at) > tokenCacheTTL {
			delete(a.cache, k)
		}
	}
	a.cache[token] = cachedEntry{user: user, at: now}
}
