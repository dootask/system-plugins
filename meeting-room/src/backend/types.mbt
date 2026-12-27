///|
pub const APP_VERSION : String = "0.2.0"

///|
pub const DEFAULT_BOT_NAME : String = "会议室"

///|
pub const DEFAULT_MAX_AUDIO_BYTES : Int64 = 20_971_520L

///|
pub const MAX_AUDIO_UPLOAD_BYTES : Int = 209_715_200 // 200 MB

///|
pub const TRANSCRIBE_SPLIT_BYTES : Int64 = 18_874_368L // 18 MB

///|
pub const TRANSCRIBE_SPLIT_DURATION_SEC : Int32 = 480 // 8 min

///|
pub(all) struct AppConfig {
  data_dir : String
  db_path : String
  static_dir : String
  dootask_server : String
  app_id : String
  app_secret : String
  admin_user_ids : Array[Int32]
  skip_seed : Bool
  version : String
  dev_bypass_auth : Bool
  tz : String
}

///|
/// Rich application error matching original meeting-room JSON contract:
/// `{ error: message, code?: string, details?: Json, conflict?: ConflictInfo, ...extra }`
pub(all) suberror AppErr {
  AppErr(
    status~ : Int32,
    message~ : String,
    code~ : String,
    details~ : Json?,
    conflict~ : ConflictInfo?,
    extra~ : Map[String, Json]?
  )
}

///|
pub fn app_err(
  status : Int32,
  message : String,
  code~ : String = "",
  details? : Json,
  conflict? : ConflictInfo,
  extra? : Map[String, Json],
) -> AppErr {
  AppErr(status~, message~, code~, details~, conflict~, extra~)
}

///|
pub fn AppErr::to_json(self : AppErr) -> Json {
  let AppErr(message~, code~, details~, conflict~, extra~, ..) = self
  let obj : Map[String, Json] = Map([])
  obj["error"] = Json::string(message)
  if code != "" {
    obj["code"] = Json::string(code)
  }
  if details is Some(d) {
    obj["details"] = d
  }
  if conflict is Some(c) {
    obj["conflict"] = c.to_json()
  }
  if extra is Some(m) {
    for k, v in m {
      obj[k] = v
    }
  }
  Json::object(obj)
}

///|
pub fn AppErr::http_status(self : AppErr) -> Int32 {
  let AppErr(status~, ..) = self
  status
}

///|
pub fn err_to_app_err(err : Error) -> AppErr {
  match err {
    AppErr(..) as ae => ae
    @plugin_kit.BadRequest(code, msg) =>
      app_err(400, msg, code=if code == "" { "BAD_REQUEST" } else { code })
    @plugin_kit.Unauthorized(msg) => app_err(401, msg, code="UNAUTHORIZED")
    @plugin_kit.Forbidden(msg) => app_err(403, msg, code="FORBIDDEN")
    @plugin_kit.NotFound(msg) => app_err(404, msg, code="NOT_FOUND")
    @plugin_kit.Conflict(code, msg) =>
      app_err(409, msg, code=if code == "" { "CONFLICT" } else { code })
    @plugin_kit.PayloadTooLarge(msg) =>
      app_err(413, msg, code="FILE_TOO_LARGE")
    @plugin_kit.Internal(msg) => app_err(500, msg, code="INTERNAL_ERROR")
    other => {
      println("[meeting-room] unexpected error: \{@debug.to_string(other)}")
      app_err(500, "服务器内部错误", code="INTERNAL_ERROR")
    }
  }
}

///|
pub(all) struct AuthUser {
  userid : Int32
  nickname : String
  email : String
  avatar : String
  is_admin : Bool
  token : String
}

///|
pub fn AuthUser::to_me_json(self : AuthUser) -> Json {
  let obj : Map[String, Json] = Map([])
  obj["userid"] = Json::number(self.userid.to_double())
  obj["nickname"] = Json::string(self.nickname)
  obj["email"] = Json::string(self.email)
  obj["avatar"] = Json::string(self.avatar)
  obj["isAdmin"] = Json::boolean(self.is_admin)
  Json::object(obj)
}

///|
pub(all) struct UserLite {
  userid : Int32
  nickname : String
  email : String
  avatar : String
}

