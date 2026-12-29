import { afterEach, beforeEach, expect, test, vi } from 'vitest-runner'
import { neonAccountSchema } from '../shared/neon'
import { newEditVersion } from '../src/accountRequest'

const origin = 'https://wartaqi.test'
const account = neonAccountSchema.parse({
  role: 'administrator',
  id: '439a3c8c-50d4-48cf-9b47-9ecd2b6189aa',
  name: 'Synthetic account',
  canRead: true,
  canWrite: true,
  expiresAt: null,
})
const validator = 'W/"synthetic"'

beforeEach(() => {
  vi.resetModules()
  const storage = new Map<string, string>()
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: new URL(`${origin}/app`) }))
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
  vi.stubGlobal('BroadcastChannel', undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function delayedJson(status = 200) {
  const started = Promise.withResolvers<void>()
  const body = Promise.withResolvers<unknown>()
  const response = new Response(null, { status, headers: { ETag: validator } })
  vi.spyOn(response, 'json').mockImplementation(() => {
    started.resolve()
    return body.promise
  })
  return { response, started: started.promise, finish: body.resolve }
}

test('a cross-tab grant change during the JSON body rejects the old projection before parsing', async () => {
  const delayed = delayedJson()
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(delayed.response)
    .mockImplementation(async () => Response.json({ authorized: true }))
  vi.stubGlobal('fetch', fetch)
  const { createProjectionReader } = await import('../src/neon')
  const { authorizeLocalGrant, grantStorageKey, localGrant } = await import('../src/offlineAccess')
  authorizeLocalGrant('admin', account)
  const grant = localGrant('admin')
  const parse = vi.fn((raw: unknown) => raw)
  const read = createProjectionReader(parse)
  const pending = read('/api/admin', 'admin', undefined)
  await delayed.started

  const oldValue = localStorage.getItem(grantStorageKey)
  const newValue = JSON.stringify({ ...grant, generation: crypto.randomUUID() })
  localStorage.setItem(grantStorageKey, newValue)
  window.dispatchEvent(
    Object.assign(new Event('storage'), { key: grantStorageKey, oldValue, newValue }),
  )
  delayed.finish({ private: 'old grant' })
  await expect(pending).rejects.toMatchObject({ status: 409, stale: true })
  expect(parse).not.toHaveBeenCalled()
  expect(await read('/api/admin', 'admin', undefined)).toEqual({ authorized: true })
  expect(new Headers(fetch.mock.calls[1][1]?.headers).get('if-none-match')).toBeNull()
})

test('a cross-tab name change keeps an in-flight conditional projection and its identity', async () => {
  const response = Promise.withResolvers<Response>()
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ authorized: true }, { headers: { ETag: validator } }))
    .mockReturnValueOnce(response.promise)
    .mockResolvedValueOnce(new Response(null, { status: 304 }))
  vi.stubGlobal('fetch', fetch)
  const { createProjectionReader } = await import('../src/neon')
  const { authorizeLocalGrant, grantStorageKey, localGrant } = await import('../src/offlineAccess')
  authorizeLocalGrant('admin', account)
  const read = createProjectionReader((raw) => raw)
  const first = await read('/api/admin', 'admin', undefined)
  const pending = read('/api/admin', 'admin', undefined)

  const oldValue = localStorage.getItem(grantStorageKey)
  const newValue = JSON.stringify({
    ...localGrant('admin'),
    account: { ...account, name: 'Updated display name' },
  })
  localStorage.setItem(grantStorageKey, newValue)
  window.dispatchEvent(
    Object.assign(new Event('storage'), { key: grantStorageKey, oldValue, newValue }),
  )
  response.resolve(new Response(null, { status: 304 }))
  expect(await pending).toBe(first)
  expect(await read('/api/admin', 'admin', undefined)).toBe(first)
  expect(
    fetch.mock.calls.map(([, init]) => new Headers(init?.headers).get('if-none-match')),
  ).toEqual([null, validator, validator])
})

test('a request for a different account retires a pending private read even without a local grant', async () => {
  const delayed = delayedJson()
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(delayed.response)
    .mockImplementation(async () => Response.json({ authorized: true }))
  vi.stubGlobal('fetch', fetch)
  const { createProjectionReader, request } = await import('../src/neon')
  const read = createProjectionReader((raw) => raw)
  const pending = read('/api/admin', 'first', undefined)
  await delayed.started
  expect(await request('/api/me', 'second')).toEqual({ authorized: true })
  delayed.finish({ private: 'first account' })
  await expect(pending).rejects.toMatchObject({ status: 409, stale: true })
})

