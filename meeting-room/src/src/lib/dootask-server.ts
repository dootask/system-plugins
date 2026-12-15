import { readFile } from 'node:fs/promises'
import { getBotConfig, setBotConfig } from '#/lib/repo/settings'
import type { AiCapabilitiesDTO, UserLite } from '#/lib/types'

// 服务端用 @dootask/tools 的 DooTaskClient 与主程序交互：
// 反查应用令牌对应用户、解析参会人昵称、自动发现/创建「会议室」机器人并发送通知卡片，
// 以及调用主程序服务令牌与 AI 语音转写能力。
// 生产环境默认连 http://nginx（可用 DOOTASK_SERVER 覆盖）；不可达时优雅降级，不阻断主流程。

const DEFAULT_BOT_NAME = '会议室'
const TOKEN_TTL_MS = 60_000
const SERVICE_TOKEN_REFRESH_BUFFER_MS = 5 * 60_000
const DEFAULT_MAX_AUDIO_BYTES = 20 * 1024 * 1024

function serverUrl(): string {
  return (process.env.DOOTASK_SERVER || 'http://nginx').replace(/\/+$/, '')
}

function appId(): string {
  return process.env.DOOTASK_APP_ID || 'meeting-room'
}

/** 归一化主程序返回的用户头像路径，避免 iframe 内因内部 origin 或占位符裂图。 */
export function normalizeAvatar(raw?: string): string | undefined {
  if (!raw) return undefined
  let s = raw.trim()
  if (!s) return undefined
  s = s.replace(/^\{\{RemoteURL\}\}\/?/, '/')
  const origin = serverUrl().replace(/\/+$/, '')
  if (origin && s.startsWith(origin)) s = s.slice(origin.length)
  s = s.replace(/^https?:\/\/(nginx|localhost|127\.0\.0\.1)(:\d+)?/i, '')
  return s || undefined
}

type DTClient = {
  get: <T = unknown>(api: string, params?: unknown) => Promise<T>
  post: <T = unknown>(api: string, body?: unknown) => Promise<T>
  sendBotMessage: <T = unknown>(message: {
    userid: number
    text: string
    bot_type?: string
    bot_name?: string
    silence?: boolean
  }) => Promise<T>
  getUserBasic: (userid: number) => Promise<{
    userid: number
    nickname?: string
    email?: string
    userimg?: string
  }>
  getUserInfo: (noCache?: boolean) => Promise<{
    userid: number
    identity?: Array<string>
    nickname?: string
    email?: string
    userimg?: string
  }>
}

async function makeClient(token: string): Promise<DTClient | null> {
  try {
    const mod = await import('@dootask/tools')
    const Ctor = (
      mod as unknown as { DooTaskClient: new (o: unknown) => DTClient }
    ).DooTaskClient
    return new Ctor({ token, server: serverUrl(), timeoutMs: 8000 })
  } catch {
    return null
  }
}

export interface VerifiedUser {
  userid: number
  nickname: string
  email?: string
  avatar?: string
  identity: Array<string>
}

export interface TranscribeAudioInput {
  filePath: string
  filename: string
  mimeType: string
  language?: string
  prompt?: string
  operatorToken?: string | null
}

// 测试注入钩子（生产默认 null）
type TokenVerifierFn = (token: string) => Promise<VerifiedUser | null>
type NotifySenderFn = (
  userid: number,
  text: string,
  operatorToken: string | null,
) => Promise<boolean>
type TranscriberFn = (input: TranscribeAudioInput) => Promise<{ text: string }>
type CapabilitiesFn = (
  operatorToken?: string | null,
) => Promise<AiCapabilitiesDTO>

interface ServerState {
  tokenCache: Map<string, { value: VerifiedUser; expiresAt: number }>
  userCache: Map<number, UserLite>
  serviceToken: { token: string; expiresAt: number } | null
  serviceTokenInFlight: Promise<string | null> | null
  customTokenVerifier: TokenVerifierFn | null
  customNotifySender: NotifySenderFn | null
  customTranscriber: TranscriberFn | null
  customCapabilities: CapabilitiesFn | null
}

const SERVER_STATE_KEY = Symbol.for('meeting-room.server-state')

function serverState(): ServerState {
  const g = globalThis as unknown as Record<symbol, ServerState | undefined>
  return (g[SERVER_STATE_KEY] ??= {
    tokenCache: new Map(),
    userCache: new Map(),
    serviceToken: null,
    serviceTokenInFlight: null,
    customTokenVerifier: null,
    customNotifySender: null,
    customTranscriber: null,
    customCapabilities: null,
  })
}

