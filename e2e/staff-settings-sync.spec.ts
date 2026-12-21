import { expect, test, type Page } from '@playwright/test'
import { clickAccountAction } from './profileActions'
import { mockSyntheticNotebook } from './syntheticNotebook'

async function paint(page: Page) {
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined)))
      }),
  )
}

async function pendingEventIds(page: Page) {
  return page.evaluate(async () => {
    const grant = JSON.parse(localStorage.getItem('wartaq-local-grant') ?? 'null') as {
      userId?: string
    } | null
    const userId = grant?.userId
    if (!userId) return []
    const rows = await new Promise<{ event?: { id?: string } }[]>((resolve, reject) => {
      const request = indexedDB.open('halaqa-offline-attendance', 2)
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const db = request.result
        const tx = db.transaction('pending', 'readonly')
        const get = tx.objectStore('pending').get(userId)
        get.onerror = () => reject(get.error)
        get.onsuccess = () => {
          db.close()
          resolve(Array.isArray(get.result) ? get.result : [])
        }
      }
    })
    return rows.flatMap((row) => (row.event?.id ? [row.event.id] : []))
  })
}

async function storedEventIds(page: Page) {
  return page.evaluate(async () => {
    const grant = JSON.parse(localStorage.getItem('wartaq-local-grant') ?? 'null') as {
      generation?: string
      userId?: string
    } | null
    if (!grant?.userId || !grant.generation) return []
    const key = JSON.stringify([grant.userId, grant.generation])
    const snapshot = await new Promise<{
      attendance?: { eventId?: string }[]
      notebook?: { events?: { id?: string }[] }
    } | null>((resolve, reject) => {
      const request = indexedDB.open('halaqa-offline-attendance', 2)
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const db = request.result
        const get = db.transaction('snapshots', 'readonly').objectStore('snapshots').get(key)
        get.onerror = () => reject(get.error)
        get.onsuccess = () => {
          db.close()
          resolve(get.result ?? null)
        }
      }
    })
    return [
      ...(snapshot?.notebook?.events ?? []).flatMap((event) => (event.id ? [event.id] : [])),
      ...(snapshot?.attendance ?? []).flatMap((mark) => (mark.eventId ? [mark.eventId] : [])),
    ]
  })
}

async function storedSnapshotFacts(page: Page) {
  return page.evaluate(async () => {
    const grant = JSON.parse(localStorage.getItem('wartaq-local-grant') ?? 'null') as {
      generation?: string
      userId?: string
    } | null
    if (!grant?.userId || !grant.generation)
      return { revision: 0, eventIds: [] as string[], names: [] as string[] }
    const key = JSON.stringify([grant.userId, grant.generation])
    const snapshot = await new Promise<{
      revision?: number
      students?: { name?: string }[]
      attendance?: { eventId?: string }[]
      notebook?: { events?: { id?: string }[] }
    } | null>((resolve, reject) => {
      const request = indexedDB.open('halaqa-offline-attendance', 2)
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const db = request.result
        const get = db.transaction('snapshots', 'readonly').objectStore('snapshots').get(key)
        get.onerror = () => reject(get.error)
        get.onsuccess = () => {
          db.close()
          resolve(get.result ?? null)
        }
      }
    })
    return {
      revision: typeof snapshot?.revision === 'number' ? snapshot.revision : 0,
      names: (snapshot?.students ?? []).flatMap((student) => (student.name ? [student.name] : [])),
      eventIds: [
        ...(snapshot?.notebook?.events ?? []).flatMap((event) => (event.id ? [event.id] : [])),
        ...(snapshot?.attendance ?? []).flatMap((mark) => (mark.eventId ? [mark.eventId] : [])),
      ],
    }
  })
}

