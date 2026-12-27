///|
/// DooTask host integration for Meeting Rooms:
/// - Avatar normalization
/// - User lookup (users/basic) with in-memory cache
/// - Notification bot discovery/creation ("会议室") and markdown card delivery
/// - Service token (dts_) management
/// - AI capabilities check (GET /api/apps/ai/capabilities)
/// - Speech-to-text transcription (POST /api/apps/ai/transcribe via multipart/form-data)

///|
pub fn normalize_avatar(raw : String, dootask_server~ : String = "") -> String {
  let mut s = raw.trim().to_owned()
  if s == "" {
    return ""
  }
  if s.has_prefix("{{RemoteURL}}/") {
    s = "/" + s[14:].to_owned()
  } else if s.has_prefix("{{RemoteURL}}") {
    s = "/" + s[13:].to_owned()
  }
  let mut origin = dootask_server.trim().to_owned()
  while origin.length() > 0 && origin[origin.length() - 1] == '/' {
    origin = origin[:origin.length() - 1].to_owned()
  }
  if origin != "" && s.has_prefix(origin) {
    s = s[origin.length():].to_owned()
  }
  // Strip http(s)://(nginx|localhost|127.0.0.1)(:port)?
  let lower = s.to_lower()
  let after_scheme = if lower.has_prefix("http://") {
    Some(7)
  } else if lower.has_prefix("https://") {
    Some(8)
  } else {
    None
  }
  if after_scheme is Some(start) {
    let rest = s[start:].to_owned()
    let host_end = match rest.find("/") {
      Some(idx) => idx
      None => rest.length()
    }
    let host_port = rest[:host_end].to_owned().to_lower()
    let host = match host_port.find(":") {
      Some(idx) => host_port[:idx].to_owned()
      None => host_port
    }
    if host == "nginx" || host == "localhost" || host == "127.0.0.1" {
      s = rest[host_end:].to_owned()
    }
  }
  s
}

///|
pub async fn AppState::resolve_users(
  self : AppState,
  ids : Array[Int32],
  token : String?,
) -> Map[Int32, UserLite] {
  let result : Map[Int32, UserLite] = Map([])
  let missing : Array[Int32] = []
  for id in ids {
    if id <= 0 || result.contains(id) {
      continue
    }
    match self.user_cache.get(id) {
      Some(u) => result[id] = u
      None => if !missing.contains(id) { missing.push(id) }
    }
  }

  let effective_token : String? = match token {
    Some(t) if t != "" => Some(t)
    _ => {
      let bot = self.store.get_bot_config() catch {
        _ => { userid: None, token: "", name: "" }
      }
      if bot.token != "" { Some(bot.token) } else { None }
    }
  }

  if !missing.is_empty() && effective_token is Some(tok) {
    let client = @server.DooTaskClient::new(
      tok,
      server=self.config.dootask_server,
      appid=self.config.app_id,
      secret=self.config.app_secret,
      user_cache_ttl_ms=0L,
      timeout_ms=8_000,
    )
    let fetched = client.get_users_basic(missing) catch { _ => [] }
    for u in fetched {
      let nick = u.nickname.trim().to_owned()
      let lite : UserLite = {
        userid: u.userid,
        nickname: if nick == "" { "用户#\{u.userid}" } else { nick },
        email: u.email,
        avatar: normalize_avatar(
          u.userimg,
          dootask_server=self.config.dootask_server,
        ),
      }
      self.user_cache[u.userid] = lite
      result[u.userid] = lite
    }
  }

  for id in missing {
    if !result.contains(id) {
      result[id] = {
        userid: id,
        nickname: "用户#\{id}",
        email: "",
        avatar: "",
      }
    }
  }
  result
}

