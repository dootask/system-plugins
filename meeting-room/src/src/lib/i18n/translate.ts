import { localeChain } from '#/lib/i18n/locale'
import type { Locale } from '#/lib/i18n/locale'
import { messages } from '#/lib/i18n/messages'
import type { MsgEntry, MsgKey } from '#/lib/i18n/messages'

export type TParams = Record<string, string | number>

function interpolate(text: string, params?: TParams): string {
  if (!params) return text
  return text.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in params ? String(params[key]) : match,
  )
}

/**
 * 纯函数翻译：客户端与服务端共用。
 * 按回退链（自身 → 中间回退如 zh-CHT→zh → en）取第一条可用译文。
 */
export function translate(
  locale: Locale,
  key: MsgKey,
  params?: TParams,
): string {
  const entry = messages[key] as MsgEntry | undefined
  if (!entry) return interpolate(String(key), params)
  for (const loc of localeChain(locale)) {
    const text = entry[loc]
    if (text != null) return interpolate(text, params)
  }
  return interpolate(entry.en, params)
}

export type TFunc = (key: MsgKey, params?: TParams) => string

export function makeT(locale: Locale): TFunc {
  return (key, params) => translate(locale, key, params)
}