test('attendance sync sends another edit while a post-save read is slow', async ({ page }) => {
  await mockSyntheticNotebook(page, { names: ['First student', 'Second student'] })
  await page.goto('/?page=app&tab=attendance')
  const first = page.getByRole('group', { name: 'Attendance for First student' })
  const second = page.getByRole('group', { name: 'Attendance for Second student' })
  const firstPresent = first.getByRole('button', { name: 'present', exact: true })
  await expect(firstPresent).toHaveAttribute('aria-pressed', 'true')

  const read = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let writes = 0
  const savedIds: string[] = []
  await page.route('**/api/attendance/sync', (route) => {
    writes += 1
    const body = route.request().postDataJSON() as { records?: { event?: { id?: string } }[] }
    const id = body.records?.[0]?.event?.id
    if (id) savedIds.push(id)
    return route.fallback()
  })
  await page.route('**/api/notebook', async (route) => {
    if (writes > 0) {
      read.resolve()
      await release.promise
    }
    return route.fallback()
  })
  let blockApi = false
  await page.route('**/api/**', (route) =>
    blockApi ? route.abort('internetdisconnected') : route.fallback(),
  )

  try {
    await firstPresent.click()
    await read.promise
    const secondSave = page.waitForResponse('**/api/attendance/sync', { timeout: 3_000 })
    await second.getByRole('button', { name: 'present' }).click()
    expect((await secondSave).ok()).toBe(true)
    expect(writes).toBe(2)
    await expect(firstPresent).toHaveAttribute('aria-pressed', 'false')
    await expect(second.getByRole('button', { name: 'present' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(savedIds).toHaveLength(2)
    await expect.poll(() => storedEventIds(page)).toEqual(expect.arrayContaining(savedIds))
    const settled = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/notebook' && response.ok(),
    )
    release.resolve()
    await settled
  } finally {
    release.resolve()
  }

  await expect.poll(() => storedEventIds(page)).toEqual(expect.arrayContaining(savedIds))
  blockApi = true
  await page.context().setOffline(true)
  try {
    await page.reload()
    await expect(firstPresent).toHaveAttribute('aria-pressed', 'false')
    await expect(second.getByRole('button', { name: 'present' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  } finally {
    await page.context().setOffline(false)
  }
})

test('administrator reconnects and syncs attendance from Settings', async ({ context, page }) => {
  await mockSyntheticNotebook(page)
  let connected = true
  await page.route('**/api/**', (route) =>
    connected ? route.fallback() : route.abort('internetdisconnected'),
  )
  let notebookReads = 0
  page.on('request', (request) => {
    if (request.url().endsWith('/api/notebook')) notebookReads++
  })
  await page.goto('/?page=app&view=settings')
  await expect(page.getByRole('heading', { name: 'Accounts', exact: true })).toBeVisible()
  expect(notebookReads).toBe(0)
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('button', { name: 'Attendance', exact: true })
    .click()
  const attendance = page.getByRole('group', { name: / Omar$/ })
  await expect(attendance).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => Boolean(localStorage.getItem('halaqa-offline-access'))))
    .toBe(true)

  connected = false
  await context.setOffline(true)
  await expect(page.getByText('Offline', { exact: true })).toBeVisible()
  const present = attendance.getByRole('button', { name: 'present', exact: true })
  await present.click()
  await expect(page.getByText('Offline · 1 pending changes', { exact: true })).toBeVisible()
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('button', { name: 'Settings', exact: true })
    .click()
  const settings = page.getByRole('heading', { name: 'Settings', exact: true })
  await expect(settings).toBeVisible()
  await expect(page).toHaveURL(/settingsSection=hub/)
  const quickAccess = page.getByRole('navigation', { name: 'Quick access' })
  await expect(quickAccess).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Manage groups' })).toBeVisible()
  const waiting = page.locator('[data-slot="toast"]').filter({
    hasText: 'Saved on this device. Waiting to sync.',
  })
  await expect(waiting).toHaveCount(0)
  await clickAccountAction(page, 'My changes')
  await expect(page.getByRole('heading', { name: 'My changes', exact: true })).toBeVisible()
  await expect(page.getByText('Omar', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(settings).toBeVisible()
  const delivery = Promise.withResolvers<void>()
  const attempted = Promise.withResolvers<void>()
  await page.route('**/api/attendance/sync', async (route) => {
    attempted.resolve()
    await delivery.promise
    await route.fallback()
  })
  const synced = page.waitForResponse(
    (response) => response.url().endsWith('/api/attendance/sync') && response.ok(),
  )
  const success = page.locator('[data-slot="toast"]').filter({ hasText: 'Changes saved.' })
  try {
    connected = true
    await context.setOffline(false)
    await attempted.promise
    await expect(waiting).toHaveCount(0)
    await expect(waiting).toHaveCount(1)
    await expect(success).toHaveCount(0)
    await expect(
      page.locator('main').getByText('Saved on this device. Waiting to sync.'),
    ).toHaveCount(0)
    await waiting.getByRole('button', { name: 'My changes', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'My changes', exact: true })).toBeVisible()
    await expect(waiting).toBeHidden()
    await page.getByRole('button', { name: 'Back', exact: true }).click()
  } finally {
    delivery.resolve()
  }
  await synced
  await expect(waiting).toBeHidden()
  await expect(success).toBeVisible()
  await expect(settings).toBeVisible()
  await expect(quickAccess.getByRole('link', { name: 'Create accounts' })).toBeVisible()
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('button', { name: 'Attendance', exact: true })
    .click()
  await expect(present).toHaveAttribute('aria-pressed', 'true')
})

test('notebook feedback groups accepted saves and shows a blocked change immediately', async ({
  page,
}) => {
  await page.clock.install()
  await mockSyntheticNotebook(page, { names: ['First student', 'Second student'] })
  await page.goto('/?page=app&tab=attendance')
  const first = page.getByRole('group', { name: 'Attendance for First student' })
  const second = page.getByRole('group', { name: 'Attendance for Second student' })
  const toasts = page.locator('[data-slot="toast"]:not([data-ending-style])')
  const success = toasts.filter({ hasText: 'Changes saved.' })
  const waiting = toasts.filter({ hasText: 'Saved on this device. Waiting to sync.' })
  const review = toasts.filter({ hasText: 'Some changes need your review.' })
  await expect(first).toBeVisible()
  await page.clock.pauseAt(new Date(Date.now() + 1000))

  const followupRead = () =>
    page.waitForRequest((request) => new URL(request.url()).pathname === '/api/notebook')
  const mark = (student: typeof first) =>
    student
      .getByRole('button', { name: 'present', exact: true })
      .evaluate((button) => (button as HTMLButtonElement).click())

  const firstRead = followupRead()
  await mark(first)
  await firstRead
  await page.clock.runFor(450)
  await expect(success).toHaveCount(0)
  await expect(waiting).toHaveCount(0)

  const secondRead = followupRead()
  await mark(second)
  await secondRead
  await page.clock.runFor(450)
  await expect(success).toHaveCount(0)
  await expect(waiting).toHaveCount(0)
  await page.clock.runFor(200)
  await expect(success).toHaveCount(1)
  await success.getByRole('button', { name: 'Dismiss notification' }).press('Enter')
  await expect(success).toHaveCount(0)

  await page.route('**/api/attendance/sync', (route) => {
    const body = route.request().postDataJSON() as { records: { event: { id: string } }[] }
    return route.fulfill({
      json: { outcomes: [{ id: body.records[0].event.id, kind: 'forbidden', current: null }] },
    })
  })
  await mark(first)
  await expect(review).toHaveCount(1)
  await expect(waiting).toHaveCount(0)
  await expect(success).toHaveCount(0)
  await review.getByRole('button', { name: 'Review changes', exact: true }).press('Enter')
  await expect(page.getByRole('heading', { name: 'My changes', exact: true })).toBeVisible()
  await expect(review).toHaveCount(0)
})

test('a held notebook read does not block attendance delivery or clear the mark', async ({
  page,
}) => {
  await page.route('**/socket.io/**', (route) => route.abort())
  const firstRead = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/notebook' && response.ok(),
  )
  await mockSyntheticNotebook(page, { names: ['First student'] })
  await page.goto('/?page=app&tab=attendance')
  const staleBody = await (await firstRead).text()
  const row = page.getByRole('group', { name: 'Attendance for First student' })
  await expect(row).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => Boolean(localStorage.getItem('halaqa-offline-access'))))
    .toBe(true)

  let mode: 'passthrough' | 'opening' | 'follow' = 'passthrough'
  let releaseOpening = () => {}
  const openingGate = new Promise<void>((resolve) => {
    releaseOpening = resolve
  })
  let releaseFollow = () => {}
  const followGate = new Promise<void>((resolve) => {
    releaseFollow = resolve
  })
  const openingSeen = Promise.withResolvers<void>()
  let followCount = 0
  await page.route('**/api/notebook**', async (route) => {
    if (mode === 'passthrough') return route.fallback()
    if (mode === 'opening') {
      mode = 'follow'
      openingSeen.resolve()
      await openingGate
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: staleBody,
      })
    }
    followCount += 1
    await followGate
    return route.fallback()
  })
  let blockApi = false
  await page.route('**/api/**', (route) =>
    blockApi ? route.abort('internetdisconnected') : route.fallback(),
  )

  try {
    mode = 'opening'
    await page.reload()
    await openingSeen.promise
    await expect(row).toBeVisible()
    const present = row.getByRole('button', { name: 'present', exact: true })
    await expect(present).toHaveAttribute('aria-pressed', 'true')
    const posted = page.waitForResponse((response) =>
      response.url().includes('/api/attendance/sync'),
    )
    await present.click()
    const response = await posted
    expect(followCount).toBe(0)
    const payload = response.request().postDataJSON() as {
      records: { event: { id: string } }[]
    }
    expect(payload.records).toHaveLength(1)
    const eventId = payload.records[0]?.event.id
    if (!eventId) throw new Error('The attendance save did not include an event id.')
    const receipt = (await response.json()) as { outcomes: { id: string; kind: string }[] }
    expect(receipt.outcomes).toEqual([expect.objectContaining({ id: eventId, kind: 'saved' })])
    await expect(present).toHaveAttribute('aria-pressed', 'false')
    await expect.poll(() => storedEventIds(page)).toContain(eventId)

    const followUp = page.waitForRequest(
      (request) => new URL(request.url()).pathname === '/api/notebook',
    )
    releaseOpening()
    await followUp
    await paint(page)
    await expect(present).toHaveAttribute('aria-pressed', 'false')
    const settled = page.waitForResponse(
      (result) => new URL(result.url()).pathname === '/api/notebook' && result.ok(),
    )
    releaseFollow()
    await settled
    await expect(present).toHaveAttribute('aria-pressed', 'false')
    await expect.poll(() => storedEventIds(page)).toContain(eventId)
    blockApi = true
    await page.context().setOffline(true)
    await page.reload()
    await expect(present).toHaveAttribute('aria-pressed', 'false')
  } finally {
    releaseOpening()
    releaseFollow()
    await page.context().setOffline(false)
  }
})

