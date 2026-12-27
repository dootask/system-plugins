package static

import (
	"compress/gzip"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"
)

func TestStaticHandlerCachingCompressionAndSecurity(t *testing.T) {
	var gzBuf []byte
	{
		var b = &bytesBuffer{}
		gw := gzip.NewWriter(b)
		_, _ = gw.Write([]byte("console.log('hi')"))
		_ = gw.Close()
		gzBuf = b.buf
	}

	fsys := fstest.MapFS{
		"index.html":            {Data: []byte("<html><body>SPA</body></html>")},
		"index.html.br":         {Data: []byte("fake-br-html")},
		"assets/app-abc123.js":  {Data: []byte("console.log('hi')")},
		"assets/app-abc123.js.br": {Data: []byte("fake-br-js")},
		"assets/app-abc123.js.gz": {Data: gzBuf},
	}
	h := NewHandler(fsys, "/apps/approve")

	// 1. Immutable /assets/* with brotli preference & Vary: Accept-Encoding
	req := httptest.NewRequest(http.MethodGet, "/apps/approve/assets/app-abc123.js", nil)
	req.Header.Set("Accept-Encoding", "gzip, br")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if rec.Header().Get("Content-Encoding") != "br" {
		t.Fatalf("expected br, got %q", rec.Header().Get("Content-Encoding"))
	}
	if rec.Header().Get("Cache-Control") != "public, max-age=31536000, immutable" {
		t.Fatalf("unexpected cache-control: %q", rec.Header().Get("Cache-Control"))
	}
	if rec.Header().Get("Vary") != "Accept-Encoding" {
		t.Fatalf("expected Vary: Accept-Encoding, got %q", rec.Header().Get("Vary"))
	}

	// 2. Stripped /assets/* path (as proxied by nginx.conf) with gzip fallback when br;q=0
	req = httptest.NewRequest(http.MethodGet, "/assets/app-abc123.js", nil)
	req.Header.Set("Accept-Encoding", "br;q=0, gzip")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected 200 gzip, got %d %q", rec.Code, rec.Header().Get("Content-Encoding"))
	}

	// 3. ETag 304
	etag := rec.Header().Get("ETag")
	req304 := httptest.NewRequest(http.MethodGet, "/assets/app-abc123.js", nil)
	req304.Header.Set("Accept-Encoding", "br;q=0, gzip")
	req304.Header.Set("If-None-Match", etag)
	rec304 := httptest.NewRecorder()
	h.ServeHTTP(rec304, req304)
	if rec304.Code != http.StatusNotModified {
		t.Fatalf("expected 304, got %d", rec304.Code)
	}

	// 4. SPA route fallback -> index.html + Cache-Control: no-cache
	req = httptest.NewRequest(http.MethodGet, "/apps/approve/insts/42", nil)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "no-cache" {
		t.Fatalf("expected 200 no-cache for SPA fallback, got %d %q", rec.Code, rec.Header().Get("Cache-Control"))
	}

	// 5. Missing static assets -> 404 + Cache-Control: no-store
	for _, p := range []string{"/apps/approve/assets/nope.js", "/assets/nope.css", "/apps/approve/missing.png"} {
		req = httptest.NewRequest(http.MethodGet, p, nil)
		rec = httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound || rec.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("path %s: expected 404 no-store, got %d %q", p, rec.Code, rec.Header().Get("Cache-Control"))
		}
	}

	// 6. Path traversal -> 400 + Cache-Control: no-store
	for _, p := range []string{"/apps/approve/../etc/passwd", "/apps/approve/%2e%2e/secret", "/assets/..\\secret"} {
		req = httptest.NewRequest(http.MethodGet, p, nil)
		rec = httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest || rec.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("traversal %s: expected 400 no-store, got %d %q", p, rec.Code, rec.Header().Get("Cache-Control"))
		}
	}
}

type bytesBuffer struct{ buf []byte }

func (b *bytesBuffer) Write(p []byte) (int, error) {
	b.buf = append(b.buf, p...)
	return len(p), nil
}
