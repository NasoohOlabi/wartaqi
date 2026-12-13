import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { setTimeout as pause } from 'node:timers/promises'
import { promisify } from 'node:util'
import { chromium, devices, expect } from '@playwright/test'
import { startMeter } from './meter.mjs'
import { sampleResources } from './resources.mjs'

const [label, network, ...ports] = process.argv.slice(2)
if (
  !label ||
  !['hplus', 'hplus-warm', 'hplus-admin', 'hplus-dashboard', 'lan', 'lan-preparation'].includes(
    network,
  ) ||
  ports.length !== 2
)
  throw new Error('Usage: node scripts/performance/journey.mjs LABEL NETWORK PROXY_PORT APP_PORT')
if (!/^[a-z0-9-]+$/.test(label)) throw new Error('Use a lowercase report label')
const [proxyPort, appPort] = ports.map(Number)
const origin = 'http://127.0.0.1:' + proxyPort
const output = '.artifacts/performance/'
const password = (await readFile(output + 'fixture-password.local', 'utf8')).trim()
const exec = promisify(execFile)
const isolatedDatabase = 'wartaq-perf-run-db'
const course = fixtureId('course-1')
const date = '2026-11-21'
const name = 'Fixture learner 0001'
const net = network.startsWith('hplus')
  ? { offline: false, latency: 600, downloadThroughput: 50_000, uploadThroughput: 12_500 }
  : null
const steps = []
const navigation = []
const meter = await startMeter(proxyPort, appPort)
const browser = await chromium.launch()
const contextOptions = {
  ...devices['iPhone 13'],
  baseURL: origin,
  locale: 'en-US',
  timezoneId: 'Asia/Damascus',
}

function fixtureId(label) {
  const hash = createHash('md5').update(label).digest('hex')
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    '4' + hash.slice(13, 16),
    '8' + hash.slice(17, 20),
    hash.slice(20),
  ].join('-')
}

async function device() {
  const context = await browser.newContext(contextOptions)
  context.setDefaultTimeout(75_000)
  await context.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'en'))
  const page = await context.newPage()
  const cdp = net ? await context.newCDPSession(page) : null
  if (cdp) {
    await cdp.send('Network.enable')
    await cdp.send('Network.emulateNetworkConditions', net)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 2 })
  }
  return { context, page, cdp }
}

async function setOffline({ context, cdp }, offline) {
  await context.setOffline(offline)
  if (cdp) await cdp.send('Network.emulateNetworkConditions', { ...net, offline })
}

async function step(label, action) {
  console.log(label)
  meter.phase(label)
  const start = performance.now()
  try {
    await action()
    steps.push({ label, ms: Math.round(performance.now() - start), passed: true })
  } catch (error) {
    steps.push({
      label,
      ms: Math.round(performance.now() - start),
      passed: false,
      error: String(error).slice(0, 1200),
    })
    throw error
  }
}

async function signIn(page, destination, phone, ready) {
  await page.goto(destination, { waitUntil: 'domcontentloaded' })
  await page.getByLabel('Phone number', { exact: true }).fill(phone)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await ready()
  await captureNavigation(page, destination)
}

async function captureNavigation(page, label) {
  navigation.push({
    label,
    ...(await page.evaluate(() => ({
      firstPaintMs: performance.getEntriesByName('first-paint')[0]?.startTime ?? null,
      firstContentfulPaintMs:
        performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null,
      uiReadyMs: performance.now(),
    }))),
  })
}

const checking = expect.configure({ timeout: 60_000 })
let stopMeasurement = await sampleResources()
let activePhase = null
let measured
let sessionRecovery
const attendanceUrl = '/?page=app&tab=attendance&course=' + course + '&date=' + date
const classRow = (teacher) => teacher.getByLabel('Attendance for ' + name)
const learnerMark = (learner, status) =>
  learner
    .getByRole('row')
    .filter({ has: learner.getByText(date, { exact: true }) })
    .getByText(status, { exact: true })