test('a late sync 401 keeps the queued mark after the local grant changes', async ({ page }) => {
  await page.addInitScript(() => {
    const original = window.setInterval
    window.setInterval = ((handler: TimerHandler, timeout?: number) => {
      if (timeout === 1000) return 0
      return original(handler, timeout)
    }) as typeof window.setInterval
  })
  await page.route('**/socket.io/**', (route) => route.abort())
  const firstRead = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/notebook' && response.ok(),
  )
  await mockSyntheticNotebook(page, { names: ['First student'] })
  await page.goto('/?page=app&tab=attendance')
  const staleBody = await (await firstRead).text()
  const row = page.getByRole('group', { name: 'Attendance for First student' })
  await expect(row).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => Boolean(localStorage.getItem('wartaq-local-grant'))))
    .toBe(true)

  let releaseSync = () => {}
  const syncGate = new Promise<void>((resolve) => {
    releaseSync = resolve
  })
  let syncRequests = 0
  let queuedId = ''
  await page.route('**/api/attendance/sync', async (route) => {
    syncRequests += 1
    const body = route.request().postDataJSON() as { records?: { event?: { id?: string } }[] }
    queuedId = body.records?.[0]?.event?.id ?? ''
    await syncGate
    await route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'Unauthorized' }),
    })
  })
  let replaceNotebook = false
  let notebookReads = 0
  await page.route('**/api/notebook**', async (route) => {
    if (!replaceNotebook) return route.fallback()
    notebookReads += 1
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: staleBody.replaceAll('First student', 'Other student'),
    })
  })

  try {
    const present = row.getByRole('button', { name: 'present', exact: true })
    await expect(present).toHaveAttribute('aria-pressed', 'true')
    await present.click()
    await expect.poll(() => syncRequests).toBe(1)
    expect(queuedId).not.toBe('')
    replaceNotebook = true
    const generation = await page.evaluate(() => {
      const storageKey = 'wartaq-local-grant'
      const grant = JSON.parse(localStorage.getItem(storageKey) ?? 'null') as {
        generation?: string
      } | null
      if (!grant?.generation) throw new Error('missing grant')
      const next = crypto.randomUUID()
      localStorage.setItem(storageKey, JSON.stringify({ ...grant, generation: next }))
      return next
    })
    const denied = page.waitForResponse((response) =>
      response.url().includes('/api/attendance/sync'),
    )
    releaseSync()
    expect((await denied).status()).toBe(401)
    await paint(page)
    expect(notebookReads).toBe(0)
    expect(syncRequests).toBe(1)
    await expect(present).toHaveAttribute('aria-pressed', 'false')
    await expect(page.getByText('Other student', { exact: true })).toHaveCount(0)
    expect(await pendingEventIds(page)).toContain(queuedId)
    expect(
      await page.evaluate(
        () =>
          (
            JSON.parse(localStorage.getItem('wartaq-local-grant') ?? 'null') as {
              generation?: string
            }
          ).generation,
      ),
    ).toBe(generation)
  } finally {
    releaseSync()
  }
})