test('a late denial for an old grant cannot report access denied for the current grant', async () => {
  const response = Promise.withResolvers<Response>()
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>().mockReturnValue(response.promise))
  const { AccessDeniedEvent, request } = await import('../src/neon')
  const { authorizeLocalGrant } = await import('../src/offlineAccess')
  authorizeLocalGrant('admin', account)
  const onDenial = vi.fn()
  window.addEventListener(AccessDeniedEvent.eventName, onDenial)
  const pending = request('/api/admin', 'admin')
  authorizeLocalGrant('admin', { ...account, id: crypto.randomUUID() })
  response.resolve(new Response(null, { status: 401 }))
  await expect(pending).rejects.toMatchObject({ status: 409, stale: true })
  expect(onDenial).not.toHaveBeenCalled()
})

test('read denial and grant notifications clear validators while a current write keeps its receipt', async () => {
  const delayed = delayedJson()
  let deny = false
  const validators: (string | null)[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
    if (init?.method === 'POST') return delayed.response
    validators.push(new Headers(init?.headers).get('if-none-match'))
    return deny
      ? new Response(null, { status: 403 })
      : Response.json({ current: true }, { headers: { ETag: validator } })
  })
  vi.stubGlobal('fetch', fetch)
  const { AccessDeniedEvent, createProjectionReader, request } = await import('../src/neon')
  const { authorizeLocalGrant, grantChangeEvent } = await import('../src/offlineAccess')
  authorizeLocalGrant('admin', account)
  const onDenial = vi.fn()
  window.addEventListener(AccessDeniedEvent.eventName, onDenial)
  const read = createProjectionReader((raw) => raw)
  await read('/api/admin', 'admin', undefined)
  const write = request('/api/admin/enrollments/membership', 'admin', { active: true })
  await delayed.started
  deny = true
  await expect(read('/api/admin', 'admin', undefined)).rejects.toMatchObject({
    status: 403,
    stale: false,
  })
  expect(onDenial).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ userId: 'admin', status: 403 }),
  )
  deny = false
  await read('/api/admin', 'admin', undefined)
  window.dispatchEvent(new Event(grantChangeEvent))
  await read('/api/admin', 'admin', undefined)
  expect(validators).toEqual([null, validator, null, null])
  delayed.finish({ saved: true })
  expect(await write).toEqual({ saved: true })
  expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
})

test('a silent write denial still clears private validators and leaves a concurrent receipt intact', async () => {
  const delayed = delayedJson()
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({}, { headers: { ETag: validator } }))
    .mockResolvedValueOnce(delayed.response)
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(Response.json({ authorized: true }))
  vi.stubGlobal('fetch', fetch)
  const { AccessDeniedEvent, createProjectionReader, request } = await import('../src/neon')
  const { authorizeLocalGrant } = await import('../src/offlineAccess')
  authorizeLocalGrant('admin', account)
  const onDenial = vi.fn()
  window.addEventListener(AccessDeniedEvent.eventName, onDenial)
  const read = createProjectionReader((raw) => raw)
  await read('/api/admin', 'admin', undefined)
  const write = request('/api/admin/courses', 'admin', { name: 'Synthetic' })
  await delayed.started
  await expect(request('/api/admin/students', 'admin', {}, false)).rejects.toMatchObject({
    status: 401,
    stale: false,
  })
  expect(onDenial).not.toHaveBeenCalled()
  await read('/api/admin', 'admin', undefined)
  expect(new Headers(fetch.mock.calls[3][1]?.headers).get('if-none-match')).toBeNull()
  delayed.finish({ saved: true })
  expect(await write).toEqual({ saved: true })
})

