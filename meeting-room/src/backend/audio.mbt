///|
/// Audio storage, extension/MIME validation, ffmpeg/ffprobe merge & split,
/// and streaming HTTP Range 206 playback for DooTask Meeting Rooms.

///|
pub fn recordings_root_dir(data_dir : String) -> String {
  "\{data_dir}/recordings"
}

///|
pub fn booking_recordings_dir(data_dir : String, booking_id : Int32) -> String {
  "\{data_dir}/recordings/\{booking_id}"
}

///|
pub fn artifact_recording_dir(
  data_dir : String,
  booking_id : Int32,
  artifact_id : Int32,
) -> String {
  "\{data_dir}/recordings/\{booking_id}/\{artifact_id}"
}

///|
pub async fn ensure_artifact_recording_dir(
  data_dir : String,
  booking_id : Int32,
  artifact_id : Int32,
) -> String raise AppErr {
  let dir = artifact_recording_dir(data_dir, booking_id, artifact_id)
  @fs.mkdir(dir, permission=0o755, recursive=true, allow_exist=true) catch {
    e =>
      raise app_err(
        500,
        "创建录音目录失败: \{@debug.to_string(e)}",
        code="INTERNAL_ERROR",
      )
  }
  dir
}

///|
pub fn chunk_filename(seq : Int32) -> String {
  let s = seq.to_string()
  let padded = if s.length() >= 4 {
    s
  } else {
    let buf = StringBuilder()
    for _ in 0..<(4 - s.length()) {
      buf.write_char('0')
    }
    buf.write_string(s)
    buf.to_string()
  }
  "chunk_\{padded}.webm"
}

///|
pub fn build_recording_audio_url(
  booking_id : Int32,
  artifact_id : Int32,
) -> String {
  "/apps/meeting-room/api/bookings/\{booking_id}/recordings/\{artifact_id}/audio"
}

///|
fn is_allowed_audio_ext(ext : String) -> Bool {
  match ext {
    "mp3"
    | "m4a"
    | "wav"
    | "webm"
    | "ogg"
    | "flac"
    | "mp4"
    | "mpeg"
    | "mpga"
    | "aac"
    | "amr"
    | "opus" => true
    _ => false
  }
}

///|
pub fn ext_from_filename(filename : String) -> String {
  let name = filename.trim().to_owned()
  let mut last_dot = -1
  let mut last_slash = -1
  for i in 0..<name.length() {
    let ch = name[i]
    if ch == '/' || ch == '\\' {
      last_slash = i
    } else if ch == '.' {
      last_dot = i
    }
  }
  if last_dot > last_slash + 1 && last_dot < name.length() - 1 {
    name[last_dot + 1:].to_owned().to_lower()
  } else {
    ""
  }
}

///|
pub fn strip_filename_ext(filename : String) -> String {
  let name = filename.trim().to_owned()
  let mut last_dot = -1
  let mut last_slash = -1
  for i in 0..<name.length() {
    let ch = name[i]
    if ch == '/' || ch == '\\' {
      last_slash = i
    } else if ch == '.' {
      last_dot = i
    }
  }
  if last_dot > last_slash + 1 {
    name[:last_dot].to_owned()
  } else {
    name
  }
}

///|
/// Resolve and validate audio extension:
/// - If filename has an extension, it MUST match the whitelist (rejects disguised extensions).
/// - Otherwise fall back to MIME type mapping.
pub fn resolve_audio_extension(filename : String, mime_type : String) -> String? {
  let ext = ext_from_filename(filename)
  if ext != "" {
    return if is_allowed_audio_ext(ext) { Some(ext) } else { None }
  }
  let base_mime = match mime_type.find(";") {
    Some(idx) => mime_type[:idx].to_owned().trim().to_owned().to_lower()
    None => mime_type.trim().to_owned().to_lower()
  }
  let mapped = match base_mime {
    "audio/mpeg" | "audio/mp3" => "mp3"
    "audio/mp4" | "audio/x-m4a" | "audio/m4a" => "m4a"
    "video/mp4" => "mp4"
    "audio/wav" | "audio/x-wav" | "audio/wave" => "wav"
    "audio/webm" | "video/webm" => "webm"
    "audio/ogg" | "application/ogg" => "ogg"
    "audio/flac" | "audio/x-flac" => "flac"
    "audio/aac" | "audio/x-aac" => "aac"
    "audio/amr" => "amr"
    "audio/opus" => "opus"
    _ => ""
  }
  if mapped != "" && is_allowed_audio_ext(mapped) {
    Some(mapped)
  } else {
    None
  }
}