test('a saved mark stays on a focused view while another row is queued under a stale read', async ({
  context,
  page,
}) => {
  await page.route('**/socket.io/**', (route) => route.abort())
  const firstRead = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/notebook' && response.ok(),
  )
  await mockSyntheticNotebook(page, { names: ['First student', 'Second student'] })
  await page.goto('/?page=app&tab=attendance')
  const staleBody = await (await firstRead).text()
  await expect
    .poll(() => page.evaluate(() => Boolean(localStorage.getItem('halaqa-offline-access'))))
    .toBe(true)

  let opened = false
  let releaseStale = () => {}
  const staleGate = new Promise<void>((resolve) => {
    releaseStale = resolve
  })
  let sawStale = () => {}
  const staleSeen = new Promise<void>((resolve) => {
    sawStale = resolve
  })
  await page.route('**/api/notebook**', async (route) => {
    const focused = new URL(route.request().url()).searchParams.has('focusView')
    const body = JSON.parse(staleBody) as { focus?: unknown }
    if (focused) body.focus = { kind: 'session', recordedEnrollmentIds: [] }
    if (!opened) {
      opened = true
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body),
      })
    }
    sawStale()
    try {
      await staleGate
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body),
      })
    } catch {
      // Offline reload aborts a read that is still held.
    }
  })
  let releaseSecond = () => {}
  const secondGate = new Promise<void>((resolve) => {
    releaseSecond = resolve
  })
  let sawSecond = () => {}
  const secondSeen = new Promise<void>((resolve) => {
    sawSecond = resolve
  })
  let savedId = ''
  await page.route('**/api/attendance/sync', async (route) => {
    const body = route.request().postDataJSON() as { records?: { event?: { id?: string } }[] }
    const eventId = body.records?.[0]?.event?.id ?? ''
    if (!savedId) {
      savedId = eventId
      return route.fallback()
    }
    sawSecond()
    try {
      await secondGate
      await route.fallback()
    } catch {
      // The queued post is aborted by the offline reload.
    }
  })
  let blockApi = false
  await page.route('**/api/**', (route) =>
    blockApi ? route.abort('internetdisconnected') : route.fallback(),
  )

  const opening = page.waitForRequest(
    (request) => new URL(request.url()).pathname === '/api/notebook',
  )
  try {
    await page.reload()
    expect(new URL((await opening).url()).searchParams.get('focusView')).toBe('session')
    const first = page.getByRole('group', { name: 'Attendance for First student' })
    const second = page.getByRole('group', { name: 'Attendance for Second student' })
    const firstPresent = first.getByRole('button', { name: 'present', exact: true })
    await expect(firstPresent).toHaveAttribute('aria-pressed', 'true')
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await staleSeen
    const posted = page.waitForResponse((response) =>
      response.url().includes('/api/attendance/sync'),
    )
    await firstPresent.click()
    const receipt = (await (await posted).json()) as { outcomes: { id: string; kind: string }[] }
    expect(receipt.outcomes).toEqual([expect.objectContaining({ id: savedId, kind: 'saved' })])
    await second.getByRole('button', { name: 'present', exact: true }).click()
    await secondSeen
    await paint(page)
    await expect(firstPresent).toHaveAttribute('aria-pressed', 'false')
    await expect(second.getByRole('button', { name: 'present', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(await pendingEventIds(page)).not.toContain(savedId)
    await expect.poll(() => storedEventIds(page)).toContain(savedId)
    const released = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/notebook',
    )
    releaseStale()
    await released
    await paint(page)
    await expect(firstPresent).toHaveAttribute('aria-pressed', 'false')
    const queued = await pendingEventIds(page)
    expect(queued).not.toContain(savedId)
    expect(queued.length).toBeGreaterThan(0)
    blockApi = true
    await context.setOffline(true)
    await page.reload()
    await expect(firstPresent).toHaveAttribute('aria-pressed', 'false')
    await expect(second.getByRole('button', { name: 'present', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  } finally {
    releaseStale()
    releaseSecond()
    await context.setOffline(false)
  }
})

test('a roster replace queued during outcome setup keeps the saved mark', async ({
  context,
  page,
}) => {
  await page.route('**/socket.io/**', (route) => route.abort())
  await mockSyntheticNotebook(page, { names: ['First student', 'Second student'] })
  await page.goto('/?page=app&tab=attendance')
  await expect(page.getByRole('group', { name: 'Attendance for First student' })).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => Boolean(localStorage.getItem('halaqa-offline-access'))))
    .toBe(true)
  await page.addInitScript(() => {
    let release = () => {}
    Object.defineProperty(window, '__wartaqHoldSnapshotReplace', {
      configurable: true,
      value: new Promise<void>((resolve) => {
        release = resolve
      }),
    })
    Object.defineProperty(window, '__releaseSnapshotReplace', {
      configurable: true,
      value: () => release(),
    })
  })

  let notebookReads = 0
  let releaseFollow = () => {}
  const followGate = new Promise<void>((resolve) => {
    releaseFollow = resolve
  })
  await page.route('**/api/notebook**', async (route) => {
    notebookReads += 1
    if (notebookReads === 1) return route.fallback()
    try {
      await followGate
      await route.fallback()
    } catch {
      // Offline reload aborts the follow-up read.
    }
  })
  let posts = 0
  let savedId = ''
  let conflictedId = ''
  await page.route('**/api/attendance/sync', async (route) => {
    posts += 1
    const body = route.request().postDataJSON() as { records?: { event?: { id?: string } }[] }
    const eventId = body.records?.[0]?.event?.id ?? ''
    if (posts === 1) {
      savedId = eventId
      return route.fallback()
    }
    conflictedId = eventId
    await route.fulfill({
      json: {
        outcomes: [
          {
            id: eventId,
            kind: 'conflict',
            current: { eventId: '50000000-0000-4000-8000-000000000099', status: 'absent' },
          },
        ],
      },
    })
  })
  let blockApi = false
  await page.route('**/api/**', (route) =>
    blockApi ? route.abort('internetdisconnected') : route.fallback(),
  )

  try {
    await page.reload()
    const first = page.getByRole('group', { name: 'Attendance for First student' })
    const second = page.getByRole('group', { name: 'Attendance for Second student' })
    const firstPresent = first.getByRole('button', { name: 'present', exact: true })
    const secondPresent = second.getByRole('button', { name: 'present', exact: true })
    await expect(firstPresent).toHaveAttribute('aria-pressed', 'true')
    await expect
      .poll(() =>
        page.evaluate(() => Reflect.get(window, '__wartaqSnapshotReplaceWaiting') === true),
      )
      .toBe(true)
    const { revision } = await storedSnapshotFacts(page)
    await page.evaluate(() => Reflect.set(window, '__wartaqSnapshotReplaceSettled', false))
    const posted = page.waitForResponse((response) =>
      response.url().includes('/api/attendance/sync'),
    )
    await firstPresent.click()
    expect((await posted).ok()).toBe(true)
    const conflicted = page.waitForResponse((response) =>
      response.url().includes('/api/attendance/sync'),
    )
    await secondPresent.click()
    expect((await conflicted).ok()).toBe(true)
    await expect
      .poll(() =>
        page.evaluate(() => Reflect.get(window, '__wartaqSnapshotReplaceSettled') === true),
      )
      .toBe(true)
    await paint(page)
    await expect(firstPresent).toHaveAttribute('aria-pressed', 'false')
    expect(await pendingEventIds(page)).toEqual([conflictedId])
    const stored = await storedSnapshotFacts(page)
    expect(stored.eventIds).toContain(savedId)
    expect(stored.revision).toBe(revision + 1)
    blockApi = true
    await context.setOffline(true)
    await page.reload()
    await expect(firstPresent).toHaveAttribute('aria-pressed', 'false')
    await expect(secondPresent).toHaveAttribute('aria-pressed', 'true')
  } finally {
    releaseFollow()
    await page.evaluate(() => {
      const release = Reflect.get(window, '__releaseSnapshotReplace')
      if (typeof release === 'function') release()
    })
    await context.setOffline(false)
  }
})

test('a late sync 401 on an unchanged grant keeps the queued mark', async ({ page }) => {
  await page.route('**/socket.io/**', (route) => route.abort())
  const firstRead = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/notebook' && response.ok(),
  )
  await mockSyntheticNotebook(page, { names: ['First student'] })
  await page.goto('/?page=app&tab=attendance')
  const staleBody = await (await firstRead).text()
  const row = page.getByRole('group', { name: 'Attendance for First student' })
  await expect(row).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => Boolean(localStorage.getItem('wartaq-local-grant'))))
    .toBe(true)
  const generation = await page.evaluate(
    () =>
      (JSON.parse(localStorage.getItem('wartaq-local-grant') ?? 'null') as { generation?: string })
        .generation,
  )

  let releaseSync = () => {}
  const syncGate = new Promise<void>((resolve) => {
    releaseSync = resolve
  })
  let queuedId = ''
  await page.route('**/api/attendance/sync', async (route) => {
    const body = route.request().postDataJSON() as { records?: { event?: { id?: string } }[] }
    queuedId = body.records?.[0]?.event?.id ?? ''
    await syncGate
    await route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'Unauthorized' }),
    })
  })
  let deny = false
  let denialReads = 0
  await page.route('**/api/notebook**', async (route) => {
    if (!deny) return route.fallback()
    denialReads += 1
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: staleBody,
    })
  })

  try {
    const present = row.getByRole('button', { name: 'present', exact: true })
    await expect(present).toHaveAttribute('aria-pressed', 'true')
    await present.click()
    await expect.poll(() => queuedId).not.toBe('')
    deny = true
    const denied = page.waitForResponse((response) =>
      response.url().includes('/api/attendance/sync'),
    )
    releaseSync()
    expect((await denied).status()).toBe(401)
    await expect.poll(() => denialReads).toBeGreaterThan(0)
    await paint(page)
    await expect(present).toHaveAttribute('aria-pressed', 'false')
    await expect(page.getByText('First student', { exact: true })).toBeVisible()
    expect(await pendingEventIds(page)).toContain(queuedId)
    expect(
      await page.evaluate(
        () =>
          (
            JSON.parse(localStorage.getItem('wartaq-local-grant') ?? 'null') as {
              generation?: string
            }
          ).generation,
      ),
    ).toBe(generation)
  } finally {
    releaseSync()
  }
})

