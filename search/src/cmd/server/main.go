package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"dootask/search-dashboard/internal/api"
	"dootask/search-dashboard/internal/auth"
	"dootask/search-dashboard/internal/badge"
	"dootask/search-dashboard/internal/config"
	"dootask/search-dashboard/internal/db"
	"dootask/search-dashboard/internal/dootask"
	"dootask/search-dashboard/internal/engine"
	"dootask/search-dashboard/internal/static"
	"dootask/search-dashboard/internal/status"
)

func main() {
	healthcheck := flag.Bool("healthcheck", false, "probe local /api/ping and exit")
	flag.Parse()

	cfg := config.Load()

	if *healthcheck {
		os.Exit(runHealthcheck(cfg))
	}

	pool := db.NewPool(cfg)
	defer func() {
		if err := pool.Close(); err != nil {
			log.Printf("[search-dashboard] close pool error: %v", err)
		}
	}()

	dtClient := dootask.NewClient(cfg.DooTaskServer, cfg.AppID, cfg.AppSecret, nil)
	authenticator := auth.NewAuthenticator(dtClient)
	eng := engine.New(pool.Manticore())
	statusSvc := status.NewService(cfg, eng, pool.MariaDB(), pool.Redis(), nil)
	apiHandler := api.NewHandler(cfg, authenticator, statusSvc, eng, pool.MariaDB(), pool.Redis())
	staticHandler := static.NewHandler(os.DirFS(cfg.StaticDir), cfg.BasePath)

	root := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if api.IsAPIPath(r.URL.Path, cfg.BasePath) {
			apiHandler.ServeHTTP(w, r)
			return
		}
		staticHandler.ServeHTTP(w, r)
	})

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	// 每 5 分钟巡检健康状态并更新管理员菜单红点（对应原 Nitro scheduledTasks: */5 * * * *）
	badgeChecker := badge.NewChecker(statusSvc, pool.MariaDB(), dtClient, cfg.DBPrefix)
	badgeChecker.StartScheduler(ctx, 5*time.Minute)

	srv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           root,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			log.Printf("[search-dashboard] shutdown error: %v", err)
		}
	}()

	log.Printf("[search-dashboard] listening on :%s (base=%s, version=%s)", cfg.Port, cfg.BasePath, cfg.PluginVersion)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatalf("[search-dashboard] listen error: %v", err)
	}
}

func runHealthcheck(cfg *config.Config) int {
	client := &http.Client{Timeout: 3 * time.Second}
	url := fmt.Sprintf("http://127.0.0.1:%s%s/api/ping", cfg.Port, cfg.BasePath)
	resp, err := client.Get(url)
	if err != nil {
		return 1
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 1
	}
	return 0
}