///|
pub fn mime_type_for_extension(
  ext : String,
  fallback~ : String = "application/octet-stream",
) -> String {
  let clean = ext.trim().to_owned().to_lower()
  let norm = if clean.has_prefix(".") { clean[1:].to_owned() } else { clean }
  match norm {
    "mp3" | "mpeg" | "mpga" => "audio/mpeg"
    "m4a" | "mp4" => "audio/mp4"
    "wav" => "audio/wav"
    "webm" => "audio/webm"
    "ogg" => "audio/ogg"
    "flac" => "audio/flac"
    "aac" => "audio/aac"
    "amr" => "audio/amr"
    "opus" => "audio/opus"
    _ => fallback
  }
}

///|
fn is_chunk_file_name(name : String) -> Bool {
  if !name.has_prefix("chunk_") {
    return false
  }
  let rest = name[6:].to_owned()
  match rest.find(".") {
    None => false
    Some(dot) => {
      if dot <= 0 || dot >= rest.length() - 1 {
        return false
      }
      let num_part = rest[:dot].to_owned()
      for ch in num_part {
        if ch < '0' || ch > '9' {
          return false
        }
      }
      true
    }
  }
}

///|
fn is_audio_or_chunk_name(name : String) -> Bool {
  if is_chunk_file_name(name) {
    return true
  }
  name.has_prefix("audio.") && name.length() > 6
}

///|
pub async fn save_chunk_file(
  data_dir : String,
  booking_id : Int32,
  artifact_id : Int32,
  seq : Int32,
  data : Bytes,
) -> (String, String, Int64) raise AppErr {
  let dir = ensure_artifact_recording_dir(data_dir, booking_id, artifact_id)
  let filename = chunk_filename(seq)
  let file_path = "\{dir}/\{filename}"
  @fs.write_file(file_path, data, create_mode=@fs.CreateOrTruncate) catch {
    e =>
      raise app_err(
        500,
        "保存录音分片失败: \{@debug.to_string(e)}",
        code="INTERNAL_ERROR",
      )
  }
  (filename, file_path, data.length().to_int64())
}

///|
pub async fn save_uploaded_audio_file(
  data_dir : String,
  booking_id : Int32,
  artifact_id : Int32,
  ext : String,
  data : Bytes,
) -> (String, String, Int64) raise AppErr {
  let dir = ensure_artifact_recording_dir(data_dir, booking_id, artifact_id)
  let filename = "audio.\{ext}"
  let file_path = "\{dir}/\{filename}"
  @fs.write_file(file_path, data, create_mode=@fs.CreateOrTruncate) catch {
    e =>
      raise app_err(
        500,
        "保存上传音频失败: \{@debug.to_string(e)}",
        code="INTERNAL_ERROR",
      )
  }
  (filename, file_path, data.length().to_int64())
}

///|
pub async fn list_chunk_files(
  data_dir : String,
  booking_id : Int32,
  artifact_id : Int32,
) -> Array[String] {
  let dir = artifact_recording_dir(data_dir, booking_id, artifact_id)
  let ex = @fs.exists(dir) catch { _ => false }
  if !ex {
    return []
  }
  let entries = @fs.readdir(dir, sort=true) catch { _ => return [] }
  let out : Array[String] = []
  for name in entries {
    if is_chunk_file_name(name) {
      out.push(name)
    }
  }
  out
}

