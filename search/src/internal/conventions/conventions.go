package conventions

import (
	"crypto/md5"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
)

// DataType represents one of the five indexed DooTask entity types.
type DataType string

const (
	TypeMsg     DataType = "msg"
	TypeFile    DataType = "file"
	TypeTask    DataType = "task"
	TypeProject DataType = "project"
	TypeUser    DataType = "user"
)

// DataTypes preserves the canonical display and query order.
var DataTypes = []DataType{TypeMsg, TypeFile, TypeTask, TypeProject, TypeUser}

// IsValidDataType reports whether s is one of the 5 supported DataTypes.
func IsValidDataType(s string) bool {
	switch DataType(s) {
	case TypeMsg, TypeFile, TypeTask, TypeProject, TypeUser:
		return true
	default:
		return false
	}
}

// SyncCommand maps a dashboard task key to the exact Laravel Artisan $signature
// whose MD5 hash is used as the Redis sync lock key.
type SyncCommand struct {
	Key       string
	Signature string
}

// SyncCommands must match DooTask main app's $signature byte-for-byte.
var SyncCommands = []SyncCommand{
	{Key: "msg", Signature: "manticore:sync-msgs {--f} {--i} {--c} {--batch=100} {--dialog=} {--sleep=3}"},
	{Key: "file", Signature: "manticore:sync-files {--f} {--i} {--c} {--batch=100} {--sleep=3}"},
	{Key: "task", Signature: "manticore:sync-tasks {--f} {--i} {--c} {--batch=100} {--sleep=3}"},
	{Key: "project", Signature: "manticore:sync-projects {--f} {--i} {--c} {--batch=100} {--sleep=3}"},
	{Key: "user", Signature: "manticore:sync-users {--f} {--i} {--c} {--batch=100} {--sleep=3}"},
	{Key: "retry", Signature: "manticore:retry-failures {--limit=100 : 每次处理的最大数量} {--stats : 显示统计信息}"},
}

// LockRedisKey returns the Redis key for a sync command lock.
func LockRedisKey(cacheKeyPrefix, signature string) string {
	sum := md5.Sum([]byte(signature))
	return cacheKeyPrefix + hex.EncodeToString(sum[:])
}

// CheckTimeRedisKey returns the Redis key for ManticoreSyncTask cron heartbeat.
func CheckTimeRedisKey(cacheKeyPrefix string) string {
	return cacheKeyPrefix + "ManticoreSyncTask:CheckTime"
}

// ModelRedisKey returns the Redis key for the cached embedding model name.
func ModelRedisKey(cacheKeyPrefix string) string {
	return cacheKeyPrefix + "ai:embedding_model"
}

// Manticore key_values keys.
var KVPointerKeys = map[DataType]string{
	TypeMsg:     "sync:manticoreMsgLastId",
	TypeFile:    "sync:manticoreFileLastId",
	TypeTask:    "sync:manticoreTaskLastId",
	TypeProject: "sync:manticoreProjectLastId",
	TypeUser:    "sync:manticoreUserLastId",
}

const (
	KVSchemaKey = "vector:schema"
	KVModelKey  = "vector:model"
)

// Manticore vector table names.
var VectorTables = map[DataType]string{
	TypeMsg:     "msg_vectors",
	TypeFile:    "file_vectors",
	TypeTask:    "task_vectors",
	TypeProject: "project_vectors",
	TypeUser:    "user_vectors",
}

// SnippetColumns holds the main text column displayed in the search test bench.
var SnippetColumns = map[DataType]string{
	TypeMsg:     "content",
	TypeFile:    "file_name",
	TypeTask:    "task_name",
	TypeProject: "project_name",
	TypeUser:    "nickname",
}

// PKColumns holds the primary key column for each vector table.
var PKColumns = map[DataType]string{
	TypeMsg:     "id",
	TypeFile:    "id",
	TypeTask:    "id",
	TypeProject: "id",
	TypeUser:    "userid",
}

// SourceCountSQL returns the MariaDB query counting indexable source rows and max ID.
// WHERE clauses match DooTask main app Sync*ToManticore commands identically.
func SourceCountSQL(dbPrefix string, dt DataType) string {
	switch dt {
	case TypeMsg:
		return fmt.Sprintf(
			"SELECT COUNT(*) AS c, COALESCE(MAX(id),0) AS max_id FROM %sweb_socket_dialog_msgs "+
				"WHERE deleted_at IS NULL AND bot != 1 AND `key` IS NOT NULL AND `key` != '' "+
				"AND type IN ('text','file','record','meeting','vote')",
			dbPrefix,
		)
	case TypeFile:
		// 52428800 = ManticoreFile::MAX_FILE_SIZE (50MB)
		return fmt.Sprintf(
			"SELECT COUNT(*) AS c, COALESCE(MAX(id),0) AS max_id FROM %sfiles "+
				"WHERE deleted_at IS NULL AND type != 'folder' AND size <= 52428800",
			dbPrefix,
		)
	case TypeTask:
		return fmt.Sprintf(
			"SELECT COUNT(*) AS c, COALESCE(MAX(id),0) AS max_id FROM %sproject_tasks "+
				"WHERE archived_at IS NULL AND deleted_at IS NULL",
			dbPrefix,
		)
	case TypeProject:
		return fmt.Sprintf(
			"SELECT COUNT(*) AS c, COALESCE(MAX(id),0) AS max_id FROM %sprojects "+
				"WHERE archived_at IS NULL AND deleted_at IS NULL",
			dbPrefix,
		)
	case TypeUser:
		return fmt.Sprintf(
			"SELECT COUNT(*) AS c, COALESCE(MAX(userid),0) AS max_id FROM %susers "+
				"WHERE bot = 0 AND disable_at IS NULL",
			dbPrefix,
		)
	default:
		return ""
	}
}

func FailuresTable(dbPrefix string) string {
	return dbPrefix + "manticore_sync_failures"
}

func UsersTable(dbPrefix string) string {
	return dbPrefix + "users"
}

// EmbeddingsAPIKey derives the bearer secret for the AI plugin embeddings endpoint.
// Matches ManticoreBase::embeddingsApiKey() / ai plugin main.py.
func EmbeddingsAPIKey(appKey string) string {
	sum := sha256.Sum256([]byte(appKey + ":embeddings"))
	return hex.EncodeToString(sum[:])
}

// NextRetryDelayMinutes mirrors ManticoreSyncFailure::getPendingRetries backoff table.
func NextRetryDelayMinutes(retryCount int) int {
	switch {
	case retryCount <= 0:
		return 0
	case retryCount == 1:
		return 1
	case retryCount == 2:
		return 5
	case retryCount == 3:
		return 15
	default:
		return 30
	}
}

const (
	RetryBatchSize   = 100
	RetryIntervalSec = 120
	ClearChunkSize   = 5000
)
