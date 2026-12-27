///|
/// Markdown bot notification builders and senders matching src/lib/notify.ts 100%.

///|
pub fn build_detail_card(
  booking_id : Int32,
  label~ : String = "查看预约详情",
) -> String {
  let query = "{\"id\":\{booking_id}}"
  "> <div class=\"open-micro-app\" data-app-id=\"meeting-room\" data-app-key=\"detail\" data-app-query='\{query}'>\{label}</div>"
}

///|
fn format_slot(start_ms : Int64, end_ms : Int64, default_tz : String) -> String {
  "\{format_local_date(start_ms, default_tz~)} \{format_local_time(start_ms, default_tz~)}–\{format_local_time(end_ms, default_tz~)}"
}

///|
fn format_room_label(name : String, floor : String) -> String {
  if name == "" {
    "会议室"
  } else if floor != "" {
    "\{name}（\{floor}）"
  } else {
    name
  }
}

///|
async fn AppState::send_to_users(
  self : AppState,
  user_ids : Array[Int32],
  text : String,
  operator_token : String?,
) -> Int32 {
  let unique : Array[Int32] = []
  for id in user_ids {
    if id > 0 && !unique.contains(id) {
      unique.push(id)
    }
  }
  let mut sent : Int32 = 0
  for uid in unique {
    if self.notify_user(uid, text, operator_token~) {
      sent += 1
    }
  }
  sent
}

///|
pub async fn AppState::notify_booking_created(
  self : AppState,
  bookings : Array[BookingRow],
  room : RoomRow,
  actor : AuthUser,
  operator_token : String?,
) -> Int32 {
  if bookings.is_empty() {
    return 0
  }
  let first = bookings[0]
  let recipients : Array[Int32] = []
  for uid in first.attendee_ids {
    if uid > 0 && !recipients.contains(uid) {
      recipients.push(uid)
    }
  }
  if first.source == "ai" {
    if first.organizer_id > 0 && !recipients.contains(first.organizer_id) {
      recipients.push(first.organizer_id)
    }
  } else {
    let filtered : Array[Int32] = []
    for uid in recipients {
      if uid != actor.userid {
        filtered.push(uid)
      }
    }
    recipients.clear()
    for uid in filtered {
      recipients.push(uid)
    }
  }
  if recipients.is_empty() {
    return 0
  }

  let repeat_suffix = if bookings.length() > 1 {
    "\n- **重复场次**：共 \{bookings.length()} 场"
  } else {
    ""
  }
  let video_line = if first.with_video {
    let v = if first.meeting_url != "" {
      first.meeting_url
    } else {
      "已开启混合视频会议"
    }
    "\n- **视频会议**：\{v}"
  } else {
    ""
  }
  let org_name = if first.organizer_name != "" {
    first.organizer_name
  } else {
    actor.nickname
  }
  let text = "### 📅 会议室预订通知\n" +
    "- **主题**：\{first.title}\n" +
    "- **会议室**：\{format_room_label(room.name, room.floor)}\n" +
    "- **时间**：\{format_slot(first.start_ms, first.end_ms, self.config.tz)}\n" +
    "- **发起人**：\{org_name}" +
    repeat_suffix +
    video_line +
    "\n\n" +
    build_detail_card(first.id)
  self.send_to_users(recipients, text, operator_token)
}

///|
pub async fn AppState::notify_booking_updated(
  self : AppState,
  booking : BookingRow,
  room : RoomRow,
  actor : AuthUser,
  previous_attendee_ids : Array[Int32],
  operator_token : String?,
) -> Int32 {
  let recipients : Array[Int32] = []
  for uid in booking.attendee_ids {
    if uid > 0 && uid != actor.userid && !recipients.contains(uid) {
      recipients.push(uid)
    }
  }
  for uid in previous_attendee_ids {
    if uid > 0 && uid != actor.userid && !recipients.contains(uid) {
      recipients.push(uid)
    }
  }
  if booking.organizer_id > 0 &&
    booking.organizer_id != actor.userid &&
    !recipients.contains(booking.organizer_id) {
    recipients.push(booking.organizer_id)
  }
  if recipients.is_empty() {
    return 0
  }
  let text = "### ✏️ 会议室预约已变更\n" +
    "- **主题**：\{booking.title}\n" +
    "- **会议室**：\{format_room_label(room.name, room.floor)}\n" +
    "- **最新时间**：\{format_slot(booking.start_ms, booking.end_ms, self.config.tz)}\n" +
    "- **变更人**：\{actor.nickname}\n\n" +
    build_detail_card(booking.id)
  self.send_to_users(recipients, text, operator_token)
}

