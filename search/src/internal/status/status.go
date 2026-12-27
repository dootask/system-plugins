package status

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"dootask/search-dashboard/internal/config"
	"dootask/search-dashboard/internal/conventions"
	"dootask/search-dashboard/internal/db"
	"dootask/search-dashboard/internal/engine"
)

// EngineReader is the Manticore subset required by status aggregation.
type EngineReader interface {
	Info(ctx context.Context) (engine.Info, error)
	KVGetAll(ctx context.Context) (map[string]string, error)
	Tables(ctx context.Context) (map[string]bool, error)
	TableCount(ctx context.Context, dt conventions.DataType) int64
	TableDiskBytes(ctx context.Context, dt conventions.DataType) int64
}

type CoverageRow struct {
	Type       conventions.DataType `json:"type"`
	Source     int64                `json:"source"`
	Indexed    int64                `json:"indexed"`
	Pointer    int64                `json:"pointer"`
	MaxID      int64                `json:"maxId"`
	Percent    int                  `json:"percent"`
	State      string               `json:"state"`
	RatePerMin *int64               `json:"ratePerMin"`
	ETAMinutes *int64               `json:"etaMinutes"`
}

type SyncTaskRow struct {
	Key       string  `json:"key"`
	Running   bool    `json:"running"`
	StartedAt *string `json:"startedAt"`
	AgeSec    *int64  `json:"ageSec"`
	Stuck     bool    `json:"stuck"`
}

type EngineStatus struct {
	Online    bool   `json:"online"`
	Version   string `json:"version"`
	UptimeSec int64  `json:"uptimeSec"`
	DiskBytes int64  `json:"diskBytes"`
}

type VectorServiceStatus struct {
	Reachable    bool    `json:"reachable"`
	LatencyMs    *int64  `json:"latencyMs"`
	Model        *string `json:"model"`
	Dims         *int    `json:"dims"`
	CachedModel  *string `json:"cachedModel"`
	StoredModel  *string `json:"storedModel"`
	SchemaMarker bool    `json:"schemaMarker"`
}

type HistoryPoint struct {
	T     int64 `json:"t"`
	Total int64 `json:"total"`
}

type TotalsStatus struct {
	Indexed    int64          `json:"indexed"`
	RatePerMin *int64         `json:"ratePerMin"`
	History    []HistoryPoint `json:"history"`
}

type CronStatus struct {
	LastRunAgoSec *int64 `json:"lastRunAgoSec"`
	Healthy       bool   `json:"healthy"`
}

type FailuresStatus struct {
	Total        int64            `json:"total"`
	ByType       map[string]int64 `json:"byType"`
	OldestAgeSec *int64           `json:"oldestAgeSec"`
	ETASec       int64            `json:"etaSec"`
}

type DashboardStatus struct {
	Now           int64               `json:"now"`
	Engine        EngineStatus        `json:"engine"`
	VectorService VectorServiceStatus `json:"vectorService"`
	Totals        TotalsStatus        `json:"totals"`
	Coverage      []CoverageRow       `json:"coverage"`
	SyncTasks     []SyncTaskRow       `json:"syncTasks"`
	Cron          CronStatus          `json:"cron"`
	Failures      FailuresStatus      `json:"failures"`
}

type sample struct {
	t      int64
	counts map[conventions.DataType]int64
}

type aiProbe struct {
	reachable bool
	latencyMs *int64
	model     *string
	dims      *int
}

type aiProbeCache struct {
	probe aiProbe
	exp   time.Time
}

const (
	sampleMinIntervalMs = 55_000
	sampleWindowMs      = 30 * 60_000
	aiProbeTTL          = 60 * time.Second
	aiProbeTimeout      = 6 * time.Second
)

var (
	phpStringRe   = regexp.MustCompile(`(?s)^s:\d+:"(.*)";$`)
	phpIntRe      = regexp.MustCompile(`^i:(-?\d+);$`)
	lockStartedRe = regexp.MustCompile(`started_at";s:\d+:"([^"]+)"`)
	nonDigitRe    = regexp.MustCompile(`\D`)
)

// Service aggregates search engine, vector service, coverage, sync locks, and failure stats.
type Service struct {
	cfg        *config.Config
	engine     EngineReader
	mariadb    db.SQLClient
	redis      db.RedisClient
	httpClient *http.Client
	now        func() time.Time
	loc        *time.Location

	samplesMu sync.Mutex
	samples   []sample

	aiMu    sync.Mutex
	aiCache *aiProbeCache
}

