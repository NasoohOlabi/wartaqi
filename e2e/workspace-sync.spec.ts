import { randomBytes, randomInt } from 'node:crypto'
import { confirmAttendanceDate } from './confirmAttendanceDate'
import { test, expect } from '@playwright/test'
import { Pool } from 'pg'
import { createIdentity } from '../tests/integration-identity'
import { startIntegrationServer } from '../tests/integration-server'
import { startRustBrowserProxy } from '../tests/rust-browser-proxy'

// Requires a migrated disposable database, a production build and a Playwright browser.
const databaseUrl = process.env.TEST_RAILWAY_DATABASE_URL
const rustBinary = process.env.TEST_RUST_BROWSER_BINARY

test.use({ trace: 'off', screenshot: 'off', video: 'off' })
test('offline teacher edits reach a second signed-in student over live sync', async ({
  browser,
}, testInfo) => {
  test.skip(
    !databaseUrl || testInfo.project.name === 'mobile',
    'Runs once per browser engine against a disposable migrated database',
  )
  test.setTimeout(45000)
  if (!databaseUrl) throw new Error('Set TEST_RAILWAY_DATABASE_URL to a disposable database')
  const db = new Pool({ connectionString: databaseUrl })
  const teacherId = crypto.randomUUID()
  const studentId = crypto.randomUUID()
  const courseId = crypto.randomUUID()
  const enrollmentId = crypto.randomUUID()
  const peerId = crypto.randomUUID()
  const peerEnrollmentId = crypto.randomUUID()
  const secondCourseId = crypto.randomUUID()
  const secondEnrollmentId = crypto.randomUUID()
  const password = randomBytes(24).toString('hex')
  const phonePrefix = '+1202' + randomInt(100000, 999999)
  const teacherPhone = phonePrefix + '1'
  const studentPhone = phonePrefix + '2'
  const identities: string[] = []
  const authSecret = randomBytes(32).toString('hex')
  let firstDelivery: { origin?: string; hasReferer: boolean } | undefined
  const signInPath = '/api/auth/sign-in/phone'
  const switchPath = '/api/device-accounts/switch'
  const accountWrites: { path: string; origin?: string; hasReferer: boolean }[] = []
  const server = rustBinary
    ? await startRustBrowserProxy(rustBinary, databaseUrl, authSecret, (request) => {
        if (request.method !== 'POST') return
        const headers = {
          origin: request.headers.origin,
          hasReferer: request.headers.referer !== undefined,
        }
        if (request.url === '/api/attendance/sync') firstDelivery ??= headers
        if (request.url === signInPath || request.url === switchPath)
          accountWrites.push({ path: request.url, ...headers })
      })
    : await startIntegrationServer(databaseUrl, authSecret)
  try {
    const { origin } = server
    identities.push(await createIdentity(db, 'Sync Teacher', password))
    identities.push(await createIdentity(db, 'Sync Student', password))
    await db.query(
      "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1,$2,$3,'read_write')",
      [teacherId, identities[0], 'Sync Teacher'],
    )
    await db.query('INSERT INTO students (id, teacher_id, name) VALUES ($1,$2,$3)', [
      studentId,
      teacherId,
      'Sync Student',
    ])
    await db.query('INSERT INTO courses (id, name) VALUES ($1,$2)', [courseId, 'Sync Course'])
    await db.query('INSERT INTO course_enrollments (id, student_id, course_id) VALUES ($1,$2,$3)', [
      enrollmentId,
      studentId,
      courseId,
    ])
    // A student outside this teacher's roster establishes the date, even offline.
    await db.query("INSERT INTO students (id, name) VALUES ($1, 'Private classmate')", [peerId])
    await db.query('INSERT INTO course_enrollments (id, student_id, course_id) VALUES ($1,$2,$3)', [
      peerEnrollmentId,
      peerId,
      courseId,
    ])
    await db.query(
      `INSERT INTO events (id, teacher_id, student_id, enrollment_id, actor, client_time, payload)
       VALUES (gen_random_uuid(), $1, $2, $3, 'Synthetic teacher', now(), $4)`,
      [
        teacherId,
        peerId,
        peerEnrollmentId,
        {
          kind: 'attendance',
          studentId: peerId,
          enrollmentId: peerEnrollmentId,
          date: '2026-11-18',
          status: 'present',
        },
      ],
    )
    await db.query(
      `INSERT INTO app_accounts (auth_user_id, role, teacher_id, student_id, verified_phone)
    VALUES ($1,'teacher',$2,NULL,$3), ($4,'student',NULL,$5,$6)`,
      [identities[0], teacherId, teacherPhone, identities[1], studentId, studentPhone],
    )

    async function device(phone: string) {
      const context = await browser.newContext({ baseURL: origin })
      context.setDefaultTimeout(10000)
      const login = await context.request.post(signInPath, {
        headers: { origin },
        data: { phone, password },
      })
      if (!login.ok()) throw new Error(`Fixture sign-in failed with ${login.status()}`)
      await context.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'en'))
      return context
    }
    const [staff, learner] = await Promise.all([device(teacherPhone), device(studentPhone)])
    const teacher = await staff.newPage()
    const student = await learner.newPage()
    let advertisedBuild: string | undefined
    if (rustBinary) {
      teacher.on('websocket', (socket) => {
        if (new URL(socket.url()).pathname !== '/socket.io/') return
        socket.on('framereceived', ({ payload }) => {
          if (typeof payload !== 'string') return
          const build = /^42\["app:version","([a-f0-9]{16})"\]$/.exec(payload)?.[1]
          if (build) advertisedBuild = build
        })
      })
    }
    const telemetryRequests: string[] = []
    for (const context of [staff, learner]) {
      context.on('request', (request) => {
        const path = new URL(request.url()).pathname
        if (path === '/api/diagnostics' || path === '/api/diagnostics/replay')
          telemetryRequests.push(path)
      })
    }
    const attendanceUrl = '/?page=app&tab=attendance&course=' + courseId + '&date=2026-11-18'
    await Promise.all([teacher.goto(attendanceUrl), student.goto('/?page=app')])
    if (rustBinary) {
      const shellBuild = await teacher
        .locator('meta[name="wartaq-asset-version"]')
        .getAttribute('content')
      expect(shellBuild).toMatch(/^[a-f0-9]{16}$/)
      await expect.poll(() => advertisedBuild).toBe(shellBuild)
    }
    await expect(student.getByRole('heading', { name: 'My attendance' })).toBeVisible()
    const absent = student.getByRole('cell', { name: 'absent', exact: true })
    await expect(absent).toBeVisible()
    await expect(student.getByText('Private classmate')).toHaveCount(0)
    const mark = teacher
      .getByLabel('Attendance for Sync Student')
      .getByRole('button', { name: 'present', exact: true })
    await expect(mark).toBeEnabled()
    await expect
      .poll(() =>
        teacher.evaluate(
          async () => (await navigator.serviceWorker.getRegistration())?.active?.state,
        ),
      )
      .toBe('activated')
    await expect
      .poll(() => teacher.evaluate(() => Boolean(localStorage.getItem('halaqa-offline-access'))))
      .toBe(true)
    // A freshly installed worker controls the next navigation.
    await teacher.reload()
    await expect.poll(() => teacher.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
    await staff.setOffline(true)
    await teacher.reload()
    const absenceCount = teacher
      .getByRole('complementary', { name: 'Summary' })
      .getByText('Absent', { exact: true })
      .locator('..')
      .locator('strong')
    await expect(absenceCount).toHaveText('1')
    await expect(teacher.getByText('Private classmate')).toHaveCount(0)
    await mark.click()
    await confirmAttendanceDate(teacher, '2026-11-18')
    await expect(teacher.getByText('Offline · 1 pending changes', { exact: true })).toBeVisible()
    await teacher.reload()
    await expect(mark).toHaveAttribute('aria-pressed', 'true')
    await expect(absenceCount).toHaveText('0')
    // On a no-referrer page WebKit can send Origin: null despite an on-site target.
    // Inspect the actual HTTP request without intercepting the service worker or the queue.
    const receipt = teacher.waitForResponse(
      (response) =>
        response.url() === origin + '/api/attendance/sync' &&
        response.request().method() === 'POST',
      { timeout: 12_000 },
    )
    await staff.setOffline(false)
    const delivered = await receipt
    if (rustBinary) expect(firstDelivery).toEqual({ origin, hasReferer: false })
    expect(delivered.status()).toBe(200)
    await expect(student.getByRole('cell', { name: 'present', exact: true })).toBeVisible({
      timeout: 12000,
    })
    const result = await db.query(
      "SELECT count(*)::int AS n FROM events WHERE student_id=$1 AND payload->>'kind'='attendance'",
      [studentId],
    )
    expect(result.rows[0].n).toBe(1)
    // Hold a revalidation request across a navigation. Cached student data must paint first.
    const held = Promise.withResolvers<void>()
    await student.route('**/api/student/attendance', async (route) => {
      await held.promise
      await route.continue().catch(() => {})
    })
    try {
      await student.reload()
      await expect(student.getByRole('cell', { name: 'present', exact: true })).toBeVisible()
    } finally {
      held.resolve()
    }
    await student.unroute('**/api/student/attendance')
    await staff.setOffline(true)
    await teacher.reload()
    await expect(mark).toHaveAttribute('aria-pressed', 'true')
    await mark.click()
    await confirmAttendanceDate(teacher, '2026-11-18')
    await expect(teacher.getByText('Offline · 1 pending changes', { exact: true })).toBeVisible()
    await teacher.reload()
    await expect(mark).toHaveAttribute('aria-pressed', 'false')
    await expect(absenceCount).toHaveText('1')
    await staff.setOffline(false)
    await expect(student.getByRole('cell', { name: 'present', exact: true })).toHaveCount(0, {
      timeout: 12000,
    })
    await expect(absent).toBeVisible()
    const cleared = await db.query(
      "SELECT payload->'status' AS status FROM events WHERE student_id=$1 AND payload->>'kind'='attendance'",
      [studentId],
    )
    expect(cleared.rows).toEqual(expect.arrayContaining([{ status: 'present' }, { status: null }]))
    expect(cleared.rowCount).toBe(2)
    await teacher.reload()
    await expect(mark).toHaveAttribute('aria-pressed', 'false')
    await mark.click()
    await confirmAttendanceDate(teacher, '2026-11-18')
    await expect(student.getByRole('cell', { name: 'present', exact: true })).toBeVisible({
      timeout: 12000,
    })
    if (rustBinary) {
      // Use the shipped router and the same two signed-in browsers. The test server
      // disables inference so a real proposal must come from the checked MCP session.
      await expect(
        teacher.getByRole('button', { name: 'Site assistant', exact: true }),
      ).toHaveCount(0)
      await teacher.getByRole('link', { name: 'Messages', exact: true }).click()
      const resume = teacher.getByRole('button', { name: 'Open site assistant', exact: true })
      await resume.click()
      const assistant = teacher.getByRole('dialog', { name: 'Site assistant' })
      await assistant
        .getByLabel('Your question')
        .fill('Mark Sync Student excused in Sync Course on 2026-11-18')
      await assistant.getByRole('button', { name: 'Send question' }).click()
      const confirm = assistant.getByRole('button', { name: 'Confirm change' })
      await expect(confirm).toBeVisible()
      const eventCount = async () =>
        (await db.query('SELECT id FROM events WHERE student_id=$1', [studentId])).rowCount
      expect(await eventCount()).toBe(3)
      // The student can see the committed mark while the teacher's turn is
      // still saving its receipt. A concurrent request would exercise the busy
      // guard (429) instead of testing replay of a completed decision (409).
      const submitted = teacher.waitForResponse(
        (response) => new URL(response.url()).pathname === '/api/assistant',
      )
      await confirm.click()
      const confirmation = await submitted
      expect(confirmation.status()).toBe(200)
      const decisionRating = assistant
        .locator('.site-assistant-message')
        .filter({ hasText: 'Request submitted.' })
        .getByRole('button', { name: 'Unhelpful answer', exact: true })
      const ratedDecision = teacher.waitForResponse(
        (response) => new URL(response.url()).pathname === '/api/assistant/quality',
      )
      await decisionRating.click()
      expect((await ratedDecision).ok()).toBe(true)
      await expect(student.getByRole('cell', { name: 'excused', exact: true })).toBeVisible({
        timeout: 12000,
      })
      const replay = await staff.request.post('/api/assistant', {
        headers: { origin, 'x-user-id': identities[0], 'content-type': 'application/json' },
        data: confirmation.request().postDataBuffer()!,
      })
      expect(replay.status()).toBe(409)
      await assistant.getByLabel('Your question').fill('Attendance for Sync Course on 2026-11-18')
      await assistant.getByRole('button', { name: 'Send question' }).click()
      const session = assistant.getByRole('table', { name: 'Session attendance' })
      await expect(session.getByRole('row', { name: /Sync Student/ })).toContainText('Excused')
      await expect(assistant.locator('time[datetime="2026-11-18"]')).toHaveText('2026-11-18')
      await teacher.reload()
      await resume.click()
      await expect(decisionRating).toHaveAttribute('aria-pressed', 'true')
      await expect(session.getByRole('row', { name: /Sync Student/ })).toContainText('Excused')
      await expect(assistant.getByRole('button', { name: 'Confirm change' })).toHaveCount(0)
      const history = await staff.request.post('/api/assistant/chats', {
        headers: { origin, 'x-user-id': identities[0] },
        data: { action: 'list' },
      })
      expect(history.ok()).toBe(true)
      expect(history.headers()['cache-control']).toContain('no-store')
      const { chats } = await history.json()
      expect(chats).toHaveLength(1)
      const other = await learner.request.post('/api/assistant/chats', {
        headers: { origin, 'x-user-id': identities[1] },
        data: { action: 'open', conversationId: chats[0].id },
      })
      expect(other.status()).toBe(404)
      // Check the follow-up context is restored, not just the rendered transcript.
      await assistant.getByLabel('Your question').fill('What about 2026-11-19?')
      await assistant.getByRole('button', { name: 'Send question' }).click()
      await expect(assistant.locator('time[datetime="2026-11-19"]')).toHaveText('2026-11-19')
      await expect(session.last().getByRole('row', { name: /Sync Student/ })).toContainText(
        'Unmarked',
      )
      // Reproduce the report and course clarification with live, scoped MCP reads.
      const ask = async (question: string) => {
        await assistant.getByLabel('Your question').fill(question)
        await assistant.getByRole('button', { name: 'Send question' }).click()
      }
      const chat = assistant.getByRole('log')
      await assistant.getByRole('button', { name: 'New chat' }).click()
      await ask('give me small html report of yesterday attendance')
      await expect(session.getByRole('row', { name: /Sync Student/ })).toBeVisible()
      const yesterday = await chat
        .locator('time[datetime]')
        .filter({ hasText: /^\d{4}-\d{2}-\d{2}$/ })
        .innerText()
      await db.query('INSERT INTO courses (id, name, open) VALUES ($1,$2,false)', [
        secondCourseId,
        'تجريبي 6',
      ])
      await db.query(
        'INSERT INTO course_enrollments (id, student_id, course_id) VALUES ($1,$2,$3)',
        [secondEnrollmentId, studentId, secondCourseId],
      )
      await assistant.getByRole('button', { name: 'New chat' }).click()
      await ask('do you have access to inline html tool?')
      await expect(chat).toContainText('inline table')
      await ask('Who was excused on 2026-11-18?')
      await expect(session.getByRole('row', { name: /Sync Student/ })).toContainText('Excused')
      await expect(chat).toContainText('Sync Course')
      await expect(chat.locator('time[datetime="2026-11-18"]')).toBeVisible()
      await expect(chat).not.toContainText('Which course')
      // Historical attendance in the closed course makes this date ambiguous.
      await db.query(
        `INSERT INTO events (id, teacher_id, student_id, enrollment_id, actor, client_time, payload)
         VALUES (gen_random_uuid(), $1, $2, $3, 'Synthetic teacher', now(), $4)`,
        [
          teacherId,
          studentId,
          secondEnrollmentId,
          {
            kind: 'attendance',
            studentId,
            enrollmentId: secondEnrollmentId,
            date: '2026-11-18',
            status: 'absent',
          },
        ],
      )
      await ask('Which students attended on 2026-11-18?')
      await expect(chat).toContainText('Which course should I check for 2026-11-18?')
      await expect(chat).toContainText('تجريبي 6')
      await teacher.goto('/?page=app&view=messages')
      await expect(resume).toContainText('do you have access to inline html tool?')
      await resume.click()
      await expect(chat).toContainText('Which course')
      await ask('in course 6')
      await expect(chat).toContainText('تجريبي 6 — 2026-11-18')
      await expect(chat).toContainText('Present: 0')
      await expect(chat).not.toContainText('Sync Student: Present')
      const actions = assistant.getByRole('button', {
        name: 'Chat actions: do you have access to inline html tool?',
      })
      await actions.click()
      await assistant.getByText('Delete chat', { exact: true }).click()
      await assistant.getByRole('button', { name: 'Delete permanently' }).click()
      await expect(actions).toHaveCount(0)
      await teacher.keyboard.press('Escape')
      await expect(resume).toContainText('give me small html report of yesterday attendance')
      await teacher.reload()
      await resume.click()
      await expect(session.getByRole('row', { name: /Sync Student/ })).toBeVisible()
      await expect(actions).toHaveCount(0)
      // Check real feedback persistence across a login-bound page reload.
      const helpful = assistant.getByRole('button', { name: 'Helpful answer', exact: true })
      const rated = teacher.waitForResponse(
        (response) => new URL(response.url()).pathname === '/api/assistant/quality',
      )
      await helpful.click()
      expect((await rated).ok()).toBe(true)
      await teacher.reload()
      await resume.click()
      await expect(helpful).toHaveAttribute('aria-pressed', 'true')

      // Natural corrections must survive a reload and preserve the course and mark.
      await assistant.getByRole('button', { name: 'New chat' }).click()
      await ask('مين غاب مبارح؟')
      await expect(chat).toContainText(`ما تسجّل حضور بتاريخ ${yesterday}`)
      await ask('دورة ٦')
      await expect(chat).toContainText(`تجريبي 6 — ${yesterday}`)
      await teacher.reload()
      await resume.click()
      const before = new Date(yesterday + 'T00:00:00Z')
      before.setUTCDate(before.getUTCDate() - 1)
      await ask('عفوا، قصدي قبل مبارح')
      await expect(chat).toContainText(`تجريبي 6 — ${before.toISOString().slice(0, 10)}`)
      await expect(chat.getByText('غائب: 0', { exact: false })).toHaveCount(2)

      // Mixed language dates are date selectors, including after a bare course number.
      await assistant.getByRole('button', { name: 'New chat' }).click()
      await ask('عطيني حضور ليوم Nov 18 2026')
      await expect(chat).toContainText('2026-11-18')
      await ask('6')
      await expect(assistant.locator('time[datetime="2026-11-18"]')).toBeVisible()
      await ask('Nov 19 2026')
      await expect(assistant.locator('time[datetime="2026-11-19"]')).toBeVisible()
      await expect(session.last()).toContainText('Sync Student')
      expect(await eventCount()).toBe(5)

      await test.step('sign in and switch saved accounts through the browser', async () => {
        // Exclude the two initial API logins. The following requests must come
        // from the page with the deployed referrer policy and real cookies.
        accountWrites.length = 0
        const menu = teacher.locator('.profile-panel')
        const checkAccount = async (label: string, id: string) => {
          await teacher.locator('.profile-trigger').click()
          await menu.getByRole('button', { name: 'Switch', exact: true }).click()
          const current = menu.getByRole('button', { name: /Current account/ })
          await expect(current).toHaveCount(1)
          await expect(current).toContainText(label)
          await expect(current).toBeDisabled()
          const session = await staff.request.get('/api/auth/get-session')
          expect(session.status()).toBe(200)
          expect((await session.json()).user.id).toBe(id)
        }
        const waitForPost = (path: string) =>
          teacher.waitForResponse(
            (response) =>
              response.url() === origin + path && response.request().method() === 'POST',
          )
        await teacher.goto('/?page=app&view=profile')
        await checkAccount('Sync Teacher', identities[0])
        await menu.getByRole('button', { name: 'Sign in to another account' }).click()
        await teacher.getByRole('textbox', { name: 'Phone number', exact: true }).fill(studentPhone)
        await teacher.getByLabel('Password', { exact: true }).fill(password)
        const login = waitForPost(signInPath)
        await teacher.getByRole('button', { name: 'Sign in', exact: true }).click()
        expect((await login).status()).toBe(200)
        await checkAccount('Sync Student', identities[1])

        for (const [label, id] of [
          ['Sync Teacher', identities[0]],
          ['Sync Student', identities[1]],
        ]) {
          const switched = waitForPost(switchPath)
          await menu.getByRole('button', { name: new RegExp(label) }).click()
          expect((await switched).status()).toBe(200)
          await expect(menu).toBeHidden()
          await checkAccount(label, id)
          const held = await staff.request.get('/api/device-accounts')
          expect(held.status()).toBe(200)
          const { accounts } = await held.json()
          expect(accounts.map((item: { userId: string }) => item.userId).sort()).toEqual(
            [...identities].sort(),
          )
          const independent = await learner.request.get('/api/auth/get-session')
          expect(independent.status()).toBe(200)
          expect((await independent.json()).user.id).toBe(identities[1])
        }
        expect(accountWrites).toEqual(
          [signInPath, switchPath, switchPath].map((path) => ({ path, origin, hasReferer: false })),
        )
      })
    }
    expect(telemetryRequests).toEqual([])
    await Promise.all([staff.close(), learner.close()])
  } finally {
    await server.close()
    await db.query('DELETE FROM events WHERE student_id=ANY($1::uuid[])', [[studentId, peerId]])
    await db.query('DELETE FROM app_accounts WHERE auth_user_id=ANY($1::text[])', [identities])
    await db.query('DELETE FROM course_enrollments WHERE id=ANY($1::uuid[])', [
      [enrollmentId, secondEnrollmentId, peerEnrollmentId],
    ])
    await db.query('DELETE FROM courses WHERE id=ANY($1::uuid[])', [[courseId, secondCourseId]])
    await db.query('DELETE FROM students WHERE id=ANY($1::uuid[])', [[studentId, peerId]])
    await db.query('DELETE FROM teachers WHERE id=$1', [teacherId])
    await db.query('DELETE FROM neon_auth."user" WHERE id=ANY($1::uuid[])', [identities])
    await db.end()
  }
})
