package db

import (
	"database/sql"
	"path/filepath"
	"testing"
)

func TestOpenAndLegacyUpgradeIdempotent(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "legacy.db")

	// Simulate an older pre-upgrade database missing newer columns (state, node_sequence, attachments, url, mime, etc.).
	raw, err := sql.Open("sqlite", "file:"+dbPath)
	if err != nil {
		t.Fatalf("open raw: %v", err)
	}
	legacyDDL := `
		CREATE TABLE proc_def (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			name TEXT NOT NULL,
			category TEXT NOT NULL DEFAULT 'custom',
			icon TEXT,
			form_schema TEXT NOT NULL DEFAULT '[]',
			flow_nodes TEXT NOT NULL DEFAULT '{}',
			start_scope TEXT,
			version INTEGER NOT NULL DEFAULT 1,
			status TEXT NOT NULL DEFAULT 'enabled',
			sort_order INTEGER NOT NULL DEFAULT 0,
			created_by INTEGER NOT NULL,
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			updated_at TEXT NOT NULL DEFAULT (datetime('now'))
		);
		CREATE TABLE proc_inst (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			def_id INTEGER NOT NULL REFERENCES proc_def(id),
			def_version INTEGER NOT NULL,
			title TEXT NOT NULL,
			form_data TEXT NOT NULL DEFAULT '{}',
			initiator_id INTEGER NOT NULL,
			dept_id INTEGER,
			status TEXT NOT NULL DEFAULT 'running',
			cur_node_id TEXT,
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			updated_at TEXT NOT NULL DEFAULT (datetime('now')),
			finished_at TEXT
		);
		CREATE TABLE proc_task (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			inst_id INTEGER NOT NULL REFERENCES proc_inst(id) ON DELETE CASCADE,
			node_id TEXT NOT NULL,
			node_name TEXT,
			approve_mode TEXT NOT NULL DEFAULT 'or',
			assignee_id INTEGER,
			state TEXT NOT NULL DEFAULT 'pending',
			comment TEXT,
			due_at TEXT,
			acted_at TEXT,
			created_at TEXT NOT NULL DEFAULT (datetime('now'))
		);
		CREATE TABLE proc_actor (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			inst_id INTEGER NOT NULL REFERENCES proc_inst(id) ON DELETE CASCADE,
			task_id INTEGER,
			userid INTEGER NOT NULL,
			role TEXT NOT NULL,
			created_at TEXT NOT NULL DEFAULT (datetime('now'))
		);
		CREATE TABLE proc_event (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			inst_id INTEGER NOT NULL REFERENCES proc_inst(id) ON DELETE CASCADE,
			task_id INTEGER,
			actor_id INTEGER NOT NULL,
			action TEXT NOT NULL,
			remark TEXT,
			created_at TEXT NOT NULL DEFAULT (datetime('now'))
		);
		CREATE TABLE proc_attachment (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			inst_id INTEGER NOT NULL REFERENCES proc_inst(id) ON DELETE CASCADE,
			field_key TEXT,
			file_id INTEGER,
			local_path TEXT,
			name TEXT,
			size INTEGER,
			ext TEXT,
			uploaded_by INTEGER NOT NULL,
			created_at TEXT NOT NULL DEFAULT (datetime('now'))
		);
		INSERT INTO proc_def (name, category, created_by) VALUES ('旧请假单', 'vacate', 1);
		INSERT INTO proc_inst (def_id, def_version, title, initiator_id) VALUES (1, 1, '张三的请假', 10);
	`
	if _, err := raw.Exec(legacyDDL); err != nil {
		t.Fatalf("seed legacy ddl: %v", err)
	}
	_ = raw.Close()

	// Opening with db.Open should upgrade cleanly without data loss.
	mgr, err := Open(dbPath)
	if err != nil {
		t.Fatalf("Open upgraded db: %v", err)
	}
	defer mgr.Close()

	// Verify WAL & foreign_keys pragmas.
	var jm string
	if err := mgr.DB().QueryRow("PRAGMA journal_mode").Scan(&jm); err != nil || jm != "wal" {
		t.Fatalf("expected journal_mode=wal, got %q (err=%v)", jm, err)
	}
	var fk int
	if err := mgr.DB().QueryRow("PRAGMA foreign_keys").Scan(&fk); err != nil || fk != 1 {
		t.Fatalf("expected foreign_keys=1, got %d (err=%v)", fk, err)
	}

	// Verify legacy row preserved and new columns readable.
	var title, seq string
	var state, seqIdx int
	if err := mgr.DB().QueryRow("SELECT title, state, node_sequence, cur_node_seq_idx FROM proc_inst WHERE id = 1").Scan(&title, &state, &seq, &seqIdx); err != nil {
		t.Fatalf("query upgraded proc_inst: %v", err)
	}
	if title != "张三的请假" || state != 0 || seq != "[]" || seqIdx != 0 {
		t.Fatalf("unexpected upgraded row: title=%q state=%d seq=%q seqIdx=%d", title, state, seq, seqIdx)
	}

	// Verify default 5 categories seeded.
	var catCount int
	if err := mgr.DB().QueryRow("SELECT COUNT(*) FROM proc_category").Scan(&catCount); err != nil || catCount != 5 {
		t.Fatalf("expected 5 default categories, got %d (err=%v)", catCount, err)
	}

	// Running Migrate again must be 100% idempotent.
	if err := Migrate(mgr.DB()); err != nil {
		t.Fatalf("second Migrate failed: %v", err)
	}

	// Verify online VACUUM INTO backup works.
	snapPath := filepath.Join(dir, "snap.db")
	if err := mgr.BackupTo(snapPath); err != nil {
		t.Fatalf("BackupTo failed: %v", err)
	}
	snap, err := OpenRaw(snapPath)
	if err != nil {
		t.Fatalf("open snapshot: %v", err)
	}
	defer snap.Close()
	var snapTitle string
	if err := snap.QueryRow("SELECT title FROM proc_inst WHERE id = 1").Scan(&snapTitle); err != nil || snapTitle != "张三的请假" {
		t.Fatalf("snapshot missing data: %q (err=%v)", snapTitle, err)
	}
}
