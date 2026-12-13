import { z } from 'zod'
import { AccessDeniedEvent } from './neon'
import type { Language } from './useLanguage'

export const ASSISTANT_QUESTION_LIMIT = 1000
export const ASSISTANT_CHAT_TITLE_LIMIT = 80

const assistantTimestamp = z.iso.datetime({ offset: true })
const assistantRatingSchema = z.enum(['up', 'down']).nullable()
const attendanceSessionLinkSchema = z.object({
  courseId: z.uuid(),
  date: z.iso.date(),
  page: z.never().optional(),
})
const attendancePageLinkSchema = z.strictObject({
  page: z.literal('attendance'),
  courseId: z.uuid().optional(),
})
const attendanceLinkSchema = z.union([attendanceSessionLinkSchema, attendancePageLinkSchema])
const attendanceLink = attendanceLinkSchema.optional().catch(undefined)
const answerFeedback = {
  feedbackId: z.uuid().optional(),
  rating: assistantRatingSchema.optional(),
}

const assistantChatSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  preview: z.string(),
  updatedAt: assistantTimestamp,
  pinned: z.boolean(),
  archived: z.boolean(),
  revision: z.number().int().positive(),
})
const assistantChatMessageSchema = z.object({
  kind: z.enum(['question', 'answer', 'proposal', 'report']),
  text: z.string(),
  at: assistantTimestamp,
  attendanceLink,
  ...answerFeedback,
})
const assistantChatListSchema = z.object({ chats: z.array(assistantChatSchema) })
const assistantChatChangeSchema = z.object({ chat: assistantChatSchema })
const assistantChatOpenSchema = assistantChatChangeSchema.extend({
  messages: z.array(assistantChatMessageSchema),
})
const assistantChatDeleteSchema = z.object({ deleted: z.literal(true) })

export type AssistantChat = z.infer<typeof assistantChatSchema>
export type AssistantChatMessage = z.infer<typeof assistantChatMessageSchema>
export type AssistantAttendanceLink = z.infer<typeof attendanceLinkSchema>
export type AssistantChatAction =
  | { action: 'rename'; title: string }
  | { action: 'pin'; pinned: boolean }
  | { action: 'archive'; archived: boolean }
  | { action: 'delete' }

const assistantSavedTurnSchema = z.object({ chat: assistantChatSchema.optional() })
const assistantAnswerSchema = assistantSavedTurnSchema.extend({
  kind: z.literal('answer'),
  text: z.string().min(1),
  attendanceLink,
  ...answerFeedback,
})
const assistantApprovalSchema = assistantSavedTurnSchema.extend({
  kind: z.literal('approval'),
  text: z.string().min(1),
  approvalId: z.string().min(1),
})
const assistantReportSchema = assistantSavedTurnSchema.extend({
  kind: z.literal('report'),
  base64: z.base64().min(8),
})
const assistantResponseSchema = z.discriminatedUnion('kind', [
  assistantAnswerSchema,
  assistantApprovalSchema,
  assistantReportSchema,
])

const answerRatedSchema = z.object({ ok: z.literal(true) })
const qualityCount = z.number().int().nonnegative()
const qualityCounts = z.object({
  turns: qualityCount,
  flagged: qualityCount,
  up: qualityCount,
  down: qualityCount,
})
const qualitySummarySchema = qualityCounts.extend({
  days: z.literal(7),
  groups: z.array(z.object({ signal: z.string(), count: qualityCount })),
  daily: z.array(qualityCounts.extend({ date: z.iso.date() })).length(7),
})

const assistantSelectionSchema = z.object({
  model: z.string().min(1),
  effort: z.string().min(1),
  mode: z.string().min(1),
})
const assistantModelOptionSchema = z.object({
  model: assistantSelectionSchema.shape.model,
  efforts: z.array(assistantSelectionSchema.shape.effort),
  modes: z.array(assistantSelectionSchema.shape.mode),
})
const assistantUsageSchema = z.object({
  date: z.iso.date(),
  channel: z.enum(['site', 'telegram']),
  model: assistantSelectionSchema.shape.model,
  requests: z.number().int().nonnegative(),
  meteredRequests: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  reasoningTokens: z.number().int().nonnegative(),
})
const assistantSettingsSchema = z.object({
  revision: z.number().int().nonnegative(),
  defaultSelection: assistantSelectionSchema.nullable(),
  selection: assistantSelectionSchema.nullable(),
  options: z.array(assistantModelOptionSchema),
  usage: z.array(assistantUsageSchema),
  today: z.iso.date(),
})
const readSettingsSchema = z.object({ action: z.literal('read') })
const saveSettingsSchema = assistantSettingsSchema
  .pick({ revision: true, selection: true })
  .extend({
    action: z.literal('save'),
  })