async function checkSessionRecovery(page, learner, statuses) {
  await page.bringToFront()
  const teacherId = fixtureId('staff-login-1')
  const get = (path, userId = teacherId) =>
    page.request.get(path, { headers: { 'x-user-id': userId } })
  const getGrant = () => page.evaluate(() => localStorage.getItem('wartaq-local-grant'))
  const grant = await getGrant()
  expect(grant, 'The fixture teacher prepared offline access').toBeTruthy()

  statuses.before = (await get('/api/me')).status()
  expect(statuses.before, 'The teacher session is valid').toBe(200)
  statuses.mismatchedIdentity = (await get('/api/me', fixtureId('staff-login-0'))).status()
  expect(statuses.mismatchedIdentity, 'A mismatched identity is unauthorized').toBe(401)
  statuses.forbiddenRole = (await get('/api/admin')).status()
  expect(statuses.forbiddenRole, 'A teacher cannot open administrator data').toBe(403)

  const database = 'wartaq_run_' + label.replaceAll('-', '_')
  const runSql = (sql) =>
    exec(
      'docker',
      [
        'exec',
        isolatedDatabase,
        'psql',
        '-X',
        '-U',
        'postgres',
        '-d',
        database,
        '-v',
        'ON_ERROR_STOP=1',
        '-c',
        `SET lock_timeout = '5s'; ${sql}`,
      ],
      { timeout: 10_000 },
    )
  const pending = page.getByText(/Offline.*1 pending changes/)
  const retry = page.getByRole('button', { name: 'Try again', exact: true })
  let delivery
  // The app can connect to PostgreSQL, but its session queries cannot resolve this relation.
  await runSql('ALTER TABLE neon_auth.session RENAME TO session_perf_outage')
  try {
    statuses.accountDuringOutage = (await get('/api/me')).status()
    expect(statuses.accountDuringOutage, 'A session query failure is retryable').toBe(503)
    const [session] = await Promise.all([
      page.waitForResponse(
        (response) => new URL(response.url()).pathname === '/api/auth/get-session',
      ),
      page.reload({ waitUntil: 'domcontentloaded' }),
    ])
    statuses.authDuringOutage = session.status()
    expect(statuses.authDuringOutage, 'Browser session restoration is retryable').toBe(503)
    await checking(page.getByText('Offline', { exact: true })).toBeVisible()
    await checking(
      classRow(page).getByRole('button', { name: 'present', exact: true }),
    ).toHaveAttribute('aria-pressed', 'false')
    expect(await getGrant(), 'The outage preserves the teacher grant').toBe(grant)
    await page.getByRole('button', { name, exact: true }).click()
    await page
      .getByRole('region', { name: 'Attendance', exact: true })
      .getByRole('button', { name: 'excused', exact: true })
      .click()
    await checking(pending).toBeVisible()
    await checking(retry).toBeEnabled()
    delivery = page.waitForResponse(
      (response) =>
        response.ok() &&
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/attendance/sync',
    )
    void delivery.catch(() => {})
  } finally {
    await runSql('ALTER TABLE neon_auth.session_perf_outage RENAME TO session')
  }

  await Promise.race([delivery, retry.click()])
  const response = await delivery
  statuses.attendanceDelivery = response.status()
  expect((await response.json()).outcomes[0]?.kind, 'The queued mark was saved').toBe('saved')
  await checking(pending).toHaveCount(0)
  await checking(learnerMark(learner, 'excused')).toBeVisible()
  statuses.after = (await get('/api/me')).status()
  expect(statuses.after, 'The same teacher session resumed').toBe(200)
  expect(await getGrant(), 'Recovery preserves the teacher grant').toBe(grant)
}

