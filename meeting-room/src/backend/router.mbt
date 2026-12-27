///|
/// Shared application state and HTTP router for DooTask Meeting Rooms.
/// Implements 100% of the 27 API routes + /api/health + static SPA serving +
/// 60s periodic scheduler + background transcription queue worker.

///|
pub struct AppState {
  config : AppConfig
  store : Store
  auth : @plugin_kit.AuthStore
  service_tokens : @plugin_kit.ServiceTokenManager
  ffmpeg : FfmpegProbeState
  transcriber : TranscriberState
  user_cache : Map[Int32, UserLite]
  mut auth_hook : ((String) -> AuthUser?)?
  mut notify_hook : ((Int32, String) -> Bool)?
  mut capabilities_hook : ((String?) -> AiCapabilities)?
  mut transcriber_hook : ((TranscribeAudioRequest) -> String raise AppErr)?
}

///|
pub async fn AppState::init(config : AppConfig) -> AppState raise AppErr {
  let seed_tokens : Array[String] = []
  for _ in 0..<5 {
    seed_tokens.push(@plugin_kit.random_hex(16))
  }
  let store = Store::open(
    config.db_path,
    skip_seed=config.skip_seed,
    default_tz=config.tz,
    seed_tokens~,
  )
  let auth = @plugin_kit.AuthStore::new(
    dootask_server=config.dootask_server,
    admin_user_ids=config.admin_user_ids,
    dev_bypass_auth=config.dev_bypass_auth,
  )
  let service_tokens = @plugin_kit.ServiceTokenManager::new(
    dootask_server=config.dootask_server,
    appid=config.app_id,
    secret=config.app_secret,
  )
  {
    config,
    store,
    auth,
    service_tokens,
    ffmpeg: FfmpegProbeState::new(),
    transcriber: TranscriberState::new(),
    user_cache: Map([]),
    auth_hook: None,
    notify_hook: None,
    capabilities_hook: None,
    transcriber_hook: None,
  }
}

///|
pub fn AppState::close(self : AppState) -> Unit {
  self.store.close()
}

///|
pub fn AppState::set_auth_hook(
  self : AppState,
  hook : ((String) -> AuthUser?)?,
) -> Unit {
  self.auth_hook = hook
}

///|
pub fn AppState::set_notify_hook(
  self : AppState,
  hook : ((Int32, String) -> Bool)?,
) -> Unit {
  self.notify_hook = hook
}

///|
pub fn AppState::set_capabilities_hook(
  self : AppState,
  hook : ((String?) -> AiCapabilities)?,
) -> Unit {
  self.capabilities_hook = hook
}

///|
pub fn AppState::set_transcriber_hook(
  self : AppState,
  hook : ((TranscribeAudioRequest) -> String raise AppErr)?,
) -> Unit {
  self.transcriber_hook = hook
}

///|
pub fn AppState::set_ffmpeg_available_override(
  self : AppState,
  val : Bool?,
) -> Unit {
  self.ffmpeg.override_val = val
  if val is None {
    self.ffmpeg.cached = None
  }
}

///|
async fn drain_body(body_reader : &@io.Reader) -> Unit {
  let _ = body_reader.read_all() catch { _ => return }
}

///|
async fn send_app_err(conn : @http.ServerConnection, err : AppErr) -> Unit {
  @plugin_kit.send_json(conn, err.http_status(), err.to_json())
}

///|
async fn read_json_object_required(
  body_reader : &@io.Reader,
  max_bytes~ : Int = 4 * 1024 * 1024,
) -> Map[String, Json] raise AppErr {
  let bytes = @plugin_kit.read_body_bytes(body_reader, max_bytes) catch {
    e => raise err_to_app_err(e)
  }
  let raw = @utf8.decode(bytes) catch {
    _ => raise app_err(400, "请求体必须为合法的 JSON 对象", code="INVALID_BODY")
  }
  let trimmed = raw.trim().to_owned()
  if trimmed == "" {
    raise app_err(400, "请求体必须为合法的 JSON 对象", code="INVALID_BODY")
  }
  let parsed = @json.parse(trimmed) catch {
    _ => raise app_err(400, "请求体必须为合法的 JSON 对象", code="INVALID_BODY")
  }
  match parsed {
    Object(m) => m
    _ => raise app_err(400, "请求体必须为合法的 JSON 对象", code="INVALID_BODY")
  }
}

///|
async fn read_json_object_optional(
  body_reader : &@io.Reader,
  max_bytes~ : Int = 4 * 1024 * 1024,
) -> Map[String, Json] raise AppErr {
  let bytes = @plugin_kit.read_body_bytes(body_reader, max_bytes) catch {
    e => raise err_to_app_err(e)
  }
  let raw = @utf8.decode(bytes) catch { _ => return Map([]) }
  let trimmed = raw.trim().to_owned()
  if trimmed == "" {
    return Map([])
  }
  let parsed = @json.parse(trimmed) catch { _ => return Map([]) }
  match parsed {
    Object(m) => m
    _ => Map([])
  }
}

///|
fn is_admin_by_config(
  admin_user_ids : Array[Int32],
  userid : Int32,
  identity : Array[String],
) -> Bool {
  if !admin_user_ids.is_empty() {
    return admin_user_ids.contains(userid)
  }
  identity.contains("admin")
}

///|
async fn AppState::authenticate_token(
  self : AppState,
  token_opt : String?,
) -> AuthUser raise AppErr {
  match token_opt {
    Some(tok) if tok != "" => {
      if self.auth_hook is Some(hook) {
        match hook(tok) {
          Some(u) => return u
          None => raise app_err(401, "身份令牌无效或已过期", code="UNAUTHORIZED")
        }
      }
      let hdrs : Map[@http.CaseInsensitiveString, String] = Map([])
      hdrs[@http.CaseInsensitiveString("Authorization")] = "Bearer \{tok}"
      let u = self.auth.authenticate(hdrs) catch {
        _ => raise app_err(401, "身份令牌无效或已过期", code="UNAUTHORIZED")
      }
      let nick = u.nickname.trim().to_owned()
      let resolved_nick = if nick == "" { "用户#\{u.userid}" } else { nick }
      let avatar = normalize_avatar(
        u.userimg,
        dootask_server=self.config.dootask_server,
      )
      let is_admin = is_admin_by_config(
        self.config.admin_user_ids,
        u.userid,
        u.identity,
      )
      self.user_cache[u.userid] = {
        userid: u.userid,
        nickname: resolved_nick,
        email: u.email,
        avatar,
      }
      {
        userid: u.userid,
        nickname: resolved_nick,
        email: u.email,
        avatar,
        is_admin,
        token: tok,
      }
    }
    _ => {
      if self.config.dev_bypass_auth {
        let fallback_id : Int32 = if !self.config.admin_user_ids.is_empty() {
          self.config.admin_user_ids[0]
        } else {
          1
        }
        return {
          userid: fallback_id,
          nickname: "演示管理员",
          email: "demo@local",
          avatar: "",
          is_admin: true,
          token: "",
        }
      }
      raise app_err(401, "未提供有效的身份令牌", code="UNAUTHORIZED")
    }
  }
}

///|
async fn AppState::require_user(
  self : AppState,
  headers : Map[@http.CaseInsensitiveString, String],
) -> AuthUser raise AppErr {
  self.authenticate_token(@plugin_kit.extract_bearer_token(headers))
}

///|
async fn AppState::require_user_with_query_token(
  self : AppState,
  headers : Map[@http.CaseInsensitiveString, String],
  query : Map[String, String],
) -> AuthUser raise AppErr {
  let tok = match @plugin_kit.extract_bearer_token(headers) {
    Some(t) => Some(t)
    None =>
      match query.get("token") {
        Some(q) if q.trim().to_owned() != "" => Some(q.trim().to_owned())
        _ => None
      }
  }
  self.authenticate_token(tok)
}

///|
async fn AppState::require_admin(
  self : AppState,
  headers : Map[@http.CaseInsensitiveString, String],
) -> AuthUser raise AppErr {
  let u = self.require_user(headers)
  if !u.is_admin {
    raise app_err(403, "仅管理员可执行此操作", code="FORBIDDEN")
  }
  u
}

