import { expect, test, vi } from 'vitest-runner'
import { neonAccountSchema } from '../shared/neon'
import {
  authorizeLocalGrant,
  clearOfflineAccess,
  grantStorageKey,
  localGrant,
} from '../src/offlineAccess'
import {
  adminBoardReplica,
  parseRoleProjection,
  readRoleReplica,
  replicaScope,
  studentAttendanceReplica,
  writeRoleReplica,
} from '../src/roleReplica'

const studentId = '439a3c8c-50d4-48cf-9b47-9ecd2b6189aa'
const replacementId = 'c68e0569-dd55-4071-b12f-ed6cb566fae4'

test('local grant generations rotate when role, assignment or authorization changes', () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const storage = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, item: string) => storage.set(key, item),
      removeItem: (key: string) => storage.delete(key),
    },
  })
  try {
    const userId = 'synthetic-student'
    const account = neonAccountSchema.parse({
      role: 'student',
      id: studentId,
      name: 'Synthetic Student',
      canRead: true,
      canWrite: false,
      expiresAt: null,
      invitationProfile: { requiresSetup: false, phone: 'private-contact', verifiedPhone: null },
    })
    authorizeLocalGrant(userId, account)
    const generation = localGrant(userId)?.generation
    expect(generation).toBeDefined()
    expect(replicaScope(studentAttendanceReplica, userId)?.generation).toBe(generation)
    expect(replicaScope(adminBoardReplica, userId)).toBeNull()
    expect(replicaScope(studentAttendanceReplica, 'different-user')).toBeNull()
    expect(JSON.parse(storage.get(grantStorageKey) ?? '{}').account).not.toHaveProperty(
      'invitationProfile',
    )

    authorizeLocalGrant(userId, { ...account, name: 'Changed display name' })
    expect(localGrant(userId)?.generation).toBe(generation)

    authorizeLocalGrant(userId, { ...account, id: replacementId })
    const replacement = localGrant(userId)
    expect(replacement?.generation).not.toBe(generation)
    expect(replacement?.account.id).toBe(replacementId)

    authorizeLocalGrant(userId, {
      ...account,
      role: 'administrator',
      id: replacementId,
      canWrite: true,
    })
    expect(replicaScope(adminBoardReplica, userId)?.generation).not.toBe(replacement?.generation)
    expect(replicaScope(studentAttendanceReplica, userId)).toBeNull()

    authorizeLocalGrant(userId, { ...account, expiresAt: '2000-01-01T00:00:00Z' })
    expect(localGrant(userId)).toBeNull()
    authorizeLocalGrant(userId, account)
    const renewed = localGrant(userId)
    expect(renewed?.generation).not.toBe(generation)

    authorizeLocalGrant(userId, {
      ...account,
      invitationProfile: { requiresSetup: true, phone: null, verifiedPhone: null },
      temporaryPasswordLogin: { phone: '+12025550101' },
    })
    expect(localGrant(userId)).toEqual(renewed)
    expect(storage.get(grantStorageKey)).not.toContain('temporaryPasswordLogin')
    expect(storage.get(grantStorageKey)).not.toContain('+12025550101')

    authorizeLocalGrant(userId, account)
    clearOfflineAccess()
    expect(localGrant(userId)).toBeNull()
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
})

test('attendance projection rejects a different student and excludes other data', () => {
  const value = {
    student: { studentId, name: 'Synthetic Student', group: '2', note: 'private' },
    attendance: [{ date: '2026-11-18', status: 'present' }],
    events: [{ note: 'private' }],
  }
  expect(() => parseRoleProjection(studentAttendanceReplica, value, replacementId)).toThrow()
  expect(parseRoleProjection(studentAttendanceReplica, value, studentId)).toEqual({
    student: { studentId, name: 'Synthetic Student', group: '2' },
    attendance: [{ date: '2026-11-18', status: 'present' }],
  })
})

test('a late read and a write waiting to open cannot cross a revoked replica generation', async () => {
  const records = new Map<string, unknown>()
  const opens: (() => void)[] = []
  const store = {
    get: vi.fn((key: IDBValidKey) => ({ result: records.get(JSON.stringify(key)) })),
    put: vi.fn((value: unknown, key: IDBValidKey) => records.set(JSON.stringify(key), value)),
  }
  const db = {
    close: vi.fn(),
    transaction: vi.fn(() => {
      const tx = { objectStore: () => store, oncomplete: () => {} }
      queueMicrotask(() => tx.oncomplete())
      return tx
    }),
  }
  const open = vi.fn(() => {
    const request = { result: db, onsuccess: () => {} }
    opens.push(() => request.onsuccess())
    return request
  })
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => records.set(key, value),
    removeItem: (key: string) => records.delete(key),
  })
  vi.stubGlobal('indexedDB', { open })
  try {
    const userId = 'synthetic-student'
    const account = neonAccountSchema.parse({
      role: 'student',
      id: studentId,
      name: 'Synthetic Student',
      canRead: true,
      canWrite: false,
      expiresAt: null,
    })
    authorizeLocalGrant(userId, account)
    const generation = localGrant(userId)?.generation
    if (!generation) throw new Error('Expected a local grant')
    const key = [userId, 'student-attendance', generation]
    const saved = {
      student: { studentId, name: 'Synthetic Student', group: '2' },
      attendance: [{ date: '2026-11-18', status: 'present' as const }],
    }
    records.set(JSON.stringify(key), saved)

    const read = readRoleReplica(studentAttendanceReplica, userId, generation)
    expect(open).toHaveBeenCalledWith('wartaq-role-replicas', 1)
    opens.shift()?.()
    expect(await read).toEqual(saved)
    expect(store.get).toHaveBeenCalledWith(key)

    const updated = { ...saved, student: { ...saved.student, note: 'excluded' } }
    const write = writeRoleReplica(studentAttendanceReplica, userId, generation, updated)
    opens.shift()?.()
    await write
    expect(store.put).toHaveBeenCalledExactlyOnceWith(saved, key)
    store.put.mockClear()

    const lateRead = readRoleReplica(studentAttendanceReplica, userId, generation)
    const lateWrite = writeRoleReplica(studentAttendanceReplica, userId, generation, saved)
    clearOfflineAccess()
    authorizeLocalGrant(userId, account)
    expect(localGrant(userId)?.generation).not.toBe(generation)
    opens.splice(0).forEach((finish) => finish())
    expect(await lateRead).toBeNull()
    await lateWrite
    expect(store.put).not.toHaveBeenCalled()
    expect(db.close).toHaveBeenCalledTimes(4)
  } finally {
    clearOfflineAccess()
    vi.unstubAllGlobals()
  }
})
