package db

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"

	_ "modernc.org/sqlite"
)

// Manager owns the SQLite connection and supports safe online backup and atomic restore swaps.
type Manager struct {
	mu     sync.RWMutex
	dbPath string
	conn   *sql.DB
}

// Open opens (or creates) the SQLite database at dbPath, enables WAL/busy_timeout/foreign_keys,
// and applies the idempotent schema migration.
func Open(dbPath string) (*Manager, error) {
	if dbPath != ":memory:" && !strings.HasPrefix(dbPath, "file::memory:") {
		if err := os.MkdirAll(filepath.Dir(dbPath), 0o755); err != nil {
			return nil, fmt.Errorf("create data dir: %w", err)
		}
	}
	conn, err := openConn(dbPath)
	if err != nil {
		return nil, err
	}
	if err := Migrate(conn); err != nil {
		_ = conn.Close()
		return nil, err
	}
	return &Manager{dbPath: dbPath, conn: conn}, nil
}

func openConn(dbPath string) (*sql.DB, error) {
	dsn := dbPath
	if dbPath != ":memory:" && !strings.HasPrefix(dbPath, "file:") {
		dsn = "file:" + dbPath
	}
	conn, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}
	// Single connection eliminates SQLITE_BUSY write contention across goroutines
	// while keeping WAL mode active for online VACUUM INTO snapshots.
	conn.SetMaxOpenConns(1)
	conn.SetMaxIdleConns(1)

	pragmas := []string{
		"PRAGMA journal_mode = WAL;",
		"PRAGMA busy_timeout = 5000;",
		"PRAGMA foreign_keys = ON;",
	}
	for _, p := range pragmas {
		if _, err := conn.Exec(p); err != nil {
			_ = conn.Close()
			return nil, fmt.Errorf("apply %s: %w", p, err)
		}
	}
	return conn, nil
}

// DB returns the active *sql.DB handle.
func (m *Manager) DB() *sql.DB {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.conn
}

// Path returns the configured SQLite file path.
func (m *Manager) Path() string {
	return m.dbPath
}

// Close closes the active SQLite connection.
func (m *Manager) Close() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.conn == nil {
		return nil
	}
	err := m.conn.Close()
	m.conn = nil
	return err
}

// BackupTo creates a WAL-safe online snapshot of the database using VACUUM INTO.
func (m *Manager) BackupTo(destPath string) error {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.conn == nil {
		return fmt.Errorf("database is closed")
	}
	_ = os.Remove(destPath)
	escaped := strings.ReplaceAll(destPath, "'", "''")
	if _, err := m.conn.Exec(fmt.Sprintf("VACUUM INTO '%s'", escaped)); err != nil {
		return fmt.Errorf("vacuum into: %w", err)
	}
	return nil
}

// Swap executes fn while holding an exclusive write lock, closing the current DB before fn
// and reopening + migrating afterwards. If fn fails, the DB is reopened regardless.
func (m *Manager) Swap(fn func() error) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.conn != nil {
		_ = m.conn.Close()
		m.conn = nil
	}
	swapErr := fn()
	conn, openErr := openConn(m.dbPath)
	if openErr == nil {
		if migErr := Migrate(conn); migErr != nil {
			_ = conn.Close()
			openErr = migErr
		} else {
			m.conn = conn
		}
	}
	if swapErr != nil {
		return swapErr
	}
	return openErr
}

// OpenRaw opens a standalone SQLite connection without modifying WAL mode (used for backup validation).
func OpenRaw(path string) (*sql.DB, error) {
	return openConn(path)
}

