///|
/// SQLite WAL persistence layer for DooTask Meeting Rooms.
/// 100% schema-, migration-, and transaction-compatible with 0.1.0 / 0.1.1 meeting-room.db.

///|
pub struct Store {
  conn : @sqlite3.Connection
  default_tz : String
}

///|
priv struct SyncRng {
  mut state : UInt64
}

///|
let sync_rng : SyncRng = { state: 0x9e3779b97f4a7c15UL }

///|
fn splitmix64_next() -> UInt64 {
  let now = @plugin_kit.now_ms().reinterpret_as_uint64()
  sync_rng.state = sync_rng.state + 0x9e3779b97f4a7c15UL + now
  let mut z = sync_rng.state
  z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9UL
  z = (z ^ (z >> 27)) * 0x94d049bb133111ebUL
  z ^ (z >> 31)
}

///|
pub fn fallback_hex_token(byte_len : Int) -> String {
  let out : Array[Byte] = Array::make(byte_len, b'\x00')
  let mut i = 0
  while i < byte_len {
    let v = splitmix64_next()
    let mut shift = 0
    while shift < 64 && i < byte_len {
      out[i] = ((v >> shift) & 0xFFUL).to_byte()
      i += 1
      shift += 8
    }
  }
  @plugin_kit.bytes_to_hex(Bytes::from_array(out))
}

///|
pub fn format_uuid_from_hex32(hex32 : String) -> String {
  let h = if hex32.length() >= 32 {
    hex32[:32].to_owned()
  } else {
    fallback_hex_token(16)
  }
  "\{h[:8]}-\{h[8:12]}-4\{h[13:16]}-a\{h[17:20]}-\{h[20:32]}"
}

///|
fn exec_sql(conn : @sqlite3.Connection, sql : String) -> Unit raise AppErr {
  let mut remaining : StringView = sql[:]
  while true {
    let next = conn.prepare_next(remaining) catch {
      e => raise app_err(500, "SQL prepare failed: \{@debug.to_string(e)}", code="INTERNAL_ERROR")
    }
    match next {
      None => break
      Some((stmt, rest)) => {
        try {
          while stmt.step() {
            ()
          }
        } catch {
          e => {
            stmt.finalize() catch { _ => () }
            raise app_err(500, "SQL exec failed: \{@debug.to_string(e)}", code="INTERNAL_ERROR")
          }
        }
        stmt.finalize() catch {
          e => raise app_err(500, "SQL finalize failed: \{@debug.to_string(e)}", code="INTERNAL_ERROR")
        }
        remaining = rest
      }
    }
  }
}

///|
fn prepare_stmt(
  conn : @sqlite3.Connection,
  sql : String,
) -> @sqlite3.Statement raise AppErr {
  conn.prepare(sql) catch {
    e => raise app_err(500, "SQL prepare failed: \{@debug.to_string(e)}", code="INTERNAL_ERROR")
  }
}

///|
fn step_and_finalize(stmt : @sqlite3.Statement) -> Unit raise AppErr {
  try {
    while stmt.step() {
      ()
    }
  } catch {
    e => {
      stmt.finalize() catch { _ => () }
      raise app_err(500, "SQL step failed: \{@debug.to_string(e)}", code="INTERNAL_ERROR")
    }
  }
  stmt.finalize() catch {
    e => raise app_err(500, "SQL finalize failed: \{@debug.to_string(e)}", code="INTERNAL_ERROR")
  }
}

///|
fn last_insert_id(conn : @sqlite3.Connection) -> Int32 raise AppErr {
  let stmt = prepare_stmt(conn, "SELECT last_insert_rowid()")
  let mut id : Int32 = 0
  try {
    if stmt.step() {
      id = col_int(stmt, 0)
    }
  } catch {
    e => {
      stmt.finalize() catch { _ => () }
      raise app_err(500, "SQL last_insert_rowid failed: \{@debug.to_string(e)}", code="INTERNAL_ERROR")
    }
  }
  stmt.finalize() catch { _ => () }
  id
}

///|
fn col_str(stmt : @sqlite3.Statement, index : Int32) -> String {
  let v : @sqlite3.Value = stmt.column(index~) catch { _ => @sqlite3.Null }
  match v {
    @sqlite3.Text(s) => s
    @sqlite3.Integer(i) => i.to_string()
    @sqlite3.Real(d) => d.to_string()
    _ => ""
  }
}

///|
fn col_opt_str(stmt : @sqlite3.Statement, index : Int32) -> String? {
  let v : @sqlite3.Value = stmt.column(index~) catch { _ => @sqlite3.Null }
  match v {
    @sqlite3.Text(s) => Some(s)
    @sqlite3.Null => None
    @sqlite3.Integer(i) => Some(i.to_string())
    @sqlite3.Real(d) => Some(d.to_string())
    _ => None
  }
}

///|
fn col_int(stmt : @sqlite3.Statement, index : Int32) -> Int32 {
  let v : @sqlite3.Value = stmt.column(index~) catch { _ => @sqlite3.Null }
  match v {
    @sqlite3.Integer(i) => i.to_int()
    @sqlite3.Real(d) => d.to_int()
    @sqlite3.Text(s) => @string.parse_int(s) catch { _ => 0 }
    _ => 0
  }
}

///|
fn col_int64(stmt : @sqlite3.Statement, index : Int32) -> Int64 {
  let v : @sqlite3.Value = stmt.column(index~) catch { _ => @sqlite3.Null }
  match v {
    @sqlite3.Integer(i) => i
    @sqlite3.Real(d) => d.to_int64()
    @sqlite3.Text(s) => @string.parse_int64(s) catch { _ => 0L }
    _ => 0L
  }
}

///|
fn col_opt_int(stmt : @sqlite3.Statement, index : Int32) -> Int32? {
  let v : @sqlite3.Value = stmt.column(index~) catch { _ => @sqlite3.Null }
  match v {
    @sqlite3.Integer(i) => Some(i.to_int())
    @sqlite3.Real(d) => Some(d.to_int())
    _ => None
  }
}

///|
fn col_opt_int64(stmt : @sqlite3.Statement, index : Int32) -> Int64? {
  let v : @sqlite3.Value = stmt.column(index~) catch { _ => @sqlite3.Null }
  match v {
    @sqlite3.Integer(i) => Some(i)
    @sqlite3.Real(d) => Some(d.to_int64())
    _ => None
  }
}

///|
fn bind_str(stmt : @sqlite3.Statement, index : Int32, val : String) -> Unit {
  stmt.bind(index~, @sqlite3.Text(val)) catch { _ => () }
}

///|
fn bind_opt_str(
  stmt : @sqlite3.Statement,
  index : Int32,
  val : String?,
) -> Unit {
  match val {
    Some(s) => stmt.bind(index~, @sqlite3.Text(s)) catch { _ => () }
    None => stmt.bind(index~, @sqlite3.Null) catch { _ => () }
  }
}

///|
fn bind_int(stmt : @sqlite3.Statement, index : Int32, val : Int32) -> Unit {
  stmt.bind(index~, @sqlite3.Integer(val.to_int64())) catch { _ => () }
}

///|
fn bind_int64(stmt : @sqlite3.Statement, index : Int32, val : Int64) -> Unit {
  stmt.bind(index~, @sqlite3.Integer(val)) catch { _ => () }
}

///|
fn bind_opt_int64(
  stmt : @sqlite3.Statement,
  index : Int32,
  val : Int64?,
) -> Unit {
  match val {
    Some(i) => stmt.bind(index~, @sqlite3.Integer(i)) catch { _ => () }
    None => stmt.bind(index~, @sqlite3.Null) catch { _ => () }
  }
}

///|
/// Run a closure inside a `BEGIN IMMEDIATE` SQLite transaction, rolling back on error.
fn[T] Store::with_immediate_tx(
  self : Store,
  body : () -> T raise AppErr,
) -> T raise AppErr {
  exec_sql(self.conn, "BEGIN IMMEDIATE")
  errdefer {
    exec_sql(self.conn, "ROLLBACK") catch { _ => () }
  }
  let res = body()
  exec_sql(self.conn, "COMMIT")
  res
}

///|
/// Open SQLite database at `db_path`, configure WAL + PRAGMAs, run idempotent schema migration & optional seed.
pub fn Store::open(
  db_path : String,
  skip_seed~ : Bool = false,
  default_tz~ : String = "Asia/Shanghai",
  seed_tokens~ : Array[String] = [],
) -> Store raise AppErr {
  let conn = @sqlite3.Connection::open(db_path) catch {
    e =>
      raise app_err(
        500,
        "Failed to open SQLite database '\{db_path}': \{@debug.to_string(e)}",
        code="INTERNAL_ERROR",
      )
  }
  exec_sql(
    conn,
    "PRAGMA journal_mode = WAL;\n" +
    "PRAGMA foreign_keys = ON;\n" +
    "PRAGMA busy_timeout = 5000;",
  )
  let store : Store = { conn, default_tz }
  store.migrate()
  if !skip_seed {
    let _ = store.ensure_builtin_seeded(seed_tokens~)
  }
  store
}

///|
pub fn Store::close(self : Store) -> Unit {
  self.conn.close() catch { _ => () }
}

///|
pub fn Store::migrate(self : Store) -> Unit raise AppErr {
  exec_sql(
    self.conn,
    "CREATE TABLE IF NOT EXISTS rooms (\n" +
    "  id            INTEGER PRIMARY KEY AUTOINCREMENT,\n" +
    "  name          TEXT    NOT NULL,\n" +
    "  floor         TEXT    NOT NULL DEFAULT '',\n" +
    "  capacity      INTEGER NOT NULL DEFAULT 6,\n" +
    "  tags          TEXT    NOT NULL DEFAULT '[]',\n" +
    "  description   TEXT    NOT NULL DEFAULT '',\n" +
    "  image_url     TEXT    NOT NULL DEFAULT '',\n" +
    "  open_start    TEXT    NOT NULL DEFAULT '08:00',\n" +
    "  open_end      TEXT    NOT NULL DEFAULT '20:00',\n" +
    "  enabled       INTEGER NOT NULL DEFAULT 1,\n" +
    "  sort_order    INTEGER NOT NULL DEFAULT 0,\n" +
    "  display_token TEXT    NOT NULL UNIQUE,\n" +
    "  created_by    INTEGER NOT NULL DEFAULT 0,\n" +
    "  created_at    INTEGER NOT NULL,\n" +
    "  updated_at    INTEGER NOT NULL\n" +
    ");\n" +
    "CREATE TABLE IF NOT EXISTS bookings (\n" +
    "  id             INTEGER PRIMARY KEY AUTOINCREMENT,\n" +
    "  room_id        INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,\n" +
    "  series_id      TEXT,\n" +
    "  title          TEXT    NOT NULL,\n" +
    "  start_ms       INTEGER NOT NULL,\n" +
    "  end_ms         INTEGER NOT NULL,\n" +
    "  organizer_id   INTEGER NOT NULL,\n" +
    "  organizer_name TEXT    NOT NULL DEFAULT '',\n" +
    "  attendee_ids   TEXT    NOT NULL DEFAULT '[]',\n" +
    "  attendee_names TEXT    NOT NULL DEFAULT '{}',\n" +
    "  agenda         TEXT    NOT NULL DEFAULT '',\n" +
    "  is_private     INTEGER NOT NULL DEFAULT 0,\n" +
    "  remind_minutes INTEGER NOT NULL DEFAULT 15,\n" +
    "  reminded_at    INTEGER,\n" +
    "  with_video     INTEGER NOT NULL DEFAULT 0,\n" +
    "  meeting_url    TEXT    NOT NULL DEFAULT '',\n" +
    "  status         TEXT    NOT NULL DEFAULT 'confirmed',\n" +
    "  checked_in_at  INTEGER,\n" +
    "  checked_in_by  INTEGER,\n" +
    "  source         TEXT    NOT NULL DEFAULT 'app',\n" +
    "  created_at     INTEGER NOT NULL,\n" +
    "  updated_at     INTEGER NOT NULL\n" +
    ");\n" +
    "CREATE INDEX IF NOT EXISTS idx_bookings_room_time\n" +
    "  ON bookings (room_id, status, start_ms, end_ms);\n" +
    "CREATE INDEX IF NOT EXISTS idx_bookings_organizer\n" +
    "  ON bookings (organizer_id, start_ms);\n" +
    "CREATE INDEX IF NOT EXISTS idx_bookings_series\n" +
    "  ON bookings (series_id);\n" +
    "CREATE TABLE IF NOT EXISTS meeting_artifacts (\n" +
    "  id           INTEGER PRIMARY KEY AUTOINCREMENT,\n" +
    "  booking_id   INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,\n" +
    "  kind         TEXT    NOT NULL,\n" +
    "  content      TEXT    NOT NULL DEFAULT '',\n" +
    "  audio_url    TEXT    NOT NULL DEFAULT '',\n" +
    "  action_items TEXT    NOT NULL DEFAULT '[]',\n" +
    "  created_by   INTEGER NOT NULL DEFAULT 0,\n" +
    "  created_at   INTEGER NOT NULL,\n" +
    "  updated_at   INTEGER NOT NULL\n" +
    ");\n" +
    "CREATE INDEX IF NOT EXISTS idx_artifacts_booking\n" +
    "  ON meeting_artifacts (booking_id);\n" +
    "CREATE TABLE IF NOT EXISTS sys_settings (\n" +
    "  key   TEXT PRIMARY KEY,\n" +
    "  value TEXT NOT NULL\n" +
    ");",
  )

  // Idempotent migration for meeting_artifacts extra columns
  let existing_cols : Array[String] = []
  let pragma = prepare_stmt(self.conn, "PRAGMA table_info(meeting_artifacts)")
  try {
    while pragma.step() {
      existing_cols.push(col_str(pragma, 1))
    }
  } catch {
    e => {
      pragma.finalize() catch { _ => () }
      raise app_err(500, "SQL pragma failed: \{@debug.to_string(e)}", code="INTERNAL_ERROR")
    }
  }
  pragma.finalize() catch { _ => () }

  let extra_cols : Array[(String, String)] = [
    ("status", "TEXT NOT NULL DEFAULT 'ready'"),
    ("error_msg", "TEXT NOT NULL DEFAULT ''"),
    ("duration_sec", "INTEGER NOT NULL DEFAULT 0"),
    ("mime_type", "TEXT NOT NULL DEFAULT ''"),
    ("file_size", "INTEGER NOT NULL DEFAULT 0"),
    ("meta_json", "TEXT NOT NULL DEFAULT '{}'"),
  ]
  for col in extra_cols {
    if !existing_cols.contains(col.0) {
      exec_sql(
        self.conn,
        "ALTER TABLE meeting_artifacts ADD COLUMN \{col.0} \{col.1}",
      )
    }
  }

  exec_sql(
    self.conn,
    "CREATE INDEX IF NOT EXISTS idx_artifacts_booking_kind\n" +
    "  ON meeting_artifacts (booking_id, kind);\n" +
    "CREATE INDEX IF NOT EXISTS idx_artifacts_status\n" +
    "  ON meeting_artifacts (kind, status, updated_at);",
  )
}

