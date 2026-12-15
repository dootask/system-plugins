// 受支持的界面语言：与主程序 @dootask/tools 的 DooTaskLanguage 一一对应。
// 宿主通过入口 URL 的 ?lang= 传入或通过 getLanguage()/onLanguageChange() 推送；
// 不在支持列表内的取值统一回退英文。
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

// 回退语言：未知 lang 或目标语言缺译文时统一回退英文。
export const DEFAULT_LOCALE: Locale = 'en'

const SUPPORTED_SET = new Set<string>(SUPPORTED_LOCALES)

/**
 * 词条取译的回退链（不含末端的 DEFAULT_LOCALE，translate 会自动兜底英文）。
 * 繁体中文缺译文时优先回退简体中文，再回退英文；其它 6 语种缺译文直接回退英文。
 */
const FALLBACK_CHAIN: Partial<Record<Locale, ReadonlyArray<Locale>>> = {
  'zh-CHT': ['zh'],
}

/** 取某语言的取译顺序：自身 → 中间回退 → 英文。 */
export function localeChain(locale: Locale): ReadonlyArray<Locale> {
  const chain: Array<Locale> = [locale, ...(FALLBACK_CHAIN[locale] ?? [])]
  if (!chain.includes(DEFAULT_LOCALE)) chain.push(DEFAULT_LOCALE)
  return chain
}

/**
 * 将原始语言标识规整为受支持的 Locale。
 * - 命中 9 语种列表 → 原值；
 * - 常见中文变体（zh-CN/zh-SG/zh-Hans → zh；zh-TW/zh-HK/zh-Hant → zh-CHT）做友好兼容；
 * - 未传入（null/undefined/空串）时使用 fallback（默认 'zh'，便于本地脱离宿主预览）；
 * - 显式传入未知语种时回退 DEFAULT_LOCALE（'en'）。
 */
export function resolveLocale(
  raw: unknown,
  emptyFallback: Locale = DEFAULT_LOCALE,
): Locale {
  if (raw === null || raw === undefined) return emptyFallback
  if (typeof raw !== 'string') return DEFAULT_LOCALE
  const trimmed = raw.trim()
  if (!trimmed) return emptyFallback
  if (SUPPORTED_SET.has(trimmed)) return trimmed as Locale
  const lower = trimmed.toLowerCase()
  if (lower === 'zh-cn' || lower === 'zh-sg' || lower === 'zh-hans') {
    return 'zh'
  }
  if (
    lower === 'zh-tw' ||
    lower === 'zh-hk' ||
    lower === 'zh-mo' ||
    lower === 'zh-hant' ||
    lower === 'zh-cht'
  ) {
    return 'zh-CHT'
  }
  const base = lower.split('-')[0]
  if (SUPPORTED_SET.has(base)) return base as Locale
  return DEFAULT_LOCALE
}

/** <html lang> 用的 BCP-47 标签 */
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

export function isZhLocale(locale: Locale): boolean {
  return locale === 'zh' || locale === 'zh-CHT'
}
