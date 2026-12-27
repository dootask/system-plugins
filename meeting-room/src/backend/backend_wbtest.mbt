///|
/// Comprehensive MoonBit unit & HTTP integration tests for DooTask Meeting Rooms:
/// - Legacy DB migration & idempotent seed
/// - Rooms CRUD & displayToken isolation
/// - Booking conflict prevention, repeat + skipConflicts, cancel/end-early/checkin
/// - Private meeting masking & permission guards
/// - Door display APIs
/// - Recordings start/chunk/finish/upload, audio Range 206/416, transcription & cascade delete
/// - Notes, structured summary, action items state preservation & bot share
/// - Periodic scheduler (reminders, auto-release, stuck transcription recovery)
/// - Static SPA cache headers (no-cache HTML, immutable /assets/*, 404 + no-store, .br/.gz, subpath prefix)

///|
fn make_test_user(
  userid : Int32,
  nickname : String,
  is_admin~ : Bool = false,
) -> AuthUser {
  {
    userid,
    nickname,
    email: "u\{userid}@test.local",
    avatar: "",
    is_admin,
    token: "tok_\{userid}",
  }
}

///|
async fn make_test_app(
  skip_seed~ : Bool = false,
) -> (AppState, String) {
  let tmp = @fs.tmpdir(prefix="mr-test-")
  let static_dir = "\{tmp}/public"
  @fs.mkdir("\{static_dir}/assets", permission=0o755, recursive=true, allow_exist=true)
  @fs.write_file(
    "\{static_dir}/index.html",
    @utf8.encode("<!doctype html><html><body>MeetingRoomSPA</body></html>"),
    create_mode=@fs.CreateOrTruncate,
  )
  @fs.write_file(
    "\{static_dir}/index.html.br",
    @utf8.encode("BR_HTML_PAYLOAD"),
    create_mode=@fs.CreateOrTruncate,
  )
  @fs.write_file(
    "\{static_dir}/assets/app-abc123.js",
    @utf8.encode("console.log('meeting-room');"),
    create_mode=@fs.CreateOrTruncate,
  )
  @fs.write_file(
    "\{static_dir}/assets/app-abc123.js.gz",
    @utf8.encode("GZ_JS_PAYLOAD"),
    create_mode=@fs.CreateOrTruncate,
  )

  let cfg : AppConfig = {
    data_dir: tmp,
    db_path: "\{tmp}/meeting-room.db",
    static_dir,
    dootask_server: "http://127.0.0.1:9",
    app_id: "meeting-room",
    app_secret: "",
    admin_user_ids: [1],
    skip_seed,
    version: "0.2.0",
    dev_bypass_auth: false,
    tz: "Asia/Shanghai",
  }
  let app = AppState::init(cfg)
  app.set_auth_hook(
    Some(fn(tok) {
      if tok == "admin_tok" {
        Some(make_test_user(1, "管理员", is_admin=true))
      } else if tok == "alice_tok" {
        Some(make_test_user(2, "Alice", is_admin=false))
      } else if tok == "bob_tok" {
        Some(make_test_user(3, "Bob", is_admin=false))
      } else {
        None
      }
    }),
  )
  app.set_capabilities_hook(
    Some(fn(_) {
      {
        ai_installed: true,
        voice_configured: true,
        max_audio_bytes: 20_971_520L,
        host_upgrade_required: false,
      }
    }),
  )
  (app, tmp)
}

///|
fn build_multipart_body(
  boundary : String,
  fields : Array[(String, String)],
  file_field : (String, String, String, Bytes)?,
) -> Bytes {
  let out : Array[Byte] = []
  let push = fn(s : String) {
    for b in @utf8.encode(s) {
      out.push(b)
    }
  }
  for f in fields {
    push("--\{boundary}\r\n")
    push("Content-Disposition: form-data; name=\"\{f.0}\"\r\n\r\n")
    push(f.1)
    push("\r\n")
  }
  if file_field is Some((name, filename, mime, data)) {
    push("--\{boundary}\r\n")
    push(
      "Content-Disposition: form-data; name=\"\{name}\"; filename=\"\{filename}\"\r\n",
    )
    push("Content-Type: \{mime}\r\n\r\n")
    for b in data {
      out.push(b)
    }
    push("\r\n")
  }
  push("--\{boundary}--\r\n")
  Bytes::from_array(out)
}

///|
/// Compute a future daytime slot (10:00-11:00 Asia/Shanghai tomorrow) guaranteed to be inside 08:00-20:00 and within advance days.
fn future_day_slot_ms(
  days_ahead : Int,
  hour : Int32,
  duration_min : Int32,
) -> (Int64, Int64) {
  let base_now = @plugin_kit.now_ms() + days_ahead.to_int64() * 86_400_000L
  let date_str = format_local_date(base_now)
  let (day_start, _) = day_range_ms(date_str).unwrap()
  let start = day_start + hour.to_int64() * 3_600_000L
  (start, start + duration_min.to_int64() * 60_000L)
}

