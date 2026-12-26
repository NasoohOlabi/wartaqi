import { z } from 'zod'
import { AccessDeniedEvent, NeonRequestError } from '../neon'
import {
  directContactsSchema,
  directConversationSchema,
  directRoomsSchema,
  directTargetSchema,
  historySchema,
  membersSchema,
  pollVoteSchema,
  pollVotersSchema,
  roomsSchema,
  sentMessageSchema,
  type AttachmentKind,
  type ConversationKey,
  type PollDraft,
  type RoomKey,
} from './contracts'

export type ChatSession = { userId: string; signal: AbortSignal }

export async function messagingRequest<Schema extends z.ZodType>(
  { userId, signal }: { userId: string; signal?: AbortSignal },
  path: string,
  schema: Schema,
  body?: unknown,
): Promise<z.output<Schema>> {
  const headers = new Headers({ 'X-User-Id': userId })
  if (body !== undefined && !(body instanceof FormData))
    headers.set('Content-Type', 'application/json')
  const timeout = AbortSignal.timeout(body instanceof FormData ? 185_000 : 30_000)
  const response = await fetch(`/api/messages/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    body: body instanceof FormData || body === undefined ? body : JSON.stringify(body),
    cache: 'no-store',
    credentials: 'same-origin',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  signal?.throwIfAborted()
  if (response.status === 401) window.dispatchEvent(new AccessDeniedEvent(userId, 401))
  if (!response.ok) throw new NeonRequestError(response.status)
  const result = schema.parse(await response.json())
  signal?.throwIfAborted()
  return result
}

export async function readRooms(session: ChatSession) {
  return (await messagingRequest(session, 'rooms', roomsSchema)).rooms
}

export async function readGroupMembers(session: ChatSession, { courseId, groupId }: RoomKey) {
  const query = new URLSearchParams({ courseId, groupId })
  return (await messagingRequest(session, `members?${query}`, membersSchema)).members
}

export async function readDirectRooms(session: ChatSession) {
  return (await messagingRequest(session, 'direct/rooms', directRoomsSchema)).rooms
}

export async function readDirectContacts(session: ChatSession) {
  return (await messagingRequest(session, 'direct/contacts', directContactsSchema)).rooms
}

export async function readDirectTarget(session: ChatSession, studentId: string) {
  const query = new URLSearchParams({ studentId })
  return (await messagingRequest(session, `direct/target?${query}`, directTargetSchema)).room
}

export async function readConversation(session: ChatSession, key: ConversationKey) {
  if ('peerId' in key) {
    const query = new URLSearchParams(key)
    return (await messagingRequest(session, `direct/room?${query}`, directConversationSchema)).room
  }
  const rooms = await readRooms(session)
  return rooms.find((room) => room.courseId === key.courseId && room.groupId === key.groupId)
}

type HistoryPage = { before: number } | { after: number; wait: boolean; polls: string[] }

export async function readHistory(session: ChatSession, room: ConversationKey, page?: HistoryPage) {
  const direct = 'peerId' in room
  const query = new URLSearchParams(room)
  if (page && 'before' in page) query.set('before', String(page.before))
  if (page && 'after' in page) {
    query.set('after', String(page.after))
    if (page.wait) query.set('wait', '1')
    if (!direct && page.polls.length) query.set('polls', page.polls.join(','))
  }
  return messagingRequest(session, `${direct ? 'direct/' : ''}history?${query}`, historySchema)
}

export async function sendMessage(
  session: ChatSession,
  room: RoomKey,
  draft: { id: string; body: string; poll?: PollDraft },
) {
  return (await messagingRequest(session, 'send', sentMessageSchema, { ...room, ...draft })).message
}

export async function sendDirectMessage(
  session: ChatSession,
  peerId: string,
  draft: { id: string; body: string },
) {
  return (await messagingRequest(session, 'direct/send', sentMessageSchema, { peerId, ...draft }))
    .message
}

export async function sendAttachment(
  session: ChatSession,
  room: RoomKey,
  draft: { id: string; body: string; kind: AttachmentKind; file: File },
) {
  const { file, ...metadata } = draft
  const form = new FormData()
  form.set('metadata', JSON.stringify({ ...room, ...metadata }))
  form.set('file', file)
  return (await messagingRequest(session, 'media', sentMessageSchema, form)).message
}

export async function voteInPoll(
  session: ChatSession,
  room: RoomKey,
  id: string,
  choices: number[],
) {
  return (await messagingRequest(session, 'vote', pollVoteSchema, { ...room, id, choices })).poll
}

export async function readPollVoters(session: ChatSession, room: RoomKey, id: string) {
  const query = new URLSearchParams({ courseId: room.courseId, groupId: room.groupId, id })
  return (await messagingRequest(session, `poll-voters?${query}`, pollVotersSchema)).options
}

export function accessDenied(cause: unknown) {
  return cause instanceof NeonRequestError && (cause.status === 401 || cause.status === 403)
}
