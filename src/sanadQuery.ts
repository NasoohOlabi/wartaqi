import { createQueryClient, RequestError, type QueryRequest } from '@nasooholabi/sanad-core/query'
import { z } from 'zod'
import { studentNameErrorSchema, type StudentNameError } from '../shared/studentIdentity'
import { grantChangeEvent, grantScopeChanged, grantStorageKey, localGrant } from './offlineAccess'
import { sanadBrowserFetch } from './sanadBrowserFetch'
import { subscribeSessionChanges } from './sessionChange'

export class NeonRequestError extends Error {
  constructor(
    public status: number,
    public readonly studentNameError?: StudentNameError,
    public readonly stale = false,
  ) {
    super(
      stale
        ? 'Your access changed during the request.'
        : status === 403
          ? 'Your account is awaiting approval or no longer has access. Contact your manager.'
          : status === 401
            ? 'Your session has expired. Please sign in again.'
            : 'The request failed. Please try again.',
    )
  }
}

export class AccessDeniedEvent extends Event {
  static readonly eventName = 'neon-access-denied'

  constructor(
    readonly userId: string,
    readonly status: 401 | 403,
  ) {
    super(AccessDeniedEvent.eventName)
  }
}

const nameValidationPaths = new Set([
  '/api/admin/students',
  '/api/admin/students/enroll',
  '/api/admin/accounts/invite',
])
const studentNameResponseSchema = z.object({ error: studentNameErrorSchema })
const httpConflict = Symbol('HTTP conflict')

type AccountScope = { userId: string; generation: string | undefined }
let activeScope: AccountScope | undefined

const queryTransport = {
  origin: window.location.origin,
  fetch: sanadBrowserFetch,
  parseError(path: string, status: 400 | 409, raw: unknown) {
    if (status !== 409) return
    if (!nameValidationPaths.has(path.split('?', 1)[0])) return httpConflict
    return studentNameResponseSchema.safeParse(raw).data?.error ?? httpConflict
  },
}

function reportAccessDenied(userId: string, status: 401 | 403) {
  window.dispatchEvent(new AccessDeniedEvent(userId, status))
}

const accountQuery = createQueryClient({
  ...queryTransport,
  privatePaths: ['/api/notebook', '/api/admin', '/api/student/attendance'],
  generation: (userId) => localGrant(userId)?.generation,
  subscribe(invalidate) {
    const target = window
    const onGrant = () => {
      if (activeScope && localGrant(activeScope.userId)?.generation !== activeScope.generation)
        activeScope = undefined
      invalidate()
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === null) onGrant()
      else if (event.key === grantStorageKey && grantScopeChanged(event.oldValue, event.newValue)) {
        activeScope = undefined
        invalidate()
      }
    }
    const stopSessionChanges = subscribeSessionChanges(() => {
      activeScope = undefined
      invalidate()
    })
    target.addEventListener(grantChangeEvent, onGrant)
    target.addEventListener('storage', onStorage)
    return () => {
      stopSessionChanges()
      target.removeEventListener(grantChangeEvent, onGrant)
      target.removeEventListener('storage', onStorage)
    }
  },
  onAccessDenied: reportAccessDenied,
})

export function captureAccountRequestScope(userId: string) {
  const generation = localGrant(userId)?.generation
  if (activeScope?.userId !== userId || activeScope.generation !== generation) {
    activeScope = { userId, generation }
    accountQuery.invalidate()
  }
  const scope = activeScope
  return () => activeScope === scope && localGrant(userId)?.generation === generation
}

function staleAccountRequest() {
  return new NeonRequestError(409, undefined, true)
}

function rethrowAccountError(
  cause: unknown,
  isCurrent: () => boolean,
  signal?: AbortSignal,
): never {
  signal?.throwIfAborted()
  const denial = cause instanceof RequestError && (cause.status === 401 || cause.status === 403)
  // An emitted denial can itself clear the grant. Keep that HTTP status.
  if (!denial && !isCurrent()) throw staleAccountRequest()
  if (!(cause instanceof RequestError)) throw cause
  const detail = studentNameErrorSchema.safeParse(cause.details)
  // Only an actual HTTP 409 passes through parseError and gets an approved detail or marker.
  if (cause.status === 409 && cause.details !== httpConflict && !detail.success)
    throw staleAccountRequest()
  throw new NeonRequestError(cause.status, detail.data)
}

export async function requestAccountJson(path: string, userId: string, options: QueryRequest) {
  const isCurrent = captureAccountRequestScope(userId)
  // Keep each mutation's receipt independent of cache resets and other requests' denials.
  const client =
    options.body === undefined
      ? accountQuery
      : createQueryClient({
          ...queryTransport,
          generation: () => (isCurrent() ? 'current' : null),
          onAccessDenied(user, status) {
            accountQuery.invalidate()
            if (options.reportDenial !== false) reportAccessDenied(user, status)
          },
        })
  try {
    const value = await client.request(
      path,
      userId,
      client === accountQuery ? options : { ...options, reportDenial: true },
    )
    if (!isCurrent()) throw staleAccountRequest()
    return value
  } catch (cause) {
    rethrowAccountError(cause, isCurrent, options.signal)
  }
}

export function createProjectionReader<Context, T>(parse: (value: unknown, context: Context) => T) {
  const read = accountQuery.createProjectionReader<Context, T>(parse)
  return async (path: string, userId: string, context: Context, signal?: AbortSignal) => {
    signal?.throwIfAborted()
    const isCurrent = captureAccountRequestScope(userId)
    try {
      const value = await read(path, userId, context, signal)
      signal?.throwIfAborted()
      if (!isCurrent()) throw staleAccountRequest()
      return value
    } catch (cause) {
      rethrowAccountError(cause, isCurrent, signal)
    }
  }
}