///|
/// Idempotently seed 5 sample rooms on first startup.
pub fn Store::ensure_builtin_seeded(
  self : Store,
  seed_tokens~ : Array[String] = [],
) -> Bool raise AppErr {
  if self.get_setting("builtin_seeded").unwrap_or("") == "1" {
    return false
  }
  let cnt_stmt = prepare_stmt(self.conn, "SELECT COUNT(*) FROM rooms")
  let mut cnt : Int32 = 0
  if (cnt_stmt.step() catch { _ => false }) {
    cnt = col_int(cnt_stmt, 0)
  }
  cnt_stmt.finalize() catch { _ => () }
  if cnt > 0 {
    self.set_setting("builtin_seeded", "1")
    return false
  }

  let samples : Array[(String, String, Int32, Array[String], String, Int32)] = [
    ("竹林 · 301", "3F", 6, ["投屏", "白板"], "靠窗采光良好，适合日常项目讨论与站会", 10),
    ("清风 · 302", "3F", 8, ["投屏", "白板", "视频会议"], "配备高清摄像头与全向麦克风，适合远程协作", 20),
    ("云端 · 501", "5F", 12, ["投屏", "白板", "视频会议", "电视"], "中型会议室，适合产品评审、方案对齐与部门周会", 30),
    ("灵感 · 502", "5F", 4, ["白板", "电视"], "静谧讨论间，适合 1 对 1 沟通与快速头脑风暴", 40),
    ("星辰 · 801", "8F", 20, ["投屏", "白板", "视频会议", "音响"], "大型多功能会议室，适合全员分享、培训与客户接待", 50),
  ]

  let now = @plugin_kit.now_ms()
  self.with_immediate_tx(() => {
    for idx, room in samples {
      let tok = if idx < seed_tokens.length() && seed_tokens[idx] != "" {
        seed_tokens[idx]
      } else {
        fallback_hex_token(16)
      }
      let stmt = prepare_stmt(
        self.conn,
        "INSERT INTO rooms (\n" +
        "  name, floor, capacity, tags, description, image_url,\n" +
        "  open_start, open_end, enabled, sort_order, display_token,\n" +
        "  created_by, created_at, updated_at\n" +
        ") VALUES (?1, ?2, ?3, ?4, ?5, '', '08:00', '20:00', 1, ?6, ?7, 0, ?8, ?9)",
      )
      bind_str(stmt, 1, room.0)
      bind_str(stmt, 2, room.1)
      bind_int(stmt, 3, room.2)
      bind_str(stmt, 4, Json::array(room.3.map(Json::string)).stringify())
      bind_str(stmt, 5, room.4)
      bind_int(stmt, 6, room.5)
      bind_str(stmt, 7, tok)
      bind_int64(stmt, 8, now)
      bind_int64(stmt, 9, now)
      step_and_finalize(stmt)
    }
    self.set_setting("builtin_seeded", "1")
  })
  true
}

///|
// ---- sys_settings ----

pub fn Store::get_setting(
  self : Store,
  key : String,
) -> String? raise AppErr {
  let stmt = prepare_stmt(
    self.conn,
    "SELECT value FROM sys_settings WHERE key = ?1 LIMIT 1",
  )
  bind_str(stmt, 1, key)
  let mut res : String? = None
  try {
    if stmt.step() {
      res = Some(col_str(stmt, 0))
    }
  } catch {
    e => {
      stmt.finalize() catch { _ => () }
      raise app_err(500, "SQL step failed: \{@debug.to_string(e)}", code="INTERNAL_ERROR")
    }
  }
  stmt.finalize() catch { _ => () }
  res
}

///|
pub fn Store::set_setting(
  self : Store,
  key : String,
  value : String,
) -> Unit raise AppErr {
  let stmt = prepare_stmt(
    self.conn,
    "INSERT OR REPLACE INTO sys_settings (key, value) VALUES (?1, ?2)",
  )
  bind_str(stmt, 1, key)
  bind_str(stmt, 2, value)
  step_and_finalize(stmt)
}

///|
fn parse_int_setting(
  raw : String?,
  fallback : Int32,
  min : Int32,
  max : Int32,
) -> Int32 {
  match raw {
    None => fallback
    Some(s) => {
      let n = @string.parse_int(s.trim().to_owned()) catch { _ => return fallback }
      if n < min || n > max { fallback } else { n }
    }
  }
}

///|
pub fn Store::get_global_settings(self : Store) -> GlobalSettings raise AppErr {
  let def = GlobalSettings::default()
  {
    auto_release_enabled: self.get_setting("auto_release_enabled").unwrap_or("") ==
      "true",
    auto_release_minutes: parse_int_setting(
      self.get_setting("auto_release_minutes"),
      def.auto_release_minutes,
      5,
      120,
    ),
    max_duration_minutes: parse_int_setting(
      self.get_setting("max_duration_minutes"),
      def.max_duration_minutes,
      15,
      1440,
    ),
    max_advance_days: parse_int_setting(
      self.get_setting("max_advance_days"),
      def.max_advance_days,
      1,
      365,
    ),
  }
}

///|
pub fn Store::update_global_settings(
  self : Store,
  body : Map[String, Json],
) -> GlobalSettings raise AppErr {
  self.with_immediate_tx(() => {
    if body.get("autoReleaseEnabled") is Some(v) {
      match v {
        True => self.set_setting("auto_release_enabled", "true")
        False => self.set_setting("auto_release_enabled", "false")
        _ =>
          raise app_err(
            400,
            "autoReleaseEnabled 必须为布尔值",
            code="INVALID_SETTING",
          )
      }
    }
    if body.get("autoReleaseMinutes") is Some(v) {
      let n = parse_strict_int(v)
      match n {
        Some(i) if i >= 5 && i <= 120 =>
          self.set_setting("auto_release_minutes", i.to_string())
        _ =>
          raise app_err(
            400,
            "autoReleaseMinutes 必须为 5~120 的整数",
            code="INVALID_SETTING",
          )
      }
    }
    if body.get("maxDurationMinutes") is Some(v) {
      let n = parse_strict_int(v)
      match n {
        Some(i) if i >= 15 && i <= 1440 =>
          self.set_setting("max_duration_minutes", i.to_string())
        _ =>
          raise app_err(
            400,
            "maxDurationMinutes 必须为 15~1440 的整数",
            code="INVALID_SETTING",
          )
      }
    }
    if body.get("maxAdvanceDays") is Some(v) {
      let n = parse_strict_int(v)
      match n {
        Some(i) if i >= 1 && i <= 365 =>
          self.set_setting("max_advance_days", i.to_string())
        _ =>
          raise app_err(
            400,
            "maxAdvanceDays 必须为 1~365 的整数",
            code="INVALID_SETTING",
          )
      }
    }
  })
  self.get_global_settings()
}

///|
fn parse_strict_int(v : Json) -> Int32? {
  match v {
    Number(d, ..) => {
      let i = d.to_int()
      if i.to_double() == d { Some(i) } else { None }
    }
    String(s) => {
      let t = s.trim().to_owned()
      if t == "" { None } else { Some(@string.parse_int(t) catch { _ => return None }) }
    }
    _ => None
  }
}

///|
pub fn Store::get_bot_config(self : Store) -> BotConfig raise AppErr {
  let raw_uid = self.get_setting("bot_user_id")
  let userid : Int32? = match raw_uid {
    Some(s) => {
      let n = @string.parse_int(s.trim().to_owned()) catch { _ => 0 }
      if n > 0 { Some(n) } else { None }
    }
    None => None
  }
  {
    userid,
    token: self.get_setting("bot_token").unwrap_or(""),
    name: self.get_setting("bot_name").unwrap_or(""),
  }
}

///|
pub fn Store::set_bot_config(
  self : Store,
  cfg : BotConfig,
) -> Unit raise AppErr {
  if cfg.userid is Some(uid) && uid > 0 {
    self.set_setting("bot_user_id", uid.to_string())
  }
  self.set_setting("bot_token", cfg.token)
  if cfg.name != "" {
    self.set_setting("bot_name", cfg.name)
  }
}

///|
// ---- rooms ----

fn parse_tags_json(raw : String) -> Array[String] {
  let parsed = @json.parse(raw) catch { _ => return [] }
  match parsed {
    Array(arr) => {
      let out : Array[String] = []
      for v in arr {
        if v is String(s) {
          out.push(s)
        }
      }
      out
    }
    _ => []
  }
}

///|
fn sanitize_tags(tags : Array[String]) -> Array[String] {
  let out : Array[String] = []
  for t in tags {
    let s = clip_chars(t.trim().to_owned(), 32)
    if s != "" && !out.contains(s) {
      out.push(s)
    }
  }
  out
}

///|
fn read_room_row(stmt : @sqlite3.Statement) -> RoomRow {
  {
    id: col_int(stmt, 0),
    name: col_str(stmt, 1),
    floor: col_str(stmt, 2),
    capacity: col_int(stmt, 3),
    tags: parse_tags_json(col_str(stmt, 4)),
    description: col_str(stmt, 5),
    image_url: col_str(stmt, 6),
    open_start: col_str(stmt, 7),
    open_end: col_str(stmt, 8),
    enabled: col_int(stmt, 9) == 1,
    sort_order: col_int(stmt, 10),
    display_token: col_str(stmt, 11),
    created_by: col_int(stmt, 12),
    created_at: col_int64(stmt, 13),
    updated_at: col_int64(stmt, 14),
  }
}

///|
const ROOM_SELECT_COLS : String = "id, name, floor, capacity, tags, description, image_url, open_start, open_end, enabled, sort_order, display_token, created_by, created_at, updated_at"

///|
fn validate_open_range(open_start : String, open_end : String) -> Unit raise AppErr {
  let s = parse_hhmm(open_start)
  let e = parse_hhmm(open_end)
  match (s, e) {
    (Some(sv), Some(ev)) =>
      if sv >= ev {
        raise app_err(
          400,
          "开放结束时间必须晚于开始时间",
          code="INVALID_OPEN_HOURS",
        )
      }
    _ =>
      raise app_err(
        400,
        "开放时间格式必须为 HH:MM",
        code="INVALID_OPEN_HOURS",
      )
  }
}

///|
pub fn Store::list_rooms(
  self : Store,
  include_disabled~ : Bool = false,
) -> Array[RoomRow] raise AppErr {
  let sql = if include_disabled {
    "SELECT \{ROOM_SELECT_COLS} FROM rooms ORDER BY sort_order ASC, id ASC"
  } else {
    "SELECT \{ROOM_SELECT_COLS} FROM rooms WHERE enabled = 1 ORDER BY sort_order ASC, id ASC"
  }
  let stmt = prepare_stmt(self.conn, sql)
  let out : Array[RoomRow] = []
  try {
    while stmt.step() {
      out.push(read_room_row(stmt))
    }
  } catch {
    e => {
      stmt.finalize() catch { _ => () }
      raise app_err(500, "SQL step failed: \{@debug.to_string(e)}", code="INTERNAL_ERROR")
    }
  }
  stmt.finalize() catch { _ => () }
  out
}

///|
pub fn Store::get_room_by_id(
  self : Store,
  id : Int32,
) -> RoomRow? raise AppErr {
  let stmt = prepare_stmt(
    self.conn,
    "SELECT \{ROOM_SELECT_COLS} FROM rooms WHERE id = ?1 LIMIT 1",
  )
  bind_int(stmt, 1, id)
  let mut res : RoomRow? = None
  try {
    if stmt.step() {
      res = Some(read_room_row(stmt))
    }
  } catch {
    e => {
      stmt.finalize() catch { _ => () }
      raise app_err(500, "SQL step failed: \{@debug.to_string(e)}", code="INTERNAL_ERROR")
    }
  }
  stmt.finalize() catch { _ => () }
  res
}

