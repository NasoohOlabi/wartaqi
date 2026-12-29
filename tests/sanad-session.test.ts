import { afterEach, expect, test, vi } from 'vitest-runner'
import { neonTeacherSchema } from '../shared/neon'
import {
  allowOfflineAccess,
  authorizeLocalGrant,
  clearLegacyOfflineAccess,
  clearOfflineAccess,
  grantChangeEvent,
  grantScopeChanged,
  grantStorageKey,
  localGrant,
  offlineAccess,
  offlineWriteScope,
  subscribeOfflineAccess,
} from '../src/offlineAccess'
import { redeemInvitation, signInWithPhone } from '../src/sanadSessionCredentials'
import { createWartaqDeviceAccounts } from '../src/sanadSessionDeviceAccounts'
import {
  announceSessionChange,
  sessionChangeEvent,
  subscribeSessionChanges,
} from '../src/sessionChange'

const teacher = neonTeacherSchema.parse({
  id: '439a3c8c-50d4-48cf-9b47-9ecd2b6189aa',
  name: 'Synthetic Teacher',
  canRead: true,
  canWrite: true,
  expiresAt: null,
})
const userId = 'synthetic-user'
const leaseKey = 'halaqa-offline-access'
const actor = 'Synthetic Teacher'

function syntheticTab() {
  const items = new Map<string, string>()
  const storage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => items.set(key, value),
    removeItem: (key: string) => items.delete(key),
  }
  const target = Object.assign(new EventTarget(), { location: { origin: 'https://wartaq.test' } })
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('window', target)
  vi.stubGlobal('BroadcastChannel', undefined)
  clearOfflineAccess()
  return { items, storage, target }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('preserves a prepared legacy lease and binds reads to the matching grant', () => {
  const { items, target } = syntheticTab()
  const legacy = { userId, actor, expires: null, teacher }
  items.set(leaseKey, JSON.stringify(legacy))
  expect(offlineAccess()).toEqual(legacy)
  expect(offlineWriteScope(userId)?.generation).toBe(
    JSON.stringify(['legacy', teacher.id, teacher.role, null]),
  )

  const invalidate = vi.fn()
  target.addEventListener(grantChangeEvent, invalidate)
  authorizeLocalGrant(userId, teacher)
  const first = localGrant(userId)?.generation
  expect(first).toBeDefined()
  expect(items.get(leaseKey)).toBe(JSON.stringify(legacy))
  expect(offlineWriteScope(userId)?.generation).toBe(first)
  expect(offlineAccess()?.grantGeneration).toBe(first)
  expect(invalidate).toHaveBeenCalledTimes(1)

  const before = items.get(grantStorageKey) ?? null
  authorizeLocalGrant(userId, { ...teacher, name: 'Renamed Teacher' })
  expect(localGrant(userId)?.generation).toBe(first)
  expect(grantScopeChanged(before, items.get(grantStorageKey) ?? null)).toBe(false)
  expect(invalidate).toHaveBeenCalledTimes(1)

  allowOfflineAccess(userId, actor, null, teacher)
  expect(JSON.parse(items.get(leaseKey) ?? 'null')).toEqual({ ...legacy, grantGeneration: first })
  const refresh = vi.fn()
  const stop = subscribeOfflineAccess(refresh)
  try {
    clearLegacyOfflineAccess()
    expect(offlineAccess()).toBeNull()
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(localGrant(userId)?.generation).toBe(first)
    target.dispatchEvent(Object.assign(new Event('storage'), { key: null }))
    expect(refresh).toHaveBeenCalledTimes(2)
  } finally {
    stop()
  }
})

