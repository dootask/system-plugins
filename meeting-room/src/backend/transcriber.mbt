///|
/// In-process asynchronous speech-to-text transcription worker with
/// deduplicated FIFO queue, Whisper hotword prompt builder, long-audio ffmpeg
/// splitting, segment resume checkpointing, and wait-with-timeout support.

///|
pub(all) struct TranscribeJob {
  artifact_id : Int32
  language : String
  operator_token : String?
}

///|
pub struct TranscriberState {
  queue : Array[TranscribeJob]
  queued_ids : Array[Int32]
  mut active_artifact_id : Int32?
  mut split_bytes_threshold : Int64
  mut split_duration_sec : Int32
}

///|
pub fn TranscriberState::set_split_thresholds(
  self : TranscriberState,
  bytes~ : Int64 = TRANSCRIBE_SPLIT_BYTES,
  duration_sec~ : Int32 = TRANSCRIBE_SPLIT_DURATION_SEC,
) -> Unit {
  self.split_bytes_threshold = bytes
  self.split_duration_sec = duration_sec
}

///|
pub fn TranscriberState::new() -> TranscriberState {
  {
    queue: [],
    queued_ids: [],
    active_artifact_id: None,
    split_bytes_threshold: TRANSCRIBE_SPLIT_BYTES,
    split_duration_sec: TRANSCRIBE_SPLIT_DURATION_SEC,
  }
}

///|
pub fn TranscriberState::is_in_flight(
  self : TranscriberState,
  artifact_id : Int32,
) -> Bool {
  self.active_artifact_id == Some(artifact_id) ||
  self.queued_ids.contains(artifact_id)
}

///|
pub fn TranscriberState::enqueue(
  self : TranscriberState,
  artifact_id : Int32,
  language~ : String = "",
  operator_token~ : String? = None,
) -> Bool {
  if self.is_in_flight(artifact_id) {
    return false
  }
  self.queued_ids.push(artifact_id)
  self.queue.push({ artifact_id, language, operator_token })
  true
}

///|
fn remove_id(arr : Array[Int32], target : Int32) -> Unit {
  let kept : Array[Int32] = []
  for x in arr {
    if x != target {
      kept.push(x)
    }
  }
  arr.clear()
  for x in kept {
    arr.push(x)
  }
}

///|
/// Build Whisper hotword prompt from meeting title + organizer/attendee names (<= 600 chars).
pub fn build_whisper_prompt(booking : BookingRow) -> String {
  let names : Array[String] = []
  let org = booking.organizer_name.trim().to_owned()
  if org != "" {
    names.push(org)
  }
  for _, v in booking.attendee_names {
    let trimmed = v.trim().to_owned()
    if trimmed != "" && !names.contains(trimmed) {
      names.push(trimmed)
    }
  }
  let parts : Array[String] = []
  let title = booking.title.trim().to_owned()
  if title != "" {
    parts.push("会议主题：\{title}")
  }
  if !names.is_empty() {
    let nb = StringBuilder()
    for i, n in names {
      if i > 0 {
        nb.write_string("、")
      }
      nb.write_string(n)
    }
    parts.push("参会人：\{nb.to_string()}")
  }
  let buf = StringBuilder()
  for i, p in parts {
    if i > 0 {
      buf.write_string("。")
    }
    buf.write_string(p)
  }
  clip_chars(buf.to_string(), 600)
}

///|
/// Drain all currently queued transcription jobs sequentially.
pub async fn AppState::drain_transcription_queue(self : AppState) -> Unit {
  while !self.transcriber.queue.is_empty() {
    let job = self.transcriber.queue.remove(0)
    remove_id(self.transcriber.queued_ids, job.artifact_id)
    self.transcriber.active_artifact_id = Some(job.artifact_id)
    try {
      self.process_single_recording(job)
    } catch {
      e =>
        println(
          "[meeting-room] transcriber unexpected error: \{@debug.to_string(e)}",
        )
    }
    self.transcriber.active_artifact_id = None
  }
}

///|
/// Wait until all given recording artifact IDs finish transcription or timeout expires.
pub async fn AppState::wait_for_transcription(
  self : AppState,
  artifact_ids : Array[Int32],
  timeout_ms : Int32,
) -> Bool {
  if artifact_ids.is_empty() || timeout_ms <= 0 {
    return true
  }
  let deadline = @plugin_kit.now_ms() + timeout_ms.to_int64()
  while true {
    let mut still_busy = false
    for id in artifact_ids {
      if self.transcriber.is_in_flight(id) {
        still_busy = true
        break
      }
    }
    if !still_busy {
      return true
    }
    if @plugin_kit.now_ms() >= deadline {
      return false
    }
    @async.sleep(100)
  }
  false
}

