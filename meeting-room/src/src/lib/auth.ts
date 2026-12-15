import { verifyUserToken } from '#/lib/dootask-server'
import type { AuthUser } from '#/lib/types'

/** 解析环境变量 MEETING_ROOM_ADMIN_USER_IDS 指定的管理员名单。 */
export function getConfiguredAdminIds(): Array<number> {
  return (process.env.MEETING_ROOM_ADMIN_USER_IDS || '')
    .split(',')
    .map((s) => Number.parseInt(s.trim(), 10))
    .filter((n) => Number.isInteger(n) && n > 0)
}

function isAdminUser(
  userid: number,
  identity: Array<string>,
  configuredAdmins: Array<number>,
): boolean {
  if (configuredAdmins.length > 0) {
    return configuredAdmins.includes(userid)
  }
  return identity.includes('admin')
}

/** 仅认 Authorization: Bearer <token>，不信任客户端自报的 x-user-id 等头。 */
export function tokenFrom(request: Request): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')
  return m ? m[1] : null
}

/**
 * 仅供音频流播放路由使用：优先取 Authorization: Bearer，其次取查询参数 ?token=，
 * 以便 <audio src="...?token=..."> 在浏览器中直接拉流与 Range 拖动。
 */
export function tokenFromHeaderOrQuery(request: Request): string | null {
  const headerToken = tokenFrom(request)
  if (headerToken) return headerToken
  try {
    const url = new URL(request.url)
    const queryToken = url.searchParams.get('token')?.trim()
    return queryToken || null
  } catch {
    return null
  }
}

export function unauthorized(error = '未提供有效的身份令牌'): Response {
  return Response.json({ error, code: 'UNAUTHORIZED' }, { status: 401 })
}

export function forbidden(error = '仅管理员可执行此操作'): Response {
  return Response.json({ error, code: 'FORBIDDEN' }, { status: 403 })
}

export function badRequest(
  error: string,
  code = 'BAD_REQUEST',
  details?: unknown,
): Response {
  const body: Record<string, unknown> = { error, code }
  if (details !== undefined) body.details = details
  return Response.json(body, { status: 400 })
}

export function notFound(error = '资源不存在', code = 'NOT_FOUND'): Response {
  return Response.json({ error, code }, { status: 404 })
}

/**
 * 鉴权并解析当前请求用户：
 * - 带 Bearer token 时通过 DooTaskClient 调主程序 users/info 反查真实身份（60s TTL 缓存），无效返回 401
 * - 无 token 时：
 *   - 生产环境（NODE_ENV === 'production'）返回 401
 *   - 本地开发（NODE_ENV !== 'production'）降级为本地演示管理员，便于脱离宿主调试与测试
 */
async function resolveUserFromToken(
  token: string | null,
): Promise<AuthUser | Response> {
  const configuredAdmins = getConfiguredAdminIds()

  if (token) {
    const verified = await verifyUserToken(token)
    if (!verified) {
      return unauthorized('身份令牌无效或已过期')
    }
    return {
      userid: verified.userid,
      nickname: verified.nickname,
      email: verified.email,
      avatar: verified.avatar,
      isAdmin: isAdminUser(
        verified.userid,
        verified.identity,
        configuredAdmins,
      ),
    }
  }

  if (process.env.NODE_ENV !== 'production') {
    const fallbackId = configuredAdmins[0] ?? 1
    return {
      userid: fallbackId,
      nickname: '演示管理员',
      email: 'demo@local',
      avatar: '',
      isAdmin: true,
    }
  }

  return unauthorized('未提供有效的身份令牌')
}

export async function requireUser(
  request: Request,
): Promise<AuthUser | Response> {
  return resolveUserFromToken(tokenFrom(request))
}

/** 仅供音频流播放接口使用：支持 Authorization: Bearer 与 ?token= 鉴权。 */
export async function requireUserWithQueryToken(
  request: Request,
): Promise<AuthUser | Response> {
  return resolveUserFromToken(tokenFromHeaderOrQuery(request))
}

/** 要求当前请求为管理员，否则返回 401 / 403 Response。 */
export async function requireAdmin(
  request: Request,
): Promise<AuthUser | Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth
  if (!auth.isAdmin) {
    return forbidden('仅管理员可执行此操作')
  }
  return auth
}

/** 安全解析 JSON 请求体，失败返回 null。 */
export async function readJson<T = Record<string, unknown>>(
  request: Request,
): Promise<T | null> {
  try {
    return (await request.json()) as T
  } catch {
    return null
  }
}