///|
pub async fn sum_files_size(dir : String, filenames : Array[String]) -> Int64 {
  let mut total = 0L
  for name in filenames {
    let p = "\{dir}/\{name}"
    let sz = @fs.file_size(p) catch { _ => 0L }
    if sz > 0L {
      total += sz
    }
  }
  total
}

///|
pub async fn delete_recording_files(
  data_dir : String,
  booking_id : Int32,
  artifact_id : Int32,
) -> Unit {
  let dir = artifact_recording_dir(data_dir, booking_id, artifact_id)
  @fs.rmdir(dir, recursive=true, allow_missing=true) catch { _ => () }
  let bdir = booking_recordings_dir(data_dir, booking_id)
  let entries = @fs.readdir(bdir) catch { _ => return }
  if entries.is_empty() {
    @fs.rmdir(bdir, recursive=true, allow_missing=true) catch { _ => () }
  }
}

///|
pub async fn delete_booking_recording_files(
  data_dir : String,
  booking_id : Int32,
) -> Unit {
  let bdir = booking_recordings_dir(data_dir, booking_id)
  @fs.rmdir(bdir, recursive=true, allow_missing=true) catch { _ => () }
}

///|
// ---- ffmpeg / ffprobe integration ----

pub(all) struct FfmpegProbeState {
  mut cached : Bool?
  mut override_val : Bool?
}

///|
pub fn FfmpegProbeState::new() -> FfmpegProbeState {
  { cached: None, override_val: None }
}

///|
pub async fn FfmpegProbeState::is_available(self : FfmpegProbeState) -> Bool {
  if self.override_val is Some(v) {
    return v
  }
  if self.cached is Some(v) {
    return v
  }
  let ok = try {
    let (code, _, _) = @async.with_timeout(
      5_000,
      () => @process.collect_output("ffmpeg", ["-version"]),
    )
    code == 0
  } catch {
    _ => false
  }
  self.cached = Some(ok)
  ok
}

///|
pub async fn probe_audio_duration_exact(
  ffmpeg_state : FfmpegProbeState,
  file_path : String,
) -> Double {
  if ffmpeg_state.override_val == Some(false) {
    return 0.0
  }
  let ex = @fs.exists(file_path) catch { _ => false }
  if !ex {
    return 0.0
  }
  try {
    let (code, stdout_data, _) = @async.with_timeout(
      10_000,
      () =>
        @process.collect_output(
          "ffprobe",
          [
            "-v", "error", "-show_entries", "format=duration", "-of",
            "default=noprint_wrappers=1:nokey=1", file_path,
          ],
        ),
    )
    if code != 0 {
      return 0.0
    }
    let out = stdout_data.text().trim().to_owned()
    let sec = @string.parse_double(out) catch { _ => return 0.0 }
    if sec > 0.0 { sec } else { 0.0 }
  } catch {
    _ => 0.0
  }
}

///|
pub async fn probe_audio_duration_sec(
  ffmpeg_state : FfmpegProbeState,
  file_path : String,
) -> Int32 {
  let sec = probe_audio_duration_exact(ffmpeg_state, file_path)
  if sec > 0.0 {
    (sec + 0.5).to_int()
  } else {
    0
  }
}

///|
/// Check whether a file begins with the 4-byte WebM/Matroska EBML header magic (`1A 45 DF A3`).
/// MediaRecorder timeslice continuation chunks (chunk 2..N) lack this header and must be
/// byte-concatenated before ffmpeg remuxing instead of fed into the concat demuxer.
pub async fn has_webm_ebml_header(file_path : String) -> Bool {
  let f = @fs.open(file_path, mode=@fs.ReadOnly) catch { _ => return false }
  defer f.close()
  let buf = FixedArray::make(4, b'\x00')
  let n = f.read_at(buf, position=0L, offset=0, len=4) catch { _ => return false }
  n == 4 &&
  buf[0] == b'\x1A' &&
  buf[1] == b'\x45' &&
  buf[2] == b'\xDF' &&
  buf[3] == b'\xA3'
}

