///|
/// Static SPA file server for DooTask Meeting Rooms:
/// - Compatible with `/apps/meeting-room/*` prefix and root `/`
/// - Pre-compressed `.br` / `.gz` negotiation with `Vary: Accept-Encoding`
/// - HTML / SPA routes -> `Cache-Control: no-cache`
/// - `/assets/*` -> `Cache-Control: public, max-age=31536000, immutable`
/// - Missing assets or missing files with static extensions -> `404` + `Cache-Control: no-store`

///|
async fn is_reg_file(path : String) -> Bool {
  let ex = @fs.exists(path) catch { _ => false }
  if !ex {
    return false
  }
  let k = @fs.kind(path) catch { _ => return false }
  k == @fs.Regular
}

///|
fn is_compressible(path : String) -> Bool {
  let lower = path.to_lower()
  lower.has_suffix(".html") ||
  lower.has_suffix(".htm") ||
  lower.has_suffix(".js") ||
  lower.has_suffix(".mjs") ||
  lower.has_suffix(".cjs") ||
  lower.has_suffix(".css") ||
  lower.has_suffix(".svg") ||
  lower.has_suffix(".json") ||
  lower.has_suffix(".wasm") ||
  lower.has_suffix(".txt") ||
  lower.has_suffix(".xml") ||
  lower.has_suffix(".csv") ||
  lower.has_suffix(".map")
}

///|
fn has_file_extension(rel : String) -> Bool {
  // Check the final path segment for a dot that indicates a static file (not SPA route)
  let mut last_seg = rel
  for seg in rel.split("/") {
    let s = seg.to_owned()
    if s != "" {
      last_seg = s
    }
  }
  match last_seg.find(".") {
    Some(idx) => idx > 0 && idx < last_seg.length() - 1
    None => false
  }
}

///|
fn join_dir_path(root : String, rel : String) -> String {
  let mut clean = root
  while clean.length() > 1 && clean[clean.length() - 1] == '/' {
    clean = clean[:clean.length() - 1].to_owned()
  }
  if rel == "" {
    clean
  } else {
    "\{clean}/\{rel}"
  }
}

///|
async fn send_static_404(
  conn : @http.ServerConnection,
  is_head : Bool,
) -> Unit {
  let headers : Map[@http.CaseInsensitiveString, String] = Map([])
  headers[@http.CaseInsensitiveString("Cache-Control")] = "no-store"
  @plugin_kit.send_text(
    conn,
    404,
    "Not Found",
    extra_headers=headers,
    is_head~,
  )
}

///|
pub async fn serve_meeting_room_static(
  static_dir : String,
  pathname : String,
  is_head : Bool,
  req_headers : Map[@http.CaseInsensitiveString, String],
  conn : @http.ServerConnection,
) -> Unit {
  if !@plugin_kit.is_safe_relative_path(pathname) {
    let headers : Map[@http.CaseInsensitiveString, String] = Map([])
    headers[@http.CaseInsensitiveString("Cache-Control")] = "no-store"
    @plugin_kit.send_text(
      conn,
      400,
      "Invalid path",
      extra_headers=headers,
      is_head~,
    )
    return
  }

  let decoded = @plugin_kit.url_decode(pathname)
  let normalized = @plugin_kit.strip_app_prefix("/apps/meeting-room", decoded)

  let is_asset_req = normalized.has_prefix("assets/")
  let candidate = if normalized == "" {
    join_dir_path(static_dir, "index.html")
  } else {
    join_dir_path(static_dir, normalized)
  }

  let (target_path, is_html_fallback) = if is_reg_file(candidate) {
    (Some(candidate), normalized == "" || normalized == "index.html")
  } else if is_asset_req || has_file_extension(normalized) {
    // Missing fingerprinted asset or explicit static file -> 404 + no-store
    (None, false)
  } else {
    let fallback = join_dir_path(static_dir, "index.html")
    if is_reg_file(fallback) {
      (Some(fallback), true)
    } else {
      (None, false)
    }
  }

  match target_path {
    None => send_static_404(conn, is_head)
    Some(file_path) => {
      let accept_encoding = req_headers
        .get(@http.CaseInsensitiveString("Accept-Encoding"))
        .unwrap_or("")
      let extra_headers : Map[@http.CaseInsensitiveString, String] = Map([])
      let mut read_path = file_path
      if is_compressible(file_path) {
        extra_headers[@http.CaseInsensitiveString("Vary")] = "Accept-Encoding"
        if @plugin_kit.accepts_encoding(accept_encoding, "br") &&
          is_reg_file(file_path + ".br") {
          read_path = file_path + ".br"
          extra_headers[@http.CaseInsensitiveString("Content-Encoding")] = "br"
        } else if @plugin_kit.accepts_encoding(accept_encoding, "gzip") &&
          is_reg_file(file_path + ".gz") {
          read_path = file_path + ".gz"
          extra_headers[@http.CaseInsensitiveString("Content-Encoding")] = "gzip"
        }
      }
      let data = @fs.read_file(read_path) catch {
        _ => {
          let err_headers : Map[@http.CaseInsensitiveString, String] = Map([])
          err_headers[@http.CaseInsensitiveString("Cache-Control")] = "no-store"
          @plugin_kit.send_text(
            conn,
            500,
            "Internal Server Error",
            extra_headers=err_headers,
            is_head~,
          )
          return
        }
      }
      let bytes = data.binary()
      if is_asset_req {
        extra_headers[@http.CaseInsensitiveString("Cache-Control")] = "public, max-age=31536000, immutable"
      } else if is_html_fallback {
        extra_headers[@http.CaseInsensitiveString("Cache-Control")] = "no-cache"
      } else {
        extra_headers[@http.CaseInsensitiveString("Cache-Control")] = "no-cache"
      }
      @plugin_kit.send_bytes(
        conn,
        200,
        bytes,
        content_type=@plugin_kit.mime_for_path(file_path),
        extra_headers~,
        is_head~,
      )
    }
  }
}
