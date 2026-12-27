package backup

import (
	"archive/zip"
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"dootask-approve/internal/db"
	"dootask-approve/internal/model"
)

const (
	MaxBackupUploadBytes = 100 * 1024 * 1024
	MaxExpandedBytes     = 512 * 1024 * 1024
	MaxEntries           = 10000
	dbEntryName          = "approve.db"
	uploadsPrefix        = "uploads/"
)

var (
	nameRE       = regexp.MustCompile(`^approve-\d{8}-\d{6}(-\d+)?\.(zip|db)$`)
	sqliteHeader = []byte("SQLite format 3\x00")
	reqTables    = []string{
		"proc_def", "proc_inst", "proc_task", "proc_actor",
		"proc_event", "proc_attachment", "proc_msg", "sys_settings",
	}
)

// Error carries an i18n message key and HTTP status code.
type Error struct {
	Key    string
	Status int
}

func (e *Error) Error() string {
	return e.Key
}

func newErr(key string, status int) *Error {
	return &Error{Key: key, Status: status}
}

// Service manages backup creation, listing, importing, restoring, and deletion.
type Service struct {
	dbMgr     *db.Manager
	dataDir   string
	uploadDir string

	mu     sync.Mutex
	active bool
}

// NewService creates a backup Service.
func NewService(dbMgr *db.Manager, dataDir, uploadDir string) *Service {
	return &Service{
		dbMgr:     dbMgr,
		dataDir:   dataDir,
		uploadDir: uploadDir,
	}
}

func (s *Service) backupDir() string {
	return filepath.Join(s.dataDir, "backups")
}

func (s *Service) acquire() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.active {
		return newErr("backup.busy", 409)
	}
	s.active = true
	return nil
}

func (s *Service) release() {
	s.mu.Lock()
	s.active = false
	s.mu.Unlock()
}

func (s *Service) newName(ext string) string {
	now := time.Now()
	base := fmt.Sprintf("approve-%04d%02d%02d-%02d%02d%02d",
		now.Year(), now.Month(), now.Day(), now.Hour(), now.Minute(), now.Second())
	name := base + "." + ext
	for i := 1; fileExists(filepath.Join(s.backupDir(), name)); i++ {
		name = fmt.Sprintf("%s-%d.%s", base, i, ext)
	}
	return name
}

func fileExists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}

func (s *Service) entryOf(name string) (model.BackupEntry, error) {
	st, err := os.Stat(filepath.Join(s.backupDir(), name))
	if err != nil {
		return model.BackupEntry{}, err
	}
	return model.BackupEntry{
		Name:      name,
		Size:      st.Size(),
		CreatedAt: st.ModTime().UTC().Format(time.RFC3339Nano),
	}, nil
}

// List returns all valid backups sorted descending by filename (newest first).
func (s *Service) List() []model.BackupEntry {
	entries, err := os.ReadDir(s.backupDir())
	if err != nil {
		return []model.BackupEntry{}
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		if !e.IsDir() && nameRE.MatchString(e.Name()) {
			names = append(names, e.Name())
		}
	}
	sort.Slice(names, func(i, j int) bool { return names[i] > names[j] })
	out := make([]model.BackupEntry, 0, len(names))
	for _, n := range names {
		if ent, err := s.entryOf(n); err == nil {
			out = append(out, ent)
		}
	}
	return out
}

// ResolvePath validates name and returns its full path if it exists.
func (s *Service) ResolvePath(name string) (string, bool) {
	if !nameRE.MatchString(name) {
		return "", false
	}
	dir := s.backupDir()
	full := filepath.Join(dir, name)
	if !strings.HasPrefix(full, dir+string(os.PathSeparator)) {
		return "", false
	}
	if !fileExists(full) {
		return "", false
	}
	return full, true
}

// Delete removes a backup file by name.
func (s *Service) Delete(name string) (bool, error) {
	s.mu.Lock()
	busy := s.active
	s.mu.Unlock()
	if busy {
		return false, newErr("backup.busy", 409)
	}
	full, ok := s.ResolvePath(name)
	if !ok {
		return false, nil
	}
	if err := os.Remove(full); err != nil && !os.IsNotExist(err) {
		return false, err
	}
	return true, nil
}

// Create generates a new ZIP backup containing manifest.json, approve.db (WAL-safe snapshot), and uploads/*.
func (s *Service) Create() (model.BackupEntry, error) {
	if err := s.acquire(); err != nil {
		return model.BackupEntry{}, err
	}
	defer s.release()
	return s.createUnlocked()
}