export function setTokenVerifierForTesting(fn: TokenVerifierFn | null): void {
  const s = serverState()
  s.customTokenVerifier = fn
  s.tokenCache.clear()
}

export function setNotifySenderForTesting(fn: NotifySenderFn | null): void {
  serverState().customNotifySender = fn
}

export function setTranscriberForTesting(fn: TranscriberFn | null): void {
  serverState().customTranscriber = fn
}

export function setCapabilitiesForTesting(fn: CapabilitiesFn | null): void {
  serverState().customCapabilities = fn
}

export function clearServerCachesForTesting(): void {
  const s = serverState()
  s.tokenCache.clear()
  s.userCache.clear()
  s.serviceToken = null
  s.serviceTokenInFlight = null
}

/**
 * 凭应用令牌反查主程序 `/api/users/info` 获取真实用户信息（60s TTL 缓存）。
 * 任意失败返回 null，绝不抛错。
 */
export async function verifyUserToken(
  token: string | null,
): Promise<VerifiedUser | null> {
  if (!token) return null
  const s = serverState()
  if (s.customTokenVerifier) {
    return s.customTokenVerifier(token)
  }

  const now = Date.now()
  const hit = s.tokenCache.get(token)
  if (hit && hit.expiresAt > now) {
    return hit.value
  }

  try {
    const client = await makeClient(token)
    if (!client) return null
    const info = await client.getUserInfo(true)
    const userid = Number(info.userid)
    if (!Number.isFinite(userid) || userid <= 0) return null

    const value: VerifiedUser = {
      userid,
      nickname: info.nickname?.trim() || `用户#${userid}`,
      email: info.email || undefined,
      avatar: normalizeAvatar(info.userimg),
      identity: Array.isArray(info.identity) ? info.identity : [],
    }

    for (const [k, entry] of s.tokenCache) {
      if (entry.expiresAt <= now) s.tokenCache.delete(k)
    }
    s.tokenCache.set(token, { value, expiresAt: now + TOKEN_TTL_MS })
    return value
  } catch (e) {
    console.error('[meeting-room] verifyUserToken failed:', (e as Error).message)
    return null
  }
}