// Migrate creates all tables, indexes, idempotent upgrade columns, and default categories.
// The schema matches lib/db.ts 100% column-for-column and index-for-index.
func Migrate(conn *sql.DB) error {
	const ddl = `
    CREATE TABLE IF NOT EXISTS proc_def (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL,
      category    TEXT NOT NULL DEFAULT 'custom',
      icon        TEXT,
      form_schema TEXT NOT NULL DEFAULT '[]',
      flow_nodes  TEXT NOT NULL DEFAULT '{}',
      start_scope TEXT,
      version     INTEGER NOT NULL DEFAULT 1,
      status      TEXT NOT NULL DEFAULT 'enabled',
      sort_order  INTEGER NOT NULL DEFAULT 0,
      created_by  INTEGER NOT NULL,
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS proc_inst (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      def_id           INTEGER NOT NULL REFERENCES proc_def(id),
      def_version      INTEGER NOT NULL,
      title            TEXT NOT NULL,
      form_data        TEXT NOT NULL DEFAULT '{}',
      initiator_id     INTEGER NOT NULL,
      dept_id          INTEGER,
      status           TEXT NOT NULL DEFAULT 'running',
      state            INTEGER NOT NULL DEFAULT 0,
      node_sequence    TEXT NOT NULL DEFAULT '[]',
      cur_node_seq_idx INTEGER NOT NULL DEFAULT 0,
      cur_node_id      TEXT,
      created_at       TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at       TEXT NOT NULL DEFAULT (datetime('now')),
      finished_at      TEXT
    );

    CREATE TABLE IF NOT EXISTS proc_task (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      inst_id          INTEGER NOT NULL REFERENCES proc_inst(id) ON DELETE CASCADE,
      node_id          TEXT NOT NULL,
      node_seq_idx     INTEGER NOT NULL DEFAULT 0,
      node_name        TEXT,
      approve_mode     TEXT NOT NULL DEFAULT 'or',
      assignee_id      INTEGER,
      total_approvers  INTEGER NOT NULL DEFAULT 0,
      pending_count    INTEGER NOT NULL DEFAULT 0,
      agree_count      INTEGER NOT NULL DEFAULT 0,
      is_finished      INTEGER NOT NULL DEFAULT 0,
      state            TEXT NOT NULL DEFAULT 'pending',
      comment          TEXT,
      due_at           TEXT,
      acted_at         TEXT,
      created_at       TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS proc_actor (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      inst_id      INTEGER NOT NULL REFERENCES proc_inst(id) ON DELETE CASCADE,
      task_id      INTEGER,
      node_seq_idx INTEGER NOT NULL DEFAULT 0,
      userid       INTEGER NOT NULL,
      role         TEXT NOT NULL,
      action       TEXT NOT NULL DEFAULT 'pending',
      comment      TEXT,
      is_system    INTEGER NOT NULL DEFAULT 0,
      created_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS proc_event (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      inst_id     INTEGER NOT NULL REFERENCES proc_inst(id) ON DELETE CASCADE,
      task_id     INTEGER,
      actor_id    INTEGER NOT NULL,
      action      TEXT NOT NULL,
      remark      TEXT,
      attachments TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS proc_attachment (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      inst_id     INTEGER NOT NULL REFERENCES proc_inst(id) ON DELETE CASCADE,
      field_key   TEXT,
      file_id     INTEGER,
      local_path  TEXT,
      url         TEXT,
      name        TEXT,
      size        INTEGER,
      ext         TEXT,
      mime        TEXT,
      uploaded_by INTEGER NOT NULL,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS proc_msg (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      inst_id    INTEGER NOT NULL,
      task_id    INTEGER,
      userid     INTEGER NOT NULL,
      dialog_id  INTEGER,
      msg_id     INTEGER,
      kind       TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sys_settings (
      key        TEXT PRIMARY KEY,
      value      TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS proc_category (
      code       TEXT PRIMARY KEY,
      name       TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_proc_def_status     ON proc_def(status, sort_order);
    CREATE INDEX IF NOT EXISTS idx_proc_inst_initiator ON proc_inst(initiator_id, status);
    CREATE INDEX IF NOT EXISTS idx_proc_inst_def       ON proc_inst(def_id);
    CREATE INDEX IF NOT EXISTS idx_proc_task_assignee  ON proc_task(assignee_id, state);
    CREATE INDEX IF NOT EXISTS idx_proc_task_inst      ON proc_task(inst_id);
    CREATE INDEX IF NOT EXISTS idx_proc_actor_user     ON proc_actor(userid, role);
    CREATE INDEX IF NOT EXISTS idx_proc_actor_inst     ON proc_actor(inst_id);
    CREATE INDEX IF NOT EXISTS idx_proc_event_inst     ON proc_event(inst_id);
    CREATE INDEX IF NOT EXISTS idx_proc_attach_inst    ON proc_attachment(inst_id);
    CREATE INDEX IF NOT EXISTS idx_proc_msg_inst       ON proc_msg(inst_id);
    CREATE INDEX IF NOT EXISTS idx_proc_msg_user       ON proc_msg(userid);
	`
	if _, err := conn.Exec(ddl); err != nil {
		return fmt.Errorf("apply ddl: %w", err)
	}

	upgrades := []struct {
		table, col, colType string
	}{
		{"proc_inst", "state", "INTEGER NOT NULL DEFAULT 0"},
		{"proc_inst", "node_sequence", "TEXT NOT NULL DEFAULT '[]'"},
		{"proc_inst", "cur_node_seq_idx", "INTEGER NOT NULL DEFAULT 0"},
		{"proc_task", "node_seq_idx", "INTEGER NOT NULL DEFAULT 0"},
		{"proc_task", "total_approvers", "INTEGER NOT NULL DEFAULT 0"},
		{"proc_task", "pending_count", "INTEGER NOT NULL DEFAULT 0"},
		{"proc_task", "agree_count", "INTEGER NOT NULL DEFAULT 0"},
		{"proc_task", "is_finished", "INTEGER NOT NULL DEFAULT 0"},
		{"proc_actor", "node_seq_idx", "INTEGER NOT NULL DEFAULT 0"},
		{"proc_actor", "action", "TEXT NOT NULL DEFAULT 'pending'"},
		{"proc_actor", "comment", "TEXT"},
		{"proc_actor", "is_system", "INTEGER NOT NULL DEFAULT 0"},
		{"proc_event", "attachments", "TEXT"},
		{"proc_attachment", "url", "TEXT"},
		{"proc_attachment", "mime", "TEXT"},
	}
	for _, u := range upgrades {
		if err := addColumnIfMissing(conn, u.table, u.col, u.colType); err != nil {
			return err
		}
	}

	var catCount int
	if err := conn.QueryRow("SELECT COUNT(*) FROM proc_category").Scan(&catCount); err != nil {
		return fmt.Errorf("count proc_category: %w", err)
	}
	if catCount == 0 {
		defaults := []struct {
			code  string
			order int
		}{
			{"attendance", 10},
			{"admin", 20},
			{"finance", 30},
			{"hr", 40},
			{"other", 50},
		}
		for _, d := range defaults {
			if _, err := conn.Exec("INSERT OR IGNORE INTO proc_category (code, name, sort_order) VALUES (?, NULL, ?)", d.code, d.order); err != nil {
				return fmt.Errorf("seed proc_category: %w", err)
			}
		}
	} else {
		if _, err := conn.Exec("INSERT OR IGNORE INTO proc_category (code, name, sort_order) VALUES ('other', NULL, 9999)"); err != nil {
			return fmt.Errorf("ensure other category: %w", err)
		}
	}
	return nil
}

func addColumnIfMissing(conn *sql.DB, table, column, colType string) error {
	rows, err := conn.Query(fmt.Sprintf("PRAGMA table_info(%s)", table))
	if err != nil {
		return fmt.Errorf("table_info %s: %w", table, err)
	}
	defer rows.Close()

	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull int
		var dflt sql.NullString
		var pk int
		if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err != nil {
			return err
		}
		if name == column {
			return nil
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if _, err := conn.Exec(fmt.Sprintf("ALTER TABLE %s ADD COLUMN %s %s", table, column, colType)); err != nil {
		return fmt.Errorf("alter %s add %s: %w", table, column, err)
	}
	return nil
}