// NewService constructs a status Service.
func NewService(
	cfg *config.Config,
	eng EngineReader,
	mariadb db.SQLClient,
	redisClient db.RedisClient,
	httpClient *http.Client,
) *Service {
	if httpClient == nil {
		httpClient = &http.Client{Timeout: aiProbeTimeout}
	}
	return &Service{
		cfg:        cfg,
		engine:     eng,
		mariadb:    mariadb,
		redis:      redisClient,
		httpClient: httpClient,
		now:        time.Now,
		loc:        time.Local,
	}
}

// WithClock overrides time source and location for deterministic tests.
func (s *Service) WithClock(now func() time.Time, loc *time.Location) *Service {
	if now != nil {
		s.now = now
	}
	if loc != nil {
		s.loc = loc
	}
	return s
}

func (s *Service) recordAndSnapshot(counts map[conventions.DataType]int64) []sample {
	s.samplesMu.Lock()
	defer s.samplesMu.Unlock()

	nowMs := s.now().UnixMilli()
	if len(s.samples) == 0 || nowMs-s.samples[len(s.samples)-1].t >= sampleMinIntervalMs {
		cp := make(map[conventions.DataType]int64, len(counts))
		for k, v := range counts {
			cp[k] = v
		}
		s.samples = append(s.samples, sample{t: nowMs, counts: cp})
		cutoff := nowMs - sampleWindowMs
		trim := 0
		for trim < len(s.samples) && s.samples[trim].t < cutoff {
			trim++
		}
		if trim > 0 {
			s.samples = append([]sample(nil), s.samples[trim:]...)
		}
	}

	snap := make([]sample, len(s.samples))
	copy(snap, s.samples)
	return snap
}

func calcRatePerMin(snap []sample, dt conventions.DataType, isTotal bool) *int64 {
	if len(snap) < 2 {
		return nil
	}
	first := snap[0]
	last := snap[len(snap)-1]
	minutes := float64(last.t-first.t) / 60_000.0
	if minutes < 0.5 {
		return nil
	}
	sum := func(sp sample) int64 {
		if isTotal {
			var acc int64
			for _, t := range conventions.DataTypes {
				if sp.counts[t] > 0 {
					acc += sp.counts[t]
				}
			}
			return acc
		}
		if sp.counts[dt] > 0 {
			return sp.counts[dt]
		}
		return 0
	}
	rate := int64(math.Round(float64(sum(last)-sum(first)) / minutes))
	if rate < 0 {
		rate = 0
	}
	return &rate
}

func (s *Service) probeAI(ctx context.Context) aiProbe {
	now := s.now()
	s.aiMu.Lock()
	if s.aiCache != nil && s.aiCache.exp.After(now) {
		p := s.aiCache.probe
		s.aiMu.Unlock()
		return p
	}
	s.aiMu.Unlock()

	started := s.now()
	probe := aiProbe{reachable: false}

	probeCtx, cancel := context.WithTimeout(ctx, aiProbeTimeout)
	defer cancel()

	req, err := http.NewRequestWithContext(
		probeCtx,
		http.MethodPost,
		s.cfg.AIEmbeddingsURL,
		bytes.NewReader([]byte(`{"input":["ping"]}`)),
	)
	if err == nil {
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+conventions.EmbeddingsAPIKey(s.cfg.AppKey))
		resp, doErr := s.httpClient.Do(req)
		if doErr == nil {
			defer resp.Body.Close()
			if resp.StatusCode >= 200 && resp.StatusCode < 300 {
				raw, readErr := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
				if readErr == nil {
					var body struct {
						Model string            `json:"model"`
						Data  []json.RawMessage `json:"data"`
					}
					if json.Unmarshal(raw, &body) == nil {
						latency := s.now().Sub(started).Milliseconds()
						if latency < 0 {
							latency = 0
						}
						probe.reachable = true
						probe.latencyMs = &latency
						if body.Model != "" {
							m := body.Model
							probe.model = &m
						}
						if len(body.Data) > 0 {
							first := bytes.TrimSpace(body.Data[0])
							if len(first) > 0 && first[0] == '[' {
								var vec []float64
								if json.Unmarshal(first, &vec) == nil {
									d := len(vec)
									probe.dims = &d
								}
							} else {
								var obj struct {
									Embedding []float64 `json:"embedding"`
								}
								if json.Unmarshal(first, &obj) == nil && obj.Embedding != nil {
									d := len(obj.Embedding)
									probe.dims = &d
								}
							}
						}
					}
				}
			}
		}
	}

	s.aiMu.Lock()
	s.aiCache = &aiProbeCache{probe: probe, exp: s.now().Add(aiProbeTTL)}
	s.aiMu.Unlock()
	return probe
}

