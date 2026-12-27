export {
  SUPPORTED_LOCALES,
  DEFAULT_LOCALE,
  resolveLocale,
  localeChain,
  htmlLang,
  isZhLocale,
} from '#/lib/i18n/locale'
export type { Locale } from '#/lib/i18n/locale'
export { translate, makeT } from '#/lib/i18n/translate'
export type { TFunc, TParams } from '#/lib/i18n/translate'
export {
  LocaleProvider,
  useLocale,
  useSetLocale,
  useT,
  getAppLocale,
  setAppLocale,
} from '#/lib/i18n/context'
export { messages } from '#/lib/i18n/messages'
export type { MsgKey } from '#/lib/i18n/messages'
