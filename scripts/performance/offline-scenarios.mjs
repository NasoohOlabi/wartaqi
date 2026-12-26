import { createHash } from 'node:crypto'

export const workspace = '/?page=app'
export const changes = `${workspace}&view=changes`
export const attendanceSync = '/api/attendance/sync'
export const studentPath = '/api/student/sync'
export const phones = {
  administrator: '+12025551000',
  teacher: '+12025551001',
  student: '+12025552001',
}

function fixtureId(label) {
  const hash = createHash('md5').update(label).digest('hex')
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20)}`
}

const course = fixtureId('course-1')
const student = fixtureId('student-1')
const teacher = fixtureId('staff-login-1')
const name = 'Fixture learner 0001'
const seededDate = '2026-10-29'
const attendance = (date) => `${workspace}&tab=attendance&course=${course}&date=${date}`
const profile = `${workspace}&view=student&course=${course}&student=${student}`
const button = (page, name) => page.getByRole('button', { name, exact: true })
const heading = (page, name) => page.getByRole('heading', { name, exact: true })
const exact = (page, text) => page.getByText(text, { exact: true })
const navigation = (page) => page.getByRole('navigation', { name: 'Main navigation' })
const mark = (page, status) => button(page.getByLabel(`Attendance for ${name}`), status)
const notes = (page) => page.getByRole('region', { name: 'Student notes' })
const attendanceRow = (page, date) =>
  page
    .getByRole('row')
    .filter({ has: exact(page, date) })
    .filter({ has: exact(page, 'Fixture course 1') })
const privatePrompt = 'Connect to Wartaq to open this page.'

async function setMark(page, verify, status, date, confirm) {
  await mark(page, status).click()
  if (confirm) {
    const dialog = page.getByRole('alertdialog', { name: 'Confirm attendance date' })
    await verify(dialog.locator('time')).toHaveAttribute('datetime', date)
    await button(dialog, 'Continue for this date').click()
  }
}

function pendingMarks(page, store = 'pending') {
  return page.evaluate(
    ({ userId, store }) =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('halaqa-offline-attendance', 2)
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          try {
            const queue = db.transaction(store).objectStore(store).get(userId)
            queue.onsuccess = () => resolve(queue.result?.length ?? 0)
            queue.onerror = () => reject(queue.error)
          } finally {
            db.close()
          }
        }
      }),
    { userId: teacher, store },
  )
}

const modes = ['offline', 'stalled', 'reconnect']

export const scenarios = [
  {
    id: 'attendance-session',
    role: 'teacher',
    modes,
    requirement: 'prepared course and recorded attendance are readable throughout an outage',
    flow({ open }) {
      const read = (page, verify) =>
        verify(mark(page, 'present')).toHaveAttribute('aria-pressed', 'true')
      return {
        async prepare(page, verify) {
          await open(page, attendance(seededDate))
          await read(page, verify)
        },
        exercise: read,
      }
    },
  },
  {
    id: 'roster-search',
    role: 'teacher',
    modes,
    runAlone: true,
    requirement: 'a prepared notebook can search its assigned roster locally',
    flow({ open }) {
      const url = `${workspace}&tab=roster&course=all`
      const search = (page) => page.getByRole('searchbox', { name: 'Find a student' })
      return {
        async prepare(page, verify) {
          await open(page, url)
          await verify(search(page)).toBeVisible()
        },
        async exercise(page, verify) {
          await search(page).fill(name)
          const first = page
            .getByRole('region', { name: 'Student list' })
            .locator('tbody tr')
            .first()
          await verify(first).toContainText('0001')
        },
      }
    },
  },
  {
    id: 'student-attendance',
    role: 'student',
    modes,
    requirement: 'a prepared student sees only their own saved attendance across a cold launch',
    flow() {
      const read = async (page, verify) => {
        await verify(heading(page, 'My attendance')).toBeVisible()
        await verify(exact(attendanceRow(page, seededDate), 'present')).toBeVisible()
        await verify(exact(page, 'Fixture learner 0013')).toHaveCount(0)
        await verify(heading(page, 'Student notes')).toHaveCount(0)
      }
      return { prepare: read, exercise: read }
    },
  },
  {
    id: 'administrator-accounts',
    role: 'administrator',
    modes: ['offline', 'reconnect'],
    runAlone: true,
    requirement: 'the prepared account directory remains readable and blocks account creation',
    flow({ open }) {
      const read = (page, verify) =>
        verify(page.getByRole('searchbox', { name: 'Search accounts' })).toBeVisible()
      return {
        async prepare(page, verify) {
          await open(page, `${workspace}&view=settings&settingsSection=accounts`)
          await read(page, verify)
          await verify(button(page, 'Create accounts')).toBeEnabled()
        },
        async exercise(page, verify) {
          await read(page, verify)
          await verify(button(page, 'Create accounts')).toBeDisabled()
          await verify(
            exact(page, 'Connect to Wartaq to save administration changes.'),
          ).toBeVisible()
        },
        async recover(page, verify) {
          await verify(button(page, 'Create accounts')).toBeEnabled()
        },
      }
    },
  },
  {
    id: 'teacher-profile-settings',
    role: 'teacher',
    modes: ['offline', 'reconnect'],
    requirement: 'personal account settings require a connection and appear after recovery',
    flow({ open, waitForSnapshot }) {
      return {
        async prepare(page, verify) {
          await open(page, attendance(seededDate))
          await verify(mark(page, 'present')).toBeEnabled()
          await waitForSnapshot()
          await open(page, `${workspace}&view=profile`)
          await verify(heading(page, 'Profile settings')).toBeVisible()
        },
        exercise: (page, verify) => verify(exact(page, privatePrompt)).toBeVisible(),
        recover: (page, verify) => verify(heading(page, 'Profile settings')).toBeVisible(),
      }
    },
  },
  {
    id: 'fresh-sign-in',
    role: 'visitor',
    modes: ['offline', 'reconnect'],
    runAlone: true,
    requirement: 'an unprepared visitor cannot open private data during an outage',
    flow({ password, signIn }) {
      return {
        async prepare(page, verify) {
          await verify(button(page, 'Sign in')).toBeVisible()
        },
        async exercise(page, verify, mode) {
          if (mode === 'reconnect') {
            await page.getByLabel('Phone number', { exact: true }).fill(phones.teacher)
            await page.getByLabel('Password', { exact: true }).fill(password)
            await button(page, 'Sign in').click()
            await verify(page.getByRole('alert')).toContainText(/unavailable|connect|try again/i)
          }
          await verify(navigation(page)).toHaveCount(0)
          // A cold launch cannot establish a session until the network returns.
          await verify(button(page, mode === 'offline' ? 'Try again' : 'Sign in')).toBeVisible()
          await verify(mark(page, 'present')).toHaveCount(0)
        },
        recover: (page, verify) => signIn(page, 'teacher', verify),
      }
    },
  },
  {
    id: 'sign-out',
    role: 'teacher',
    modes: ['offline', 'reconnect'],
    freshSession: true,
    runAlone: true,
    requirement: 'signing out immediately locks locally cached private data',
    flow({ open }) {
      return {
        async prepare(page, verify) {
          await open(page, attendance(seededDate))
          await verify(mark(page, 'present')).toBeVisible()
        },
        async exercise(page, verify, mode) {
          await button(page, 'Profile').click()
          await button(page, 'Sign out').click()
          await verify(navigation(page)).toHaveCount(0)
          verify(await page.evaluate(() => localStorage.getItem('wartaq-local-grant'))).toBeNull()
          if (mode === 'offline') {
            await open(page, attendance(seededDate))
            await verify(button(page, 'Try again')).toBeVisible()
            await verify(navigation(page)).toHaveCount(0)
            await verify(mark(page, 'present')).toHaveCount(0)
          }
        },
        async recover(page, verify) {
          await button(page, 'Sign out').click()
          await open(page, workspace)
          await verify(button(page, 'Sign in')).toBeVisible()
        },
      }
    },
  },
  {
    id: 'attendance-write',
    role: 'teacher',
    modes: [
      'offline',
      'stalled',
      'reconnect',
      'broken-socket',
      'lost-reply',
      'late-reply',
      'storage-failure',
    ],
    persist: true,
    requirement:
      'attendance saves locally, reconciles in order and survives storage or transport failures',
    flow({ open, index, mode, meter, independent, waitForSync }) {
      const date = `2026-11-${String(index + 1).padStart(2, '0')}`
      const url = attendance(date)
      const pressed = (page, verify, status, value) =>
        verify(mark(page, status)).toHaveAttribute('aria-pressed', value)
      const storageFailure = mode === 'storage-failure'
      let fault
      return {
        async prepare(page, verify) {
          await open(page, url)
          await pressed(page, verify, 'present', 'false')
          if (mode === 'late-reply') fault = meter.reply(attendanceSync)
          if (mode === 'lost-reply') fault = meter.reply(attendanceSync, { drop: true })
          if (storageFailure) {
            await page.evaluate(() => {
              const { put } = IDBObjectStore.prototype
              window.restoreBenchmarkStorage = () => {
                IDBObjectStore.prototype.put = put
              }
              IDBObjectStore.prototype.put = function (...args) {
                const request = put.apply(this, args)
                if (this.name === 'pending') this.transaction.abort()
                return request
              }
            })
          }
        },
        async exercise(page, verify) {
          await setMark(page, verify, 'present', date, true)
          if (storageFailure) {
            await verify(
              page.getByText(/Could not save these changes on this device/).first(),
            ).toBeVisible()
            await pressed(page, verify, 'present', 'false')
            verify(await pendingMarks(page)).toBe(0)
          } else {
            await pressed(page, verify, 'present', 'true')
            if (['offline', 'stalled', 'reconnect'].includes(mode))
              await verify.poll(() => pendingMarks(page)).toBe(1)
          }
        },
        async persist(page, verify) {
          await open(page, url)
          await pressed(page, verify, 'present', 'true')
          await verify(page.getByText(/1 pending changes/)).toBeVisible()
        },
        async recover(page, verify, beforeReconnect) {
          if (storageFailure) {
            verify(
              meter.samples.some(
                ({ method, path }) => method === 'POST' && path === attendanceSync,
              ),
            ).toBe(false)
            await page.evaluate(() => window.restoreBenchmarkStorage())
            await setMark(page, verify, 'present', date, false)
            await pressed(page, verify, 'present', 'true')
            await verify
              .poll(() =>
                meter.samples.some(
                  ({ path, status, finished }) =>
                    path === attendanceSync && status === 200 && finished,
                ),
              )
              .toBe(true)
          }
          if (mode === 'late-reply') {
            await verify.poll(() => fault.state.firstStatus).toBe(200)
            await setMark(page, verify, 'present', date, false)
            await pressed(page, verify, 'present', 'false')
            await verify.poll(() => pendingMarks(page)).toBe(2)
            verify(fault.state.attempts).toBe(1)
            fault.release()
          }
          if (mode === 'lost-reply') {
            await verify.poll(() => fault.state.firstStatus).toBe(200)
          }
          if (mode === 'broken-socket') {
            // HTTP delivery must finish with the workspace socket still blocked.
            await verify
              .poll(() =>
                meter.samples.some(
                  ({ path, status, finished }) =>
                    path === attendanceSync && status === 200 && finished,
                ),
              )
              .toBe(true)
          }
          await beforeReconnect()
          await waitForSync(page, verify)
          if (mode === 'lost-reply') {
            // Opening My changes drains the queue. An automatic retry can remove
            // Sync now between locating it and clicking it.
            await verify.poll(() => fault.state.attempts).toBeGreaterThanOrEqual(2)
            verify(fault.state.samePayload).toBe(true)
          }
          const statuses = mode === 'late-reply' ? ['present', null] : ['present']
          await independent('teacher', async (reader) => {
            const response = await reader.request.get('/api/notebook', {
              headers: { 'X-User-Id': teacher },
            })
            verify(response.status()).toBe(200)
            const { events } = await response.json()
            verify(
              events
                .filter(
                  ({ payload }) =>
                    payload.kind === 'attendance' &&
                    payload.studentId === student &&
                    payload.date === date,
                )
                .map(({ payload }) => payload.status),
            ).toEqual(statuses)
          })
          await independent('student', async (reader) => {
            await open(reader, workspace)
            await verify(heading(reader, 'My attendance')).toBeVisible()
            await verify(attendanceRow(reader, seededDate)).toBeVisible()
            if (mode === 'late-reply') await verify(attendanceRow(reader, date)).toHaveCount(0)
            else await verify(exact(attendanceRow(reader, date), 'present')).toBeVisible()
          })
        },
      }
    },
  },
  ...['note', 'profile'].map((kind) => ({
    id: `student-${kind}-write`,
    role: 'teacher',
    modes,
    // Measure the profile editor's one-second budget without competing Chromium workers.
    runAlone: kind === 'profile',
    persist: true,
    requirement: `a ${kind} edit is durable and independently visible to authorized staff after sync`,
    flow({ open, value, independent, waitForSync, meter }) {
      async function read(page, verify) {
        await verify(exact(kind === 'note' ? notes(page) : page, value)).toHaveCount(1)
      }
      return {
        async prepare(page, verify) {
          await open(page, profile)
          await verify(heading(page, 'Student information')).toBeVisible()
          if (kind === 'profile')
            await verify(page.getByRole('button', { name: /^Edit (student|phone)$/ })).toBeEnabled()
        },
        async exercise(page, verify) {
          if (kind === 'note') {
            await button(notes(page), 'Add note').click()
            await notes(page).getByRole('textbox', { name: 'Note', exact: true }).fill(value)
            await button(notes(page), 'Save note').click()
          } else {
            await page.getByRole('button', { name: /^Edit (student|phone)$/ }).click()
            await page.getByRole('textbox', { name: 'Location', exact: true }).fill(value)
            await button(page, 'Save').click()
          }
          await read(page, verify)
          await verify.poll(() => pendingMarks(page, 'studentPending')).toBe(1)
        },
        async persist(page, verify) {
          await open(page, profile)
          await read(page, verify)
        },
        async recover(page, verify, reconnect) {
          await reconnect()
          await waitForSync(page, verify)
          verify(
            meter.samples.some(
              ({ path, status, finished }) => path === studentPath && status === 200 && finished,
            ),
          ).toBe(true)
          await independent('teacher', async (reader) => {
            await open(reader, profile)
            await read(reader, verify)
          })
        },
      }
    },
  })),
]
