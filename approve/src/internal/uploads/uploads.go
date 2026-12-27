package uploads

import (
	"bytes"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/google/uuid"

	"dootask-approve/internal/model"
)

const URLPrefix = "/apps/approve/api/uploads/"

var (
	storedNameRE    = regexp.MustCompile(`(?i)^[a-f0-9-]{32,36}$`)
	uploadURLScanRE = regexp.MustCompile(`(?i)/apps/approve/api/uploads/[a-f0-9-]{32,36}`)
)

// Store manages plugin-local attachment files.
type Store struct {
	dir string
}

// NewStore creates a Store backed by dir.
func NewStore(dir string) *Store {
	return &Store{dir: dir}
}

// Dir returns the upload root directory.
func (s *Store) Dir() string {
	return s.dir
}

// Save persists raw bytes under a random UUID filename and returns Attachment metadata.
func (s *Store) Save(origName, mimeType string, data []byte) (model.Attachment, error) {
	if err := os.MkdirAll(s.dir, 0o755); err != nil {
		return model.Attachment{}, err
	}
	stored := uuid.NewString()
	if err := os.WriteFile(filepath.Join(s.dir, stored), data, 0o644); err != nil {
		return model.Attachment{}, err
	}
	if origName == "" {
		origName = "未命名文件"
	}
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}
	return model.Attachment{
		Name: origName,
		URL:  URLPrefix + stored,
		Size: int64(len(data)),
		Mime: mimeType,
	}, nil
}

// ResolvePath validates name against the UUID regex and returns the absolute path.
func (s *Store) ResolvePath(name string) (string, bool) {
	if !storedNameRE.MatchString(name) {
		return "", false
	}
	return filepath.Join(s.dir, name), true
}

// ResolveURLPath validates an upload URL and returns its absolute file path.
func (s *Store) ResolveURLPath(rawURL string) (string, bool) {
	if !strings.HasPrefix(rawURL, URLPrefix) {
		return "", false
	}
	return s.ResolvePath(strings.TrimPrefix(rawURL, URLPrefix))
}

// RemoveByURL deletes a local upload referenced by rawURL, ignoring missing files.
func (s *Store) RemoveByURL(rawURL string) bool {
	p, ok := s.ResolveURLPath(rawURL)
	if !ok {
		return false
	}
	return os.Remove(p) == nil
}

// ExtractUploadURLs scans arbitrary text/JSON for unique plugin upload URLs.
func ExtractUploadURLs(text string) []string {
	if text == "" {
		return nil
	}
	matches := uploadURLScanRE.FindAllString(text, -1)
	if len(matches) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(matches))
	out := make([]string, 0, len(matches))
	for _, m := range matches {
		if _, ok := seen[m]; !ok {
			seen[m] = struct{}{}
			out = append(out, m)
		}
	}
	return out
}

// SniffImageType inspects file magic bytes for safe inline bitmap formats only (never SVG).
func SniffImageType(buf []byte) string {
	if len(buf) >= 4 && buf[0] == 0x89 && buf[1] == 0x50 && buf[2] == 0x4e && buf[3] == 0x47 {
		return "image/png"
	}
	if len(buf) >= 3 && buf[0] == 0xff && buf[1] == 0xd8 && buf[2] == 0xff {
		return "image/jpeg"
	}
	if len(buf) >= 4 && buf[0] == 0x47 && buf[1] == 0x49 && buf[2] == 0x46 && buf[3] == 0x38 {
		return "image/gif"
	}
	if len(buf) >= 12 && bytes.Equal(buf[0:4], []byte("RIFF")) && bytes.Equal(buf[8:12], []byte("WEBP")) {
		return "image/webp"
	}
	return ""
}

// SanitizeAttachments filters untrusted attachment lists to only valid local upload URLs.
func SanitizeAttachments(input []model.Attachment) []model.Attachment {
	if len(input) == 0 {
		return nil
	}
	out := make([]model.Attachment, 0, len(input))
	for _, a := range input {
		if !strings.HasPrefix(a.URL, URLPrefix) {
			continue
		}
		stored := strings.TrimPrefix(a.URL, URLPrefix)
		if !storedNameRE.MatchString(stored) {
			continue
		}
		name := a.Name
		if name == "" {
			name = "附件"
		}
		if len(name) > 255 {
			name = name[:255]
		}
		mime := a.Mime
		if mime == "" {
			mime = "application/octet-stream"
		}
		if len(mime) > 128 {
			mime = mime[:128]
		}
		size := a.Size
		if size < 0 {
			size = 0
		}
		out = append(out, model.Attachment{
			Name: name,
			URL:  a.URL,
			Size: size,
			Mime: mime,
		})
	}
	return out
}
