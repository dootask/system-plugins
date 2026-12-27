package status

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"dootask/search-dashboard/internal/config"
	"dootask/search-dashboard/internal/conventions"
	"dootask/search-dashboard/internal/db"
	"dootask/search-dashboard/internal/engine"
)

type stubEngine struct {
	info      engine.Info
	infoErr   error
	kv        map[string]string
	tables    map[string]bool
	tablesErr error
	counts    map[conventions.DataType]int64
	disk      map[conventions.DataType]int64
}

func (s *stubEngine) Info(context.Context) (engine.Info, error)        { return s.info, s.infoErr }
func (s *stubEngine) KVGetAll(context.Context) (map[string]string, error) { return s.kv, nil }
func (s *stubEngine) Tables(context.Context) (map[string]bool, error)  { return s.tables, s.tablesErr }
func (s *stubEngine) TableCount(_ context.Context, dt conventions.DataType) int64 {
	return s.counts[dt]
}
func (s *stubEngine) TableDiskBytes(_ context.Context, dt conventions.DataType) int64 {
	return s.disk[dt]
}

type stubRows struct {
	cols []string
	data [][]*string
	idx  int
}

func (r *stubRows) Columns() ([]string, error) { return r.cols, nil }
func (r *stubRows) Next() bool {
	if r.idx >= len(r.data) {
		return false
	}
	r.idx++
	return true
}
func (r *stubRows) Scan(dest ...any) error {
	row := r.data[r.idx-1]
	for i, v := range row {
		rb := dest[i].(*sql.RawBytes)
		if v == nil {
			*rb = nil
		} else {
			*rb = sql.RawBytes(*v)
		}
	}
	return nil
}
func (r *stubRows) Err() error   { return nil }
func (r *stubRows) Close() error { return nil }

func strPtr(s string) *string { return &s }

type stubMariaDB struct {
	fn func(query string) (db.Rows, error)
}

func (m *stubMariaDB) QueryContext(_ context.Context, query string, _ ...any) (db.Rows, error) {
	return m.fn(query)
}
func (m *stubMariaDB) ExecContext(context.Context, string, ...any) (db.Result, error) {
	return nil, errors.New("not implemented")
}

type stubRedis struct {
	kv map[string]string
}

func (r *stubRedis) Get(_ context.Context, key string) (string, bool, error) {
	v, ok := r.kv[key]
	return v, ok, nil
}
func (r *stubRedis) MGet(_ context.Context, keys ...string) ([]*string, error) {
	out := make([]*string, len(keys))
	for i, k := range keys {
		if v, ok := r.kv[k]; ok {
			cp := v
			out[i] = &cp
		}
	}
	return out, nil
}
func (r *stubRedis) Del(_ context.Context, keys ...string) (int64, error) { return 0, nil }

