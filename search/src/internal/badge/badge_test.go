package badge

import (
	"context"
	"database/sql"
	"errors"
	"testing"

	"dootask/search-dashboard/internal/db"
	"dootask/search-dashboard/internal/dootask"
	"dootask/search-dashboard/internal/status"
)

type stubStatus struct {
	st *status.DashboardStatus
}

func (s *stubStatus) GetStatus(context.Context) (*status.DashboardStatus, error) {
	return s.st, nil
}

type stubPusher struct {
	calls []struct {
		ids  []int64
		opts dootask.BadgeOptions
	}
}

func (p *stubPusher) SetAppBadge(_ context.Context, ids []int64, opts dootask.BadgeOptions) error {
	p.calls = append(p.calls, struct {
		ids  []int64
		opts dootask.BadgeOptions
	}{ids: ids, opts: opts})
	return nil
}

type adminRows struct {
	ids []string
	idx int
}

func (r *adminRows) Columns() ([]string, error) { return []string{"userid"}, nil }
func (r *adminRows) Next() bool {
	if r.idx >= len(r.ids) {
		return false
	}
	r.idx++
	return true
}
func (r *adminRows) Scan(dest ...any) error {
	*(dest[0].(*sql.RawBytes)) = sql.RawBytes(r.ids[r.idx-1])
	return nil
}
func (r *adminRows) Err() error   { return nil }
func (r *adminRows) Close() error { return nil }

type stubDB struct{}

func (stubDB) QueryContext(context.Context, string, ...any) (db.Rows, error) {
	return &adminRows{ids: []string{"1", "9"}}, nil
}
func (stubDB) ExecContext(context.Context, string, ...any) (db.Result, error) {
	return nil, errors.New("unused")
}

func healthyStatus() *status.DashboardStatus {
	ago := int64(30)
	return &status.DashboardStatus{
		Engine:        status.EngineStatus{Online: true},
		VectorService: status.VectorServiceStatus{Reachable: true},
		Coverage:      []status.CoverageRow{{State: "synced"}},
		SyncTasks:     []status.SyncTaskRow{{Stuck: false}},
		Cron:          status.CronStatus{LastRunAgoSec: &ago, Healthy: true},
		Failures:      status.FailuresStatus{Total: 0},
	}
}

func TestBadgeStateTransitions(t *testing.T) {
	stProvider := &stubStatus{st: healthyStatus()}
	pusher := &stubPusher{}
	checker := NewChecker(stProvider, stubDB{}, pusher, "dt_")

	// 1. Healthy initially -> no push
	res, err := checker.Run(context.Background())
	if err != nil || len(res.Issues) != 0 || res.Pushed || len(pusher.calls) != 0 {
		t.Fatalf("healthy initial: res=%+v calls=%d err=%v", res, len(pusher.calls), err)
	}

	// 2. Unhealthy -> pushes dot=true
	unhealthy := healthyStatus()
	unhealthy.Engine.Online = false
	age := int64(2000)
	unhealthy.Failures = status.FailuresStatus{Total: 5, OldestAgeSec: &age}
	stProvider.st = unhealthy

	res, err = checker.Run(context.Background())
	if err != nil || !res.Pushed || len(res.Issues) != 2 || len(pusher.calls) != 1 || !pusher.calls[0].opts.Dot {
		t.Fatalf("unhealthy push failed: res=%+v calls=%+v err=%v", res, pusher.calls, err)
	}

	// 3. Still unhealthy -> pushes again
	res, _ = checker.Run(context.Background())
	if !res.Pushed || len(pusher.calls) != 2 {
		t.Fatalf("expected repeated push while unhealthy, calls=%d", len(pusher.calls))
	}

	// 4. Recovers -> clears badge once (dot=false, count=0)
	stProvider.st = healthyStatus()
	res, _ = checker.Run(context.Background())
	if !res.Pushed || len(pusher.calls) != 3 || pusher.calls[2].opts.Dot || pusher.calls[2].opts.Count != 0 {
		t.Fatalf("expected clear push on recovery, calls=%+v", pusher.calls)
	}

	// 5. Still healthy -> no further push
	res, _ = checker.Run(context.Background())
	if res.Pushed || len(pusher.calls) != 3 {
		t.Fatalf("expected no push once recovered, calls=%d", len(pusher.calls))
	}
}
