import { createOfflineAccess, type AccessStorage } from '@nasooholabi/sanad-core/session'
import { z } from 'zod'
import {
  neonStudentAccountSchema,
  neonTeacherSchema,
  type NeonAccount,
  type NeonTeacher,
} from '../shared/neon'

const leaseStorageKey = 'halaqa-offline-access'
export type CachedAccess = { offline: boolean; reconnect: () => void }

export const grantStorageKey = 'wartaq-local-grant'
export const grantChangeEvent = 'wartaq-local-grant-change'
const namespace = 'wartaq-local'
const teacherSchema = neonTeacherSchema.omit({ invitationProfile: true })
const accountSchema = z.union([
  teacherSchema,
  neonStudentAccountSchema.omit({ invitationProfile: true }),
])
const grantSchema = z.object({ userId: z.string(), generation: z.uuid(), account: accountSchema })
const leaseSchema = z.object({
  userId: z.string(),
  actor: z.string(),
  expires: z.number().finite().max(8.64e15).nullable(),
  teacher: teacherSchema.optional(),
  generation: z.uuid().optional(),
  grantGeneration: z.uuid().optional(),
})

function parseGrant(raw: string | null) {
  try {
    return grantSchema.safeParse(JSON.parse(raw ?? 'null')).data ?? null
  } catch {
    return null
  }
}

function samePermissions(first: NeonAccount, second: NeonAccount) {
  return (
    first.id === second.id &&
    first.role === second.role &&
    first.canRead === second.canRead &&
    first.canWrite === second.canWrite &&
    first.expiresAt === second.expiresAt
  )
}

export function grantScopeChanged(previous: string | null, next: string | null) {
  if (previous === next) return false
  const before = parseGrant(previous)
  const after = parseGrant(next)
  return (
    !before ||
    !after ||
    before.userId !== after.userId ||
    before.generation !== after.generation ||
    !samePermissions(before.account, after.account)
  )
}

let preserveLegacyLease = false
const coreGrantKey = `${namespace}:grant`
const coreLeaseKey = `${namespace}:lease`
// Keep the pre-Sanad disk format and let Sanad evaluate the mapped grant and lease together.
const storage: AccessStorage = {
  getItem(key) {
    if (key === coreGrantKey) {
      const raw = localStorage.getItem(grantStorageKey)
      const grant = parseGrant(raw)
      return grant ? JSON.stringify(grant) : raw === null ? null : 'null'
    }
    if (key !== coreLeaseKey) return null
    const raw = localStorage.getItem(leaseStorageKey)
    if (raw === null) return null
    const { teacher, ...lease } = leaseSchema.parse(JSON.parse(raw))
    const grant = parseGrant(localStorage.getItem(grantStorageKey))
    if (
      !lease.grantGeneration &&
      grant?.userId === lease.userId &&
      (!teacher || samePermissions(teacher, grant.account))
    ) {
      // Older clients could keep an unbound lease alongside a matching grant.
      delete lease.generation
      lease.grantGeneration = grant.generation
    }
    return JSON.stringify({ ...lease, account: teacher })
  },
  setItem(key, value) {
    if (key === coreGrantKey) localStorage.setItem(grantStorageKey, value)
    if (key === coreLeaseKey) {
      const { account, ...lease } = JSON.parse(value)
      localStorage.setItem(
        leaseStorageKey,
        JSON.stringify(leaseSchema.parse({ ...lease, teacher: account })),
      )
    }
  },
  removeItem(key) {
    if (key === coreGrantKey) localStorage.removeItem(grantStorageKey)
    if (key === coreLeaseKey) {
      if (preserveLegacyLease) preserveLegacyLease = false
      else localStorage.removeItem(leaseStorageKey)
    }
  },
  key: () => null,
  length: 0,
}

const access = createOfflineAccess({
  namespace,
  storage,
  target: new EventTarget(),
  openChannel: null,
  allowLegacyLeases: true,
  now: () => Date.now(),
})

export function localGrant(userId?: string) {
  return grantSchema.safeParse(access.localGrant(userId)).data ?? null
}

export function authorizeLocalGrant(userId: string, account: NeonAccount) {
  const grant = localGrant()
  const legacy = offlineAccess()
  const parsed = accountSchema.safeParse(account).data
  if (!parsed) {
    clearOfflineAccess()
    return
  }
  preserveLegacyLease =
    !grant &&
    legacy?.userId === userId &&
    parsed.canRead &&
    parsed.canWrite &&
    (parsed.expiresAt === null || Date.parse(parsed.expiresAt) > Date.now()) &&
    (!legacy.teacher || samePermissions(legacy.teacher, parsed))
  try {
    const next = access.authorizeLocalGrant(userId, parsed)
    if (!grant || grant.generation !== next?.generation) notifyGrantChange()
  } finally {
    preserveLegacyLease = false
  }
}

export function offlineAccess() {
  const lease = access.offlineAccess()
  if (!lease) return null
  const { account, ...fields } = lease
  return leaseSchema.safeParse({ ...fields, ...(account && { teacher: account }) }).data ?? null
}

export function offlineWriteScope(userId: string): {
  generation: string
  id: string
  role: 'teacher' | 'administrator'
} | null {
  const scope = access.offlineWriteScope(userId)
  return scope?.role === 'teacher' || scope?.role === 'administrator'
    ? { ...scope, role: scope.role }
    : null
}

export function subscribeOfflineAccess(refresh: () => void) {
  const unsubscribe = access.subscribeAccess(refresh)
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === grantStorageKey || event.key === leaseStorageKey)
      refresh()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    unsubscribe()
    window.removeEventListener('storage', onStorage)
  }
}

export function allowOfflineAccess(
  userId: string,
  actor: string,
  expires: number | null,
  teacher?: NeonTeacher,
) {
  access.allowOfflineAccess(userId, actor, expires, teacher)
}

function notifyGrantChange() {
  globalThis.window?.dispatchEvent(new Event(grantChangeEvent))
}

export function clearOfflineAccess() {
  void access.clearOfflineAccess()
  notifyGrantChange()
}

export function clearLegacyOfflineAccess() {
  access.clearLegacyOfflineAccess()
}
