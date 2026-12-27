package config

import (
	"os"
	"strconv"
	"strings"
)

// Config holds all runtime settings parsed from environment variables.
type Config struct {
	Port          string
	PluginVersion string
	DooTaskServer string

	CacheKeyPrefix string

	SearchHost string
	SearchPort int

	DBHost     string
	DBPort     int
	DBDatabase string
	DBUsername string
	DBPassword string
	DBPrefix   string

	RedisHost     string
	RedisPort     int
	RedisPassword string
	RedisCacheDB  int

	AIEmbeddingsURL string
	AppKey          string
	AppID           string
	AppSecret       string

	StaticDir string
	BasePath  string
}

// Load reads configuration from process environment variables with exact defaults
// matching the previous Node.js implementation.
func Load() *Config {
	redisPwd := os.Getenv("REDIS_PASSWORD")
	// 主程序 .env 里 REDIS_PASSWORD=null 是字面量，按无密码处理
	if redisPwd == "null" {
		redisPwd = ""
	}

	version := os.Getenv("SEARCH_PLUGIN_VERSION")
	if _, ok := os.LookupEnv("SEARCH_PLUGIN_VERSION"); !ok {
		version = "dev"
	}

	basePath := envOr("BASE_PATH", "/apps/search")
	if basePath != "/" {
		basePath = "/" + strings.Trim(basePath, "/")
	}

	return &Config{
		Port:          envOr("PORT", "3000"),
		PluginVersion: version,
		DooTaskServer: strings.TrimRight(envOr("DOOTASK_SERVER", "http://nginx"), "/"),

		CacheKeyPrefix: envOr("CACHE_KEY_PREFIX", "dootask_database_dootask_cache"),

		SearchHost: envOr("SEARCH_HOST", "search"),
		SearchPort: envInt("SEARCH_PORT", 9306),

		DBHost:     os.Getenv("DB_HOST"),
		DBPort:     envInt("DB_PORT", 3306),
		DBDatabase: os.Getenv("DB_DATABASE"),
		DBUsername: os.Getenv("DB_USERNAME"),
		DBPassword: os.Getenv("DB_PASSWORD"),
		DBPrefix:   os.Getenv("DB_PREFIX"),

		RedisHost:     envOr("REDIS_HOST", "redis"),
		RedisPort:     envInt("REDIS_PORT", 6379),
		RedisPassword: redisPwd,
		RedisCacheDB:  envInt("REDIS_CACHE_DB", 1),

		AIEmbeddingsURL: envOr("AI_EMBEDDINGS_URL", "http://ai:5001/embeddings"),
		AppKey:          os.Getenv("APP_KEY"),
		AppID:           os.Getenv("APP_ID"),
		AppSecret:       os.Getenv("APP_SECRET"),

		StaticDir: envOr("STATIC_DIR", "./dist"),
		BasePath:  basePath,
	}
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func envInt(key string, fallback int) int {
	v := os.Getenv(key)
	if v == "" {
		return fallback
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return fallback
	}
	return n
}