///|
pub(all) struct MergeResult {
  merged : Bool
  filename : String?
  file_size : Int64
}

///|
pub async fn merge_recording_chunks(
  ffmpeg_state : FfmpegProbeState,
  data_dir : String,
  booking_id : Int32,
  artifact_id : Int32,
  chunk_filenames : Array[String],
) -> MergeResult {
  let dir = artifact_recording_dir(data_dir, booking_id, artifact_id)
  let existing : Array[String] = []
  for name in chunk_filenames {
    if is_reg_file("\{dir}/\{name}") {
      existing.push(name)
    }
  }
  if existing.is_empty() {
    return { merged: false, filename: None, file_size: 0L }
  }
  if existing.length() == 1 {
    let single = existing[0]
    let sz = sum_files_size(dir, [single])
    return { merged: false, filename: Some(single), file_size: sz }
  }

  let total_chunk_bytes = sum_files_size(dir, existing)
  if !ffmpeg_state.is_available() {
    return { merged: false, filename: None, file_size: total_chunk_bytes }
  }

  let merged_path = "\{dir}/merged.webm"
  let concat_list_path = "\{dir}/_concat_list.txt"
  let raw_concat_path = "\{dir}/_raw_concat.webm"

  // Detect MediaRecorder continuation streams: if any chunk after the first lacks the
  // WebM EBML magic bytes (1A 45 DF A3), skip concat demuxer and go straight to Method 2.
  let mut all_tail_have_ebml = true
  for i = 1; i < existing.length(); i = i + 1 {
    if !has_webm_ebml_header("\{dir}/\{existing[i]}") {
      all_tail_have_ebml = false
      break
    }
  }

  // Method 1: ffmpeg concat demuxer (only when all chunks are standalone container files)
  if all_tail_have_ebml {
    let list_buf = StringBuilder()
    for i, name in existing {
      if i > 0 {
        list_buf.write_char('\n')
      }
      let escaped = name.replace_all(old="'", new="'\\''")
      list_buf.write_string("file '\{escaped}'")
    }
    let m1_ok = try {
      @fs.write_file(
        concat_list_path,
        @utf8.encode(list_buf.to_string()),
        create_mode=@fs.CreateOrTruncate,
      )
      let (code, _, _) = @async.with_timeout(
        120_000,
        () =>
          @process.collect_output(
            "ffmpeg",
            [
              "-y", "-xerror", "-f", "concat", "-safe", "0", "-i",
              concat_list_path, "-c", "copy", merged_path,
            ],
            cwd=dir[:],
          ),
      )
      if code == 0 && is_reg_file(merged_path) {
        let sz = @fs.file_size(merged_path) catch { _ => 0L }
        // Size & duration integrity guardrails against silent truncation
        let size_ok = sz > 0L && sz * 10L >= total_chunk_bytes * 6L
        if size_ok {
          let merged_dur = probe_audio_duration_exact(ffmpeg_state, merged_path)
          if merged_dur <= 0.0 {
            false
          } else {
            let mut sum_dur = 0.0
            let mut all_probed = true
            for name in existing {
              let d = probe_audio_duration_exact(ffmpeg_state, "\{dir}/\{name}")
              if d <= 0.0 {
                all_probed = false
                break
              }
              sum_dur += d
            }
            if all_probed && sum_dur > 0.0 {
              merged_dur >= sum_dur * 0.8
            } else {
              true
            }
          }
        } else {
          false
        }
      } else {
        false
      }
    } catch {
      _ => false
    }
    if m1_ok {
      let sz = @fs.file_size(merged_path) catch { _ => total_chunk_bytes }
      @fs.remove(concat_list_path, allow_missing=true) catch { _ => () }
      @fs.remove(raw_concat_path, allow_missing=true) catch { _ => () }
      return { merged: true, filename: Some("merged.webm"), file_size: sz }
    }
    @fs.remove(merged_path, allow_missing=true) catch { _ => () }
  }

  // Method 2: raw byte concat + ffmpeg remux (for MediaRecorder timeslice streams)
  let m2_ok = try {
    let f = @fs.open(
      raw_concat_path,
      mode=@fs.WriteOnly,
      create_mode=@fs.CreateOrTruncate,
    )
    defer f.close()
    for name in existing {
      let data = @fs.read_file("\{dir}/\{name}")
      f.write(data.binary())
    }
    let (code, _, _) = @async.with_timeout(
      120_000,
      () =>
        @process.collect_output(
          "ffmpeg",
          ["-y", "-i", raw_concat_path, "-c", "copy", merged_path],
          cwd=dir[:],
        ),
    )
    if code == 0 && is_reg_file(merged_path) {
      let sz = @fs.file_size(merged_path) catch { _ => 0L }
      sz > 0L
    } else {
      false
    }
  } catch {
    _ => false
  }
  @fs.remove(concat_list_path, allow_missing=true) catch { _ => () }
  @fs.remove(raw_concat_path, allow_missing=true) catch { _ => () }

  if m2_ok {
    let sz = @fs.file_size(merged_path) catch { _ => total_chunk_bytes }
    return { merged: true, filename: Some("merged.webm"), file_size: sz }
  }
  @fs.remove(merged_path, allow_missing=true) catch { _ => () }
  { merged: false, filename: None, file_size: total_chunk_bytes }
}

