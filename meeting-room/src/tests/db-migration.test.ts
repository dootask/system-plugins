import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { closeDb, migrate, setDbForTesting } from '#/lib/db'
import { listArtifactsByBooking } from '#/lib/repo/artifacts'

describe('SQLite v0.2.0 idempotent migration', () => {
  afterEach(() => {
    closeDb()
  })

  it('upgrades a v0.1.0 meeting_artifacts table idempotently without losing existing rows', () => {
    const db = new Database(':memory:')
    db.pragma('foreign_keys = ON')

    // 构造 v0.1.0 旧表结构（无 status/error_msg/duration_sec/mime_type/file_size/meta_json 列）
    const now = Date.now()
    db.exec(`
      CREATE TABLE rooms (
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

      CREATE TABLE bookings (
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

      CREATE TABLE meeting_artifacts (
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

      CREATE TABLE sys_settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `)

    db.prepare(
      `INSERT INTO rooms (name, display_token, created_at, updated_at) VALUES (?, ?, ?, ?)`,
    ).run('竹林 · 301', 'tok_legacy_room', now, now)
    db.prepare(
      `INSERT INTO bookings (room_id, title, start_ms, end_ms, organizer_id, created_at, updated_at)
       VALUES (1, '旧版会议', ?, ?, 10, ?, ?)`,
    ).run(now, now + 3600_000, now, now)
    db.prepare(
      `INSERT INTO meeting_artifacts (booking_id, kind, content, created_by, created_at, updated_at)
       VALUES (1, 'summary', '历史纪要内容', 10, ?, ?)`,
    ).run(now, now)

    // 连续执行两次迁移验证幂等性
    migrate(db)
    migrate(db)

    const cols = (
      db.prepare('PRAGMA table_info(meeting_artifacts)').all() as Array<{
        name: string
      }>
    ).map((c) => c.name)

    expect(cols).toEqual(
      expect.arrayContaining([
        'status',
        'error_msg',
        'duration_sec',
        'mime_type',
        'file_size',
        'meta_json',
      ]),
    )

    setDbForTesting(db)
    const artifacts = listArtifactsByBooking(1)
    expect(artifacts).toHaveLength(1)
    expect(artifacts[0].kind).toBe('summary')
    expect(artifacts[0].content).toBe('历史纪要内容')
    expect(artifacts[0].status).toBe('ready')
    expect(artifacts[0].errorMsg).toBe('')
    expect(artifacts[0].durationSec).toBe(0)
    expect(artifacts[0].mimeType).toBe('')
    expect(artifacts[0].fileSize).toBe(0)
    expect(artifacts[0].meta).toEqual({})
  })
})