///|
async fn fetch_bot_token(
  client : @server.DooTaskClient,
  bot_user_id : Int32,
) -> String? {
  let open_body : Map[String, Json] = Map([])
  open_body["userid"] = Json::number(bot_user_id.to_double())
  let dlg = client.post("/api/dialog/open/user", body=Json::object(open_body)) catch {
    _ => return None
  }
  let dialog_id = match dlg {
    Object(m) => json_int(m, "id", 0)
    _ => 0
  }
  if dialog_id <= 0 {
    return None
  }
  let _ = client.send_text_message(dialog_id, "/token", text_type="text") catch {
    _ => return None
  }
  for _ in 0..<6 {
    @async.sleep(1500)
    let q : Map[String, String] = Map([])
    q["dialog_id"] = dialog_id.to_string()
    q["take"] = "10"
    let res = client.get("/api/dialog/msg/list", query=q) catch { _ => continue }
    if res is Object(m) && m.get("list") is Some(Array(items)) {
      for item in items {
        if item is Object(im) && json_str(im, "type", "") == "template" {
          if im.get("msg") is Some(Object(mm)) &&
            json_str(mm, "type", "") == "/token" {
            if mm.get("data") is Some(Object(dm)) {
              let tok = json_str(dm, "token", "").trim().to_owned()
              if tok != "" {
                return Some(tok)
              }
            }
          }
        }
      }
    }
  }
  None
}

///|
pub async fn AppState::ensure_bot(
  self : AppState,
  operator_token : String?,
) -> BotConfig? {
  let cached = self.store.get_bot_config() catch { _ => return None }
  if cached.token != "" {
    return Some(cached)
  }
  let tok = match operator_token {
    Some(t) if t != "" => t
    _ => return None
  }
  let client = @server.DooTaskClient::new(
    tok,
    server=self.config.dootask_server,
    appid=self.config.app_id,
    secret=self.config.app_secret,
    user_cache_ttl_ms=0L,
    timeout_ms=8_000,
  )
  let name = if cached.name == "" { DEFAULT_BOT_NAME } else { cached.name }
  let mut bot_id : Int32 = 0
  try {
    let list_raw = client.get("/api/users/bot/list")
    if list_raw is Object(m) && m.get("list") is Some(Array(items)) {
      for item in items {
        if item is Object(im) && json_str(im, "name", "") == name {
          bot_id = json_int(im, "id", 0)
          if bot_id > 0 {
            break
          }
        }
      }
    }
  } catch {
    _ => ()
  }
  if bot_id <= 0 {
    let body : Map[String, Json] = Map([])
    body["name"] = Json::string(name)
    let created = client.post("/api/users/bot/edit", body=Json::object(body)) catch {
      _ => return None
    }
    if created is Object(m) {
      bot_id = json_int(m, "id", 0)
    }
  }
  if bot_id <= 0 {
    return None
  }
  match fetch_bot_token(client, bot_id) {
    None => None
    Some(bot_token) => {
      let cfg : BotConfig = { userid: Some(bot_id), token: bot_token, name }
      self.store.set_bot_config(cfg) catch { _ => () }
      Some(cfg)
    }
  }
}

///|
pub async fn AppState::notify_user(
  self : AppState,
  userid : Int32,
  text : String,
  operator_token~ : String? = None,
) -> Bool {
  if userid <= 0 || text == "" {
    return false
  }
  if self.notify_hook is Some(hook) {
    return hook(userid, text)
  }
  match self.ensure_bot(operator_token) {
    Some(bot) if bot.token != "" => {
      let client = @server.DooTaskClient::new(
        bot.token,
        server=self.config.dootask_server,
        appid=self.config.app_id,
        secret=self.config.app_secret,
        user_cache_ttl_ms=0L,
        timeout_ms=8_000,
      )
      let open_body : Map[String, Json] = Map([])
      open_body["userid"] = Json::number(userid.to_double())
      let dlg = client.post(
        "/api/dialog/open/user",
        body=Json::object(open_body),
      ) catch {
        _ => Json::null()
      }
      let dialog_id = match dlg {
        Object(m) => json_int(m, "id", 0)
        _ => 0
      }
      if dialog_id > 0 {
        let sent = try {
          let _ = client.send_text_message(dialog_id, text, text_type="md")
          true
        } catch {
          _ => false
        }
        if sent {
          return true
        }
      }
    }
    _ => ()
  }
  if operator_token is Some(otok) && otok != "" {
    let client = @server.DooTaskClient::new(
      otok,
      server=self.config.dootask_server,
      appid=self.config.app_id,
      secret=self.config.app_secret,
      user_cache_ttl_ms=0L,
      timeout_ms=8_000,
    )
    let ok = try {
      let _ = client.send_bot_message(userid, text, bot_name=DEFAULT_BOT_NAME)
      true
    } catch {
      _ => false
    }
    if ok {
      return true
    }
  }
  false
}

