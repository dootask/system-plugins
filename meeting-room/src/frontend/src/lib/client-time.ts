// 客户端日期与时间轴辅助函数（严格基于浏览器本地时区，与后端 tzOffset 协议一致）
import { BASE_PATH } from '#/lib/api'
import { isZhLocale } from '#/lib/i18n'
import type { Locale, TFunc } from '#/lib/i18n'
import type { BookingDTO, RoomDTO } from '#/lib/types'

export const TIMELINE_START_HOUR = 8
export const TIMELINE_END_HOUR = 20
export const TIMELINE_HOURS = Array.from(
  { length: TIMELINE_END_HOUR - TIMELINE_START_HOUR },
  (_, i) => TIMELINE_START_HOUR + i,
)

export function getBrowserTzOffset(): number {
  return new Date().getTimezoneOffset()
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function toDateStr(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

export function todayDateStr(nowMs: number = Date.now()): string {
  return toDateStr(new Date(nowMs))
}

export function shiftDateStr(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  const dt = new Date(y, m - 1, d + deltaDays)
  return toDateStr(dt)
}

export function diffDaysFromToday(
  dateStr: string,
  nowMs: number = Date.now(),
): number {
  const [y, m, d] = dateStr.split('-').map(Number)
  const now = new Date(nowMs)
  const a = new Date(y, m - 1, d).getTime()
  const b = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  return Math.round((a - b) / 86_400_000)
}

export function formatHHMM(ms: number): string {
  const d = new Date(ms)
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

export function formatHHMMSS(ms: number): string {
  const d = new Date(ms)
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

export function minutesToHHMM(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(24 * 60, Math.round(totalMinutes)))
  const h = Math.floor(clamped / 60)
  const m = clamped % 60
  return `${pad2(h)}:${pad2(m)}`
}

export function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number)
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0
  return h * 60 + m
}

export function buildMsFromDateAndMinutes(
  dateStr: string,
  minutesFromMidnight: number,
): number {
  const [y, m, d] = dateStr.split('-').map(Number)
  const hours = Math.floor(minutesFromMidnight / 60)
  const mins = minutesFromMidnight % 60
  return new Date(y, m - 1, d, hours, mins, 0, 0).getTime()
}

export function getMinutesOfDay(ms: number): number {
  const d = new Date(ms)
  return d.getHours() * 60 + d.getMinutes()
}

export function formatDateHeading(
  dateStr: string,
  t: TFunc,
  locale: Locale,
  nowMs: number = Date.now(),
): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  const dow = dt.getDay() as 0 | 1 | 2 | 3 | 4 | 5 | 6
  const weekday = t(`date.weekday.${dow}`)
  const md = isZhLocale(locale)
    ? t('date.md', { m, d })
    : dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  const diff = diffDaysFromToday(dateStr, nowMs)
  if (diff === 0) return `${t('date.today')} · ${md} ${weekday}`
  if (diff === 1) return `${t('date.tomorrow')} · ${md} ${weekday}`
  if (diff === -1) return `${t('date.yesterday')} · ${md} ${weekday}`
  return `${md} ${weekday}`
}

export function formatDayBadge(
  ms: number,
  t: TFunc,
  locale: Locale,
  nowMs: number = Date.now(),
): string {
  const dateStr = toDateStr(new Date(ms))
  const diff = diffDaysFromToday(dateStr, nowMs)
  if (diff === 0) return t('date.today')
  if (diff === 1) return t('date.tomorrow')
  if (diff === -1) return t('date.yesterday')
  const dt = new Date(ms)
  return isZhLocale(locale)
    ? t('date.md', { m: dt.getMonth() + 1, d: dt.getDate() })
    : dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

export function formatBookingTimeLine(
  startMs: number,
  endMs: number,
  t: TFunc,
  locale: Locale,
  nowMs: number = Date.now(),
): string {
  const dateStr = toDateStr(new Date(startMs))
  const heading = formatDateHeading(dateStr, t, locale, nowMs)
  return `${heading} · ${formatHHMM(startMs)} – ${formatHHMM(endMs)}`
}

/** 百分比定位：将给定时间点映射到 [08:00, 20:00] 区间 [0, 100] */
export function pctOnTimeline(ms: number, dateStr: string): number {
  const startOfTrack = buildMsFromDateAndMinutes(
    dateStr,
    TIMELINE_START_HOUR * 60,
  )
  const endOfTrack = buildMsFromDateAndMinutes(dateStr, TIMELINE_END_HOUR * 60)
  const total = endOfTrack - startOfTrack
  if (total <= 0) return 0
  const raw = ((ms - startOfTrack) / total) * 100
  return Math.max(0, Math.min(100, raw))
}

/** 计算给定日期某房间的展示状态 */
export function getRoomDayStatus(
  room: RoomDTO,
  dayBookings: Array<BookingDTO>,
  dateStr: string,
  nowMs: number,
  t: TFunc,
): { busy: boolean; label: string } {
  const confirmed = dayBookings
    .filter((b) => b.roomId === room.id && b.status === 'confirmed')
    .sort((a, b) => a.startMs - b.startMs)

  const isToday = dateStr === todayDateStr(nowMs)
  if (!isToday) {
    return {
      busy: false,
      label:
        confirmed.length > 0
          ? t('room.status.dayCount', { count: confirmed.length })
          : t('room.status.freeAllDay'),
    }
  }

  const current = confirmed.find((b) => b.startMs <= nowMs && b.endMs > nowMs)
  if (current) {
    const leftMin = Math.max(1, Math.ceil((current.endMs - nowMs) / 60_000))
    return { busy: true, label: t('room.status.busy', { min: leftMin }) }
  }

  const next = confirmed.find((b) => b.startMs > nowMs)
  if (next) {
    return {
      busy: false,
      label: t('room.status.freeUntil', { time: formatHHMM(next.startMs) }),
    }
  }

  return { busy: false, label: t('room.status.freeRest') }
}

/** 推荐下一个可快速预订的整/半点分钟数 */
export function suggestNextStartMinutes(
  dateStr: string,
  room: RoomDTO | undefined,
  nowMs: number = Date.now(),
): number {
  const openStart = room ? hhmmToMinutes(room.openStart) : 8 * 60
  const openEnd = room ? hhmmToMinutes(room.openEnd) : 20 * 60
  const isToday = dateStr === todayDateStr(nowMs)

  if (!isToday) {
    return Math.max(openStart, 10 * 60)
  }

  const nowMin = getMinutesOfDay(nowMs)
  // 向上取整到下一个 30 分钟刻度
  const snapped = Math.ceil((nowMin + 1) / 30) * 30
  const candidate = Math.max(openStart, snapped)
  return Math.min(candidate, Math.max(openStart, openEnd - 30))
}

const AVATAR_PALETTE = [
  '#5e9e48',
  '#2f7ae5',
  '#d9822b',
  '#7c5cfa',
  '#16a085',
  '#c0392b',
  '#4a69bd',
  '#6c5ce7',
]

export function getAvatarColor(seed: string | number): string {
  const str = String(seed)
  let hash = 0
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 31 + str.charCodeAt(i)) | 0
  }
  return AVATAR_PALETTE[Math.abs(hash) % AVATAR_PALETTE.length]
}

export function getInitials(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) return '?'
  return trimmed.slice(0, 1).toUpperCase()
}

export function buildDisplayUrl(token: string): string {
  if (typeof window === 'undefined') {
    return `${BASE_PATH}/display/${token}`
  }
  return new URL(`${BASE_PATH}/display/${token}`, window.location.origin).href
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    /* fallback below */
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    ta.remove()
    return ok
  } catch {
    return false
  }
}
