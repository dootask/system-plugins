import { badRequest, readJson, requireAdmin, requireUser } from '#/lib/auth'
import { errorResponse } from '#/lib/errors'
import {
  createRoom,
  deleteRoom,
  listRooms,
  updateRoom,
} from '#/lib/repo/rooms'
import type { CreateRoomInput, UpdateRoomInput } from '#/lib/types'

function parsePositiveId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null
  const n = Number.parseInt(raw, 10)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

export async function handleListRooms(request: Request): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth
  try {
    const url = new URL(request.url)
    const includeDisabled =
      auth.isAdmin && url.searchParams.get('includeDisabled') === '1'
    const items = listRooms({
      includeDisabled,
      includeDisplayToken: auth.isAdmin,
    })
    return Response.json({ items })
  } catch (err) {
    return errorResponse(err)
  }
}

export async function handleCreateRoom(request: Request): Promise<Response> {
  const auth = await requireAdmin(request)
  if (auth instanceof Response) return auth
  const body = await readJson<CreateRoomInput>(request)
  if (!body || typeof body !== 'object') {
    return badRequest('请求体必须为合法的 JSON 对象', 'INVALID_BODY')
  }
  try {
    const item = createRoom(body, auth.userid)
    return Response.json({ item }, { status: 201 })
  } catch (err) {
    return errorResponse(err)
  }
}

export async function handleUpdateRoom(
  request: Request,
  rawId: string,
): Promise<Response> {
  const auth = await requireAdmin(request)
  if (auth instanceof Response) return auth
  const id = parsePositiveId(rawId)
  if (!id) return badRequest('无效的会议室 ID', 'INVALID_ID')
  const body = await readJson<UpdateRoomInput>(request)
  if (!body || typeof body !== 'object') {
    return badRequest('请求体必须为合法的 JSON 对象', 'INVALID_BODY')
  }
  try {
    const item = updateRoom(id, body)
    return Response.json({ item })
  } catch (err) {
    return errorResponse(err)
  }
}

export async function handleDeleteRoom(
  request: Request,
  rawId: string,
): Promise<Response> {
  const auth = await requireAdmin(request)
  if (auth instanceof Response) return auth
  const id = parsePositiveId(rawId)
  if (!id) return badRequest('无效的会议室 ID', 'INVALID_ID')
  try {
    deleteRoom(id)
    return Response.json({ ok: true })
  } catch (err) {
    return errorResponse(err)
  }
}