test('a silent write denial during account validation rechecks permission without replaying the write', async () => {
  const delayed = delayedJson()
  const readOnly = { ...account, canWrite: false }
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(delayed.response)
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ account: readOnly }))
  vi.stubGlobal('fetch', fetch)
  const { getAccount, request } = await import('../src/neon')
  const { authorizeLocalGrant } = await import('../src/offlineAccess')
  authorizeLocalGrant('admin', account)
  const pending = getAccount('admin')
  await delayed.started
  await expect(request('/api/attendance/sync', 'admin', {}, false)).rejects.toMatchObject({
    status: 403,
    stale: false,
  })
  delayed.finish({ account })
  await expect(pending).resolves.toEqual(readOnly)
  expect(fetch.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
    [origin + '/api/me', 'GET'],
    [origin + '/api/attendance/sync', 'POST'],
    [origin + '/api/me', 'GET'],
  ])
})

test.each(['reassignment', 'session change', 'server conflict'])(
  'account validation does not retry after %s',
  async (change) => {
    const delayed = delayedJson(change === 'server conflict' ? 409 : 200)
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(delayed.response)
    vi.stubGlobal('fetch', fetch)
    const { getAccount, announceSessionChange } = await import('../src/neon')
    const { authorizeLocalGrant } = await import('../src/offlineAccess')
    authorizeLocalGrant('admin', account)
    const pending = getAccount('admin')
    await delayed.started
    if (change === 'reassignment')
      authorizeLocalGrant('admin', { ...account, id: crypto.randomUUID() })
    if (change === 'session change') announceSessionChange()
    delayed.finish({ account })
    await expect(pending).rejects.toMatchObject({
      status: 409,
      stale: change !== 'server conflict',
    })
    expect(fetch).toHaveBeenCalledTimes(1)
  },
)

test.each(['grant reassignment', 'session announcement'])(
  '%s during a successful POST discards its private body and never resends it',
  async (change) => {
    const delayed = delayedJson()
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(delayed.response)
    vi.stubGlobal('fetch', fetch)
    const { announceSessionChange, request } = await import('../src/neon')
    const { authorizeLocalGrant } = await import('../src/offlineAccess')
    authorizeLocalGrant('admin', account)
    const write = request('/api/admin/students', 'admin', { name: 'Synthetic' })
    await delayed.started
    if (change === 'grant reassignment') {
      authorizeLocalGrant('admin', { ...account, id: crypto.randomUUID() })
    } else announceSessionChange()
    delayed.finish({ saved: true, private: 'discard' })
    await expect(write).rejects.toMatchObject({ status: 409, stale: true })
    expect(fetch).toHaveBeenCalledTimes(1)
  },
)

test('a lost write response after grant retirement reports a stale request', async () => {
  const response = Promise.withResolvers<Response>()
  const fetch = vi.fn<typeof globalThis.fetch>().mockReturnValue(response.promise)
  vi.stubGlobal('fetch', fetch)
  const { request } = await import('../src/neon')
  const { authorizeLocalGrant, clearOfflineAccess } = await import('../src/offlineAccess')
  authorizeLocalGrant('admin', account)
  const write = request('/api/admin/courses', 'admin', { name: 'Synthetic' })
  expect(fetch).toHaveBeenCalledTimes(1)
  clearOfflineAccess()
  response.reject(new TypeError('Connection lost'))
  await expect(write).rejects.toMatchObject({ status: 409, stale: true })
  expect(fetch).toHaveBeenCalledTimes(1)
})

test('HTTP conflicts preserve only approved student name errors and current scope', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementationOnce(async () =>
      Response.json({ error: 'student_father_name_required', phone: 'synthetic' }, { status: 409 }),
    )
    .mockImplementationOnce(async () => new Response('invalid', { status: 409 }))
    .mockImplementationOnce(async () => new Response(null, { status: 409 }))
    .mockImplementationOnce(async () =>
      Response.json({ error: 'student_duplicate' }, { status: 409 }),
    )
    .mockImplementationOnce(async () => new Response(null, { status: 503 }))
  vi.stubGlobal('fetch', fetch)
  const { request } = await import('../src/neon')
  const checks = [
    ['/api/admin/students/enroll', 409, 'student_father_name_required'],
    ['/api/admin/accounts/invite', 409, undefined],
    ['/api/admin/students', 409, undefined],
    ['/api/admin/courses', 409, undefined],
    ['/api/admin/students', 503, undefined],
  ] as const
  for (const [path, status, studentNameError] of checks) {
    await expect(request(path, 'admin', {})).rejects.toMatchObject({
      status,
      stale: false,
      studentNameError,
    })
  }
  expect(fetch).toHaveBeenCalledTimes(5)
})

