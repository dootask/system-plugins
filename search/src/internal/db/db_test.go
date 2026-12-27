package db

import (
	"strings"
	"testing"

	"dootask/search-dashboard/internal/config"
)

func TestDSNs(t *testing.T) {
	cfg := &config.Config{
		SearchHost: "search",
		SearchPort: 9306,
		DBHost:     "mariadb",
		DBPort:     3306,
		DBDatabase: "dootask",
		DBUsername: "root",
		DBPassword: "pwd",
	}

	mDSN := ManticoreDSN(cfg)
	if !strings.Contains(mDSN, "tcp(search:9306)/?") {
		t.Fatalf("ManticoreDSN must omit DBName (no CONNECT_WITH_DB), got: %s", mDSN)
	}
	if !strings.Contains(mDSN, "interpolateParams=true") {
		t.Fatalf("ManticoreDSN must set interpolateParams=true, got: %s", mDSN)
	}
	if !strings.Contains(mDSN, "tls=false") {
		t.Fatalf("ManticoreDSN must disable tls, got: %s", mDSN)
	}
	if strings.Contains(mDSN, "charset=") {
		t.Fatalf("ManticoreDSN must not force SET NAMES charset, got: %s", mDSN)
	}

	dDSN := MariaDBDSN(cfg)
	if !strings.Contains(dDSN, "tcp(mariadb:3306)/dootask?") {
		t.Fatalf("MariaDBDSN missing db/addr: %s", dDSN)
	}
	if !strings.Contains(dDSN, "charset=utf8mb4") || !strings.Contains(dDSN, "parseTime=true") {
		t.Fatalf("MariaDBDSN missing charset/parseTime: %s", dDSN)
	}
}
