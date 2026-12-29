import { expect, test as base, type Page, type Route } from '@playwright/test'
import { setTimeout as delay } from 'node:timers/promises'
import { applyGradeChanges, gradeOperationSchema, gradePath } from '../shared/gradeSync'
import { neonSnapshotSchema } from '../shared/neon'
import { offlineAttendanceSyncSchema } from '../shared/offlineAttendance'
import { offlineStudentSyncSchema } from '../shared/offlineStudent'
import { startDeploymentFixture } from './deploymentFixture'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'
import { acceptSyntheticSync } from './syntheticSync'

type Deployment = Awaited<ReturnType<typeof startDeploymentFixture>>
const test = base.extend<{ deployment: Deployment }>({
  // oxlint-disable-next-line eslint/no-empty-pattern -- Playwright requires fixture destructuring.
  deployment: async ({}, run) => {
    const deployment = await startDeploymentFixture(
      process.env.WARTAQ_DEPLOYMENT_ASSETS,
      process.env.WARTAQ_PREVIOUS_ASSETS,
    )
    try {
      await run(deployment)
    } finally {
      await deployment.close()
    }
  },
})

const version = (page: Page) => page.locator('meta[name="wartaq-asset-version"]')
async function controlled(page: Page) {
  expect(
    await page.evaluate(() => navigator.onLine),
    'Deployment fixtures start online. Give Chromium a network interface and use the browser context to disconnect.',
  ).toBe(true)
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
    .toBe(true)
}

test('a signed-in home reloads onto new assets after the socket reconnects', async ({
  page,
  context,
  deployment,
}) => {
  await context.addCookies([deployment.cookie])
  await context.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'en'))
  const url = `${deployment.origin}/?page=home`
  await page.goto(url)
  await controlled(page)
  await expect(version(page)).toHaveAttribute('content', deployment.initialVersion)
  await expect.poll(() => deployment.counts.connections).toBe(1)
  await expect(page.getByText('App updated', { exact: true })).toHaveCount(0)
  const workerRequests = deployment.counts.workerRequests
  deployment.hint({ version: deployment.nextVersion })
  deployment.hint(deployment.initialVersion)

  // Give a redundant worker request time to reach the local fixture.
  await delay(300)
  expect(deployment.counts.workerRequests).toBe(workerRequests)
  expect(deployment.counts.navigations).toBe(1)

  // The socket can reach the replacement before a worker request reaches it.
  deployment.hint(deployment.nextVersion)
  deployment.hint(deployment.nextVersion)
  await expect.poll(() => deployment.counts.workerRequests).toBe(workerRequests + 1)
  await expect(version(page)).toHaveAttribute('content', deployment.initialVersion)

  deployment.deploy()
  await expect(version(page)).toHaveAttribute('content', deployment.nextVersion, { timeout: 15000 })
  await expect(page.getByText('App updated', { exact: true })).toBeVisible()
  await expect(page).toHaveURL(url)
  expect(deployment.counts.navigations).toBe(2)

  await context.setOffline(true)
  await page.reload()
  await expect(version(page)).toHaveAttribute('content', deployment.nextVersion)
  await expect(page.getByText('App updated', { exact: true })).toHaveCount(0)
  const icon = await page.evaluate(() => fetch('./favicon.svg').then((response) => response.text()))
  expect(icon).toContain(`fixture release ${deployment.nextVersion}`)
})