// ParsePHPScalar decodes Laravel's PHP-serialized Redis scalar values.
func ParsePHPScalar(raw *string) *string {
	if raw == nil {
		return nil
	}
	if m := phpStringRe.FindStringSubmatch(*raw); len(m) == 2 {
		v := m[1]
		return &v
	}
	if m := phpIntRe.FindStringSubmatch(*raw); len(m) == 2 {
		v := m[1]
		return &v
	}
	v := *raw
	return &v
}

// ParseLockStartedAt extracts started_at from PHP-serialized lock payload.
func ParseLockStartedAt(raw *string) *string {
	if raw == nil || *raw == "" {
		return nil
	}
	if m := lockStartedRe.FindStringSubmatch(*raw); len(m) == 2 {
		v := m[1]
		return &v
	}
	return nil
}

func (s *Service) syncTaskRows(ctx context.Context) []SyncTaskRow {
	keys := make([]string, len(conventions.SyncCommands))
	for i, c := range conventions.SyncCommands {
		keys[i] = conventions.LockRedisKey(s.cfg.CacheKeyPrefix, c.Signature)
	}
	values, err := s.redis.MGet(ctx, keys...)
	if err != nil {
		rows := make([]SyncTaskRow, len(conventions.SyncCommands))
		for i, c := range conventions.SyncCommands {
			rows[i] = SyncTaskRow{Key: c.Key}
		}
		return rows
	}

	now := s.now()
	rows := make([]SyncTaskRow, len(conventions.SyncCommands))
	for i, c := range conventions.SyncCommands {
		var raw *string
		if i < len(values) {
			raw = values[i]
		}
		startedAt := ParseLockStartedAt(raw)
		if startedAt == nil {
			rows[i] = SyncTaskRow{Key: c.Key}
			continue
		}
		var ageSec int64
		if parsed, parseErr := parseLocalTimestamp(*startedAt, s.loc); parseErr == nil {
			diff := int64(math.Round(now.Sub(parsed).Seconds()))
			if diff > 0 {
				ageSec = diff
			}
		}
		rows[i] = SyncTaskRow{
			Key:       c.Key,
			Running:   true,
			StartedAt: startedAt,
			AgeSec:    &ageSec,
			Stuck:     ageSec > 600,
		}
	}
	return rows
}

func parseLocalTimestamp(ts string, loc *time.Location) (time.Time, error) {
	if loc == nil {
		loc = time.Local
	}
	norm := strings.Replace(ts, "T", " ", 1)
	if t, err := time.ParseInLocation("2006-01-02 15:04:05", norm, loc); err == nil {
		return t, nil
	}
	return time.Parse(time.RFC3339, ts)
}

func (s *Service) failureSummary(ctx context.Context) FailuresStatus {
	empty := FailuresStatus{
		Total:        0,
		ByType:       map[string]int64{},
		OldestAgeSec: nil,
		ETASec:       0,
	}

	tbl := conventions.FailuresTable(s.cfg.DBPrefix)
	var (
		byType     = map[string]int64{}
		total      int64
		oldestAge  *int64
		totalsErr  error
		oldestErr  error
		wg         sync.WaitGroup
	)

	wg.Add(2)
	go func() {
		defer wg.Done()
		rows, err := s.mariadb.QueryContext(ctx, fmt.Sprintf("SELECT data_type, COUNT(*) AS c FROM %s GROUP BY data_type", tbl))
		if err != nil {
			totalsErr = err
			return
		}
		defer rows.Close()
		for rows.Next() {
			var dt sql.RawBytes
			var c sql.RawBytes
			if err := rows.Scan(&dt, &c); err != nil {
				totalsErr = err
				return
			}
			n, _ := strconv.ParseInt(string(c), 10, 64)
			byType[string(dt)] = n
			total += n
		}
		totalsErr = rows.Err()
	}()
	go func() {
		defer wg.Done()
		rows, err := s.mariadb.QueryContext(ctx, fmt.Sprintf("SELECT TIMESTAMPDIFF(SECOND, MIN(created_at), NOW()) AS age FROM %s", tbl))
		if err != nil {
			oldestErr = err
			return
		}
		defer rows.Close()
		if rows.Next() {
			var age sql.RawBytes
			if err := rows.Scan(&age); err != nil {
				oldestErr = err
				return
			}
			if age != nil {
				if n, convErr := strconv.ParseInt(string(age), 10, 64); convErr == nil {
					oldestAge = &n
				}
			}
		}
		oldestErr = rows.Err()
	}()
	wg.Wait()

	if totalsErr != nil || oldestErr != nil {
		return empty
	}

	etaSec := int64(math.Ceil(float64(total)/float64(conventions.RetryBatchSize))) * conventions.RetryIntervalSec
	return FailuresStatus{
		Total:        total,
		ByType:       byType,
		OldestAgeSec: oldestAge,
		ETASec:       etaSec,
	}
}