test('a saved mark rebuilds its evicted snapshot while the server read is held', async ({
  page,
}) => {
  await page.route('**/socket.io/**', (route) => route.abort())
  await mockSyntheticNotebook(page, { names: ['First student'] })
  await page.goto('/?page=app&tab=attendance')
  const mark = page
    .getByRole('group', { name: 'Attendance for First student' })
    .getByRole('button', { name: 'present', exact: true })
  await expect(mark).toBeEnabled()
  await expect(mark).toHaveAttribute('aria-pressed', 'true')
  await expect
    .poll(() => storedSnapshotFacts(page).then(({ names }) => names))
    .toContain('First student')

  const hold = Promise.withResolvers<void>()
  await page.route('**/api/notebook**', async (route) => {
    await hold.promise
    await route.fallback()
  })
  try {
    await page.evaluate(async () => {
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('halaqa-offline-attendance', 2)
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const tx = db.transaction('snapshots', 'readwrite')
          tx.objectStore('snapshots').clear()
          tx.oncomplete = () => {
            db.close()
            resolve()
          }
          tx.onabort = () => {
            db.close()
            reject(tx.error)
          }
        }
      })
    })
    const saved = page.waitForResponse(
      (response) => response.url().endsWith('/api/attendance/sync') && response.ok(),
    )
    await mark.click()
    const receipt = await (await saved).json()
    expect(receipt.outcomes).toEqual([expect.objectContaining({ kind: 'saved' })])
    await expect.poll(() => pendingEventIds(page)).toEqual([])
    await expect
      .poll(() => storedSnapshotFacts(page))
      .toMatchObject({
        names: ['First student'],
        eventIds: expect.arrayContaining([receipt.outcomes[0].id]),
      })
    await expect(mark).toHaveAttribute('aria-pressed', 'false')
    hold.resolve()
    await expect
      .poll(() => storedSnapshotFacts(page).then(({ eventIds }) => eventIds))
      .toContain(receipt.outcomes[0].id)
    await expect(mark).toHaveAttribute('aria-pressed', 'false')
  } finally {
    hold.resolve()
  }
})

