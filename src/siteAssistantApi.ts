import { z } from 'zod'
import { AccessDeniedEvent } from './neon'
import type { Language } from './useLanguage'

export const ASSISTANT_QUESTION_LIMIT = 1000

const assistantAnswerSchema = z.object({ kind: z.literal('answer'), text: z.string().min(1) })
const assistantApprovalSchema = z.object({
  kind: z.literal('approval'),
  text: z.string().min(1),
  approvalId: z.string().min(1),
})
const assistantReportSchema = z.object({
  kind: z.literal('report'),
  base64: z.base64().min(8),
})
const assistantResponseSchema = z.discriminatedUnion('kind', [
  assistantAnswerSchema,
  assistantApprovalSchema,
  assistantReportSchema,
])

export type AssistantAction =
  { action: 'ask'; question: string } | { action: 'confirm' | 'cancel'; approvalId: string }

export async function requestAssistant(
  userId: string,
  conversationId: string,
  language: Language,
  action: AssistantAction,
  signal: AbortSignal,
) {
  const response = await fetch('/api/assistant', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-User-Id': userId,
    },
    body: JSON.stringify({ ...action, language, conversationId }),
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(55_000)]),
  })
  signal.throwIfAborted()
  if (response.status === 401) window.dispatchEvent(new AccessDeniedEvent(userId, 401))
  if (!response.ok) throw new Error('Assistant request failed')
  const result = assistantResponseSchema.parse(await response.json())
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