///|
fn normalize_api_pathname(pathname : String) -> String {
  if pathname == "/apps/meeting-room/api" {
    return "/api"
  }
  if pathname.has_prefix("/apps/meeting-room/api/") {
    return pathname[18:].to_owned()
  }
  pathname
}

///|
fn parse_optional_query_int(query : Map[String, String], key : String) -> Int32? {
  match query.get(key) {
    Some(raw) => {
      let t = raw.trim().to_owned()
      if t == "" {
        None
      } else {
        Some(@string.parse_int(t) catch { _ => return None })
      }
    }
    None => None
  }
}

///|
fn parse_form_bool(raw : String?, fallback : Bool) -> Bool {
  match raw {
    None => fallback
    Some(s) => {
      let lower = s.trim().to_owned().to_lower()
      if lower == "false" || lower == "0" || lower == "no" {
        false
      } else if lower == "true" || lower == "1" || lower == "yes" {
        true
      } else {
        fallback
      }
    }
  }
}

///|
fn parse_non_neg_int_str(raw : String?) -> Int32? {
  match raw {
    None => None
    Some(s) => {
      let t = s.trim().to_owned()
      if t == "" {
        return None
      }
      let d = @string.parse_double(t) catch { _ => return None }
      if d < 0.0 {
        None
      } else {
        Some((d + 0.5).to_int())
      }
    }
  }
}

///|
fn parse_non_neg_int_json(val : Json?) -> Int32? {
  match val {
    None | Some(Null) => None
    Some(Number(d, ..)) => if d < 0.0 { None } else { Some((d + 0.5).to_int()) }
    Some(String(s)) => parse_non_neg_int_str(Some(s))
    _ => None
  }
}

///|
async fn AppState::enrich_attendee_names(
  self : AppState,
  attendee_ids : Array[Int32]?,
  provided_names : Map[String, String]?,
  token : String?,
) -> Map[String, String]? {
  let ids = match attendee_ids {
    Some(arr) => arr
    None => return provided_names
  }
  let names : Map[String, String] = Map([])
  if provided_names is Some(pm) {
    for k, v in pm {
      names[k] = v
    }
  }
  let missing : Array[Int32] = []
  for id in ids {
    if id > 0 && !names.contains(id.to_string()) {
      missing.push(id)
    }
  }
  if !missing.is_empty() {
    let resolved = self.resolve_users(missing, token)
    for id in missing {
      let nick = match resolved.get(id) {
        Some(u) if u.nickname != "" => u.nickname
        _ => "用户#\{id}"
      }
      names[id.to_string()] = nick
    }
  }
  Some(names)
}