///|
pub(all) struct GlobalSettings {
  auto_release_enabled : Bool
  auto_release_minutes : Int32
  max_duration_minutes : Int32
  max_advance_days : Int32
}

///|
pub fn GlobalSettings::default() -> GlobalSettings {
  {
    auto_release_enabled: false,
    auto_release_minutes: 15,
    max_duration_minutes: 240,
    max_advance_days: 30,
  }
}

///|
pub fn GlobalSettings::to_json(self : GlobalSettings) -> Json {
  let obj : Map[String, Json] = Map([])
  obj["autoReleaseEnabled"] = Json::boolean(self.auto_release_enabled)
  obj["autoReleaseMinutes"] = Json::number(self.auto_release_minutes.to_double())
  obj["maxDurationMinutes"] = Json::number(self.max_duration_minutes.to_double())
  obj["maxAdvanceDays"] = Json::number(self.max_advance_days.to_double())
  Json::object(obj)
}

///|
pub(all) struct BotConfig {
  userid : Int32?
  token : String
  name : String
}

///|
pub(all) struct RoomRow {
  id : Int32
  name : String
  floor : String
  capacity : Int32
  tags : Array[String]
  description : String
  image_url : String
  open_start : String
  open_end : String
  enabled : Bool
  sort_order : Int32
  display_token : String
  created_by : Int32
  created_at : Int64
  updated_at : Int64
}

///|
pub fn RoomRow::to_json(
  self : RoomRow,
  include_display_token~ : Bool = false,
) -> Json {
  let obj : Map[String, Json] = Map([])
  obj["id"] = Json::number(self.id.to_double())
  obj["name"] = Json::string(self.name)
  obj["floor"] = Json::string(self.floor)
  obj["capacity"] = Json::number(self.capacity.to_double())
  obj["tags"] = Json::array(self.tags.map(Json::string))
  obj["description"] = Json::string(self.description)
  obj["imageUrl"] = Json::string(self.image_url)
  obj["openStart"] = Json::string(self.open_start)
  obj["openEnd"] = Json::string(self.open_end)
  obj["enabled"] = Json::boolean(self.enabled)
  obj["sortOrder"] = Json::number(self.sort_order.to_double())
  if include_display_token {
    obj["displayToken"] = Json::string(self.display_token)
  }
  obj["createdBy"] = Json::number(self.created_by.to_double())
  obj["createdAt"] = Json::number(self.created_at.to_double())
  obj["updatedAt"] = Json::number(self.updated_at.to_double())
  Json::object(obj)
}

///|
pub(all) struct BookingRow {
  id : Int32
  room_id : Int32
  series_id : String?
  title : String
  start_ms : Int64
  end_ms : Int64
  organizer_id : Int32
  organizer_name : String
  attendee_ids : Array[Int32]
  attendee_names : Map[String, String]
  agenda : String
  is_private : Bool
  remind_minutes : Int32
  reminded_at : Int64?
  with_video : Bool
  meeting_url : String
  status : String
  checked_in_at : Int64?
  checked_in_by : Int32?
  source : String
  created_at : Int64
  updated_at : Int64
  room_name : String?
  room_floor : String?
}

///|
pub fn BookingRow::can_view_private(
  self : BookingRow,
  viewer : AuthUser?,
) -> Bool {
  if !self.is_private {
    return true
  }
  match viewer {
    None => false
    Some(u) =>
      u.is_admin ||
      u.userid == self.organizer_id ||
      self.attendee_ids.contains(u.userid)
  }
}

///|
pub fn BookingRow::is_participant(self : BookingRow, user : AuthUser) -> Bool {
  user.is_admin ||
  user.userid == self.organizer_id ||
  self.attendee_ids.contains(user.userid)
}

