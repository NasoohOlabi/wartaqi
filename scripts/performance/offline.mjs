import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { stripVTControlCharacters } from 'node:util'
import { chromium, devices, expect, firefox, webkit } from '@playwright/test'
import { expectedSteps, partitionCases, protocol } from './offline-matrix.mjs'
import { startOfflineMeter } from './offline-meter.mjs'
import { changes, phones, scenarios, workspace } from './offline-scenarios.mjs'

const [label, proxyArg, appArg, fixture, ...extra] = process.argv.slice(2)
const proxyPort = Number(proxyArg)
const appPort = Number(appArg)
const password = process.env.WARTAQ_PERF_PASSWORD
const web = process.env.WARTAQ_PERF_WEB ?? ''
const database = process.env.WARTAQ_PERF_DB ?? ''
const device = process.env.WARTAQ_PERF_OFFLINE_DEVICE ?? 'phone'
const engine = process.env.WARTAQ_PERF_BROWSER ?? 'chromium'
const shard = process.env.WARTAQ_PERF_SHARD ?? '0'
const count = Number(process.env.WARTAQ_PERF_WORKERS ?? 1)
const run = process.env.WARTAQ_PERF_RUN ?? null
const stopFile = process.env.WARTAQ_PERF_STOP_FILE
const filter = new RegExp(process.env.WARTAQ_PERF_OFFLINE_FILTER ?? '.')

if (
  extra.length ||
  !/^[a-z0-9-]+$/.test(label ?? '') ||
  ![appPort, proxyPort].every((port) => Number.isInteger(port) && port > 0 && port <= 65535) ||
  appPort === proxyPort ||
  !password ||
  !['small', 'large'].includes(fixture) ||
  !['phone', 'desktop'].includes(device) ||
  !['chromium', 'firefox', 'webkit'].includes(engine) ||
  !/^wartaq-perf(?:-[a-z0-9-]+)?-web$/.test(web) ||
  database !== web.replace(/-web$/, '-run-db')
)
  throw new Error(
    'Use run.ps1 -Mode offline with an isolated synthetic database. Expected LABEL PROXY_PORT APP_PORT FIXTURE.',
  )

const { isolated, parallel } = partitionCases(scenarios, count, filter)
const selected =
  shard === 'isolated' ? isolated : /^\d+$/.test(shard) ? parallel[Number(shard)] : undefined
if (!selected?.length) throw new Error('The offline worker selected no cases')

const origin = `http://127.0.0.1:${proxyPort}`
const output = '.artifacts/performance/'
const report = output + label + '-offline.json'
const results = []
const errors = []
const logins = new Map()
let meter
let browser
let browserVersion = null
let imageId = null
let interrupted = false
let closing
let signInCount = 0
let lastSignIn = -Infinity

const errorText = (error) =>
  stripVTControlCharacters(String(error)).replaceAll(password, '[fixture password]').slice(0, 900)
const open = (page, url) => page.goto(url, { waitUntil: 'domcontentloaded' })

function closeBrowser() {
  if (!browser) return Promise.resolve()
  closing ??= browser.close()
  return closing
}

function interrupt() {
  if (interrupted) return
  interrupted = true
  void closeBrowser().catch(() => {})
}

async function newContext(storageState) {
  const options =
    device === 'phone' ? devices['iPhone 13'] : { viewport: { width: 1440, height: 900 } }
  const context = await browser.newContext({
    ...options,
    ...(engine === 'firefox' && { isMobile: false }),
    baseURL: origin,
    locale: 'en-US',
    timezoneId: 'Asia/Damascus',
    storageState,
  })
  try {
    context.setDefaultTimeout(12000)
    context.setDefaultNavigationTimeout(12000)
    await context.addInitScript(() => {
      if (!localStorage.getItem('halaqa-language-preference'))
        localStorage.setItem('halaqa-language-preference', 'en')
    })
    return context
  } catch (error) {
    await context.close()
    throw error
  }
}

