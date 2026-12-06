import { z } from 'zod'
import { AccessDeniedEvent, NeonRequestError } from '../neon'
import { historySchema, roomsSchema, sentMessageSchema, type RoomKey } from './contracts'

export type ChatSession = { userId: string; signal: AbortSignal }

export async function messagingRequest<Schema extends z.ZodType>(
  session: ChatSession,
  path: string,
  schema: Schema,
  body?: unknown,
): Promise<z.output<Schema>> {
  const headers = new Headers({ 'X-User-Id': session.userId })
  if (body !== undefined) headers.set('Content-Type', 'application/json')
  const response = await fetch(`/api/messages/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
    credentials: 'same-origin',
    signal: AbortSignal.any([session.signal, AbortSignal.timeout(30_000)]),
  })
  session.signal.throwIfAborted()
  if (response.status === 401) window.dispatchEvent(new AccessDeniedEvent(session.userId, 401))
  if (!response.ok) throw new NeonRequestError(response.status)
  const result = schema.parse(await response.json())
  session.signal.throwIfAborted()
  return result
}

export async function readRooms(session: ChatSession) {
  return (await messagingRequest(session, 'rooms', roomsSchema)).rooms
}

type HistoryPage = { before: number } | { after: number; wait: boolean }

export async function readHistory(session: ChatSession, room: RoomKey, page?: HistoryPage) {
  const query = new URLSearchParams({ courseId: room.courseId, groupId: room.groupId })
  if (page && 'before' in page) query.set('before', String(page.before))
  if (page && 'after' in page) {
    query.set('after', String(page.after))
    if (page.wait) query.set('wait', '1')
  }
  return messagingRequest(session, `history?${query}`, historySchema)
}

export async function sendMessage(
  session: ChatSession,
  room: RoomKey,
  draft: { id: string; body: string },
) {
  return (await messagingRequest(session, 'send', sentMessageSchema, { ...room, ...draft })).message
}

export function accessDenied(cause: unknown) {
  return cause instanceof NeonRequestError && (cause.status === 401 || cause.status === 403)
}