///|
pub fn BookingRow::to_json(
  self : BookingRow,
  viewer : AuthUser?,
) -> Json {
  let visible = self.can_view_private(viewer)
  let obj : Map[String, Json] = Map([])
  obj["id"] = Json::number(self.id.to_double())
  obj["roomId"] = Json::number(self.room_id.to_double())
  if self.room_name is Some(rn) {
    obj["roomName"] = Json::string(rn)
  }
  if self.room_floor is Some(rf) {
    obj["roomFloor"] = Json::string(rf)
  }
  obj["seriesId"] = match self.series_id {
    Some(s) => Json::string(s)
    None => Json::null()
  }
  obj["title"] = Json::string(if visible { self.title } else { "" })
  obj["startMs"] = Json::number(self.start_ms.to_double())
  obj["endMs"] = Json::number(self.end_ms.to_double())
  obj["organizerId"] = Json::number(self.organizer_id.to_double())
  obj["organizerName"] = Json::string(self.organizer_name)
  obj["attendeeIds"] = if visible {
    Json::array(self.attendee_ids.map(fn(x) { Json::number(x.to_double()) }))
  } else {
    Json::array([])
  }
  let names_obj : Map[String, Json] = Map([])
  if visible {
    for k, v in self.attendee_names {
      names_obj[k] = Json::string(v)
    }
  }
  obj["attendeeNames"] = Json::object(names_obj)
  obj["agenda"] = Json::string(if visible { self.agenda } else { "" })
  obj["isPrivate"] = Json::boolean(self.is_private)
  obj["masked"] = Json::boolean(!visible)
  obj["remindMinutes"] = Json::number(self.remind_minutes.to_double())
  obj["remindedAt"] = match self.reminded_at {
    Some(t) => Json::number(t.to_double())
    None => Json::null()
  }
  obj["withVideo"] = Json::boolean(self.with_video)
  obj["meetingUrl"] = Json::string(if visible { self.meeting_url } else { "" })
  obj["status"] = Json::string(self.status)
  obj["checkedInAt"] = match self.checked_in_at {
    Some(t) => Json::number(t.to_double())
    None => Json::null()
  }
  obj["checkedInBy"] = match self.checked_in_by {
    Some(u) => Json::number(u.to_double())
    None => Json::null()
  }
  obj["source"] = Json::string(self.source)
  obj["createdAt"] = Json::number(self.created_at.to_double())
  obj["updatedAt"] = Json::number(self.updated_at.to_double())
  Json::object(obj)
}

///|
pub fn BookingRow::to_display_json(self : BookingRow) -> Json {
  let obj : Map[String, Json] = Map([])
  obj["id"] = Json::number(self.id.to_double())
  obj["roomId"] = Json::number(self.room_id.to_double())
  obj["title"] = Json::string(if self.is_private { "" } else { self.title })
  obj["startMs"] = Json::number(self.start_ms.to_double())
  obj["endMs"] = Json::number(self.end_ms.to_double())
  obj["organizerId"] = Json::number(self.organizer_id.to_double())
  obj["organizerName"] = Json::string(self.organizer_name)
  obj["isPrivate"] = Json::boolean(self.is_private)
  obj["masked"] = Json::boolean(self.is_private)
  obj["status"] = Json::string(self.status)
  obj["checkedInAt"] = match self.checked_in_at {
    Some(t) => Json::number(t.to_double())
    None => Json::null()
  }
  obj["source"] = Json::string(self.source)
  Json::object(obj)
}

///|
pub(all) struct ConflictInfo {
  id : Int32
  title : String
  start_ms : Int64
  end_ms : Int64
  organizer_name : String
  is_private : Bool
}

///|
pub fn ConflictInfo::to_json(self : ConflictInfo) -> Json {
  let obj : Map[String, Json] = Map([])
  obj["id"] = Json::number(self.id.to_double())
  obj["title"] = Json::string(self.title)
  obj["startMs"] = Json::number(self.start_ms.to_double())
  obj["endMs"] = Json::number(self.end_ms.to_double())
  obj["organizerName"] = Json::string(self.organizer_name)
  obj["isPrivate"] = Json::boolean(self.is_private)
  Json::object(obj)
}

///|
pub(all) struct ActionItem {
  id : String
  title : String
  owner_name : String?
  owner_id : Int32?
  due_date : String?
  task_created : Bool
  task_id : Int32?
}

///|
pub fn ActionItem::to_json(self : ActionItem) -> Json {
  let obj : Map[String, Json] = Map([])
  obj["id"] = Json::string(self.id)
  obj["title"] = Json::string(self.title)
  if self.owner_name is Some(s) && s != "" {
    obj["ownerName"] = Json::string(s)
  }
  if self.owner_id is Some(uid) && uid > 0 {
    obj["ownerId"] = Json::number(uid.to_double())
  }
  if self.due_date is Some(d) && d != "" {
    obj["dueDate"] = Json::string(d)
  }
  obj["taskCreated"] = Json::boolean(self.task_created)
  if self.task_id is Some(tid) && tid > 0 {
    obj["taskId"] = Json::number(tid.to_double())
  }
  Json::object(obj)
}

