package download

import (
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

const (
	defaultTTL = 60 * time.Second
	urlPrefix  = "/apps/approve/api/downloads/"
)

type entry struct {
	body        []byte
	name        string
	contentType string
	expiresAt   time.Time
}

// Store holds short-lived (60s) authenticated download payloads in memory.
type Store struct {
	mu      sync.Mutex
	entries map[string]entry
	ttl     time.Duration
}

// NewStore creates a short-lived download link store.
func NewStore() *Store {
	return &Store{
		entries: make(map[string]entry),
		ttl:     defaultTTL,
	}
}

func (s *Store) sweepLocked(now time.Time) {
	for id, e := range s.entries {
		if !e.expiresAt.After(now) {
			delete(s.entries, id)
		}
	}
}

// Create registers a payload and returns its relative URL (/apps/approve/api/downloads/<uuid>).
func (s *Store) Create(body []byte, name, contentType string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	s.sweepLocked(now)
	id := uuid.NewString()
	s.entries[id] = entry{
		body:        body,
		name:        name,
		contentType: contentType,
		expiresAt:   now.Add(s.ttl),
	}
	return urlPrefix + id
}

// Serve writes the registered file to w if present and unexpired, returning true.
func (s *Store) Serve(w http.ResponseWriter, id string) bool {
	s.mu.Lock()
	now := time.Now()
	s.sweepLocked(now)
	e, ok := s.entries[id]
	s.mu.Unlock()
	if !ok {
		return false
	}

	ascii := sanitizeASCII(e.name)
	if ascii == "" {
		ascii = "download"
	}
	encoded := strings.ReplaceAll(url.QueryEscape(e.name), "+", "%20")

	w.Header().Set("Content-Type", e.contentType)
	w.Header().Set("Content-Length", strconv.Itoa(len(e.body)))
	w.Header().Set("Content-Disposition", `attachment; filename="`+ascii+`"; filename*=UTF-8''`+encoded)
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(e.body)
	return true
}

func sanitizeASCII(s string) string {
	var b strings.Builder
	for _, r := range s {
		if r >= 0x20 && r <= 0x7e && r != '"' {
			b.WriteRune(r)
		} else if r != '"' {
			b.WriteByte('_')
		}
	}
	return b.String()
}