test('a notebook keeps its URL and saved state when the first precache fails', async ({
  page,
  context,
  deployment,
}) => {
  await context.addCookies([deployment.cookie])
  await context.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
  await mockSyntheticNotebook(page, { role: 'teacher' })
  const url = `${deployment.origin}/?page=app&tab=attendance&date=2026-11-18&course=${courseId}`
  await page.goto(url)
  await controlled(page)
  const student = page.getByText('Omar', { exact: true })
  await expect(student).toBeVisible()
  await expect.poll(() => deployment.counts.connections).toBe(1)
  await page.evaluate(async () => {
    localStorage.setItem('deployment-fixture-pending', 'saved')
    const registration = await navigator.serviceWorker.ready
    registration.addEventListener(
      'updatefound',
      () => {
        const worker = registration.installing
        worker?.addEventListener('statechange', () => {
          if (worker.state === 'redundant') document.documentElement.dataset.failedPrecache = 'true'
        })
      },
      { once: true },
    )
  })

  deployment.deploy({ breakPrecache: true })
  await expect.poll(() => deployment.counts.failedPrecache).toBeGreaterThan(0)
  await expect(page.locator('html')).toHaveAttribute('data-failed-precache', 'true', {
    timeout: 15000,
  })
  await expect(version(page)).toHaveAttribute('content', deployment.initialVersion)
  await expect(page.getByText('تم تحديث التطبيق', { exact: true })).toHaveCount(0)
  expect(deployment.counts.navigations).toBe(1)

  await context.setOffline(true)
  await page.reload()
  await expect(version(page)).toHaveAttribute('content', deployment.initialVersion)
  await expect(page).toHaveURL(url)
  expect(deployment.counts.navigations).toBe(1)

  // A loaded notebook defers automatic reloads to protect edits. Observe the
  // replacement controller separately from loading the repaired shell.
  await expect(student).toBeVisible()
  await page.evaluate(() => {
    navigator.serviceWorker.addEventListener(
      'controllerchange',
      () => {
        document.documentElement.dataset.workerChanged = 'true'
      },
      { once: true },
    )
  })
  const { connections, workerRequests } = deployment.counts
  deployment.deploy()
  await context.setOffline(false)
  await expect.poll(() => deployment.counts.connections).toBeGreaterThan(connections)
  await expect.poll(() => deployment.counts.workerRequests).toBeGreaterThan(workerRequests)
  await expect(page.locator('html')).toHaveAttribute('data-worker-changed', 'true', {
    timeout: 15000,
  })
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.state))
    .toBe('activated')
  await expect(version(page)).toHaveAttribute('content', deployment.initialVersion)
  await expect(page).toHaveURL(url)
  await page.reload()
  await expect(version(page)).toHaveAttribute('content', deployment.nextVersion, { timeout: 15000 })
  await expect(page.getByText('تم تحديث التطبيق', { exact: true })).toBeVisible()
  await expect(page).toHaveURL(url)
  expect(deployment.counts.navigations).toBe(2)
  expect(await page.evaluate(() => localStorage.getItem('deployment-fixture-pending'))).toBe(
    'saved',
  )
  await context.setOffline(true)
  await page.reload()
  await expect(version(page)).toHaveAttribute('content', deployment.nextVersion)
  await expect(page.getByText('تم تحديث التطبيق', { exact: true })).toHaveCount(0)
  const previous = await page.evaluate(async (previousVersion) => {
    const prefix = 'wartaq-%2F-'
    const keys = (await caches.keys()).filter((key) => key.startsWith(prefix))
    const previousKey = prefix + previousVersion
    const icon = keys.includes(previousKey)
      ? await (await caches.open(previousKey)).match('./favicon.svg')
      : undefined
    return { keys, icon: await icon?.text() }
  }, deployment.initialVersion)
  expect(previous.keys.sort()).toEqual(
    [`wartaq-%2F-${deployment.initialVersion}`, `wartaq-%2F-${deployment.nextVersion}`].sort(),
  )
  expect(previous.icon).toContain(`fixture release ${deployment.initialVersion}`)
})

test('a queued mark keeps its identity across a deployment and a lost receipt', async ({
  page,
  context,
  deployment,
}) => {
  await context.addCookies([deployment.cookie])
  await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'en'))
  await mockSyntheticNotebook(page, { names: ['First student', 'Second student'], role: 'teacher' })
  const firstRead = page.waitForResponse('**/api/notebook**')
  const url = `${deployment.origin}/?page=app&tab=attendance&course=${courseId}`
  await page.goto(url)
  const snapshot = neonSnapshotSchema.parse(await (await firstRead).json())
  await controlled(page)
  const present = page
    .getByRole('group', { name: 'Attendance for Second student' })
    .getByRole('button', { name: 'present', exact: true })
  await expect(present).toHaveAttribute('aria-pressed', 'false')
  await expect
    .poll(() => page.evaluate(() => !!localStorage.getItem('halaqa-offline-access')))
    .toBe(true)
  const generation = () =>
    page.evaluate(
      () => JSON.parse(localStorage.getItem('wartaq-local-grant') ?? 'null')?.generation,
    )
  const original = await generation()
  expect(original).toBeTruthy()

  // The server commits the mark. The old client never receives the receipt.
  let reachable = true
  const writes: unknown[] = []
  await page.route('**/api/**', (route) => {
    if (!reachable) return route.abort('internetdisconnected')
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/api/notebook') return route.fulfill({ json: snapshot })
    if (path !== '/api/attendance/sync') return route.fallback()
    const body: unknown = request.postDataJSON()
    writes.push(body)
    const json = acceptSyntheticSync(path, body, snapshot.events)
    if (writes.length === 1) {
      reachable = false
      return route.abort('connectionreset')
    }
    return route.fulfill({ json })
  })
  await present.click()
  await expect.poll(() => writes.length).toBe(1)
  const {
    records: [mark],
  } = offlineAttendanceSyncSchema.parse(writes[0])
  expect(mark.editTime).toBeTruthy()
  expect(mark.event.payload.status).toBe('present')

  // Static assets recover before the API. Start the new shell fully disconnected.
  await page.evaluate(() => {
    navigator.serviceWorker.addEventListener(
      'controllerchange',
      () => (document.documentElement.dataset.workerChanged = 'true'),
      { once: true },
    )
  })
  deployment.deploy()
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready
    await registration.update()
  })
  await expect(page.locator('html')).toHaveAttribute('data-worker-changed', 'true', {
    timeout: 15_000,
  })
  await context.setOffline(true)
  await page.reload()
  await expect(version(page)).toHaveAttribute('content', deployment.nextVersion)
  await expect(page.getByText('Offline · 1 pending changes', { exact: true })).toBeVisible()
  await expect(present).toHaveAttribute('aria-pressed', 'true')
  expect(await generation()).toBe(original)
  expect(writes).toHaveLength(1)

  reachable = true
  await context.setOffline(false)
  await expect.poll(() => writes.length, { timeout: 15_000 }).toBe(2)
  await expect(page.getByRole('button', { name: 'My changes', exact: true })).toHaveCount(0)
  await page.reload()
  await expect(present).toHaveAttribute('aria-pressed', 'true')
  expect(writes).toHaveLength(2)
  expect(writes[1]).toEqual(writes[0])
  expect(snapshot.events.filter(({ id }) => id === mark.event.id)).toEqual([mark.event])
})

