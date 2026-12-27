package engine

import (
	"context"
	"database/sql"
	"fmt"
	"hash/crc32"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"

	"dootask/search-dashboard/internal/conventions"
	"dootask/search-dashboard/internal/db"
)

// Info holds basic runtime metadata from Manticore SHOW STATUS.
type Info struct {
	UptimeSec int64
	Version   string
}

// TestHit represents a single search test bench result.
type TestHit struct {
	ID      int64   `json:"id"`
	Snippet string  `json:"snippet"`
	Score   float64 `json:"score"`
	Source  string  `json:"source"`
}

// Engine encapsulates all SQL operations against Manticore Search.
type Engine struct {
	sql db.SQLClient
}

// New creates an Engine wrapping a Manticore SQL client.
func New(sqlClient db.SQLClient) *Engine {
	return &Engine{sql: sqlClient}
}

// KVGet reads a single value from key_values.
func (e *Engine) KVGet(ctx context.Context, key string) (string, bool, error) {
	rows, err := e.sql.QueryContext(ctx, "SELECT v FROM key_values WHERE k = ?", key)
	if err != nil {
		return "", false, err
	}
	defer rows.Close()
	if !rows.Next() {
		return "", false, rows.Err()
	}
	var v sql.RawBytes
	if err := rows.Scan(&v); err != nil {
		return "", false, err
	}
	return string(v), true, rows.Err()
}

// KVGetAll returns up to 1000 rows from key_values.
func (e *Engine) KVGetAll(ctx context.Context) (map[string]string, error) {
	rows, err := e.sql.QueryContext(ctx, "SELECT k, v FROM key_values LIMIT 1000")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make(map[string]string)
	for rows.Next() {
		var k, v sql.RawBytes
		if err := rows.Scan(&k, &v); err != nil {
			return nil, err
		}
		out[string(k)] = string(v)
	}
	return out, rows.Err()
}

// KVSet upserts a key into key_values using id = crc32(key) >>> 0 (matching ManticoreKeyValue).
func (e *Engine) KVSet(ctx context.Context, key, value string) error {
	if _, err := e.sql.ExecContext(ctx, "DELETE FROM key_values WHERE k = ?", key); err != nil {
		return err
	}
	id := uint64(crc32.ChecksumIEEE([]byte(key)))
	_, err := e.sql.ExecContext(ctx, "INSERT INTO key_values (id, k, v) VALUES (?, ?, ?)", id, key, value)
	return err
}

// KVDel deletes a key from key_values.
func (e *Engine) KVDel(ctx context.Context, key string) error {
	_, err := e.sql.ExecContext(ctx, "DELETE FROM key_values WHERE k = ?", key)
	return err
}

// Tables returns the set of registered tables from SHOW TABLES, or nil if the engine is unreachable.
func (e *Engine) Tables(ctx context.Context) (map[string]bool, error) {
	rows, err := e.sql.QueryContext(ctx, "SHOW TABLES")
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	cols, err := rows.Columns()
	if err != nil || len(cols) == 0 {
		return nil, err
	}
	tableIdx := 0
	for i, c := range cols {
		if strings.EqualFold(c, "Table") || strings.EqualFold(c, "Index") {
			tableIdx = i
			break
		}
	}

	out := make(map[string]bool)
	raws := make([]sql.RawBytes, len(cols))
	dest := make([]any, len(cols))
	for i := range dest {
		dest[i] = &raws[i]
	}
	for rows.Next() {
		if err := rows.Scan(dest...); err != nil {
			return nil, err
		}
		out[string(raws[tableIdx])] = true
	}
	return out, rows.Err()
}

// TableCount returns the document count for a vector table, or -1 if the query fails.
func (e *Engine) TableCount(ctx context.Context, dt conventions.DataType) int64 {
	rows, err := e.sql.QueryContext(ctx, fmt.Sprintf("SELECT COUNT(*) AS c FROM %s", conventions.VectorTables[dt]))
	if err != nil {
		return -1
	}
	defer rows.Close()
	if !rows.Next() {
		if rows.Err() != nil {
			return -1
		}
		return 0
	}
	var c sql.RawBytes
	if err := rows.Scan(&c); err != nil {
		return -1
	}
	n, err := strconv.ParseInt(string(c), 10, 64)
	if err != nil {
		return 0
	}
	return n
}

// TableDiskBytes reads disk_bytes from SHOW TABLE <t> STATUS, returning 0 on error.
func (e *Engine) TableDiskBytes(ctx context.Context, dt conventions.DataType) int64 {
	rows, err := e.sql.QueryContext(ctx, fmt.Sprintf("SHOW TABLE %s STATUS", conventions.VectorTables[dt]))
	if err != nil {
		return 0
	}
	defer rows.Close()

	kv, err := scanKVRows(rows, "Variable_name", "Value")
	if err != nil {
		return 0
	}
	v, err := strconv.ParseInt(kv["disk_bytes"], 10, 64)
	if err != nil {
		return 0
	}
	return v
}

// Info queries SHOW STATUS for uptime and engine version.
func (e *Engine) Info(ctx context.Context) (Info, error) {
	rows, err := e.sql.QueryContext(ctx, "SHOW STATUS")
	if err != nil {
		return Info{}, err
	}
	defer rows.Close()

	kv, err := scanKVRows(rows, "Counter", "Value")
	if err != nil {
		return Info{}, err
	}
	uptime, _ := strconv.ParseInt(kv["uptime"], 10, 64)
	version := ""
	if rawVer := kv["version"]; rawVer != "" {
		fields := strings.Fields(rawVer)
		if len(fields) > 0 {
			version = fields[0]
		}
	}
	return Info{UptimeSec: uptime, Version: version}, nil
}