///|
pub fn Store::get_room_by_display_token(
  self : Store,
  token : String,
) -> RoomRow? raise AppErr {
  let t = token.trim().to_owned()
  if t == "" {
    return None
  }
  let stmt = prepare_stmt(
    self.conn,
    "SELECT \{ROOM_SELECT_COLS} FROM rooms WHERE display_token = ?1 LIMIT 1",
  )
  bind_str(stmt, 1, t)
  let mut res : RoomRow? = None
  try {
    if stmt.step() {
      res = Some(read_room_row(stmt))
    }
  } catch {
    e => {
      stmt.finalize() catch { _ => () }
      raise app_err(500, "SQL step failed: \{@debug.to_string(e)}", code="INTERNAL_ERROR")
    }
  }
  stmt.finalize() catch { _ => () }
  res
}

///|
pub fn Store::create_room(
  self : Store,
  body : Map[String, Json],
  created_by : Int32,
  display_token~ : String = "",
  now_ms? : Int64,
) -> RoomRow raise AppErr {
  let name = json_str(body, "name", "").trim().to_owned()
  if name == "" || name.length() > 100 {
    raise app_err(400, "会议室名称不能为空且不超过 100 字", code="INVALID_ROOM_NAME")
  }
  let floor = clip_chars(json_str(body, "floor", "").trim().to_owned(), 50)
  let capacity = match body.get("capacity") {
    None | Some(Null) => 6
    Some(v) =>
      match parse_strict_int(v) {
        Some(c) if c >= 1 && c <= 10_000 => c
        _ => raise app_err(400, "容纳人数必须为正整数", code="INVALID_CAPACITY")
      }
  }
  let open_start = json_str(body, "openStart", "08:00").trim().to_owned()
  let open_end = json_str(body, "openEnd", "20:00").trim().to_owned()
  validate_open_range(open_start, open_end)
  let tags = sanitize_tags(json_str_array_val(body.get("tags")))
  let description = clip_chars(json_str(body, "description", "").trim().to_owned(), 500)
  let image_url = clip_chars(json_str(body, "imageUrl", "").trim().to_owned(), 500)
  let enabled : Int32 = match body.get("enabled") {
    Some(False) => 0
    _ => 1
  }
  let sort_order : Int32 = match body.get("sortOrder") {
    Some(v) => parse_strict_int(v).unwrap_or(0)
    None => 0
  }
  let tok = if display_token != "" {
    display_token
  } else {
    fallback_hex_token(16)
  }
  let now = now_ms.unwrap_or(@plugin_kit.now_ms())

  let stmt = prepare_stmt(
    self.conn,
    "INSERT INTO rooms (\n" +
    "  name, floor, capacity, tags, description, image_url,\n" +
    "  open_start, open_end, enabled, sort_order, display_token,\n" +
    "  created_by, created_at, updated_at\n" +
    ") VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
  )
  bind_str(stmt, 1, name)
  bind_str(stmt, 2, floor)
  bind_int(stmt, 3, capacity)
  bind_str(stmt, 4, Json::array(tags.map(Json::string)).stringify())
  bind_str(stmt, 5, description)
  bind_str(stmt, 6, image_url)
  bind_str(stmt, 7, open_start)
  bind_str(stmt, 8, open_end)
  bind_int(stmt, 9, enabled)
  bind_int(stmt, 10, sort_order)
  bind_str(stmt, 11, tok)
  bind_int(stmt, 12, created_by)
  bind_int64(stmt, 13, now)
  bind_int64(stmt, 14, now)
  step_and_finalize(stmt)

  let id = last_insert_id(self.conn)
  match self.get_room_by_id(id) {
    Some(r) => r
    None => raise app_err(500, "创建会议室后读取失败", code="INTERNAL_ERROR")
  }
}

///|
pub fn Store::update_room(
  self : Store,
  id : Int32,
  body : Map[String, Json],
  new_display_token~ : String = "",
  now_ms? : Int64,
) -> RoomRow raise AppErr {
  let existing = match self.get_room_by_id(id) {
    Some(r) => r
    None => raise app_err(404, "会议室不存在", code="ROOM_NOT_FOUND")
  }
  let name = match json_opt_str(body, "name") {
    Some(s) => s.trim().to_owned()
    None => existing.name
  }
  if name == "" || name.length() > 100 {
    raise app_err(400, "会议室名称不能为空且不超过 100 字", code="INVALID_ROOM_NAME")
  }
  let floor = match json_opt_str(body, "floor") {
    Some(s) => clip_chars(s.trim().to_owned(), 50)
    None => existing.floor
  }
  let capacity = match body.get("capacity") {
    None => existing.capacity
    Some(v) =>
      match parse_strict_int(v) {
        Some(c) if c >= 1 && c <= 10_000 => c
        _ => raise app_err(400, "容纳人数必须为正整数", code="INVALID_CAPACITY")
      }
  }
  let open_start = match json_opt_str(body, "openStart") {
    Some(s) => s.trim().to_owned()
    None => existing.open_start
  }
  let open_end = match json_opt_str(body, "openEnd") {
    Some(s) => s.trim().to_owned()
    None => existing.open_end
  }
  validate_open_range(open_start, open_end)
  let tags = match body.get("tags") {
    Some(_) => sanitize_tags(json_str_array_val(body.get("tags")))
    None => existing.tags
  }
  let description = match json_opt_str(body, "description") {
    Some(s) => clip_chars(s.trim().to_owned(), 500)
    None => existing.description
  }
  let image_url = match json_opt_str(body, "imageUrl") {
    Some(s) => clip_chars(s.trim().to_owned(), 500)
    None => existing.image_url
  }
  let enabled : Int32 = match json_opt_bool(body, "enabled") {
    Some(b) => if b { 1 } else { 0 }
    None => if existing.enabled { 1 } else { 0 }
  }
  let sort_order = match body.get("sortOrder") {
    Some(v) => parse_strict_int(v).unwrap_or(existing.sort_order)
    None => existing.sort_order
  }
  let display_token = if json_bool(body, "regenerateDisplayToken", false) {
    if new_display_token != "" {
      new_display_token
    } else {
      fallback_hex_token(16)
    }
  } else {
    existing.display_token
  }
  let now = now_ms.unwrap_or(@plugin_kit.now_ms())

  let stmt = prepare_stmt(
    self.conn,
    "UPDATE rooms SET name = ?1, floor = ?2, capacity = ?3, tags = ?4, description = ?5,\n" +
    "  image_url = ?6, open_start = ?7, open_end = ?8, enabled = ?9,\n" +
    "  sort_order = ?10, display_token = ?11, updated_at = ?12 WHERE id = ?13",
  )
  bind_str(stmt, 1, name)
  bind_str(stmt, 2, floor)
  bind_int(stmt, 3, capacity)
  bind_str(stmt, 4, Json::array(tags.map(Json::string)).stringify())
  bind_str(stmt, 5, description)
  bind_str(stmt, 6, image_url)
  bind_str(stmt, 7, open_start)
  bind_str(stmt, 8, open_end)
  bind_int(stmt, 9, enabled)
  bind_int(stmt, 10, sort_order)
  bind_str(stmt, 11, display_token)
  bind_int64(stmt, 12, now)
  bind_int(stmt, 13, id)
  step_and_finalize(stmt)

  match self.get_room_by_id(id) {
    Some(r) => r
    None => raise app_err(404, "会议室不存在", code="ROOM_NOT_FOUND")
  }
}

///|
/// Delete a room inside BEGIN IMMEDIATE tx (rejecting if active confirmed bookings exist).
/// Returns booking IDs that belonged to the room so caller can remove disk recording dirs.
pub fn Store::delete_room(
  self : Store,
  id : Int32,
  now_ms? : Int64,
) -> Array[Int32] raise AppErr {
  let now = now_ms.unwrap_or(@plugin_kit.now_ms())
  self.with_immediate_tx(() => {
    if self.get_room_by_id(id) is None {
      raise app_err(404, "会议室不存在", code="ROOM_NOT_FOUND")
    }
    let active_stmt = prepare_stmt(
      self.conn,
      "SELECT COUNT(*) FROM bookings WHERE room_id = ?1 AND status = 'confirmed' AND end_ms > ?2",
    )
    bind_int(active_stmt, 1, id)
    bind_int64(active_stmt, 2, now)
    let mut active_cnt : Int32 = 0
    if (active_stmt.step() catch { _ => false }) {
      active_cnt = col_int(active_stmt, 0)
    }
    active_stmt.finalize() catch { _ => () }
    if active_cnt > 0 {
      let details : Map[String, Json] = Map([])
      details["activeCount"] = Json::number(active_cnt.to_double())
      raise app_err(
        409,
        "该会议室仍有 \{active_cnt} 场未结束的已确认预约，请先取消后再删除",
        code="ROOM_HAS_ACTIVE_BOOKINGS",
        details=Json::object(details),
      )
    }
    let bids : Array[Int32] = []
    let bstmt = prepare_stmt(
      self.conn,
      "SELECT id FROM bookings WHERE room_id = ?1",
    )
    bind_int(bstmt, 1, id)
    while (bstmt.step() catch { _ => false }) {
      bids.push(col_int(bstmt, 0))
    }
    bstmt.finalize() catch { _ => () }

    let del = prepare_stmt(self.conn, "DELETE FROM rooms WHERE id = ?1")
    bind_int(del, 1, id)
    step_and_finalize(del)
    bids
  })
}

///|
// ---- bookings ----

fn parse_attendee_ids_json(raw : String) -> Array[Int32] {
  let parsed = @json.parse(raw) catch { _ => return [] }
  match parsed {
    Array(arr) => {
      let out : Array[Int32] = []
      for v in arr {
        let id = match v {
          Number(n, ..) => n.to_int()
          String(s) => @string.parse_int(s.trim().to_owned()) catch { _ => 0 }
          _ => 0
        }
        if id > 0 && !out.contains(id) {
          out.push(id)
        }
      }
      out
    }
    _ => []
  }
}

///|
fn parse_attendee_names_json(raw : String) -> Map[String, String] {
  let out : Map[String, String] = Map([])
  let parsed = @json.parse(raw) catch { _ => return out }
  match parsed {
    Object(m) =>
      for k, v in m {
        if v is String(s) {
          out[k] = s
        }
      }
    _ => ()
  }
  out
}

///|
fn encode_attendee_ids(ids : Array[Int32]) -> String {
  Json::array(ids.map(fn(x) { Json::number(x.to_double()) })).stringify()
}

///|
fn encode_attendee_names(names : Map[String, String]) -> String {
  let obj : Map[String, Json] = Map([])
  for k, v in names {
    obj[k] = Json::string(v)
  }
  Json::object(obj).stringify()
}

///|
const BOOKING_JOIN_SELECT : String = "SELECT b.id, b.room_id, b.series_id, b.title, b.start_ms, b.end_ms, b.organizer_id, b.organizer_name, b.attendee_ids, b.attendee_names, b.agenda, b.is_private, b.remind_minutes, b.reminded_at, b.with_video, b.meeting_url, b.status, b.checked_in_at, b.checked_in_by, b.source, b.created_at, b.updated_at, r.name AS room_name, r.floor AS room_floor FROM bookings b LEFT JOIN rooms r ON r.id = b.room_id"

///|
fn read_booking_row(stmt : @sqlite3.Statement, has_room_cols : Bool) -> BookingRow {
  {
    id: col_int(stmt, 0),
    room_id: col_int(stmt, 1),
    series_id: col_opt_str(stmt, 2),
    title: col_str(stmt, 3),
    start_ms: col_int64(stmt, 4),
    end_ms: col_int64(stmt, 5),
    organizer_id: col_int(stmt, 6),
    organizer_name: col_str(stmt, 7),
    attendee_ids: parse_attendee_ids_json(col_str(stmt, 8)),
    attendee_names: parse_attendee_names_json(col_str(stmt, 9)),
    agenda: col_str(stmt, 10),
    is_private: col_int(stmt, 11) == 1,
    remind_minutes: col_int(stmt, 12),
    reminded_at: col_opt_int64(stmt, 13),
    with_video: col_int(stmt, 14) == 1,
    meeting_url: col_str(stmt, 15),
    status: col_str(stmt, 16),
    checked_in_at: col_opt_int64(stmt, 17),
    checked_in_by: col_opt_int(stmt, 18),
    source: col_str(stmt, 19),
    created_at: col_int64(stmt, 20),
    updated_at: col_int64(stmt, 21),
    room_name: if has_room_cols { col_opt_str(stmt, 22) } else { None },
    room_floor: if has_room_cols { col_opt_str(stmt, 23) } else { None },
  }
}

///|
pub fn Store::get_booking_by_id(
  self : Store,
  id : Int32,
) -> BookingRow? raise AppErr {
  let stmt = prepare_stmt(
    self.conn,
    "\{BOOKING_JOIN_SELECT} WHERE b.id = ?1 LIMIT 1",
  )
  bind_int(stmt, 1, id)
  let mut res : BookingRow? = None
  try {
    if stmt.step() {
      res = Some(read_booking_row(stmt, true))
    }
  } catch {
    e => {
      stmt.finalize() catch { _ => () }
      raise app_err(500, "SQL step failed: \{@debug.to_string(e)}", code="INTERNAL_ERROR")
    }
  }
  stmt.finalize() catch { _ => () }
  res
}