///|
async test "legacy db migration and idempotent seed" {
  let tmp = @fs.tmpdir(prefix="mr-mig-")
  defer (@fs.rmdir(tmp, recursive=true, allow_missing=true) catch { _ => () })
  let db_path = "\{tmp}/legacy.db"

  // Create legacy v0.1.0 meeting_artifacts table without the 6 extra columns
  let raw_conn = @sqlite3.Connection::open(db_path)
  exec_sql(
    raw_conn,
    "CREATE TABLE rooms (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, floor TEXT NOT NULL DEFAULT '', capacity INTEGER NOT NULL DEFAULT 6, tags TEXT NOT NULL DEFAULT '[]', description TEXT NOT NULL DEFAULT '', image_url TEXT NOT NULL DEFAULT '', open_start TEXT NOT NULL DEFAULT '08:00', open_end TEXT NOT NULL DEFAULT '20:00', enabled INTEGER NOT NULL DEFAULT 1, sort_order INTEGER NOT NULL DEFAULT 0, display_token TEXT NOT NULL UNIQUE, created_by INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);\n" +
    "CREATE TABLE bookings (id INTEGER PRIMARY KEY AUTOINCREMENT, room_id INTEGER NOT NULL, series_id TEXT, title TEXT NOT NULL, start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL, organizer_id INTEGER NOT NULL, organizer_name TEXT NOT NULL DEFAULT '', attendee_ids TEXT NOT NULL DEFAULT '[]', attendee_names TEXT NOT NULL DEFAULT '{}', agenda TEXT NOT NULL DEFAULT '', is_private INTEGER NOT NULL DEFAULT 0, remind_minutes INTEGER NOT NULL DEFAULT 15, reminded_at INTEGER, with_video INTEGER NOT NULL DEFAULT 0, meeting_url TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'confirmed', checked_in_at INTEGER, checked_in_by INTEGER, source TEXT NOT NULL DEFAULT 'app', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);\n" +
    "CREATE TABLE meeting_artifacts (id INTEGER PRIMARY KEY AUTOINCREMENT, booking_id INTEGER NOT NULL, kind TEXT NOT NULL, content TEXT NOT NULL DEFAULT '', audio_url TEXT NOT NULL DEFAULT '', action_items TEXT NOT NULL DEFAULT '[]', created_by INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);\n" +
    "INSERT INTO rooms (name, display_token, created_at, updated_at) VALUES ('Legacy Room', 'legacytok00000000000000000000001', 1000, 1000);\n" +
    "INSERT INTO bookings (room_id, title, start_ms, end_ms, organizer_id, created_at, updated_at) VALUES (1, 'Old Meeting', 2000, 3000, 1, 1000, 1000);\n" +
    "INSERT INTO meeting_artifacts (booking_id, kind, content, created_at, updated_at) VALUES (1, 'note', 'old note', 1000, 1000);",
  )
  raw_conn.close()

  // Reopen via Store::open -> upgrades columns without clobbering existing room or artifact
  let store = Store::open(db_path, skip_seed=false)
  defer store.close()
  let rooms = store.list_rooms(include_disabled=true)
  assert_eq(rooms.length(), 1)
  assert_eq(rooms[0].name, "Legacy Room")
  let arts = store.list_artifacts_by_booking(1)
  assert_eq(arts.length(), 1)
  assert_eq(arts[0].kind, "notes")
  assert_eq(arts[0].content, "old note")
  assert_eq(arts[0].status, "ready")

  // Fresh DB seeds 5 sample rooms idempotently
  let fresh_path = "\{tmp}/fresh.db"
  let s2 = Store::open(fresh_path, skip_seed=false)
  assert_eq(s2.list_rooms().length(), 5)
  assert_eq(s2.ensure_builtin_seeded(), false)
  s2.close()
}

///|
async test "booking conflict lock, repeat skipConflicts, privacy and display" {
  let (app, tmp) = make_test_app()
  defer {
    app.close()
    @fs.rmdir(tmp, recursive=true, allow_missing=true) catch { _ => () }
  }

  let rooms = app.store.list_rooms()
  assert_eq(rooms.length(), 5)
  let room = rooms[0]
  let admin = make_test_user(1, "管理员", is_admin=true)
  let alice = make_test_user(2, "Alice")
  let bob = make_test_user(3, "Bob")

  let (s1, e1) = future_day_slot_ms(2, 10, 60)
  // Create first booking
  let created = app.store.create_bookings(
    room.id,
    "核心架构评审",
    s1,
    e1,
    alice,
    attendee_ids=[3],
    is_private=true,
  )
  assert_eq(created.items.length(), 1)

  // Overlapping booking MUST fail with 409 BOOKING_CONFLICT
  let conflict_caught = try {
    let _ = app.store.create_bookings(
      room.id,
      "撞单会议",
      s1 + 15L * 60_000L,
      e1 + 15L * 60_000L,
      bob,
    )
    false
  } catch {
    AppErr(status~, code~, conflict~, ..) => {
      assert_eq(status, 409)
      assert_eq(code, "BOOKING_CONFLICT")
      assert_true(conflict is Some(_))
      true
    }
  }
  assert_true(conflict_caught)

  // Adjacent slot [e1, e1+60m] succeeds
  let adj = app.store.create_bookings(room.id, "相邻会议", e1, e1 + 3_600_000L, bob)
  assert_eq(adj.items.length(), 1)

  // Weekly repeat with skipConflicts=true skips the occupied first date and creates week 2 & week 3
  let rep = app.store.create_bookings(
    room.id,
    "周例会",
    s1,
    e1,
    admin,
    repeat="weekly",
    repeat_count=3,
    skip_conflicts=true,
  )
  assert_eq(rep.items.length(), 2)
  assert_eq(rep.skipped_dates.length(), 1)

  // Privacy masking: Bob IS an attendee (sees title), stranger (userid=99) gets masked=true
  let stranger = make_test_user(99, "陌生人")
  match created.item.to_json(Some(bob)) {
    Object(m) => {
      assert_eq(json_bool(m, "masked", true), false)
      assert_eq(json_str(m, "title", ""), "核心架构评审")
    }
    _ => fail("expected booking object")
  }
  match created.item.to_json(Some(stranger)) {
    Object(m) => {
      assert_eq(json_bool(m, "masked", false), true)
      assert_eq(json_str(m, "title", "x"), "")
    }
    _ => fail("expected booking object")
  }

  // Door display always masks private booking
  match created.item.to_display_json() {
    Object(m) => {
      assert_eq(json_bool(m, "masked", false), true)
      assert_eq(json_str(m, "title", "x"), "")
    }
    _ => fail("expected display booking object")
  }

  // Room with active confirmed booking cannot be deleted (409)
  let del_blocked = try {
    let _ = app.store.delete_room(room.id)
    false
  } catch {
    AppErr(status~, code~, ..) => {
      assert_eq(status, 409)
      assert_eq(code, "ROOM_HAS_ACTIVE_BOOKINGS")
      true
    }
  }
  assert_true(del_blocked)

  // Cancel series cancels both future occurrences
  let cancelled = app.store.cancel_booking(rep.item.id, "series", admin)
  assert_eq(cancelled.cancelled_ids.length(), 2)
}

