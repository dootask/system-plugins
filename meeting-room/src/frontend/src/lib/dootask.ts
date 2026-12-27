/**
 * DooTask 前端宿主桥接（@dootask/tools 3.x，协议 v2）：
 * - 一律客户端动态 import('@dootask/tools')，避免 SSR 阶段访问 window；
 * - 主题同步（?theme= + getTheme/onThemeChange）、语言同步（?lang= + getLanguage/onLanguageChange）、
 *   胶囊与安全区同步（host-layout.ts）、集中返回栈（back-intercept.ts）；
 * - 宿主优先调用 toast.* / dialog.* / selectUsers / selectImage / openUserCard / startMeeting，
 *   脱离宿主时优雅降级。
 */
import { createContext, createElement, useContext, useEffect, useState } from 'react'
import { toast as sonnerToast } from 'sonner'
import type * as DooTaskTools from '@dootask/tools'
import {
  connectBackLayers,
  connectStandaloneEscape,
} from '#/lib/back-intercept'
import { copyTextToClipboard } from '#/lib/client-time'
import { connectHostLayout } from '#/lib/host-layout'
import { getAppLocale, setAppLocale, translate } from '#/lib/i18n'
import type { UserLite } from '#/lib/types'

export type ThemeMode = 'light' | 'dark'
export type DooTaskStatus = 'loading' | 'ready' | 'standalone' | 'error'

export interface DooTaskHostUser {
  userid: number
  nickname?: string
  email?: string
  userimg?: string
}

export interface DooTaskContextValue {
  status: DooTaskStatus
  hosted: boolean
  hostUser: DooTaskHostUser | null
  theme: ThemeMode
}

const DooTaskContext = createContext<DooTaskContextValue>({
  status: 'loading',
  hosted: false,
  hostUser: null,
  theme: 'light',
})

let hostedToolsPromise: Promise<typeof DooTaskTools | null> | null = null

export function getHostedTools(): Promise<typeof DooTaskTools | null> {
  if (typeof window === 'undefined') return Promise.resolve(null)
  hostedToolsPromise ??= import('@dootask/tools')
    .then(async (tools) => {
      if (!(await tools.isHosted())) return null
      try {
        await tools.ready()
      } catch {
        return null
      }
      return tools
    })
    .catch(() => null)
  return hostedToolsPromise
}

export function applyDocumentTheme(theme: string): ThemeMode {
  const resolved: ThemeMode = theme === 'dark' ? 'dark' : 'light'
  if (typeof document !== 'undefined') {
    const root = document.documentElement
    root.classList.toggle('dark', resolved === 'dark')
    root.classList.toggle('light', resolved === 'light')
    root.style.colorScheme = resolved
  }
  return resolved
}

function readInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light'
  const qp = new URLSearchParams(window.location.search).get('theme')
  if (qp === 'dark' || qp === 'light') return qp
  if (document.documentElement.classList.contains('dark')) return 'dark'
  return window.matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light'
}

