import { getDb } from '#/lib/db'
import { AppError } from '#/lib/errors'
import type { GlobalSettings } from '#/lib/types'

export const SETTING_KEYS = {
  autoReleaseEnabled: 'auto_release_enabled',
  autoReleaseMinutes: 'auto_release_minutes',
  maxDurationMinutes: 'max_duration_minutes',
  maxAdvanceDays: 'max_advance_days',
  builtinSeeded: 'builtin_seeded',
  botToken: 'bot_token',
  botUserId: 'bot_user_id',
  botName: 'bot_name',
} as const

export const DEFAULT_SETTINGS: GlobalSettings = {
  autoReleaseEnabled: false,
  autoReleaseMinutes: 15,
  maxDurationMinutes: 240,
  maxAdvanceDays: 30,
}

export function getSetting(key: string): string | null {
  const db = getDb()
  const row = db
    .prepare('SELECT value FROM sys_settings WHERE key = ?')
    .get(key) as { value: string } | undefined
  return row ? row.value : null
}

export function setSetting(key: string, value: string): void {
  const db = getDb()
  db.prepare(
    'INSERT OR REPLACE INTO sys_settings (key, value) VALUES (?, ?)',
  ).run(key, value)
}

function parseIntSetting(
  raw: string | null,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === null) return fallback
  const n = Number.parseInt(raw, 10)
  if (!Number.isFinite(n) || n < min || n > max) return fallback
  return n
}

export function getGlobalSettings(): GlobalSettings {
  return {
    autoReleaseEnabled: getSetting(SETTING_KEYS.autoReleaseEnabled) === 'true',
    autoReleaseMinutes: parseIntSetting(
      getSetting(SETTING_KEYS.autoReleaseMinutes),
      DEFAULT_SETTINGS.autoReleaseMinutes,
      5,
      120,
    ),
    maxDurationMinutes: parseIntSetting(
      getSetting(SETTING_KEYS.maxDurationMinutes),
      DEFAULT_SETTINGS.maxDurationMinutes,
      15,
      1440,
    ),
    maxAdvanceDays: parseIntSetting(
      getSetting(SETTING_KEYS.maxAdvanceDays),
      DEFAULT_SETTINGS.maxAdvanceDays,
      1,
      365,
    ),
  }
}

export function updateGlobalSettings(
  patch: Partial<GlobalSettings>,
): GlobalSettings {
  const db = getDb()
  const upsert = db.prepare(
    'INSERT OR REPLACE INTO sys_settings (key, value) VALUES (?, ?)',
  )

  const tx = db.transaction(() => {
    if (patch.autoReleaseEnabled !== undefined) {
      if (typeof patch.autoReleaseEnabled !== 'boolean') {
        throw new AppError(400, 'autoReleaseEnabled 必须为布尔值', {
          code: 'INVALID_SETTING',
        })
      }
      upsert.run(
        SETTING_KEYS.autoReleaseEnabled,
        patch.autoReleaseEnabled ? 'true' : 'false',
      )
    }

    if (patch.autoReleaseMinutes !== undefined) {
      const n = Number(patch.autoReleaseMinutes)
      if (!Number.isInteger(n) || n < 5 || n > 120) {
        throw new AppError(400, 'autoReleaseMinutes 必须为 5~120 的整数', {
          code: 'INVALID_SETTING',
        })
      }
      upsert.run(SETTING_KEYS.autoReleaseMinutes, String(n))
    }

    if (patch.maxDurationMinutes !== undefined) {
      const n = Number(patch.maxDurationMinutes)
      if (!Number.isInteger(n) || n < 15 || n > 1440) {
        throw new AppError(400, 'maxDurationMinutes 必须为 15~1440 的整数', {
          code: 'INVALID_SETTING',
        })
      }
      upsert.run(SETTING_KEYS.maxDurationMinutes, String(n))
    }

    if (patch.maxAdvanceDays !== undefined) {
      const n = Number(patch.maxAdvanceDays)
      if (!Number.isInteger(n) || n < 1 || n > 365) {
        throw new AppError(400, 'maxAdvanceDays 必须为 1~365 的整数', {
          code: 'INVALID_SETTING',
        })
      }
      upsert.run(SETTING_KEYS.maxAdvanceDays, String(n))
    }
  })

  tx()
  return getGlobalSettings()
}

export function getBotConfig(): {
  userid: number | null
  token: string | null
  name: string | null
} {
  const rawUid = getSetting(SETTING_KEYS.botUserId)
  const uid = rawUid ? Number.parseInt(rawUid, 10) : Number.NaN
  return {
    userid: Number.isFinite(uid) && uid > 0 ? uid : null,
    token: getSetting(SETTING_KEYS.botToken),
    name: getSetting(SETTING_KEYS.botName),
  }
}

export function setBotConfig(cfg: {
  userid?: number | null
  token: string
  name?: string
}): void {
  if (cfg.userid && Number.isFinite(cfg.userid) && cfg.userid > 0) {
    setSetting(SETTING_KEYS.botUserId, String(cfg.userid))
  }
  setSetting(SETTING_KEYS.botToken, cfg.token)
  if (cfg.name) {
    setSetting(SETTING_KEYS.botName, cfg.name)
  }
}