///|
async test "scheduler reminders, auto-release and stuck transcription recovery" {
  let (app, tmp) = make_test_app()
  defer {
    app.close()
    @fs.rmdir(tmp, recursive=true, allow_missing=true) catch { _ => () }
  }
  let notified : Array[(Int32, String)] = []
  app.set_notify_hook(
    Some(fn(uid, txt) {
      notified.push((uid, txt))
      true
    }),
  )

  let room = app.store.list_rooms()[0]
  let alice = make_test_user(2, "Alice")
  let (slot_s, slot_e) = future_day_slot_ms(2, 11, 60)

  // Booking starting at slot_s with remindMinutes=15
  let b1 = app.store.create_bookings(
    room.id,
    "提醒测试会议",
    slot_s,
    slot_e,
    alice,
    attendee_ids=[3],
    remind_minutes=15,
    now_ms=slot_s - 3_600_000L,
  )

  // Scan at start - 10m -> reminds organizer (2) and attendee (3), idempotent on 2nd scan
  let r1 = app.run_booking_scheduler(now_ms=slot_s - 10L * 60_000L)
  assert_eq(r1.reminded, 1)
  assert_eq(notified.length(), 2)
  let r2 = app.run_booking_scheduler(now_ms=slot_s - 9L * 60_000L)
  assert_eq(r2.reminded, 0)

  // Auto-release disabled by default -> no release at start + 20m
  let r3 = app.run_booking_scheduler(now_ms=slot_s + 20L * 60_000L)
  assert_eq(r3.auto_released, 0)

  // Enable auto-release (15 min) -> booking is auto_released at start + 20m
  let patch : Map[String, Json] = Map([])
  patch["autoReleaseEnabled"] = Json::boolean(true)
  patch["autoReleaseMinutes"] = Json::number(15.0)
  let _ = app.store.update_global_settings(patch)

  // Also insert a stuck transcribing recording older than 15 minutes
  let stuck_art = app.store.create_artifact(
    b1.item.id,
    "recording",
    status="transcribing",
    created_by=2,
    now_ms=slot_s - 1_200_000L,
  )

  let r4 = app.run_booking_scheduler(now_ms=slot_s + 20L * 60_000L)
  assert_eq(r4.auto_released, 1)
  assert_true(r4.auto_released_ids.contains(b1.item.id))
  assert_true(r4.queued_transcription_ids.contains(stuck_art.id))
  let after_b1 = app.store.get_booking_by_id(b1.item.id).unwrap()
  assert_eq(after_b1.status, "auto_released")
}

