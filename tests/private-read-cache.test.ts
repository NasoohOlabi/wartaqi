import { expect, test } from 'vitest-runner'
import { neonAccountSchema } from '../shared/neon'
import { authorizeLocalGrant, clearOfflineAccess } from '../src/offlineAccess'
import { z } from 'zod'

function installBrowserGlobals() {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const originalFetch = globalThis.fetch
  const storage = new Map<string, string>()
  const windowTarget = new EventTarget()
  Object.defineProperty(windowTarget, 'location', { value: new URL('http://localhost/') })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: windowTarget })
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  })
  return () => {
    clearOfflineAccess()
    globalThis.fetch = originalFetch
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
}

test('private read memory is purged on account and grant changes and ignores stale completions', async () => {
  const restoreBrowserGlobals = installBrowserGlobals()
  const seen: (string | null)[] = []
  let pending: ReturnType<typeof Promise.withResolvers<Response>> | undefined
  globalThis.fetch = async (_input: string | URL | Request, init?: RequestInit) => {
    const validator = new Headers(init?.headers).get('if-none-match')
    seen.push(validator)
    if (pending && String(_input).endsWith('/api/notebook')) return pending.promise
    return validator
      ? new Response(null, { status: 304 })
      : Response.json({ value: seen.length }, { headers: { ETag: 'W/"one"' } })
  }
  try {
    const { readProjection, request } = await import('../src/neon')
    const parse = z.object({ value: z.union([z.number(), z.string()]) }).parse
    const projection = (path: string, user: string) => readProjection(path, user, parse)
    const account = neonAccountSchema.parse({
      role: 'student',
      id: '439a3c8c-50d4-48cf-9b47-9ecd2b6189aa',
      name: 'Synthetic',
      canRead: true,
      canWrite: false,
      expiresAt: null,
    })
    authorizeLocalGrant('one', account)
    expect(await projection('/api/student/attendance', 'one')).toEqual({ value: 1 })
    expect(await projection('/api/student/attendance', 'one')).toEqual({ value: 1 })
    expect(seen).toEqual([null, 'W/"one"'])
    pending = Promise.withResolvers<Response>()
    const stale = projection('/api/notebook', 'one')
    authorizeLocalGrant('two', account)
    pending.resolve(Response.json({ value: 'stale' }, { headers: { ETag: 'W/"old"' } }))
    await stale
    pending = undefined
    expect(await projection('/api/student/attendance', 'two')).toEqual({ value: 4 })
    expect(seen[3]).toBeNull()
    authorizeLocalGrant('two', { ...account, id: 'c68e0569-dd55-4071-b12f-ed6cb566fae4' })
    await projection('/api/student/attendance', 'two')
    expect(seen[4]).toBeNull()
    pending = Promise.withResolvers<Response>()
    const notebook = projection('/api/notebook', 'two')
    await request('/api/me', 'two')
    pending.resolve(Response.json({ value: 'notebook' }, { headers: { ETag: 'W/"notebook"' } }))
    await notebook
    pending = undefined
    expect(await projection('/api/notebook', 'two')).toEqual({ value: 'notebook' })
    expect(seen.at(-1)).toBe('W/"notebook"')
  } finally {
    restoreBrowserGlobals()
  }
})

test('a malformed notebook response cannot seed a conditional read', async () => {
  const restoreBrowserGlobals = installBrowserGlobals()
  const teacher = neonAccountSchema.parse({
    role: 'teacher',
    id: '439a3c8c-50d4-48cf-9b47-9ecd2b6189aa',
    name: 'Synthetic',
    canRead: true,
    canWrite: true,
    expiresAt: null,
  })
  const notebook = { teacher, students: [], courses: [], enrollments: [], events: [] }
  const seen: (string | null)[] = []
  const validator = 'W/"notebook"'
  globalThis.fetch = async (_input, init) => {
    const supplied = new Headers(init?.headers).get('if-none-match')
    seen.push(supplied)
    if (supplied) return new Response(null, { status: 304 })
    return Response.json(seen.length === 1 ? { ...notebook, students: null } : notebook, {
      headers: { ETag: validator },
    })
  }
  try {
    const { getNotebook, InvalidNotebookSnapshotError } = await import('../src/neon')
    authorizeLocalGrant('teacher', teacher)
    await expect(getNotebook('teacher')).rejects.toBeInstanceOf(InvalidNotebookSnapshotError)
    await expect(getNotebook('teacher')).resolves.toMatchObject(notebook)
    await expect(getNotebook('teacher')).resolves.toMatchObject(notebook)
    expect(seen).toEqual([null, null, validator])
  } finally {
    restoreBrowserGlobals()
  }
})
