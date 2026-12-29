import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { useRouterState } from '@tanstack/react-router'
import { DEFAULT_LOCALE, htmlLang, resolveLocale } from '#/lib/i18n/locale'
import type { Locale } from '#/lib/i18n/locale'
import { makeT, translate } from '#/lib/i18n/translate'
import type { TFunc } from '#/lib/i18n/translate'
import { setLocale as setApiLocale } from '#/lib/api'
import { connectHostLanguage } from '#/lib/dootask'

const LocaleContext = createContext<Locale>(DEFAULT_LOCALE)

/**
 * 在路由树内提供当前界面语言：
 * - 首帧读取入口 URL `?lang=`，避免首屏闪烁；
 * - 握手后同步宿主 getLanguage() 并订阅 onLanguageChange() 实现热切语言。
 */
export function LocaleProvider({ children }: { children: React.ReactNode }) {
  const initialSearch = useRouterState({ select: (s) => s.location.search })
  const [locale, setLocale] = useState<Locale>(() =>
    resolveLocale((initialSearch as { lang?: unknown }).lang),
  )

  useEffect(() => {
    return connectHostLanguage((lang) => {
      setLocale(resolveLocale(lang))
    })
  }, [])

  useEffect(() => {
    setApiLocale(locale)
    document.documentElement.lang = htmlLang(locale)
    document.title = translate(locale, 'app.title')
  }, [locale])

  return (
    <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>
  )
}

export function useLocale(): Locale {
  return useContext(LocaleContext)
}

export function useT(): TFunc {
  const locale = useLocale()
  return useMemo(() => makeT(locale), [locale])
}