/** 批量解析用户基本信息，失败项自动降级为占位昵称，不阻断业务。 */
export async function resolveUsers(
  ids: Array<number>,
  token: string | null,
): Promise<Record<number, UserLite>> {
  const s = serverState()
  const result: Record<number, UserLite> = {}
  const missing: Array<number> = []

  for (const id of new Set(ids)) {
    if (!Number.isInteger(id) || id <= 0) continue
    const cached = s.userCache.get(id)
    if (cached) result[id] = cached
    else missing.push(id)
  }

  let effectiveToken = token
  if (missing.length > 0 && !effectiveToken) {
    effectiveToken = getBotConfig().token
  }

  if (missing.length > 0 && effectiveToken) {
    const client = await makeClient(effectiveToken)
    if (client) {
      await Promise.all(
        missing.map(async (id) => {
          try {
            const u = await client.getUserBasic(id)
            const lite: UserLite = {
              userid: id,
              nickname: u.nickname?.trim() || `用户#${id}`,
              email: u.email,
              avatar: normalizeAvatar(u.userimg),
            }
            s.userCache.set(id, lite)
            result[id] = lite
          } catch {
            result[id] = { userid: id, nickname: `用户#${id}` }
          }
        }),
      )
    }
  }

  for (const id of missing) {
    if (!(id in result)) {
      result[id] = { userid: id, nickname: `用户#${id}` }
    }
  }
  return result
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

async function fetchBotToken(
  client: DTClient,
  botUserId: number,
): Promise<string | null> {
  try {
    const dlg = await client.post<{ id?: number }>('/api/dialog/open/user', {
      userid: botUserId,
    })
    const dialogId = Number(dlg.id) || null
    if (!dialogId) return null

    await client.post('/api/dialog/msg/sendtext', {
      dialog_id: dialogId,
      text: '/token',
    })

    for (let i = 0; i < 6; i++) {
      await delay(1500)
      const res = await client.get<{
        list?: Array<{
          type?: string
          msg?: { type?: string; data?: { token?: string } }
        }>
      }>('/api/dialog/msg/list', { dialog_id: dialogId, take: 10 })
      const list = Array.isArray(res.list) ? res.list : []
      for (const m of list) {
        if (
          m.type === 'template' &&
          m.msg?.type === '/token' &&
          m.msg.data?.token
        ) {
          return String(m.msg.data.token)
        }
      }
    }
    return null
  } catch (e) {
    console.error('[meeting-room] fetchBotToken failed:', (e as Error).message)
    return null
  }
}

let ensureBotInFlight: Promise<{ userid: number | null; token: string } | null> | null =
  null

/**
 * 查找或创建「会议室」通知机器人并缓存其 token 到 sys_settings.bot_token。
 * 并发触发时合并为单次发现流程；失败返回 null 不阻断主业务。
 */
export async function ensureBot(
  operatorToken: string | null,
): Promise<{ userid: number | null; token: string } | null> {
  const cached = getBotConfig()
  if (cached.token) {
    return { userid: cached.userid, token: cached.token }
  }
  if (!operatorToken) return null

  if (ensureBotInFlight) return ensureBotInFlight

  ensureBotInFlight = (async () => {
    try {
      const client = await makeClient(operatorToken)
      if (!client) return null
      const name = cached.name || DEFAULT_BOT_NAME

      let botId: number | null = null
      try {
        const list = await client.get<{
          list?: Array<{ id?: number; name?: string }>
        }>('/api/users/bot/list')
        const found = (list.list ?? []).find((b) => b.name === name)
        if (found) botId = Number(found.id) || null
      } catch {
        /* 列表查询失败则走新建 */
      }

      if (!botId) {
        const created = await client.post<{ id?: number }>(
          '/api/users/bot/edit',
          { name },
        )
        botId = Number(created.id) || null
      }
      if (!botId) return null

      const token = await fetchBotToken(client, botId)
      if (!token) return null

      setBotConfig({ userid: botId, token, name })
      return { userid: botId, token }
    } catch (e) {
      console.error('[meeting-room] ensureBot failed:', (e as Error).message)
      return null
    } finally {
      ensureBotInFlight = null
    }
  })()

  return ensureBotInFlight
}

/**
 * 以「会议室」机器人身份给目标用户发送 markdown 卡片消息。
 * 优先复用缓存的 bot_token（支持后台定时任务无人值守推送），缺失时用 operatorToken 自动发现/创建。
 * 任何失败仅记日志返回 false，绝不抛错阻断主流程。
 */
export async function notifyUser(
  userid: number,
  text: string,
  operatorToken: string | null = null,
): Promise<boolean> {
  if (!userid || userid <= 0 || !text) return false
  const s = serverState()
  if (s.customNotifySender) {
    return s.customNotifySender(userid, text, operatorToken)
  }

  try {
    const bot = await ensureBot(operatorToken)
    if (bot?.token) {
      const client = await makeClient(bot.token)
      if (client) {
        const dlg = await client.post<{ id?: number }>(
          '/api/dialog/open/user',
          { userid },
        )
        const dialogId = Number(dlg.id) || null
        if (dialogId) {
          await client.post('/api/dialog/msg/sendtext', {
            dialog_id: dialogId,
            text,
            text_type: 'md',
          })
          return true
        }
      }
    }

    // 兜底：若机器人 token 暂未就绪但存在操作人 token，尝试走 sendBotMessage
    if (operatorToken) {
      const client = await makeClient(operatorToken)
      if (client) {
        await client.sendBotMessage({
          userid,
          text,
          bot_name: DEFAULT_BOT_NAME,
        })
        return true
      }
    }

    return false
  } catch (e) {
    console.error('[meeting-room] notifyUser failed:', (e as Error).message)
    return false
  }
}

/**
 * 获取主程序应用服务令牌（dts_...），支持缓存并在到期前 5 分钟自动续期。
 * 未配置 APP_SECRET 或主程序不可达时返回 null，由调用方优雅回退到用户 dta_ 令牌。
 */
export async function getServiceToken(
  forceRefresh = false,
): Promise<string | null> {
  const secret = process.env.APP_SECRET?.trim()
  if (!secret) return null

  const s = serverState()
  const now = Date.now()
  if (
    !forceRefresh &&
    s.serviceToken &&
    s.serviceToken.expiresAt - SERVICE_TOKEN_REFRESH_BUFFER_MS > now
  ) {
    return s.serviceToken.token
  }

  if (s.serviceTokenInFlight && !forceRefresh) {
    return s.serviceTokenInFlight
  }

  let req: Promise<string | null> | null = null
  req = (async (): Promise<string | null> => {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 8000)
      try {
        const res = await fetch(`${serverUrl()}/api/apps/service_token`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ appid: appId(), secret }),
          signal: controller.signal,
        })
        if (!res.ok) {
          console.error(
            `[meeting-room] service_token HTTP ${res.status}`,
          )
          return null
        }
        const payload = (await res.json()) as {
          ret?: number
          msg?: string
          data?: { token?: string; expires_in?: number }
        }
        if (payload.ret !== 1 || !payload.data?.token) {
          console.error(
            '[meeting-room] service_token failed:',
            payload.msg || 'empty token',
          )
          return null
        }
        const expiresInSec = Number(payload.data.expires_in) || 7200
        s.serviceToken = {
          token: String(payload.data.token),
          expiresAt: Date.now() + expiresInSec * 1000,
        }
        return s.serviceToken.token
      } finally {
        clearTimeout(timer)
      }
    } catch (e) {
      console.error(
        '[meeting-room] getServiceToken error:',
        (e as Error).message,
      )
      return null
    } finally {
      if (s.serviceTokenInFlight === req) {
        s.serviceTokenInFlight = null
      }
    }
  })()

  s.serviceTokenInFlight = req
  return req
}

