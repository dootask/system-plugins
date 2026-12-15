import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react'
import { useRouterState } from '@tanstack/react-router'
import { DEFAULT_LOCALE, htmlLang, resolveLocale } from '#/lib/i18n/locale'
import type { Locale } from '#/lib/i18n/locale'
import { makeT, translate } from '#/lib/i18n/translate'
import type { TFunc } from '#/lib/i18n/translate'

type LocaleListener = (locale: Locale) => void

let currentLocale: Locale = 'zh'
const listeners = new Set<LocaleListener>()

/** 读取当前语言（供 api.ts / dootask.ts 等非 React 模块使用） */
export function getAppLocale(): Locale {
  return currentLocale
}

/** 从外部（如 DooTask SDK getLanguage/onLanguageChange 或门口屏手动切换）更新当前语言 */
export function setAppLocale(raw: unknown): Locale {
  const next = resolveLocale(raw, DEFAULT_LOCALE)
  if (next === currentLocale) return next
  currentLocale = next
  for (const listener of listeners) {
    listener(next)
  }
  return next
}

interface LocaleContextValue {
  locale: Locale
  setLocale: (raw: unknown) => void
}

const LocaleContext = createContext<LocaleContextValue>({
  locale: 'zh',
  setLocale: () => {},
})

/**
 * 路由树级语言提供者：
 * - 优先读取入口 URL `?lang=`，未传时默认简体中文（SSR 与客户端首帧一致，无 hydration 抖动）；
 * - 宿主握手后由 DooTaskProvider 通过 `setAppLocale(await getLanguage())` 和 `onLanguageChange` 实时更新。
 */
export function LocaleProvider({ children }: { children: React.ReactNode }) {
  const initialSearch = useRouterState({ select: (s) => s.location.search })
  const [locale, setLocaleState] = useState<Locale>(() => {
    const resolved = resolveLocale(
      (initialSearch as { lang?: unknown }).lang,
      'zh',
    )
    currentLocale = resolved
    return resolved
  })

  useEffect(() => {
    currentLocale = locale
    document.documentElement.lang = htmlLang(locale)
    document.title = translate(locale, 'app.title')
  }, [locale])

  useEffect(() => {
    const onExternal: LocaleListener = (next) => {
      setLocaleState(next)
    }
    listeners.add(onExternal)
    return () => {
      listeners.delete(onExternal)
    }
  }, [])

  const setLocale = useCallback((raw: unknown) => {
    const next = setAppLocale(raw)
    setLocaleState(next)
  }, [])

  const value = useMemo(() => ({ locale, setLocale }), [locale, setLocale])

  return (
    <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>
  )
}

export function useLocale(): Locale {
  return useContext(LocaleContext).locale
}

export function useSetLocale(): (raw: unknown) => void {
  return useContext(LocaleContext).setLocale
}

export function useT(): TFunc {
  const locale = useLocale()
  return useMemo(() => makeT(locale), [locale])
}