test('a stale HTTP conflict body cannot expose the old account name error', async () => {
  const delayed = delayedJson(409)
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>().mockResolvedValue(delayed.response))
  const { announceSessionChange, request } = await import('../src/neon')
  const pending = request('/api/admin/students', 'admin', {})
  await delayed.started
  announceSessionChange()
  delayed.finish({ error: 'student_duplicate' })
  await expect(pending).rejects.toMatchObject({
    status: 409,
    stale: true,
    studentNameError: undefined,
  })
})

test('a cancelled projection ignores a late body and the next request has no validator', async () => {
  const delayed = delayedJson()
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(delayed.response)
    .mockImplementation(async () => Response.json({ authorized: true }))
  vi.stubGlobal('fetch', fetch)
  const { createProjectionReader, getNotebookView } = await import('../src/neon')
  const { authorizeLocalGrant } = await import('../src/offlineAccess')
  authorizeLocalGrant('admin', account)
  const parse = vi.fn((raw: unknown) => raw)
  const read = createProjectionReader(parse)
  const controller = new AbortController()
  const pending = read('/api/admin', 'admin', undefined, controller.signal)
  await delayed.started
  controller.abort()
  delayed.finish({ private: 'discard' })
  await expect(pending).rejects.toBe(controller.signal.reason)
  await expect(getNotebookView('admin', undefined, controller.signal)).rejects.toBe(
    controller.signal.reason,
  )
  expect(parse).not.toHaveBeenCalled()
  expect(await read('/api/admin', 'admin', undefined)).toEqual({ authorized: true })
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(new Headers(fetch.mock.calls[1][1]?.headers).get('if-none-match')).toBeNull()
})

test('timestamped saves keep ordered edit identity and send an exact caller-initiated retry', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-29T04:30:00Z'))
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ saved: true }))
    .mockResolvedValueOnce(new Response(null, { status: 304 }))
  vi.stubGlobal('fetch', fetch)
  const { request } = await import('../src/neon')
  const first = newEditVersion()
  const second = newEditVersion(first)
  expect(second.time).toBe('2026-12-29T04:30:00.001Z')
  expect(second.id).not.toBe(first.id)
  const path = '/api/admin/courses'
  const body = { name: 'Synthetic course' }
  await expect(request(path, 'admin', body, true, first)).rejects.toMatchObject({ status: 503 })
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(await request(path, 'admin', body, true, first)).toEqual({ saved: true })
  await expect(request(path, 'admin', null, true, second)).rejects.toMatchObject({ status: 304 })
  expect(fetch).toHaveBeenCalledTimes(3)
  const [url, init] = fetch.mock.calls[0]
  expect(url).toBe(origin + path)
  expect(init).toMatchObject({
    method: 'POST',
    body: JSON.stringify(body),
    credentials: 'same-origin',
    mode: 'cors',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
  })
  const headers = new Headers(init?.headers)
  expect(Object.fromEntries(headers)).toEqual({
    'content-type': 'application/json',
    'x-edit-id': first.id,
    'x-edit-time': first.time,
    'x-user-id': 'admin',
  })
  expect(fetch.mock.calls[1][1]?.headers).toEqual(headers)
  expect(fetch.mock.calls[1][1]?.body).toBe(init?.body)
  expect(fetch.mock.calls[2][1]?.body).toBe('null')
})

