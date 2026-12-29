import {
  MessagingRequestError,
  mergeMessages,
  messageTarget,
  parseRoomMessage,
  readDirectContacts as sanadDirectContacts,
  readDirectHistory,
  readDirectRoom,
  readDirectRooms as sanadDirectRooms,
  readGroupMembers as sanadGroupMembers,
  readPollVoters as sanadPollVoters,
  readRoomHistory,
  sendDirectMessage as sanadDirectSend,
  sendRoomMessage,
  voteInPoll as sanadVote,
  type HistoryPage,
  type MessageSession,
} from '@nasooholabi/sanad-core/messaging'
import { z } from 'zod'
import { AccessDeniedEvent, captureAccountRequestScope, NeonRequestError } from '../sanadQuery'
import {
  directContactsSchema,
  directTargetSchema,
  roomsSchema,
  sentMessageSchema,
  type AttachmentKind,
  type ConversationKey,
  type MessagePoll,
  type PollDraft,
  type RoomKey,
} from './contracts'
import { confirmsAttachment } from './draft'

export type ChatSession = { userId: string; signal: AbortSignal }

export function scopedMessagingTransport(userId: string) {
  const isCurrent = captureAccountRequestScope(userId)
  function assertCurrent() {
    if (!isCurrent()) throw new DOMException('The messaging account changed', 'AbortError')
  }
  return {
    assertCurrent,
    isCurrent,
    async fetch(input: string, init: RequestInit) {
      assertCurrent()
      const response = await globalThis.fetch(input, init)
      assertCurrent()
      return response
    },
    onUnauthorized() {
      if (isCurrent()) window.dispatchEvent(new AccessDeniedEvent(userId, 401))
    },
  }
}

async function sharedRequest<Value>(
  session: ChatSession,
  operation: (session: MessageSession) => Promise<Value>,
) {
  session.signal.throwIfAborted()
  const transport = scopedMessagingTransport(session.userId)
  try {
    const result = await operation({ ...session, ...transport })
    session.signal.throwIfAborted()
    transport.assertCurrent()
    return result
  } catch (cause) {
    if (cause instanceof MessagingRequestError) throw new NeonRequestError(cause.status)
    throw cause
  }
}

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
  const lifetime = signal ? AbortSignal.any([signal, timeout]) : timeout
  lifetime.throwIfAborted()
  const transport = scopedMessagingTransport(userId)
  const response = await transport.fetch(`/api/messages/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    body: body instanceof FormData || body === undefined ? body : JSON.stringify(body),
    cache: 'no-store',
    credentials: 'same-origin',
    redirect: 'error',
    signal: lifetime,
  })
  lifetime.throwIfAborted()
  if (response.status === 401) transport.onUnauthorized()
  if (!response.ok) throw new NeonRequestError(response.status)
  const result = schema.parse(await response.json())
  lifetime.throwIfAborted()
  transport.assertCurrent()
  return result
}

export async function readRooms(session: ChatSession) {
  // The group-info header needs Wartaqi's activeStudentCount extension.
  return (await messagingRequest(session, 'rooms', roomsSchema)).rooms.map((room) => ({
    ...room,
    courseId: room.courseId.toLowerCase(),
    groupId: room.groupId.toLowerCase(),
  }))
}

export async function readGroupMembers(session: ChatSession, { courseId, groupId }: RoomKey) {
  return sharedRequest(session, (active) => sanadGroupMembers(active, { courseId, groupId }))
}

export async function readDirectRooms(session: ChatSession) {
  return sharedRequest(session, sanadDirectRooms)
}

export async function readDirectContacts(session: ChatSession) {
  const rooms = await sharedRequest(session, sanadDirectContacts)
  return directContactsSchema.parse({ rooms }).rooms
}

export async function readDirectTarget(session: ChatSession, studentId: string) {
  const query = new URLSearchParams({ studentId: z.uuid().parse(studentId).toLowerCase() })
  const { room } = await messagingRequest(session, `direct/target?${query}`, directTargetSchema)
  return room && { ...room, peerId: room.peerId.toLowerCase() }
}

export async function readConversation(session: ChatSession, key: ConversationKey) {
  if ('peerId' in key) return sharedRequest(session, (active) => readDirectRoom(active, key.peerId))
  const target = messageTarget(key)
  if (!target) throw new TypeError('Invalid course room')
  const rooms = await readRooms(session)
  return rooms.find((room) => room.courseId === target.courseId && room.groupId === target.groupId)
}

export async function readHistory(session: ChatSession, room: ConversationKey, page?: HistoryPage) {
  const history = await sharedRequest(session, async (active) =>
    'peerId' in room
      ? { ...(await readDirectHistory(active, room.peerId, page)), pollUpdates: [] }
      : readRoomHistory(active, room, page),
  )
  return { ...history, messages: mergeMessages([], history.messages) }
}

export async function sendMessage(
  session: ChatSession,
  room: RoomKey,
  draft: { id: string; body: string; poll?: PollDraft },
) {
  return sharedRequest(session, (active) => sendRoomMessage(active, room, draft))
}

export async function sendDirectMessage(
  session: ChatSession,
  peerId: string,
  draft: { id: string; body: string },
) {
  return sharedRequest(session, (active) => sanadDirectSend(active, peerId, draft))
}

export async function sendAttachment(
  session: ChatSession,
  room: RoomKey,
  draft: { id: string; body: string; kind: AttachmentKind; file: File },
) {
  const { file, ...metadata } = draft
  const target = messageTarget(room)
  if (!target) throw new TypeError('Invalid course room')
  const form = new FormData()
  form.set('metadata', JSON.stringify({ ...target, ...metadata }))
  form.set('file', file)
  // Rust sniffs the saved MIME type from bytes. The browser's claimed type is advisory.
  const response = await messagingRequest(session, 'media', sentMessageSchema, form)
  const message = parseRoomMessage(response.message)
  if (
    !message.mine ||
    message.id !== draft.id ||
    message.body !== draft.body ||
    !confirmsAttachment(message.attachment, draft.kind, file)
  ) {
    throw new TypeError('Unexpected attachment receipt')
  }
  return message
}

export async function voteInPoll(
  session: ChatSession,
  room: RoomKey,
  id: string,
  poll: MessagePoll,
  choices: number[],
) {
  const saved = await sharedRequest(session, (active) => sanadVote(active, room, id, poll, choices))
  if (
    saved.selected.length !== choices.length ||
    !saved.selected.every((choice) => choices.includes(choice)) ||
    saved.multiple !== poll.multiple ||
    saved.question !== poll.question ||
    saved.options.length !== poll.options.length ||
    !saved.options.every(({ label }, index) => label === poll.options[index].label)
  ) {
    throw new TypeError('Unexpected ballot receipt')
  }
  return saved
}

export async function readPollVoters(session: ChatSession, room: RoomKey, id: string) {
  return sharedRequest(session, (active) => sanadPollVoters(active, room, id))
}

export function accessDenied(cause: unknown) {
  return cause instanceof NeonRequestError && (cause.status === 401 || cause.status === 403)
}