export function DooTaskProvider({
  skipHost,
  children,
}: {
  skipHost?: boolean
  children: React.ReactNode
}) {
  const [state, setState] = useState<DooTaskContextValue>(() => ({
    status: skipHost ? 'standalone' : 'loading',
    hosted: false,
    hostUser: null,
    theme: 'light',
  }))

  useEffect(() => {
    const initialTheme = readInitialTheme()
    applyDocumentTheme(initialTheme)

    if (skipHost) {
      setState({
        status: 'standalone',
        hosted: false,
        hostUser: null,
        theme: initialTheme,
      })
      return
    }

    const ac = new AbortController()
    const isAborted = (): boolean => ac.signal.aborted
    const cleanups: Array<() => void> = []

    async function boot() {
      const tools = await getHostedTools()
      if (isAborted()) return

      if (!tools) {
        cleanups.push(connectStandaloneEscape())
        // 监听浏览器系统浅/深色变化（仅在未显式带 ?theme= 时）
        const qpTheme = new URLSearchParams(window.location.search).get('theme')
        if (!qpTheme || qpTheme === 'auto') {
          const mq = window.matchMedia('(prefers-color-scheme: dark)')
          const onMq = (e: MediaQueryListEvent) => {
            const next = applyDocumentTheme(e.matches ? 'dark' : 'light')
            setState((prev) => ({ ...prev, theme: next }))
          }
          mq.addEventListener('change', onMq)
          cleanups.push(() => mq.removeEventListener('change', onMq))
        }
        setState({
          status: 'standalone',
          hosted: false,
          hostUser: null,
          theme: initialTheme,
        })
        return
      }

      try {
        const [user, theme, language, offLayout] = await Promise.all([
          tools.getUserInfo().catch(() => null),
          tools.getTheme().catch(() => initialTheme),
          tools.getLanguage().catch(() => null),
          connectHostLayout(tools),
        ])
        if (isAborted()) {
          offLayout()
          return
        }

        const resolvedTheme = applyDocumentTheme(theme)
        if (language) setAppLocale(language)

        cleanups.push(
          offLayout,
          tools.onThemeChange((nextTheme) => {
            const applied = applyDocumentTheme(nextTheme)
            setState((prev) => ({ ...prev, theme: applied }))
          }),
          tools.onLanguageChange((nextLang) => {
            setAppLocale(nextLang)
          }),
          connectBackLayers(tools),
        )

        setState({
          status: 'ready',
          hosted: true,
          hostUser: user as DooTaskHostUser | null,
          theme: resolvedTheme,
        })
      } catch {
        if (!isAborted()) {
          cleanups.push(connectStandaloneEscape())
          setState({
            status: 'error',
            hosted: false,
            hostUser: null,
            theme: initialTheme,
          })
        }
      }
    }

    void boot()
    return () => {
      ac.abort()
      for (const fn of cleanups) fn()
    }
  }, [skipHost])

  return createElement(DooTaskContext.Provider, { value: state }, children)
}

export function useDooTask(): DooTaskContextValue {
  return useContext(DooTaskContext)
}

// ---- Standalone Confirm Dialog Bridge ----

export interface ConfirmOptions {
  title: string
  content?: string
  okText?: string
  cancelText?: string
  okType?: 'primary' | 'danger' | 'warning'
}

type ConfirmHandler = (opts: ConfirmOptions) => Promise<boolean>
let standaloneConfirmHandler: ConfirmHandler | null = null

export function registerStandaloneConfirm(
  handler: ConfirmHandler | null,
): void {
  standaloneConfirmHandler = handler
}

// ---- Native UI & Pickers ----

export async function toastSuccess(text: string): Promise<void> {
  const tools = await getHostedTools()
  if (tools) {
    try {
      await tools.toast.success(text)
      return
    } catch {
      /* fallback */
    }
  }
  sonnerToast.success(text)
}

export async function toastError(text: string): Promise<void> {
  const tools = await getHostedTools()
  if (tools) {
    try {
      await tools.toast.error(text)
      return
    } catch {
      /* fallback */
    }
  }
  sonnerToast.error(text)
}

export async function toastWarning(text: string): Promise<void> {
  const tools = await getHostedTools()
  if (tools) {
    try {
      await tools.toast.warning(text)
      return
    } catch {
      /* fallback */
    }
  }
  sonnerToast.warning(text)
}

export async function toastInfo(text: string): Promise<void> {
  const tools = await getHostedTools()
  if (tools) {
    try {
      await tools.toast.info(text)
      return
    } catch {
      /* fallback */
    }
  }
  sonnerToast.info(text)
}

export async function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  const tools = await getHostedTools()
  if (tools) {
    try {
      return await tools.dialog.confirm({
        title: opts.title,
        content: opts.content,
        okText: opts.okText,
        cancelText: opts.cancelText,
        okType: opts.okType,
      })
    } catch {
      /* fallback */
    }
  }
  if (standaloneConfirmHandler) {
    return standaloneConfirmHandler(opts)
  }
  if (typeof window === 'undefined') return false
  return window.confirm(
    opts.content ? `${opts.title}\n${opts.content}` : opts.title,
  )
}