///|
fn booking_to_conflict(row : BookingRow, viewer : AuthUser?) -> ConflictInfo {
  let visible = row.can_view_private(viewer)
  {
    id: row.id,
    title: if visible { row.title } else { "" },
    start_ms: row.start_ms,
    end_ms: row.end_ms,
    organizer_name: row.organizer_name,
    is_private: row.is_private,
  }
}

///|
fn Store::find_conflict(
  self : Store,
  room_id : Int32,
  start_ms : Int64,
  end_ms : Int64,
  exclude_id~ : Int32? = None,
) -> BookingRow? raise AppErr {
  let sql = match exclude_id {
    Some(_) =>
      "\{BOOKING_JOIN_SELECT} WHERE b.room_id = ?1 AND b.id != ?4 AND b.status = 'confirmed' AND b.start_ms < ?2 AND b.end_ms > ?3 ORDER BY b.start_ms ASC LIMIT 1"
    None =>
      "\{BOOKING_JOIN_SELECT} WHERE b.room_id = ?1 AND b.status = 'confirmed' AND b.start_ms < ?2 AND b.end_ms > ?3 ORDER BY b.start_ms ASC LIMIT 1"
  }
  let stmt = prepare_stmt(self.conn, sql)
  bind_int(stmt, 1, room_id)
  bind_int64(stmt, 2, end_ms)
  bind_int64(stmt, 3, start_ms)
  if exclude_id is Some(ex) {
    bind_int(stmt, 4, ex)
  }
  let mut res : BookingRow? = None
  try {
    if stmt.step() {
      res = Some(read_booking_row(stmt, true))
    }
  } catch {
    e => {
      stmt.finalize() catch { _ => () }
      raise app_err(500, "SQL step failed: \{@debug.to_string(e)}", code="INTERNAL_ERROR")
    }
  }
  stmt.finalize() catch { _ => () }
  res
}

///|
fn build_occurrence_slots(
  start_ms : Int64,
  end_ms : Int64,
  repeat : String,
  repeat_count : Int32,
  tz_offset : Int32?,
  default_tz : String,
) -> Array[(Int64, Int64)] {
  let duration = end_ms - start_ms
  let slots : Array[(Int64, Int64)] = [(start_ms, end_ms)]
  if repeat == "none" || repeat_count <= 1 {
    return slots
  }
  let mut cur_start = start_ms
  while slots.length() < repeat_count.to_int() {
    if repeat == "weekly" {
      cur_start += 7L * 86_400_000L
      slots.push((cur_start, cur_start + duration))
    } else {
      cur_start += 86_400_000L
      let dow = get_local_date_parts(cur_start, tz_offset~, default_tz~).day_of_week
      if dow != 0 && dow != 6 {
        slots.push((cur_start, cur_start + duration))
      }
    }
  }
  slots
}

///|
fn validate_booking_slot(
  start_ms : Int64,
  end_ms : Int64,
  room : RoomRow,
  settings : GlobalSettings,
  now_ms : Int64,
  tz_offset : Int32?,
  default_tz : String,
) -> Unit raise AppErr {
  if start_ms <= 0L || end_ms <= 0L || start_ms >= end_ms {
    raise app_err(400, "结束时间必须晚于开始时间", code="INVALID_TIME_RANGE")
  }
  let duration_ms = end_ms - start_ms
  if duration_ms < 60_000L {
    raise app_err(400, "预订时长不能少于 1 分钟", code="DURATION_TOO_SHORT")
  }
  if duration_ms > settings.max_duration_minutes.to_int64() * 60_000L {
    raise app_err(
      400,
      "单次预订时长不能超过 \{settings.max_duration_minutes} 分钟",
      code="DURATION_EXCEEDED",
    )
  }
  if end_ms <= now_ms {
    raise app_err(400, "不能预订已经结束的过去时段", code="TIME_IN_PAST")
  }
  let max_future_ms = now_ms + settings.max_advance_days.to_int64() * 86_400_000L
  if start_ms > max_future_ms {
    raise app_err(
      400,
      "最多只能提前 \{settings.max_advance_days} 天预订会议室",
      code="ADVANCE_DAYS_EXCEEDED",
    )
  }
  if !is_within_open_hours(
    start_ms,
    end_ms,
    room.open_start,
    room.open_end,
    tz_offset~,
    default_tz~,
  ) {
    raise app_err(
      400,
      "所选时段超出会议室开放时间（\{room.open_start}-\{room.open_end}）",
      code="OUTSIDE_OPEN_HOURS",
    )
  }
}

///|
pub fn Store::list_bookings(
  self : Store,
  viewer : AuthUser,
  date~ : String? = None,
  tz_offset~ : Int32? = None,
  from_ms~ : Int64? = None,
  to_ms~ : Int64? = None,
  room_id~ : Int32? = None,
  mine~ : Bool = false,
  include_cancelled~ : Bool = false,
) -> Array[BookingRow] raise AppErr {
  let mut range_start = from_ms
  let mut range_end = to_ms
  if date is Some(d) && d != "" {
    match day_range_ms(d, tz_offset~, default_tz=self.default_tz) {
      Some((s, e)) => {
        range_start = Some(s)
        range_end = Some(e)
      }
      None =>
        raise app_err(400, "date 参数格式必须为 YYYY-MM-DD", code="INVALID_DATE")
    }
  }
  if range_start is Some(rs) && range_end is Some(re) {
    if rs >= re {
      raise app_err(
        400,
        "时间区间无效（fromMs 必须小于 toMs）",
        code="INVALID_TIME_RANGE",
      )
    }
  }

  let where_parts : Array[String] = []
  let bind_vals : Array[@sqlite3.Value] = []
  let mut next_idx : Int32 = 1

  match (range_start, range_end) {
    (Some(rs), Some(re)) => {
      where_parts.push("b.start_ms < ?\{next_idx} AND b.end_ms > ?\{next_idx + 1}")
      bind_vals.push(@sqlite3.Integer(re))
      bind_vals.push(@sqlite3.Integer(rs))
      next_idx += 2
    }
    (Some(rs), None) => {
      where_parts.push("b.end_ms > ?\{next_idx}")
      bind_vals.push(@sqlite3.Integer(rs))
      next_idx += 1
    }
    (None, Some(re)) => {
      where_parts.push("b.start_ms < ?\{next_idx}")
      bind_vals.push(@sqlite3.Integer(re))
      next_idx += 1
    }
    (None, None) => ()
  }

  if room_id is Some(rid) {
    where_parts.push("b.room_id = ?\{next_idx}")
    bind_vals.push(@sqlite3.Integer(rid.to_int64()))
    next_idx += 1
  }

  if !include_cancelled {
    where_parts.push("b.status IN ('confirmed', 'ended_early')")
  }

  let where_sql = if where_parts.is_empty() {
    ""
  } else {
    let buf = StringBuilder()
    buf.write_string(" WHERE ")
    for i, part in where_parts {
      if i > 0 {
        buf.write_string(" AND ")
      }
      buf.write_string(part)
    }
    buf.to_string()
  }

  let sql = "\{BOOKING_JOIN_SELECT}\{where_sql} ORDER BY b.start_ms ASC, b.id ASC"
  let stmt = prepare_stmt(self.conn, sql)
  for i, val in bind_vals {
    stmt.bind(index=(i + 1).to_int(), val) catch { _ => () }
  }

  let out : Array[BookingRow] = []
  try {
    while stmt.step() {
      let row = read_booking_row(stmt, true)
      if mine {
        if row.organizer_id == viewer.userid ||
          row.attendee_ids.contains(viewer.userid) {
          out.push(row)
        }
      } else {
        out.push(row)
      }
    }
  } catch {
    e => {
      stmt.finalize() catch { _ => () }
      raise app_err(500, "SQL step failed: \{@debug.to_string(e)}", code="INTERNAL_ERROR")
    }
  }
  stmt.finalize() catch { _ => () }
  out
}

///|
pub fn Store::find_available_rooms(
  self : Store,
  start_ms : Int64,
  end_ms : Int64,
  min_capacity~ : Int32? = None,
  tag~ : String? = None,
  floor~ : String? = None,
) -> Array[RoomRow] raise AppErr {
  if start_ms <= 0L || end_ms <= 0L || start_ms >= end_ms {
    raise app_err(
      400,
      "查询空闲会议室需要有效的开始与结束时间",
      code="INVALID_TIME_RANGE",
    )
  }
  let stmt = prepare_stmt(
    self.conn,
    "SELECT \{ROOM_SELECT_COLS} FROM rooms r\n" +
    "WHERE r.enabled = 1\n" +
    "  AND NOT EXISTS (\n" +
    "    SELECT 1 FROM bookings b\n" +
    "    WHERE b.room_id = r.id AND b.status = 'confirmed' AND b.start_ms < ?1 AND b.end_ms > ?2\n" +
    "  )\n" +
    "ORDER BY r.sort_order ASC, r.id ASC",
  )
  bind_int64(stmt, 1, end_ms)
  bind_int64(stmt, 2, start_ms)
  let tag_filter = match tag {
    Some(s) => s.trim().to_owned()
    None => ""
  }
  let floor_filter = match floor {
    Some(s) => s.trim().to_owned().to_lower()
    None => ""
  }
  let out : Array[RoomRow] = []
  try {
    while stmt.step() {
      let room = read_room_row(stmt)
      if min_capacity is Some(mc) && room.capacity < mc {
        continue
      }
      if tag_filter != "" && !room.tags.contains(tag_filter) {
        continue
      }
      if floor_filter != "" && room.floor.trim().to_owned().to_lower() != floor_filter {
        continue
      }
      out.push(room)
    }
  } catch {
    e => {
      stmt.finalize() catch { _ => () }
      raise app_err(500, "SQL step failed: \{@debug.to_string(e)}", code="INTERNAL_ERROR")
    }
  }
  stmt.finalize() catch { _ => () }
  out
}

///|
pub(all) struct CreateBookingsResult {
  item : BookingRow
  items : Array[BookingRow]
  skipped_dates : Array[String]
  room : RoomRow
}