func (s *Service) createUnlocked() (model.BackupEntry, error) {
	dir := s.backupDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return model.BackupEntry{}, err
	}
	name := s.newName("zip")
	target := filepath.Join(dir, name)
	tmpZip := filepath.Join(dir, ".tmp-"+name)
	tmpDB := filepath.Join(dir, ".tmp-"+name+".db")
	defer func() {
		_ = os.Remove(tmpDB)
		_ = os.Remove(tmpZip)
	}()

	if err := s.dbMgr.BackupTo(tmpDB); err != nil {
		return model.BackupEntry{}, err
	}

	var uploadFiles []string
	if entries, err := os.ReadDir(s.uploadDir); err == nil {
		for _, e := range entries {
			if !e.IsDir() {
				uploadFiles = append(uploadFiles, e.Name())
			}
		}
	}

	manifestBytes, _ := json.Marshal(struct {
		Version   int    `json:"version"`
		CreatedAt string `json:"createdAt"`
		Uploads   int    `json:"uploads"`
	}{
		Version:   1,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
		Uploads:   len(uploadFiles),
	})

	zf, err := os.Create(tmpZip)
	if err != nil {
		return model.BackupEntry{}, err
	}
	zw := zip.NewWriter(zf)

	writeBytes := func(entryName string, data []byte, method uint16) error {
		hdr := &zip.FileHeader{Name: entryName, Method: method}
		w, err := zw.CreateHeader(hdr)
		if err != nil {
			return err
		}
		_, err = w.Write(data)
		return err
	}
	writeFile := func(entryName, srcPath string, method uint16) error {
		f, err := os.Open(srcPath)
		if err != nil {
			return err
		}
		defer f.Close()
		hdr := &zip.FileHeader{Name: entryName, Method: method}
		w, err := zw.CreateHeader(hdr)
		if err != nil {
			return err
		}
		_, err = io.Copy(w, f)
		return err
	}

	if err := writeBytes("manifest.json", manifestBytes, zip.Deflate); err != nil {
		_ = zw.Close()
		_ = zf.Close()
		return model.BackupEntry{}, err
	}
	if err := writeFile(dbEntryName, tmpDB, zip.Deflate); err != nil {
		_ = zw.Close()
		_ = zf.Close()
		return model.BackupEntry{}, err
	}
	for _, fn := range uploadFiles {
		if err := writeFile(uploadsPrefix+fn, filepath.Join(s.uploadDir, fn), zip.Store); err != nil {
			_ = zw.Close()
			_ = zf.Close()
			return model.BackupEntry{}, err
		}
	}
	if err := zw.Close(); err != nil {
		_ = zf.Close()
		return model.BackupEntry{}, err
	}
	if err := zf.Close(); err != nil {
		return model.BackupEntry{}, err
	}
	if err := os.Rename(tmpZip, target); err != nil {
		return model.BackupEntry{}, err
	}
	return s.entryOf(name)
}

// Import validates and stores an uploaded .zip or .db backup without restoring it.
func (s *Service) Import(fileName string, body io.Reader) (model.BackupEntry, error) {
	if err := s.acquire(); err != nil {
		return model.BackupEntry{}, err
	}
	defer s.release()

	lower := strings.ToLower(fileName)
	var ext string
	if strings.HasSuffix(lower, ".zip") {
		ext = "zip"
	} else if strings.HasSuffix(lower, ".db") {
		ext = "db"
	}
	if ext == "" || body == nil {
		return model.BackupEntry{}, newErr("backup.invalidFile", 400)
	}

	dir := s.backupDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return model.BackupEntry{}, err
	}
	staging, err := os.MkdirTemp(dir, ".import-")
	if err != nil {
		return model.BackupEntry{}, err
	}
	defer os.RemoveAll(staging)

	source := filepath.Join(staging, "source."+ext)
	sf, err := os.OpenFile(source, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return model.BackupEntry{}, err
	}

	limited := io.LimitReader(body, MaxBackupUploadBytes+1)
	written, err := io.Copy(sf, limited)
	_ = sf.Close()
	if err != nil {
		return model.BackupEntry{}, newErr("backup.invalidFile", 400)
	}
	if written > MaxBackupUploadBytes {
		return model.BackupEntry{}, newErr("backup.uploadTooLarge", 413)
	}
	if written == 0 {
		return model.BackupEntry{}, newErr("backup.invalidFile", 400)
	}

	if ext == "zip" {
		if err := extractAndValidateZip(source, staging); err != nil {
			return model.BackupEntry{}, err
		}
	} else {
		candidate := filepath.Join(staging, dbEntryName)
		if err := copyFile(source, candidate); err != nil {
			return model.BackupEntry{}, err
		}
		if err := validateDatabase(candidate); err != nil {
			return model.BackupEntry{}, err
		}
	}

	name := s.newName(ext)
	if err := os.Rename(source, filepath.Join(dir, name)); err != nil {
		return model.BackupEntry{}, err
	}
	return s.entryOf(name)
}