export type PickUsersResult =
  | { status: 'picked'; users: Array<UserLite> }
  | { status: 'cancelled' }
  | { status: 'standalone' }

/** 归一化客户端头像地址：兼容 {{RemoteURL}} 占位符及同机 HTTP/HTTPS 端口错配。 */
export function normalizeClientAvatar(raw?: string): string | undefined {
  if (!raw) return undefined
  let s = raw.trim()
  if (!s) return undefined
  s = s.replace(/^\{\{RemoteURL\}\}\/?/, '/')
  s = s.replace(/^https?:\/\/(nginx|localhost|127\.0\.0\.1)(:\d+)?/i, '')
  if (typeof window !== 'undefined' && /^https?:\/\//i.test(s)) {
    try {
      const parsed = new URL(s)
      if (parsed.host === window.location.host) {
        s = `${parsed.pathname}${parsed.search}${parsed.hash}`
      }
    } catch {
      /* keep raw url */
    }
  }
  return s || undefined
}

const avatarCache = new Map<number, string>()
const avatarInflight = new Map<number, Promise<string | undefined>>()

export function getCachedUserAvatar(userid: number): string | undefined {
  if (!userid || userid <= 0) return undefined
  return avatarCache.get(userid)
}

export function primeUserAvatarCache(
  userid: number,
  avatar?: string,
): void {
  const norm = normalizeClientAvatar(avatar)
  if (userid > 0 && norm) {
    avatarCache.set(userid, norm)
  }
}

/** 经 DooTask SDK `fetchUsers` 拉取并缓存单个用户的真实头像（脱离宿主或失败返回 undefined）。 */
export async function fetchUserAvatar(
  userid: number,
): Promise<string | undefined> {
  if (!userid || userid <= 0) return undefined
  if (avatarCache.has(userid)) return avatarCache.get(userid) || undefined
  const pending = avatarInflight.get(userid)
  if (pending) return pending

  const promise = (async () => {
    try {
      const tools = await getHostedTools()
      if (!tools) return undefined
      const fetched = await tools.fetchUsers([userid])
      const hit = fetched.find((u) => u.userid === userid)
      const norm = normalizeClientAvatar(hit?.userimg)
      avatarCache.set(userid, norm ?? '')
      return norm
    } catch {
      return undefined
    } finally {
      avatarInflight.delete(userid)
    }
  })()

  avatarInflight.set(userid, promise)
  return promise
}

/** 调用主程序 selectUsers 选参会人，并尝试通过 fetchUsers 解析昵称与头像 */
export async function pickUsers(options?: {
  selected?: Array<number>
  locked?: Array<number>
  max?: number
}): Promise<PickUsersResult> {
  const tools = await getHostedTools()
  if (!tools) return { status: 'standalone' }
  try {
    const res = await tools.selectUsers({
      selected: options?.selected,
      locked: options?.locked,
      max: options?.max,
    })
    const ids = res.users.filter((id) => Number.isInteger(id) && id > 0)
    if (ids.length === 0) return { status: 'picked', users: [] }

    const userMap = new Map<number, UserLite>()
    try {
      const fetched = await tools.fetchUsers(ids)
      for (const u of fetched) {
        if (typeof u.userid === 'number') {
          const normAvatar = normalizeClientAvatar(u.userimg)
          if (normAvatar) avatarCache.set(u.userid, normAvatar)
          userMap.set(u.userid, {
            userid: u.userid,
            nickname: u.nickname || `#${u.userid}`,
            email: u.email,
            avatar: normAvatar,
          })
        }
      }
    } catch {
      /* 降级：后端也会通过 resolveUsers 补全昵称 */
    }

    const locale = getAppLocale()
    const users: Array<UserLite> = ids.map((id) => {
      return (
        userMap.get(id) ?? {
          userid: id,
          nickname: translate(locale, 'common.userFallback', { id }),
        }
      )
    })
    return { status: 'picked', users }
  } catch {
    return { status: 'cancelled' }
  }
}