test('a failed snapshot commit keeps attendance editable and sends nothing until preparation succeeds', async ({
  page,
}) => {
  await page.addInitScript(() => {
    sessionStorage.setItem('reject-snapshot-writes', 'true')
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (
      this: IDBObjectStore,
      ...args: Parameters<typeof put>
    ) {
      if (this.name === 'snapshots' && sessionStorage.getItem('reject-snapshot-writes'))
        throw new DOMException('Synthetic storage limit', 'QuotaExceededError')
      return put.apply(this, args)
    }
  })
  await page.route('**/socket.io/**', (route) => route.abort())
  await mockSyntheticNotebook(page, { names: ['Prepared student'] })
  let deliveries = 0
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/attendance/sync') deliveries++
  })
  await page.goto('/?page=app&tab=attendance')
  const mark = page
    .getByRole('group', { name: 'Attendance for Prepared student' })
    .getByRole('button', { name: 'present', exact: true })
  await expect(mark).toHaveAttribute('aria-pressed', 'true')
  await mark.click()
  await expect(
    page.getByText(
      'Could not save these changes on this device. Restore browser storage and try again.',
    ),
  ).toBeVisible()
  await expect(mark).toHaveAttribute('aria-pressed', 'true')
  expect(deliveries).toBe(0)
  expect(await pendingEventIds(page)).toEqual([])
  expect((await storedSnapshotFacts(page)).names).toEqual([])

  await page.evaluate(() => sessionStorage.removeItem('reject-snapshot-writes'))
  await mark.click()
  await expect.poll(() => deliveries).toBe(1)
  await expect(mark).toHaveAttribute('aria-pressed', 'false')
  await expect
    .poll(() => storedSnapshotFacts(page).then(({ names }) => names))
    .toContain('Prepared student')
})