async function resolveAiAuthToken(
  operatorToken?: string | null,
  forceRefreshServiceToken = false,
): Promise<{ token: string; isService: boolean } | null> {
  const svc = await getServiceToken(forceRefreshServiceToken)
  if (svc) return { token: svc, isService: true }
  if (operatorToken) return { token: operatorToken, isService: false }
  return null
}

/**
 * 查询主程序 AI 语音转写能力（GET /api/apps/ai/capabilities）。
 * 主程序不可达、未安装 AI 插件或未配置语音模型时返回安全默认值，绝不抛错崩溃。
 */
export async function getAiCapabilities(
  operatorToken?: string | null,
): Promise<AiCapabilitiesDTO> {
  const s = serverState()
  if (s.customCapabilities) {
    return s.customCapabilities(operatorToken)
  }

  const fallback: AiCapabilitiesDTO = {
    aiInstalled: false,
    voiceConfigured: false,
    maxAudioBytes: 0,
    hostUpgradeRequired: false,
  }

  const attempt = async (
    forceRefresh: boolean,
  ): Promise<{ retryable401: boolean; result: AiCapabilitiesDTO }> => {
    const auth = await resolveAiAuthToken(operatorToken, forceRefresh)
    if (!auth) return { retryable401: false, result: fallback }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 8000)
    try {
      const res = await fetch(`${serverUrl()}/api/apps/ai/capabilities`, {
        method: 'GET',
        headers: { authorization: `Bearer ${auth.token}` },
        signal: controller.signal,
      })
      if (res.status === 401 && auth.isService && !forceRefresh) {
        return { retryable401: true, result: fallback }
      }
      if (res.status === 404) {
        return {
          retryable401: false,
          result: { ...fallback, hostUpgradeRequired: true },
        }
      }
      if (!res.ok) return { retryable401: false, result: fallback }

      const payload = (await res.json()) as {
        ret?: number
        data?: {
          ai_installed?: boolean
          voice_configured?: boolean
          max_audio_bytes?: number
        }
      }
      if (payload.ret !== 1 || !payload.data) {
        return { retryable401: false, result: fallback }
      }

      const maxBytes = Number(payload.data.max_audio_bytes)
      return {
        retryable401: false,
        result: {
          aiInstalled: Boolean(payload.data.ai_installed),
          voiceConfigured: Boolean(payload.data.voice_configured),
          maxAudioBytes:
            Number.isFinite(maxBytes) && maxBytes > 0
              ? maxBytes
              : payload.data.voice_configured
                ? DEFAULT_MAX_AUDIO_BYTES
                : 0,
          hostUpgradeRequired: false,
        },
      }
    } catch {
      return { retryable401: false, result: fallback }
    } finally {
      clearTimeout(timer)
    }
  }

  const first = await attempt(false)
  if (first.retryable401) {
    const second = await attempt(true)
    return second.result
  }
  return first.result
}

/**
 * 调用主程序语音转写接口（POST /api/apps/ai/transcribe）。
 * 优先使用 dts_ 服务令牌，未注入 APP_SECRET 时回退使用用户 dta_ 令牌。
 * 失败时抛出明确中文提示 Error，由调用方记录 failed 状态并支持重试。
 */