///|
async fn AppState::resolve_ai_auth_token(
  self : AppState,
  operator_token : String?,
  force_refresh : Bool,
) -> (String, Bool)? noraise {
  if self.config.app_secret != "" {
    let svc_opt : String? = try {
      Some(self.service_tokens.get_token(force_refresh~))
    } catch {
      _ => None
    }
    if svc_opt is Some(tok) && tok != "" {
      return Some((tok, true))
    }
  }
  match operator_token {
    Some(tok) if tok != "" => Some((tok, false))
    _ => None
  }
}

///|
/// Query DooTask host AI voice transcription capabilities (`GET /api/apps/ai/capabilities`).
pub async fn AppState::get_ai_capabilities(
  self : AppState,
  operator_token~ : String? = None,
) -> AiCapabilities {
  if self.capabilities_hook is Some(hook) {
    return hook(operator_token)
  }
  let fallback = AiCapabilities::fallback()

  let attempt = async fn(force_refresh : Bool) -> (Bool, AiCapabilities) {
    let (tok, is_service) = match
      self.resolve_ai_auth_token(operator_token, force_refresh) {
      Some(pair) => pair
      None => return (false, fallback)
    }
    let url = "\{self.config.dootask_server}/api/apps/ai/capabilities"
    let headers : Map[@http.CaseInsensitiveString, String] = Map([])
    headers[@http.CaseInsensitiveString("Authorization")] = "Bearer \{tok}"
    let res : (@http.Response, &@io.Data)? = try {
      Some(@async.with_timeout(8_000, () => @http.get(url, headers~)))
    } catch {
      _ => None
    }
    match res {
      None => (false, fallback)
      Some((resp, body_data)) => {
        if resp.code == 401 && is_service && !force_refresh {
          return (true, fallback)
        }
        if resp.code == 404 {
          return (false, { ..fallback, host_upgrade_required: true })
        }
        if resp.code < 200 || resp.code >= 300 {
          return (false, fallback)
        }
        let raw = body_data.text() catch { _ => return (false, fallback) }
        let parsed = @json.parse(raw) catch { _ => return (false, fallback) }
        match parsed {
          Object(m) => {
            if json_int(m, "ret", 0) != 1 {
              return (false, fallback)
            }
            match m.get("data") {
              Some(Object(dm)) => {
                let ai_installed = json_bool(dm, "ai_installed", false)
                let voice_configured = json_bool(dm, "voice_configured", false)
                let max_bytes = json_opt_int64(dm, "max_audio_bytes").unwrap_or(0L)
                let eff_max = if max_bytes > 0L {
                  max_bytes
                } else if voice_configured {
                  DEFAULT_MAX_AUDIO_BYTES
                } else {
                  0L
                }
                (
                  false,
                  {
                    ai_installed,
                    voice_configured,
                    max_audio_bytes: eff_max,
                    host_upgrade_required: false,
                  },
                )
              }
              _ => (false, fallback)
            }
          }
          _ => (false, fallback)
        }
      }
    }
  }

  let (retry, first_res) = attempt(false)
  if retry {
    let (_, second_res) = attempt(true)
    second_res
  } else {
    first_res
  }
}