try {
  if (network === 'lan-preparation') {
    const administrator = await device()
    const dashboard = administrator.page.getByRole('region', { name: 'Dashboard' })
    await step('administrator-prepares-full-offline-notebook', async () => {
      await signIn(
        administrator.page,
        '/?page=app&course=' + course + '&date=' + date,
        '+12025551000',
        () => checking(dashboard).toBeVisible(),
      )
      await checking
        .poll(() =>
          administrator.page.evaluate(() => Boolean(localStorage.getItem('halaqa-offline-access'))),
        )
        .toBe(true)
      await checking
        .poll(() =>
          administrator.page.evaluate(
            async () => (await navigator.serviceWorker.getRegistration())?.active?.state,
          ),
        )
        .toBe('activated')
    })
    await step('administrator-opens-cached-course-summary-offline', async () => {
      await administrator.context.setOffline(true)
      await administrator.page.reload({ waitUntil: 'domcontentloaded' })
      await checking(dashboard).toBeVisible()
      await administrator.page.getByRole('button', { name: 'Take attendance' }).click()
      await administrator.page.getByRole('button', { name: 'Summary', exact: true }).click()
      await checking(
        administrator.page.getByRole('button', { name: 'Export attendance chart' }),
      ).toBeEnabled()
    })
  } else if (network === 'hplus-dashboard') {
    const administrator = await device()
    await step('cold-administrator-dashboard', async () => {
      await signIn(
        administrator.page,
        '/?page=app&course=' + course + '&date=' + date,
        '+12025551000',
        () => checking(administrator.page.getByRole('region', { name: 'Dashboard' })).toBeVisible(),
      )
      await checking(administrator.page.getByText('Students to follow up')).toBeVisible()
    })
    await step('administrator-takes-attendance', async () => {
      await administrator.page.getByRole('button', { name: 'Take attendance' }).click()
      const present = classRow(administrator.page).getByRole('button', {
        name: 'present',
        exact: true,
      })
      await checking(present).toBeEnabled()
      const delivery = administrator.page.waitForResponse(
        (response) => new URL(response.url()).pathname === '/api/attendance/sync',
      )
      await present.click()
      const response = await delivery
      if (!response.ok() || (await response.json()).outcomes[0]?.kind !== 'saved')
        throw new Error('Administrator mark was not saved in Postgres')
      await checking(present).toHaveAttribute('aria-pressed', 'true')
      await administrator.page.reload({ waitUntil: 'domcontentloaded' })
      await checking(present).toHaveAttribute('aria-pressed', 'true')
    })
    await step('administrator-opens-course-summary', async () => {
      await administrator.page.getByRole('button', { name: 'Summary', exact: true }).click()
      const row = administrator.page.getByRole('row').filter({
        has: administrator.page.getByRole('rowheader', { name, exact: true }),
      })
      const totals = [1, 0, 0, 0]
      for (let day = 1; day <= 120; day++) {
        if (((120 - day) * 960 + 1) % 41 !== 0) {
          const category = (7 + day) % 10
          totals[category < 7 ? 0 : category < 9 ? 1 : 2]++
        }
        if (day % 7 === 0 && (1 + day) % 3 === 0) totals[3]++
      }
      await checking(row.getByRole('cell')).toHaveText(totals.map(String))
      await checking(
        administrator.page.getByRole('button', { name: 'Export attendance chart' }),
      ).toBeEnabled()
    })
    await step('administrator-opens-student-detail', async () => {
      await administrator.page.getByRole('button', { name: 'Session', exact: true }).click()
      await administrator.page.getByRole('button', { name, exact: true }).click()
      await checking(
        administrator.page.getByRole('heading', { name: 'Student notes' }),
      ).toBeVisible()
      await checking(
        administrator.page.getByText(/Synthetic follow-up for learner 1 on/).first(),
      ).toBeVisible()
    })
    await step('administrator-corrects-a-mark', async () => {
      await administrator.page.getByRole('button', { name: 'Back to attendance' }).click()
      await administrator.page.getByRole('button', { name: `Correct this mark: ${name}` }).click()
      await administrator.page
        .getByLabel('Reason', { exact: true })
        .fill('Synthetic administrator browser correction')
      const delivery = administrator.page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          ['/api/events', '/api/events/correct'].includes(new URL(response.url()).pathname),
      )
      await administrator.page.getByRole('button', { name: 'Append correction' }).click()
      const response = await delivery
      if (!response.ok()) throw new Error('The correction was not saved in Postgres')
      await checking(
        classRow(administrator.page).getByRole('button', { name: 'present', exact: true }),
      ).toHaveAttribute('aria-pressed', 'false')
    })
    await step('administrator-pages-history', async () => {
      await administrator.page.goto('/?page=app&view=courses&courseView=history&course=' + course, {
        waitUntil: 'domcontentloaded',
      })
      await checking(
        administrator.page.getByRole('heading', { name: 'History & corrections' }),
      ).toBeVisible()
      await checking(
        administrator.page.getByText('Correction: Synthetic administrator browser correction', {
          exact: true,
        }),
      ).toBeVisible()
      await administrator.page.getByRole('button', { name: 'Older records', exact: true }).click()
      await checking(
        administrator.page.getByRole('button', { name: 'Newest records', exact: true }),
      ).toBeVisible()
      await checking(
        administrator.page.getByText('Correction: Synthetic administrator browser correction', {
          exact: true,
        }),
      ).toHaveCount(0)
    })
  } else {
    const staff = await device()
    const learner = await device()
    const administrator = await device()
    const present = classRow(staff.page).getByRole('button', { name: 'present', exact: true })

    await step('cold-teacher', async () => {
      await signIn(staff.page, attendanceUrl, '+12025551001', () => checking(present).toBeEnabled())
    })
    await step('teacher-offline-preparation', async () => {
      await checking
        .poll(() =>
          staff.page.evaluate(
            async () => (await navigator.serviceWorker.getRegistration())?.active?.state,
          ),
        )
        .toBe('activated')
      await checking
        .poll(() =>
          staff.page.evaluate(() => Boolean(localStorage.getItem('halaqa-offline-access'))),
        )
        .toBe(true)
    })
    await step('cold-learner', async () => {
      await signIn(learner.page, '/?page=app', '+12025552001', () =>
        checking(learner.page.getByRole('heading', { name: 'My attendance' })).toBeVisible(),
      )
      await checking(
        learner.page.getByText('Fixture course 1', { exact: true }).first(),
      ).toBeVisible()
    })
    if (network === 'hplus-warm') {
      await step('idle-after-sign-in', () => pause(95_000))
      await stopMeasurement()
      stopMeasurement = await sampleResources()
      activePhase = 'online-mark-propagation'
    }
    await step('online-mark-propagation', async () => {
      await checking(present).toHaveAttribute('aria-pressed', 'false')
      await present.click()
      await checking(present).toHaveAttribute('aria-pressed', 'true')
      await checking(learnerMark(learner.page, 'present')).toBeVisible()
    })
    await step('teacher-note', async () => {
      const text = 'Private synthetic follow-up for performance check.'
      await staff.page.getByRole('button', { name, exact: true }).click()
      const notes = staff.page.getByRole('region', { name: 'Student notes' })
      await notes.getByRole('button', { name: 'Add note', exact: true }).click()
      await notes.getByRole('textbox', { name: 'Note', exact: true }).fill(text)
      const saved = staff.page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname === '/api/student/sync',
      )
      await notes.getByRole('button', { name: 'Save note', exact: true }).click()
      if (!(await saved).ok()) throw new Error('Synthetic note was not saved')
      await checking(notes.getByText(text, { exact: true })).toBeVisible()
      await staff.page.goBack()
      await checking(present).toHaveAttribute('aria-pressed', 'true')
    })
    await step('warm-reload', async () => {
      await staff.page.reload({ waitUntil: 'domcontentloaded' })
      await checking(present).toHaveAttribute('aria-pressed', 'true')
      await checking
        .poll(() => staff.page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
        .toBe(true)
      await captureNavigation(staff.page, 'warm-reload')
    })
    await step('offline-reload-and-queue', async () => {
      await setOffline(staff, true)
      await staff.page.reload({ waitUntil: 'domcontentloaded' })
      await checking(staff.page.getByText('Offline', { exact: true })).toBeVisible()
      await checking(present).toHaveAttribute('aria-pressed', 'true')
      await present.click()
      await checking(staff.page.getByText(/Offline.*1 pending changes/)).toBeVisible()
      await checking(present).toHaveAttribute('aria-pressed', 'false')
      await staff.page.reload({ waitUntil: 'domcontentloaded' })
      await checking(staff.page.getByText(/Offline.*1 pending changes/)).toBeVisible()
      await checking(present).toHaveAttribute('aria-pressed', 'false')
      await checking(learnerMark(learner.page, 'present')).toBeVisible()
    })
    await step('reconnect-and-delivery', async () => {
      await setOffline(staff, false)
      await checking(
        learner.page.getByText('Fixture course 1', { exact: true }).first(),
      ).toBeVisible()
      await checking(
        learner.page
          .getByRole('row')
          .filter({ has: learner.page.getByText(date, { exact: true }) }),
      ).toHaveCount(0)
      await checking(
        learner.page.getByText('Private synthetic follow-up', { exact: false }),
      ).toHaveCount(0)
    })
    if (network === 'lan' || network === 'hplus-admin') {
      await step('cold-administrator', async () => {
        await signIn(administrator.page, '/?page=app&view=settings', '+12025551000', () =>
          checking(administrator.page.getByRole('heading', { name: 'Accounts' })).toBeVisible(),
        )
        await checking(
          administrator.page.getByRole('searchbox', { name: 'Search accounts' }),
        ).toBeVisible()
      })
    }
    if (network === 'lan' && process.env.WARTAQ_PERF_DB === isolatedDatabase) {
      measured = { resources: await stopMeasurement(), requests: structuredClone(meter.samples) }
      console.log('teacher-session-query-recovery')
      sessionRecovery = { passed: false, statuses: {} }
      try {
        await checkSessionRecovery(staff.page, learner.page, sessionRecovery.statuses)
        sessionRecovery.passed = true
      } catch (error) {
        sessionRecovery.error = String(error).slice(0, 1200)
        throw error
      }
    }
  }
} finally {
  await browser.close()
  await meter.close()
  const metrics = measured ?? { requests: meter.samples, resources: await stopMeasurement() }
  await writeFile(
    output + label + '-' + network + '.json',
    JSON.stringify(
      {
        network,
        net,
        steps,
        navigation,
        activePhase,
        ...metrics,
        ...(sessionRecovery && { sessionRecovery }),
      },
      null,
      2,
    ) + '\n',
  )
}
