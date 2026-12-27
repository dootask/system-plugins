package badge

import (
	"context"
	"database/sql"
	"fmt"
	"log"
	"strconv"
	"strings"
	"sync"
	"time"

	"dootask/search-dashboard/internal/conventions"
	"dootask/search-dashboard/internal/db"
	"dootask/search-dashboard/internal/dootask"
	"dootask/search-dashboard/internal/status"
)

const MenuKey = "status"

// StatusProvider supplies the current dashboard status.
type StatusProvider interface {
	GetStatus(ctx context.Context) (*status.DashboardStatus, error)
}

// BadgePusher pushes or clears app menu badges in DooTask.
type BadgePusher interface {
	SetAppBadge(ctx context.Context, userIDs []int64, opts dootask.BadgeOptions) error
}

// Result reports the outcome of one health check cycle.
type Result struct {
	Issues []string
	Pushed bool
}

// HealthIssues evaluates dashboard status for administrator-actionable issues.
func HealthIssues(st *status.DashboardStatus) []string {
	issues := make([]string, 0)
	if !st.Engine.Online {
		issues = append(issues, "engine_offline")
	}
	for _, c := range st.Coverage {
		if c.State == "unloaded" {
			issues = append(issues, "table_unloaded")
			break
		}
	}
	if !st.VectorService.Reachable {
		issues = append(issues, "ai_unreachable")
	}
	for _, t := range st.SyncTasks {
		if t.Stuck {
			issues = append(issues, "lock_stuck")
			break
		}
	}
	if !st.Cron.Healthy {
		issues = append(issues, "cron_stale")
	}
	if st.Failures.Total > 0 && st.Failures.OldestAgeSec != nil && *st.Failures.OldestAgeSec > 1800 {
		issues = append(issues, "failures_piling")
	}
	return issues
}

// Checker runs periodic health checks and updates admin menu badges.
type Checker struct {
	status   StatusProvider
	mariadb  db.SQLClient
	pusher   BadgePusher
	dbPrefix string

	mu            sync.Mutex
	lastUnhealthy *bool
}

// NewChecker constructs a badge Checker.
func NewChecker(statusSvc StatusProvider, mariadb db.SQLClient, pusher BadgePusher, dbPrefix string) *Checker {
	return &Checker{
		status:   statusSvc,
		mariadb:  mariadb,
		pusher:   pusher,
		dbPrefix: dbPrefix,
	}
}

// Run executes one badge-check cycle.
func (c *Checker) Run(ctx context.Context) (Result, error) {
	st, err := c.status.GetStatus(ctx)
	if err != nil {
		return Result{}, err
	}
	issues := HealthIssues(st)
	unhealthy := len(issues) > 0

	c.mu.Lock()
	prevUnhealthy := c.lastUnhealthy != nil && *c.lastUnhealthy
	shouldPush := unhealthy || prevUnhealthy
	if !shouldPush {
		u := unhealthy
		c.lastUnhealthy = &u
		c.mu.Unlock()
		return Result{Issues: issues, Pushed: false}, nil
	}
	c.mu.Unlock()

	rows, err := c.mariadb.QueryContext(
		ctx,
		fmt.Sprintf(
			"SELECT userid FROM %s WHERE identity LIKE '%%,admin,%%' AND bot = 0 AND disable_at IS NULL LIMIT 100",
			conventions.UsersTable(c.dbPrefix),
		),
	)
	if err != nil {
		log.Printf("[search-dashboard] badge push failed: %v", err)
		return Result{Issues: issues, Pushed: false}, nil
	}
	defer rows.Close()

	ids := make([]int64, 0)
	for rows.Next() {
		var raw sql.RawBytes
		if scanErr := rows.Scan(&raw); scanErr != nil {
			log.Printf("[search-dashboard] badge push failed: %v", scanErr)
			return Result{Issues: issues, Pushed: false}, nil
		}
		if id, convErr := strconv.ParseInt(string(raw), 10, 64); convErr == nil && id > 0 {
			ids = append(ids, id)
		}
	}
	if err := rows.Err(); err != nil {
		log.Printf("[search-dashboard] badge push failed: %v", err)
		return Result{Issues: issues, Pushed: false}, nil
	}

	if len(ids) > 0 {
		opts := dootask.BadgeOptions{Count: 0, Dot: false, MenuKey: MenuKey}
		if unhealthy {
			opts = dootask.BadgeOptions{Dot: true, MenuKey: MenuKey}
		}
		if err := c.pusher.SetAppBadge(ctx, ids, opts); err != nil {
			log.Printf("[search-dashboard] badge push failed: %v", err)
			return Result{Issues: issues, Pushed: false}, nil
		}
	}

	c.mu.Lock()
	u := unhealthy
	c.lastUnhealthy = &u
	c.mu.Unlock()

	if len(issues) > 0 {
		log.Printf("[search-dashboard] badge-check issues: %s", strings.Join(issues, ","))
	}
	return Result{Issues: issues, Pushed: true}, nil
}

// StartScheduler runs Run() every interval until ctx is cancelled (matching */5 * * * *).
func (c *Checker) StartScheduler(ctx context.Context, interval time.Duration) {
	if interval <= 0 {
		interval = 5 * time.Minute
	}
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				runCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
				if _, err := c.Run(runCtx); err != nil {
					log.Printf("[search-dashboard] badge-check error: %v", err)
				}
				cancel()
			}
		}
	}()
}
