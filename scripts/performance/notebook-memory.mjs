import { deepStrictEqual, equal, ok } from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { readContainerResources } from './resources.mjs'

const directory = '.artifacts/performance/'
const session = z.object({ user: z.object({ id: z.string().min(1) }) })
const catalog = z.object({
  focus: z.object({ kind: z.literal('catalog') }),
  courses: z.array(z.object({ id: z.uuid(), name: z.string() })),
  students: z.array(z.object({ studentId: z.uuid() })).length(480),
})
const idleMs = 20_000
const rounds = 3

export function parseProcessMemory(text) {
  const field = (name) =>
    z.coerce
      .number()
      .int()
      .nonnegative()
      .parse(new RegExp('^' + name + ':\\s+(\\d+)', 'm').exec(text)?.[1])
  return {
    rssKiB: field('Rss'),
    anonymousKiB: field('Anonymous'),
    vmHwmKiB: field('VmHWM'),
    threads: field('Threads'),
  }
}

async function memory(container) {
  // The production runtime has no shell or cat. Read its PID namespace from
  // the local fixture image, without sharing its network or mounting files.
  const text = execFileSync(
    'docker',
    [
      'run',
      '--rm',
      '--pull',
      'never',
      '--network',
      'none',
      '--pid',
      'container:' + container,
      '--cap-add',
      'SYS_PTRACE',
      '--entrypoint',
      'cat',
      'postgres:17',
      '/proc/1/smaps_rollup',
      '/proc/1/status',
    ],
    { encoding: 'utf8' },
  )
  const { usage_usec } = await readContainerResources(container)
  return { ...parseProcessMemory(text), cpuMicros: usage_usec }
}

async function measure(container, port, password) {
  const binding = execFileSync('docker', ['port', container, '3000/tcp'], {
    encoding: 'utf8',
  }).trim()
  equal(binding, `127.0.0.1:${port}`, 'App port must belong to the isolated benchmark container')
  const origin = 'http://127.0.0.1:' + port
  const responses = {}
  const initial = await memory(container)
  async function signIn(phone) {
    const response = await fetch(origin + '/api/auth/sign-in/phone', {
      method: 'POST',
      headers: { origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone, password }),
      signal: AbortSignal.timeout(30_000),
    })
    equal(response.status, 200, 'Fixture sign-in')
    const { user } = session.parse(await response.json())
    const cookie = response.headers
      .getSetCookie()
      .map((line) => line.split(';', 1)[0])
      .join('; ')
    ok(cookie, 'Missing fixture cookie')
    return { cookie, 'X-User-Id': user.id }
  }
  const admin = await signIn('+12025551000')
  const teacher = await signIn('+12025551001')
  const student = await signIn('+12025552001')
  const signedIn = await memory(container)

  const notebook = '/api/notebook'
  const focus = notebook + '?focusView='
  async function read(key, path, { headers = admin, kind, etag } = {}) {
    const response = await fetch(origin + path, {
      headers: { ...headers, 'Accept-Encoding': 'gzip', ...(etag && { 'If-None-Match': etag }) },
      signal: AbortSignal.timeout(60_000),
    })
    equal(response.status, etag ? 304 : 200, key)
    const validator = response.headers.get('etag')
    ok(validator, key + ' validator')
    if (etag) equal(validator, etag, key + ' revalidated ETag')
    const bytes = await response.bytes()
    if (etag) equal(bytes.length, 0, key + ' empty response')
    else ok(bytes.length, key + ' body')
    const body = etag ? null : JSON.parse(Buffer.from(bytes).toString('utf8'))
    if (!etag && path.startsWith(notebook)) {
      equal(body.focus?.kind, kind, key + ' focus')
      ok(Array.isArray(body.events) && Array.isArray(body.students), key + ' notebook')
      if (!kind || kind === 'session' || kind === 'history') ok(body.events.length, key + ' events')
    }
    if (path === '/api/student/attendance') {
      ok(Array.isArray(body.attendance) && body.attendance.length, key + ' attendance')
      ok(!('events' in body), key + ' privacy')
    }
    responses[key] = {
      status: response.status,
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    }
    return { body, validator }
  }

  const { body } = await read('catalog', focus + 'catalog', { kind: 'catalog' })
  const data = catalog.parse(body)
  const course = data.courses.find((item) => item.name === 'Fixture course 1')
  ok(course, 'Missing fixture course')
  const courseQuery = '&focusCourse=' + course.id
  const summary = focus + 'summary' + courseQuery
  const attendance = focus + 'session&focusDate=2026-10-31' + courseQuery
  const register = focus + 'register'
  await read('admin', '/api/admin')
  await read('session', attendance, { kind: 'session' })
  const { validator } = await read('summary', summary, { kind: 'summary' })
  await read('summaryRevalidated', summary, { etag: validator })
  await read('profile', focus + 'student&focusStudent=' + data.students[0].studentId, {
    kind: 'student',
  })
  await read('history', focus + 'history' + courseQuery, { kind: 'history' })
  await read('full', notebook)
  await read('register', register, { kind: 'register' })
  const sequential = await memory(container)
  const concurrent = []
  for (let round = 1; round <= rounds; round++) {
    await Promise.all([
      read('session' + round, attendance, { kind: 'session' }),
      read('summary' + round, summary, { kind: 'summary' }),
      read('register' + round, register, { kind: 'register' }),
      read('teacher' + round, notebook, { headers: teacher }),
      read('student' + round, '/api/student/attendance', { headers: student }),
    ])
    concurrent.push(await memory(container))
  }
  await delay(idleMs)
  const idle = await memory(container)
  return { initial, signedIn, sequential, concurrent, idle, responses }
}

if (import.meta.main) {
  const [label, webCpus, controlPort, candidatePort] = z
    .tuple([
      z.string().regex(/^[a-z0-9-]+$/),
      z.coerce.number().int().min(1).max(64),
      z.coerce.number().int().min(1).max(65535),
      z.coerce.number().int().min(1).max(65535),
    ])
    .parse(process.argv.slice(2))

  const password = (await readFile(directory + 'fixture-password.local', 'utf8')).trim()
  ok(password, 'Missing fixture password')
  const control = await measure('wartaq-pair-control', controlPort, password)
  const candidate = await measure('wartaq-pair-candidate', candidatePort, password)
  const report = {
    protocol: 'wartaq-notebook-memory-v1',
    webCpus,
    rounds,
    idleMs,
    control,
    candidate,
  }
  await writeFile(directory + label + '-memory.json', JSON.stringify(report, null, 2) + '\n')
  deepStrictEqual(candidate.responses, control.responses, 'Notebook responses changed')
  console.table({ control: control.idle, candidate: candidate.idle })
}