test('a notebook read started at the current revision stores the fresh roster', async ({
  page,
}) => {
  await page.route('**/socket.io/**', (route) => route.abort())
  const firstRead = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/notebook' && response.ok(),
  )
  await mockSyntheticNotebook(page, { names: ['First student'] })
  await page.goto('/?page=app&tab=attendance')
  const original = await (await firstRead).text()
  await expect(page.getByRole('group', { name: 'Attendance for First student' })).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => Boolean(localStorage.getItem('halaqa-offline-access'))))
    .toBe(true)
  const { revision } = await storedSnapshotFacts(page)
  await page.route('**/api/notebook**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: original.replaceAll('First student', 'Fresh student'),
    })
  })
  await page.reload()
  await expect
    .poll(() => storedSnapshotFacts(page).then((facts) => facts.names))
    .toContain('Fresh student')
  const stored = await storedSnapshotFacts(page)
  expect(stored.names).not.toContain('First student')
  expect(stored.revision).toBeGreaterThan(revision)
})

for (const { title, freshFirst } of [
  {
    title: 'a late notebook response cannot replace a fresher snapshot from another tab',
    freshFirst: true,
  },
  {
    title: 'a notebook snapshot loss requests fresh data when the older tab writes first',
    freshFirst: false,
  },
]) {
  test(title, async ({ context, page }) => {
    const url = '/?page=app&tab=attendance'
    await page.route('**/socket.io/**', (route) => route.abort())
    await mockSyntheticNotebook(page, { names: ['Original student'], role: 'teacher' })
    const firstRead = page.waitForResponse('**/api/notebook**')
    await page.goto(url)
    const original = await (await firstRead).text()
    const updatedBody = original.replaceAll('Original student', 'Updated student')
    await expect
      .poll(() => storedSnapshotFacts(page).then(({ names }) => names))
      .toEqual(['Original student'])
    const { revision } = await storedSnapshotFacts(page)
    const readStarted = Promise.withResolvers<void>()
    const releaseRead = Promise.withResolvers<void>()
    let reads = 0
    await page.route('**/api/notebook**', async (route) => {
      const requestNumber = ++reads
      if (requestNumber === 1) {
        readStarted.resolve()
        await releaseRead.promise
      }
      await route.fulfill({
        contentType: 'application/json',
        body: requestNumber === 1 && freshFirst ? original : updatedBody,
      })
    })

    const peer = await context.newPage()
    try {
      await page.reload()
      await readStarted.promise
      await peer.route('**/socket.io/**', (route) => route.abort())
      await mockSyntheticNotebook(peer, { names: ['Original student'], role: 'teacher' })
      await peer.route('**/api/notebook**', (route) =>
        route.fulfill({
          contentType: 'application/json',
          body: freshFirst ? updatedBody : original,
        }),
      )
      await peer.goto(url)
      await expect
        .poll(() => storedSnapshotFacts(page).then((facts) => facts.revision))
        .toBeGreaterThan(revision)
      const peerSnapshot = await storedSnapshotFacts(page)
      expect(peerSnapshot.names).toEqual([freshFirst ? 'Updated student' : 'Original student'])

      releaseRead.resolve()
      await expect.poll(() => reads).toBe(2)
      await expect
        .poll(() => storedSnapshotFacts(page).then((facts) => facts.revision))
        .toBeGreaterThan(peerSnapshot.revision)
      await expect
        .poll(() => storedSnapshotFacts(page).then(({ names }) => names))
        .toEqual(['Updated student'])
      const updated = page.getByRole('group', { name: 'Attendance for Updated student' })
      await expect(updated).toBeVisible()

      await page.route('**/api/**', (route) => route.abort('internetdisconnected'))
      await context.setOffline(true)
      await page.reload()
      await expect(updated).toBeVisible()
      await expect(
        page.getByRole('group', { name: 'Attendance for Original student' }),
      ).toHaveCount(0)
    } finally {
      releaseRead.resolve()
      await context.setOffline(false)
      await peer.close()
    }
  })
}

