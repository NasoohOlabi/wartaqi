import { createAuthClient } from 'better-auth/react'
import { z } from 'zod'
import { newEditVersion } from './accountRequest'
import {
  neonAccountSchema,
  neonBatchSchema,
  neonSnapshotSchema,
  peerSessionDatesSchema,
} from '../shared/neon'
import type { LedgerEvent } from '../shared/ledger'
import { notebookSummarySchema } from './notebookSummary'
import { announceSessionChange } from './sessionChange'
import {
  captureAccountRequestScope,
  createProjectionReader,
  NeonRequestError,
  requestAccountJson,
} from './sanadQuery'

export { announceSessionChange, sessionChangeEvent } from './sessionChange'
export { AccessDeniedEvent, createProjectionReader, NeonRequestError } from './sanadQuery'

export const apiUrl = window.location.origin
export const authClient = createAuthClient({ sessionOptions: { refetchInterval: 60 * 60 } })

export function resetWorkspace() {
  announceSessionChange()
  window.location.replace(window.location.pathname + '?page=app')
}

const notebookViewSchema = neonSnapshotSchema.extend({
  focus: z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('session'), recordedEnrollmentIds: z.array(z.uuid()) }),
      z.object({ kind: z.literal('summary'), summary: notebookSummarySchema }),
      z.object({ kind: z.literal('register'), summary: notebookSummarySchema }),
      z.object({ kind: z.literal('student'), sessionDates: peerSessionDatesSchema.optional() }),
      z.object({ kind: z.literal('catalog') }),
      z.object({
        kind: z.literal('history'),
        nextBefore: z
          .string()
          .regex(/^[1-9]\d{0,18}$/)
          .nullable(),
        reversedIds: z.array(z.uuid()),
      }),
    ])
    .optional(),
})
export type NotebookView = z.infer<typeof notebookViewSchema>
export type NotebookFocus =
  | { kind: 'session'; date: string; course: string }
  | { kind: 'summary'; course: string }
  | { kind: 'student'; student: string }
  | { kind: 'register' }
  | { kind: 'catalog' }
  | { kind: 'history'; course: string; student: string; before: string }

export function savesNetworkData() {
  return Boolean(
    (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData,
  )
}

export function request(
  path: string,
  userId: string,
  body?: unknown,
  reportDenial = true,
  edit = body !== undefined ? newEditVersion() : undefined,
): Promise<unknown> {
  return requestAccountJson(path, userId, { body, reportDenial, edit })
}

export type InvitationProfile = z.infer<
  typeof import('../shared/invitations').invitationProfileSchema
>

export async function getAccount(userId: string) {
  const isCurrent = captureAccountRequestScope(userId)
  const read = () => request('/api/me', userId, undefined, false)
  const response = await read().catch((cause: unknown) => {
    // A denied queued write invalidates outstanding reads. Recheck permissions
    // once, only while the same session and grant are still active.
    if (cause instanceof NeonRequestError && cause.stale && isCurrent()) return read()
    throw cause
  })
  return z.object({ account: neonAccountSchema }).parse(response).account
}

export class InvalidNotebookSnapshotError extends Error {
  constructor() {
    super('The request failed. Please try again.')
  }
}

const readNotebookProjection = createProjectionReader(
  (value, focus: NotebookFocus['kind'] | undefined) => {
    const snapshot = notebookViewSchema.parse(value)
    if (snapshot.focus && snapshot.focus.kind !== focus) throw new InvalidNotebookSnapshotError()
    return snapshot
  },
)

export async function getNotebook(userId: string) {
  const snapshot = await getNotebookView(userId)
  if (snapshot.focus) throw new InvalidNotebookSnapshotError()
  return snapshot
}

export async function getNotebookView(userId: string, focus?: NotebookFocus, signal?: AbortSignal) {
  const query = new URLSearchParams()
  if (focus) {
    query.set('focusView', focus.kind)
    if (focus.kind === 'student') query.set('focusStudent', focus.student)
    else if (focus.kind === 'history') {
      if (focus.course) query.set('focusCourse', focus.course)
      if (focus.student) query.set('focusStudent', focus.student)
      if (focus.before) query.set('focusBefore', focus.before)
    } else if (focus.kind === 'session' || focus.kind === 'summary') {
      if (focus.kind === 'session') query.set('focusDate', focus.date)
      if (focus.course) query.set('focusCourse', focus.course)
    }
  }
  try {
    const path = focus ? `/api/notebook?${query}` : '/api/notebook'
    return await readNotebookProjection(path, userId, focus?.kind, signal)
  } catch (cause) {
    signal?.throwIfAborted()
    if (cause instanceof NeonRequestError || cause instanceof InvalidNotebookSnapshotError)
      throw cause
    if (cause instanceof z.ZodError || cause instanceof SyntaxError)
      throw new InvalidNotebookSnapshotError()
    throw new Error('The request failed. Please try again.')
  }
}
export async function postEvents(userId: string, events: LedgerEvent[]) {
  try {
    return neonSnapshotSchema.parse(
      await request('/api/events', userId, neonBatchSchema.parse({ events })),
    )
  } catch (cause) {
    if (cause instanceof NeonRequestError) throw cause
    throw new Error('The request failed. Please try again.')
  }
}

export async function postCorrections(userId: string, events: LedgerEvent[]) {
  const { saved } = z
    .object({ saved: z.int() })
    .parse(await request('/api/events/correct', userId, neonBatchSchema.parse({ events })))
  if (saved !== events.length)
    throw new Error('The correction response did not match the submitted batch.')
}