///|
pub fn Store::create_bookings(
  self : Store,
  room_id : Int32,
  title_raw : String,
  start_ms : Int64,
  end_ms : Int64,
  actor : AuthUser,
  attendee_ids~ : Array[Int32] = [],
  attendee_names~ : Map[String, String] = Map([]),
  agenda~ : String = "",
  is_private~ : Bool = false,
  remind_minutes~ : Int32 = 15,
  with_video~ : Bool = false,
  meeting_url~ : String = "",
  repeat~ : String = "none",
  repeat_count~ : Int32 = 1,
  skip_conflicts~ : Bool = false,
  source~ : String = "app",
  tz_offset~ : Int32? = None,
  series_uuid~ : String = "",
  now_ms? : Int64,
) -> CreateBookingsResult raise AppErr {
  let now = now_ms.unwrap_or(@plugin_kit.now_ms())
  let title = title_raw.trim().to_owned()
  if title == "" || title.length() > 200 {
    raise app_err(400, "会议主题不能为空且不超过 200 字", code="INVALID_TITLE")
  }
  if room_id <= 0 {
    raise app_err(400, "请选择有效的会议室", code="INVALID_ROOM_ID")
  }
  if repeat != "none" && repeat != "workdays" && repeat != "weekly" {
    raise app_err(400, "repeat 仅支持 none / workdays / weekly", code="INVALID_REPEAT")
  }
  let eff_count = if repeat == "none" { 1 } else { repeat_count }
  if eff_count < 1 || eff_count > 12 {
    raise app_err(400, "repeatCount 必须为 1~12 的整数", code="INVALID_REPEAT_COUNT")
  }
  if remind_minutes < 0 || remind_minutes > 1440 {
    raise app_err(400, "remindMinutes 必须为 0~1440 的整数", code="INVALID_REMIND_MINUTES")
  }
  let eff_source = if source == "ai" || source == "display" { source } else { "app" }
  let clean_agenda = clip_chars(agenda.trim().to_owned(), 2000)
  let clean_url = clip_chars(meeting_url.trim().to_owned(), 500)
  let clean_attendees : Array[Int32] = []
  for uid in attendee_ids {
    if uid > 0 && !clean_attendees.contains(uid) {
      clean_attendees.push(uid)
    }
  }

  let settings = self.get_global_settings()
  let slots = build_occurrence_slots(
    start_ms,
    end_ms,
    repeat,
    eff_count,
    tz_offset,
    self.default_tz,
  )

  self.with_immediate_tx(() => {
    let room = match self.get_room_by_id(room_id) {
      Some(r) => r
      None => raise app_err(404, "会议室不存在", code="ROOM_NOT_FOUND")
    }
    if !room.enabled {
      raise app_err(400, "该会议室当前处于停用状态，无法预订", code="ROOM_DISABLED")
    }
    for slot in slots {
      validate_booking_slot(
        slot.0,
        slot.1,
        room,
        settings,
        now,
        tz_offset,
        self.default_tz,
      )
    }

    let to_insert : Array[(Int64, Int64)] = []
    let skipped_dates : Array[String] = []
    let mut first_conflict : ConflictInfo? = None

    for slot in slots {
      match self.find_conflict(room_id, slot.0, slot.1) {
        Some(hit) => {
          let info = booking_to_conflict(hit, Some(actor))
          if first_conflict is None {
            first_conflict = Some(info)
          }
          if repeat != "none" && eff_count > 1 && skip_conflicts {
            skipped_dates.push(
              format_local_date(slot.0, tz_offset~, default_tz=self.default_tz),
            )
            continue
          }
          raise app_err(
            409,
            "该会议室在所选时段已被预订",
            code="BOOKING_CONFLICT",
            conflict=info,
          )
        }
        None => to_insert.push(slot)
      }
    }

    if to_insert.is_empty() {
      let extra : Map[String, Json] = Map([])
      extra["skippedDates"] = Json::array(skipped_dates.map(Json::string))
      raise app_err(
        409,
        "所选周期内所有时段均存在冲突，未能创建预约",
        code="BOOKING_CONFLICT",
        conflict?=first_conflict,
        extra~,
      )
    }

    let series_id : String? = if repeat != "none" && eff_count > 1 {
      Some(
        if series_uuid != "" {
          series_uuid
        } else {
          format_uuid_from_hex32(fallback_hex_token(16))
        },
      )
    } else {
      None
    }
    let att_ids_json = encode_attendee_ids(clean_attendees)
    let att_names_json = encode_attendee_names(attendee_names)
    let created_items : Array[BookingRow] = []

    for slot in to_insert {
      let stmt = prepare_stmt(
        self.conn,
        "INSERT INTO bookings (\n" +
        "  room_id, series_id, title, start_ms, end_ms,\n" +
        "  organizer_id, organizer_name, attendee_ids, attendee_names,\n" +
        "  agenda, is_private, remind_minutes, reminded_at,\n" +
        "  with_video, meeting_url, status, checked_in_at, checked_in_by,\n" +
        "  source, created_at, updated_at\n" +
        ") VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, NULL, ?13, ?14, 'confirmed', NULL, NULL, ?15, ?16, ?17)",
      )
      bind_int(stmt, 1, room_id)
      bind_opt_str(stmt, 2, series_id)
      bind_str(stmt, 3, title)
      bind_int64(stmt, 4, slot.0)
      bind_int64(stmt, 5, slot.1)
      bind_int(stmt, 6, actor.userid)
      bind_str(stmt, 7, actor.nickname)
      bind_str(stmt, 8, att_ids_json)
      bind_str(stmt, 9, att_names_json)
      bind_str(stmt, 10, clean_agenda)
      bind_int(stmt, 11, if is_private { 1 } else { 0 })
      bind_int(stmt, 12, remind_minutes)
      bind_int(stmt, 13, if with_video { 1 } else { 0 })
      bind_str(stmt, 14, clean_url)
      bind_str(stmt, 15, eff_source)
      bind_int64(stmt, 16, now)
      bind_int64(stmt, 17, now)
      step_and_finalize(stmt)

      let new_id = last_insert_id(self.conn)
      if self.get_booking_by_id(new_id) is Some(row) {
        created_items.push(row)
      }
    }

    { item: created_items[0], items: created_items, skipped_dates, room }
  })
}

///|
pub(all) struct UpdateBookingResult {
  item : BookingRow
  room : RoomRow
  previous_attendee_ids : Array[Int32]
}

///|
pub fn Store::update_booking(
  self : Store,
  id : Int32,
  actor : AuthUser,
  room_id~ : Int32? = None,
  title~ : String? = None,
  start_ms~ : Int64? = None,
  end_ms~ : Int64? = None,
  attendee_ids~ : Array[Int32]? = None,
  attendee_names~ : Map[String, String]? = None,
  agenda~ : String? = None,
  is_private~ : Bool? = None,
  remind_minutes~ : Int32? = None,
  with_video~ : Bool? = None,
  meeting_url~ : String? = None,
  tz_offset~ : Int32? = None,
  now_ms? : Int64,
) -> UpdateBookingResult raise AppErr {
  let now = now_ms.unwrap_or(@plugin_kit.now_ms())
  let settings = self.get_global_settings()

  self.with_immediate_tx(() => {
    let existing = match self.get_booking_by_id(id) {
      Some(b) => b
      None => raise app_err(404, "预约不存在", code="BOOKING_NOT_FOUND")
    }
    if !actor.is_admin && existing.organizer_id != actor.userid {
      raise app_err(403, "仅预约发起人或管理员可修改该预约", code="FORBIDDEN")
    }
    if existing.status != "confirmed" {
      raise app_err(400, "仅可修改已确认状态的预约", code="BOOKING_NOT_EDITABLE")
    }
    let next_room_id = room_id.unwrap_or(existing.room_id)
    let room = match self.get_room_by_id(next_room_id) {
      Some(r) => r
      None => raise app_err(404, "目标会议室不存在", code="ROOM_NOT_FOUND")
    }
    if !room.enabled {
      raise app_err(400, "目标会议室当前处于停用状态", code="ROOM_DISABLED")
    }
    let next_title = match title {
      Some(t) => t.trim().to_owned()
      None => existing.title
    }
    if next_title == "" || next_title.length() > 200 {
      raise app_err(400, "会议主题不能为空且不超过 200 字", code="INVALID_TITLE")
    }
    let next_start = start_ms.unwrap_or(existing.start_ms)
    let next_end = end_ms.unwrap_or(existing.end_ms)
    if next_start != existing.start_ms ||
      next_end != existing.end_ms ||
      next_room_id != existing.room_id {
      validate_booking_slot(
        next_start,
        next_end,
        room,
        settings,
        now,
        tz_offset,
        self.default_tz,
      )
    }
    let next_remind = remind_minutes.unwrap_or(existing.remind_minutes)
    if next_remind < 0 || next_remind > 1440 {
      raise app_err(400, "remindMinutes 必须为 0~1440 的整数", code="INVALID_REMIND_MINUTES")
    }
    match self.find_conflict(next_room_id, next_start, next_end, exclude_id=Some(id)) {
      Some(hit) =>
        raise app_err(
          409,
          "该会议室在目标时段已被预订",
          code="BOOKING_CONFLICT",
          conflict=booking_to_conflict(hit, Some(actor)),
        )
      None => ()
    }

    let next_attendees = match attendee_ids {
      Some(arr) => {
        let clean : Array[Int32] = []
        for uid in arr {
          if uid > 0 && !clean.contains(uid) {
            clean.push(uid)
          }
        }
        clean
      }
      None => existing.attendee_ids
    }
    let next_names = attendee_names.unwrap_or(existing.attendee_names)
    let next_agenda = match agenda {
      Some(a) => clip_chars(a.trim().to_owned(), 2000)
      None => existing.agenda
    }
    let next_private = is_private.unwrap_or(existing.is_private)
    let next_video = with_video.unwrap_or(existing.with_video)
    let next_url = match meeting_url {
      Some(u) => clip_chars(u.trim().to_owned(), 500)
      None => existing.meeting_url
    }
    let next_reminded_at : Int64? = if next_start != existing.start_ms ||
      next_remind != existing.remind_minutes {
      None
    } else {
      existing.reminded_at
    }

    let stmt = prepare_stmt(
      self.conn,
      "UPDATE bookings SET room_id = ?1, title = ?2, start_ms = ?3, end_ms = ?4,\n" +
      "  attendee_ids = ?5, attendee_names = ?6, agenda = ?7,\n" +
      "  is_private = ?8, remind_minutes = ?9, reminded_at = ?10,\n" +
      "  with_video = ?11, meeting_url = ?12, updated_at = ?13 WHERE id = ?14",
    )
    bind_int(stmt, 1, next_room_id)
    bind_str(stmt, 2, next_title)
    bind_int64(stmt, 3, next_start)
    bind_int64(stmt, 4, next_end)
    bind_str(stmt, 5, encode_attendee_ids(next_attendees))
    bind_str(stmt, 6, encode_attendee_names(next_names))
    bind_str(stmt, 7, next_agenda)
    bind_int(stmt, 8, if next_private { 1 } else { 0 })
    bind_int(stmt, 9, next_remind)
    bind_opt_int64(stmt, 10, next_reminded_at)
    bind_int(stmt, 11, if next_video { 1 } else { 0 })
    bind_str(stmt, 12, next_url)
    bind_int64(stmt, 13, now)
    bind_int(stmt, 14, id)
    step_and_finalize(stmt)

    let updated = match self.get_booking_by_id(id) {
      Some(b) => b
      None => raise app_err(404, "预约不存在", code="BOOKING_NOT_FOUND")
    }
    { item: updated, room, previous_attendee_ids: existing.attendee_ids }
  })
}

///|
pub(all) struct CancelBookingResult {
  item : BookingRow
  cancelled_ids : Array[Int32]
  room : RoomRow?
}

///|
pub fn Store::cancel_booking(
  self : Store,
  id : Int32,
  scope : String,
  actor : AuthUser,
  now_ms? : Int64,
) -> CancelBookingResult raise AppErr {
  let now = now_ms.unwrap_or(@plugin_kit.now_ms())
  self.with_immediate_tx(() => {
    let existing = match self.get_booking_by_id(id) {
      Some(b) => b
      None => raise app_err(404, "预约不存在", code="BOOKING_NOT_FOUND")
    }
    if !actor.is_admin && existing.organizer_id != actor.userid {
      raise app_err(403, "仅预约发起人或管理员可取消该预约", code="FORBIDDEN")
    }

    let cancelled_ids : Array[Int32] = []
    if scope == "series" && existing.series_id is Some(sid) && sid != "" {
      let find = prepare_stmt(
        self.conn,
        "SELECT id FROM bookings WHERE series_id = ?1 AND status = 'confirmed' AND (start_ms > ?2 OR id = ?3) ORDER BY start_ms ASC",
      )
      bind_str(find, 1, sid)
      bind_int64(find, 2, now)
      bind_int(find, 3, id)
      let targets : Array[Int32] = []
      while (find.step() catch { _ => false }) {
        targets.push(col_int(find, 0))
      }
      find.finalize() catch { _ => () }
      if targets.is_empty() {
        raise app_err(400, "该系列中无可取消的预约", code="BOOKING_NOT_CANCELLABLE")
      }
      for tid in targets {
        let u = prepare_stmt(
          self.conn,
          "UPDATE bookings SET status = 'cancelled', updated_at = ?1 WHERE id = ?2",
        )
        bind_int64(u, 1, now)
        bind_int(u, 2, tid)
        step_and_finalize(u)
        cancelled_ids.push(tid)
      }
    } else {
      if existing.status != "confirmed" {
        raise app_err(400, "该预约当前状态无法取消", code="BOOKING_NOT_CANCELLABLE")
      }
      let u = prepare_stmt(
        self.conn,
        "UPDATE bookings SET status = 'cancelled', updated_at = ?1 WHERE id = ?2",
      )
      bind_int64(u, 1, now)
      bind_int(u, 2, id)
      step_and_finalize(u)
      cancelled_ids.push(id)
    }

    let updated = match self.get_booking_by_id(id) {
      Some(b) => b
      None => raise app_err(404, "预约不存在", code="BOOKING_NOT_FOUND")
    }
    let room = self.get_room_by_id(existing.room_id)
    { item: updated, cancelled_ids, room }
  })
}

///|
pub fn Store::end_booking_early(
  self : Store,
  id : Int32,
  actor~ : AuthUser? = None,
  bypass_auth~ : Bool = false,
  now_ms? : Int64,
) -> BookingRow raise AppErr {
  let now = now_ms.unwrap_or(@plugin_kit.now_ms())
  self.with_immediate_tx(() => {
    let existing = match self.get_booking_by_id(id) {
      Some(b) => b
      None => raise app_err(404, "预约不存在", code="BOOKING_NOT_FOUND")
    }
    if !bypass_auth {
      match actor {
        Some(u) if u.is_admin || u.userid == existing.organizer_id => ()
        _ =>
          raise app_err(403, "仅预约发起人或管理员可提前结束该预约", code="FORBIDDEN")
      }
    }
    if existing.status != "confirmed" {
      raise app_err(400, "仅可提前结束已确认状态的预约", code="BOOKING_NOT_ACTIVE")
    }
    if now < existing.start_ms || now >= existing.end_ms {
      raise app_err(400, "仅可提前结束正在进行中的预约", code="BOOKING_NOT_IN_PROGRESS")
    }
    let min_end = existing.start_ms + 60_000L
    let clamped = if now > min_end { now } else { min_end }
    let new_end = if clamped < existing.end_ms { clamped } else { existing.end_ms }
    let u = prepare_stmt(
      self.conn,
      "UPDATE bookings SET end_ms = ?1, status = 'ended_early', updated_at = ?2 WHERE id = ?3",
    )
    bind_int64(u, 1, new_end)
    bind_int64(u, 2, now)
    bind_int(u, 3, id)
    step_and_finalize(u)
    match self.get_booking_by_id(id) {
      Some(b) => b
      None => raise app_err(404, "预约不存在", code="BOOKING_NOT_FOUND")
    }
  })
}

