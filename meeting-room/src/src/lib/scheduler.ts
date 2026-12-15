import { getDb } from '#/lib/db'
import {
  notifyBookingAutoReleased,
  notifyBookingReminder,
} from '#/lib/notify'
import { getGlobalSettings } from '#/lib/repo/settings'
import { recoverStuckTranscriptions } from '#/lib/transcriber'

interface DueReminderRow {
  id: number
  title: string
  start_ms: number
  end_ms: number
  remind_minutes: number
  organizer_id: number
  attendee_ids: string
  with_video: number
  meeting_url: string
  room_name: string | null
  room_floor: string | null
}

interface DueReleaseRow {
  id: number
  title: string
  start_ms: number
  end_ms: number
  organizer_id: number
  room_name: string | null
  room_floor: string | null
}

function parseIds(raw: string): Array<number> {
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n > 0)
    }
  } catch {
    /* ignore */
  }
  return []
}

export interface SchedulerResult {
  reminded: number
  autoReleased: number
  remindedIds: Array<number>
  autoReleasedIds: Array<number>
  recoveredTranscriptions: number
  queuedTranscriptionIds: Array<number>
}

/**
 * 每分钟扫描一次：
 * 1. 会前提醒：start_ms > nowMs 且 start_ms - remind_minutes * 60000 <= nowMs 且 reminded_at IS NULL，
 *    原子写入 reminded_at 后异步推送提醒卡片给发起人与参会人。
 * 2. 防占坑自动释放：仅当 sys_settings.auto_release_enabled === true 时，
 *    将 start_ms + auto_release_minutes * 60000 <= nowMs 且 end_ms > nowMs 且 checked_in_at IS NULL 的
 *    confirmed 预约置为 auto_released 并通知发起人。
 */
export async function runBookingScheduler(
  nowMs: number = Date.now(),
): Promise<SchedulerResult> {
  const db = getDb()
  const remindedIds: Array<number> = []
  const autoReleasedIds: Array<number> = []

  // ---- 1. 会前提醒 ----
  const dueReminders = db
    .prepare(
      `
      SELECT b.id, b.title, b.start_ms, b.end_ms, b.remind_minutes,
             b.organizer_id, b.attendee_ids, b.with_video, b.meeting_url,
             r.name AS room_name, r.floor AS room_floor
      FROM bookings b
      LEFT JOIN rooms r ON r.id = b.room_id
      WHERE b.status = 'confirmed'
        AND b.remind_minutes > 0
        AND b.reminded_at IS NULL
        AND b.start_ms > ?
        AND (b.start_ms - b.remind_minutes * 60000) <= ?
      ORDER BY b.start_ms ASC
    `,
    )
    .all(nowMs, nowMs) as Array<DueReminderRow>

  const markRemindedStmt = db.prepare(
    `UPDATE bookings SET reminded_at = ?, updated_at = ? WHERE id = ? AND reminded_at IS NULL AND status = 'confirmed'`,
  )

  for (const row of dueReminders) {
    const res = markRemindedStmt.run(nowMs, nowMs, row.id)
    if (res.changes !== 1) continue
    remindedIds.push(row.id)
    await notifyBookingReminder({
      bookingId: row.id,
      title: row.title,
      roomName: row.room_name || '会议室',
      roomFloor: row.room_floor || undefined,
      startMs: row.start_ms,
      endMs: row.end_ms,
      remindMinutes: row.remind_minutes,
      organizerId: row.organizer_id,
      attendeeIds: parseIds(row.attendee_ids),
      withVideo: row.with_video === 1,
      meetingUrl: row.meeting_url,
    }).catch((e) => {
      console.error('[meeting-room] reminder notify error:', (e as Error).message)
    })
  }

  // ---- 2. 防占坑自动释放 ----
  const settings = getGlobalSettings()
  if (settings.autoReleaseEnabled) {
    const graceMs = settings.autoReleaseMinutes * 60_000
    const dueReleases = db
      .prepare(
        `
        SELECT b.id, b.title, b.start_ms, b.end_ms, b.organizer_id,
               r.name AS room_name, r.floor AS room_floor
        FROM bookings b
        LEFT JOIN rooms r ON r.id = b.room_id
        WHERE b.status = 'confirmed'
          AND b.checked_in_at IS NULL
          AND (b.start_ms + ?) <= ?
          AND b.end_ms > ?
        ORDER BY b.start_ms ASC
      `,
      )
      .all(graceMs, nowMs, nowMs) as Array<DueReleaseRow>

    const releaseStmt = db.prepare(
      `UPDATE bookings SET status = 'auto_released', updated_at = ? WHERE id = ? AND status = 'confirmed' AND checked_in_at IS NULL`,
    )

    for (const row of dueReleases) {
      const res = releaseStmt.run(nowMs, row.id)
      if (res.changes !== 1) continue
      autoReleasedIds.push(row.id)
      await notifyBookingAutoReleased({
        bookingId: row.id,
        title: row.title,
        roomName: row.room_name || '会议室',
        roomFloor: row.room_floor || undefined,
        startMs: row.start_ms,
        endMs: row.end_ms,
        autoReleaseMinutes: settings.autoReleaseMinutes,
        organizerId: row.organizer_id,
      }).catch((e) => {
        console.error(
          '[meeting-room] auto-release notify error:',
          (e as Error).message,
        )
      })
    }
  }

  // ---- 3. 遗留/卡住录音转写任务自愈重试 ----
  const transcriptionRecovery = recoverStuckTranscriptions(nowMs)

  return {
    reminded: remindedIds.length,
    autoReleased: autoReleasedIds.length,
    remindedIds,
    autoReleasedIds,
    recoveredTranscriptions: transcriptionRecovery.queuedIds.length,
    queuedTranscriptionIds: transcriptionRecovery.queuedIds,
  }
}