///|
/// Main HTTP request dispatcher for all 27 Meeting Room API endpoints, /api/health, and static SPA files.
pub async fn AppState::handle_request(
  self : AppState,
  req : @http.Request,
  body_reader : &@io.Reader,
  conn : @http.ServerConnection,
) -> Unit {
  let (raw_pathname, query) = @plugin_kit.parse_target(req.path)
  let api_path = normalize_api_pathname(raw_pathname)

  // Non-API routes -> static SPA file server
  if !api_path.has_prefix("/api/") && api_path != "/api" {
    drain_body(body_reader)
    match req.meth {
      @http.Get =>
        serve_meeting_room_static(
          self.config.static_dir,
          raw_pathname,
          false,
          req.headers,
          conn,
        )
      @http.Head =>
        serve_meeting_room_static(
          self.config.static_dir,
          raw_pathname,
          true,
          req.headers,
          conn,
        )
      _ =>
        send_app_err(
          conn,
          app_err(405, "Method not allowed", code="METHOD_NOT_ALLOWED"),
        )
    }
    return
  }

  let segs = @plugin_kit.split_path_segments(api_path)
  // segs[0] == "api"

  try {
    // ---- Health check: GET /api/health ----
    if segs.length() == 2 &&
      segs[1] == "health" &&
      (req.meth == @http.Get || req.meth == @http.Head) {
      drain_body(body_reader)
      let res : Map[String, Json] = Map([])
      res["ok"] = Json::boolean(true)
      res["status"] = Json::string("ok")
      res["app"] = Json::string("meeting-room")
      res["engine"] = Json::string("moonbit-native")
      res["version"] = Json::string(self.config.version)
      @plugin_kit.send_json(conn, 200, Json::object(res))
      return
    }

    // ---- Door Tablet Display endpoints (no Bearer auth, token in URL) ----
    if segs.length() >= 3 && segs[1] == "display" {
      let display_token = segs[2]
      // 24. GET /api/display/:token
      if segs.length() == 3 && req.meth == @http.Get {
        drain_body(body_reader)
        let tz_offset = parse_optional_query_int(query, "tzOffset")
        let state = self.store.get_display_state(display_token, tz_offset~)
        @plugin_kit.send_json(conn, 200, state.to_json())
        return
      }
      // 25. POST /api/display/:token/quick-book
      if segs.length() == 4 &&
        segs[3] == "quick-book" &&
        req.meth == @http.Post {
        let body = read_json_object_required(body_reader)
        let duration = json_int(body, "durationMinutes", 0)
        let title = json_str(body, "title", "")
        let item = self.store.quick_book_from_display(
          display_token,
          duration,
          title_raw=title,
        )
        let res : Map[String, Json] = Map([])
        res["item"] = item.to_display_json()
        @plugin_kit.send_json(conn, 201, Json::object(res))
        return
      }
      // 26. POST /api/display/:token/checkin
      if segs.length() == 4 && segs[3] == "checkin" && req.meth == @http.Post {
        drain_body(body_reader)
        let item = self.store.checkin_from_display(display_token)
        let res : Map[String, Json] = Map([])
        res["item"] = item.to_display_json()
        @plugin_kit.send_json(conn, 200, Json::object(res))
        return
      }
      // 27. POST /api/display/:token/end-early
      if segs.length() == 4 &&
        segs[3] == "end-early" &&
        req.meth == @http.Post {
        drain_body(body_reader)
        let item = self.store.end_early_from_display(display_token)
        let res : Map[String, Json] = Map([])
        res["item"] = item.to_display_json()
        @plugin_kit.send_json(conn, 200, Json::object(res))
        return
      }
    }

    // ---- 19. GET|HEAD /api/bookings/:id/recordings/:artifactId/audio (supports Bearer OR ?token=) ----
    if segs.length() == 6 &&
      segs[1] == "bookings" &&
      segs[3] == "recordings" &&
      segs[5] == "audio" &&
      (req.meth == @http.Get || req.meth == @http.Head) {
      drain_body(body_reader)
      let user = self.require_user_with_query_token(req.headers, query)
      let booking_id = match parse_positive_id(segs[2]) {
        Some(id) => id
        None => raise app_err(400, "无效的预约或录音 ID", code="INVALID_ID")
      }
      let artifact_id = match parse_positive_id(segs[4]) {
        Some(id) => id
        None => raise app_err(400, "无效的预约或录音 ID", code="INVALID_ID")
      }
      let booking = match self.store.get_booking_by_id(booking_id) {
        Some(b) => b
        None => raise app_err(404, "预约不存在", code="BOOKING_NOT_FOUND")
      }
      if !booking.can_view_private(Some(user)) {
        raise app_err(403, "无权播放该私密会议的录音", code="FORBIDDEN")
      }
      let artifact = match self.store.get_artifact_by_id(artifact_id) {
        Some(a) if a.booking_id == booking_id && a.kind == "recording" => a
        _ => raise app_err(404, "录音记录不存在", code="ARTIFACT_NOT_FOUND")
      }
      let resolved = match
        resolve_playable_audio_file(
          self.config.data_dir,
          booking_id,
          artifact_id,
          artifact.meta,
          artifact.mime_type,
        ) {
        Some(f) => f
        None =>
          raise app_err(404, "录音音频文件不存在", code="AUDIO_FILE_NOT_FOUND")
      }
      let range_hdr = req.headers.get(@http.CaseInsensitiveString("Range"))
      send_audio_stream_response(
        conn,
        resolved.file_path,
        resolved.mime_type,
        range_hdr,
        is_head=req.meth == @http.Head,
      )
      return
    }

    // ---- 1. GET /api/me ----
    if segs.length() == 2 && segs[1] == "me" && req.meth == @http.Get {
      drain_body(body_reader)
      let user = self.require_user(req.headers)
      let settings = self.store.get_global_settings()
      let res : Map[String, Json] = Map([])
      res["user"] = user.to_me_json()
      res["settings"] = settings.to_json()
      res["version"] = Json::string(self.config.version)
      @plugin_kit.send_json(conn, 200, Json::object(res))
      return
    }

    // ---- 2. GET / PATCH /api/settings ----
    if segs.length() == 2 && segs[1] == "settings" {
      if req.meth == @http.Get {
        drain_body(body_reader)
        let _ = self.require_admin(req.headers)
        let res : Map[String, Json] = Map([])
        res["settings"] = self.store.get_global_settings().to_json()
        @plugin_kit.send_json(conn, 200, Json::object(res))
        return
      }
      if req.meth == @http.Patch {
        let _ = self.require_admin(req.headers)
        let body = read_json_object_required(body_reader)
        let settings = self.store.update_global_settings(body)
        let res : Map[String, Json] = Map([])
        res["settings"] = settings.to_json()
        @plugin_kit.send_json(conn, 200, Json::object(res))
        return
      }
    }

    // ---- 3. GET / POST /api/rooms ----
    if segs.length() == 2 && segs[1] == "rooms" {
      if req.meth == @http.Get {
        drain_body(body_reader)
        let user = self.require_user(req.headers)
        let include_disabled = user.is_admin &&
          query.get("includeDisabled").unwrap_or("") == "1"
        let items = self.store.list_rooms(include_disabled~)
        let res : Map[String, Json] = Map([])
        res["items"] = Json::array(
          items.map(fn(r) { r.to_json(include_display_token=user.is_admin) }),
        )
        @plugin_kit.send_json(conn, 200, Json::object(res))
        return
      }
      if req.meth == @http.Post {
        let user = self.require_admin(req.headers)
        let body = read_json_object_required(body_reader)
        let tok = @plugin_kit.random_hex(16)
        let item = self.store.create_room(body, user.userid, display_token=tok)
        let res : Map[String, Json] = Map([])
        res["item"] = item.to_json(include_display_token=true)
        @plugin_kit.send_json(conn, 201, Json::object(res))
        return
      }
    }

    // ---- 4. PATCH / DELETE /api/rooms/:id ----
    if segs.length() == 3 && segs[1] == "rooms" {
      if req.meth == @http.Patch {
        let _ = self.require_admin(req.headers)
        let id = match parse_positive_id(segs[2]) {
          Some(v) => v
          None => {
            drain_body(body_reader)
            raise app_err(400, "无效的会议室 ID", code="INVALID_ID")
          }
        }
        let body = read_json_object_required(body_reader)
        let new_tok = if json_bool(body, "regenerateDisplayToken", false) {
          @plugin_kit.random_hex(16)
        } else {
          ""
        }
        let item = self.store.update_room(id, body, new_display_token=new_tok)
        let res : Map[String, Json] = Map([])
        res["item"] = item.to_json(include_display_token=true)
        @plugin_kit.send_json(conn, 200, Json::object(res))
        return
      }
      if req.meth == @http.Delete {
        drain_body(body_reader)
        let _ = self.require_admin(req.headers)
        let id = match parse_positive_id(segs[2]) {
          Some(v) => v
          None => raise app_err(400, "无效的会议室 ID", code="INVALID_ID")
        }
        let booking_ids = self.store.delete_room(id)
        for bid in booking_ids {
          delete_booking_recording_files(self.config.data_dir, bid)
        }
        let res : Map[String, Json] = Map([])
        res["ok"] = Json::boolean(true)
        @plugin_kit.send_json(conn, 200, Json::object(res))
        return
      }
    }

    // ---- 6. GET /api/bookings/available ----
    if segs.length() == 3 &&
      segs[1] == "bookings" &&
      segs[2] == "available" &&
      req.meth == @http.Get {
      drain_body(body_reader)
      let user = self.require_user(req.headers)
      let start_raw = match query.get("startMs") {
        Some(s) if s.trim().to_owned() != "" => Some(s)
        _ => query.get("start")
      }
      let end_raw = match query.get("endMs") {
        Some(s) if s.trim().to_owned() != "" => Some(s)
        _ => query.get("end")
      }
      let start_ms = match start_raw {
        Some(s) => parse_timestamp_str(s)
        None => None
      }
      let end_ms = match end_raw {
        Some(s) => parse_timestamp_str(s)
        None => None
      }
      match (start_ms, end_ms) {
        (Some(s), Some(e)) if s < e => {
          let min_capacity = parse_optional_query_int(query, "minCapacity")
          let tag = query.get("tag")
          let floor = query.get("floor")
          let items = self.store.find_available_rooms(
            s,
            e,
            min_capacity~,
            tag~,
            floor~,
          )
          let res : Map[String, Json] = Map([])
          res["startMs"] = Json::number(s.to_double())
          res["endMs"] = Json::number(e.to_double())
          res["items"] = Json::array(
            items.map(fn(r) { r.to_json(include_display_token=user.is_admin) }),
          )
          @plugin_kit.send_json(conn, 200, Json::object(res))
          return
        }
        _ =>
          raise app_err(
            400,
            "请提供有效的 startMs/start 与 endMs/end 时间参数（结束时间需晚于开始时间）",
            code="INVALID_TIME_RANGE",
          )
      }
    }

    // ---- 5. GET / POST /api/bookings ----
    if segs.length() == 2 && segs[1] == "bookings" {
      if req.meth == @http.Get {
        drain_body(body_reader)
        let user = self.require_user(req.headers)
        let date = match query.get("date") {
          Some(d) if d.trim().to_owned() != "" => Some(d.trim().to_owned())
          _ => None
        }
        let tz_offset = parse_optional_query_int(query, "tzOffset")
        let from_ms = match query.get("fromMs") {
          Some(s) => parse_timestamp_str(s)
          None => None
        }
        let to_ms = match query.get("toMs") {
          Some(s) => parse_timestamp_str(s)
          None => None
        }
        let room_id : Int32? = match query.get("roomId") {
          Some(raw) if raw.trim().to_owned() != "" =>
            match parse_positive_id(raw) {
              Some(v) => Some(v)
              None =>
                raise app_err(400, "无效的 roomId 参数", code="INVALID_ROOM_ID")
            }
          _ => None
        }
        let mine = query.get("mine").unwrap_or("") == "1"
        let include_cancelled = query.get("includeCancelled").unwrap_or("") == "1"
        let items = self.store.list_bookings(
          user,
          date~,
          tz_offset~,
          from_ms~,
          to_ms~,
          room_id~,
          mine~,
          include_cancelled~,
        )
        let res : Map[String, Json] = Map([])
        res["items"] = Json::array(
          items.map(fn(b) { b.to_json(Some(user)) }),
        )
        @plugin_kit.send_json(conn, 200, Json::object(res))
        return
      }
      if req.meth == @http.Post {
        let user = self.require_user(req.headers)
        let body = read_json_object_required(body_reader)
        let start_ms = match parse_timestamp_json(body.get("startMs")) {
          Some(v) => Some(v)
          None => parse_timestamp_json(body.get("start"))
        }
        let end_ms = match parse_timestamp_json(body.get("endMs")) {
          Some(v) => Some(v)
          None => parse_timestamp_json(body.get("end"))
        }
        let (s_ms, e_ms) = match (start_ms, end_ms) {
          (Some(s), Some(e)) => (s, e)
          _ =>
            raise app_err(
              400,
              "请提供有效的开始与结束时间",
              code="INVALID_TIME_RANGE",
            )
        }
        let raw_att_ids = json_int_array(body, "attendeeIds")
        let raw_att_names = json_str_map(body, "attendeeNames")
        let tok_opt = @plugin_kit.extract_bearer_token(req.headers)
        let enriched_names = self.enrich_attendee_names(
          raw_att_ids,
          raw_att_names,
          tok_opt,
        )
        let repeat = json_str(body, "repeat", "none")
        let repeat_count = match body.get("repeatCount") {
          Some(v) => parse_strict_int(v).unwrap_or(-1)
          None => 1
        }
        let remind_minutes = match body.get("remindMinutes") {
          Some(v) => parse_strict_int(v).unwrap_or(-1)
          None => 15
        }
        let series_uuid = if repeat != "none" && repeat_count > 1 {
          format_uuid_from_hex32(@plugin_kit.random_hex(16))
        } else {
          ""
        }
        let result = self.store.create_bookings(
          json_int(body, "roomId", 0),
          json_str(body, "title", ""),
          s_ms,
          e_ms,
          user,
          attendee_ids=raw_att_ids.unwrap_or([]),
          attendee_names=enriched_names.unwrap_or(Map([])),
          agenda=json_str(body, "agenda", ""),
          is_private=json_bool(body, "isPrivate", false),
          remind_minutes~,
          with_video=json_bool(body, "withVideo", false),
          meeting_url=json_str(body, "meetingUrl", ""),
          repeat~,
          repeat_count~,
          skip_conflicts=json_bool(body, "skipConflicts", false),
          source=json_str(body, "source", "app"),
          tz_offset=json_opt_int(body, "tzOffset"),
          series_uuid~,
        )
        let _ = self.notify_booking_created(
          result.items,
          result.room,
          user,
          tok_opt,
        )
        let res : Map[String, Json] = Map([])
        res["item"] = result.item.to_json(Some(user))
        res["items"] = Json::array(
          result.items.map(fn(b) { b.to_json(Some(user)) }),
        )
        res["skippedDates"] = Json::array(
          result.skipped_dates.map(Json::string),
        )
        @plugin_kit.send_json(conn, 201, Json::object(res))
        return
      }
    }

    // ---- 7. GET / PATCH /api/bookings/:id ----
    if segs.length() == 3 && segs[1] == "bookings" {
      if req.meth == @http.Get {
        drain_body(body_reader)
        let user = self.require_user(req.headers)
        let id = match parse_positive_id(segs[2]) {
          Some(v) => v
          None => raise app_err(400, "无效的预约 ID", code="INVALID_ID")
        }
        let row = match self.store.get_booking_by_id(id) {
          Some(b) => b
          None => raise app_err(404, "预约不存在", code="BOOKING_NOT_FOUND")
        }
        if !row.can_view_private(Some(user)) {
          raise app_err(403, "无权查看该私密会议的详情", code="FORBIDDEN")
        }
        let artifacts = self.store.list_artifacts_by_booking(id)
        let res : Map[String, Json] = Map([])
        res["item"] = row.to_json(Some(user))
        res["artifacts"] = Json::array(
          artifacts.map(fn(a) { a.to_json() }),
        )
        @plugin_kit.send_json(conn, 200, Json::object(res))
        return
      }
      if req.meth == @http.Patch {
        let user = self.require_user(req.headers)
        let id = match parse_positive_id(segs[2]) {
          Some(v) => v
          None => {
            drain_body(body_reader)
            raise app_err(400, "无效的预约 ID", code="INVALID_ID")
          }
        }
        let body = read_json_object_required(body_reader)
        let has_start = body.contains("startMs") || body.contains("start")
        let has_end = body.contains("endMs") || body.contains("end")
        let start_ms = if has_start {
          match parse_timestamp_json(body.get("startMs")) {
            Some(v) => Some(v)
            None => parse_timestamp_json(body.get("start"))
          }
        } else {
          None
        }
        let end_ms = if has_end {
          match parse_timestamp_json(body.get("endMs")) {
            Some(v) => Some(v)
            None => parse_timestamp_json(body.get("end"))
          }
        } else {
          None
        }
        if has_start && start_ms is None {
          raise app_err(400, "无效的开始时间", code="INVALID_TIME_RANGE")
        }
        if has_end && end_ms is None {
          raise app_err(400, "无效的结束时间", code="INVALID_TIME_RANGE")
        }
        let raw_att_ids = json_int_array(body, "attendeeIds")
        let raw_att_names = json_str_map(body, "attendeeNames")
        let tok_opt = @plugin_kit.extract_bearer_token(req.headers)
        let enriched_names = self.enrich_attendee_names(
          raw_att_ids,
          raw_att_names,
          tok_opt,
        )
        let remind_opt : Int32? = match body.get("remindMinutes") {
          Some(v) => Some(parse_strict_int(v).unwrap_or(-1))
          None => None
        }
        let result = self.store.update_booking(
          id,
          user,
          room_id=json_opt_int(body, "roomId"),
          title=json_opt_str(body, "title"),
          start_ms~,
          end_ms~,
          attendee_ids=raw_att_ids,
          attendee_names=enriched_names,
          agenda=json_opt_str(body, "agenda"),
          is_private=json_opt_bool(body, "isPrivate"),
          remind_minutes=remind_opt,
          with_video=json_opt_bool(body, "withVideo"),
          meeting_url=json_opt_str(body, "meetingUrl"),
          tz_offset=json_opt_int(body, "tzOffset"),
        )
        let _ = self.notify_booking_updated(
          result.item,
          result.room,
          user,
          result.previous_attendee_ids,
          tok_opt,
        )
        let res : Map[String, Json] = Map([])
        res["item"] = result.item.to_json(Some(user))
        @plugin_kit.send_json(conn, 200, Json::object(res))
        return
      }
    }

    // ---- Booking sub-routes: /api/bookings/:id/... ----
    if segs.length() >= 4 && segs[1] == "bookings" {
      let booking_id = match parse_positive_id(segs[2]) {
        Some(v) => v
        None => {
          drain_body(body_reader)
          raise app_err(400, "无效的预约 ID", code="INVALID_ID")
        }
      }
      let sub = segs[3]

      // 8. POST /api/bookings/:id/cancel
      if segs.length() == 4 && sub == "cancel" && req.meth == @http.Post {
        let user = self.require_user(req.headers)
        let body = read_json_object_optional(body_reader)
        let scope = if json_str(body, "scope", "single") == "series" {
          "series"
        } else {
          "single"
        }
        let result = self.store.cancel_booking(booking_id, scope, user)
        let tok_opt = @plugin_kit.extract_bearer_token(req.headers)
        let _ = self.notify_booking_cancelled(
          result.item,
          result.cancelled_ids.length(),
          result.room,
          user,
          tok_opt,
        )
        let res : Map[String, Json] = Map([])
        res["item"] = result.item.to_json(Some(user))
        res["cancelledIds"] = Json::array(
          result.cancelled_ids.map(fn(x) { Json::number(x.to_double()) }),
        )
        @plugin_kit.send_json(conn, 200, Json::object(res))
        return
      }

      // 9. POST /api/bookings/:id/end-early
      if segs.length() == 4 && sub == "end-early" && req.meth == @http.Post {
        drain_body(body_reader)
        let user = self.require_user(req.headers)
        let item = self.store.end_booking_early(booking_id, actor=Some(user))
        let res : Map[String, Json] = Map([])
        res["item"] = item.to_json(Some(user))
        @plugin_kit.send_json(conn, 200, Json::object(res))
        return
      }

      // 10. POST /api/bookings/:id/checkin
      if segs.length() == 4 && sub == "checkin" && req.meth == @http.Post {
        drain_body(body_reader)
        let user = self.require_user(req.headers)
        let item = self.store.checkin_booking(
          booking_id,
          user.userid,
          actor=Some(user),
        )
        let res : Map[String, Json] = Map([])
        res["item"] = item.to_json(Some(user))
        @plugin_kit.send_json(conn, 200, Json::object(res))
        return
      }

      // 11. GET /api/bookings/:id/artifacts
      if segs.length() == 4 && sub == "artifacts" && req.meth == @http.Get {
        drain_body(body_reader)
        let user = self.require_user(req.headers)
        let booking = match self.store.get_booking_by_id(booking_id) {
          Some(b) => b
          None => raise app_err(404, "预约不存在", code="BOOKING_NOT_FOUND")
        }
        if !booking.can_view_private(Some(user)) {
          raise app_err(403, "无权查看该私密会议的录音与纪要", code="FORBIDDEN")
        }
        let tok_opt = @plugin_kit.extract_bearer_token(req.headers)
        let caps = self.get_ai_capabilities(operator_token=tok_opt)
        let grouped = group_booking_artifacts(
          self.store.list_artifacts_by_booking(booking_id),
        )
        let res : Map[String, Json] = Map([])
        res["capabilities"] = caps.to_json()
        res["recordings"] = Json::array(
          grouped.recordings.map(fn(a) { a.to_json() }),
        )
        res["transcripts"] = Json::array(
          grouped.transcripts.map(fn(a) { a.to_json() }),
        )
        res["notes"] = match grouped.notes {
          Some(n) => n.to_json()
          None => Json::null()
        }
        res["summary"] = match grouped.summary {
          Some(s) => s.to_json()
          None => Json::null()
        }
        res["transcriptionStatus"] = Json::string(grouped.transcription_status)
        @plugin_kit.send_json(conn, 200, Json::object(res))
        return
      }

      // 12. DELETE /api/bookings/:id/artifacts/:artifactId
      if segs.length() == 5 && sub == "artifacts" && req.meth == @http.Delete {
        drain_body(body_reader)
        let user = self.require_user(req.headers)
        let artifact_id = match parse_positive_id(segs[4]) {
          Some(v) => v
          None => raise app_err(400, "无效的预约或产物 ID", code="INVALID_ID")
        }
        let booking = match self.store.get_booking_by_id(booking_id) {
          Some(b) => b
          None => raise app_err(404, "预约不存在", code="BOOKING_NOT_FOUND")
        }
        let artifact = match self.store.get_artifact_by_id(artifact_id) {
          Some(a) if a.booking_id == booking_id => a
          _ => raise app_err(404, "会议产物不存在", code="ARTIFACT_NOT_FOUND")
        }
        let can_del = user.is_admin ||
          booking.organizer_id == user.userid ||
          (artifact.created_by > 0 && artifact.created_by == user.userid)
        if !can_del {
          raise app_err(
            403,
            "仅创建者、会议发起人或管理员可删除该记录",
            code="FORBIDDEN",
          )
        }
        let (was_recording, _) = self.store.delete_artifact_cascade(
          booking_id,
          artifact_id,
        )
        if was_recording {
          delete_recording_files(self.config.data_dir, booking_id, artifact_id)
        }
        let res : Map[String, Json] = Map([])
        res["deleted"] = Json::boolean(true)
        @plugin_kit.send_json(conn, 200, Json::object(res))
        return
      }

      // 13. GET /api/bookings/:id/context
      if segs.length() == 4 && sub == "context" && req.meth == @http.Get {
        drain_body(body_reader)
        let user = self.require_user(req.headers)
        let booking = match self.store.get_booking_by_id(booking_id) {
          Some(b) => b
          None => raise app_err(404, "预约不存在", code="BOOKING_NOT_FOUND")
        }
        if !booking.can_view_private(Some(user)) {
          raise app_err(
            403,
            "无权读取该私密会议的上下文与转写内容",
            code="FORBIDDEN",
          )
        }
        let room = self.store.get_room_by_id(booking.room_id)
        let grouped = group_booking_artifacts(
          self.store.list_artifacts_by_booking(booking_id),
        )
        let res : Map[String, Json] = Map([])
        res["booking"] = booking.to_json(Some(user))
        res["room"] = match room {
          Some(r) => r.to_json(include_display_token=false)
          None => Json::null()
        }
        res["recordings"] = Json::array(
          grouped.recordings.map(fn(a) { a.to_json() }),
        )
        res["transcripts"] = Json::array(
          grouped.transcripts.map(fn(a) { a.to_json() }),
        )
        res["transcriptText"] = Json::string(grouped.transcript_text)
        res["notes"] = match grouped.notes {
          Some(n) => n.to_json()
          None => Json::null()
        }
        res["summary"] = match grouped.summary {
          Some(s) => s.to_json()
          None => Json::null()
        }
        res["transcriptionStatus"] = Json::string(grouped.transcription_status)
        @plugin_kit.send_json(conn, 200, Json::object(res))
        return
      }

      // 14. PUT /api/bookings/:id/notes
      if segs.length() == 4 && sub == "notes" && req.meth == @http.Put {
        let user = self.require_user(req.headers)
        let booking = match self.store.get_booking_by_id(booking_id) {
          Some(b) => b
          None => {
            drain_body(body_reader)
            raise app_err(404, "预约不存在", code="BOOKING_NOT_FOUND")
          }
        }
        if !booking.is_participant(user) {
          drain_body(body_reader)
          raise app_err(403, "仅会议发起人、参会人或管理员可编辑会议笔记", code="FORBIDDEN")
        }
        let body = read_json_object_required(body_reader)
        let content = match body.get("content") {
          Some(String(s)) => s
          _ =>
            raise app_err(
              400,
              "请求体必须包含字符串类型的 content 字段",
              code="INVALID_BODY",
            )
        }
        let notes = self.store.upsert_booking_notes(
          booking_id,
          content,
          user.userid,
        )
        let res : Map[String, Json] = Map([])
        res["notes"] = notes.to_json()
        @plugin_kit.send_json(conn, 200, Json::object(res))
        return
      }

      // 15. POST /api/bookings/:id/recordings/start
      if segs.length() == 5 &&
        sub == "recordings" &&
        segs[4] == "start" &&
        req.meth == @http.Post {
        let user = self.require_user(req.headers)
        let booking = match self.store.get_booking_by_id(booking_id) {
          Some(b) => b
          None => {
            drain_body(body_reader)
            raise app_err(404, "预约不存在", code="BOOKING_NOT_FOUND")
          }
        }
        if !booking.is_participant(user) {
          drain_body(body_reader)
          raise app_err(403, "仅会议发起人、参会人或管理员可开始录音", code="FORBIDDEN")
        }
        let body = read_json_object_optional(body_reader)
        let title = clip_chars(json_str(body, "title", "").trim().to_owned(), 200)
        let raw_mime = clip_chars(
          json_str(body, "mimeType", "").trim().to_owned(),
          100,
        )
        let mime_type = if raw_mime == "" { "audio/webm" } else { raw_mime }
        let meta : Map[String, Json] = Map([])
        if title != "" {
          meta["title"] = Json::string(title)
        }
        meta["chunks"] = Json::array([])
        meta["merged"] = Json::boolean(false)

        let created = self.store.create_artifact(
          booking_id,
          "recording",
          content=title,
          status="recording",
          mime_type~,
          meta~,
          created_by=user.userid,
        )
        let audio_url = build_recording_audio_url(booking_id, created.id)
        let artifact = self.store.update_artifact(
          created.id,
          audio_url=Some(audio_url),
        ).unwrap_or(created)
        let _ = ensure_artifact_recording_dir(
          self.config.data_dir,
          booking_id,
          artifact.id,
        )
        let res : Map[String, Json] = Map([])
        res["artifact"] = artifact.to_json()
        @plugin_kit.send_json(conn, 201, Json::object(res))
        return
      }

      // 16. POST /api/bookings/:id/recordings/upload
      if segs.length() == 5 &&
        sub == "recordings" &&
        segs[4] == "upload" &&
        req.meth == @http.Post {
        let user = self.require_user(req.headers)
        let booking = match self.store.get_booking_by_id(booking_id) {
          Some(b) => b
          None => {
            drain_body(body_reader)
            raise app_err(404, "预约不存在", code="BOOKING_NOT_FOUND")
          }
        }
        if !booking.is_participant(user) {
          drain_body(body_reader)
          raise app_err(403, "仅会议发起人、参会人或管理员可上传会议录音", code="FORBIDDEN")
        }
        let ct = req.headers
          .get(@http.CaseInsensitiveString("Content-Type"))
          .unwrap_or("")
        let raw = @plugin_kit.read_body_bytes(
          body_reader,
          MAX_AUDIO_UPLOAD_BYTES + 1024 * 1024,
        ) catch {
          @plugin_kit.PayloadTooLarge(_) =>
            raise app_err(413, "单次上传音频大小不能超过 200MB", code="FILE_TOO_LARGE")
          _ =>
            raise app_err(
              400,
              "请以 multipart/form-data 上传音频文件",
              code="INVALID_BODY",
            )
        }
        let parts = @plugin_kit.parse_multipart(ct, raw) catch {
          _ =>
            raise app_err(
              400,
              "请以 multipart/form-data 上传音频文件",
              code="INVALID_BODY",
            )
        }
        let mut file_part : @plugin_kit.MultipartPart? = None
        let mut raw_title : String? = None
        let mut raw_duration : String? = None
        let mut raw_auto : String? = None
        for p in parts {
          if p.name == "file" {
            file_part = Some(p)
          } else if p.name == "title" {
            raw_title = Some(@utf8.decode(p.data) catch { _ => "" })
          } else if p.name == "durationSec" {
            raw_duration = Some(@utf8.decode(p.data) catch { _ => "" })
          } else if p.name == "autoTranscribe" {
            raw_auto = Some(@utf8.decode(p.data) catch { _ => "" })
          }
        }
        let fp = match file_part {
          Some(p) if p.data.length() > 0 => p
          _ =>
            raise app_err(400, "请提供非空的音频文件（file）", code="MISSING_FILE")
        }
        if fp.data.length() > MAX_AUDIO_UPLOAD_BYTES {
          raise app_err(413, "单次上传音频大小不能超过 200MB", code="FILE_TOO_LARGE")
        }
        let file_name = fp.filename.unwrap_or("")
        let ext = match resolve_audio_extension(file_name, fp.content_type) {
          Some(e) => e
          None =>
            raise app_err(
              400,
              "不支持的音频格式，仅支持 mp3/m4a/wav/webm/ogg/flac/mp4/mpeg/mpga/aac/amr/opus",
              code="UNSUPPORTED_AUDIO_FORMAT",
            )
        }
        let title = match raw_title {
          Some(s) if s.trim().to_owned() != "" =>
            clip_chars(s.trim().to_owned(), 200)
          _ =>
            if file_name != "" {
              clip_chars(strip_filename_ext(file_name), 200)
            } else {
              ""
            }
        }
        let provided_duration = parse_non_neg_int_str(raw_duration)
        let auto_transcribe = parse_form_bool(raw_auto, true)
        let mime_type = if fp.content_type.trim().to_owned() != "" {
          fp.content_type.trim().to_owned()
        } else {
          mime_type_for_extension(ext)
        }

        let init_meta : Map[String, Json] = Map([])
        if title != "" {
          init_meta["title"] = Json::string(title)
        }
        if file_name != "" {
          init_meta["originalName"] = Json::string(file_name)
        }
        init_meta["ext"] = Json::string(ext)
        init_meta["autoTranscribe"] = Json::boolean(auto_transcribe)

        let created = self.store.create_artifact(
          booking_id,
          "recording",
          content=title,
          status="uploaded",
          mime_type~,
          file_size=fp.data.length().to_int64(),
          duration_sec=provided_duration.unwrap_or(0),
          meta=init_meta,
          created_by=user.userid,
        )
        let (saved_name, saved_path, saved_size) = save_uploaded_audio_file(
          self.config.data_dir,
          booking_id,
          created.id,
          ext,
          fp.data,
        )
        let mut duration_sec = provided_duration.unwrap_or(0)
        if duration_sec <= 0 {
          duration_sec = probe_audio_duration_sec(self.ffmpeg, saved_path)
        }
        let final_meta = copy_json_map(created.meta)
        final_meta["filename"] = Json::string(saved_name)
        final_meta["ext"] = Json::string(ext)
        final_meta["autoTranscribe"] = Json::boolean(auto_transcribe)

        let artifact = self.store.update_artifact(
          created.id,
          audio_url=Some(build_recording_audio_url(booking_id, created.id)),
          file_size=Some(saved_size),
          duration_sec=Some(duration_sec),
          meta=Some(final_meta),
        ).unwrap_or(created)

        if auto_transcribe {
          let tok_opt = @plugin_kit.extract_bearer_token(req.headers)
          let caps = self.get_ai_capabilities(operator_token=tok_opt)
          if !caps.host_upgrade_required {
            let _ = self.transcriber.enqueue(
              artifact.id,
              operator_token=tok_opt,
            )
          }
        }
        let res : Map[String, Json] = Map([])
        res["artifact"] = artifact.to_json()
        @plugin_kit.send_json(conn, 201, Json::object(res))
        return
      }

      // 17. POST /api/bookings/:id/recordings/:artifactId/chunks
      if segs.length() == 6 &&
        sub == "recordings" &&
        segs[5] == "chunks" &&
        req.meth == @http.Post {
        let user = self.require_user(req.headers)
        let artifact_id = match parse_positive_id(segs[4]) {
          Some(v) => v
          None => {
            drain_body(body_reader)
            raise app_err(400, "无效的预约或录音 ID", code="INVALID_ID")
          }
        }
        let booking = match self.store.get_booking_by_id(booking_id) {
          Some(b) => b
          None => {
            drain_body(body_reader)
            raise app_err(404, "预约不存在", code="BOOKING_NOT_FOUND")
          }
        }
        if !booking.is_participant(user) {
          drain_body(body_reader)
          raise app_err(403, "仅会议发起人、参会人或管理员可上传录音分片", code="FORBIDDEN")
        }
        let existing = match self.store.get_artifact_by_id(artifact_id) {
          Some(a) if a.booking_id == booking_id && a.kind == "recording" => a
          _ => {
            drain_body(body_reader)
            raise app_err(404, "录音记录不存在", code="ARTIFACT_NOT_FOUND")
          }
        }
        if existing.status != "recording" {
          drain_body(body_reader)
          raise app_err(400, "该录音已结束，无法继续追加分片", code="RECORDING_CLOSED")
        }

        let ct = req.headers
          .get(@http.CaseInsensitiveString("Content-Type"))
          .unwrap_or("")
        let raw = @plugin_kit.read_body_bytes(
          body_reader,
          MAX_AUDIO_UPLOAD_BYTES + 1024 * 1024,
        ) catch {
          @plugin_kit.PayloadTooLarge(_) =>
            raise app_err(413, "录音总大小不能超过 200MB", code="FILE_TOO_LARGE")
          _ =>
            raise app_err(
              400,
              "请以 multipart/form-data 上传录音分片",
              code="INVALID_BODY",
            )
        }
        let parts = @plugin_kit.parse_multipart(ct, raw) catch {
          _ =>
            raise app_err(
              400,
              "请以 multipart/form-data 上传录音分片",
              code="INVALID_BODY",
            )
        }
        let mut file_part : @plugin_kit.MultipartPart? = None
        let mut raw_seq : String? = None
        let mut raw_dur : String? = None
        for p in parts {
          if p.name == "chunk" || (p.name == "file" && file_part is None) {
            file_part = Some(p)
          } else if p.name == "seq" {
            raw_seq = Some(@utf8.decode(p.data) catch { _ => "" })
          } else if p.name == "durationSec" {
            raw_dur = Some(@utf8.decode(p.data) catch { _ => "" })
          }
        }
        let fp = match file_part {
          Some(p) if p.data.length() > 0 => p
          _ =>
            raise app_err(
              400,
              "缺少有效的音频分片文件（chunk/file）",
              code="MISSING_FILE",
            )
        }
        let existing_chunks = {
          let from_meta = json_str_array_val(existing.meta.get("chunks"))
          if existing.meta.contains("chunks") {
            from_meta
          } else {
            list_chunk_files(self.config.data_dir, booking_id, artifact_id)
          }
        }
        let seq : Int32 = match raw_seq {
          None => existing_chunks.length() + 1
          Some(s) if s.trim().to_owned() == "" => existing_chunks.length() + 1
          Some(s) => {
            let parsed = @string.parse_int(s.trim().to_owned()) catch {
              _ => raise app_err(400, "seq 必须为 1~9999 的正整数", code="INVALID_SEQ")
            }
            if parsed <= 0 || parsed > 9999 {
              raise app_err(400, "seq 必须为 1~9999 的正整数", code="INVALID_SEQ")
            }
            parsed
          }
        }
        let duration_sec = parse_non_neg_int_str(raw_dur)
        let dir = ensure_artifact_recording_dir(
          self.config.data_dir,
          booking_id,
          artifact_id,
        )
        let target_name = chunk_filename(seq)
        let other_chunks : Array[String] = []
        for c in existing_chunks {
          if c != target_name {
            other_chunks.push(c)
          }
        }
        let projected = sum_files_size(dir, other_chunks) +
          fp.data.length().to_int64()
        if projected > MAX_AUDIO_UPLOAD_BYTES.to_int64() {
          raise app_err(413, "录音总大小不能超过 200MB", code="FILE_TOO_LARGE")
        }

        let (saved_name, _, _) = save_chunk_file(
          self.config.data_dir,
          booking_id,
          artifact_id,
          seq,
          fp.data,
        )
        let next_chunks : Array[String] = []
        for c in existing_chunks {
          if !next_chunks.contains(c) {
            next_chunks.push(c)
          }
        }
        if !next_chunks.contains(saved_name) {
          next_chunks.push(saved_name)
        }
        next_chunks.sort()
        let total_size = sum_files_size(dir, next_chunks)

        let next_meta = copy_json_map(existing.meta)
        next_meta["chunks"] = Json::array(next_chunks.map(Json::string))
        let next_dur = match duration_sec {
          Some(d) if d > existing.duration_sec => d
          _ => existing.duration_sec
        }
        let updated = self.store.update_artifact(
          artifact_id,
          file_size=Some(total_size),
          duration_sec=Some(next_dur),
          meta=Some(next_meta),
        ).unwrap_or(existing)

        let res : Map[String, Json] = Map([])
        res["artifact"] = updated.to_json()
        res["seq"] = Json::number(seq.to_double())
        res["chunksCount"] = Json::number(next_chunks.length().to_double())
        @plugin_kit.send_json(conn, 200, Json::object(res))
        return
      }

      // 18. POST /api/bookings/:id/recordings/:artifactId/finish
      if segs.length() == 6 &&
        sub == "recordings" &&
        segs[5] == "finish" &&
        req.meth == @http.Post {
        let user = self.require_user(req.headers)
        let artifact_id = match parse_positive_id(segs[4]) {
          Some(v) => v
          None => {
            drain_body(body_reader)
            raise app_err(400, "无效的预约或录音 ID", code="INVALID_ID")
          }
        }
        let booking = match self.store.get_booking_by_id(booking_id) {
          Some(b) => b
          None => {
            drain_body(body_reader)
            raise app_err(404, "预约不存在", code="BOOKING_NOT_FOUND")
          }
        }
        if !booking.is_participant(user) {
          drain_body(body_reader)
          raise app_err(403, "仅会议发起人、参会人或管理员可结束录音", code="FORBIDDEN")
        }
        let existing = match self.store.get_artifact_by_id(artifact_id) {
          Some(a) if a.booking_id == booking_id && a.kind == "recording" => a
          _ => {
            drain_body(body_reader)
            raise app_err(404, "录音记录不存在", code="ARTIFACT_NOT_FOUND")
          }
        }
        let body = read_json_object_optional(body_reader)
        let auto_transcribe = match body.get("autoTranscribe") {
          Some(False) => false
          _ => true
        }
        let provided_duration = parse_non_neg_int_json(body.get("durationSec"))

        let disk_chunks = list_chunk_files(
          self.config.data_dir,
          booking_id,
          artifact_id,
        )
        let meta_chunks = json_str_array_val(existing.meta.get("chunks"))
        let chunks : Array[String] = []
        for c in meta_chunks {
          if !chunks.contains(c) {
            chunks.push(c)
          }
        }
        for c in disk_chunks {
          if !chunks.contains(c) {
            chunks.push(c)
          }
        }
        chunks.sort()
        if chunks.is_empty() {
          raise app_err(400, "尚未上传任何录音分片，无法结束录音", code="NO_AUDIO_CHUNKS")
        }

        let merge_res = merge_recording_chunks(
          self.ffmpeg,
          self.config.data_dir,
          booking_id,
          artifact_id,
          chunks,
        )
        let mut duration_sec = provided_duration.unwrap_or(existing.duration_sec)
        if duration_sec <= 0 && merge_res.filename is Some(fname) {
          let dir = artifact_recording_dir(
            self.config.data_dir,
            booking_id,
            artifact_id,
          )
          duration_sec = probe_audio_duration_sec(self.ffmpeg, "\{dir}/\{fname}")
        }

        let next_meta = copy_json_map(existing.meta)
        next_meta["chunks"] = Json::array(chunks.map(Json::string))
        next_meta["merged"] = Json::boolean(merge_res.merged)
        next_meta["autoTranscribe"] = Json::boolean(auto_transcribe)
        match merge_res.filename {
          Some(fname) => next_meta["filename"] = Json::string(fname)
          None => next_meta.remove("filename")
        }

        let audio_url = if existing.audio_url != "" {
          existing.audio_url
        } else {
          build_recording_audio_url(booking_id, artifact_id)
        }
        let artifact = self.store.update_artifact(
          artifact_id,
          status=Some("uploaded"),
          error_msg=Some(""),
          duration_sec=Some(duration_sec),
          file_size=Some(merge_res.file_size),
          audio_url=Some(audio_url),
          meta=Some(next_meta),
        ).unwrap_or(existing)

        if auto_transcribe {
          let tok_opt = @plugin_kit.extract_bearer_token(req.headers)
          let caps = self.get_ai_capabilities(operator_token=tok_opt)
          if !caps.host_upgrade_required {
            let _ = self.transcriber.enqueue(
              artifact.id,
              operator_token=tok_opt,
            )
          }
        }
        let res : Map[String, Json] = Map([])
        res["artifact"] = artifact.to_json()
        @plugin_kit.send_json(conn, 200, Json::object(res))
        return
      }

      // 20. POST /api/bookings/:id/transcribe
      if segs.length() == 4 && sub == "transcribe" && req.meth == @http.Post {
        let user = self.require_user(req.headers)
        let booking = match self.store.get_booking_by_id(booking_id) {
          Some(b) => b
          None => {
            drain_body(body_reader)
            raise app_err(404, "预约不存在", code="BOOKING_NOT_FOUND")
          }
        }
        if !booking.is_participant(user) {
          drain_body(body_reader)
          raise app_err(403, "仅会议发起人、参会人或管理员可触发语音转写", code="FORBIDDEN")
        }
        let body = read_json_object_optional(body_reader)
        let language = clip_chars(
          json_str(body, "language", "").trim().to_owned(),
          32,
        )
        let raw_wait = match body.get("waitSeconds") {
          Some(Number(d, ..)) => d
          Some(String(s)) => @string.parse_double(s.trim().to_owned()) catch {
            _ => 0.0
          }
          _ => 0.0
        }
        let wait_sec = if raw_wait < 0.0 {
          0.0
        } else if raw_wait > 25.0 {
          25.0
        } else {
          raw_wait
        }

        let tok_opt = @plugin_kit.extract_bearer_token(req.headers)
        let queued_ids : Array[Int32] = []
        let wait_ids : Array[Int32] = []

        if body.get("artifactId") is Some(aid_val) && !(aid_val is Null) {
          let target_id = match parse_strict_int(aid_val) {
            Some(v) if v > 0 => v
            _ => raise app_err(400, "无效的 artifactId 参数", code="INVALID_ID")
          }
          let target = match self.store.get_artifact_by_id(target_id) {
            Some(a) if a.booking_id == booking_id && a.kind == "recording" => a
            _ => raise app_err(404, "录音记录不存在", code="ARTIFACT_NOT_FOUND")
          }
          if target.status == "recording" {
            raise app_err(
              400,
              "录音尚未结束，请先结束录音再转写",
              code="RECORDING_IN_PROGRESS",
            )
          }
          if target.status == "ready" {
            let next_meta = copy_json_map(target.meta)
            next_meta.remove("completedSegments")
            next_meta.remove("completedSegmentIndices")
            next_meta["autoTranscribe"] = Json::boolean(true)
            let _ = self.store.update_artifact(
              target.id,
              status=Some("uploaded"),
              error_msg=Some(""),
              meta=Some(next_meta),
            )
          } else if target.status == "failed" {
            let next_meta = copy_json_map(target.meta)
            next_meta["autoTranscribe"] = Json::boolean(true)
            let _ = self.store.update_artifact(
              target.id,
              status=Some("uploaded"),
              error_msg=Some(""),
              meta=Some(next_meta),
            )
          } else if target.status == "uploaded" &&
            !json_bool(target.meta, "autoTranscribe", true) {
            let next_meta = copy_json_map(target.meta)
            next_meta["autoTranscribe"] = Json::boolean(true)
            let _ = self.store.update_artifact(
              target.id,
              meta=Some(next_meta),
            )
          }
          if target.status != "transcribing" {
            let _ = self.transcriber.enqueue(
              target.id,
              language~,
              operator_token=tok_opt,
            )
            queued_ids.push(target.id)
          }
          wait_ids.push(target.id)
        } else {
          let all = group_booking_artifacts(
            self.store.list_artifacts_by_booking(booking_id),
          )
          for rec in all.recordings {
            if rec.status == "uploaded" || rec.status == "failed" {
              let needs_meta_update = !json_bool(rec.meta, "autoTranscribe", true)
              if rec.status == "failed" || needs_meta_update {
                let next_meta = copy_json_map(rec.meta)
                next_meta["autoTranscribe"] = Json::boolean(true)
                let _ = self.store.update_artifact(
                  rec.id,
                  status=Some("uploaded"),
                  error_msg=Some(""),
                  meta=Some(next_meta),
                )
              }
              let _ = self.transcriber.enqueue(
                rec.id,
                language~,
                operator_token=tok_opt,
              )
              queued_ids.push(rec.id)
              wait_ids.push(rec.id)
            } else if rec.status == "transcribing" {
              wait_ids.push(rec.id)
            }
          }
        }

        if wait_sec > 0.0 && !wait_ids.is_empty() {
          let timeout_ms = (wait_sec * 1000.0 + 0.5).to_int()
          let _ = self.wait_for_transcription(wait_ids, timeout_ms)
        }

        let latest = group_booking_artifacts(
          self.store.list_artifacts_by_booking(booking_id),
        )
        let res : Map[String, Json] = Map([])
        res["queuedIds"] = Json::array(
          queued_ids.map(fn(x) { Json::number(x.to_double()) }),
        )
        res["status"] = Json::string(latest.transcription_status)
        res["recordings"] = Json::array(
          latest.recordings.map(fn(a) { a.to_json() }),
        )
        res["transcriptText"] = Json::string(latest.transcript_text)
        @plugin_kit.send_json(conn, 200, Json::object(res))
        return
      }

      // 21. POST /api/bookings/:id/summary
      if segs.length() == 4 && sub == "summary" && req.meth == @http.Post {
        let user = self.require_user(req.headers)
        let booking = match self.store.get_booking_by_id(booking_id) {
          Some(b) => b
          None => {
            drain_body(body_reader)
            raise app_err(404, "预约不存在", code="BOOKING_NOT_FOUND")
          }
        }
        if !booking.is_participant(user) {
          drain_body(body_reader)
          raise app_err(403, "仅会议发起人、参会人或管理员可保存会议纪要", code="FORBIDDEN")
        }
        let body = read_json_object_required(body_reader)
        let summary = self.store.upsert_booking_summary(
          booking_id,
          body,
          user.userid,
        )
        let res : Map[String, Json] = Map([])
        res["summary"] = summary.to_json()
        @plugin_kit.send_json(conn, 200, Json::object(res))
        return
      }

      // 22. PATCH /api/bookings/:id/summary/action-items/:itemId
      if segs.length() == 6 &&
        sub == "summary" &&
        segs[4] == "action-items" &&
        req.meth == @http.Patch {
        let user = self.require_user(req.headers)
        let item_id = segs[5].trim().to_owned()
        if item_id == "" {
          drain_body(body_reader)
          raise app_err(400, "无效的行动项 ID", code="INVALID_ID")
        }
        let booking = match self.store.get_booking_by_id(booking_id) {
          Some(b) => b
          None => {
            drain_body(body_reader)
            raise app_err(404, "预约不存在", code="BOOKING_NOT_FOUND")
          }
        }
        if !booking.is_participant(user) {
          drain_body(body_reader)
          raise app_err(403, "仅会议发起人、参会人或管理员可更新行动项状态", code="FORBIDDEN")
        }
        let body = read_json_object_required(body_reader)
        let task_created = match body.get("taskCreated") {
          Some(True) => true
          Some(False) => false
          _ => raise app_err(400, "taskCreated 必须为布尔值", code="INVALID_BODY")
        }
        let task_id : Int32? = match body.get("taskId") {
          None | Some(Null) => None
          Some(v) =>
            match parse_strict_int(v) {
              Some(tid) if tid > 0 => Some(tid)
              _ => raise app_err(400, "taskId 必须为正整数", code="INVALID_TASK_ID")
            }
        }
        let summary = self.store.update_summary_action_item(
          booking_id,
          item_id,
          task_created,
          task_id~,
        )
        let res : Map[String, Json] = Map([])
        res["summary"] = summary.to_json()
        @plugin_kit.send_json(conn, 200, Json::object(res))
        return
      }

      // 23. POST /api/bookings/:id/summary/share
      if segs.length() == 5 &&
        sub == "summary" &&
        segs[4] == "share" &&
        req.meth == @http.Post {
        let user = self.require_user(req.headers)
        let booking = match self.store.get_booking_by_id(booking_id) {
          Some(b) => b
          None => {
            drain_body(body_reader)
            raise app_err(404, "预约不存在", code="BOOKING_NOT_FOUND")
          }
        }
        if !booking.is_participant(user) {
          drain_body(body_reader)
          raise app_err(403, "仅会议发起人、参会人或管理员可发送会议纪要", code="FORBIDDEN")
        }
        let grouped = group_booking_artifacts(
          self.store.list_artifacts_by_booking(booking_id),
        )
        let summary = match grouped.summary {
          Some(s) => s
          None => {
            drain_body(body_reader)
            raise app_err(404, "该会议尚未生成会议纪要", code="SUMMARY_NOT_FOUND")
          }
        }
        let body = read_json_object_optional(body_reader)
        let include_attendees = match body.get("includeAttendees") {
          Some(False) => false
          _ => true
        }
        let recipients : Array[Int32] = []
        if include_attendees {
          if booking.organizer_id > 0 {
            recipients.push(booking.organizer_id)
          }
          for uid in booking.attendee_ids {
            if uid > 0 && !recipients.contains(uid) {
              recipients.push(uid)
            }
          }
        }
        if json_int_array(body, "extraUserIds") is Some(extras) {
          for uid in extras {
            if uid > 0 && !recipients.contains(uid) {
              recipients.push(uid)
            }
          }
        }
        if recipients.is_empty() {
          let res : Map[String, Json] = Map([])
          res["sentCount"] = Json::number(0.0)
          res["recipients"] = Json::array([])
          @plugin_kit.send_json(conn, 200, Json::object(res))
          return
        }
        let tok_opt = @plugin_kit.extract_bearer_token(req.headers)
        let sent_count = self.notify_meeting_summary_shared(
          booking,
          summary.content,
          summary.decisions(),
          summary.open_questions(),
          summary.action_items,
          recipients,
          tok_opt,
        )
        let res : Map[String, Json] = Map([])
        res["sentCount"] = Json::number(sent_count.to_double())
        res["recipients"] = Json::array(
          recipients.map(fn(x) { Json::number(x.to_double()) }),
        )
        @plugin_kit.send_json(conn, 200, Json::object(res))
        return
      }
    }

    drain_body(body_reader)
    send_app_err(conn, app_err(404, "资源不存在", code="NOT_FOUND"))
  } catch {
    err => send_app_err(conn, err_to_app_err(err))
  }
}

