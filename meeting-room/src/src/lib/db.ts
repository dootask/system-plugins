import { randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import Database from 'better-sqlite3'

// 连接实例挂载在 globalThis[Symbol.for('meeting-room.db.singleton')] 上，
// 防止 Nitro/Rollup 将 API 路由与定时任务打进不同 chunk 时出现双 SQLite 连接。
const DB_HOLDER_KEY = Symbol.for('meeting-room.db.singleton')

type DbHolder = { db: Database.Database | null }

function dbHolder(): DbHolder {
  const g = globalThis as unknown as Record<symbol, DbHolder | undefined>
  return (g[DB_HOLDER_KEY] ??= { db: null })
}

/** 数据目录绝对路径：优先 MEETING_ROOM_DATA_DIR，生产默认 /app/data，本地开发默认 ./data。 */
export function dataDir(): string {
  if (process.env.MEETING_ROOM_DATA_DIR) {
    return resolve(process.env.MEETING_ROOM_DATA_DIR)
  }
  if (process.env.NODE_ENV === 'production') {
    return '/app/data'
  }
  return resolve(process.cwd(), 'data')
}

export function dbFilePath(): string {
  return resolve(dataDir(), 'meeting-room.db')
}

export function migrate(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS rooms (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      name          TEXT    NOT NULL,
      floor         TEXT    NOT NULL DEFAULT '',
      capacity      INTEGER NOT NULL DEFAULT 6,
      tags          TEXT    NOT NULL DEFAULT '[]',
      description   TEXT    NOT NULL DEFAULT '',
      image_url     TEXT    NOT NULL DEFAULT '',
      open_start    TEXT    NOT NULL DEFAULT '08:00',
      open_end      TEXT    NOT NULL DEFAULT '20:00',
      enabled       INTEGER NOT NULL DEFAULT 1,
      sort_order    INTEGER NOT NULL DEFAULT 0,
      display_token TEXT    NOT NULL UNIQUE,
      created_by    INTEGER NOT NULL DEFAULT 0,
      created_at    INTEGER NOT NULL,
      updated_at    INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bookings (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      room_id        INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      series_id      TEXT,
      title          TEXT    NOT NULL,
      start_ms       INTEGER NOT NULL,
      end_ms         INTEGER NOT NULL,
      organizer_id   INTEGER NOT NULL,
      organizer_name TEXT    NOT NULL DEFAULT '',
      attendee_ids   TEXT    NOT NULL DEFAULT '[]',
      attendee_names TEXT    NOT NULL DEFAULT '{}',
      agenda         TEXT    NOT NULL DEFAULT '',
      is_private     INTEGER NOT NULL DEFAULT 0,
      remind_minutes INTEGER NOT NULL DEFAULT 15,
      reminded_at    INTEGER,
      with_video     INTEGER NOT NULL DEFAULT 0,
      meeting_url    TEXT    NOT NULL DEFAULT '',
      status         TEXT    NOT NULL DEFAULT 'confirmed',
      checked_in_at  INTEGER,
      checked_in_by  INTEGER,
      source         TEXT    NOT NULL DEFAULT 'app',
      created_at     INTEGER NOT NULL,
      updated_at     INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_bookings_room_time
      ON bookings (room_id, status, start_ms, end_ms);
    CREATE INDEX IF NOT EXISTS idx_bookings_organizer
      ON bookings (organizer_id, start_ms);
    CREATE INDEX IF NOT EXISTS idx_bookings_series
      ON bookings (series_id);

    CREATE TABLE IF NOT EXISTS meeting_artifacts (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      booking_id   INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
      kind         TEXT    NOT NULL,
      content      TEXT    NOT NULL DEFAULT '',
      audio_url    TEXT    NOT NULL DEFAULT '',
      action_items TEXT    NOT NULL DEFAULT '[]',
      created_by   INTEGER NOT NULL DEFAULT 0,
      created_at   INTEGER NOT NULL,
      updated_at   INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_artifacts_booking
      ON meeting_artifacts (booking_id);

    CREATE TABLE IF NOT EXISTS sys_settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `)

  // v0.2.0 幂等迁移：检查 PRAGMA table_info 后按需补列，确保旧库升级零破坏
  const artifactExtraColumns: Array<{ name: string; definition: string }> = [
    { name: 'status', definition: "TEXT NOT NULL DEFAULT 'ready'" },
    { name: 'error_msg', definition: "TEXT NOT NULL DEFAULT ''" },
    { name: 'duration_sec', definition: 'INTEGER NOT NULL DEFAULT 0' },
    { name: 'mime_type', definition: "TEXT NOT NULL DEFAULT ''" },
    { name: 'file_size', definition: 'INTEGER NOT NULL DEFAULT 0' },
    { name: 'meta_json', definition: "TEXT NOT NULL DEFAULT '{}'" },
  ]
  const existingArtifactCols = new Set(
    (
      db.prepare('PRAGMA table_info(meeting_artifacts)').all() as Array<{
        name: string
      }>
    ).map((col) => col.name),
  )
  for (const col of artifactExtraColumns) {
    if (!existingArtifactCols.has(col.name)) {
      db.exec(
        `ALTER TABLE meeting_artifacts ADD COLUMN ${col.name} ${col.definition}`,
      )
    }
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_artifacts_booking_kind
      ON meeting_artifacts (booking_id, kind);
    CREATE INDEX IF NOT EXISTS idx_artifacts_status
      ON meeting_artifacts (kind, status, updated_at);
  `)
}

interface SampleRoomSeed {
  name: string
  floor: string
  capacity: number
  tags: Array<string>
  description: string
  sortOrder: number
}

const SAMPLE_ROOMS: Array<SampleRoomSeed> = [
  {
    name: '竹林 · 301',
    floor: '3F',
    capacity: 6,
    tags: ['投屏', '白板'],
    description: '靠窗采光良好，适合日常项目讨论与站会',
    sortOrder: 10,
  },
  {
    name: '清风 · 302',
    floor: '3F',
    capacity: 8,
    tags: ['投屏', '白板', '视频会议'],
    description: '配备高清摄像头与全向麦克风，适合远程协作',
    sortOrder: 20,
  },
  {
    name: '云端 · 501',
    floor: '5F',
    capacity: 12,
    tags: ['投屏', '白板', '视频会议', '电视'],
    description: '中型会议室，适合产品评审、方案对齐与部门周会',
    sortOrder: 30,
  },
  {
    name: '灵感 · 502',
    floor: '5F',
    capacity: 4,
    tags: ['白板', '电视'],
    description: '静谧讨论间，适合 1 对 1 沟通与快速头脑风暴',
    sortOrder: 40,
  },
  {
    name: '星辰 · 801',
    floor: '8F',
    capacity: 20,
    tags: ['投屏', '白板', '视频会议', '音响'],
    description: '大型多功能会议室，适合全员分享、培训与客户接待',
    sortOrder: 50,
  },
]

/**
 * 首启幂等播种 5 间示例会议室：
 * - 尊重环境变量 MEETING_ROOM_SKIP_SEED=true
 * - 已有 builtin_seeded 标记或 rooms 表非空时跳过
 */
export function ensureBuiltinSeeded(db: Database.Database): boolean {
  if (process.env.MEETING_ROOM_SKIP_SEED === 'true') {
    return false
  }
  const seededRow = db
    .prepare('SELECT value FROM sys_settings WHERE key = ?')
    .get('builtin_seeded') as { value: string } | undefined
  if (seededRow?.value === '1') {
    return false
  }

  const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM rooms').get() as {
    cnt: number
  }
  if (countRow.cnt > 0) {
    db.prepare(
      'INSERT OR REPLACE INTO sys_settings (key, value) VALUES (?, ?)',
    ).run('builtin_seeded', '1')
    return false
  }

  const now = Date.now()
  const insertRoom = db.prepare(`
    INSERT INTO rooms (
      name, floor, capacity, tags, description, image_url,
      open_start, open_end, enabled, sort_order, display_token,
      created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, '', '08:00', '20:00', 1, ?, ?, 0, ?, ?)
  `)
  const markSeeded = db.prepare(
    'INSERT OR REPLACE INTO sys_settings (key, value) VALUES (?, ?)',
  )

  const tx = db.transaction(() => {
    for (const room of SAMPLE_ROOMS) {
      insertRoom.run(
        room.name,
        room.floor,
        room.capacity,
        JSON.stringify(room.tags),
        room.description,
        room.sortOrder,
        randomBytes(16).toString('hex'),
        now,
        now,
      )
    }
    markSeeded.run('builtin_seeded', '1')
  })
  tx()
  return true
}

export function getDb(): Database.Database {
  const h = dbHolder()
  if (h.db) return h.db
  const dir = dataDir()
  mkdirSync(dir, { recursive: true })
  const db = new Database(resolve(dir, 'meeting-room.db'))
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')
  migrate(db)
  ensureBuiltinSeeded(db)
  h.db = db
  return db
}

/** 测试用：注入内存库或临时文件库，覆盖全局单例连接。 */
export function setDbForTesting(
  db: Database.Database,
  options?: { seed?: boolean },
): void {
  const h = dbHolder()
  if (h.db && h.db !== db) {
    try {
      h.db.close()
    } catch {
      /* ignore */
    }
  }
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')
  migrate(db)
  if (options?.seed) {
    ensureBuiltinSeeded(db)
  }
  h.db = db
}

/** 关闭并清空全局单例连接。 */
export function closeDb(): void {
  const h = dbHolder()
  if (h.db) {
    try {
      h.db.close()
    } catch {
      /* ignore */
    }
    h.db = null
  }
}
