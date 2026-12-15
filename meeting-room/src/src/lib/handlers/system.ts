import { badRequest, readJson, requireAdmin, requireUser } from '#/lib/auth'
import { errorResponse } from '#/lib/errors'
import { getGlobalSettings, updateGlobalSettings } from '#/lib/repo/settings'
import type { GlobalSettings } from '#/lib/types'

export async function handleGetMe(request: Request): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth
  try {
    const settings = getGlobalSettings()
    return Response.json({
      user: {
        userid: auth.userid,
        nickname: auth.nickname,
        email: auth.email ?? '',
        avatar: auth.avatar ?? '',
        isAdmin: auth.isAdmin,
      },
      settings,
      version: process.env.MEETING_ROOM_VERSION || '0.1.0',
    })
  } catch (err) {
    return errorResponse(err)
  }
}

export async function handleGetSettings(request: Request): Promise<Response> {
  const auth = await requireAdmin(request)
  if (auth instanceof Response) return auth
  try {
    return Response.json({ settings: getGlobalSettings() })
  } catch (err) {
    return errorResponse(err)
  }
}

export async function handlePatchSettings(request: Request): Promise<Response> {
  const auth = await requireAdmin(request)
  if (auth instanceof Response) return auth
  const body = await readJson<Partial<GlobalSettings>>(request)
  if (!body || typeof body !== 'object') {
    return badRequest('请求体必须为合法的 JSON 对象', 'INVALID_BODY')
  }
  try {
    const settings = updateGlobalSettings(body)
    return Response.json({ settings })
  } catch (err) {
    return errorResponse(err)
  }
}