func (s *Service) querySourceCount(ctx context.Context, dt conventions.DataType) (count int64, maxID int64, err error) {
	rows, err := s.mariadb.QueryContext(ctx, conventions.SourceCountSQL(s.cfg.DBPrefix, dt))
	if err != nil {
		return 0, 0, err
	}
	defer rows.Close()
	if rows.Next() {
		var cRaw, maxRaw sql.RawBytes
		if err := rows.Scan(&cRaw, &maxRaw); err != nil {
			return 0, 0, err
		}
		count, _ = strconv.ParseInt(string(cRaw), 10, 64)
		maxID, _ = strconv.ParseInt(string(maxRaw), 10, 64)
	}
	return count, maxID, rows.Err()
}

type perTypeResult struct {
	dt      conventions.DataType
	indexed int64
	source  int64
	maxID   int64
	disk    int64
	err     error
}

// GetStatus gathers all dashboard telemetry concurrently.
func (s *Service) GetStatus(ctx context.Context) (*DashboardStatus, error) {
	var (
		engOnline   bool
		engInfo     engine.Info
		kv          map[string]string
		probe       aiProbe
		cachedModel *string
		checkRaw    *string
		syncTasks   []SyncTaskRow
		failures    FailuresStatus
		tables      map[string]bool
		perType     = make([]perTypeResult, len(conventions.DataTypes))
		wg          sync.WaitGroup
	)

	wg.Add(8 + len(conventions.DataTypes))

	go func() {
		defer wg.Done()
		if info, err := s.engine.Info(ctx); err == nil {
			engOnline = true
			engInfo = info
		}
	}()
	go func() {
		defer wg.Done()
		if m, err := s.engine.KVGetAll(ctx); err == nil {
			kv = m
		} else {
			kv = map[string]string{}
		}
	}()
	go func() {
		defer wg.Done()
		probe = s.probeAI(ctx)
	}()
	go func() {
		defer wg.Done()
		if v, ok, err := s.redis.Get(ctx, conventions.ModelRedisKey(s.cfg.CacheKeyPrefix)); err == nil && ok {
			cachedModel = &v
		}
	}()
	go func() {
		defer wg.Done()
		if v, ok, err := s.redis.Get(ctx, conventions.CheckTimeRedisKey(s.cfg.CacheKeyPrefix)); err == nil && ok {
			checkRaw = &v
		}
	}()
	go func() {
		defer wg.Done()
		syncTasks = s.syncTaskRows(ctx)
	}()
	go func() {
		defer wg.Done()
		failures = s.failureSummary(ctx)
	}()
	go func() {
		defer wg.Done()
		if t, err := s.engine.Tables(ctx); err == nil {
			tables = t
		}
	}()

	for i, dt := range conventions.DataTypes {
		idx := i
		dataType := dt
		go func() {
			defer wg.Done()
			var (
				indexed int64
				srcCnt  int64
				maxID   int64
				srcErr  error
				disk    int64
				subWG   sync.WaitGroup
			)
			subWG.Add(3)
			go func() {
				defer subWG.Done()
				indexed = s.engine.TableCount(ctx, dataType)
			}()
			go func() {
				defer subWG.Done()
				srcCnt, maxID, srcErr = s.querySourceCount(ctx, dataType)
			}()
			go func() {
				defer subWG.Done()
				disk = s.engine.TableDiskBytes(ctx, dataType)
			}()
			subWG.Wait()
			perType[idx] = perTypeResult{
				dt:      dataType,
				indexed: indexed,
				source:  srcCnt,
				maxID:   maxID,
				disk:    disk,
				err:     srcErr,
			}
		}()
	}

	wg.Wait()

	for _, pt := range perType {
		if pt.err != nil {
			return nil, pt.err
		}
	}

	sampleCounts := make(map[conventions.DataType]int64, len(perType))
	var totalDisk, totalIndexed int64
	for _, pt := range perType {
		sampleCounts[pt.dt] = pt.indexed
		totalDisk += pt.disk
		if pt.indexed > 0 {
			totalIndexed += pt.indexed
		}
	}
	snap := s.recordAndSnapshot(sampleCounts)

	coverage := make([]CoverageRow, len(perType))
	for i, pt := range perType {
		pointer, _ := strconv.ParseInt(kv[conventions.KVPointerKeys[pt.dt]], 10, 64)
		unavailable := pt.indexed < 0
		var unavailableState string
		if tables == nil {
			unavailableState = "offline"
		} else if tables[conventions.VectorTables[pt.dt]] {
			unavailableState = "unloaded"
		} else {
			unavailableState = "missing"
		}

		gap := pt.maxID - pointer
		if gap < 0 {
			gap = 0
		}
		syncing := gap > 200
		rate := calcRatePerMin(snap, pt.dt, false)
		nonNegIndexed := pt.indexed
		if nonNegIndexed < 0 {
			nonNegIndexed = 0
		}
		remaining := pt.source - nonNegIndexed
		if remaining < 0 {
			remaining = 0
		}

		percent := 100
		if pt.source > 0 {
			percent = int(math.Round(float64(nonNegIndexed) / float64(pt.source) * 100.0))
			if percent > 100 {
				percent = 100
			}
		}

		state := "synced"
		if unavailable {
			state = unavailableState
		} else if syncing {
			state = "syncing"
		}

		var etaMinutes *int64
		if syncing && rate != nil && *rate > 0 {
			v := int64(math.Round(float64(remaining) / float64(*rate)))
			etaMinutes = &v
		}

		coverage[i] = CoverageRow{
			Type:       pt.dt,
			Source:     pt.source,
			Indexed:    nonNegIndexed,
			Pointer:    pointer,
			MaxID:      pt.maxID,
			Percent:    percent,
			State:      state,
			RatePerMin: rate,
			ETAMinutes: etaMinutes,
		}
	}

	var checkTime int64
	if checkRaw != nil {
		digits := nonDigitRe.ReplaceAllString(*checkRaw, "")
		if digits != "" {
			checkTime, _ = strconv.ParseInt(digits, 10, 64)
		}
	}
	nowTime := s.now()
	var lastRunAgoSec *int64
	if checkTime > 0 {
		ago := int64(math.Round(float64(nowTime.UnixMilli())/1000.0 - float64(checkTime)))
		if ago < 0 {
			ago = 0
		}
		lastRunAgoSec = &ago
	}

	var storedModel *string
	if sm := kv[conventions.KVModelKey]; sm != "" {
		storedModel = &sm
	}

	history := make([]HistoryPoint, len(snap))
	for i, sp := range snap {
		var sum int64
		for _, t := range conventions.DataTypes {
			if sp.counts[t] > 0 {
				sum += sp.counts[t]
			}
		}
		history[i] = HistoryPoint{T: sp.t, Total: sum}
	}

	return &DashboardStatus{
		Now: nowTime.UnixMilli(),
		Engine: EngineStatus{
			Online:    engOnline,
			Version:   engInfo.Version,
			UptimeSec: engInfo.UptimeSec,
			DiskBytes: totalDisk,
		},
		VectorService: VectorServiceStatus{
			Reachable:    probe.reachable,
			LatencyMs:    probe.latencyMs,
			Model:        probe.model,
			Dims:         probe.dims,
			CachedModel:  ParsePHPScalar(cachedModel),
			StoredModel:  storedModel,
			SchemaMarker: kv[conventions.KVSchemaKey] != "",
		},
		Totals: TotalsStatus{
			Indexed:    totalIndexed,
			RatePerMin: calcRatePerMin(snap, "", true),
			History:    history,
		},
		Coverage:  coverage,
		SyncTasks: syncTasks,
		Cron: CronStatus{
			LastRunAgoSec: lastRunAgoSec,
			Healthy:       lastRunAgoSec != nil && *lastRunAgoSec < 360,
		},
		Failures: failures,
	}, nil
}
