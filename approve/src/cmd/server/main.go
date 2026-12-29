package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"dootask-approve/internal/api"
	"dootask-approve/internal/auth"
	"dootask-approve/internal/config"
	"dootask-approve/internal/db"
	"dootask-approve/internal/dootask"
	"dootask-approve/internal/migrate"
	"dootask-approve/internal/seed"
	"dootask-approve/internal/static"
)

func main() {
	healthcheck := flag.Bool("healthcheck", false, "run HTTP healthcheck against local server and exit")
	flag.Parse()

	cfg := config.Load()

	if *healthcheck {
		os.Exit(runHealthcheck(cfg.Port))
	}

	dbMgr, err := db.Open(cfg.DBFilePath())
	if err != nil {
		log.Fatalf("[approve] failed to open database: %v", err)
	}
	defer func() { _ = dbMgr.Close() }()

	dtClient := dootask.NewClient(cfg.DooTaskServer, nil)
	authenticator := auth.New(dtClient, cfg.AdminUserIDs)
	apiHandler := api.NewHandler(cfg, dbMgr, authenticator, dtClient)
	staticHandler := static.NewHandler(os.DirFS(cfg.StaticDir), "/apps/approve")

	// First-boot hook: run idempotent legacy MySQL migration first, then seed built-in templates
	// if the database is completely empty, then sync all active pending approval badges to host.
	go func() {
		migrate.EnsureMigrated(dbMgr.DB(), cfg)
		if res, err := seed.EnsureBuiltinSeeded(dbMgr.DB()); err != nil {
			log.Printf("[approve] builtin seed failed: %v", err)
		} else if !res.Skipped {
			log.Printf("[approve] seeded %d built-in templates", len(res.Created))
		}
		apiHandler.SyncAllBadgesAsync()
	}()

	root := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/ping" ||
			r.URL.Path == "/apps/approve/api" ||
			strings.HasPrefix(r.URL.Path, "/apps/approve/api/") {
			apiHandler.ServeHTTP(w, r)
			return
		}
		staticHandler.ServeHTTP(w, r)
	})

	srv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           root,
		ReadHeaderTimeout: 15 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		log.Printf("[approve] listening on :%s (version=%s, dataDir=%s, staticDir=%s)", cfg.Port, cfg.Version, cfg.DataDir, cfg.StaticDir)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			errCh <- err
		}
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)

	select {
	case sig := <-sigCh:
		log.Printf("[approve] received %s, shutting down...", sig)
	case err := <-errCh:
		log.Fatalf("[approve] server error: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Shutdown(ctx); err != nil {
		log.Printf("[approve] shutdown error: %v", err)
	}
}

func runHealthcheck(port string) int {
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Get(fmt.Sprintf("http://127.0.0.1:%s/apps/approve/api/ping", port))
	if err != nil {
		fmt.Fprintf(os.Stderr, "healthcheck failed: %v\n", err)
		return 1
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		fmt.Fprintf(os.Stderr, "healthcheck status: %d\n", resp.StatusCode)
		return 1
	}
	return 0
}