type Queue = 'grades' | 'studentPending'

// Inspect the rows produced by the installed client, independent of either
// build's queue reader. Grade rows are per enrollment, student rows per account.
function pendingOperations(page: Page, queue: Queue) {
  return page.evaluate(async (queue) => {
    const read = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onerror = () => reject(request.error)
        request.onsuccess = () => resolve(request.result)
      })
    const db = await read(
      indexedDB.open(queue === 'grades' ? 'wartaq-grade-sync' : 'halaqa-offline-attendance'),
    )
    try {
      const rows = await read(db.transaction(queue).objectStore(queue).getAll())
      return rows.flat().map(({ operation }) => operation)
    } finally {
      db.close()
    }
  }, queue)
}

const unavailable = (route: Route) => route.abort('internetdisconnected')

async function replaceQueuedClient(page: Page, deployment: Deployment, queue: Queue) {
  const grant = () =>
    page.evaluate(
      () => JSON.parse(localStorage.getItem('wartaq-local-grant') ?? 'null')?.generation,
    )
  const generation = await grant()
  expect(generation).toBeTruthy()
  const original = await pendingOperations(page, queue)
  expect(original).toHaveLength(queue === 'grades' ? 1 : 2)
  await page.evaluate(() => {
    navigator.serviceWorker.addEventListener(
      'controllerchange',
      () => sessionStorage.setItem('test-controller-changed', 'yes'),
      { once: true },
    )
  })
  deployment.deploy()
  await page.context().setOffline(false)
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready
    await registration.update()
  })
  await page.waitForFunction(
    () =>
      sessionStorage.getItem('test-controller-changed') === 'yes' &&
      navigator.serviceWorker.controller?.state === 'activated',
    undefined,
    { timeout: 15_000 },
  )
  await page.context().setOffline(true)
  await page.reload()
  await expect(version(page)).toHaveAttribute('content', deployment.nextVersion)
  expect(await grant()).toBe(generation)
  expect(await pendingOperations(page, queue)).toEqual(original)
  return original
}

async function reconnectQueue(page: Page, queue: Queue) {
  await page.unroute('**/api/**', unavailable)
  await page.context().setOffline(false)
  await expect.poll(() => pendingOperations(page, queue), { timeout: 15_000 }).toEqual([])
  const saved = page.waitForResponse('**/api/notebook**')
  await page.reload()
  expect((await saved).ok()).toBe(true)
}

async function openOfflineEditor(page: Page, deployment: Deployment, queue: Queue) {
  const grades = queue === 'grades'
  await page.context().addCookies([deployment.cookie])
  await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'en'))
  const [student] = await mockSyntheticNotebook(page, {
    names: ['Synthetic Student'],
    role: grades ? 'administrator' : 'teacher',
  })
  if (grades) {
    await page.route('**/api/admin', (route) =>
      route.fulfill({
        json: {
          accounts: [],
          teachers: [],
          students: [{ ...student, firstName: 'Synthetic', lastName: 'Student', teacherId: null }],
        },
      }),
    )
  }
  const read = page.waitForResponse('**/api/notebook**')
  const view = grades
    ? 'view=courses&courseView=grades'
    : `view=student&student=${student.studentId}`
  await page.goto(`${deployment.origin}/?page=app&course=${courseId}&${view}`)
  const snapshot = neonSnapshotSchema.parse(await (await read).json())
  await controlled(page)
  await expect(version(page)).toHaveAttribute('content', deployment.initialVersion)
  await expect
    .poll(() => page.evaluate(() => !!localStorage.getItem('halaqa-offline-access')))
    .toBe(true)
  await page.route('**/api/notebook**', (route) => route.fulfill({ json: snapshot }))
  return snapshot
}