///|
pub(all) struct SplitAudioSegment {
  file_path : String
  filename : String
  mime_type : String
}

///|
pub async fn split_audio_for_transcription(
  input_path : String,
  work_dir : String,
  segment_duration_sec~ : Int32 = TRANSCRIBE_SPLIT_DURATION_SEC,
) -> Array[SplitAudioSegment] raise AppErr {
  @fs.rmdir(work_dir, recursive=true, allow_missing=true) catch { _ => () }
  @fs.mkdir(work_dir, permission=0o755, recursive=true, allow_exist=true) catch {
    e =>
      raise app_err(
        500,
        "创建音频切片目录失败: \{@debug.to_string(e)}",
        code="INTERNAL_ERROR",
      )
  }

  let dur_s = segment_duration_sec.to_string()
  let profiles : Array[(String, String, Array[String])] = [
    (
      "mp3",
      "audio/mpeg",
      [
        "-vn", "-f", "segment", "-segment_time", dur_s, "-reset_timestamps",
        "1", "-c:a", "libmp3lame", "-b:a", "64k", "-ac", "1", "-ar", "16000",
      ],
    ),
    (
      "ogg",
      "audio/ogg",
      [
        "-vn", "-f", "segment", "-segment_time", dur_s, "-reset_timestamps",
        "1", "-c:a", "libopus", "-b:a", "48k", "-ac", "1",
      ],
    ),
    (
      "m4a",
      "audio/mp4",
      [
        "-vn", "-f", "segment", "-segment_time", dur_s, "-reset_timestamps",
        "1", "-c:a", "aac", "-b:a", "64k", "-ac", "1",
      ],
    ),
  ]

  let mut last_err = "长音频切片失败，请稍后重试"
  for profile in profiles {
    let ext = profile.0
    let mime = profile.1
    let args : Array[String] = ["-y", "-i", input_path]
    for a in profile.2 {
      args.push(a)
    }
    args.push("\{work_dir}/seg_%04d.\{ext}")

    let res = try {
      let (code, _, stderr_data) = @async.with_timeout(
        300_000,
        () => @process.collect_output("ffmpeg", args),
      )
      if code == 0 {
        let entries = @fs.readdir(work_dir, sort=true) catch { _ => [] }
        let segs : Array[SplitAudioSegment] = []
        let suffix = ".\{ext}"
        for f in entries {
          if f.has_prefix("seg_") && f.has_suffix(suffix) {
            segs.push({
              file_path: "\{work_dir}/\{f}",
              filename: f,
              mime_type: mime,
            })
          }
        }
        if !segs.is_empty() {
          Some(segs)
        } else {
          None
        }
      } else {
        let err_txt = stderr_data.text() catch { _ => "" }
        if err_txt != "" {
          last_err = "长音频切片失败: \{clip_chars(err_txt.trim().to_owned(), 200)}"
        }
        None
      }
    } catch {
      e => {
        last_err = "长音频切片失败: \{@debug.to_string(e)}"
        None
      }
    }
    if res is Some(segs) {
      return segs
    }
    @fs.rmdir(work_dir, recursive=true, allow_missing=true) catch { _ => () }
    @fs.mkdir(work_dir, permission=0o755, recursive=true, allow_exist=true) catch {
      _ => ()
    }
  }

  raise app_err(500, last_err, code="INTERNAL_ERROR")
}