///|
/// Run HTTP server, 60s periodic booking scheduler, and background transcription worker concurrently.
pub async fn AppState::serve(self : AppState, srv : @http.Server) -> Unit {
  @async.with_task_group(group => {
    // 1. Periodic 60s booking scheduler (reminders + auto-release + stuck transcription recovery)
    group.spawn_bg(no_wait=true, () => {
      @plugin_kit.run_periodic(
        60_000,
        async fn() {
          let result = self.run_booking_scheduler()
          if result.reminded > 0 ||
            result.auto_released > 0 ||
            result.recovered_transcriptions > 0 {
            println(
              "[meeting-room] booking-scheduler: \{result.to_json().stringify()}",
            )
          }
        },
        label="meeting-room:scheduler",
      )
    })

    // 2. Background FIFO transcription worker loop
    group.spawn_bg(no_wait=true, () => {
      while !@async.is_being_cancelled() {
        if !self.transcriber.queue.is_empty() {
          self.drain_transcription_queue()
        } else {
          @async.sleep(100)
        }
      }
    })

    // 3. Main HTTP server loop
    srv.run_forever((req, body_reader, conn) => {
      self.handle_request(req, body_reader, conn)
    }) catch {
      e => println("[meeting-room] server stopped: \{e}")
    }
  })
}