test('queued notes and profile edits survive replacement and sync in order', async ({
  page,
  context,
  deployment,
}) => {
  const snapshot = await openOfflineEditor(page, deployment, 'studentPending')
  const sent: unknown[] = []
  await page.route('**/api/student/sync', (route) => {
    const body: unknown = route.request().postDataJSON()
    const { operation, accountId } = offlineStudentSyncSchema.parse(body)
    expect(accountId).toBe(snapshot.teacher.id)
    sent.push(operation)
    if (operation.kind === 'note')
      return route.fulfill({
        json: acceptSyntheticSync('/api/student/sync', body, snapshot.events),
      })
    if (operation.kind !== 'profile-v1') throw new Error('Expected a profile edit')
    expect(operation.studentId).toBe(snapshot.students[0].studentId)
    const profile = {
      firstName: 'Synthetic',
      lastName: 'Student',
      whatsapp: null,
      location: null,
      birthYear: null,
      ...operation.changes,
    }
    Object.assign(snapshot.students[0], profile)
    return route.fulfill({
      json: { id: operation.id, kind: 'saved', currentWhatsapp: null, profile },
    })
  })
  const note = page
    .getByRole('list', { name: 'Student notes' })
    .getByText('Synthetic teacher note', { exact: true })
  const add = page.getByRole('button', { name: 'Add note', exact: true })
  await expect(add).toBeVisible()
  await page.route('**/api/**', unavailable)
  await context.setOffline(true)
  await add.click()
  await page.getByRole('textbox', { name: 'Note', exact: true }).fill('Synthetic teacher note')
  await page.getByRole('button', { name: 'Save note' }).click()
  await expect(note).toHaveCount(1)
  await page.getByRole('button', { name: /^Edit (student|phone)$/ }).click()
  await page.getByRole('textbox', { name: 'Location', exact: true }).fill('Synthetic test room')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText(/2 pending changes/)).toBeVisible()
  const original = await replaceQueuedClient(page, deployment, 'studentPending')
  await expect(note).toHaveCount(1)
  await expect(page.getByText(/2 pending changes/)).toBeVisible()
  expect(sent).toHaveLength(0)
  await reconnectQueue(page, 'studentPending')
  await expect(note).toHaveCount(1)
  expect(snapshot.students[0].location).toBe('Synthetic test room')
  expect(sent).toEqual(original)
})

test('queued grades keep their original grant and request across replacement', async ({
  page,
  context,
  deployment,
}) => {
  const snapshot = await openOfflineEditor(page, deployment, 'grades')
  const sent: unknown[] = []
  await page.route(`**${gradePath}`, (route) => {
    const operation = gradeOperationSchema.parse(route.request().postDataJSON())
    sent.push(operation)
    const enrollment = snapshot.enrollments[0]
    expect(operation.id).toBe(enrollment.id)
    Object.assign(enrollment, applyGradeChanges(enrollment, operation.fields))
    return route.fulfill({ json: { status: 'accepted' } })
  })
  const practical = page.getByLabel('Practical: Synthetic Student')
  const note = page.getByLabel('Course performance note: Synthetic Student')
  await expect(practical).toHaveValue('')
  await page.route('**/api/**', unavailable)
  await context.setOffline(true)
  await practical.fill('72')
  await note.fill('Synthetic grade note')
  await page.getByRole('button', { name: 'Save grades', exact: true }).click()
  await expect(
    page.getByText('Grade changes saved on this device and waiting to sync.'),
  ).toBeVisible()
  const original = await replaceQueuedClient(page, deployment, 'grades')
  await expect(practical).toHaveValue('72')
  await expect(note).toHaveValue('Synthetic grade note')
  expect(sent).toHaveLength(0)
  await reconnectQueue(page, 'grades')
  expect(snapshot.enrollments[0]).toMatchObject({ practical: 72, notes: 'Synthetic grade note' })
  await expect(practical).toHaveValue('72')
  await expect(note).toHaveValue('Synthetic grade note')
  expect(sent).toEqual(original)
})

test('the public home opens without a socket and picks up updates when it comes online', async ({
  page,
  deployment,
}) => {
  await page.goto(deployment.origin)
  await controlled(page)
  await expect(page.locator('main h1')).toBeVisible()
  deployment.deploy()
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(version(page)).toHaveAttribute('content', deployment.nextVersion, { timeout: 15000 })
  expect(deployment.counts.socketAttempts).toBe(0)
})