test('rejects foreign, expired, malformed and revoked grants and leases', () => {
  const { items, storage } = syntheticTab()
  const expiresAt = '2030-01-02T00:00:00Z'
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2030-01-01T00:00:00Z'))
  const approved = { ...teacher, expiresAt }
  authorizeLocalGrant(userId, approved)
  allowOfflineAccess(userId, actor, Date.parse(expiresAt), approved)
  const before = items.get(grantStorageKey) ?? null
  expect(offlineAccess()?.userId).toBe(userId)
  expect(offlineWriteScope('different-user')).toBeNull()
  const expiry = Date.parse(expiresAt)
  now.mockReturnValue(expiry)
  expect(localGrant(userId)).toBeNull()
  expect(offlineAccess()).toBeNull()
  now.mockReturnValue(expiry - 1)

  vi.spyOn(storage, 'removeItem').mockImplementation(() => {
    throw new Error('Storage access restricted')
  })
  clearOfflineAccess()
  expect(items.get(grantStorageKey)).toBe(before)
  expect(localGrant(userId)).toBeNull()
  expect(offlineWriteScope(userId)).toBeNull()
  vi.restoreAllMocks()

  authorizeLocalGrant(userId, teacher)
  expect(grantScopeChanged(before, items.get(grantStorageKey) ?? null)).toBe(true)
  items.set(grantStorageKey, '{')
  items.set(leaseKey, JSON.stringify({ userId, actor, expires: null, teacher }))
  expect(offlineAccess()).toBeNull()
  clearOfflineAccess()
  items.set(
    leaseKey,
    JSON.stringify({ userId, actor, expires: null, teacher: { ...teacher, id: 'bad' } }),
  )
  expect(offlineAccess()).toBeNull()
})

test('one nonce reaches local and cross-tab subscribers once through the legacy names', () => {
  const { items, target } = syntheticTab()
  const receiver: { deliver?: ((event: MessageEvent) => void) | null } = {}
  const sent = vi.fn()
  const closed = vi.fn()
  vi.stubGlobal(
    'BroadcastChannel',
    class {
      constructor(name: string) {
        expect(name).toBe(sessionChangeEvent)
      }
      set onmessage(handler: ((event: MessageEvent) => void) | null) {
        receiver.deliver = handler
      }
      postMessage(value: unknown) {
        sent(value)
      }
      close() {
        closed()
      }
    },
  )
  const refresh = vi.fn()
  const navigate = vi.fn()
  const unsubscribe = subscribeSessionChanges(refresh)
  const unsubscribeExternal = subscribeSessionChanges(navigate, true)
  try {
    announceSessionChange()
    const ownNonce = items.get(sessionChangeEvent)
    expect(sent).toHaveBeenCalledExactlyOnceWith(ownNonce)
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(navigate).not.toHaveBeenCalled()

    const remoteNonce = crypto.randomUUID()
    const receive = (key: string, newValue: string) =>
      target.dispatchEvent(Object.assign(new Event('storage'), { key, newValue }))
    receive('unrelated-key', remoteNonce)
    receive(sessionChangeEvent, remoteNonce)
    receiver.deliver?.(new MessageEvent('message', { data: remoteNonce }))
    expect(refresh).toHaveBeenCalledTimes(2)
    expect(navigate).toHaveBeenCalledTimes(1)
  } finally {
    unsubscribe()
    unsubscribeExternal()
  }
  expect(closed).toHaveBeenCalledTimes(1)
})

test('confirmed phone reentry retires the old generation and sends exact credentials only in the POST', async () => {
  const { items } = syntheticTab()
  authorizeLocalGrant(userId, teacher)
  const old = localGrant(userId)?.generation
  const refresh = vi.fn(() => expect(localGrant(userId)).toBeNull())
  const stop = subscribeSessionChanges(refresh)
  const send = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', send)
  const phone = '٠٩١٢ ٣٤٥ ٦٧٨'
  const password = ' synthetic-password🔑 '
  try {
    send.mockResolvedValueOnce(new Response(null, { status: 409 }))
    expect(await signInWithPhone(phone, password)).toBe('device-limit')
    expect(localGrant(userId)?.generation).toBe(old)
    send.mockRejectedValueOnce(new TypeError('Connection failed'))
    await expect(signInWithPhone(phone, password)).rejects.toThrow('Connection failed')
    expect(refresh).not.toHaveBeenCalled()

    send.mockResolvedValueOnce(new Response())
    expect(await signInWithPhone(phone, password)).toBe('signed-in')
    expect(send).toHaveBeenLastCalledWith(
      'https://wartaq.test/api/auth/sign-in/phone',
      expect.objectContaining({
        cache: 'no-store',
        credentials: 'same-origin',
        method: 'POST',
        mode: 'cors',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal: expect.any(AbortSignal),
        body: JSON.stringify({ phone, password }),
      }),
    )
    expect(localGrant(userId)).toBeNull()
    expect(refresh).toHaveBeenCalledTimes(1)
    expect([...items.values()].join('')).not.toContain(password)
    authorizeLocalGrant(userId, teacher)
    expect(localGrant(userId)?.generation).not.toBe(old)
  } finally {
    stop()
  }
})