async function login(context, role) {
  recordSignIn()
  const response = await context.request.post('/api/auth/sign-in/phone', {
    headers: { origin },
    data: { phone: phones[role], password },
    timeout: 10000,
  })
  if (!response.ok())
    throw new Error(`Synthetic ${role} sign-in returned HTTP ${response.status()}`)
}

async function authState(role) {
  if (role === 'visitor') return undefined
  if (!logins.has(role)) {
    const context = await newContext()
    try {
      await login(context, role)
      const { cookies } = await context.storageState()
      logins.set(role, { cookies, origins: [] })
    } finally {
      await context.close()
    }
  }
  return logins.get(role)
}

async function independent(role, assertion) {
  const context = await newContext(await authState(role))
  try {
    await assertion(await context.newPage())
  } finally {
    await context.close()
  }
}

async function signIn(page, role, verify) {
  await page.getByLabel('Phone number', { exact: true }).fill(phones[role])
  await page.getByLabel('Password', { exact: true }).fill(password)
  recordSignIn()
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await verify(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible()
}

function recordSignIn() {
  const now = performance.now()
  if (now - lastSignIn >= 10_000) signInCount = 0
  signInCount++
  lastSignIn = now
}

async function waitForSync(page, verify) {
  await open(page, changes)
  await verify(page.getByText('No changes waiting to sync.', { exact: true })).toBeVisible()
}

async function preparedStorage(page, verify, role) {
  await verify
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
    .toBe(true)
  if (role === 'visitor') return
  const [dbName, storeName] =
    role !== 'teacher'
      ? ['wartaq-role-replicas', 'replicas']
      : ['halaqa-offline-attendance', 'snapshots']
  await verify
    .poll(() =>
      page.evaluate(
        async ({ dbName, storeName }) => {
          if (!localStorage.getItem('wartaq-local-grant')) return 0
          if (!(await indexedDB.databases()).some(({ name }) => name === dbName)) return 0
          return new Promise((resolve) => {
            const request = indexedDB.open(dbName)
            request.onerror = () => resolve(0)
            request.onsuccess = () => {
              const db = request.result
              try {
                if (!db.objectStoreNames.contains(storeName)) return resolve(0)
                const count = db.transaction(storeName).objectStore(storeName).count()
                count.onsuccess = () => resolve(count.result)
                count.onerror = () => resolve(0)
              } finally {
                db.close()
              }
            }
          })
        },
        { dbName, storeName },
      ),
    )
    .toBeGreaterThan(0)
}

async function runCase(testCase) {
  const { id, mode, scenario, index } = testCase
  const result = {
    id,
    role: scenario.role,
    requirement: scenario.requirement,
    steps: [],
    passed: false,
  }
  results.push(result)
  let context
  let page
  let flow
  let url
  const sampleStart = meter.samples.length
  const samples = () => meter.samples.slice(sampleStart)
  const caseMeter = {
    get samples() {
      return samples()
    },
    reply(path, options) {
      const fault = meter.reply(path, options)
      result.replyFault = { path, kind: options?.drop ? 'lost' : 'late', outcome: fault.state }
      return fault
    },
  }
  const steps = expectedSteps(testCase)

  async function step(action) {
    const [name, budgetMs] = steps[result.steps.length]
    meter.phase(`${id} ${name}`)
    const start = performance.now()
    let error
    try {
      page?.setDefaultTimeout(budgetMs)
      page?.setDefaultNavigationTimeout(budgetMs)
      await action(expect.configure({ timeout: budgetMs }), budgetMs)
    } catch (cause) {
      error = errorText(cause)
    }
    const elapsedMs = Math.ceil(performance.now() - start)
    const passed = !error && elapsedMs <= budgetMs
    result.steps.push({ name, budgetMs, elapsedMs, passed, ...(error && { error }) })
    return passed
  }

  async function reopen(budgetMs) {
    await page.close()
    page = await context.newPage()
    page.setDefaultTimeout(budgetMs)
    page.setDefaultNavigationTimeout(budgetMs)
  }

  try {
    if (
      !(await step(async (verify) => {
        context = await newContext(
          scenario.freshSession ? undefined : await authState(scenario.role),
        )
        if (scenario.freshSession) await login(context, scenario.role)
        page = await context.newPage()
        flow = scenario.flow({
          open,
          waitForSnapshot: () => preparedStorage(page, verify, scenario.role),
          index,
          mode,
          password,
          signIn,
          meter: caseMeter,
          independent,
          waitForSync,
          value: `Offline ${label} ${index}`,
        })
        await open(page, workspace)
        await flow.prepare(page, verify)
        await preparedStorage(page, verify, scenario.role)
        if (mode === 'broken-socket') {
          await verify
            .poll(() => samples().some(({ status, closed }) => status === 101 && !closed))
            .toBe(true)
        }
        url = page.url()
      }))
    )
      return

    const cut = meter.samples.length
    const offline = mode === 'offline' || mode === 'reconnect'
    if (offline) {
      meter.network('disconnected')
      await context.setOffline(true)
    } else if (mode === 'stalled' || mode === 'broken-socket') {
      meter.network(mode)
    }
    const during = () => meter.samples.slice(cut)
    function checkOutage(verify) {
      if (offline || mode === 'stalled')
        verify(during().filter(({ path, fault }) => path.startsWith('/api/') && !fault)).toEqual([])
    }

    if (
      !(await step(async (verify, budgetMs) => {
        if (mode === 'offline') {
          await reopen(budgetMs)
          await open(page, url)
        }
        if (mode === 'stalled') {
          await page.evaluate(() => {
            void fetch('/api/me', { cache: 'no-store' }).catch(() => {})
          })
          await verify
            .poll(() =>
              during().some(({ path, fault }) => path === '/api/me' && fault === 'stalled'),
            )
            .toBe(true)
        }
        verify(await page.evaluate(() => navigator.onLine)).toBe(!offline)
        await flow.exercise(page, verify, mode)
        checkOutage(verify)
      }))
    )
      return

    if (
      scenario.persist &&
      mode === 'reconnect' &&
      !(await step(async (verify, budgetMs) => {
        await reopen(budgetMs)
        await flow.persist(page, verify)
        verify(await page.evaluate(() => navigator.onLine)).toBe(false)
        checkOutage(verify)
      }))
    )
      return

    let restored = false
    async function reconnect() {
      if (restored) return
      restored = true
      meter.network('connected')
      if (mode === 'stalled') await context.setOffline(true)
      if (offline || mode === 'stalled') await context.setOffline(false)
    }

    if (
      mode !== 'offline' &&
      !(await step(async (verify) => {
        const recoveryStart = meter.samples.length
        if (mode === 'broken-socket')
          await verify
            .poll(() => samples().some(({ status, closed }) => status === 101 && closed))
            .toBe(true)
        if (offline || mode === 'stalled') await reconnect()
        if (flow.recover) await flow.recover(page, verify, reconnect)
        else {
          await open(page, url)
          await flow.prepare(page, verify)
          const path = scenario.role === 'student' ? '/api/student/attendance' : '/api/notebook'
          await verify
            .poll(() =>
              meter.samples
                .slice(recoveryStart)
                .some((sample) => sample.path === path && sample.status === 200 && sample.finished),
            )
            .toBe(true)
        }
        if (mode === 'broken-socket')
          await verify
            .poll(() => during().some(({ status, closed }) => status === 101 && !closed))
            .toBe(true)
      }))
    )
      return

    result.passed = true
  } finally {
    try {
      await context?.close()
    } finally {
      meter.reset()
    }
    const failed = result.steps.find((step) => !step.passed)
    console.log(`${result.passed ? 'PASS' : 'FAIL'} ${id}${failed ? ` (${failed.name})` : ''}`)
    if (failed?.error) console.error(failed.error.split('\n').slice(0, 3).join('\n'))
  }
}

async function checkpoint(complete) {
  const passed = results.filter((result) => result.passed).length
  const data = {
    protocol,
    label,
    run,
    engine,
    device,
    fixture,
    shard,
    browser: browserVersion,
    imageId,
    complete,
    errors,
    selected: selected.length,
    passed,
    results,
    requests: meter?.samples ?? [],
  }
  await writeFile(report + '.tmp', JSON.stringify(data, null, 2) + '\n')
  await rename(report + '.tmp', report)
  return passed
}

await mkdir(output, { recursive: true })
process.on('SIGINT', interrupt)
process.on('SIGTERM', interrupt)
const stop =
  stopFile &&
  setInterval(() => {
    if (existsSync(stopFile)) interrupt()
  }, 100).unref()
try {
  await checkpoint(false)
  const docker = (args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 10000 }).trim()
  if (docker(['port', web, '3000/tcp']) !== `127.0.0.1:${appPort}`)
    throw new Error('The app port must belong to the isolated benchmark container')
  imageId = docker(['inspect', '--format', '{{.Image}}', web])
  meter = await startOfflineMeter(proxyPort, appPort)
  for (const testCase of selected) {
    if (interrupted || (stopFile && existsSync(stopFile))) break
    if (!browser || (engine === 'webkit' && process.platform === 'win32')) {
      await closeBrowser()
      closing = undefined
      browser = await { chromium, firefox, webkit }[engine].launch({ timeout: 15000 })
      browserVersion = browser.version()
      if (interrupted) break
    }
    // The Rust server limits fixture sign-ins per client across this worker's cases.
    if (
      signInCount >= 3 &&
      (testCase.scenario.freshSession ||
        testCase.scenario.role === 'visitor' ||
        !logins.has(testCase.scenario.role))
    )
      await delay(Math.max(0, 10_050 - (performance.now() - lastSignIn)))
    if (interrupted) break
    await runCase(testCase)
    await checkpoint(false)
  }
} catch (error) {
  errors.push(errorText(error))
} finally {
  const cleanup = await Promise.allSettled([closeBrowser(), meter?.close()])
  for (const error of cleanup) if (error.status === 'rejected') errors.push(errorText(error.reason))
  clearInterval(stop)
  if (interrupted || (stopFile && existsSync(stopFile))) errors.push('Offline worker interrupted')
  const complete = !errors.length && results.length === selected.length
  const passed = await checkpoint(complete)
  const rows = results.map(
    ({ id, passed, steps }) =>
      `| ${id} | ${passed ? 'Pass' : 'Fail'} | ${steps.map(({ name, elapsedMs }) => `${name} ${elapsedMs} ms`).join(' / ')} |`,
  )
  await writeFile(
    output + label + '-offline.md',
    [
      `# Wartaqi offline benchmark · ${label}`,
      '',
      `${passed}/${selected.length} passed on ${device} ${engine} ${browserVersion ?? 'unavailable'} with the ${fixture} fixture.`,
      '',
      ...errors,
      '',
      '| Case | Result | Steps |',
      '| --- | --- | --- |',
      ...rows,
      '',
    ].join('\n'),
  )
  for (const error of errors) console.error(error)
  console.log(`${passed}/${selected.length} passed. Report ${report}`)
  if (!complete || (!run && passed !== selected.length)) process.exitCode = 1
  process.off('SIGINT', interrupt)
  process.off('SIGTERM', interrupt)
  // The checkpoint and summaries have reached disk and the proxy and browser have closed.
  setTimeout(() => {
    console.warn(`Offline worker ${label} still has active resources after cleanup`)
    process.exit()
  }, 2000).unref()
}