///|
async test "HTTP API integration: recordings, Range 206, summary/action items, static cache headers & 404" {
  let (app, tmp) = make_test_app()
  app.set_ffmpeg_available_override(Some(false))
  let shared_notices : Array[(Int32, String)] = []
  app.set_notify_hook(
    Some(fn(uid, txt) {
      shared_notices.push((uid, txt))
      true
    }),
  )
  app.set_transcriber_hook(
    Some(fn(req) { "转写结果：\{req.filename}（\{req.prompt}）" }),
  )

  let srv = @http.Server(@socket.Addr::parse("127.0.0.1:0"), reuse_addr=true)
  let base_url = "http://127.0.0.1:\{srv.addr.port()}"

  @async.with_task_group(group => {
    group.spawn_bg(no_wait=true, () => {
      app.serve(srv)
    })

    // 1. Healthcheck (both root and prefixed)
    let (h_resp, h_body) = @http.get("\{base_url}/apps/meeting-room/api/health")
    assert_eq(h_resp.code, 200)
    assert_true(h_body.text().contains("\"meeting-room\""))

    // 2. Unauthenticated /api/me -> 401
    let (u_resp, _) = @http.get("\{base_url}/apps/meeting-room/api/me")
    assert_eq(u_resp.code, 401)

    // 3. Static SPA headers: HTML no-cache + .br negotiation, /assets/* immutable + .gz, missing -> 404 + no-store
    let br_hdrs : Map[@http.CaseInsensitiveString, String] = Map([])
    br_hdrs[@http.CaseInsensitiveString("Accept-Encoding")] = "br, gzip"
    let (html_resp, html_body) = @http.get(
      "\{base_url}/apps/meeting-room/",
      headers=br_hdrs,
    )
    assert_eq(html_resp.code, 200)
    assert_eq(
      html_resp.headers
        .get(@http.CaseInsensitiveString("Cache-Control"))
        .unwrap_or(""),
      "no-cache",
    )
    assert_eq(
      html_resp.headers
        .get(@http.CaseInsensitiveString("Content-Encoding"))
        .unwrap_or(""),
      "br",
    )
    assert_eq(html_body.text(), "BR_HTML_PAYLOAD")

    // SPA deep route /apps/meeting-room/bookings -> 200 HTML no-cache
    let (spa_resp, _) = @http.get("\{base_url}/apps/meeting-room/bookings?id=1")
    assert_eq(spa_resp.code, 200)
    assert_eq(
      spa_resp.headers
        .get(@http.CaseInsensitiveString("Cache-Control"))
        .unwrap_or(""),
      "no-cache",
    )

    // Fingerprinted asset -> immutable + gzip
    let gz_hdrs : Map[@http.CaseInsensitiveString, String] = Map([])
    gz_hdrs[@http.CaseInsensitiveString("Accept-Encoding")] = "gzip"
    let (asset_resp, asset_body) = @http.get(
      "\{base_url}/apps/meeting-room/assets/app-abc123.js",
      headers=gz_hdrs,
    )
    assert_eq(asset_resp.code, 200)
    assert_eq(
      asset_resp.headers
        .get(@http.CaseInsensitiveString("Cache-Control"))
        .unwrap_or(""),
      "public, max-age=31536000, immutable",
    )
    assert_eq(
      asset_resp.headers
        .get(@http.CaseInsensitiveString("Content-Encoding"))
        .unwrap_or(""),
      "gzip",
    )
    assert_eq(asset_body.text(), "GZ_JS_PAYLOAD")

    // Missing asset -> 404 + Cache-Control: no-store
    let (miss_resp, _) = @http.get(
      "\{base_url}/apps/meeting-room/assets/missing.js",
    )
    assert_eq(miss_resp.code, 404)
    assert_eq(
      miss_resp.headers
        .get(@http.CaseInsensitiveString("Cache-Control"))
        .unwrap_or(""),
      "no-store",
    )

    // Missing root static file with extension -> 404 + no-store
    let (miss2_resp, _) = @http.get("\{base_url}/apps/meeting-room/favicon.ico")
    assert_eq(miss2_resp.code, 404)
    assert_eq(
      miss2_resp.headers
        .get(@http.CaseInsensitiveString("Cache-Control"))
        .unwrap_or(""),
      "no-store",
    )

    // 4. Auth + Rooms: non-admin does NOT see displayToken, admin DOES
    let alice_hdrs : Map[@http.CaseInsensitiveString, String] = Map([])
    alice_hdrs[@http.CaseInsensitiveString("Authorization")] = "Bearer alice_tok"
    let admin_hdrs : Map[@http.CaseInsensitiveString, String] = Map([])
    admin_hdrs[@http.CaseInsensitiveString("Authorization")] = "Bearer admin_tok"

    let (r_alice, r_alice_body) = @http.get(
      "\{base_url}/apps/meeting-room/api/rooms",
      headers=alice_hdrs,
    )
    assert_eq(r_alice.code, 200)
    assert_true(!r_alice_body.text().contains("displayToken"))

    let (r_admin, r_admin_body) = @http.get(
      "\{base_url}/apps/meeting-room/api/rooms",
      headers=admin_hdrs,
    )
    assert_eq(r_admin.code, 200)
    assert_true(r_admin_body.text().contains("displayToken"))

    // 5. Create a booking via POST /api/bookings
    let (slot_s, slot_e) = future_day_slot_ms(2, 14, 60)
    let create_hdrs : Map[@http.CaseInsensitiveString, String] = Map([])
    create_hdrs[@http.CaseInsensitiveString("Authorization")] = "Bearer alice_tok"
    create_hdrs[@http.CaseInsensitiveString("Content-Type")] = "application/json"
    let create_payload = "{\"roomId\":1,\"title\":\"产品季度规划\",\"startMs\":\{slot_s},\"endMs\":\{slot_e},\"attendeeIds\":[3],\"attendeeNames\":{\"3\":\"Bob\"}}"
    let (cb_resp, cb_body) = @http.post(
      "\{base_url}/apps/meeting-room/api/bookings",
      create_payload,
      headers=create_hdrs,
    )
    assert_eq(cb_resp.code, 201)
    let cb_json = @json.parse(cb_body.text())
    let booking_id = match cb_json {
      Object(m) =>
        match m.get("item") {
          Some(Object(im)) => json_int(im, "id", 0)
          _ => 0
        }
      _ => 0
    }
    assert_true(booking_id > 0)

    // 6. Recordings: start -> chunk upload -> finish -> audio Range 206 & 416
    let (st_resp, st_body) = @http.post(
      "\{base_url}/apps/meeting-room/api/bookings/\{booking_id}/recordings/start",
      "{\"title\":\"会议现场录音\"}",
      headers=create_hdrs,
    )
    assert_eq(st_resp.code, 201)
    let rec_id = match @json.parse(st_body.text()) {
      Object(m) =>
        match m.get("artifact") {
          Some(Object(am)) => json_int(am, "id", 0)
          _ => 0
        }
      _ => 0
    }
    assert_true(rec_id > 0)

    let bnd = "TestChunkBoundary123"
    let chunk_body = build_multipart_body(
      bnd,
      [("seq", "1"), ("durationSec", "12")],
      Some(("chunk", "part1.webm", "audio/webm", @utf8.encode("0123456789ABCDEF"))),
    )
    let mp_hdrs : Map[@http.CaseInsensitiveString, String] = Map([])
    mp_hdrs[@http.CaseInsensitiveString("Authorization")] = "Bearer alice_tok"
    mp_hdrs[@http.CaseInsensitiveString("Content-Type")] = "multipart/form-data; boundary=\{bnd}"
    let (ck_resp, _) = @http.post(
      "\{base_url}/apps/meeting-room/api/bookings/\{booking_id}/recordings/\{rec_id}/chunks",
      chunk_body,
      headers=mp_hdrs,
    )
    assert_eq(ck_resp.code, 200)

    let (fin_resp, _) = @http.post(
      "\{base_url}/apps/meeting-room/api/bookings/\{booking_id}/recordings/\{rec_id}/finish",
      "{\"durationSec\":15,\"autoTranscribe\":false}",
      headers=create_hdrs,
    )
    assert_eq(fin_resp.code, 200)

    // Stream audio with ?token= and HTTP Range: bytes=2-5 -> 206 Partial Content "2345"
    let range_hdrs : Map[@http.CaseInsensitiveString, String] = Map([])
    range_hdrs[@http.CaseInsensitiveString("Range")] = "bytes=2-5"
    let (aud_resp, aud_body) = @http.get(
      "\{base_url}/apps/meeting-room/api/bookings/\{booking_id}/recordings/\{rec_id}/audio?token=alice_tok",
      headers=range_hdrs,
    )
    assert_eq(aud_resp.code, 206)
    assert_eq(
      aud_resp.headers
        .get(@http.CaseInsensitiveString("Content-Range"))
        .unwrap_or(""),
      "bytes 2-5/16",
    )
    assert_eq(aud_body.text(), "2345")

    // Out-of-bounds Range -> 416
    let bad_range_hdrs : Map[@http.CaseInsensitiveString, String] = Map([])
    bad_range_hdrs[@http.CaseInsensitiveString("Range")] = "bytes=999-1000"
    let (r416, _) = @http.get(
      "\{base_url}/apps/meeting-room/api/bookings/\{booking_id}/recordings/\{rec_id}/audio?token=alice_tok",
      headers=bad_range_hdrs,
    )
    assert_eq(r416.code, 416)

    // Upload disguised file -> rejected 400 UNSUPPORTED_AUDIO_FORMAT
    let bad_upload = build_multipart_body(
      bnd,
      [],
      Some(("file", "evil.html", "audio/mpeg", @utf8.encode("<script/>"))),
    )
    let (bad_up_resp, bad_up_body) = @http.post(
      "\{base_url}/apps/meeting-room/api/bookings/\{booking_id}/recordings/upload",
      bad_upload,
      headers=mp_hdrs,
    )
    assert_eq(bad_up_resp.code, 400)
    assert_true(bad_up_body.text().contains("UNSUPPORTED_AUDIO_FORMAT"))

    // 7. Transcribe with waitSeconds=5 -> background worker completes & returns transcriptText
    let (tr_resp, tr_body) = @http.post(
      "\{base_url}/apps/meeting-room/api/bookings/\{booking_id}/transcribe",
      "{\"language\":\"zh\",\"waitSeconds\":5}",
      headers=create_hdrs,
    )
    assert_eq(tr_resp.code, 200)
    let tr_txt = tr_body.text()
    assert_true(tr_txt.contains("\"status\":\"ready\""))
    assert_true(tr_txt.contains("转写结果"))

    // 8. Notes + Summary + Action Items + Share
    let (note_resp, note_body) = @http.put(
      "\{base_url}/apps/meeting-room/api/bookings/\{booking_id}/notes",
      "{\"content\":\"手写要点 1\"}",
      headers=create_hdrs,
    )
    assert_eq(note_resp.code, 200)
    assert_true(note_body.text().contains("手写要点 1"))

    let summary_payload = "{\"summaryMarkdown\":\"## 纪要正文\\n确认迁移至 MoonBit\",\"decisions\":[\"采用 MoonBit 1.0 Native\"],\"openQuestions\":[\"是否开启防占坑\"],\"actionItems\":[{\"title\":\"完成单元测试\",\"ownerName\":\"Alice\",\"ownerId\":2,\"dueDate\":\"2026-12-30\"}]}"
    let (sum_resp, sum_body) = @http.post(
      "\{base_url}/apps/meeting-room/api/bookings/\{booking_id}/summary",
      summary_payload,
      headers=create_hdrs,
    )
    assert_eq(sum_resp.code, 200)
    let item_id = match @json.parse(sum_body.text()) {
      Object(m) =>
        match m.get("summary") {
          Some(Object(sm)) =>
            match sm.get("actionItems") {
              Some(Array(items)) if !items.is_empty() =>
                match items[0] {
                  Object(im) => json_str(im, "id", "")
                  _ => ""
                }
              _ => ""
            }
          _ => ""
        }
      _ => ""
    }
    assert_true(item_id.has_prefix("act_"))

    // Mark action item taskCreated=true, taskId=888
    let (patch_resp, patch_body) = @http.request(
      "\{base_url}/apps/meeting-room/api/bookings/\{booking_id}/summary/action-items/\{item_id}",
      @http.Patch,
      create_hdrs,
      "{\"taskCreated\":true,\"taskId\":888}",
    )
    assert_eq(patch_resp.code, 200)
    assert_true(patch_body.text().contains("\"taskCreated\":true"))
    assert_true(patch_body.text().contains("\"taskId\":888"))

    // Re-saving same summary preserves taskCreated & taskId
    let (sum2_resp, sum2_body) = @http.post(
      "\{base_url}/apps/meeting-room/api/bookings/\{booking_id}/summary",
      summary_payload,
      headers=create_hdrs,
    )
    assert_eq(sum2_resp.code, 200)
    assert_true(sum2_body.text().contains("\"taskCreated\":true"))
    assert_true(sum2_body.text().contains("\"taskId\":888"))

    // Share summary -> notifies organizer (2), attendee (3), and extra user (9)
    shared_notices.clear()
    let (sh_resp, sh_body) = @http.post(
      "\{base_url}/apps/meeting-room/api/bookings/\{booking_id}/summary/share",
      "{\"includeAttendees\":true,\"extraUserIds\":[9]}",
      headers=create_hdrs,
    )
    assert_eq(sh_resp.code, 200)
    assert_true(sh_body.text().contains("\"sentCount\":3"))
    assert_eq(shared_notices.length(), 3)

    // Delete recording -> cascades to linked transcript & removes disk directory
    let (del_resp, _) = @http.request(
      "\{base_url}/apps/meeting-room/api/bookings/\{booking_id}/artifacts/\{rec_id}",
      @http.Delete,
      alice_hdrs,
      "",
    )
    assert_eq(del_resp.code, 200)
    let (ctx_resp, ctx_body) = @http.get(
      "\{base_url}/apps/meeting-room/api/bookings/\{booking_id}/context",
      headers=alice_hdrs,
    )
    assert_eq(ctx_resp.code, 200)
    assert_true(ctx_body.text().contains("\"transcriptionStatus\":\"none\""))
    assert_true(ctx_body.text().contains("\"transcriptText\":\"\""))

    srv.close()
  })
  app.close()
  @fs.rmdir(tmp, recursive=true, allow_missing=true) catch { _ => () }
}

