///|
/// Periodic booking scheduler (runs every 60s):
/// 1. Pre-meeting reminders (`reminded_at` atomic guard)
/// 2. Auto-release for un-checked-in meetings when `auto_release_enabled == true`
/// 3. Stuck transcription self-healing

///|
pub async fn AppState::run_booking_scheduler(
  self : AppState,
  now_ms? : Int64,
) -> SchedulerResult {
  let now = now_ms.unwrap_or(@plugin_kit.now_ms())
  let reminded_ids : Array[Int32] = []
  let auto_released_ids : Array[Int32] = []

  // 1. Pre-meeting reminders
  let due_reminders = self.store.find_due_reminders(now) catch { _ => [] }
  for row in due_reminders {
    let marked = self.store.mark_booking_reminded(row.id, now) catch {
      _ => false
    }
    if !marked {
      continue
    }
    reminded_ids.push(row.id)
    let _ = self.notify_booking_reminder(row)
  }

  // 2. Auto-release un-checked-in bookings (only when enabled)
  let settings = self.store.get_global_settings() catch {
    _ => GlobalSettings::default()
  }
  if settings.auto_release_enabled {
    let grace_ms = settings.auto_release_minutes.to_int64() * 60_000L
    let due_releases = self.store.find_due_auto_releases(now, grace_ms) catch {
      _ => []
    }
    for row in due_releases {
      let released = self.store.mark_booking_auto_released(row.id, now) catch {
        _ => false
      }
      if !released {
        continue
      }
      auto_released_ids.push(row.id)
      let _ = self.notify_booking_auto_released(
        row,
        settings.auto_release_minutes,
      )
    }
  }

  // 3. Recover pending/stuck transcriptions
  let (_, queued_ids) = self.recover_stuck_transcriptions(now)

  {
    reminded: reminded_ids.length(),
    auto_released: auto_released_ids.length(),
    reminded_ids,
    auto_released_ids,
    recovered_transcriptions: queued_ids.length(),
    queued_transcription_ids: queued_ids,
  }
}