export type PickImageResult =
  | { status: 'picked'; url: string }
  | { status: 'cancelled' }
  | { status: 'standalone' }

/** 调用主程序 selectImage 选取会议室实景图 */
export async function pickRoomImage(): Promise<PickImageResult> {
  const tools = await getHostedTools()
  if (!tools) return { status: 'standalone' }
  try {
    const supported = await tools.isSupported('selectImage').catch(() => true)
    if (!supported) return { status: 'standalone' }
    const res = await tools.selectImage({
      width: 960,
      height: 540,
      crop: true,
    })
    const url = res.url || res.path || ''
    if (!url) return { status: 'cancelled' }
    return { status: 'picked', url }
  } catch {
    return { status: 'cancelled' }
  }
}

export async function openUserCard(userid: number): Promise<void> {
  if (!userid || userid <= 0) return
  const tools = await getHostedTools()
  if (!tools) return
  try {
    if (await tools.isSupported('openUserCard')) {
      await tools.openUserCard(userid)
    }
  } catch {
    /* ignore */
  }
}

export async function previewImages(
  urls: Array<string>,
  index = 0,
): Promise<void> {
  if (urls.length === 0 || typeof window === 'undefined') return
  const absolute = urls.map((u) => new URL(u, window.location.href).href)
  const tools = await getHostedTools()
  if (tools) {
    try {
      if (await tools.isSupported('previewImage')) {
        await tools.previewImage(absolute, index)
        return
      }
    } catch {
      /* fallback */
    }
  }
  window.open(absolute[index] ?? absolute[0], '_blank', 'noopener,noreferrer')
}

export async function startVideoMeeting(params?: {
  name?: string
  userids?: Array<number>
}): Promise<boolean> {
  const tools = await getHostedTools()
  if (tools) {
    try {
      if (await tools.isSupported('startMeeting')) {
        await tools.startMeeting(params)
        return true
      }
    } catch {
      /* fallback */
    }
  }
  await toastInfo(translate(getAppLocale(), 'detail.videoUnavailable'))
  return false
}

export async function openAIAssistant(params?: {
  prompt?: string
  send?: boolean
}): Promise<boolean> {
  const tools = await getHostedTools()
  if (tools && typeof tools.openAI === 'function') {
    try {
      const supported = await tools.isSupported('openAI').catch(() => true)
      if (supported) {
        await tools.openAI({
          prompt: params?.prompt,
          send: params?.send,
        })
        return true
      }
    } catch {
      /* fallback below */
    }
  }

  const prompt = params?.prompt?.trim()
  if (prompt) {
    const copied = await copyTextToClipboard(prompt)
    if (copied) {
      await toastInfo(translate(getAppLocale(), 'ai.openAiCopiedFallback'))
      return false
    }
  }
  await toastInfo(translate(getAppLocale(), 'ai.openAiUnavailable'))
  return false
}

export async function createHostTask(params: {
  name: string
  content?: string
  owner?: Array<number>
  times?: [string, string]
}): Promise<boolean> {
  const tools = await getHostedTools()
  if (tools && typeof tools.addTask === 'function') {
    try {
      const supported = await tools.isSupported('addTask').catch(() => true)
      if (supported) {
        await tools.addTask({
          name: params.name,
          content: params.content,
          owner: params.owner && params.owner.length > 0 ? params.owner : undefined,
          times: params.times,
        })
        return true
      }
    } catch {
      /* fallback below */
    }
  }

  await toastInfo(translate(getAppLocale(), 'ai.taskHostUnavailable'))
  return false
}

/** 仅在表单存在未保存改动或正在录音时注册 onBeforeClose，防止后台误拦 */
export function useUnsavedGuard(dirty: boolean, message: string): void {
  useEffect(() => {
    if (!dirty) return
    let active = true
    let off: (() => void) | null = null

    void getHostedTools().then((tools) => {
      if (!active || !tools) return
      off = tools.onBeforeClose(() => message)
    })

    return () => {
      active = false
      off?.()
    }
  }, [dirty, message])
}