///|
async test "HTTP API integration: display tablet, available rooms ISO, private 403, mp3 upload and path traversal" {
  let (app, tmp) = make_test_app()
  app.set_ffmpeg_available_override(Some(false))
  let srv = @http.Server(@socket.Addr::parse("127.0.0.1:0"), reuse_addr=true)
  let base_url = "http://127.0.0.1:\{srv.addr.port()}"

  @async.with_task_group(group => {
    group.spawn_bg(no_wait=true, () => {
      app.serve(srv)
    })

    let room = app.store.list_rooms()[0]
    let dtok = room.display_token

    // 1. Display GET (unauthenticated)
    let (d_resp, d_body) = @http.get(
      "\{base_url}/apps/meeting-room/api/display/\{dtok}",
    )
    assert_eq(d_resp.code, 200)
    assert_true(d_body.text().contains(room.name))
    assert_true(!d_body.text().contains("displayToken"))

    // 2. Display quick-book 30 min -> 201, second immediate quick-book -> 409 conflict
    let json_hdrs : Map[@http.CaseInsensitiveString, String] = Map([])
    json_hdrs[@http.CaseInsensitiveString("Content-Type")] = "application/json"
    let (qb_resp, qb_body) = @http.post(
      "\{base_url}/apps/meeting-room/api/display/\{dtok}/quick-book",
      "{\"durationMinutes\":30,\"title\":\"临时站会\"}",
      headers=json_hdrs,
    )
    assert_eq(qb_resp.code, 201)
    assert_true(qb_body.text().contains("临时站会"))

    let (qb2_resp, qb2_body) = @http.post(
      "\{base_url}/apps/meeting-room/api/display/\{dtok}/quick-book",
      "{\"durationMinutes\":15}",
      headers=json_hdrs,
    )
    assert_eq(qb2_resp.code, 409)
    assert_true(qb2_body.text().contains("BOOKING_CONFLICT"))

    // Display check-in (already checked in -> idempotent 200) and end-early -> 200
    let (dck_resp, _) = @http.post(
      "\{base_url}/apps/meeting-room/api/display/\{dtok}/checkin",
      "",
    )
    assert_eq(dck_resp.code, 200)
    let (dee_resp, dee_body) = @http.post(
      "\{base_url}/apps/meeting-room/api/display/\{dtok}/end-early",
      "",
    )
    assert_eq(dee_resp.code, 200)
    assert_true(dee_body.text().contains("\"status\":\"ended_early\""))

    // 3. Available rooms with ISO-8601 start & end + floor + minCapacity
    let alice_hdrs : Map[@http.CaseInsensitiveString, String] = Map([])
    alice_hdrs[@http.CaseInsensitiveString("Authorization")] = "Bearer alice_tok"
    alice_hdrs[@http.CaseInsensitiveString("Content-Type")] = "application/json"
    let (av_resp, av_body) = @http.get(
      "\{base_url}/apps/meeting-room/api/bookings/available?start=2027-01-15T14:00:00%2B08:00&end=2027-01-15T15:00:00%2B08:00&minCapacity=10&floor=5F",
      headers=alice_hdrs,
    )
    assert_eq(av_resp.code, 200)
    assert_true(av_body.text().contains("云端 · 501"))
    assert_true(!av_body.text().contains("竹林 · 301"))

    // 4. Private booking created by Alice -> Bob (non-attendee) gets 403 on context/artifacts/audio
    let (slot_s, slot_e) = future_day_slot_ms(3, 15, 60)
    let (p_resp, p_body) = @http.post(
      "\{base_url}/apps/meeting-room/api/bookings",
      "{\"roomId\":1,\"title\":\"私密面谈\",\"startMs\":\{slot_s},\"endMs\":\{slot_e},\"isPrivate\":true}",
      headers=alice_hdrs,
    )
    assert_eq(p_resp.code, 201)
    let p_id = match @json.parse(p_body.text()) {
      Object(m) =>
        match m.get("item") {
          Some(Object(im)) => json_int(im, "id", 0)
          _ => 0
        }
      _ => 0
    }

    // Valid .mp3 upload by Alice
    let bnd = "Mp3UploadBoundary"
    let mp3_body = build_multipart_body(
      bnd,
      [("title", "私密录音"), ("autoTranscribe", "false")],
      Some(("file", "meeting.mp3", "audio/mpeg", @utf8.encode("ID3FAKE_MP3_BYTES"))),
    )
    let up_hdrs : Map[@http.CaseInsensitiveString, String] = Map([])
    up_hdrs[@http.CaseInsensitiveString("Authorization")] = "Bearer alice_tok"
    up_hdrs[@http.CaseInsensitiveString("Content-Type")] = "multipart/form-data; boundary=\{bnd}"
    let (up_resp, up_body) = @http.post(
      "\{base_url}/apps/meeting-room/api/bookings/\{p_id}/recordings/upload",
      mp3_body,
      headers=up_hdrs,
    )
    assert_eq(up_resp.code, 201)
    let up_art_id = match @json.parse(up_body.text()) {
      Object(m) =>
        match m.get("artifact") {
          Some(Object(am)) => json_int(am, "id", 0)
          _ => 0
        }
      _ => 0
    }
    assert_true(up_art_id > 0)

    let bob_hdrs : Map[@http.CaseInsensitiveString, String] = Map([])
    bob_hdrs[@http.CaseInsensitiveString("Authorization")] = "Bearer bob_tok"
    let (c403, _) = @http.get(
      "\{base_url}/apps/meeting-room/api/bookings/\{p_id}/context",
      headers=bob_hdrs,
    )
    assert_eq(c403.code, 403)
    let (a403, _) = @http.get(
      "\{base_url}/apps/meeting-room/api/bookings/\{p_id}/artifacts",
      headers=bob_hdrs,
    )
    assert_eq(a403.code, 403)
    let (au403, _) = @http.get(
      "\{base_url}/apps/meeting-room/api/bookings/\{p_id}/recordings/\{up_art_id}/audio?token=bob_tok",
    )
    assert_eq(au403.code, 403)

    // 5. Path traversal protection -> 400 + Cache-Control: no-store
    let (trav_resp, _) = @http.get(
      "\{base_url}/apps/meeting-room/%2e%2e/%2e%2e/etc/passwd",
    )
    assert_eq(trav_resp.code, 400)
    assert_eq(
      trav_resp.headers
        .get(@http.CaseInsensitiveString("Cache-Control"))
        .unwrap_or(""),
      "no-store",
    )

    srv.close()
  })
  app.close()
  @fs.rmdir(tmp, recursive=true, allow_missing=true) catch { _ => () }
}