///|
pub(all) struct PlayableAudioFile {
  file_path : String
  filename : String
  size : Int64
  mime_type : String
}

///|
pub async fn resolve_playable_audio_file(
  data_dir : String,
  booking_id : Int32,
  artifact_id : Int32,
  meta : Map[String, Json],
  stored_mime_type : String,
) -> PlayableAudioFile? {
  let dir = artifact_recording_dir(data_dir, booking_id, artifact_id)
  let ex = @fs.exists(dir) catch { _ => false }
  if !ex {
    return None
  }

  let candidates : Array[String] = []
  let meta_filename = json_str(meta, "filename", "").trim().to_owned()
  if meta_filename != "" {
    candidates.push(meta_filename)
  }
  candidates.push("merged.webm")
  for c in json_str_array_val(meta.get("chunks")) {
    candidates.push(c)
  }

  let checked : Array[String] = []
  for name in candidates {
    if checked.contains(name) {
      continue
    }
    checked.push(name)
    if name.contains("/") || name.contains("\\") || name.contains("..") {
      continue
    }
    let p = "\{dir}/\{name}"
    if is_reg_file(p) {
      let sz = @fs.file_size(p) catch { _ => 0L }
      let ext = ext_from_filename(name)
      let mime = if stored_mime_type.trim().to_owned() != "" {
        stored_mime_type.trim().to_owned()
      } else {
        mime_type_for_extension(ext)
      }
      return Some({ file_path: p, filename: name, size: sz, mime_type: mime })
    }
  }

  // Fallback scan directory for audio.* or chunk_*
  let entries = @fs.readdir(dir, sort=true) catch { _ => return None }
  for name in entries {
    if is_audio_or_chunk_name(name) {
      let p = "\{dir}/\{name}"
      if is_reg_file(p) {
        let sz = @fs.file_size(p) catch { _ => 0L }
        let ext = ext_from_filename(name)
        let mime = if stored_mime_type.trim().to_owned() != "" {
          stored_mime_type.trim().to_owned()
        } else {
          mime_type_for_extension(ext)
        }
        return Some({ file_path: p, filename: name, size: sz, mime_type: mime })
      }
    }
  }
  None
}