// Restore validates the target backup, creates a safety backup, and atomically swaps DB + uploads.
func (s *Service) Restore(name string) (string, bool, error) {
	if err := s.acquire(); err != nil {
		return "", false, err
	}
	defer s.release()

	src, ok := s.ResolvePath(name)
	if !ok {
		return "", false, nil
	}

	staging, err := os.MkdirTemp(s.dataDir, ".restore-")
	if err != nil {
		return "", true, err
	}
	keepStaging := false
	defer func() {
		if !keepStaging {
			_ = os.RemoveAll(staging)
		}
	}()

	candidate := filepath.Join(staging, dbEntryName)
	legacy := strings.HasSuffix(name, ".db")
	if legacy {
		if err := copyFile(src, candidate); err != nil {
			return "", true, err
		}
		if err := validateDatabase(candidate); err != nil {
			return "", true, err
		}
	} else {
		if err := extractAndValidateZip(src, staging); err != nil {
			return "", true, err
		}
	}

	safety, err := s.createUnlocked()
	if err != nil {
		return "", true, err
	}

	target := s.dbMgr.Path()
	oldDB := filepath.Join(staging, "original.db")
	oldUploads := filepath.Join(staging, "original-uploads")
	var dbMoved, uploadsMoved, uploadsInstalled bool

	swapErr := s.dbMgr.Swap(func() error {
		if err := os.Rename(target, oldDB); err != nil {
			return err
		}
		dbMoved = true
		clearWalShm(target)
		if err := os.Rename(candidate, target); err != nil {
			return err
		}
		if !legacy {
			if fileExists(s.uploadDir) {
				if err := os.Rename(s.uploadDir, oldUploads); err != nil {
					return err
				}
				uploadsMoved = true
			}
			if err := os.Rename(filepath.Join(staging, "uploads"), s.uploadDir); err != nil {
				return err
			}
			uploadsInstalled = true
		}
		return nil
	})
	if swapErr != nil {
		// Rollback
		rbErr := s.dbMgr.Swap(func() error {
			if dbMoved {
				clearWalShm(target)
				_ = os.Remove(target)
				if err := os.Rename(oldDB, target); err != nil {
					return err
				}
			}
			if uploadsInstalled {
				_ = os.RemoveAll(s.uploadDir)
			}
			if uploadsMoved {
				if err := os.Rename(oldUploads, s.uploadDir); err != nil {
					return err
				}
			}
			return nil
		})
		if rbErr != nil {
			keepStaging = true
			log.Printf("[approve] restore rollback failed: safety=%s staging=%s err=%v rbErr=%v", safety.Name, staging, swapErr, rbErr)
			return "", true, newErr("backup.rollbackFailed", 500)
		}
		log.Printf("[approve] restore failed; original data restored: %v", swapErr)
		return "", true, newErr("backup.restoreFailed", 500)
	}
	return safety.Name, true, nil
}

func clearWalShm(dbPath string) {
	_ = os.Remove(dbPath + "-wal")
	_ = os.Remove(dbPath + "-shm")
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	if closeErr := out.Close(); err == nil {
		err = closeErr
	}
	return err
}

func allowedZipEntry(name string) bool {
	if name == "manifest.json" || name == dbEntryName {
		return true
	}
	if !strings.HasPrefix(name, uploadsPrefix) {
		return false
	}
	file := strings.TrimPrefix(name, uploadsPrefix)
	if file == "" || file == "." || file == ".." {
		return false
	}
	return !strings.ContainsAny(file, "\\/\x00:")
}