export async function transcribeAudio(
  input: TranscribeAudioInput,
): Promise<{ text: string }> {
  const s = serverState()
  if (s.customTranscriber) {
    return s.customTranscriber(input)
  }

  let fileBuf: Buffer
  try {
    fileBuf = await readFile(input.filePath)
  } catch {
    throw new Error('读取待转写音频文件失败，文件可能已被移除')
  }

  const invoke = async (
    forceRefresh: boolean,
  ): Promise<{ retryable401: boolean; text: string }> => {
    const auth = await resolveAiAuthToken(input.operatorToken, forceRefresh)
    if (!auth) {
      throw new Error(
        '未配置应用密钥或有效的访问令牌，无法调用主程序语音转写服务',
      )
    }

    const form = new FormData()
    const blob = new Blob([new Uint8Array(fileBuf)], {
      type: input.mimeType || 'application/octet-stream',
    })
    form.append('file', blob, input.filename || 'audio.webm')
    if (input.language?.trim()) {
      form.append('language', input.language.trim())
    }
    if (input.prompt?.trim()) {
      form.append('prompt', input.prompt.trim())
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 180_000)
    try {
      const res = await fetch(`${serverUrl()}/api/apps/ai/transcribe`, {
        method: 'POST',
        headers: { authorization: `Bearer ${auth.token}` },
        body: form,
        signal: controller.signal,
      })

      if (res.status === 401 && auth.isService && !forceRefresh) {
        return { retryable401: true, text: '' }
      }

      interface TranscribePayload {
        ret?: number
        msg?: string
        message?: string
        error?: string | { message?: string }
        data?: {
          text?: string
          msg?: string
          message?: string
          error?: string | { message?: string }
          data?: {
            msg?: string
            message?: string
            error?: string | { message?: string }
          }
        }
      }
      const extractDetail = (p: TranscribePayload | null): string => {
        if (!p) return ''
        const pickErr = (v: unknown): string => {
          if (typeof v === 'string') return v.trim()
          if (v && typeof v === 'object') {
            const obj = v as Record<string, unknown>
            if (typeof obj.message === 'string' && obj.message.trim()) {
              return obj.message.trim()
            }
            if (typeof obj.msg === 'string' && obj.msg.trim()) {
              return obj.msg.trim()
            }
          }
          return ''
        }
        const candidates = [
          pickErr(p.data?.error),
          pickErr(p.data?.data?.error),
          pickErr(p.data?.message),
          pickErr(p.data?.msg),
          pickErr(p.data?.data?.message),
          pickErr(p.data?.data?.msg),
          pickErr(p.error),
          typeof p.message === 'string' ? p.message.trim() : '',
          typeof p.msg === 'string' ? p.msg.trim() : '',
        ].filter(Boolean)
        const baseMsg = typeof p.msg === 'string' ? p.msg.trim() : ''
        const detail =
          candidates.find(
            (c) =>
              c !== baseMsg && c !== '语音转文字失败' && c !== '语音转写失败',
          ) ??
          candidates.at(0) ??
          ''
        if (!detail) return ''
        const clipped =
          detail.length > 180 ? `${detail.slice(0, 180).trimEnd()}…` : detail
        if (
          clipped.startsWith('语音转写') ||
          clipped.startsWith('语音转文字') ||
          clipped.startsWith('请先') ||
          clipped.startsWith('主程序')
        ) {
          return clipped
        }
        return `语音转写失败：${clipped}`
      }

      let payload: TranscribePayload | null = null
      try {
        payload = (await res.json()) as TranscribePayload
      } catch {
        payload = null
      }

      if (!res.ok) {
        if (res.status === 404) {
          throw new Error(
            '当前 DooTask 主程序版本暂不支持插件语音转写，请先升级主程序后再试',
          )
        }
        const formatted = extractDetail(payload)
        if (formatted) {
          throw new Error(formatted)
        }
        if (res.status === 503) {
          throw new Error('主程序未安装 AI 插件或未配置语音转写模型')
        }
        if (res.status === 413) {
          throw new Error('音频片段超出主程序转写大小限制')
        }
        throw new Error(`语音转写服务返回异常（HTTP ${res.status}）`)
      }

      if (!payload || payload.ret !== 1) {
        const formatted = extractDetail(payload)
        throw new Error(
          formatted || '主程序未配置语音转写模型或转写服务调用失败',
        )
      }

      return {
        retryable401: false,
        text: String(payload.data?.text ?? '').trim(),
      }
    } catch (e) {
      if (e instanceof Error) {
        if (e.name === 'AbortError') {
          throw new Error('语音转写请求超时，请稍后重试')
        }
        if (
          e.message.startsWith('语音转写') ||
          e.message.startsWith('语音转文字') ||
          e.message.startsWith('请先') ||
          e.message.startsWith('主程序') ||
          e.message.startsWith('当前 DooTask') ||
          e.message.startsWith('未配置') ||
          e.message.startsWith('音频片段')
        ) {
          throw e
        }
        throw new Error(`无法连接主程序语音转写服务：${e.message}`)
      }
      throw new Error('无法连接主程序语音转写服务，请稍后重试')
    } finally {
      clearTimeout(timer)
    }
  }

  const first = await invoke(false)
  if (first.retryable401) {
    const second = await invoke(true)
    return { text: second.text }
  }
  return { text: first.text }
}