test('a notebook read started in another tab does not drop a saved mark', async ({
  context,
  page,
}) => {
  await page.route('**/socket.io/**', (route) => route.abort())
  const firstRead = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/notebook' && response.ok(),
  )
  await mockSyntheticNotebook(page, { names: ['First student', 'Second student'] })
  await page.goto('/?page=app&tab=attendance')
  const sharedBody = await (await firstRead).text()
  await expect(page.getByRole('group', { name: 'Attendance for First student' })).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => Boolean(localStorage.getItem('halaqa-offline-access'))))
    .toBe(true)

  const peer = await context.newPage()
  let releaseStale = () => {}
  let releasePeerReads = () => {}
  try {
    await peer.route('**/socket.io/**', (route) => route.abort())
    await mockSyntheticNotebook(peer, { names: ['First student', 'Second student'] })
    await peer.route('**/api/notebook**', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: sharedBody })
    })
    await peer.goto('/?page=app&tab=attendance')
    const peerRow = peer.getByRole('group', { name: 'Attendance for First student' })
    const peerPresent = peerRow.getByRole('button', { name: 'present', exact: true })
    await expect(peerPresent).toHaveAttribute('aria-pressed', 'true')

    let sawStale = () => {}
    const staleSeen = new Promise<void>((resolve) => {
      sawStale = resolve
    })
    const staleGate = new Promise<void>((resolve) => {
      releaseStale = resolve
    })
    let notebookReads = 0
    await page.route('**/api/notebook**', async (route) => {
      notebookReads += 1
      const first = notebookReads === 1
      if (first) sawStale()
      try {
        await staleGate
        if (first) await route.fallback()
        else await route.abort()
      } catch {
        await route.abort()
      }
    })
    const peerGate = new Promise<void>((resolve) => {
      releasePeerReads = resolve
    })
    await peer.route('**/api/notebook**', async (route) => {
      try {
        await peerGate
        await route.abort()
      } catch {
        await route.abort()
      }
    })
    let savedId = ''
    await peer.route('**/api/attendance/sync', async (route) => {
      const body = route.request().postDataJSON() as { records?: { event?: { id?: string } }[] }
      savedId = body.records?.[0]?.event?.id ?? savedId
      await route.fallback()
    })

    const opening = page.waitForRequest(
      (request) => new URL(request.url()).pathname === '/api/notebook',
    )
    const reloaded = page.reload()
    await opening
    await staleSeen
    const { revision } = await storedSnapshotFacts(page)
    const posted = peer.waitForResponse((response) =>
      response.url().includes('/api/attendance/sync'),
    )
    await peerPresent.click()
    expect((await posted).ok()).toBe(true)
    await expect
      .poll(() => storedSnapshotFacts(page).then((facts) => facts.revision))
      .toBe(revision + 1)
    await expect
      .poll(() => storedSnapshotFacts(page).then((facts) => facts.eventIds))
      .toContain(savedId)
    await page.evaluate(() => Reflect.set(window, '__wartaqSnapshotReplaceSettled', false))
    releaseStale()
    await reloaded
    await expect
      .poll(() =>
        page.evaluate(() => Reflect.get(window, '__wartaqSnapshotReplaceSettled') === true),
      )
      .toBe(true)
    const stored = await storedSnapshotFacts(page)
    expect(stored.eventIds).toContain(savedId)
    expect(stored.revision).toBe(revision + 1)
    await page.route('**/api/**', (route) => route.abort('internetdisconnected'))
    await context.setOffline(true)
    await page.reload()
    await expect(
      page
        .getByRole('group', { name: 'Attendance for First student' })
        .getByRole('button', { name: 'present', exact: true }),
    ).toHaveAttribute('aria-pressed', 'false')
  } finally {
    releaseStale()
    releasePeerReads()
    await context.setOffline(false)
    await peer.close()
  }
})