test('confirmed invitation redemption retires a grant even if the course identity cannot be decoded', async () => {
  syntheticTab()
  authorizeLocalGrant(userId, teacher)
  const send = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', send)
  send.mockResolvedValueOnce(new Response(null, { status: 401 }))
  expect(await redeemInvitation('synthetic-code', 'course-id')).toBe('invalid')
  expect(localGrant(userId)).not.toBeNull()
  send.mockResolvedValueOnce(new Response('malformed'))
  expect(await redeemInvitation('synthetic-code', 'course-id')).toEqual({ userId: undefined })
  expect(send).toHaveBeenLastCalledWith(
    'https://wartaq.test/api/auth/sign-in/invitation',
    expect.objectContaining({
      method: 'POST',
      mode: 'cors',
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      body: JSON.stringify({ code: 'synthetic-code' }),
      signal: expect.any(AbortSignal),
    }),
  )
  expect(localGrant(userId)).toBeNull()
})

test('device switch fences a late list, retains access on failure and clears it before navigation', async () => {
  syntheticTab()
  vi.stubGlobal('navigator', { onLine: true })
  authorizeLocalGrant(userId, teacher)
  let resolveList = (_response: Response) => {}
  const pendingList = new Promise<Response>((resolve) => {
    resolveList = resolve
  })
  const send = vi.fn<typeof fetch>().mockReturnValueOnce(pendingList)
  vi.stubGlobal('fetch', send)
  const navigate = vi.fn(() => expect(localGrant()).toBeNull())
  const client = createWartaqDeviceAccounts(userId, true, navigate)

  const list = client.list()
  expect(send).toHaveBeenCalledExactlyOnceWith(
    'https://wartaq.test/api/device-accounts',
    expect.objectContaining({
      method: 'GET',
      mode: 'same-origin',
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: expect.any(AbortSignal),
    }),
  )
  const first = Promise.withResolvers<Response>()
  send.mockReturnValueOnce(first.promise)
  const attempt = client.switchAccount('other-user')
  const reopened = createWartaqDeviceAccounts(userId, true, navigate)
  send.mockResolvedValueOnce(
    Response.json({
      accounts: [{ userId, name: actor, identifier: '123', sessionToken: 'synthetic' }],
    }),
  )
  const repopulated = reopened.list()
  expect(reopened.busy).toBe(true)
  expect(await reopened.switchAccount('third-user')).toBe(false)
  expect(send).toHaveBeenCalledTimes(2)
  first.resolve(new Response(null, { status: 409 }))
  await expect(attempt).rejects.toMatchObject({ status: 409 })
  expect(client.busy).toBe(false)
  expect(reopened.busy).toBe(false)
  expect(localGrant(userId)).not.toBeNull()
  expect(navigate).not.toHaveBeenCalled()
  resolveList(Response.json({ accounts: [{ userId, name: actor, identifier: '123' }] }))
  expect(await list).toEqual([])

  expect(await repopulated).toEqual([{ userId, name: actor, identifier: '123' }])
  send.mockResolvedValueOnce(new Response())
  expect(await client.switchAccount('other-user')).toBe(true)
  expect(localGrant()).toBeNull()
  expect(navigate).toHaveBeenCalledTimes(1)
  // The old document can still dispatch a click while the new workspace is loading.
  const requests = send.mock.calls.length
  expect(client.busy).toBe(true)
  expect(await client.switchAccount('third-user')).toBe(false)
  expect(await client.list()).toEqual([])
  const afterSuccess = createWartaqDeviceAccounts(userId, true, navigate)
  expect(afterSuccess.busy).toBe(true)
  expect(await afterSuccess.switchAccount('third-user')).toBe(false)
  expect(await afterSuccess.list()).toEqual([])
  expect(send).toHaveBeenCalledTimes(requests)
  expect(navigate).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenLastCalledWith(
    'https://wartaq.test/api/device-accounts/switch',
    expect.objectContaining({
      method: 'POST',
      mode: 'cors',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 'other-user' }),
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: expect.any(AbortSignal),
    }),
  )
})