///|
async test "MR-P0-1: MediaRecorder 3-chunk continuation stream and standalone WebM merge preserve full 6s duration" {
  let tmp = @fs.tmpdir(prefix="mr-p0-merge-")
  defer (@fs.rmdir(tmp, recursive=true, allow_missing=true) catch { _ => () })
  let ffmpeg = FfmpegProbeState::new()
  assert_true(ffmpeg.is_available())

  // 1. Generate a real 6-second WebM/Opus stream and slice raw bytes into 3 MediaRecorder-like chunks
  let full_webm = "\{tmp}/full_6s.webm"
  let (gen_code, _, _) = @process.collect_output(
    "ffmpeg",
    [
      "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-c:a",
      "libopus", "-b:a", "32k", full_webm,
    ],
  )
  assert_eq(gen_code, 0)
  let raw_bytes = @fs.read_file(full_webm).binary()
  let total_len = raw_bytes.length()
  assert_true(total_len > 3000)

  let cut1 = total_len / 3
  let cut2 = total_len * 2 / 3
  let c1 = raw_bytes[:cut1].to_owned()
  let c2 = raw_bytes[cut1:cut2].to_owned()
  let c3 = raw_bytes[cut2:].to_owned()

  let _ = save_chunk_file(tmp, 10, 101, 1, c1)
  let _ = save_chunk_file(tmp, 10, 101, 2, c2)
  let _ = save_chunk_file(tmp, 10, 101, 3, c3)

  let dir1 = artifact_recording_dir(tmp, 10, 101)
  assert_true(has_webm_ebml_header("\{dir1}/chunk_0001.webm"))
  assert_true(!has_webm_ebml_header("\{dir1}/chunk_0002.webm"))
  assert_true(!has_webm_ebml_header("\{dir1}/chunk_0003.webm"))

  let merged_cont = merge_recording_chunks(
    ffmpeg,
    tmp,
    10,
    101,
    ["chunk_0001.webm", "chunk_0002.webm", "chunk_0003.webm"],
  )
  assert_true(merged_cont.merged)
  assert_eq(merged_cont.filename, Some("merged.webm"))
  let dur_cont = probe_audio_duration_exact(ffmpeg, "\{dir1}/merged.webm")
  // Must keep full ~6.0s duration (never silently truncated to ~2s!)
  assert_true(dur_cont >= 5.7 && dur_cont <= 6.3)

  // 2. Also verify 3 independent standalone WebM clips (2s each, all have EBML headers) merge to ~6.0s via Method 1 (-xerror)
  let dir2 = ensure_artifact_recording_dir(tmp, 10, 102)
  for idx in 1..<=3 {
    let fname = chunk_filename(idx)
    let (sc, _, _) = @process.collect_output(
      "ffmpeg",
      [
        "-y", "-f", "lavfi", "-i", "sine=frequency=520:duration=2", "-c:a",
        "libopus", "-b:a", "32k", "\{dir2}/\{fname}",
      ],
    )
    assert_eq(sc, 0)
    assert_true(has_webm_ebml_header("\{dir2}/\{fname}"))
  }
  let merged_indep = merge_recording_chunks(
    ffmpeg,
    tmp,
    10,
    102,
    ["chunk_0001.webm", "chunk_0002.webm", "chunk_0003.webm"],
  )
  assert_true(merged_indep.merged)
  assert_eq(merged_indep.filename, Some("merged.webm"))
  let dur_indep = probe_audio_duration_exact(ffmpeg, "\{dir2}/merged.webm")
  assert_true(dur_indep >= 5.7 && dur_indep <= 6.3)
}

