///|
/// Time and timezone utilities matching src/lib/time.ts 100%.
/// All timestamps in SQLite are UTC milliseconds (Int64).
/// `tz_offset` follows JS `Date.getTimezoneOffset()` convention (UTC - local in minutes; Beijing = -480).

///|
pub const DEFAULT_TZ_OFFSET_MINUTES : Int32 = -480

///|
pub(all) struct LocalDateParts {
  year : Int32
  month : Int32
  day : Int32
  hour : Int32
  minute : Int32
  day_of_week : Int32 // 0 = Sun .. 6 = Sat
}

///|
pub fn default_offset_for_tz(tz_raw : String) -> Int32 {
  let tz = tz_raw.trim().to_owned()
  if tz == "" ||
    tz == "PRC" ||
    tz == "CST" ||
    tz == "Asia/Shanghai" ||
    tz == "Asia/Chongqing" ||
    tz == "Asia/Hong_Kong" ||
    tz == "Asia/Taipei" ||
    tz == "Asia/Singapore" ||
    tz == "Asia/Kuala_Lumpur" ||
    tz == "Asia/Manila" {
    return -480
  }
  if tz == "UTC" || tz == "GMT" || tz == "Etc/UTC" || tz == "Etc/GMT" || tz == "Europe/London" {
    return 0
  }
  if tz == "Asia/Tokyo" || tz == "Asia/Seoul" {
    return -540
  }
  if tz == "Asia/Bangkok" || tz == "Asia/Jakarta" || tz == "Asia/Ho_Chi_Minh" {
    return -420
  }
  if tz == "Asia/Kolkata" {
    return -330
  }
  if tz == "Asia/Dubai" {
    return -240
  }
  if tz == "Europe/Berlin" || tz == "Europe/Paris" || tz == "Europe/Madrid" || tz == "Europe/Rome" {
    return -60
  }
  if tz == "Europe/Moscow" {
    return -180
  }
  if tz == "America/New_York" || tz == "America/Toronto" {
    return 300
  }
  if tz == "America/Chicago" {
    return 360
  }
  if tz == "America/Denver" {
    return 420
  }
  if tz == "America/Los_Angeles" || tz == "America/Vancouver" {
    return 480
  }
  if tz == "Australia/Sydney" {
    return -600
  }
  // Support explicit UTC+8 / UTC-5 / +08:00 / -05:00
  let upper = tz.to_upper()
  let mut rest = upper
  if rest.has_prefix("UTC") || rest.has_prefix("GMT") {
    rest = rest[3:].to_owned()
  }
  if rest.length() >= 2 && (rest[0] == '+' || rest[0] == '-') {
    let sign : Int32 = if rest[0] == '+' { -1 } else { 1 }
    let body = rest[1:].to_owned()
    match body.find(":") {
      Some(colon) => {
        let h = @string.parse_int(body[:colon].to_owned()) catch {
          _ => return DEFAULT_TZ_OFFSET_MINUTES
        }
        let m = @string.parse_int(body[colon + 1:].to_owned()) catch {
          _ => return DEFAULT_TZ_OFFSET_MINUTES
        }
        return sign * (h * 60 + m)
      }
      None => {
        let h = @string.parse_int(body) catch {
          _ => return DEFAULT_TZ_OFFSET_MINUTES
        }
        return sign * h * 60
      }
    }
  }
  DEFAULT_TZ_OFFSET_MINUTES
}

///|
pub fn resolve_offset_minutes(
  tz_offset : Int32?,
  default_tz~ : String = "Asia/Shanghai",
) -> Int32 {
  match tz_offset {
    Some(v) =>
      if v < -840 {
        -840
      } else if v > 840 {
        840
      } else {
        v
      }
    None => default_offset_for_tz(default_tz)
  }
}

///|
pub fn get_local_date_parts(
  ms : Int64,
  tz_offset~ : Int32? = None,
  default_tz~ : String = "Asia/Shanghai",
) -> LocalDateParts {
  let offset_min = resolve_offset_minutes(tz_offset, default_tz~)
  let shifted = ms - offset_min.to_int64() * 60_000L
  let dt = @plugin_kit.unix_ms_to_datetime(shifted)
  {
    year: dt.year,
    month: dt.month,
    day: dt.day,
    hour: dt.hour,
    minute: dt.minute,
    day_of_week: dt.weekday,
  }
}

///|
fn pad2(n : Int32) -> String {
  if n < 10 {
    "0\{n}"
  } else {
    n.to_string()
  }
}

///|
fn pad4(n : Int32) -> String {
  let s = n.to_string()
  if s.length() >= 4 {
    s
  } else {
    let buf = StringBuilder()
    for _ in 0..<(4 - s.length()) {
      buf.write_char('0')
    }
    buf.write_string(s)
    buf.to_string()
  }
}

///|
pub fn format_local_date(
  ms : Int64,
  tz_offset~ : Int32? = None,
  default_tz~ : String = "Asia/Shanghai",
) -> String {
  let p = get_local_date_parts(ms, tz_offset~, default_tz~)
  "\{pad4(p.year)}-\{pad2(p.month)}-\{pad2(p.day)}"
}

///|
pub fn format_local_time(
  ms : Int64,
  tz_offset~ : Int32? = None,
  default_tz~ : String = "Asia/Shanghai",
) -> String {
  let p = get_local_date_parts(ms, tz_offset~, default_tz~)
  "\{pad2(p.hour)}:\{pad2(p.minute)}"
}

