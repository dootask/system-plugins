import { describe, expect, it } from 'vitest'
import {
  SUPPORTED_LOCALES,
  localeChain,
  resolveLocale,
  translate,
} from '#/lib/i18n'

describe('i18n 9-locale fallback chain', () => {
  it('supports all 9 DooTask locales with zh-CHT -> zh -> en fallback', () => {
    expect(SUPPORTED_LOCALES).toHaveLength(9)
    expect(localeChain('zh')).toEqual(['zh', 'en'])
    expect(localeChain('zh-CHT')).toEqual(['zh-CHT', 'zh', 'en'])
    expect(localeChain('ja')).toEqual(['ja', 'en'])
    expect(localeChain('en')).toEqual(['en'])
  })

  it('resolves raw lang params properly', () => {
    expect(resolveLocale('zh')).toBe('zh')
    expect(resolveLocale('zh-CHT')).toBe('zh-CHT')
    expect(resolveLocale('zh-CN')).toBe('zh')
    expect(resolveLocale('zh-TW')).toBe('zh-CHT')
    expect(resolveLocale('ja')).toBe('ja')
    expect(resolveLocale('unknown-lang')).toBe('en')
    expect(resolveLocale(undefined, 'zh')).toBe('zh')
  })

  it('translates zh, zh-CHT (via zh fallback), and ja/en (via en fallback) with interpolation', () => {
    expect(translate('zh', 'app.title')).toBe('会议室')
    expect(translate('zh-CHT', 'app.title')).toBe('会议室')
    expect(translate('en', 'app.title')).toBe('Meeting Rooms')
    expect(translate('ja', 'app.title')).toBe('Meeting Rooms')
    expect(translate('ko', 'room.status.busy', { min: 25 })).toBe(
      'In use · 25m left',
    )
    expect(translate('zh', 'room.status.busy', { min: 25 })).toBe(
      '使用中 · 剩 25 分钟',
    )
  })
})