///|
pub async fn AppState::notify_booking_cancelled(
  self : AppState,
  booking : BookingRow,
  cancelled_count : Int,
  room : RoomRow?,
  actor : AuthUser,
  operator_token : String?,
) -> Int32 {
  let recipients : Array[Int32] = []
  for uid in booking.attendee_ids {
    if uid > 0 && uid != actor.userid && !recipients.contains(uid) {
      recipients.push(uid)
    }
  }
  if booking.organizer_id > 0 &&
    booking.organizer_id != actor.userid &&
    !recipients.contains(booking.organizer_id) {
    recipients.push(booking.organizer_id)
  }
  if recipients.is_empty() {
    return 0
  }
  let (rname, rfloor) = match room {
    Some(r) => (r.name, r.floor)
    None =>
      (booking.room_name.unwrap_or(""), booking.room_floor.unwrap_or(""))
  }
  let scope_line = if cancelled_count > 1 {
    "\n- **取消范围**：本次及后续共 \{cancelled_count} 场"
  } else {
    ""
  }
  let text = "### ❌ 会议室预约已取消\n" +
    "- **主题**：\{booking.title}\n" +
    "- **会议室**：\{format_room_label(rname, rfloor)}\n" +
    "- **原定时间**：\{format_slot(booking.start_ms, booking.end_ms, self.config.tz)}\n" +
    "- **操作人**：\{actor.nickname}" +
    scope_line +
    "\n\n" +
    build_detail_card(booking.id, label="查看记录")
  self.send_to_users(recipients, text, operator_token)
}

///|
pub async fn AppState::notify_booking_reminder(
  self : AppState,
  booking : BookingRow,
) -> Int32 {
  let recipients : Array[Int32] = []
  if booking.organizer_id > 0 {
    recipients.push(booking.organizer_id)
  }
  for uid in booking.attendee_ids {
    if uid > 0 && !recipients.contains(uid) {
      recipients.push(uid)
    }
  }
  if recipients.is_empty() {
    return 0
  }
  let video_line = if booking.with_video {
    let v = if booking.meeting_url != "" {
      booking.meeting_url
    } else {
      "已开启混合视频会议"
    }
    "\n- **视频会议**：\{v}"
  } else {
    ""
  }
  let text = "### ⏰ 会议即将开始（约 \{booking.remind_minutes} 分钟后）\n" +
    "- **主题**：\{booking.title}\n" +
    "- **会议室**：\{format_room_label(booking.room_name.unwrap_or("会议室"), booking.room_floor.unwrap_or(""))}\n" +
    "- **时间**：\{format_slot(booking.start_ms, booking.end_ms, self.config.tz)}" +
    video_line +
    "\n\n" +
    build_detail_card(booking.id)
  self.send_to_users(recipients, text, None)
}

///|
pub async fn AppState::notify_booking_auto_released(
  self : AppState,
  booking : BookingRow,
  auto_release_minutes : Int32,
) -> Int32 {
  if booking.organizer_id <= 0 {
    return 0
  }
  let text = "### 🔓 会议室已超时自动释放\n" +
    "- **主题**：\{booking.title}\n" +
    "- **会议室**：\{format_room_label(booking.room_name.unwrap_or("会议室"), booking.room_floor.unwrap_or(""))}\n" +
    "- **原定时间**：\{format_slot(booking.start_ms, booking.end_ms, self.config.tz)}\n" +
    "- **原因**：开会超过 \{auto_release_minutes} 分钟未签到，系统已释放该会议室供他人预订\n\n" +
    build_detail_card(booking.id, label="查看详情")
  self.send_to_users([booking.organizer_id], text, None)
}

