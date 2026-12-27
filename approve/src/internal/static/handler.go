package static

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"
)

// Handler serves pre-compressed (.br/.gz) static Vite SPA assets with
// subpath prefix support, immutable /assets/* caching, no-cache HTML/SPA fallback,
// 400 + no-store for path traversal attempts, and 404 + no-store for missing static assets.
type Handler struct {
	fsys     fs.FS
	basePath string
}

// NewHandler creates a static asset + SPA fallback handler.
func NewHandler(fsys fs.FS, basePath string) *Handler {
	if basePath != "" && basePath != "/" {
		basePath = "/" + strings.Trim(basePath, "/")
	}
	return &Handler{
		fsys:     fsys,
		basePath: basePath,
	}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		w.Header().Set("Cache-Control", "no-store")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	rawPath := r.URL.Path
	rawEscaped := r.URL.EscapedPath()
	if strings.Contains(rawPath, "\x00") ||
		strings.Contains(rawPath, "\\") ||
		containsDotDotSegment(rawPath) ||
		strings.Contains(strings.ToLower(rawEscaped), "%2e%2e") {
		writeError(w, http.StatusBadRequest, "400 bad request\n")
		return
	}

	rel := rawPath
	if h.basePath != "" && h.basePath != "/" {
		if rel == h.basePath {
			rel = "/"
		} else if strings.HasPrefix(rel, h.basePath+"/") {
			rel = strings.TrimPrefix(rel, h.basePath)
		}
	}

	clean := strings.TrimPrefix(path.Clean("/"+rel), "/")
	if clean == "" || clean == "." {
		h.serveFile(w, r, "index.html", "no-cache")
		return
	}

	if info, ok := h.statRegularFile(clean); ok && !info.IsDir() {
		cc := "no-cache"
		if strings.HasPrefix(clean, "assets/") {
			cc = "public, max-age=31536000, immutable"
		}
		h.serveFile(w, r, clean, cc)
		return
	}

	// Missing static asset: anything under assets/ or any path whose basename has a file extension.
	if strings.HasPrefix(clean, "assets/") || path.Ext(path.Base(clean)) != "" {
		writeError(w, http.StatusNotFound, "404 page not found\n")
		return
	}

	// SPA route fallback -> index.html with Cache-Control: no-cache
	h.serveFile(w, r, "index.html", "no-cache")
}

func (h *Handler) statRegularFile(name string) (fs.FileInfo, bool) {
	if !fs.ValidPath(name) {
		return nil, false
	}
	info, err := fs.Stat(h.fsys, name)
	if err != nil || info.IsDir() {
		return nil, false
	}
	return info, true
}

func (h *Handler) serveFile(w http.ResponseWriter, r *http.Request, logicalPath, cacheControl string) {
	servePath := logicalPath
	encoding := ""

	acceptEnc := r.Header.Get("Accept-Encoding")
	if acceptsEncoding(acceptEnc, "br") {
		if _, ok := h.statRegularFile(logicalPath + ".br"); ok {
			servePath = logicalPath + ".br"
			encoding = "br"
		}
	}
	if encoding == "" && acceptsEncoding(acceptEnc, "gzip") {
		if _, ok := h.statRegularFile(logicalPath + ".gz"); ok {
			servePath = logicalPath + ".gz"
			encoding = "gzip"
		}
	}

	f, err := h.fsys.Open(servePath)
	if err != nil {
		writeError(w, http.StatusNotFound, "404 page not found\n")
		return
	}
	defer f.Close()

	data, err := io.ReadAll(f)
	if err != nil {
		writeError(w, http.StatusNotFound, "404 page not found\n")
		return
	}

	w.Header().Set("Content-Type", contentTypeByExt(logicalPath))
	w.Header().Set("Cache-Control", cacheControl)
	w.Header().Add("Vary", "Accept-Encoding")
	if encoding != "" {
		w.Header().Set("Content-Encoding", encoding)
	}

	sum := sha256.Sum256(data)
	etag := `"` + hex.EncodeToString(sum[:12]) + `"`
	w.Header().Set("ETag", etag)

	if match := r.Header.Get("If-None-Match"); match != "" && etagMatches(match, etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return
	}
	_, _ = w.Write(data)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write([]byte(msg))
}

func containsDotDotSegment(p string) bool {
	for _, seg := range strings.Split(p, "/") {
		if seg == ".." {
			return true
		}
	}
	return false
}

func contentTypeByExt(name string) string {
	ext := strings.ToLower(path.Ext(name))
	switch ext {
	case ".html":
		return "text/html; charset=utf-8"
	case ".js", ".mjs":
		return "application/javascript; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".svg":
		return "image/svg+xml"
	case ".json":
		return "application/json; charset=utf-8"
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".webp":
		return "image/webp"
	case ".ico":
		return "image/x-icon"
	case ".woff2":
		return "font/woff2"
	case ".woff":
		return "font/woff"
	case ".txt":
		return "text/plain; charset=utf-8"
	default:
		if mt := mime.TypeByExtension(ext); mt != "" {
			return mt
		}
		return "application/octet-stream"
	}
}

func acceptsEncoding(header, target string) bool {
	if header == "" {
		return false
	}
	for _, part := range strings.Split(header, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		segs := strings.Split(part, ";")
		enc := strings.ToLower(strings.TrimSpace(segs[0]))
		if enc != target {
			continue
		}
		q := 1.0
		for _, param := range segs[1:] {
			param = strings.TrimSpace(param)
			if strings.HasPrefix(strings.ToLower(param), "q=") {
				if parsed, err := strconv.ParseFloat(strings.TrimSpace(param[2:]), 64); err == nil {
					q = parsed
				}
			}
		}
		if q > 0 {
			return true
		}
	}
	return false
}

func etagMatches(header, etag string) bool {
	if strings.TrimSpace(header) == "*" {
		return true
	}
	for _, part := range strings.Split(header, ",") {
		tag := strings.TrimSpace(part)
		tag = strings.TrimPrefix(tag, "W/")
		if tag == etag {
			return true
		}
	}
	return false
}
