package static

import (
	"bytes"
	"compress/gzip"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"
)

func gzipBytes(t *testing.T, s string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	if _, err := zw.Write([]byte(s)); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestStaticHandlerCachingCompressionAnd404(t *testing.T) {
	html := "<!doctype html><html><body>SPA</body></html>"
	js := "console.log('hello');"
	css := "body{color:red}"

	fsys := fstest.MapFS{
		"index.html":            {Data: []byte(html)},
		"index.html.gz":         {Data: gzipBytes(t, html)},
		"index.html.br":         {Data: []byte("fake-br-html")},
		"assets/app-123.js":     {Data: []byte(js)},
		"assets/app-123.js.gz":  {Data: gzipBytes(t, js)},
		"assets/app-123.js.br":  {Data: []byte("fake-br-js")},
		"assets/style-456.css":  {Data: []byte(css)},
		"assets/favicon.svg":    {Data: []byte("<svg></svg>")},
	}

	h := NewHandler(fsys, "/apps/search")

	// 1. Subpath root & SPA fallback -> index.html + Cache-Control: no-cache
	for _, p := range []string{"/", "/apps/search", "/apps/search/", "/apps/search/some/spa/route"} {
		req := httptest.NewRequest(http.MethodGet, p, nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: status=%d, want 200", p, rec.Code)
		}
		if cc := rec.Header().Get("Cache-Control"); cc != "no-cache" {
			t.Fatalf("%s: Cache-Control=%q, want no-cache", p, cc)
		}
		if ct := rec.Header().Get("Content-Type"); ct != "text/html; charset=utf-8" {
			t.Fatalf("%s: Content-Type=%q", p, ct)
		}
		if rec.Body.String() != html {
			t.Fatalf("%s: unexpected body %q", p, rec.Body.String())
		}
	}

	// 2. /assets/ (both stripped via nginx and with /apps/search prefix) -> immutable
	for _, p := range []string{"/assets/app-123.js", "/apps/search/assets/app-123.js"} {
		req := httptest.NewRequest(http.MethodGet, p, nil)
		req.Header.Set("Accept-Encoding", "gzip, deflate, br")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: status=%d, want 200", p, rec.Code)
		}
		if cc := rec.Header().Get("Cache-Control"); cc != "public, max-age=31536000, immutable" {
			t.Fatalf("%s: Cache-Control=%q", p, cc)
		}
		if ce := rec.Header().Get("Content-Encoding"); ce != "br" {
			t.Fatalf("%s: Content-Encoding=%q, want br", p, ce)
		}
		if ct := rec.Header().Get("Content-Type"); ct != "application/javascript; charset=utf-8" {
			t.Fatalf("%s: Content-Type=%q", p, ct)
		}
		if rec.Body.String() != "fake-br-js" {
			t.Fatalf("%s: expected br payload", p)
		}
	}

	// 3. Accept-Encoding negotiation: br;q=0 falls back to gzip
	req := httptest.NewRequest(http.MethodGet, "/assets/app-123.js", nil)
	req.Header.Set("Accept-Encoding", "br;q=0, gzip;q=0.8")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected gzip fallback, code=%d ce=%q", rec.Code, rec.Header().Get("Content-Encoding"))
	}

	// 4. ETag / If-None-Match -> 304
	etag := rec.Header().Get("ETag")
	if etag == "" {
		t.Fatal("expected ETag header")
	}
	req304 := httptest.NewRequest(http.MethodGet, "/assets/app-123.js", nil)
	req304.Header.Set("Accept-Encoding", "gzip")
	req304.Header.Set("If-None-Match", etag)
	rec304 := httptest.NewRecorder()
	h.ServeHTTP(rec304, req304)
	if rec304.Code != http.StatusNotModified {
		t.Fatalf("expected 304, got %d", rec304.Code)
	}

	// 5. Missing static files -> 404 + Cache-Control: no-store
	for _, p := range []string{
		"/assets/missing.js",
		"/apps/search/assets/missing.css",
		"/apps/search/favicon.ico",
		"/robots.txt",
		"/apps/search/../etc/passwd",
	} {
		req := httptest.NewRequest(http.MethodGet, p, nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("%s: status=%d, want 404", p, rec.Code)
		}
		if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
			t.Fatalf("%s: Cache-Control=%q, want no-store", p, cc)
		}
	}

	// 6. HEAD returns headers with empty body
	reqHead := httptest.NewRequest(http.MethodHead, "/apps/search/assets/style-456.css", nil)
	recHead := httptest.NewRecorder()
	h.ServeHTTP(recHead, reqHead)
	if recHead.Code != http.StatusOK || recHead.Body.Len() != 0 {
		t.Fatalf("HEAD failed: code=%d len=%d", recHead.Code, recHead.Body.Len())
	}

	// 7. POST returns 405
	reqPost := httptest.NewRequest(http.MethodPost, "/apps/search/", nil)
	recPost := httptest.NewRecorder()
	h.ServeHTTP(recPost, reqPost)
	if recPost.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST expected 405, got %d", recPost.Code)
	}
}