///|
pub(all) struct TranscribeAudioRequest {
  file_path : String
  filename : String
  mime_type : String
  language : String
  prompt : String
  operator_token : String?
}

///|
fn build_multipart_transcribe_body(
  boundary : String,
  file_bytes : Bytes,
  filename : String,
  mime_type : String,
  language : String,
  prompt : String,
) -> Bytes {
  let out : Array[Byte] = []
  let push_str = fn(s : String) {
    for b in @utf8.encode(s) {
      out.push(b)
    }
  }
  let safe_name = filename.replace_all(old="\"", new="_")
  let safe_mime = if mime_type.trim().to_owned() == "" {
    "application/octet-stream"
  } else {
    mime_type.trim().to_owned()
  }
  push_str("--\{boundary}\r\n")
  push_str(
    "Content-Disposition: form-data; name=\"file\"; filename=\"\{safe_name}\"\r\n",
  )
  push_str("Content-Type: \{safe_mime}\r\n\r\n")
  for b in file_bytes {
    out.push(b)
  }
  push_str("\r\n")

  if language.trim().to_owned() != "" {
    push_str("--\{boundary}\r\n")
    push_str("Content-Disposition: form-data; name=\"language\"\r\n\r\n")
    push_str(language.trim().to_owned())
    push_str("\r\n")
  }
  if prompt.trim().to_owned() != "" {
    push_str("--\{boundary}\r\n")
    push_str("Content-Disposition: form-data; name=\"prompt\"\r\n\r\n")
    push_str(prompt.trim().to_owned())
    push_str("\r\n")
  }
  push_str("--\{boundary}--\r\n")
  Bytes::from_array(out)
}

///|
fn pick_err_string(v : Json?) -> String {
  match v {
    Some(String(s)) => s.trim().to_owned()
    Some(Object(m)) => {
      let msg = json_str(m, "message", "").trim().to_owned()
      if msg != "" {
        msg
      } else {
        json_str(m, "msg", "").trim().to_owned()
      }
    }
    _ => ""
  }
}

///|
fn extract_transcribe_error_detail(payload : Map[String, Json]?) -> String {
  let p = match payload {
    Some(m) => m
    None => return ""
  }
  let candidates : Array[String] = []
  let push_cand = fn(s : String) {
    if s != "" {
      candidates.push(s)
    }
  }
  if p.get("data") is Some(Object(dm)) {
    push_cand(pick_err_string(dm.get("error")))
    if dm.get("data") is Some(Object(ddm)) {
      push_cand(pick_err_string(ddm.get("error")))
      push_cand(pick_err_string(ddm.get("message")))
      push_cand(pick_err_string(ddm.get("msg")))
    }
    push_cand(pick_err_string(dm.get("message")))
    push_cand(pick_err_string(dm.get("msg")))
  }
  push_cand(pick_err_string(p.get("error")))
  push_cand(json_str(p, "message", "").trim().to_owned())
  let base_msg = json_str(p, "msg", "").trim().to_owned()
  push_cand(base_msg)

  let mut detail = ""
  for c in candidates {
    if c != base_msg && c != "语音转文字失败" && c != "语音转写失败" {
      detail = c
      break
    }
  }
  if detail == "" && !candidates.is_empty() {
    detail = candidates[0]
  }
  if detail == "" {
    return ""
  }
  let clipped = if detail.length() > 180 {
    clip_chars(detail, 180).trim().to_owned() + "…"
  } else {
    detail
  }
  if clipped.has_prefix("语音转写") ||
    clipped.has_prefix("语音转文字") ||
    clipped.has_prefix("请先") ||
    clipped.has_prefix("主程序") {
    clipped
  } else {
    "语音转写失败：\{clipped}"
  }
}