///|
pub fn Store::checkin_booking(
  self : Store,
  id : Int32,
  checked_in_by : Int32,
  actor~ : AuthUser? = None,
  bypass_auth~ : Bool = false,
  now_ms? : Int64,
) -> BookingRow raise AppErr {
  let now = now_ms.unwrap_or(@plugin_kit.now_ms())
  self.with_immediate_tx(() => {
    let existing = match self.get_booking_by_id(id) {
      Some(b) => b
      None => raise app_err(404, "预约不存在", code="BOOKING_NOT_FOUND")
    }
    if !bypass_auth {
      match actor {
        Some(u) if existing.is_participant(u) => ()
        _ => raise app_err(403, "仅发起人、参会人或管理员可签到", code="FORBIDDEN")
      }
    }
    if existing.status != "confirmed" {
      raise app_err(400, "仅可对已确认的预约签到", code="BOOKING_NOT_ACTIVE")
    }
    let earliest = existing.start_ms - 15L * 60_000L
    if now < earliest {
      raise app_err(400, "会议开始前 15 分钟起才可签到", code="CHECKIN_TOO_EARLY")
    }
    if now >= existing.end_ms {
      raise app_err(400, "会议已结束，无法签到", code="BOOKING_ALREADY_ENDED")
    }
    if existing.checked_in_at is Some(_) {
      return existing
    }
    let u = prepare_stmt(
      self.conn,
      "UPDATE bookings SET checked_in_at = ?1, checked_in_by = ?2, updated_at = ?3 WHERE id = ?4",
    )
    bind_int64(u, 1, now)
    bind_int(u, 2, checked_in_by)
    bind_int64(u, 3, now)
    bind_int(u, 4, id)
    step_and_finalize(u)
    match self.get_booking_by_id(id) {
      Some(b) => b
      None => raise app_err(404, "预约不存在", code="BOOKING_NOT_FOUND")
    }
  })
}

///|
// ---- Door Tablet Display ----

pub(all) struct DisplayState {
  room : RoomRow
  now_ms : Int64
  current_booking : BookingRow?
  next_booking : BookingRow?
  today_bookings : Array[BookingRow]
  auto_release_enabled : Bool
  auto_release_minutes : Int32
}

///|
pub fn DisplayState::to_json(self : DisplayState) -> Json {
  let settings_obj : Map[String, Json] = Map([])
  settings_obj["autoReleaseEnabled"] = Json::boolean(self.auto_release_enabled)
  settings_obj["autoReleaseMinutes"] = Json::number(
    self.auto_release_minutes.to_double(),
  )
  let obj : Map[String, Json] = Map([])
  obj["room"] = self.room.to_json(include_display_token=false)
  obj["nowMs"] = Json::number(self.now_ms.to_double())
  obj["currentBooking"] = match self.current_booking {
    Some(b) => b.to_display_json()
    None => Json::null()
  }
  obj["nextBooking"] = match self.next_booking {
    Some(b) => b.to_display_json()
    None => Json::null()
  }
  obj["todayBookings"] = Json::array(
    self.today_bookings.map(fn(b) { b.to_display_json() }),
  )
  obj["settings"] = Json::object(settings_obj)
  Json::object(obj)
}

///|
pub fn Store::get_display_state(
  self : Store,
  display_token : String,
  tz_offset~ : Int32? = None,
  now_ms? : Int64,
) -> DisplayState raise AppErr {
  let now = now_ms.unwrap_or(@plugin_kit.now_ms())
  let room = match self.get_room_by_display_token(display_token) {
    Some(r) => r
    None => raise app_err(404, "无效的门口屏访问令牌", code="DISPLAY_TOKEN_NOT_FOUND")
  }
  let (day_start, day_end) = today_range_ms(
    now,
    tz_offset~,
    default_tz=self.default_tz,
  )
  let stmt = prepare_stmt(
    self.conn,
    "\{BOOKING_JOIN_SELECT} WHERE b.room_id = ?1 AND b.status IN ('confirmed', 'ended_early') AND b.start_ms < ?2 AND b.end_ms > ?3 ORDER BY b.start_ms ASC, b.id ASC",
  )
  bind_int(stmt, 1, room.id)
  bind_int64(stmt, 2, day_end)
  bind_int64(stmt, 3, day_start)
  let today_rows : Array[BookingRow] = []
  try {
    while stmt.step() {
      today_rows.push(read_booking_row(stmt, true))
    }
  } catch {
    e => {
      stmt.finalize() catch { _ => () }
      raise app_err(500, "SQL step failed: \{@debug.to_string(e)}", code="INTERNAL_ERROR")
    }
  }
  stmt.finalize() catch { _ => () }

  let mut current_b : BookingRow? = None
  let mut next_b : BookingRow? = None
  for b in today_rows {
    if b.status == "confirmed" {
      if current_b is None && b.start_ms <= now && b.end_ms > now {
        current_b = Some(b)
      }
      if next_b is None && b.start_ms > now {
        next_b = Some(b)
      }
    }
  }
  let settings = self.get_global_settings()
  {
    room,
    now_ms: now,
    current_booking: current_b,
    next_booking: next_b,
    today_bookings: today_rows,
    auto_release_enabled: settings.auto_release_enabled,
    auto_release_minutes: settings.auto_release_minutes,
  }
}

///|
pub fn Store::quick_book_from_display(
  self : Store,
  display_token : String,
  duration_minutes : Int32,
  title_raw~ : String = "",
  now_ms? : Int64,
) -> BookingRow raise AppErr {
  let now = now_ms.unwrap_or(@plugin_kit.now_ms())
  if duration_minutes != 15 &&
    duration_minutes != 30 &&
    duration_minutes != 45 &&
    duration_minutes != 60 {
    raise app_err(400, "快速预订时长仅支持 15 / 30 / 45 / 60 分钟", code="INVALID_DURATION")
  }
  let t = clip_chars(title_raw.trim().to_owned(), 200)
  let title = if t == "" { "临时会议" } else { t }
  let start_ms = now
  let end_ms = now + duration_minutes.to_int64() * 60_000L

  self.with_immediate_tx(() => {
    let room = match self.get_room_by_display_token(display_token) {
      Some(r) => r
      None => raise app_err(404, "无效的门口屏访问令牌", code="DISPLAY_TOKEN_NOT_FOUND")
    }
    if !room.enabled {
      raise app_err(400, "该会议室当前处于停用状态", code="ROOM_DISABLED")
    }
    match self.find_conflict(room.id, start_ms, end_ms) {
      Some(hit) =>
        raise app_err(
          409,
          "与接下来的会议时段冲突，请缩短时长",
          code="BOOKING_CONFLICT",
          conflict=booking_to_conflict(hit, None),
        )
      None => ()
    }
    let stmt = prepare_stmt(
      self.conn,
      "INSERT INTO bookings (\n" +
      "  room_id, series_id, title, start_ms, end_ms,\n" +
      "  organizer_id, organizer_name, attendee_ids, attendee_names,\n" +
      "  agenda, is_private, remind_minutes, reminded_at,\n" +
      "  with_video, meeting_url, status, checked_in_at, checked_in_by,\n" +
      "  source, created_at, updated_at\n" +
      ") VALUES (?1, NULL, ?2, ?3, ?4, 0, '门口屏快速预订', '[]', '{}', '', 0, 0, NULL, 0, '', 'confirmed', ?5, 0, 'display', ?6, ?7)",
    )
    bind_int(stmt, 1, room.id)
    bind_str(stmt, 2, title)
    bind_int64(stmt, 3, start_ms)
    bind_int64(stmt, 4, end_ms)
    bind_int64(stmt, 5, now)
    bind_int64(stmt, 6, now)
    bind_int64(stmt, 7, now)
    step_and_finalize(stmt)

    let id = last_insert_id(self.conn)
    match self.get_booking_by_id(id) {
      Some(b) => b
      None => raise app_err(500, "快速预订创建失败", code="INTERNAL_ERROR")
    }
  })
}

///|
pub fn Store::checkin_from_display(
  self : Store,
  display_token : String,
  now_ms? : Int64,
) -> BookingRow raise AppErr {
  let now = now_ms.unwrap_or(@plugin_kit.now_ms())
  let room = match self.get_room_by_display_token(display_token) {
    Some(r) => r
    None => raise app_err(404, "无效的门口屏访问令牌", code="DISPLAY_TOKEN_NOT_FOUND")
  }
  let stmt = prepare_stmt(
    self.conn,
    "\{BOOKING_JOIN_SELECT} WHERE b.room_id = ?1 AND b.status = 'confirmed' AND b.start_ms <= ?2 AND b.end_ms > ?3 ORDER BY b.start_ms ASC LIMIT 1",
  )
  bind_int(stmt, 1, room.id)
  bind_int64(stmt, 2, now + 15L * 60_000L)
  bind_int64(stmt, 3, now)
  let mut target : BookingRow? = None
  if (stmt.step() catch { _ => false }) {
    target = Some(read_booking_row(stmt, true))
  }
  stmt.finalize() catch { _ => () }
  match target {
    None => raise app_err(404, "当前没有可签到的进行中预约", code="NO_ACTIVE_BOOKING")
    Some(b) => self.checkin_booking(b.id, 0, bypass_auth=true, now_ms=now)
  }
}

///|
pub fn Store::end_early_from_display(
  self : Store,
  display_token : String,
  now_ms? : Int64,
) -> BookingRow raise AppErr {
  let now = now_ms.unwrap_or(@plugin_kit.now_ms())
  let room = match self.get_room_by_display_token(display_token) {
    Some(r) => r
    None => raise app_err(404, "无效的门口屏访问令牌", code="DISPLAY_TOKEN_NOT_FOUND")
  }
  let stmt = prepare_stmt(
    self.conn,
    "\{BOOKING_JOIN_SELECT} WHERE b.room_id = ?1 AND b.status = 'confirmed' AND b.start_ms <= ?2 AND b.end_ms > ?3 ORDER BY b.start_ms ASC LIMIT 1",
  )
  bind_int(stmt, 1, room.id)
  bind_int64(stmt, 2, now)
  bind_int64(stmt, 3, now)
  let mut target : BookingRow? = None
  if (stmt.step() catch { _ => false }) {
    target = Some(read_booking_row(stmt, true))
  }
  stmt.finalize() catch { _ => () }
  match target {
    None => raise app_err(404, "当前没有进行中的预约", code="NO_ACTIVE_BOOKING")
    Some(b) => self.end_booking_early(b.id, bypass_auth=true, now_ms=now)
  }
}

///|
// ---- meeting_artifacts ----

fn normalize_artifact_kind(raw : String) -> String {
  if raw == "note" {
    "notes"
  } else if raw == "recording" ||
    raw == "transcript" ||
    raw == "notes" ||
    raw == "summary" {
    raw
  } else {
    "notes"
  }
}

///|
fn normalize_artifact_status(raw : String) -> String {
  if raw == "recording" ||
    raw == "uploaded" ||
    raw == "transcribing" ||
    raw == "ready" ||
    raw == "failed" {
    raw
  } else {
    "ready"
  }
}

///|
fn parse_meta_json_map(raw : String) -> Map[String, Json] {
  if raw == "" {
    return Map([])
  }
  let parsed = @json.parse(raw) catch { _ => return Map([]) }
  match parsed {
    Object(m) => m
    _ => Map([])
  }
}

///|
pub fn generate_stable_action_item_id(
  index : Int,
  title : String,
  owner_name~ : String = "",
  due_date~ : String = "",
  used_ids~ : Array[String] = [],
) -> String {
  let key = "\{index}|\{title.trim().to_owned()}|\{owner_name.trim().to_owned()}|\{due_date.trim().to_owned()}"
  let full_hash = @plugin_kit.sha256_hex(@utf8.encode(key))
  let short_hash = if full_hash.length() >= 8 {
    full_hash[:8].to_owned()
  } else {
    full_hash
  }
  let mut candidate = "act_\{short_hash}"
  let mut suffix = 1
  while used_ids.contains(candidate) {
    candidate = "act_\{short_hash}_\{suffix}"
    suffix += 1
  }
  candidate
}

///|
fn parse_action_items_json(raw : String) -> Array[ActionItem] {
  if raw == "" {
    return []
  }
  let parsed = @json.parse(raw) catch { _ => return [] }
  match parsed {
    Array(arr) => {
      let out : Array[ActionItem] = []
      for i, entry in arr {
        if entry is Object(m) {
          let title = json_str(m, "title", "").trim().to_owned()
          if title == "" {
            continue
          }
          let id_raw = json_str(m, "id", "").trim().to_owned()
          let id = if id_raw != "" {
            id_raw
          } else {
            generate_stable_action_item_id(i, title)
          }
          let owner_name = match json_opt_str(m, "ownerName") {
            Some(s) if s.trim().to_owned() != "" => Some(s.trim().to_owned())
            _ => None
          }
          let owner_id = match json_opt_int(m, "ownerId") {
            Some(uid) if uid > 0 => Some(uid)
            _ => None
          }
          let due_date = match json_opt_str(m, "dueDate") {
            Some(s) if s.trim().to_owned() != "" => Some(s.trim().to_owned())
            _ => None
          }
          let task_id = match json_opt_int(m, "taskId") {
            Some(tid) if tid > 0 => Some(tid)
            _ => None
          }
          out.push({
            id,
            title,
            owner_name,
            owner_id,
            due_date,
            task_created: json_bool(m, "taskCreated", false),
            task_id,
          })
        }
      }
      out
    }
    _ => []
  }
}

