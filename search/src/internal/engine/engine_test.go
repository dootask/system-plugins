package engine

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"hash/crc32"
	"strings"
	"sync"
	"testing"

	"dootask/search-dashboard/internal/conventions"
	"dootask/search-dashboard/internal/db"
)

type mockRows struct {
	cols []string
	data [][]string
	idx  int
}

func (m *mockRows) Columns() ([]string, error) { return m.cols, nil }
func (m *mockRows) Next() bool {
	if m.idx >= len(m.data) {
		return false
	}
	m.idx++
	return true
}
func (m *mockRows) Scan(dest ...any) error {
	row := m.data[m.idx-1]
	if len(dest) != len(row) {
		return fmt.Errorf("scan len mismatch: dest=%d row=%d", len(dest), len(row))
	}
	for i, v := range row {
		switch d := dest[i].(type) {
		case *sql.RawBytes:
			*d = sql.RawBytes(v)
		case *string:
			*d = v
		default:
			return fmt.Errorf("unsupported dest type %T", d)
		}
	}
	return nil
}
func (m *mockRows) Err() error   { return nil }
func (m *mockRows) Close() error { return nil }

type mockResult int64

func (r mockResult) RowsAffected() (int64, error) { return int64(r), nil }

type mockSQL struct {
	mu      sync.Mutex
	queries []string
	execs   []execCall
	queryFn func(query string, args ...any) (db.Rows, error)
	execFn  func(query string, args ...any) (db.Result, error)
}

type execCall struct {
	query string
	args  []any
}

func (m *mockSQL) QueryContext(_ context.Context, query string, args ...any) (db.Rows, error) {
	m.mu.Lock()
	m.queries = append(m.queries, query)
	m.mu.Unlock()
	return m.queryFn(query, args...)
}

func (m *mockSQL) ExecContext(_ context.Context, query string, args ...any) (db.Result, error) {
	m.mu.Lock()
	m.execs = append(m.execs, execCall{query: query, args: args})
	m.mu.Unlock()
	if m.execFn != nil {
		return m.execFn(query, args...)
	}
	return mockResult(1), nil
}

func TestKVAndTableOperations(t *testing.T) {
	ms := &mockSQL{
		queryFn: func(query string, args ...any) (db.Rows, error) {
			switch {
			case strings.HasPrefix(query, "SELECT v FROM key_values"):
				return &mockRows{cols: []string{"v"}, data: [][]string{{"12345"}}}, nil
			case strings.HasPrefix(query, "SELECT k, v FROM key_values"):
				return &mockRows{cols: []string{"k", "v"}, data: [][]string{
					{"vector:schema", "v2"},
					{"sync:manticoreMsgLastId", "999"},
				}}, nil
			case query == "SHOW TABLES":
				return &mockRows{cols: []string{"Table", "Type"}, data: [][]string{
					{"msg_vectors", "rt"},
					{"file_vectors", "rt"},
				}}, nil
			case strings.HasPrefix(query, "SELECT COUNT(*)"):
				return &mockRows{cols: []string{"c"}, data: [][]string{{"42"}}}, nil
			case strings.HasPrefix(query, "SHOW TABLE"):
				return &mockRows{cols: []string{"Variable_name", "Value"}, data: [][]string{
					{"indexed_documents", "42"},
					{"disk_bytes", "8192"},
				}}, nil
			case query == "SHOW STATUS":
				return &mockRows{cols: []string{"Counter", "Value"}, data: [][]string{
					{"uptime", "3600"},
					{"version", "29.9.0 f63d06ecb@260101 (columnar 2.3.0)"},
				}}, nil
			default:
				return nil, fmt.Errorf("unexpected query: %s", query)
			}
		},
	}

	eng := New(ms)
	ctx := context.Background()

	v, ok, err := eng.KVGet(ctx, "sync:manticoreMsgLastId")
	if err != nil || !ok || v != "12345" {
		t.Fatalf("KVGet: v=%q ok=%v err=%v", v, ok, err)
	}

	all, err := eng.KVGetAll(ctx)
	if err != nil || all["vector:schema"] != "v2" {
		t.Fatalf("KVGetAll: %+v err=%v", all, err)
	}

	if err := eng.KVSet(ctx, "sync:manticoreMsgLastId", "0"); err != nil {
		t.Fatalf("KVSet error: %v", err)
	}
	if len(ms.execs) != 2 {
		t.Fatalf("expected DELETE + INSERT, got %d execs", len(ms.execs))
	}
	wantID := uint64(crc32.ChecksumIEEE([]byte("sync:manticoreMsgLastId")))
	if gotID := ms.execs[1].args[0]; gotID != wantID {
		t.Fatalf("KVSet crc32 id=%v, want %d", gotID, wantID)
	}

	tables, err := eng.Tables(ctx)
	if err != nil || !tables["msg_vectors"] || tables["user_vectors"] {
		t.Fatalf("Tables: %+v err=%v", tables, err)
	}

	if c := eng.TableCount(ctx, conventions.TypeMsg); c != 42 {
		t.Fatalf("TableCount = %d, want 42", c)
	}
	if b := eng.TableDiskBytes(ctx, conventions.TypeMsg); b != 8192 {
		t.Fatalf("TableDiskBytes = %d, want 8192", b)
	}
	info, err := eng.Info(ctx)
	if err != nil || info.UptimeSec != 3600 || info.Version != "29.9.0" {
		t.Fatalf("Info = %+v err=%v", info, err)
	}
	if err := eng.TruncateTable(ctx, conventions.TypeMsg); err != nil {
		t.Fatalf("TruncateTable error: %v", err)
	}
	if !strings.Contains(ms.execs[2].query, "TRUNCATE TABLE msg_vectors") {
		t.Fatalf("unexpected truncate query: %s", ms.execs[2].query)
	}
}