test('account transport keeps exact targets and validator, and enforces same-origin timeout and cancellation', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ authorized: true }, { headers: { ETag: validator } }))
    .mockResolvedValueOnce(new Response(null, { status: 304 }))
  vi.stubGlobal('fetch', fetch)
  const { createProjectionReader, request } = await import('../src/neon')
  const { authorizeLocalGrant } = await import('../src/offlineAccess')
  authorizeLocalGrant('admin', account)
  await expect(request('//elsewhere.test/api/me', 'admin')).rejects.toBeInstanceOf(TypeError)
  const read = createProjectionReader((value) => value)
  const controller = new AbortController()
  const path = '/api/notebook?focusView=history&focusBefore=9007199254740993'
  const first = await read(path, 'admin', 'history')
  expect(await read(path, 'admin', 'history', controller.signal)).toBe(first)
  const [url, init] = fetch.mock.calls[1]
  expect(url).toBe(origin + path)
  expect(init).toMatchObject({
    method: 'GET',
    credentials: 'same-origin',
    mode: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
  })
  expect(Object.fromEntries(new Headers(init?.headers))).toEqual({
    'if-none-match': validator,
    'x-user-id': 'admin',
  })
  controller.abort()
  expect(init?.signal?.reason).toBe(controller.signal.reason)
  await expect(read(path, 'admin', 'history', controller.signal)).rejects.toBe(
    controller.signal.reason,
  )

  const deadline = new AbortController()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
  const responseHeaders = Promise.withResolvers<Response>()
  fetch.mockReturnValueOnce(responseHeaders.promise)
  const timed = read(path, 'admin', 'history')
  expect(timeout).toHaveBeenCalledExactlyOnceWith(15000)
  const reason = new DOMException('Timed out', 'TimeoutError')
  deadline.abort(reason)
  responseHeaders.resolve(new Response(null, { status: 304 }))
  await expect(timed).rejects.toBe(reason)
  expect(fetch).toHaveBeenCalledTimes(3)
})

test.each([
  'https://elsewhere.test/api/notebook',
  '//elsewhere.test/api/notebook',
  'https://sub.wartaqi.test/api/notebook',
  'https://wartaqi.test:8443/api/notebook',
  'http://wartaqi.test/api/notebook',
  'blob:https://wartaqi.test/token',
  'https://user@wartaqi.test/api/notebook',
  '//:password@wartaqi.test/api/notebook',
])('rejects disallowed POST target %s before browser fetch', async (target) => {
  const fetch = vi.fn<typeof globalThis.fetch>()
  vi.stubGlobal('fetch', fetch)
  const { sanadBrowserFetch } = await import('../src/sanadBrowserFetch')
  const { request } = await import('../src/neon')
  await expect(sanadBrowserFetch(target, { method: 'POST' })).rejects.toBeInstanceOf(TypeError)
  await expect(request(target, 'admin', {})).rejects.toBeInstanceOf(TypeError)
  expect(fetch).not.toHaveBeenCalled()
})

test('the query fetch boundary checks the final URL against the current browser origin', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
  vi.stubGlobal('fetch', fetch)
  const { request } = await import('../src/neon')
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), { location: new URL('https://elsewhere.test/app') }),
  )

  await expect(request('/api/admin/courses', 'admin', {})).rejects.toBeInstanceOf(TypeError)
  expect(fetch).not.toHaveBeenCalled()
})

test.each([
  ['manual', 'manual'],
  ['follow', 'error'],
] as const)('browser POST transport maps redirect mode %s to %s', async (redirect, expected) => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response())
  vi.stubGlobal('fetch', fetch)
  const { sanadBrowserFetch } = await import('../src/sanadBrowserFetch')
  const body = JSON.stringify({ saved: true })
  await sanadBrowserFetch('//wartaqi.test/api/notebook', { method: 'POST', body, redirect })
  expect(fetch).toHaveBeenCalledExactlyOnceWith(`${origin}/api/notebook`, {
    method: 'POST',
    body,
    credentials: 'same-origin',
    mode: 'cors',
    redirect: expected,
    referrerPolicy: 'no-referrer',
  })
})

test('cancelling an account POST preserves the abort reason and sends the body once', async () => {
  const response = Promise.withResolvers<Response>()
  const fetch = vi.fn<typeof globalThis.fetch>().mockReturnValue(response.promise)
  vi.stubGlobal('fetch', fetch)
  const { requestAccountJson } = await import('../src/sanadQuery')
  const controller = new AbortController()
  const options = { body: { active: true }, signal: controller.signal }
  const path = '/api/admin/enrollments/membership'
  const pending = requestAccountJson(path, 'admin', options)
  const reason = new DOMException('Write cancelled', 'AbortError')
  controller.abort(reason)
  response.resolve(Response.json({ saved: true }))

  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    origin + path,
    expect.objectContaining({ method: 'POST', mode: 'cors', body: JSON.stringify(options.body) }),
  )
  expect(fetch.mock.calls[0][1]?.signal?.reason).toBe(reason)
  await expect(pending).rejects.toBe(reason)
  await expect(requestAccountJson(path, 'admin', options)).rejects.toBe(reason)
  expect(fetch).toHaveBeenCalledTimes(1)
})
