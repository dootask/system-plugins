package conventions

import (
	"strings"
	"testing"
)

func TestLockRedisKey(t *testing.T) {
	// md5("manticore:sync-msgs {--f} {--i} {--c} {--batch=100} {--dialog=} {--sleep=3}")
	got := LockRedisKey("dootask_database_dootask_cache", SyncCommands[0].Signature)
	if !strings.HasPrefix(got, "dootask_database_dootask_cache") {
		t.Fatalf("unexpected prefix: %s", got)
	}
	hexPart := strings.TrimPrefix(got, "dootask_database_dootask_cache")
	if len(hexPart) != 32 {
		t.Fatalf("expected 32 hex chars, got %d (%s)", len(hexPart), hexPart)
	}
	// Deterministic check for simple known input: md5("abc") = 900150983cd24fb0d6963f7d28e17f72
	if k := LockRedisKey("pre_", "abc"); k != "pre_900150983cd24fb0d6963f7d28e17f72" {
		t.Fatalf("unexpected md5 key: %s", k)
	}
}

func TestEmbeddingsAPIKey(t *testing.T) {
	// sha256("secret:embeddings")
	got := EmbeddingsAPIKey("secret")
	if len(got) != 64 {
		t.Fatalf("expected 64 hex chars, got %d", len(got))
	}
	if got != EmbeddingsAPIKey("secret") {
		t.Fatal("non-deterministic key")
	}
	if got == EmbeddingsAPIKey("other") {
		t.Fatal("different app keys must produce different derived keys")
	}
}

func TestSourceCountSQL(t *testing.T) {
	for _, dt := range DataTypes {
		sql := SourceCountSQL("pre_", dt)
		if !strings.Contains(sql, "SELECT COUNT(*) AS c") {
			t.Fatalf("unexpected SQL for %s: %s", dt, sql)
		}
		if !strings.Contains(sql, "FROM pre_") {
			t.Fatalf("missing prefix in SQL for %s: %s", dt, sql)
		}
	}
	if !strings.Contains(SourceCountSQL("", TypeUser), "MAX(userid)") {
		t.Fatal("user query must use userid column")
	}
	if !strings.Contains(SourceCountSQL("", TypeFile), "52428800") {
		t.Fatal("file query must include 50MB size cap")
	}
}

func TestNextRetryDelayMinutes(t *testing.T) {
	cases := []struct {
		in   int
		want int
	}{
		{-1, 0},
		{0, 0},
		{1, 1},
		{2, 5},
		{3, 15},
		{4, 30},
		{99, 30},
	}
	for _, tc := range cases {
		if got := NextRetryDelayMinutes(tc.in); got != tc.want {
			t.Fatalf("NextRetryDelayMinutes(%d) = %d, want %d", tc.in, got, tc.want)
		}
	}
}

func TestIsValidDataType(t *testing.T) {
	for _, dt := range DataTypes {
		if !IsValidDataType(string(dt)) {
			t.Fatalf("expected %s to be valid", dt)
		}
	}
	if IsValidDataType("unknown") || IsValidDataType("") {
		t.Fatal("expected invalid data types to be rejected")
	}
}