func TestSearchTestHybridRRFAndEscape(t *testing.T) {
	if got := EscapeMatch(`hello "world" (a|b)! -test`); got != "hello  world   a b    test" {
		t.Fatalf("EscapeMatch = %q", got)
	}

	ms := &mockSQL{
		queryFn: func(query string, args ...any) (db.Rows, error) {
			if strings.Contains(query, "MATCH(?)") {
				return &mockRows{
					cols: []string{"pk", "snippet", "w"},
					data: [][]string{
						{"10", "doc ten", "0.80"},
						{"20", "doc twenty", "0.60"},
					},
				}, nil
			}
			if strings.Contains(query, "knn(content_vector") {
				return &mockRows{
					cols: []string{"pk", "snippet", "d"},
					data: [][]string{
						{"20", "doc twenty", "0.10"}, // score = 0.90, appears in both!
						{"30", "doc thirty", "0.25"}, // score = 0.75
					},
				}, nil
			}
			return nil, errors.New("unknown query")
		},
	}

	eng := New(ms)
	hits, err := eng.SearchTest(context.Background(), conventions.TypeMsg, "hello", "hybrid")
	if err != nil {
		t.Fatalf("SearchTest hybrid error: %v", err)
	}
	if len(hits) != 3 {
		t.Fatalf("expected 3 merged hits, got %d", len(hits))
	}
	// ID 20 is in both FT (rank 2) and VT (rank 1), so highest RRF score!
	if hits[0].ID != 20 || hits[0].Source != "both" || hits[0].Score < 0.89 {
		t.Fatalf("expected ID 20 first with source=both and max score 0.9, got %+v", hits[0])
	}

	// Verify vector-only failure in hybrid degrades gracefully to fulltext
	ms.queryFn = func(query string, args ...any) (db.Rows, error) {
		if strings.Contains(query, "MATCH(?)") {
			return &mockRows{cols: []string{"pk", "snippet", "w"}, data: [][]string{{"1", "emoji 🎉", "1.5"}}}, nil
		}
		return nil, errors.New("ai down")
	}
	hits, err = eng.SearchTest(context.Background(), conventions.TypeUser, "emoji", "hybrid")
	if err != nil || len(hits) != 1 || hits[0].Snippet != "emoji 🎉" {
		t.Fatalf("hybrid graceful fallback failed: hits=%+v err=%v", hits, err)
	}
}