///|
pub fn format_local_datetime(
  ms : Int64,
  tz_offset~ : Int32? = None,
  default_tz~ : String = "Asia/Shanghai",
) -> String {
  "\{format_local_date(ms, tz_offset~, default_tz~)} \{format_local_time(ms, tz_offset~, default_tz~)}"
}

///|
fn is_all_digits(s : String) -> Bool {
  if s == "" {
    return false
  }
  for ch in s {
    if ch < '0' || ch > '9' {
      return false
    }
  }
  true
}

///|
/// Parse YYYY-MM-DD into `[dayStartMs, dayEndMs)` UTC milliseconds.
pub fn day_range_ms(
  date_str : String,
  tz_offset~ : Int32? = None,
  default_tz~ : String = "Asia/Shanghai",
) -> (Int64, Int64)? {
  let trimmed = date_str.trim().to_owned()
  if trimmed.length() != 10 || trimmed[4] != '-' || trimmed[7] != '-' {
    return None
  }
  let y_s = trimmed[:4].to_owned()
  let m_s = trimmed[5:7].to_owned()
  let d_s = trimmed[8:10].to_owned()
  if !is_all_digits(y_s) || !is_all_digits(m_s) || !is_all_digits(d_s) {
    return None
  }
  let year = @string.parse_int(y_s) catch { _ => return None }
  let month = @string.parse_int(m_s) catch { _ => return None }
  let day = @string.parse_int(d_s) catch { _ => return None }
  if month < 1 || month > 12 || day < 1 || day > 31 {
    return None
  }
  let probe_utc = @plugin_kit.datetime_to_unix_ms(year, month, day)
  let check = @plugin_kit.unix_ms_to_datetime(probe_utc)
  if check.year != year || check.month != month || check.day != day {
    return None
  }
  let offset_min = resolve_offset_minutes(tz_offset, default_tz~)
  let start_ms = probe_utc + offset_min.to_int64() * 60_000L
  Some((start_ms, start_ms + 86_400_000L))
}

///|
pub fn today_range_ms(
  now_ms : Int64,
  tz_offset~ : Int32? = None,
  default_tz~ : String = "Asia/Shanghai",
) -> (Int64, Int64) {
  let d = format_local_date(now_ms, tz_offset~, default_tz~)
  day_range_ms(d, tz_offset~, default_tz~).unwrap_or((now_ms, now_ms + 86_400_000L))
}

///|
/// Parse millisecond integer string or ISO-8601 string (including timezone offsets).
pub fn parse_timestamp_str(raw : String) -> Int64? {
  let trimmed = raw.trim().to_owned()
  if trimmed == "" {
    return None
  }
  if is_all_digits(trimmed) {
    let n = @string.parse_int64(trimmed) catch { _ => return None }
    return if n > 0L { Some(n) } else { None }
  }
  @plugin_kit.parse_iso_to_ms(trimmed)
}

///|
pub fn parse_timestamp_json(val : Json?) -> Int64? {
  match val {
    None | Some(Null) => None
    Some(Number(n, ..)) => {
      let i = n.to_int64()
      if i > 0L { Some(i) } else { None }
    }
    Some(String(s)) => parse_timestamp_str(s)
    _ => None
  }
}

///|
/// Parse HH:MM (allows 00:00..24:00), returning minutes since 00:00.
pub fn parse_hhmm(hhmm : String) -> Int32? {
  let trimmed = hhmm.trim().to_owned()
  if trimmed.length() != 5 || trimmed[2] != ':' {
    return None
  }
  let h_s = trimmed[:2].to_owned()
  let m_s = trimmed[3:5].to_owned()
  if !is_all_digits(h_s) || !is_all_digits(m_s) {
    return None
  }
  let h = @string.parse_int(h_s) catch { _ => return None }
  let min = @string.parse_int(m_s) catch { _ => return None }
  if h == 24 && min == 0 {
    return Some(1440)
  }
  if h < 0 || h > 23 || min < 0 || min > 59 {
    return None
  }
  Some(h * 60 + min)
}

///|
/// Check whether `[start_ms, end_ms]` falls inside the room's daily open hours `[open_start, open_end]`.
pub fn is_within_open_hours(
  start_ms : Int64,
  end_ms : Int64,
  open_start : String,
  open_end : String,
  tz_offset~ : Int32? = None,
  default_tz~ : String = "Asia/Shanghai",
) -> Bool {
  let open_start_min = match parse_hhmm(open_start) {
    Some(v) => v
    None => return true
  }
  let open_end_min = match parse_hhmm(open_end) {
    Some(v) => v
    None => return true
  }
  if open_start_min == 0 && open_end_min >= 1439 {
    return true
  }

  let s = get_local_date_parts(start_ms, tz_offset~, default_tz~)
  let e = get_local_date_parts(end_ms, tz_offset~, default_tz~)
  let start_date = "\{pad4(s.year)}-\{pad2(s.month)}-\{pad2(s.day)}"
  let end_date = "\{pad4(e.year)}-\{pad2(e.month)}-\{pad2(e.day)}"
  let start_min = s.hour * 60 + s.minute

  let mut end_min = e.hour * 60 + e.minute
  if end_date != start_date {
    if e.hour == 0 && e.minute == 0 && end_ms - start_ms <= 86_400_000L {
      end_min = 1440
    } else {
      return false
    }
  }
  start_min >= open_start_min && end_min <= open_end_min
}
