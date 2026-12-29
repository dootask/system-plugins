package config

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// Config holds runtime configuration loaded from environment variables,
// preserving 100% compatibility with the original Node.js/Nitro deployment.
type Config struct {
	Port          string
	DataDir       string
	UploadDir     string
	StaticDir     string
	Version       string
	DooTaskServer string
	AppID         string
	AppSecret     string
	AdminUserIDs  []int64
	MaxUploadMB   int64

	// Legacy MySQL connection (read-only migration)
	DBHost     string
	DBPort     int
	DBDatabase string
	DBUsername string
	DBPassword string
	DBPrefix   string
}

// Load reads environment variables with exact defaults matching the legacy app.
func Load() Config {
	cwd, _ := os.Getwd()
	dataDir := strings.TrimSpace(os.Getenv("APPROVE_DATA_DIR"))
	if dataDir == "" {
		dataDir = filepath.Join(cwd, "data")
	}

	uploadDir := strings.TrimSpace(os.Getenv("APPROVE_UPLOAD_DIR"))
	if uploadDir == "" {
		uploadDir = filepath.Join(dataDir, "uploads")
	}

	staticDir := strings.TrimSpace(os.Getenv("STATIC_DIR"))
	if staticDir == "" {
		staticDir = filepath.Join(cwd, "dist")
	}

	port := strings.TrimSpace(os.Getenv("PORT"))
	if port == "" {
		port = "3000"
	}

	version := strings.TrimSpace(os.Getenv("APPROVE_VERSION"))
	if version == "" {
		version = "dev"
	}

	server := strings.TrimSpace(os.Getenv("DOOTASK_SERVER"))
	if server == "" {
		server = "http://nginx"
	}

	appID := strings.TrimSpace(os.Getenv("DOOTASK_APP_ID"))
	if appID == "" {
		appID = strings.TrimSpace(os.Getenv("APP_ID"))
	}
	if appID == "" {
		appID = "approve"
	}
	appSecret := strings.TrimSpace(os.Getenv("APP_SECRET"))

	dbPort := 3306
	if raw := strings.TrimSpace(os.Getenv("DB_PORT")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			dbPort = n
		}
	}

	return Config{
		Port:          port,
		DataDir:       dataDir,
		UploadDir:     uploadDir,
		StaticDir:     staticDir,
		Version:       version,
		DooTaskServer: server,
		AppID:         appID,
		AppSecret:     appSecret,
		AdminUserIDs:  ParseAdminIDs(os.Getenv("APPROVE_ADMIN_USER_IDS")),
		MaxUploadMB:   ParseMaxUploadMB(os.Getenv("APPROVE_MAX_UPLOAD_MB")),
		DBHost:        os.Getenv("DB_HOST"),
		DBPort:        dbPort,
		DBDatabase:    os.Getenv("DB_DATABASE"),
		DBUsername:    os.Getenv("DB_USERNAME"),
		DBPassword:    os.Getenv("DB_PASSWORD"),
		DBPrefix:      os.Getenv("DB_PREFIX"),
	}
}

// ParseAdminIDs parses comma-separated integer user IDs.
func ParseAdminIDs(raw string) []int64 {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]int64, 0, len(parts))
	for _, p := range parts {
		s := strings.TrimSpace(p)
		if s == "" {
			continue
		}
		if n, err := strconv.ParseInt(s, 10, 64); err == nil {
			out = append(out, n)
		}
	}
	return out
}

// ParseMaxUploadMB validates integer in [1, 200], defaulting to 10 MB.
func ParseMaxUploadMB(raw string) int64 {
	s := strings.TrimSpace(raw)
	if s == "" {
		return 10
	}
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil || n < 1 || n > 200 {
		return 10
	}
	return n
}

// MaxUploadBytes returns the maximum upload size in bytes.
func (c Config) MaxUploadBytes() int64 {
	mb := c.MaxUploadMB
	if mb < 1 || mb > 200 {
		mb = 10
	}
	return mb * 1024 * 1024
}

// DBFilePath returns the SQLite database file path.
func (c Config) DBFilePath() string {
	return filepath.Join(c.DataDir, "approve.db")
}

// BackupDir returns the backup directory path.
func (c Config) BackupDir() string {
	return filepath.Join(c.DataDir, "backups")
}

// HasLegacyMySQL returns true when legacy MySQL env vars are configured.
func (c Config) HasLegacyMySQL() bool {
	return c.DBHost != "" && c.DBDatabase != "" && c.DBUsername != ""
}