const assistantSettingsActionSchema = z.discriminatedUnion('action', [
  readSettingsSchema,
  saveSettingsSchema,
])

export type AssistantRating = z.infer<typeof assistantRatingSchema>
export type AssistantQualitySummary = z.infer<typeof qualitySummarySchema>
export type AssistantSelection = z.infer<typeof assistantSelectionSchema>
export type AssistantModelOption = z.infer<typeof assistantModelOptionSchema>
export type AssistantSettings = z.infer<typeof assistantSettingsSchema>
export type AssistantUsage = z.infer<typeof assistantUsageSchema>
export type AssistantSettingsAction = z.infer<typeof assistantSettingsActionSchema>

export type AssistantAction =
  { action: 'ask'; question: string } | { action: 'confirm' | 'cancel'; approvalId: string }

export class AssistantRequestError extends Error {
  constructor(readonly status: number) {
    super('Assistant request failed')
  }
}

export async function requestAssistant(
  userId: string,
  conversationId: string,
  revision: number,
  language: Language,
  action: AssistantAction,
  signal: AbortSignal,
) {
  return assistantResponseSchema.parse(
    await postAssistant(
      '/api/assistant',
      userId,
      { ...action, language, conversationId, revision },
      signal,
    ),
  )
}

export async function listAssistantChats(userId: string, signal: AbortSignal) {
  const data = await postAssistant('/api/assistant/chats', userId, { action: 'list' }, signal)
  return assistantChatListSchema.parse(data).chats
}

export async function rateAssistantAnswer(
  userId: string,
  feedbackId: string,
  rating: AssistantRating,
  signal: AbortSignal,
) {
  const data = await postAssistant(
    '/api/assistant/quality',
    userId,
    { action: 'rate', feedbackId, rating },
    signal,
  )
  answerRatedSchema.parse(data)
}

export async function readAssistantQuality(userId: string, signal: AbortSignal) {
  const data = await postAssistant('/api/assistant/quality', userId, { action: 'summary' }, signal)
  return qualitySummarySchema.parse(data)
}

export async function requestAssistantSettings(
  userId: string,
  action: AssistantSettingsAction,
  signal: AbortSignal,
) {
  const data = await postAssistant(
    '/api/assistant/settings',
    userId,
    assistantSettingsActionSchema.parse(action),
    signal,
  )
  return assistantSettingsSchema.parse(data)
}

export async function openAssistantChat(userId: string, id: string, signal: AbortSignal) {
  const data = await postAssistant(
    '/api/assistant/chats',
    userId,
    { action: 'open', conversationId: id },
    signal,
  )
  const result = assistantChatOpenSchema.parse(data)
  if (result.chat.id !== id) throw new Error('Unexpected assistant conversation')
  return result
}

export async function changeAssistantChat(
  userId: string,
  chat: AssistantChat,
  action: AssistantChatAction,
  signal: AbortSignal,
) {
  const data = await postAssistant(
    '/api/assistant/chats',
    userId,
    { ...action, conversationId: chat.id, revision: chat.revision },
    signal,
  )
  if (action.action === 'delete') {
    assistantChatDeleteSchema.parse(data)
    return null
  }
  const result = assistantChatChangeSchema.parse(data).chat
  if (result.id !== chat.id) throw new Error('Unexpected assistant conversation')
  return result
}

async function postAssistant(
  path:
    | '/api/assistant'
    | '/api/assistant/chats'
    | '/api/assistant/quality'
    | '/api/assistant/settings',
  userId: string,
  body: object,
  signal: AbortSignal,
): Promise<unknown> {
  const response = await fetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-User-Id': userId,
    },
    body: JSON.stringify(body),
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(55_000)]),
  })
  signal.throwIfAborted()
  if (response.status === 401) window.dispatchEvent(new AccessDeniedEvent(userId, 401))
  if (!response.ok) throw new AssistantRequestError(response.status)
  const result: unknown = await response.json()
  signal.throwIfAborted()
  return result
}

export function assistantWorkbook(base64: string) {
  const decoded = atob(base64)
  if (!decoded.startsWith('PK\u0003\u0004')) throw new Error('Invalid assistant workbook')
  return new Blob([Uint8Array.from(decoded, (value) => value.charCodeAt(0))], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
}