///|
fn parse_byte_range(
  range_header : String,
  total_size : Int64,
) -> (Int64, Int64)? {
  let trimmed = range_header.trim().to_owned()
  if trimmed.length() < 7 {
    return None
  }
  if trimmed[:6].to_owned().to_lower() != "bytes=" {
    return None
  }
  let spec = trimmed[6:].to_owned().trim().to_owned()
  match spec.find("-") {
    None => None
    Some(dash) => {
      let start_str = spec[:dash].to_owned().trim().to_owned()
      let end_str = spec[dash + 1:].to_owned().trim().to_owned()
      if start_str == "" && end_str != "" {
        if !is_all_digits(end_str) {
          return None
        }
        let suffix_len = @string.parse_int64(end_str) catch { _ => return None }
        if suffix_len <= 0L {
          return None
        }
        let start = if total_size > suffix_len {
          total_size - suffix_len
        } else {
          0L
        }
        Some((start, total_size - 1L))
      } else if start_str != "" {
        if !is_all_digits(start_str) {
          return None
        }
        let start = @string.parse_int64(start_str) catch { _ => return None }
        let end = if end_str != "" {
          if !is_all_digits(end_str) {
            return None
          }
          let e = @string.parse_int64(end_str) catch { _ => return None }
          if e < total_size - 1L { e } else { total_size - 1L }
        } else {
          total_size - 1L
        }
        if start < 0L || start >= total_size || end < start {
          None
        } else {
          Some((start, end))
        }
      } else {
        None
      }
    }
  }
}

///|
/// Stream an audio file over HTTP with full RFC 7233 Range (206 Partial Content / 416) support.
pub async fn send_audio_stream_response(
  conn : @http.ServerConnection,
  file_path : String,
  mime_type : String,
  range_header : String?,
  is_head~ : Bool = false,
) -> Unit {
  let total_size = @fs.file_size(file_path) catch {
    _ => {
      let err = app_err(404, "录音音频文件不存在", code="AUDIO_FILE_NOT_FOUND")
      @plugin_kit.send_json(conn, 404, err.to_json())
      return
    }
  }
  let safe_mime = if mime_type.trim().to_owned() == "" {
    "application/octet-stream"
  } else {
    mime_type.trim().to_owned()
  }

  let headers : Map[@http.CaseInsensitiveString, String] = Map([])
  headers[@http.CaseInsensitiveString("Content-Type")] = safe_mime
  headers[@http.CaseInsensitiveString("Accept-Ranges")] = "bytes"
  headers[@http.CaseInsensitiveString("Cache-Control")] = "private, max-age=3600"

  if total_size == 0L {
    headers[@http.CaseInsensitiveString("Content-Length")] = "0"
    conn.send_response(200, "OK", extra_headers=headers)
    conn.end_response()
    return
  }

  let (status, reason, start, end) = match range_header {
    None => (200, "OK", 0L, total_size - 1L)
    Some(rh) =>
      match parse_byte_range(rh, total_size) {
        None => {
          let err_headers : Map[@http.CaseInsensitiveString, String] = Map([])
          err_headers[@http.CaseInsensitiveString("Content-Range")] = "bytes */\{total_size}"
          err_headers[@http.CaseInsensitiveString("Content-Length")] = "0"
          conn.send_response(
            416,
            "Range Not Satisfiable",
            extra_headers=err_headers,
          )
          conn.end_response()
          return
        }
        Some((s, e)) => {
          headers[@http.CaseInsensitiveString("Content-Range")] = "bytes \{s}-\{e}/\{total_size}"
          (206, "Partial Content", s, e)
        }
      }
  }

  let chunk_len = end - start + 1L
  headers[@http.CaseInsensitiveString("Content-Length")] = chunk_len.to_string()
  conn.send_response(status, reason, extra_headers=headers)
  if !is_head {
    let f = @fs.open(file_path, mode=@fs.ReadOnly) catch {
      _ => {
        conn.end_response()
        return
      }
    }
    defer f.close()
    let buf = FixedArray::make(65536, b'\x00')
    let mut pos = start
    let mut remaining = chunk_len
    while remaining > 0L {
      let want = if remaining > 65536L { 65536 } else { remaining.to_int() }
      let n = f.read_at(buf, position=pos, offset=0, len=want)
      if n <= 0 {
        break
      }
      conn.write(Bytes::from_array(buf[:n]))
      pos += n.to_int64()
      remaining -= n.to_int64()
    }
  }
  conn.end_response()
}