///|
pub async fn AppState::notify_transcription_ready(
  self : AppState,
  booking : BookingRow,
  recipient_user_id : Int32,
  recording_title : String,
  transcript_preview : String,
  operator_token : String?,
) -> Int32 {
  if recipient_user_id <= 0 {
    return 0
  }
  let preview = clip_chars(transcript_preview.trim().to_owned(), 120)
  let buf = StringBuilder()
  buf.write_string("### 🎙️ 会议录音转写已完成\n")
  buf.write_string("- **会议主题**：\{booking.title}\n")
  buf.write_string(
    "- **会议室**：\{format_room_label(booking.room_name.unwrap_or(""), booking.room_floor.unwrap_or(""))}\n",
  )
  buf.write_string(
    "- **时间**：\{format_slot(booking.start_ms, booking.end_ms, self.config.tz)}",
  )
  if recording_title != "" {
    buf.write_string("\n- **录音名称**：\{recording_title}")
  }
  if preview != "" {
    let suffix = if preview.length() >= 120 { "…" } else { "" }
    buf.write_string("\n- **转写摘要**：\{preview}\{suffix}")
  }
  buf.write_string("\n\n")
  buf.write_string(build_detail_card(booking.id, label="查看转写与纪要"))
  self.send_to_users([recipient_user_id], buf.to_string(), operator_token)
}

///|
pub async fn AppState::notify_meeting_summary_shared(
  self : AppState,
  booking : BookingRow,
  summary_md : String,
  decisions : Array[String],
  open_questions : Array[String],
  action_items : Array[ActionItem],
  recipients : Array[Int32],
  operator_token : String?,
) -> Int32 {
  if recipients.is_empty() {
    return 0
  }
  let buf = StringBuilder()
  buf.write_string("### 📝 会议纪要：\{booking.title}\n")
  buf.write_string(
    "- **会议室**：\{format_room_label(booking.room_name.unwrap_or(""), booking.room_floor.unwrap_or(""))}\n",
  )
  buf.write_string(
    "- **时间**：\{format_slot(booking.start_ms, booking.end_ms, self.config.tz)}",
  )

  let body_md = summary_md.trim().to_owned()
  if body_md != "" {
    let trimmed = if body_md.length() > 3000 {
      clip_chars(body_md, 3000) + "\n…"
    } else {
      body_md
    }
    buf.write_string("\n\n")
    buf.write_string(trimmed)
  }

  if !decisions.is_empty() {
    buf.write_string("\n\n#### 关键结论")
    for d in decisions {
      buf.write_string("\n- \{d}")
    }
  }

  if !action_items.is_empty() {
    buf.write_string("\n\n#### 待办行动项")
    for item in action_items {
      let parts : Array[String] = []
      if item.owner_name is Some(oname) && oname != "" {
        parts.push("负责人：\{oname}")
      }
      if item.due_date is Some(dd) && dd != "" {
        parts.push("截止：\{dd}")
      }
      let suffix = if parts.is_empty() {
        ""
      } else {
        let joined = StringBuilder()
        for i, p in parts {
          if i > 0 {
            joined.write_string("，")
          }
          joined.write_string(p)
        }
        "（\{joined.to_string()}）"
      }
      buf.write_string("\n- \{item.title}\{suffix}")
    }
  }

  if !open_questions.is_empty() {
    buf.write_string("\n\n#### 待确认问题")
    for q in open_questions {
      buf.write_string("\n- \{q}")
    }
  }

  buf.write_string("\n\n")
  buf.write_string(build_detail_card(booking.id, label="查看会议纪要"))
  self.send_to_users(recipients, buf.to_string(), operator_token)
}
