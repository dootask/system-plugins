package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sync"
	"time"

	"dootask/search-dashboard/internal/config"
	"github.com/go-sql-driver/mysql"
	"github.com/redis/go-redis/v9"
)

// Rows mirrors the minimal subset of *sql.Rows needed by queries.
type Rows interface {
	Columns() ([]string, error)
	Next() bool
	Scan(dest ...any) error
	Err() error
	Close() error
}

// Result mirrors the minimal subset of sql.Result needed by DML queries.
type Result interface {
	RowsAffected() (int64, error)
}

// SQLClient abstracts *sql.DB for clean testing and lazy pool sharing.
type SQLClient interface {
	QueryContext(ctx context.Context, query string, args ...any) (Rows, error)
	ExecContext(ctx context.Context, query string, args ...any) (Result, error)
}

// RedisClient abstracts the small Redis command subset used by the dashboard.
type RedisClient interface {
	Get(ctx context.Context, key string) (val string, ok bool, err error)
	MGet(ctx context.Context, keys ...string) ([]*string, error)
	Del(ctx context.Context, keys ...string) (int64, error)
}

type sqlAdapter struct {
	open func() (*sql.DB, error)
}

func (a *sqlAdapter) QueryContext(ctx context.Context, query string, args ...any) (Rows, error) {
	conn, err := a.open()
	if err != nil {
		return nil, err
	}
	return conn.QueryContext(ctx, query, args...)
}

func (a *sqlAdapter) ExecContext(ctx context.Context, query string, args ...any) (Result, error) {
	conn, err := a.open()
	if err != nil {
		return nil, err
	}
	return conn.ExecContext(ctx, query, args...)
}

type redisAdapter struct {
	open func() *redis.Client
}

func (a *redisAdapter) Get(ctx context.Context, key string) (string, bool, error) {
	val, err := a.open().Get(ctx, key).Result()
	if errors.Is(err, redis.Nil) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return val, true, nil
}

func (a *redisAdapter) MGet(ctx context.Context, keys ...string) ([]*string, error) {
	raw, err := a.open().MGet(ctx, keys...).Result()
	if err != nil {
		return nil, err
	}
	out := make([]*string, len(raw))
	for i, item := range raw {
		if item == nil {
			continue
		}
		switch v := item.(type) {
		case string:
			s := v
			out[i] = &s
		case []byte:
			s := string(v)
			out[i] = &s
		default:
			s := fmt.Sprint(v)
			out[i] = &s
		}
	}
	return out, nil
}

func (a *redisAdapter) Del(ctx context.Context, keys ...string) (int64, error) {
	return a.open().Del(ctx, keys...).Result()
}

// Pool manages lazy singleton connections to Manticore, MariaDB, and Redis.
type Pool struct {
	cfg *config.Config

	mu          sync.Mutex
	manticoreDB *sql.DB
	mariaDB     *sql.DB
	redisClient *redis.Client
}

// NewPool creates a lazy connection manager; no network I/O happens on construction.
func NewPool(cfg *config.Config) *Pool {
	return &Pool{cfg: cfg}
}

// ManticoreDSN builds the MySQL protocol DSN for Manticore Search.
// Critical flags:
//   - empty DBName: omits CLIENT_CONNECT_WITH_DB (otherwise Manticore rejects with "no such database")
//   - InterpolateParams: uses text COM_QUERY instead of binary prepared statements
//   - TLSConfig="false": avoids Manticore TLS handshake mismatch (--ssl-mode=DISABLED)
func ManticoreDSN(cfg *config.Config) string {
	mc := mysql.NewConfig()
	mc.User = "root"
	mc.Net = "tcp"
	mc.Addr = fmt.Sprintf("%s:%d", cfg.SearchHost, cfg.SearchPort)
	mc.DBName = ""
	mc.InterpolateParams = true
	mc.TLSConfig = "false"
	mc.Timeout = 5 * time.Second
	mc.ReadTimeout = 30 * time.Second
	mc.WriteTimeout = 10 * time.Second
	return mc.FormatDSN()
}

// MariaDBDSN builds the DSN for DooTask's MariaDB main database.
func MariaDBDSN(cfg *config.Config) string {
	mc := mysql.NewConfig()
	mc.User = cfg.DBUsername
	mc.Passwd = cfg.DBPassword
	mc.Net = "tcp"
	mc.Addr = fmt.Sprintf("%s:%d", cfg.DBHost, cfg.DBPort)
	mc.DBName = cfg.DBDatabase
	mc.Params = map[string]string{"charset": "utf8mb4"}
	mc.ParseTime = true
	mc.Loc = time.Local
	mc.Timeout = 5 * time.Second
	mc.ReadTimeout = 30 * time.Second
	mc.WriteTimeout = 10 * time.Second
	return mc.FormatDSN()
}

func (p *Pool) openManticore() (*sql.DB, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.manticoreDB != nil {
		return p.manticoreDB, nil
	}
	conn, err := sql.Open("mysql", ManticoreDSN(p.cfg))
	if err != nil {
		return nil, err
	}
	conn.SetMaxOpenConns(4)
	conn.SetMaxIdleConns(4)
	conn.SetConnMaxLifetime(5 * time.Minute)
	p.manticoreDB = conn
	return conn, nil
}

func (p *Pool) openMariaDB() (*sql.DB, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.mariaDB != nil {
		return p.mariaDB, nil
	}
	conn, err := sql.Open("mysql", MariaDBDSN(p.cfg))
	if err != nil {
		return nil, err
	}
	conn.SetMaxOpenConns(4)
	conn.SetMaxIdleConns(4)
	conn.SetConnMaxLifetime(5 * time.Minute)
	p.mariaDB = conn
	return conn, nil
}

func (p *Pool) openRedis() *redis.Client {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.redisClient != nil {
		return p.redisClient
	}
	p.redisClient = redis.NewClient(&redis.Options{
		Addr:         fmt.Sprintf("%s:%d", p.cfg.RedisHost, p.cfg.RedisPort),
		Password:     p.cfg.RedisPassword,
		DB:           p.cfg.RedisCacheDB,
		MaxRetries:   2,
		PoolSize:     4,
		DialTimeout:  5 * time.Second,
		ReadTimeout:  5 * time.Second,
		WriteTimeout: 5 * time.Second,
	})
	return p.redisClient
}

func (p *Pool) Manticore() SQLClient {
	return &sqlAdapter{open: p.openManticore}
}

func (p *Pool) MariaDB() SQLClient {
	return &sqlAdapter{open: p.openMariaDB}
}

func (p *Pool) Redis() RedisClient {
	return &redisAdapter{open: p.openRedis}
}

// Close closes any opened database/Redis pools cleanly.
func (p *Pool) Close() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	var errs []error
	if p.manticoreDB != nil {
		if err := p.manticoreDB.Close(); err != nil {
			errs = append(errs, err)
		}
		p.manticoreDB = nil
	}
	if p.mariaDB != nil {
		if err := p.mariaDB.Close(); err != nil {
			errs = append(errs, err)
		}
		p.mariaDB = nil
	}
	if p.redisClient != nil {
		if err := p.redisClient.Close(); err != nil {
			errs = append(errs, err)
		}
		p.redisClient = nil
	}
	return errors.Join(errs...)
}
