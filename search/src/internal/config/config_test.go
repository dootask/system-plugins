package config

import (
	"testing"
)

func TestLoadDefaultsAndRedisNullPassword(t *testing.T) {
	t.Setenv("PORT", "")
	t.Setenv("SEARCH_PLUGIN_VERSION", "29.9.3")
	t.Setenv("REDIS_PASSWORD", "null")
	t.Setenv("DOOTASK_SERVER", "http://nginx/")
	t.Setenv("DB_PREFIX", "dt_")
	t.Setenv("BASE_PATH", "/apps/search/")

	cfg := Load()
	if cfg.Port != "3000" {
		t.Fatalf("Port = %q, want 3000", cfg.Port)
	}
	if cfg.PluginVersion != "29.9.3" {
		t.Fatalf("PluginVersion = %q, want 29.9.3", cfg.PluginVersion)
	}
	if cfg.RedisPassword != "" {
		t.Fatalf("RedisPassword = %q, want empty for literal null", cfg.RedisPassword)
	}
	if cfg.RedisCacheDB != 1 {
		t.Fatalf("RedisCacheDB = %d, want 1", cfg.RedisCacheDB)
	}
	if cfg.DooTaskServer != "http://nginx" {
		t.Fatalf("DooTaskServer = %q, want http://nginx", cfg.DooTaskServer)
	}
	if cfg.DBPrefix != "dt_" {
		t.Fatalf("DBPrefix = %q, want dt_", cfg.DBPrefix)
	}
	if cfg.BasePath != "/apps/search" {
		t.Fatalf("BasePath = %q, want /apps/search", cfg.BasePath)
	}
}

func TestLoadRealRedisPassword(t *testing.T) {
	t.Setenv("REDIS_PASSWORD", "s3cr3t")
	t.Setenv("SEARCH_PORT", "19306")
	t.Setenv("REDIS_CACHE_DB", "2")
	cfg := Load()
	if cfg.RedisPassword != "s3cr3t" {
		t.Fatalf("RedisPassword = %q, want s3cr3t", cfg.RedisPassword)
	}
	if cfg.SearchPort != 19306 {
		t.Fatalf("SearchPort = %d, want 19306", cfg.SearchPort)
	}
	if cfg.RedisCacheDB != 2 {
		t.Fatalf("RedisCacheDB = %d, want 2", cfg.RedisCacheDB)
	}
}