// TruncateTable truncates the Manticore vector table for the given DataType.
func (e *Engine) TruncateTable(ctx context.Context, dt conventions.DataType) error {
	_, err := e.sql.ExecContext(ctx, fmt.Sprintf("TRUNCATE TABLE %s", conventions.VectorTables[dt]))
	return err
}

var matchSpecialChars = regexp.MustCompile(`["'\\()|\-!@~&/^$<>=?*]`)

// EscapeMatch strips Manticore full-text query syntax characters so user input is treated as plain terms.
func EscapeMatch(q string) string {
	return strings.TrimSpace(matchSpecialChars.ReplaceAllString(q, " "))
}

// SearchTest runs fulltext, vector, or hybrid (RRF k=60) search directly against Manticore.
func (e *Engine) SearchTest(ctx context.Context, dt conventions.DataType, query, mode string) ([]TestHit, error) {
	table := conventions.VectorTables[dt]
	pk := conventions.PKColumns[dt]
	snippet := conventions.SnippetColumns[dt]
	const limit = 10

	runFulltext := func() ([]TestHit, error) {
		m := EscapeMatch(query)
		if m == "" {
			return []TestHit{}, nil
		}
		q := fmt.Sprintf("SELECT %s AS pk, %s AS snippet, WEIGHT() AS w FROM %s WHERE MATCH(?) LIMIT %d", pk, snippet, table, limit)
		rows, err := e.sql.QueryContext(ctx, q, m)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		hits := make([]TestHit, 0)
		for rows.Next() {
			var pkRaw, snipRaw, scoreRaw sql.RawBytes
			if err := rows.Scan(&pkRaw, &snipRaw, &scoreRaw); err != nil {
				return nil, err
			}
			id, _ := strconv.ParseInt(string(pkRaw), 10, 64)
			score, _ := strconv.ParseFloat(string(scoreRaw), 64)
			hits = append(hits, TestHit{
				ID:      id,
				Snippet: string(snipRaw),
				Score:   score,
				Source:  "fulltext",
			})
		}
		return hits, rows.Err()
	}

	runVector := func() ([]TestHit, error) {
		q := fmt.Sprintf("SELECT %s AS pk, %s AS snippet, knn_dist() AS d FROM %s WHERE knn(content_vector, %d, ?) LIMIT %d", pk, snippet, table, limit, limit)
		rows, err := e.sql.QueryContext(ctx, q, query)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		hits := make([]TestHit, 0)
		for rows.Next() {
			var pkRaw, snipRaw, distRaw sql.RawBytes
			if err := rows.Scan(&pkRaw, &snipRaw, &distRaw); err != nil {
				return nil, err
			}
			id, _ := strconv.ParseInt(string(pkRaw), 10, 64)
			dist, _ := strconv.ParseFloat(string(distRaw), 64)
			hits = append(hits, TestHit{
				ID:      id,
				Snippet: string(snipRaw),
				Score:   math.Max(0, 1-dist),
				Source:  "vector",
			})
		}
		return hits, rows.Err()
	}

	switch mode {
	case "fulltext":
		return runFulltext()
	case "vector":
		return runVector()
	default:
		// hybrid: parallel fulltext + vector with RRF (k=60); individual leg errors degrade to empty
		var (
			ft []TestHit
			vt []TestHit
			wg sync.WaitGroup
		)
		wg.Add(2)
		go func() {
			defer wg.Done()
			if res, err := runFulltext(); err == nil {
				ft = res
			}
		}()
		go func() {
			defer wg.Done()
			if res, err := runVector(); err == nil {
				vt = res
			}
		}()
		wg.Wait()

		const rrfK = 60.0
		type mergedHit struct {
			hit   TestHit
			rrf   float64
			order int
		}
		merged := make(map[int64]*mergedHit, len(ft)+len(vt))
		seq := 0
		for i, h := range ft {
			merged[h.ID] = &mergedHit{hit: h, rrf: 1.0 / (rrfK + float64(i+1)), order: seq}
			seq++
		}
		for i, h := range vt {
			if prev, ok := merged[h.ID]; ok {
				prev.rrf += 1.0 / (rrfK + float64(i+1))
				prev.hit.Source = "both"
				if h.Score > prev.hit.Score {
					prev.hit.Score = h.Score
				}
			} else {
				merged[h.ID] = &mergedHit{hit: h, rrf: 1.0 / (rrfK + float64(i+1)), order: seq}
				seq++
			}
		}

		items := make([]*mergedHit, 0, len(merged))
		for _, v := range merged {
			items = append(items, v)
		}
		sort.SliceStable(items, func(i, j int) bool {
			if items[i].rrf == items[j].rrf {
				return items[i].order < items[j].order
			}
			return items[i].rrf > items[j].rrf
		})
		if len(items) > limit {
			items = items[:limit]
		}
		out := make([]TestHit, len(items))
		for i, item := range items {
			out[i] = item.hit
		}
		return out, nil
	}
}

func scanKVRows(rows db.Rows, keyCol, valCol string) (map[string]string, error) {
	cols, err := rows.Columns()
	if err != nil || len(cols) < 2 {
		return nil, err
	}
	kIdx, vIdx := 0, 1
	for i, c := range cols {
		if strings.EqualFold(c, keyCol) {
			kIdx = i
		} else if strings.EqualFold(c, valCol) {
			vIdx = i
		}
	}
	out := make(map[string]string)
	raws := make([]sql.RawBytes, len(cols))
	dest := make([]any, len(cols))
	for i := range dest {
		dest[i] = &raws[i]
	}
	for rows.Next() {
		if err := rows.Scan(dest...); err != nil {
			return nil, err
		}
		out[string(raws[kIdx])] = string(raws[vIdx])
	}
	return out, rows.Err()
}
