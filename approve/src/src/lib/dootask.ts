import { useEffect, useState } from 'react'
import { getLocale } from '#/lib/api'
import { translate } from '#/lib/i18n/translate'

// 前端侧 @dootask/tools 封装。SDK 依赖 window，一律动态 import，避免测试/SSR 阶段触碰。

export interface DooTaskUser {
  userid: number
  nickname?: string
  email?: string
  userimg?: string
  [key: string]: unknown
}

export type DooTaskStatus = 'loading' | 'ready' | 'standalone' | 'error'

export interface DooTaskState {
  status: DooTaskStatus
  user: DooTaskUser | null
}

function loadTools() {
  return import('@dootask/tools')
}

function applyTheme(theme: string) {
  const dark = theme === 'dark'
  const root = document.documentElement
  root.classList.toggle('dark', dark)
  root.classList.toggle('light', !dark)
  root.style.colorScheme = dark ? 'dark' : 'light'
}

// 握手只做一次，多个组件共用结果。
let connecting: Promise<DooTaskState> | null = null

function connect(): Promise<DooTaskState> {
  connecting ??= (async (): Promise<DooTaskState> => {
    const tools = await loadTools()
    if (!(await tools.isHosted())) return { status: 'standalone', user: null }
    try {
      applyTheme(await tools.getTheme())
      tools.onThemeChange(applyTheme)
      const user = (await tools.getUserInfo()) as unknown as DooTaskUser
      return { status: 'ready', user }
    } catch {
      return { status: 'error', user: null }
    }
  })().catch((): DooTaskState => ({ status: 'standalone', user: null }))
  return connecting
}

/**
 * 与宿主握手，取当前用户并让页面主题跟随宿主。
 */
export function useDooTask(): DooTaskState {
  const [state, setState] = useState<DooTaskState>({
    status: 'loading',
    user: null,
  })

  useEffect(() => {
    let cancelled = false
    void connect().then((next) => {
      if (!cancelled) setState(next)
    })
    return () => {
      cancelled = true
    }
  }, [])

  return state
}

/** 订阅宿主语言变化（握手后同步一次当前语言并监听热切换）。 */
export function connectHostLanguage(
  onChange: (lang: string) => void,
): () => void {
  let cancelled = false
  let off: (() => void) | undefined
  void loadTools()
    .then(async (tools) => {
      if (cancelled || !(await tools.isHosted())) return
      try {
        const lang = await tools.getLanguage()
        if (!cancelled && lang) onChange(lang)
      } catch {
        /* 忽略 */
      }
      if (!cancelled) {
        off = tools.onLanguageChange((next) => {
          if (next) onChange(next)
        })
      }
    })
    .catch(() => {
      /* 非宿主环境忽略 */
    })
  return () => {
    cancelled = true
    off?.()
  }
}

/** 独立模式下的轻量降级 Toast（宿主内走 tools.toast.*）。 */
function showFallbackToast(
  message: string,
  tone: 'success' | 'warning' | 'error' | 'info' = 'info',
): void {
  if (typeof document === 'undefined') return
  const el = document.createElement('div')
  el.setAttribute('role', 'status')
  el.textContent = message
  el.style.cssText = [
    'position:fixed',
    'left:50%',
    'top:calc(var(--overlay-top, 0px) + 16px)',
    'transform:translateX(-50%)',
    'z-index:9999',
    'max-width:min(90vw, 420px)',
    'padding:8px 14px',
    'border-radius:10px',
    'font-size:13px',
    'font-weight:500',
    'box-shadow:var(--overlay-shadow)',
    'background:var(--overlay)',
    tone === 'error'
      ? 'color:var(--danger-text)'
      : tone === 'warning'
        ? 'color:var(--warning-text)'
        : tone === 'success'
          ? 'color:var(--primary-text)'
          : 'color:var(--text)',
    'pointer-events:none',
    'transition:opacity 180ms ease',
  ].join(';')
  document.body.appendChild(el)
  window.setTimeout(() => {
    el.style.opacity = '0'
    window.setTimeout(() => el.remove(), 200)
  }, 2400)
}

export async function toastSuccess(message: string): Promise<void> {
  try {
    const tools = await loadTools()
    if (await tools.isHosted()) {
      await tools.toast.success(message)
      return
    }
  } catch {
    /* 降级 */
  }
  showFallbackToast(message, 'success')
}

export async function toastError(message: string): Promise<void> {
  try {
    const tools = await loadTools()
    if (await tools.isHosted()) {
      await tools.toast.error(message)
      return
    }
  } catch {
    /* 降级 */
  }
  showFallbackToast(message, 'error')
}

export async function warnMessage(message: string): Promise<void> {
  try {
    const tools = await loadTools()
    if (await tools.isHosted()) {
      await tools.toast.warning(message)
      return
    }
  } catch {
    /* 降级 */
  }
  showFallbackToast(message, 'warning')
}

/** 重要操作确认：宿主内使用原生 dialog.confirm，独立环境降级 confirm。 */
export async function confirmAction(
  content: string,
  title?: string,
): Promise<boolean> {
  title = title ?? translate(getLocale(), 'common.confirmTitle')
  try {
    const tools = await loadTools()
    if (await tools.isHosted()) {
      return await tools.dialog.confirm({ title, content })
    }
  } catch {
    /* 取不到 SDK 时落到下方回退 */
  }
  return typeof window === 'undefined'
    ? true
    : window.confirm(`${title}\n${content}`)
}

/** 预览图片（多图可左右切换）：宿主内走原生 previewImage，独立模式新窗口打开。 */
export async function previewImage(
  urls: Array<string>,
  index = 0,
): Promise<void> {
  if (urls.length === 0 || typeof window === 'undefined') return
  const absolute = urls.map((u) => new URL(u, window.location.href).href)
  try {
    const tools = await loadTools()
    if (await tools.isHosted()) {
      await tools.previewImage(absolute, index)
      return
    }
  } catch {
    /* 取不到 SDK 时落到下方回退 */
  }
  window.open(absolute[index] ?? absolute[0], '_blank')
}

/** 打开用户资料卡片；不在宿主或旧版不支持时静默跳过。 */
export async function openUserCard(userid: number): Promise<void> {
  try {
    const tools = await loadTools()
    if ((await tools.isHosted()) && (await tools.isSupported('openUserCard'))) {
      await tools.openUserCard(userid)
    }
  } catch {
    /* 忽略 */
  }
}

/** 未保存表单离开守卫（仅 dirty 时注册 onBeforeClose，保存/关闭/卸载时立即注销）。 */
export function useBeforeCloseGuard(dirty: boolean, message?: string): void {
  useEffect(() => {
    if (!dirty) return
    let cancelled = false
    let off: (() => void) | undefined
    void loadTools()
      .then(async (tools) => {
        if (cancelled || !(await tools.isHosted())) return
        off = tools.onBeforeClose(() => message || false)
      })
      .catch(() => {
        /* 忽略 */
      })
    return () => {
      cancelled = true
      off?.()
    }
  }, [dirty, message])
}
