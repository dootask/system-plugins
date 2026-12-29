// 受支持的界面语言：与宿主 Language 一一对应。
export const SUPPORTED_LOCALES = [
  'zh',
  'zh-CHT',
  'en',
  'ko',
  'ja',
  'de',
  'fr',
  'id',
  'ru',
] as const

export type Locale = (typeof SUPPORTED_LOCALES)[number]

export const DEFAULT_LOCALE: Locale = 'en'

const SUPPORTED_SET = new Set<string>(SUPPORTED_LOCALES)

const FALLBACK_CHAIN: Partial<Record<Locale, ReadonlyArray<Locale>>> = {
  'zh-CHT': ['zh'],
}

export function localeChain(locale: Locale): ReadonlyArray<Locale> {
  const chain = [locale, ...(FALLBACK_CHAIN[locale] ?? [])]
  if (!chain.includes(DEFAULT_LOCALE)) chain.push(DEFAULT_LOCALE)
  return chain
}

/**
 * 将原始语言码归一化到受支持的 Locale：
 * - 命中受支持列表直接返回；
 * - zh-TW / zh-HK / zh-Hant → zh-CHT；其它 zh* → zh；
 * - 其余回退英文。
 */
export function resolveLocale(raw: unknown): Locale {
  if (typeof raw !== 'string') return DEFAULT_LOCALE
  const s = raw.trim()
  if (SUPPORTED_SET.has(s)) return s as Locale
  const lower = s.toLowerCase()
  if (
    lower === 'zh-cht' ||
    lower === 'zh-tw' ||
    lower === 'zh-hk' ||
    lower.startsWith('zh-hant')
  ) {
    return 'zh-CHT'
  }
  if (lower.startsWith('zh')) return 'zh'
  const short = lower.split('-')[0]
  if (SUPPORTED_SET.has(short)) return short as Locale
  return DEFAULT_LOCALE
}

export function htmlLang(locale: Locale): string {
  switch (locale) {
    case 'zh':
      return 'zh-CN'
    case 'zh-CHT':
      return 'zh-Hant'
    default:
      return locale
  }
}