///|
fn encode_action_items(items : Array[ActionItem]) -> String {
  Json::array(items.map(fn(it) { it.to_json() })).stringify()
}

///|
const ARTIFACT_SELECT_COLS : String = "id, booking_id, kind, content, audio_url, action_items, status, error_msg, duration_sec, mime_type, file_size, meta_json, created_by, created_at, updated_at"

///|
fn read_artifact_row(stmt : @sqlite3.Statement) -> ArtifactRow {
  {
    id: col_int(stmt, 0),
    booking_id: col_int(stmt, 1),
    kind: normalize_artifact_kind(col_str(stmt, 2)),
    content: col_str(stmt, 3),
    audio_url: col_str(stmt, 4),
    action_items: parse_action_items_json(col_str(stmt, 5)),
    status: normalize_artifact_status(col_str(stmt, 6)),
    error_msg: col_str(stmt, 7),
    duration_sec: col_int(stmt, 8),
    mime_type: col_str(stmt, 9),
    file_size: col_int64(stmt, 10),
    meta: parse_meta_json_map(col_str(stmt, 11)),
    created_by: col_int(stmt, 12),
    created_at: col_int64(stmt, 13),
    updated_at: col_int64(stmt, 14),
  }
}

///|
pub fn Store::get_artifact_by_id(
  self : Store,
  id : Int32,
) -> ArtifactRow? raise AppErr {
  let stmt = prepare_stmt(
    self.conn,
    "SELECT \{ARTIFACT_SELECT_COLS} FROM meeting_artifacts WHERE id = ?1 LIMIT 1",
  )
  bind_int(stmt, 1, id)
  let mut res : ArtifactRow? = None
  try {
    if stmt.step() {
      res = Some(read_artifact_row(stmt))
    }
  } catch {
    e => {
      stmt.finalize() catch { _ => () }
      raise app_err(500, "SQL step failed: \{@debug.to_string(e)}", code="INTERNAL_ERROR")
    }
  }
  stmt.finalize() catch { _ => () }
  res
}

///|
pub fn Store::list_artifacts_by_booking(
  self : Store,
  booking_id : Int32,
) -> Array[ArtifactRow] raise AppErr {
  let stmt = prepare_stmt(
    self.conn,
    "SELECT \{ARTIFACT_SELECT_COLS} FROM meeting_artifacts WHERE booking_id = ?1 ORDER BY created_at ASC, id ASC",
  )
  bind_int(stmt, 1, booking_id)
  let out : Array[ArtifactRow] = []
  try {
    while stmt.step() {
      out.push(read_artifact_row(stmt))
    }
  } catch {
    e => {
      stmt.finalize() catch { _ => () }
      raise app_err(500, "SQL step failed: \{@debug.to_string(e)}", code="INTERNAL_ERROR")
    }
  }
  stmt.finalize() catch { _ => () }
  out
}

///|
pub fn Store::create_artifact(
  self : Store,
  booking_id : Int32,
  kind : String,
  content~ : String = "",
  audio_url~ : String = "",
  action_items~ : Array[ActionItem] = [],
  status~ : String = "ready",
  error_msg~ : String = "",
  duration_sec~ : Int32 = 0,
  mime_type~ : String = "",
  file_size~ : Int64 = 0L,
  meta~ : Map[String, Json] = Map([]),
  created_by~ : Int32 = 0,
  now_ms? : Int64,
) -> ArtifactRow raise AppErr {
  let now = now_ms.unwrap_or(@plugin_kit.now_ms())
  let stmt = prepare_stmt(
    self.conn,
    "INSERT INTO meeting_artifacts (\n" +
    "  booking_id, kind, content, audio_url, action_items,\n" +
    "  status, error_msg, duration_sec, mime_type, file_size, meta_json,\n" +
    "  created_by, created_at, updated_at\n" +
    ") VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
  )
  bind_int(stmt, 1, booking_id)
  bind_str(stmt, 2, kind)
  bind_str(stmt, 3, content)
  bind_str(stmt, 4, audio_url)
  bind_str(stmt, 5, encode_action_items(action_items))
  bind_str(stmt, 6, status)
  bind_str(stmt, 7, error_msg)
  bind_int(stmt, 8, if duration_sec > 0 { duration_sec } else { 0 })
  bind_str(stmt, 9, mime_type)
  bind_int64(stmt, 10, if file_size > 0L { file_size } else { 0L })
  bind_str(stmt, 11, Json::object(meta).stringify())
  bind_int(stmt, 12, created_by)
  bind_int64(stmt, 13, now)
  bind_int64(stmt, 14, now)
  step_and_finalize(stmt)

  let id = last_insert_id(self.conn)
  match self.get_artifact_by_id(id) {
    Some(a) => a
    None => raise app_err(500, "创建会议产物失败", code="INTERNAL_ERROR")
  }
}

///|
pub fn Store::update_artifact(
  self : Store,
  id : Int32,
  content~ : String? = None,
  audio_url~ : String? = None,
  action_items~ : Array[ActionItem]? = None,
  status~ : String? = None,
  error_msg~ : String? = None,
  duration_sec~ : Int32? = None,
  mime_type~ : String? = None,
  file_size~ : Int64? = None,
  meta~ : Map[String, Json]? = None,
  updated_at? : Int64,
) -> ArtifactRow? raise AppErr {
  let existing = match self.get_artifact_by_id(id) {
    Some(a) => a
    None => return None
  }
  let now = updated_at.unwrap_or(@plugin_kit.now_ms())
  let stmt = prepare_stmt(
    self.conn,
    "UPDATE meeting_artifacts SET content = ?1, audio_url = ?2, action_items = ?3,\n" +
    "  status = ?4, error_msg = ?5, duration_sec = ?6, mime_type = ?7,\n" +
    "  file_size = ?8, meta_json = ?9, updated_at = ?10 WHERE id = ?11",
  )
  bind_str(stmt, 1, content.unwrap_or(existing.content))
  bind_str(stmt, 2, audio_url.unwrap_or(existing.audio_url))
  bind_str(
    stmt,
    3,
    encode_action_items(action_items.unwrap_or(existing.action_items)),
  )
  bind_str(stmt, 4, status.unwrap_or(existing.status))
  bind_str(stmt, 5, error_msg.unwrap_or(existing.error_msg))
  let dur = duration_sec.unwrap_or(existing.duration_sec)
  bind_int(stmt, 6, if dur > 0 { dur } else { 0 })
  bind_str(stmt, 7, mime_type.unwrap_or(existing.mime_type))
  let fsz = file_size.unwrap_or(existing.file_size)
  bind_int64(stmt, 8, if fsz > 0L { fsz } else { 0L })
  bind_str(stmt, 9, Json::object(meta.unwrap_or(existing.meta)).stringify())
  bind_int64(stmt, 10, now)
  bind_int(stmt, 11, id)
  step_and_finalize(stmt)
  self.get_artifact_by_id(id)
}

///|
pub fn Store::upsert_booking_notes(
  self : Store,
  booking_id : Int32,
  content : String,
  created_by : Int32,
  now_ms? : Int64,
) -> ArtifactRow raise AppErr {
  let now = now_ms.unwrap_or(@plugin_kit.now_ms())
  self.with_immediate_tx(() => {
    let stmt = prepare_stmt(
      self.conn,
      "SELECT \{ARTIFACT_SELECT_COLS} FROM meeting_artifacts WHERE booking_id = ?1 AND kind IN ('notes', 'note') ORDER BY updated_at DESC, id DESC",
    )
    bind_int(stmt, 1, booking_id)
    let rows : Array[ArtifactRow] = []
    while (stmt.step() catch { _ => false }) {
      rows.push(read_artifact_row(stmt))
    }
    stmt.finalize() catch { _ => () }

    if !rows.is_empty() {
      let target_id = rows[0].id
      let u = prepare_stmt(
        self.conn,
        "UPDATE meeting_artifacts SET kind = 'notes', content = ?1, status = 'ready', updated_at = ?2 WHERE id = ?3",
      )
      bind_str(u, 1, content)
      bind_int64(u, 2, now)
      bind_int(u, 3, target_id)
      step_and_finalize(u)
      for i = 1; i < rows.length(); i = i + 1 {
        let d = prepare_stmt(
          self.conn,
          "DELETE FROM meeting_artifacts WHERE id = ?1",
        )
        bind_int(d, 1, rows[i].id)
        step_and_finalize(d)
      }
      match self.get_artifact_by_id(target_id) {
        Some(a) => a
        None => raise app_err(500, "更新笔记失败", code="INTERNAL_ERROR")
      }
    } else {
      self.create_artifact(
        booking_id,
        "notes",
        content~,
        status="ready",
        created_by~,
        now_ms=now,
      )
    }
  })
}

///|
pub fn Store::upsert_transcript_for_recording(
  self : Store,
  booking_id : Int32,
  recording_id : Int32,
  content : String,
  title~ : String = "",
  language~ : String = "",
  created_by~ : Int32 = 0,
  now_ms? : Int64,
) -> ArtifactRow raise AppErr {
  let now = now_ms.unwrap_or(@plugin_kit.now_ms())
  self.with_immediate_tx(() => {
    let stmt = prepare_stmt(
      self.conn,
      "SELECT \{ARTIFACT_SELECT_COLS} FROM meeting_artifacts WHERE booking_id = ?1 AND kind = 'transcript' ORDER BY created_at ASC, id ASC",
    )
    bind_int(stmt, 1, booking_id)
    let mut existing : ArtifactRow? = None
    while (stmt.step() catch { _ => false }) {
      let row = read_artifact_row(stmt)
      if json_int(row.meta, "recordingId", 0) == recording_id {
        existing = Some(row)
        break
      }
    }
    stmt.finalize() catch { _ => () }

    let next_meta : Map[String, Json] = match existing {
      Some(e) => copy_json_map(e.meta)
      None => Map([])
    }
    next_meta["recordingId"] = Json::number(recording_id.to_double())
    if title != "" {
      next_meta["title"] = Json::string(title)
    }
    if language != "" {
      next_meta["language"] = Json::string(language)
    }

    match existing {
      Some(e) => {
        let u = prepare_stmt(
          self.conn,
          "UPDATE meeting_artifacts SET content = ?1, status = 'ready', error_msg = '', meta_json = ?2, updated_at = ?3 WHERE id = ?4",
        )
        bind_str(u, 1, content)
        bind_str(u, 2, Json::object(next_meta).stringify())
        bind_int64(u, 3, now)
        bind_int(u, 4, e.id)
        step_and_finalize(u)
        match self.get_artifact_by_id(e.id) {
          Some(a) => a
          None => raise app_err(500, "更新转写文稿失败", code="INTERNAL_ERROR")
        }
      }
      None =>
        self.create_artifact(
          booking_id,
          "transcript",
          content~,
          status="ready",
          meta=next_meta,
          created_by~,
          now_ms=now,
        )
    }
  })
}

///|
fn normalize_action_item_inputs(
  raw_items : Array[Json],
  existing_map : Map[String, ActionItem],
) -> Array[ActionItem] {
  let used_ids : Array[String] = []
  let result : Array[ActionItem] = []
  for i, raw in raw_items {
    guard raw is Object(m) else { continue }
    let title = json_str(m, "title", "").trim().to_owned()
    if title == "" {
      continue
    }
    let owner_name = match json_opt_str(m, "ownerName") {
      Some(s) if s.trim().to_owned() != "" =>
        Some(clip_chars(s.trim().to_owned(), 100))
      _ => None
    }
    let due_date = match json_opt_str(m, "dueDate") {
      Some(s) if s.trim().to_owned() != "" =>
        Some(clip_chars(s.trim().to_owned(), 64))
      _ => None
    }
    let owner_id = match json_opt_int(m, "ownerId") {
      Some(uid) if uid > 0 => Some(uid)
      _ => None
    }
    let raw_id = json_str(m, "id", "").trim().to_owned()
    let mut id = if raw_id != "" {
      clip_chars(raw_id, 64)
    } else {
      generate_stable_action_item_id(
        i,
        title,
        owner_name=owner_name.unwrap_or(""),
        due_date=due_date.unwrap_or(""),
        used_ids~,
      )
    }
    if used_ids.contains(id) {
      id = generate_stable_action_item_id(
        i,
        title,
        owner_name=owner_name.unwrap_or(""),
        due_date=due_date.unwrap_or(""),
        used_ids~,
      )
    }
    used_ids.push(id)

    let prev = existing_map.get(id)
    let task_created = match json_opt_bool(m, "taskCreated") {
      Some(b) => b
      None =>
        match prev {
          Some(p) => p.task_created
          None => false
        }
    }
    let task_id : Int32? = match json_opt_int(m, "taskId") {
      Some(tid) if tid > 0 => Some(tid)
      _ =>
        if task_created {
          match prev {
            Some(p) => p.task_id
            None => None
          }
        } else {
          None
        }
    }
    result.push({
      id,
      title: clip_chars(title, 500),
      owner_name,
      owner_id,
      due_date,
      task_created,
      task_id,
    })
  }
  result
}

