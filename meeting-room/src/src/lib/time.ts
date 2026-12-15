// 时间与时区工具：数据库统一存储 UTC 毫秒整数，日期区间与开放时段按配置时区（默认 Asia/Shanghai）或请求 tzOffset 换算。

const DEFAULT_TZ = 'Asia/Shanghai'
const DEFAULT_OFFSET_MINUTES = -480 // UTC+8（与 JS Date.getTimezoneOffset() 约定一致：UTC - local）

function normalizeTimeZone(raw?: string): string {
  const s = (raw ?? '').trim()
  if (!s) return DEFAULT_TZ
  if (s === 'PRC' || s === 'CST' || s === 'Asia/Chongqing') return DEFAULT_TZ
  try {
    Intl.DateTimeFormat('en-US', { timeZone: s })
    return s
  } catch {
    return DEFAULT_TZ
  }
}

export function resolveTimeZone(): string {
  return normalizeTimeZone(process.env.TZ)
}

/**
 * 解析偏移分钟数（与 JS Date.getTimezoneOffset() 一致：UTC - local，北京时间为 -480）。
 * 未显式传入 tzOffset 时，按当前 TZ（默认 Asia/Shanghai）推算偏移。
 */
export function resolveOffsetMinutes(
  atMs: number,
  tzOffset?: number,
): number {
  if (typeof tzOffset === 'number' && Number.isFinite(tzOffset)) {
    return Math.max(-840, Math.min(840, Math.trunc(tzOffset)))
  }
  const tz = resolveTimeZone()
  if (tz === DEFAULT_TZ) return DEFAULT_OFFSET_MINUTES
  try {
    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
    const parts = dtf.formatToParts(new Date(atMs))
    const get = (type: string) =>
      Number(parts.find((p) => p.type === type)?.value ?? 0)
    const asUtc = Date.UTC(
      get('year'),
      get('month') - 1,
      get('day'),
      get('hour'),
      get('minute'),
      get('second'),
    )
    return Math.round((atMs - asUtc) / 60_000)
  } catch {
    return DEFAULT_OFFSET_MINUTES
  }
}

export interface LocalDateParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  dayOfWeek: number // 0 = Sun .. 6 = Sat
}

export function getLocalDateParts(
  ms: number,
  tzOffset?: number,
): LocalDateParts {
  const offsetMin = resolveOffsetMinutes(ms, tzOffset)
  // shiftedMs 的 UTC 字段即目标时区的本地时间字段
  const shifted = new Date(ms - offsetMin * 60_000)
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    dayOfWeek: shifted.getUTCDay(),
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function formatLocalDate(ms: number, tzOffset?: number): string {
  const p = getLocalDateParts(ms, tzOffset)
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`
}

export function formatLocalTime(ms: number, tzOffset?: number): string {
  const p = getLocalDateParts(ms, tzOffset)
  return `${pad2(p.hour)}:${pad2(p.minute)}`
}

export function formatLocalDateTime(ms: number, tzOffset?: number): string {
  return `${formatLocalDate(ms, tzOffset)} ${formatLocalTime(ms, tzOffset)}`
}

/** 将 YYYY-MM-DD 解析为 [dayStartMs, dayEndMs) UTC 毫秒区间。 */
export function dayRangeMs(
  dateStr: string,
  tzOffset?: number,
): { startMs: number; endMs: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim())
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const probeUtc = Date.UTC(year, month - 1, day, 0, 0, 0, 0)
  const check = new Date(probeUtc)
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    return null
  }
  const offsetMin = resolveOffsetMinutes(probeUtc, tzOffset)
  const startMs = probeUtc + offsetMin * 60_000
  const endMs = startMs + 86_400_000
  return { startMs, endMs }
}

/** 获取指定时间戳所在本地自然日的 [dayStartMs, dayEndMs)。 */
export function todayRangeMs(
  nowMs: number,
  tzOffset?: number,
): { startMs: number; endMs: number } {
  const dateStr = formatLocalDate(nowMs, tzOffset)
  return dayRangeMs(dateStr, tzOffset)!
}

/** 解析毫秒数或 ISO-8601 字符串参数。 */
export function parseTimestampParam(
  raw: string | number | null | undefined,
): number | null {
  if (raw === null || raw === undefined || raw === '') return null
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : null
  }
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (/^\d+$/.test(trimmed)) {
    const n = Number(trimmed)
    return Number.isSafeInteger(n) && n > 0 ? n : null
  }
  const parsed = Date.parse(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

/** 解析 HH:MM（允许 00:00..24:00），返回距 00:00 的分钟数。 */
export function parseHHMM(hhmm: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm.trim())
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  if (h === 24 && min === 0) return 1440
  if (h < 0 || h > 23 || min < 0 || min > 59) return null
  return h * 60 + min
}

/** 校验时间段是否落在会议室每日开放时间 [openStart, openEnd] 内。 */
export function isWithinOpenHours(
  startMs: number,
  endMs: number,
  openStart: string,
  openEnd: string,
  tzOffset?: number,
): boolean {
  const openStartMin = parseHHMM(openStart)
  const openEndMin = parseHHMM(openEnd)
  if (openStartMin === null || openEndMin === null) return true
  if (openStartMin === 0 && openEndMin >= 1439) return true

  const s = getLocalDateParts(startMs, tzOffset)
  const e = getLocalDateParts(endMs, tzOffset)
  const startDate = `${s.year}-${pad2(s.month)}-${pad2(s.day)}`
  const endDate = `${e.year}-${pad2(e.month)}-${pad2(e.day)}`
  const startMin = s.hour * 60 + s.minute

  let endMin = e.hour * 60 + e.minute
  if (endDate !== startDate) {
    // 恰好在次日 00:00 结束且时长 <= 24h，视为当日 24:00
    if (e.hour === 0 && e.minute === 0 && endMs - startMs <= 86_400_000) {
      endMin = 1440
    } else {
      return false
    }
  }
  return startMin >= openStartMin && endMin <= openEndMin
}
