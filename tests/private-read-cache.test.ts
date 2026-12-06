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
    const { createProjectionReader, request } = await import('../src/neon')
    const schema = z.object({ value: z.union([z.number(), z.string()]) })
    const read = createProjectionReader((value) => schema.parse(value))
    const projection = (path: string, user: string) => read(path, user, undefined)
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
    const valid = await getNotebook('teacher')
    expect(valid).toMatchObject(notebook)
    expect(await getNotebook('teacher')).toBe(valid)
    expect(seen).toEqual([null, null, validator])
  } finally {
    restoreBrowserGlobals()
  }
})

test('typed projections reuse only values accepted by the same reader and context', async () => {
  const restoreBrowserGlobals = installBrowserGlobals()
  const path = '/api/student/attendance'
  const validator = 'W/"synthetic"'
  const seen: (string | null)[] = []
  let malformed = false
  let denied = false
  globalThis.fetch = async (_input, init) => {
    const supplied = new Headers(init?.headers).get('if-none-match')
    seen.push(supplied)
    if (denied) return new Response(null, { status: 403 })
    if (!malformed && supplied === validator) return new Response(null, { status: 304 })
    return Response.json({ value: malformed ? null : 1 }, { headers: { ETag: validator } })
  }
  try {
    const { createProjectionReader } = await import('../src/neon')
    const schema = z.object({ value: z.number() })
    let parsed = 0
    const parse = (value: unknown, context: string) => {
      parsed++
      return { ...schema.parse(value), context }
    }
    const read = createProjectionReader(parse)
    const otherReader = createProjectionReader(parse)
    authorizeLocalGrant(
      'student',
      neonAccountSchema.parse({
        role: 'student',
        id: '439a3c8c-50d4-48cf-9b47-9ecd2b6189aa',
        name: 'Synthetic',
        canRead: true,
        canWrite: false,
        expiresAt: null,
      }),
    )

    const first = await read(path, 'student', 'first')
    expect(await read(path, 'student', 'first')).toBe(first)
    expect(parsed).toBe(1)
    expect(await read(path, 'student', 'second')).toEqual({ value: 1, context: 'second' })
    expect(await otherReader(path, 'student', 'second')).toEqual({ value: 1, context: 'second' })
    expect(seen).toEqual([null, validator, null, null])

    malformed = true
    await expect(otherReader(path, 'student', 'second')).rejects.toBeInstanceOf(z.ZodError)
    expect(seen.at(-1)).toBe(validator)
    malformed = false
    await otherReader(path, 'student', 'second')
    expect(seen.at(-1)).toBeNull()

    denied = true
    await expect(otherReader(path, 'student', 'second')).rejects.toMatchObject({ status: 403 })
    expect(seen.at(-1)).toBe(validator)
    denied = false
    await otherReader(path, 'student', 'second')
    expect(seen.at(-1)).toBeNull()
  } finally {
    restoreBrowserGlobals()
  }
})

test('a late 304 refetches after replacement and discards data after a grant change', async () => {
  const restoreBrowserGlobals = installBrowserGlobals()
  const path = '/api/student/attendance'
  const seen: (string | null)[] = []
  let revision = 1
  let next: ReturnType<typeof Promise.withResolvers<Response>> | undefined
  globalThis.fetch = async (_input, init) => {
    const supplied = new Headers(init?.headers).get('if-none-match')
    const validator = `W/"${revision}"`
    seen.push(supplied)
    if (next) {
      const delayed = next
      next = undefined
      return delayed.promise
    }
    if (supplied === validator) return new Response(null, { status: 304 })
    return Response.json({ revision }, { headers: { ETag: validator } })
  }
  try {
    const { createProjectionReader } = await import('../src/neon')
    const schema = z.object({ revision: z.number() })
    const read = createProjectionReader((value) => schema.parse(value))
    const account = neonAccountSchema.parse({
      role: 'student',
      id: '439a3c8c-50d4-48cf-9b47-9ecd2b6189aa',
      name: 'Synthetic',
      canRead: true,
      canWrite: false,
      expiresAt: null,
    })
    authorizeLocalGrant('student', account)
    expect(await read(path, 'student', undefined)).toEqual({ revision: 1 })

    const replaced = Promise.withResolvers<Response>()
    next = replaced
    const older = read(path, 'student', undefined)
    revision = 2
    const latest = await read(path, 'student', undefined)
    replaced.resolve(new Response(null, { status: 304 }))
    expect(await older).toEqual(latest)
    expect(await read(path, 'student', undefined)).toBe(latest)
    expect(seen).toEqual([null, 'W/"1"', 'W/"1"', null, 'W/"2"'])

    const changed = Promise.withResolvers<Response>()
    next = changed
    const stale = read(path, 'student', undefined)
    authorizeLocalGrant('student', { ...account, id: 'c68e0569-dd55-4071-b12f-ed6cb566fae4' })
    changed.resolve(new Response(null, { status: 304 }))
    await expect(stale).rejects.toMatchObject({ status: 409 })
    expect(seen).toHaveLength(6)
    expect(await read(path, 'student', undefined)).not.toBe(latest)
    expect(seen.at(-1)).toBeNull()
  } finally {
    restoreBrowserGlobals()
  }
})