///|
/// Call DooTask host speech-to-text endpoint (`POST /api/apps/ai/transcribe`).
pub async fn AppState::transcribe_audio(
  self : AppState,
  input : TranscribeAudioRequest,
) -> String raise AppErr {
  if self.transcriber_hook is Some(hook) {
    return hook(input)
  }

  let file_data = @fs.read_file(input.file_path) catch {
    _ =>
      raise app_err(
        500,
        "读取待转写音频文件失败，文件可能已被移除",
        code="TRANSCRIBE_FAILED",
      )
  }
  let file_bytes = file_data.binary()
  let boundary = "----DooTaskMeetingRoomBoundary" + @plugin_kit.random_hex(12)
  let body_bytes = build_multipart_transcribe_body(
    boundary,
    file_bytes,
    if input.filename == "" { "audio.webm" } else { input.filename },
    input.mime_type,
    input.language,
    input.prompt,
  )

  let invoke = async fn(force_refresh : Bool) -> (Bool, String) raise AppErr {
    let (tok, is_service) = match
      self.resolve_ai_auth_token(input.operator_token, force_refresh) {
      Some(pair) => pair
      None =>
        raise app_err(
          500,
          "未配置应用密钥或有效的访问令牌，无法调用主程序语音转写服务",
          code="TRANSCRIBE_FAILED",
        )
    }
    let url = "\{self.config.dootask_server}/api/apps/ai/transcribe"
    let headers : Map[@http.CaseInsensitiveString, String] = Map([])
    headers[@http.CaseInsensitiveString("Authorization")] = "Bearer \{tok}"
    headers[@http.CaseInsensitiveString("Content-Type")] = "multipart/form-data; boundary=\{boundary}"

    let (resp, resp_data) = @async.with_timeout(
      180_000,
      () => @http.post(url, body_bytes, headers~),
      error=app_err(504, "语音转写请求超时，请稍后重试", code="TRANSCRIBE_TIMEOUT"),
    ) catch {
      AppErr(..) as ae => raise ae
      e =>
        raise app_err(
          502,
          "无法连接主程序语音转写服务：\{@debug.to_string(e)}",
          code="TRANSCRIBE_FAILED",
        )
    }

    if resp.code == 401 && is_service && !force_refresh {
      return (true, "")
    }

    let raw = resp_data.text() catch { _ => "" }
    let payload_opt : Map[String, Json]? = match
      (@json.parse(raw) catch { _ => Json::null() }) {
      Object(m) => Some(m)
      _ => None
    }

    if resp.code < 200 || resp.code >= 300 {
      if resp.code == 404 {
        raise app_err(
          404,
          "当前 DooTask 主程序版本暂不支持插件语音转写，请先升级主程序后再试",
          code="HOST_UPGRADE_REQUIRED",
        )
      }
      let formatted = extract_transcribe_error_detail(payload_opt)
      if formatted != "" {
        raise app_err(resp.code, formatted, code="TRANSCRIBE_FAILED")
      }
      if resp.code == 503 {
        raise app_err(
          503,
          "主程序未安装 AI 插件或未配置语音转写模型",
          code="TRANSCRIBE_FAILED",
        )
      }
      if resp.code == 413 {
        raise app_err(
          413,
          "音频片段超出主程序转写大小限制",
          code="TRANSCRIBE_FAILED",
        )
      }
      raise app_err(
        resp.code,
        "语音转写服务返回异常（HTTP \{resp.code}）",
        code="TRANSCRIBE_FAILED",
      )
    }

    match payload_opt {
      Some(m) if json_int(m, "ret", 0) == 1 => {
        let text = match m.get("data") {
          Some(Object(dm)) => json_str(dm, "text", "").trim().to_owned()
          _ => ""
        }
        (false, text)
      }
      _ => {
        let formatted = extract_transcribe_error_detail(payload_opt)
        raise app_err(
          500,
          if formatted != "" {
            formatted
          } else {
            "主程序未配置语音转写模型或转写服务调用失败"
          },
          code="TRANSCRIBE_FAILED",
        )
      }
    }
  }

  let (retry, text1) = invoke(false)
  if retry {
    let (_, text2) = invoke(true)
    text2
  } else {
    text1
  }
}