///|
pub(all) struct ArtifactRow {
  id : Int32
  booking_id : Int32
  kind : String
  content : String
  audio_url : String
  action_items : Array[ActionItem]
  status : String
  error_msg : String
  duration_sec : Int32
  mime_type : String
  file_size : Int64
  meta : Map[String, Json]
  created_by : Int32
  created_at : Int64
  updated_at : Int64
}

///|
pub fn ArtifactRow::decisions(self : ArtifactRow) -> Array[String] {
  json_str_array_val(self.meta.get("decisions"))
}

///|
pub fn ArtifactRow::open_questions(self : ArtifactRow) -> Array[String] {
  json_str_array_val(self.meta.get("openQuestions"))
}

///|
pub fn ArtifactRow::to_json(self : ArtifactRow) -> Json {
  let obj : Map[String, Json] = Map([])
  obj["id"] = Json::number(self.id.to_double())
  obj["bookingId"] = Json::number(self.booking_id.to_double())
  obj["kind"] = Json::string(self.kind)
  obj["content"] = Json::string(self.content)
  obj["audioUrl"] = Json::string(self.audio_url)
  obj["actionItems"] = Json::array(
    self.action_items.map(fn(it) { it.to_json() }),
  )
  obj["status"] = Json::string(self.status)
  obj["errorMsg"] = Json::string(self.error_msg)
  obj["durationSec"] = Json::number(self.duration_sec.to_double())
  obj["mimeType"] = Json::string(self.mime_type)
  obj["fileSize"] = Json::number(self.file_size.to_double())
  obj["meta"] = Json::object(self.meta)
  if self.kind == "summary" {
    obj["decisions"] = Json::array(self.decisions().map(Json::string))
    obj["openQuestions"] = Json::array(self.open_questions().map(Json::string))
  }
  obj["createdBy"] = Json::number(self.created_by.to_double())
  obj["createdAt"] = Json::number(self.created_at.to_double())
  obj["updatedAt"] = Json::number(self.updated_at.to_double())
  Json::object(obj)
}

///|
pub(all) struct AiCapabilities {
  ai_installed : Bool
  voice_configured : Bool
  max_audio_bytes : Int64
  host_upgrade_required : Bool
}

///|
pub fn AiCapabilities::fallback() -> AiCapabilities {
  {
    ai_installed: false,
    voice_configured: false,
    max_audio_bytes: 0L,
    host_upgrade_required: false,
  }
}

///|
pub fn AiCapabilities::to_json(self : AiCapabilities) -> Json {
  let obj : Map[String, Json] = Map([])
  obj["aiInstalled"] = Json::boolean(self.ai_installed)
  obj["voiceConfigured"] = Json::boolean(self.voice_configured)
  obj["maxAudioBytes"] = Json::number(self.max_audio_bytes.to_double())
  obj["hostUpgradeRequired"] = Json::boolean(self.host_upgrade_required)
  Json::object(obj)
}

///|
pub(all) struct GroupedArtifacts {
  recordings : Array[ArtifactRow]
  transcripts : Array[ArtifactRow]
  notes : ArtifactRow?
  summary : ArtifactRow?
  transcript_text : String
  transcription_status : String
}

///|
pub(all) struct SchedulerResult {
  reminded : Int32
  auto_released : Int32
  reminded_ids : Array[Int32]
  auto_released_ids : Array[Int32]
  recovered_transcriptions : Int32
  queued_transcription_ids : Array[Int32]
}

///|
pub fn SchedulerResult::to_json(self : SchedulerResult) -> Json {
  let obj : Map[String, Json] = Map([])
  obj["reminded"] = Json::number(self.reminded.to_double())
  obj["autoReleased"] = Json::number(self.auto_released.to_double())
  obj["remindedIds"] = Json::array(
    self.reminded_ids.map(fn(id) { Json::number(id.to_double()) }),
  )
  obj["autoReleasedIds"] = Json::array(
    self.auto_released_ids.map(fn(id) { Json::number(id.to_double()) }),
  )
  obj["recoveredTranscriptions"] = Json::number(
    self.recovered_transcriptions.to_double(),
  )
  obj["queuedTranscriptionIds"] = Json::array(
    self.queued_transcription_ids.map(fn(id) { Json::number(id.to_double()) }),
  )
  Json::object(obj)
}

