package backup

import (
	"archive/zip"
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"dootask-approve/internal/db"
	"dootask-approve/internal/repo"
)

func TestBackupCreateImportRestoreAndValidation(t *testing.T) {
	dataDir := t.TempDir()
	uploadDir := filepath.Join(dataDir, "uploads")
	if err := os.MkdirAll(uploadDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(uploadDir, "file-a"), []byte("hello-a"), 0o644); err != nil {
		t.Fatal(err)
	}

	mgr, err := db.Open(filepath.Join(dataDir, "approve.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer mgr.Close()

	if _, err := repo.CreateDef(mgr.DB(), repo.ProcDefInput{Name: "原始模板"}, 1); err != nil {
		t.Fatal(err)
	}

	svc := NewService(mgr, dataDir, uploadDir)
	entry, err := svc.Create()
	if err != nil {
		t.Fatalf("Create backup: %v", err)
	}
	if !strings.HasSuffix(entry.Name, ".zip") || entry.Size <= 0 {
		t.Fatalf("unexpected backup entry: %+v", entry)
	}

	// Verify ZIP contents
	fullPath, ok := svc.ResolvePath(entry.Name)
	if !ok {
		t.Fatalf("ResolvePath failed for %s", entry.Name)
	}
	zr, err := zip.OpenReader(fullPath)
	if err != nil {
		t.Fatalf("open backup zip: %v", err)
	}
	names := map[string]bool{}
	for _, f := range zr.File {
		names[f.Name] = true
	}
	_ = zr.Close()
	if !names["manifest.json"] || !names["approve.db"] || !names["uploads/file-a"] {
		t.Fatalf("unexpected zip entries: %+v", names)
	}

	// Mutate DB and uploads after backup
	if _, err := repo.CreateDef(mgr.DB(), repo.ProcDefInput{Name: "新增模板"}, 1); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(uploadDir, "file-b"), []byte("new-b"), 0o644)

	// Restore backup -> should restore 1 def + only file-a + create safety backup
	safety, found, err := svc.Restore(entry.Name)
	if err != nil || !found || safety == "" {
		t.Fatalf("Restore failed: safety=%q found=%v err=%v", safety, found, err)
	}
	defs, err := repo.ListDefs(mgr.DB(), false)
	if err != nil || len(defs) != 1 || defs[0].Name != "原始模板" {
		t.Fatalf("expected restored 1 def '原始模板', got %+v (err=%v)", defs, err)
	}
	if _, err := os.Stat(filepath.Join(uploadDir, "file-a")); err != nil {
		t.Fatalf("expected file-a restored")
	}
	if _, err := os.Stat(filepath.Join(uploadDir, "file-b")); !os.IsNotExist(err) {
		t.Fatalf("expected file-b removed on restore")
	}

	// Import valid ZIP
	rawZip, _ := os.ReadFile(fullPath)
	imp, err := svc.Import("uploaded.zip", bytes.NewReader(rawZip))
	if err != nil || !strings.HasSuffix(imp.Name, ".zip") {
		t.Fatalf("Import valid zip failed: %+v err=%v", imp, err)
	}

	// Import invalid/corrupt file -> rejected 400
	if _, err := svc.Import("bad.zip", bytes.NewReader([]byte("not a zip"))); err == nil {
		t.Fatalf("expected invalid zip rejected")
	}
	if _, err := svc.Import("bad.db", bytes.NewReader([]byte("not sqlite"))); err == nil {
		t.Fatalf("expected invalid db rejected")
	}
	if _, err := svc.Import("evil.txt", bytes.NewReader([]byte("x"))); err == nil {
		t.Fatalf("expected unsupported extension rejected")
	}

	// Zip-slip entry rejected
	var badZip bytes.Buffer
	zw := zip.NewWriter(&badZip)
	w, _ := zw.Create("uploads/../evil")
	_, _ = w.Write([]byte("boom"))
	_ = zw.Close()
	if _, err := svc.Import("slip.zip", bytes.NewReader(badZip.Bytes())); err == nil {
		t.Fatalf("expected zip-slip rejected")
	}

	// Delete backup
	if del, err := svc.Delete(imp.Name); err != nil || !del {
		t.Fatalf("Delete backup failed: del=%v err=%v", del, err)
	}
}