func extractAndValidateZip(src, staging string) error {
	zr, err := zip.OpenReader(src)
	if err != nil {
		return newErr("backup.invalidFile", 400)
	}
	defer zr.Close()

	if len(zr.File) > MaxEntries {
		return newErr("backup.expandedTooLarge", 400)
	}

	seen := make(map[string]bool, len(zr.File))
	var declaredBytes uint64
	for _, f := range zr.File {
		if !allowedZipEntry(f.Name) || seen[f.Name] || (f.Method != zip.Store && f.Method != zip.Deflate) {
			return newErr("backup.invalidFile", 400)
		}
		seen[f.Name] = true
		declaredBytes += f.UncompressedSize64
		if declaredBytes > MaxExpandedBytes {
			return newErr("backup.expandedTooLarge", 400)
		}
		if f.Name == "manifest.json" && f.UncompressedSize64 > 4096 {
			return newErr("backup.invalidFile", 400)
		}
	}
	if !seen[dbEntryName] || !seen["manifest.json"] {
		return newErr("backup.invalidFile", 400)
	}

	if err := os.MkdirAll(filepath.Join(staging, "uploads"), 0o755); err != nil {
		return err
	}

	var expandedBytes int64
	for _, f := range zr.File {
		rc, err := f.Open()
		if err != nil {
			return newErr("backup.invalidFile", 400)
		}
		dstPath := filepath.Join(staging, f.Name)
		out, err := os.OpenFile(dstPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if err != nil {
			_ = rc.Close()
			return newErr("backup.invalidFile", 400)
		}
		remaining := MaxExpandedBytes - expandedBytes
		maxForEntry := int64(f.UncompressedSize64)
		if maxForEntry > remaining {
			maxForEntry = remaining
		}
		n, copyErr := io.Copy(out, io.LimitReader(rc, maxForEntry+1))
		_ = out.Close()
		_ = rc.Close()
		if copyErr != nil {
			return newErr("backup.invalidFile", 400)
		}
		expandedBytes += n
		if expandedBytes > MaxExpandedBytes {
			return newErr("backup.expandedTooLarge", 400)
		}
		if uint64(n) != f.UncompressedSize64 {
			return newErr("backup.invalidFile", 400)
		}
	}

	manifestRaw, err := os.ReadFile(filepath.Join(staging, "manifest.json"))
	if err != nil {
		return newErr("backup.invalidFile", 400)
	}
	var manifest struct {
		Version int `json:"version"`
		Uploads int `json:"uploads"`
	}
	if err := json.Unmarshal(manifestRaw, &manifest); err != nil {
		return newErr("backup.invalidFile", 400)
	}
	if manifest.Version != 1 || manifest.Uploads != len(zr.File)-2 {
		return newErr("backup.invalidFile", 400)
	}

	return validateDatabase(filepath.Join(staging, dbEntryName))
}

func validateDatabase(path string) error {
	f, err := os.Open(path)
	if err != nil {
		return newErr("backup.invalidFile", 400)
	}
	hdr := make([]byte, 16)
	n, err := io.ReadFull(f, hdr)
	_ = f.Close()
	if err != nil || n != 16 || !bytes.Equal(hdr, sqliteHeader) {
		return newErr("backup.invalidFile", 400)
	}

	cand, err := db.OpenRaw(path)
	if err != nil {
		return newErr("backup.invalidFile", 400)
	}
	defer cand.Close()

	var integrity string
	if err := cand.QueryRow("PRAGMA integrity_check").Scan(&integrity); err != nil || integrity != "ok" {
		return newErr("backup.invalidFile", 400)
	}

	tables, err := listTables(cand)
	if err != nil {
		return newErr("backup.invalidFile", 400)
	}
	for _, req := range reqTables {
		if !tables[req] {
			return newErr("backup.invalidFile", 400)
		}
	}

	if err := db.Migrate(cand); err != nil {
		return newErr("backup.invalidFile", 400)
	}

	ref, err := db.OpenRaw(":memory:")
	if err != nil {
		return err
	}
	defer ref.Close()
	if err := db.Migrate(ref); err != nil {
		return err
	}

	for _, tbl := range reqTables {
		gotCols, err := listColumns(cand, tbl)
		if err != nil {
			return newErr("backup.invalidFile", 400)
		}
		expCols, err := listColumns(ref, tbl)
		if err != nil {
			return err
		}
		for col := range expCols {
			if !gotCols[col] {
				return newErr("backup.invalidFile", 400)
			}
		}
	}
	return nil
}

func listTables(conn *sql.DB) (map[string]bool, error) {
	rows, err := conn.Query("SELECT name FROM sqlite_master WHERE type = 'table'")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make(map[string]bool)
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		out[name] = true
	}
	return out, rows.Err()
}

func listColumns(conn *sql.DB, table string) (map[string]bool, error) {
	rows, err := conn.Query(fmt.Sprintf("PRAGMA table_info(%s)", table))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make(map[string]bool)
	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull int
		var dflt sql.NullString
		var pk int
		if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err != nil {
			return nil, err
		}
		out[name] = true
	}
	return out, rows.Err()
}

// IsBackupError extracts *backup.Error if err is one.
func IsBackupError(err error) (*Error, bool) {
	var be *Error
	if errors.As(err, &be) {
		return be, true
	}
	return nil, false
}