///|
// ---- Shared JSON extraction helpers ----

pub fn json_str(m : Map[String, Json], key : String, default_val : String) -> String {
  match m.get(key) {
    Some(String(s)) => s
    _ => default_val
  }
}

///|
pub fn json_opt_str(m : Map[String, Json], key : String) -> String? {
  match m.get(key) {
    Some(String(s)) => Some(s)
    _ => None
  }
}

///|
pub fn json_int(m : Map[String, Json], key : String, default_val : Int32) -> Int32 {
  match m.get(key) {
    Some(Number(n, ..)) => n.to_int()
    Some(String(s)) => @string.parse_int(s.trim().to_owned()) catch {
      _ => default_val
    }
    _ => default_val
  }
}

///|
pub fn json_opt_int(m : Map[String, Json], key : String) -> Int32? {
  match m.get(key) {
    Some(Number(n, ..)) => Some(n.to_int())
    Some(String(s)) => {
      let t = s.trim().to_owned()
      if t == "" {
        None
      } else {
        Some(@string.parse_int(t) catch { _ => return None })
      }
    }
    _ => None
  }
}

///|
pub fn json_opt_int64(m : Map[String, Json], key : String) -> Int64? {
  match m.get(key) {
    Some(Number(n, ..)) => Some(n.to_int64())
    Some(String(s)) => {
      let t = s.trim().to_owned()
      if t == "" {
        None
      } else {
        Some(@string.parse_int64(t) catch { _ => return None })
      }
    }
    _ => None
  }
}

///|
pub fn json_bool(m : Map[String, Json], key : String, default_val : Bool) -> Bool {
  match m.get(key) {
    Some(True) => true
    Some(False) => false
    Some(Number(n, ..)) => n != 0.0
    Some(String(s)) => {
      let lower = s.trim().to_owned().to_lower()
      if lower == "true" || lower == "1" || lower == "yes" {
        true
      } else if lower == "false" || lower == "0" || lower == "no" {
        false
      } else {
        default_val
      }
    }
    _ => default_val
  }
}

///|
pub fn json_opt_bool(m : Map[String, Json], key : String) -> Bool? {
  match m.get(key) {
    Some(True) => Some(true)
    Some(False) => Some(false)
    _ => None
  }
}

///|
pub fn json_str_array_val(val : Json?) -> Array[String] {
  let out : Array[String] = []
  match val {
    Some(Array(arr)) =>
      for v in arr {
        if v is String(s) {
          let t = s.trim().to_owned()
          if t != "" {
            out.push(t)
          }
        }
      }
    _ => ()
  }
  out
}

///|
pub fn json_int_array(m : Map[String, Json], key : String) -> Array[Int32]? {
  match m.get(key) {
    Some(Array(arr)) => {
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
      Some(out)
    }
    _ => None
  }
}

///|
pub fn json_str_map(m : Map[String, Json], key : String) -> Map[String, String]? {
  match m.get(key) {
    Some(Object(obj)) => {
      let out : Map[String, String] = Map([])
      for k, v in obj {
        if v is String(s) {
          out[k] = s
        }
      }
      Some(out)
    }
    _ => None
  }
}

///|
pub fn parse_positive_id(raw : String) -> Int32? {
  let t = raw.trim().to_owned()
  if t == "" {
    return None
  }
  for ch in t {
    if ch < '0' || ch > '9' {
      return None
    }
  }
  let n = @string.parse_int(t) catch { _ => return None }
  if n > 0 { Some(n) } else { None }
}

///|
pub fn clip_chars(s : String, max_len : Int) -> String {
  if max_len <= 0 {
    return ""
  }
  let buf = StringBuilder()
  let mut count = 0
  for ch in s {
    if count >= max_len {
      break
    }
    buf.write_char(ch)
    count += 1
  }
  buf.to_string()
}

///|
pub fn copy_json_map(src : Map[String, Json]) -> Map[String, Json] {
  let out : Map[String, Json] = Map([])
  for k, v in src {
    out[k] = v
  }
  out
}