///|
async fn AppState::process_single_recording(
  self : AppState,
  job : TranscribeJob,
) -> Unit {
  let artifact = match
    (self.store.get_artifact_by_id(job.artifact_id) catch { _ => None }) {
    Some(a) if a.kind == "recording" => a
    _ => return
  }
  let booking = match
    (self.store.get_booking_by_id(artifact.booking_id) catch { _ => None }) {
    Some(b) => b
    None => return
  }

  let language = if job.language.trim().to_owned() != "" {
    job.language.trim().to_owned()
  } else {
    json_str(artifact.meta, "language", "")
  }
  let prompt = build_whisper_prompt(booking)

  let meta = copy_json_map(artifact.meta)
  if language != "" {
    meta["language"] = Json::string(language)
  }
  let _ = self.store.update_artifact(
    artifact.id,
    status=Some("transcribing"),
    error_msg=Some(""),
    meta=Some(meta),
    updated_at=@plugin_kit.now_ms(),
  ) catch {
    _ => None
  }

  let completed_segments : Map[String, String] = Map([])
  match meta.get("completedSegments") {
    Some(Object(cm)) =>
      for k, v in cm {
        if v is String(s) {
          completed_segments[k] = s
        }
      }
    _ => ()
  }

  let save_segment_progress = fn(idx : Int, text : String, total_segments : Int) {
    completed_segments[idx.to_string()] = text
    let seg_obj : Map[String, Json] = Map([])
    let indices : Array[Int] = []
    for k, v in completed_segments {
      seg_obj[k] = Json::string(v)
      let n = @string.parse_int(k) catch { _ => -1 }
      if n >= 0 {
        indices.push(n)
      }
    }
    indices.sort()
    meta["completedSegments"] = Json::object(seg_obj)
    meta["completedSegmentIndices"] = Json::array(
      indices.map(fn(n) { Json::number(n.to_double()) }),
    )
    meta["totalSegments"] = Json::number(total_segments.to_double())
    if (self.store.get_artifact_by_id(artifact.id) catch { _ => None }) is Some(_) {
      let _ = self.store.update_artifact(
        artifact.id,
        status=Some("transcribing"),
        meta=Some(meta),
        updated_at=@plugin_kit.now_ms(),
      ) catch {
        _ => None
      }
    }
  }

  try {
    let dir = artifact_recording_dir(
      self.config.data_dir,
      artifact.booking_id,
      artifact.id,
    )
    let is_merged = json_bool(meta, "merged", false)
    let meta_filename = json_str(meta, "filename", "").trim().to_owned()

    let unmerged_chunks : Array[String] = if !is_merged && meta_filename == "" {
      let from_meta = json_str_array_val(meta.get("chunks"))
      if from_meta.length() > 1 {
        let existing : Array[String] = []
        for c in from_meta {
          if is_reg_file("\{dir}/\{c}") {
            existing.push(c)
          }
        }
        existing
      } else {
        list_chunk_files(self.config.data_dir, artifact.booking_id, artifact.id)
      }
    } else {
      []
    }

    let mut full_text = ""
    let mut probed_duration = artifact.duration_sec

    if unmerged_chunks.length() > 1 {
      let parts : Array[String] = []
      for i, filename in unmerged_chunks {
        if (self.store.get_artifact_by_id(artifact.id) catch { _ => None })
          is None {
          return
        }
        let key = i.to_string()
        let seg_text = match completed_segments.get(key) {
          Some(existing_txt) => existing_txt
          None => {
            let chunk_path = "\{dir}/\{filename}"
            let ext = ext_from_filename(filename)
            let fallback_mime = if artifact.mime_type != "" {
              artifact.mime_type
            } else {
              "audio/webm"
            }
            let res = self.transcribe_audio({
              file_path: chunk_path,
              filename,
              mime_type: mime_type_for_extension(ext, fallback=fallback_mime),
              language,
              prompt,
              operator_token: job.operator_token,
            })
            let trimmed = res.trim().to_owned()
            save_segment_progress(i, trimmed, unmerged_chunks.length())
            trimmed
          }
        }
        if seg_text != "" {
          parts.push(seg_text)
        }
      }
      let buf = StringBuilder()
      for i, p in parts {
        if i > 0 {
          buf.write_char('\n')
        }
        buf.write_string(p)
      }
      full_text = buf.to_string()
    } else {
      let audio_file = match
        resolve_playable_audio_file(
          self.config.data_dir,
          artifact.booking_id,
          artifact.id,
          meta,
          artifact.mime_type,
        ) {
        Some(f) => f
        None =>
          raise app_err(
            404,
            "未找到录音音频文件，请重新上传或录制",
            code="AUDIO_FILE_NOT_FOUND",
          )
      }
      let has_ffmpeg = self.ffmpeg.is_available()
      if probed_duration <= 0 && has_ffmpeg {
        probed_duration = probe_audio_duration_sec(
          self.ffmpeg,
          audio_file.file_path,
        )
      }
      let needs_split = has_ffmpeg &&
        (
          audio_file.size > self.transcriber.split_bytes_threshold ||
          probed_duration > self.transcriber.split_duration_sec
        )

      if needs_split {
        let seg_dir = "\{dir}/_segments"
        let split_res = try {
          let segments = split_audio_for_transcription(
            audio_file.file_path,
            seg_dir,
            segment_duration_sec=self.transcriber.split_duration_sec,
          )
          let parts : Array[String] = []
          for i, seg in segments {
            if (self.store.get_artifact_by_id(artifact.id) catch { _ => None })
              is None {
              @fs.rmdir(seg_dir, recursive=true, allow_missing=true) catch {
                _ => ()
              }
              return
            }
            let key = i.to_string()
            let seg_text = match completed_segments.get(key) {
              Some(existing_txt) => existing_txt
              None => {
                let res = self.transcribe_audio({
                  file_path: seg.file_path,
                  filename: seg.filename,
                  mime_type: seg.mime_type,
                  language,
                  prompt,
                  operator_token: job.operator_token,
                })
                let trimmed = res.trim().to_owned()
                save_segment_progress(i, trimmed, segments.length())
                trimmed
              }
            }
            if seg_text != "" {
              parts.push(seg_text)
            }
          }
          let buf = StringBuilder()
          for i, p in parts {
            if i > 0 {
              buf.write_char('\n')
            }
            buf.write_string(p)
          }
          Ok(buf.to_string())
        } catch {
          e => Err(e)
        }
        @fs.rmdir(seg_dir, recursive=true, allow_missing=true) catch { _ => () }
        match split_res {
          Ok(txt) => full_text = txt
          Err(e) => raise e
        }
      } else {
        if (self.store.get_artifact_by_id(artifact.id) catch { _ => None })
          is None {
          return
        }
        let res = self.transcribe_audio({
          file_path: audio_file.file_path,
          filename: audio_file.filename,
          mime_type: audio_file.mime_type,
          language,
          prompt,
          operator_token: job.operator_token,
        })
        full_text = res.trim().to_owned()
      }
    }

    // Re-verify artifact wasn't deleted mid-transcription
    if (self.store.get_artifact_by_id(artifact.id) catch { _ => None }) is None {
      return
    }

    let now = @plugin_kit.now_ms()
    let rec_title = {
      let mt = json_str(meta, "title", "")
      if mt != "" { mt } else { artifact.content }
    }
    let _ = self.store.upsert_transcript_for_recording(
      artifact.booking_id,
      artifact.id,
      full_text,
      title=rec_title,
      language~,
      created_by=artifact.created_by,
      now_ms=now,
    )
    let _ = self.store.update_artifact(
      artifact.id,
      status=Some("ready"),
      error_msg=Some(""),
      duration_sec=Some(
        if probed_duration > 0 { probed_duration } else { artifact.duration_sec },
      ),
      meta=Some(meta),
      updated_at=now,
    )

    let recipient = if artifact.created_by > 0 {
      artifact.created_by
    } else {
      booking.organizer_id
    }
    if recipient > 0 {
      let _ = self.notify_transcription_ready(
        booking,
        recipient,
        rec_title,
        full_text,
        job.operator_token,
      )
    }
  } catch {
    err => {
      let msg = match err {
        AppErr(message~, ..) if message.trim().to_owned() != "" =>
          message.trim().to_owned()
        _ => "语音转写失败，请稍后重试"
      }
      if (self.store.get_artifact_by_id(artifact.id) catch { _ => None })
        is Some(_) {
        let _ = self.store.update_artifact(
          artifact.id,
          status=Some("failed"),
          error_msg=Some(clip_chars(msg, 1000)),
          meta=Some(meta),
          updated_at=@plugin_kit.now_ms(),
        ) catch {
          _ => None
        }
      }
    }
  }
}

///|
pub fn AppState::recover_stuck_transcriptions(
  self : AppState,
  now_ms : Int64,
  stuck_threshold_ms~ : Int64 = 900_000L,
) -> (Array[Int32], Array[Int32]) {
  let candidates = self.store.find_pending_or_stuck_recordings(
    now_ms,
    stuck_threshold_ms~,
  ) catch {
    _ => []
  }
  let recovered : Array[Int32] = []
  let queued : Array[Int32] = []
  for row in candidates {
    if self.transcriber.is_in_flight(row.id) {
      continue
    }
    if !json_bool(row.meta, "autoTranscribe", true) {
      continue
    }
    if row.status == "transcribing" {
      let _ = self.store.update_artifact(
        row.id,
        status=Some("uploaded"),
        error_msg=Some(""),
        updated_at=now_ms,
      ) catch {
        _ => None
      }
      recovered.push(row.id)
    }
    if self.transcriber.enqueue(row.id) {
      queued.push(row.id)
    }
  }
  (recovered, queued)
}