func TestGetStatusCoverageStatesLocksAIAndRates(t *testing.T) {
	loc := time.FixedZone("CST", 8*3600)
	curTime := time.Date(2026, 12, 27, 20, 0, 0, 0, loc)
	var timeMu sync.Mutex
	nowFn := func() time.Time {
		timeMu.Lock()
		defer timeMu.Unlock()
		return curTime
	}

	var aiCalls atomic.Int32
	aiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		aiCalls.Add(1)
		if r.Header.Get("Authorization") != "Bearer "+conventions.EmbeddingsAPIKey("mykey") {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model": "bge-m3",
			"data":  []map[string]any{{"embedding": []float64{0.1, 0.2, 0.3, 0.4}}},
		})
	}))
	defer aiSrv.Close()

	cfg := &config.Config{
		CacheKeyPrefix:  "pre_",
		DBPrefix:        "dt_",
		AIEmbeddingsURL: aiSrv.URL,
		AppKey:          "mykey",
	}

	eng := &stubEngine{
		info: engine.Info{UptimeSec: 7200, Version: "29.9.0"},
		kv: map[string]string{
			conventions.KVSchemaKey:                      "v1",
			conventions.KVModelKey:                       "bge-m3",
			conventions.KVPointerKeys[conventions.TypeMsg]:     "500",
			conventions.KVPointerKeys[conventions.TypeFile]:    "100",
			conventions.KVPointerKeys[conventions.TypeTask]:    "10",
			conventions.KVPointerKeys[conventions.TypeProject]: "5",
			conventions.KVPointerKeys[conventions.TypeUser]:    "20",
		},
		tables: map[string]bool{
			"msg_vectors":     true,
			"file_vectors":    true,
			"task_vectors":    true, // present in SHOW TABLES, count=-1 -> unloaded!
			"project_vectors": false, // absent in SHOW TABLES, count=-1 -> missing!
			"user_vectors":    true,
		},
		counts: map[conventions.DataType]int64{
			conventions.TypeMsg:     500,
			conventions.TypeFile:    100,
			conventions.TypeTask:    -1,
			conventions.TypeProject: -1,
			conventions.TypeUser:    20,
		},
		disk: map[conventions.DataType]int64{
			conventions.TypeMsg:  1024,
			conventions.TypeFile: 2048,
		},
	}

	mariadb := &stubMariaDB{
		fn: func(query string) (db.Rows, error) {
			switch {
			case strings.Contains(query, "web_socket_dialog_msgs"):
				// maxId=1000, pointer=500 -> gap=500 > 200 -> syncing
				return &stubRows{cols: []string{"c", "max_id"}, data: [][]*string{{strPtr("1000"), strPtr("1000")}}}, nil
			case strings.Contains(query, "dt_files"):
				return &stubRows{cols: []string{"c", "max_id"}, data: [][]*string{{strPtr("100"), strPtr("100")}}}, nil
			case strings.Contains(query, "dt_project_tasks"):
				return &stubRows{cols: []string{"c", "max_id"}, data: [][]*string{{strPtr("10"), strPtr("10")}}}, nil
			case strings.Contains(query, "dt_projects"):
				return &stubRows{cols: []string{"c", "max_id"}, data: [][]*string{{strPtr("5"), strPtr("5")}}}, nil
			case strings.Contains(query, "dt_users"):
				return &stubRows{cols: []string{"c", "max_id"}, data: [][]*string{{strPtr("20"), strPtr("20")}}}, nil
			case strings.Contains(query, "GROUP BY data_type"):
				return &stubRows{cols: []string{"data_type", "c"}, data: [][]*string{{strPtr("msg"), strPtr("150")}}}, nil
			case strings.Contains(query, "TIMESTAMPDIFF"):
				return &stubRows{cols: []string{"age"}, data: [][]*string{{strPtr("2000")}}}, nil
			default:
				return nil, fmt.Errorf("unexpected query: %s", query)
			}
		},
	}

	// msg lock started 15 min ago -> stuck! file lock started 2 min ago -> running!
	redis := &stubRedis{
		kv: map[string]string{
			conventions.ModelRedisKey("pre_"):     `s:6:"bge-m3";`,
			conventions.CheckTimeRedisKey("pre_"): fmt.Sprintf("%d", curTime.Unix()-60),
			conventions.LockRedisKey("pre_", conventions.SyncCommands[0].Signature): `a:1:{s:10:"started_at";s:19:"2026-12-27 19:45:00";}`,
			conventions.LockRedisKey("pre_", conventions.SyncCommands[1].Signature): `a:1:{s:10:"started_at";s:19:"2026-12-27 19:58:00";}`,
		},
	}

	svc := NewService(cfg, eng, mariadb, redis, aiSrv.Client()).WithClock(nowFn, loc)
	st, err := svc.GetStatus(context.Background())
	if err != nil {
		t.Fatalf("GetStatus error: %v", err)
	}

	if !st.Engine.Online || st.Engine.Version != "29.9.0" || st.Engine.DiskBytes != 3072 {
		t.Fatalf("unexpected engine status: %+v", st.Engine)
	}
	if !st.VectorService.Reachable || st.VectorService.Dims == nil || *st.VectorService.Dims != 4 {
		t.Fatalf("unexpected vectorService: %+v", st.VectorService)
	}
	if st.VectorService.CachedModel == nil || *st.VectorService.CachedModel != "bge-m3" || !st.VectorService.SchemaMarker {
		t.Fatalf("unexpected cachedModel/schemaMarker: %+v", st.VectorService)
	}
	if !st.Cron.Healthy || st.Cron.LastRunAgoSec == nil || *st.Cron.LastRunAgoSec != 60 {
		t.Fatalf("unexpected cron: %+v", st.Cron)
	}
	if st.Failures.Total != 150 || st.Failures.ETASec != 240 || st.Failures.OldestAgeSec == nil || *st.Failures.OldestAgeSec != 2000 {
		t.Fatalf("unexpected failures: %+v", st.Failures)
	}

	// Coverage states
	wantStates := map[conventions.DataType]string{
		conventions.TypeMsg:     "syncing",
		conventions.TypeFile:    "synced",
		conventions.TypeTask:    "unloaded",
		conventions.TypeProject: "missing",
		conventions.TypeUser:    "synced",
	}
	for _, row := range st.Coverage {
		if row.State != wantStates[row.Type] {
			t.Fatalf("coverage[%s].State = %q, want %q", row.Type, row.State, wantStates[row.Type])
		}
	}

	// Sync tasks
	if !st.SyncTasks[0].Running || !st.SyncTasks[0].Stuck || *st.SyncTasks[0].AgeSec != 900 {
		t.Fatalf("expected msg task stuck at 900s, got %+v", st.SyncTasks[0])
	}
	if !st.SyncTasks[1].Running || st.SyncTasks[1].Stuck || *st.SyncTasks[1].AgeSec != 120 {
		t.Fatalf("expected file task running non-stuck at 120s, got %+v", st.SyncTasks[1])
	}
	if st.SyncTasks[2].Running {
		t.Fatalf("expected task idle, got %+v", st.SyncTasks[2])
	}

	// Advance clock by 2 minutes and bump msg count by 200 -> ratePerMin = 100, etaMinutes = 3
	timeMu.Lock()
	curTime = curTime.Add(2 * time.Minute)
	timeMu.Unlock()
	eng.counts[conventions.TypeMsg] = 700

	st2, err := svc.GetStatus(context.Background())
	if err != nil {
		t.Fatalf("second GetStatus error: %v", err)
	}
	if st2.Coverage[0].RatePerMin == nil || *st2.Coverage[0].RatePerMin != 100 {
		t.Fatalf("expected msg ratePerMin=100, got %v", st2.Coverage[0].RatePerMin)
	}
	if st2.Coverage[0].ETAMinutes == nil || *st2.Coverage[0].ETAMinutes != 3 {
		t.Fatalf("expected msg etaMinutes=3, got %v", st2.Coverage[0].ETAMinutes)
	}
	if aiCalls.Load() != 2 {
		t.Fatalf("expected AI cache expiry after 2 min (2 calls), got %d", aiCalls.Load())
	}

	// Concurrent calls under -race
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _ = svc.GetStatus(context.Background())
		}()
	}
	wg.Wait()
}