///|
pub fn Store::upsert_booking_summary(
  self : Store,
  booking_id : Int32,
  body : Map[String, Json],
  created_by : Int32,
  now_ms? : Int64,
) -> ArtifactRow raise AppErr {
  let summary_md = json_str(body, "summaryMarkdown", "").trim().to_owned()
  if summary_md == "" {
    raise app_err(
      400,
      "会议纪要内容 summaryMarkdown 不能为空",
      code="INVALID_SUMMARY",
    )
  }
  let decisions = json_str_array_val(body.get("decisions"))
  let open_questions = json_str_array_val(body.get("openQuestions"))
  let raw_action_items = match body.get("actionItems") {
    Some(Array(arr)) => arr
    _ => []
  }
  let now = now_ms.unwrap_or(@plugin_kit.now_ms())

  self.with_immediate_tx(() => {
    let stmt = prepare_stmt(
      self.conn,
      "SELECT \{ARTIFACT_SELECT_COLS} FROM meeting_artifacts WHERE booking_id = ?1 AND kind = 'summary' ORDER BY updated_at DESC, id DESC",
    )
    bind_int(stmt, 1, booking_id)
    let existing_rows : Array[ArtifactRow] = []
    while (stmt.step() catch { _ => false }) {
      existing_rows.push(read_artifact_row(stmt))
    }
    stmt.finalize() catch { _ => () }

    let existing_map : Map[String, ActionItem] = Map([])
    if !existing_rows.is_empty() {
      for it in existing_rows[0].action_items {
        existing_map[it.id] = it
      }
    }
    let action_items = normalize_action_item_inputs(raw_action_items, existing_map)
    let meta : Map[String, Json] = Map([])
    meta["decisions"] = Json::array(decisions.map(Json::string))
    meta["openQuestions"] = Json::array(open_questions.map(Json::string))

    if !existing_rows.is_empty() {
      let target_id = existing_rows[0].id
      let u = prepare_stmt(
        self.conn,
        "UPDATE meeting_artifacts SET content = ?1, action_items = ?2, status = 'ready', error_msg = '', meta_json = ?3, updated_at = ?4 WHERE id = ?5",
      )
      bind_str(u, 1, summary_md)
      bind_str(u, 2, encode_action_items(action_items))
      bind_str(u, 3, Json::object(meta).stringify())
      bind_int64(u, 4, now)
      bind_int(u, 5, target_id)
      step_and_finalize(u)
      for i = 1; i < existing_rows.length(); i = i + 1 {
        let d = prepare_stmt(
          self.conn,
          "DELETE FROM meeting_artifacts WHERE id = ?1",
        )
        bind_int(d, 1, existing_rows[i].id)
        step_and_finalize(d)
      }
      match self.get_artifact_by_id(target_id) {
        Some(a) => a
        None => raise app_err(500, "更新会议纪要失败", code="INTERNAL_ERROR")
      }
    } else {
      self.create_artifact(
        booking_id,
        "summary",
        content=summary_md,
        action_items~,
        status="ready",
        meta~,
        created_by~,
        now_ms=now,
      )
    }
  })
}

///|
pub fn Store::update_summary_action_item(
  self : Store,
  booking_id : Int32,
  item_id : String,
  task_created : Bool,
  task_id~ : Int32? = None,
  now_ms? : Int64,
) -> ArtifactRow raise AppErr {
  let now = now_ms.unwrap_or(@plugin_kit.now_ms())
  self.with_immediate_tx(() => {
    let stmt = prepare_stmt(
      self.conn,
      "SELECT \{ARTIFACT_SELECT_COLS} FROM meeting_artifacts WHERE booking_id = ?1 AND kind = 'summary' ORDER BY updated_at DESC, id DESC LIMIT 1",
    )
    bind_int(stmt, 1, booking_id)
    let mut row_opt : ArtifactRow? = None
    if (stmt.step() catch { _ => false }) {
      row_opt = Some(read_artifact_row(stmt))
    }
    stmt.finalize() catch { _ => () }

    let row = match row_opt {
      Some(r) => r
      None => raise app_err(404, "该会议尚未生成会议纪要", code="SUMMARY_NOT_FOUND")
    }
    let items = row.action_items
    let mut found_idx = -1
    for i, it in items {
      if it.id == item_id {
        found_idx = i
        break
      }
    }
    if found_idx < 0 {
      raise app_err(404, "未找到对应的行动项", code="ACTION_ITEM_NOT_FOUND")
    }
    let cur = items[found_idx]
    let next_tid : Int32? = match task_id {
      Some(tid) if tid > 0 => Some(tid)
      _ => if !task_created { None } else { cur.task_id }
    }
    items[found_idx] = {
      ..cur,
      task_created,
      task_id: next_tid,
    }
    let u = prepare_stmt(
      self.conn,
      "UPDATE meeting_artifacts SET action_items = ?1, updated_at = ?2 WHERE id = ?3",
    )
    bind_str(u, 1, encode_action_items(items))
    bind_int64(u, 2, now)
    bind_int(u, 3, row.id)
    step_and_finalize(u)
    match self.get_artifact_by_id(row.id) {
      Some(a) => a
      None => raise app_err(500, "更新行动项失败", code="INTERNAL_ERROR")
    }
  })
}

///|
/// Delete an artifact (and linked transcripts if recording). Returns `(was_recording, deleted_ids)`.
pub fn Store::delete_artifact_cascade(
  self : Store,
  booking_id : Int32,
  artifact_id : Int32,
) -> (Bool, Array[Int32]) raise AppErr {
  let deleted_ids : Array[Int32] = []
  let was_recording = self.with_immediate_tx(() => {
    let target = match self.get_artifact_by_id(artifact_id) {
      Some(a) if a.booking_id == booking_id => a
      _ => raise app_err(404, "会议产物不存在", code="ARTIFACT_NOT_FOUND")
    }
    let is_rec = target.kind == "recording"
    if is_rec {
      let tstmt = prepare_stmt(
        self.conn,
        "SELECT id, meta_json FROM meeting_artifacts WHERE booking_id = ?1 AND kind = 'transcript'",
      )
      bind_int(tstmt, 1, booking_id)
      let to_del : Array[Int32] = []
      while (tstmt.step() catch { _ => false }) {
        let tid = col_int(tstmt, 0)
        let m = parse_meta_json_map(col_str(tstmt, 1))
        if json_int(m, "recordingId", 0) == artifact_id {
          to_del.push(tid)
        }
      }
      tstmt.finalize() catch { _ => () }
      for tid in to_del {
        let d = prepare_stmt(
          self.conn,
          "DELETE FROM meeting_artifacts WHERE id = ?1",
        )
        bind_int(d, 1, tid)
        step_and_finalize(d)
        deleted_ids.push(tid)
      }
    }
    let d = prepare_stmt(
      self.conn,
      "DELETE FROM meeting_artifacts WHERE id = ?1",
    )
    bind_int(d, 1, artifact_id)
    step_and_finalize(d)
    deleted_ids.push(artifact_id)
    is_rec
  })
  (was_recording, deleted_ids)
}

///|
pub fn compute_transcription_status(recordings : Array[ArtifactRow]) -> String {
  if recordings.is_empty() {
    return "none"
  }
  for r in recordings {
    if r.status == "transcribing" {
      return "transcribing"
    }
  }
  for r in recordings {
    if r.status == "uploaded" {
      return "pending"
    }
  }
  for r in recordings {
    if r.status == "recording" {
      return "recording"
    }
  }
  let mut ready_cnt = 0
  let mut failed_cnt = 0
  for r in recordings {
    if r.status == "ready" {
      ready_cnt += 1
    } else if r.status == "failed" {
      failed_cnt += 1
    }
  }
  if failed_cnt > 0 && ready_cnt > 0 {
    "partial_failed"
  } else if failed_cnt > 0 {
    "failed"
  } else {
    "ready"
  }
}

///|
pub fn group_booking_artifacts(
  artifacts : Array[ArtifactRow],
) -> GroupedArtifacts {
  let recordings : Array[ArtifactRow] = []
  let transcripts : Array[ArtifactRow] = []
  let mut notes : ArtifactRow? = None
  let mut summary : ArtifactRow? = None

  for a in artifacts {
    if a.kind == "recording" {
      recordings.push(a)
    } else if a.kind == "transcript" {
      transcripts.push(a)
    } else if a.kind == "notes" {
      notes = Some(a)
    } else {
      summary = Some(a)
    }
  }

  let text_parts : Array[String] = []
  for t in transcripts {
    let trimmed = t.content.trim().to_owned()
    if trimmed != "" {
      text_parts.push(trimmed)
    }
  }
  let buf = StringBuilder()
  for i, p in text_parts {
    if i > 0 {
      buf.write_string("\n\n")
    }
    buf.write_string(p)
  }

  {
    recordings,
    transcripts,
    notes,
    summary,
    transcript_text: buf.to_string(),
    transcription_status: compute_transcription_status(recordings),
  }
}

///|
pub fn Store::find_pending_or_stuck_recordings(
  self : Store,
  now_ms : Int64,
  stuck_threshold_ms~ : Int64 = 900_000L,
) -> Array[ArtifactRow] raise AppErr {
  let cutoff = now_ms - stuck_threshold_ms
  let stmt = prepare_stmt(
    self.conn,
    "SELECT \{ARTIFACT_SELECT_COLS} FROM meeting_artifacts\n" +
    "WHERE kind = 'recording'\n" +
    "  AND (status = 'uploaded' OR (status = 'transcribing' AND updated_at <= ?1))\n" +
    "ORDER BY updated_at ASC, id ASC",
  )
  bind_int64(stmt, 1, cutoff)
  let out : Array[ArtifactRow] = []
  try {
    while stmt.step() {
      out.push(read_artifact_row(stmt))
    }
  } catch {
    e => {
      stmt.finalize() catch { _ => () }
      raise app_err(500, "SQL step failed: \{@debug.to_string(e)}", code="INTERNAL_ERROR")
    }
  }
  stmt.finalize() catch { _ => () }
  out
}

///|
// ---- Scheduler queries ----

pub fn Store::find_due_reminders(
  self : Store,
  now_ms : Int64,
) -> Array[BookingRow] raise AppErr {
  let stmt = prepare_stmt(
    self.conn,
    "\{BOOKING_JOIN_SELECT}\n" +
    "WHERE b.status = 'confirmed'\n" +
    "  AND b.remind_minutes > 0\n" +
    "  AND b.reminded_at IS NULL\n" +
    "  AND b.start_ms > ?1\n" +
    "  AND (b.start_ms - b.remind_minutes * 60000) <= ?2\n" +
    "ORDER BY b.start_ms ASC",
  )
  bind_int64(stmt, 1, now_ms)
  bind_int64(stmt, 2, now_ms)
  let out : Array[BookingRow] = []
  try {
    while stmt.step() {
      out.push(read_booking_row(stmt, true))
    }
  } catch {
    e => {
      stmt.finalize() catch { _ => () }
      raise app_err(500, "SQL step failed: \{@debug.to_string(e)}", code="INTERNAL_ERROR")
    }
  }
  stmt.finalize() catch { _ => () }
  out
}

///|
pub fn Store::mark_booking_reminded(
  self : Store,
  booking_id : Int32,
  now_ms : Int64,
) -> Bool raise AppErr {
  let stmt = prepare_stmt(
    self.conn,
    "UPDATE bookings SET reminded_at = ?1, updated_at = ?2 WHERE id = ?3 AND reminded_at IS NULL AND status = 'confirmed'",
  )
  bind_int64(stmt, 1, now_ms)
  bind_int64(stmt, 2, now_ms)
  bind_int(stmt, 3, booking_id)
  step_and_finalize(stmt)
  let changes = self.conn.changes() catch { _ => 0L }
  changes == 1L
}

///|
pub fn Store::find_due_auto_releases(
  self : Store,
  now_ms : Int64,
  grace_ms : Int64,
) -> Array[BookingRow] raise AppErr {
  let stmt = prepare_stmt(
    self.conn,
    "\{BOOKING_JOIN_SELECT}\n" +
    "WHERE b.status = 'confirmed'\n" +
    "  AND b.checked_in_at IS NULL\n" +
    "  AND (b.start_ms + ?1) <= ?2\n" +
    "  AND b.end_ms > ?3\n" +
    "ORDER BY b.start_ms ASC",
  )
  bind_int64(stmt, 1, grace_ms)
  bind_int64(stmt, 2, now_ms)
  bind_int64(stmt, 3, now_ms)
  let out : Array[BookingRow] = []
  try {
    while stmt.step() {
      out.push(read_booking_row(stmt, true))
    }
  } catch {
    e => {
      stmt.finalize() catch { _ => () }
      raise app_err(500, "SQL step failed: \{@debug.to_string(e)}", code="INTERNAL_ERROR")
    }
  }
  stmt.finalize() catch { _ => () }
  out
}

///|
pub fn Store::mark_booking_auto_released(
  self : Store,
  booking_id : Int32,
  now_ms : Int64,
) -> Bool raise AppErr {
  let stmt = prepare_stmt(
    self.conn,
    "UPDATE bookings SET status = 'auto_released', updated_at = ?1 WHERE id = ?2 AND status = 'confirmed' AND checked_in_at IS NULL",
  )
  bind_int64(stmt, 1, now_ms)
  bind_int(stmt, 2, booking_id)
  step_and_finalize(stmt)
  let changes = self.conn.changes() catch { _ => 0L }
  changes == 1L
}