///|
async test "MR-P1-1 and MR-P2-1: private booking detail returns 403 and autoTranscribe=false is never auto-recovered" {
  let (app, tmp) = make_test_app()
  app.set_ffmpeg_available_override(Some(false))
  app.set_transcriber_hook(Some(fn(req) { "ok:\{req.filename}" }))
  let srv = @http.Server(@socket.Addr::parse("127.0.0.1:0"), reuse_addr=true)
  let base_url = "http://127.0.0.1:\{srv.addr.port()}"

  @async.with_task_group(group => {
    group.spawn_bg(no_wait=true, () => {
      app.serve(srv)
    })

    let alice_hdrs : Map[@http.CaseInsensitiveString, String] = Map([])
    alice_hdrs[@http.CaseInsensitiveString("Authorization")] = "Bearer alice_tok"
    alice_hdrs[@http.CaseInsensitiveString("Content-Type")] = "application/json"

    let bob_hdrs : Map[@http.CaseInsensitiveString, String] = Map([])
    bob_hdrs[@http.CaseInsensitiveString("Authorization")] = "Bearer bob_tok"

    let admin_hdrs : Map[@http.CaseInsensitiveString, String] = Map([])
    admin_hdrs[@http.CaseInsensitiveString("Authorization")] = "Bearer admin_tok"

    // 1. MR-P1-1: Alice creates a private booking with withVideo=true
    let (slot_s, slot_e) = future_day_slot_ms(4, 10, 60)
    let (p_resp, p_body) = @http.post(
      "\{base_url}/apps/meeting-room/api/bookings",
      "{\"roomId\":1,\"title\":\"高管薪酬讨论\",\"startMs\":\{slot_s},\"endMs\":\{slot_e},\"isPrivate\":true,\"withVideo\":true}",
      headers=alice_hdrs,
    )
    assert_eq(p_resp.code, 201)
    let p_id = match @json.parse(p_body.text()) {
      Object(m) =>
        match m.get("item") {
          Some(Object(im)) => json_int(im, "id", 0)
          _ => 0
        }
      _ => 0
    }
    assert_true(p_id > 0)

    // Non-participant Bob calling GET /api/bookings/:id MUST receive 403 FORBIDDEN and leak zero fields
    let (bob_get, bob_body) = @http.get(
      "\{base_url}/apps/meeting-room/api/bookings/\{p_id}",
      headers=bob_hdrs,
    )
    assert_eq(bob_get.code, 403)
    let bob_txt = bob_body.text()
    assert_true(bob_txt.contains("FORBIDDEN"))
    assert_true(!bob_txt.contains("organizerId"))
    assert_true(!bob_txt.contains("organizerName"))
    assert_true(!bob_txt.contains("withVideo"))

    // Organizer Alice and Admin still receive 200 with full detail
    let (alice_get, alice_body) = @http.get(
      "\{base_url}/apps/meeting-room/api/bookings/\{p_id}",
      headers=alice_hdrs,
    )
    assert_eq(alice_get.code, 200)
    assert_true(alice_body.text().contains("高管薪酬讨论"))

    let (admin_get, admin_body) = @http.get(
      "\{base_url}/apps/meeting-room/api/bookings/\{p_id}",
      headers=admin_hdrs,
    )
    assert_eq(admin_get.code, 200)
    assert_true(admin_body.text().contains("高管薪酬讨论"))

    // 2. MR-P2-1: Upload with autoTranscribe=false AND finish with autoTranscribe=false
    let bnd = "AutoTranscribeFalseBoundary"
    let mp_hdrs : Map[@http.CaseInsensitiveString, String] = Map([])
    mp_hdrs[@http.CaseInsensitiveString("Authorization")] = "Bearer alice_tok"
    mp_hdrs[@http.CaseInsensitiveString("Content-Type")] = "multipart/form-data; boundary=\{bnd}"

    let up_body = build_multipart_body(
      bnd,
      [("title", "不自动转写上传"), ("autoTranscribe", "false")],
      Some(("file", "manual.mp3", "audio/mpeg", @utf8.encode("ID3_MANUAL_MP3"))),
    )
    let (up_resp, up_res_body) = @http.post(
      "\{base_url}/apps/meeting-room/api/bookings/\{p_id}/recordings/upload",
      up_body,
      headers=mp_hdrs,
    )
    assert_eq(up_resp.code, 201)
    let up_txt = up_res_body.text()
    assert_true(up_txt.contains("\"autoTranscribe\":false"))
    let up_id = match @json.parse(up_txt) {
      Object(m) =>
        match m.get("artifact") {
          Some(Object(am)) => json_int(am, "id", 0)
          _ => 0
        }
      _ => 0
    }

    // Recording start -> chunk -> finish with autoTranscribe: false
    let (st_resp, st_body) = @http.post(
      "\{base_url}/apps/meeting-room/api/bookings/\{p_id}/recordings/start",
      "{\"title\":\"不自动转写录制\"}",
      headers=alice_hdrs,
    )
    assert_eq(st_resp.code, 201)
    let fin_id = match @json.parse(st_body.text()) {
      Object(m) =>
        match m.get("artifact") {
          Some(Object(am)) => json_int(am, "id", 0)
          _ => 0
        }
      _ => 0
    }
    let ck_body = build_multipart_body(
      bnd,
      [("seq", "1")],
      Some(("chunk", "c1.webm", "audio/webm", @utf8.encode("WEBM_CHUNK_1"))),
    )
    let (ck_resp, _) = @http.post(
      "\{base_url}/apps/meeting-room/api/bookings/\{p_id}/recordings/\{fin_id}/chunks",
      ck_body,
      headers=mp_hdrs,
    )
    assert_eq(ck_resp.code, 200)
    let (fin_resp, fin_res_body) = @http.post(
      "\{base_url}/apps/meeting-room/api/bookings/\{p_id}/recordings/\{fin_id}/finish",
      "{\"durationSec\":10,\"autoTranscribe\":false}",
      headers=alice_hdrs,
    )
    assert_eq(fin_resp.code, 200)
    assert_true(fin_res_body.text().contains("\"autoTranscribe\":false"))

    // Also create a legacy uploaded recording (no autoTranscribe key in meta) -> SHOULD be recovered
    let legacy_rec = app.store.create_artifact(
      p_id,
      "recording",
      status="uploaded",
      created_by=2,
    )

    // Run scheduler recovery -> must strictly skip up_id & fin_id, but enqueue legacy_rec
    let sched_res = app.run_booking_scheduler()
    assert_true(!sched_res.queued_transcription_ids.contains(up_id))
    assert_true(!sched_res.queued_transcription_ids.contains(fin_id))
    assert_true(sched_res.queued_transcription_ids.contains(legacy_rec.id))

    // Wait briefly for background worker and confirm up_id & fin_id stayed untouched ("uploaded")
    @async.sleep(250)
    assert_eq(app.store.get_artifact_by_id(up_id).unwrap().status, "uploaded")
    assert_eq(app.store.get_artifact_by_id(fin_id).unwrap().status, "uploaded")

    // Manual POST /transcribe still transcribes up_id on demand
    let (tr_resp, tr_body) = @http.post(
      "\{base_url}/apps/meeting-room/api/bookings/\{p_id}/transcribe",
      "{\"artifactId\":\{up_id},\"waitSeconds\":5}",
      headers=alice_hdrs,
    )
    assert_eq(tr_resp.code, 200)
    assert_true(tr_body.text().contains("ok:audio.mp3"))
    assert_eq(app.store.get_artifact_by_id(up_id).unwrap().status, "ready")

    srv.close()
  })
  app.close()
  @fs.rmdir(tmp, recursive=true, allow_missing=true) catch { _ => () }
}
