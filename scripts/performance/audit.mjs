import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'
import { execFileSync } from 'node:child_process'
import { chromium, expect } from '@playwright/test'
import { startMeter } from './meter.mjs'
import { sampleResources } from './resources.mjs'

const [label, proxyArg, appArg, ...extra] = process.argv.slice(2)
const proxyPort = Number(proxyArg)
const appPort = Number(appArg)
if (
  !/^[a-z0-9-]+$/.test(label ?? '') ||
  extra.length ||
  !Number.isInteger(proxyPort) ||
  !Number.isInteger(appPort) ||
  proxyPort < 1 ||
  proxyPort > 65535 ||
  appPort < 1 ||
  appPort > 65535 ||
  proxyPort === appPort
)
  throw new Error('Usage: node scripts/performance/audit.mjs LABEL PROXY_PORT APP_PORT')
if (
  process.env.WARTAQ_PERF_WEB !== 'wartaq-perf-web' ||
  process.env.WARTAQ_PERF_DB !== 'wartaq-perf-run-db'
)
  throw new Error('Audit requires the isolated synthetic performance containers')
const binding = execFileSync('docker', ['port', 'wartaq-perf-web', '3000/tcp'], {
  encoding: 'utf8',
}).trim()
if (binding !== `127.0.0.1:${appPort}`)
  throw new Error('Audit app port must match the isolated performance web container')

const output = '.artifacts/performance/'
await mkdir(output, { recursive: true })
const password = (await readFile(output + 'fixture-password.local', 'utf8')).trim()
const first = 'Audit ' + Date.now()
const name = first + ' Learner'
const courseName = 'Audit course ' + Date.now()
const renamedCourse = courseName + ' revised'
const date = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Damascus',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}).format(new Date())
const steps = []
const errors = []
const meter = await startMeter(proxyPort, appPort)
let browser
let stopResources
let course
const check = expect.configure({ timeout: 15_000 })
try {
  stopResources = await sampleResources()
  browser = await chromium.launch()
  const context = await browser.newContext({
    baseURL: `http://127.0.0.1:${proxyPort}`,
    viewport: { width: 1440, height: 900 },
    locale: 'en-US',
    timezoneId: 'Asia/Damascus',
  })
  await context.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'en'))
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  page.on('response', (response) => {
    const url = new URL(response.url())
    if (url.pathname.startsWith('/api/') && response.status() >= 400)
      errors.push({
        path: url.pathname,
        method: response.request().method(),
        status: response.status(),
      })
  })
  async function step(stepName, action) {
    console.log(stepName)
    meter.phase(stepName)
    const started = performance.now()
    try {
      await action()
      if (errors.length) throw new Error('API failure: ' + JSON.stringify(errors))
      steps.push({ label: stepName, ms: Math.round(performance.now() - started), passed: true })
    } catch (error) {
      steps.push({
        label: stepName,
        ms: Math.round(performance.now() - started),
        passed: false,
        error: String(error).slice(0, 1200),
      })
      throw error
    }
  }
  async function write(action, path) {
    const [response] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' && new URL(response.url()).pathname === path,
      ),
      action(),
    ])
    if (!response.ok()) throw new Error(`${path}: HTTP ${response.status()}`)
    return response
  }
  const reload = () => page.reload({ waitUntil: 'domcontentloaded' })
  const courses = () => page.goto('/?page=app&view=courses', { waitUntil: 'domcontentloaded' })
  const courseRow = () => page.getByRole('row').filter({ hasText: renamedCourse })
  const studentRow = () => page.getByRole('row').filter({ hasText: name })
  const membership = () => page.getByRole('switch', { name: 'Enrolled: ' + name })
  const handbook = () => page.getByLabel('Handbook received: ' + name)
  const coursePage = (view) =>
    page.goto(`/?page=app&view=courses&courseView=${view}&course=${course}`, {
      waitUntil: 'domcontentloaded',
    })
  const findStudent = async () => page.getByRole('searchbox', { name: 'Find a student' }).fill(name)
  const form = () => page.locator('form.role-editor')
  async function saveStudent() {
    await write(
      () => page.getByRole('button', { name: 'Save student' }).click(),
      '/api/admin/students',
    )
    await check(form()).toBeHidden()
  }
  async function editStudent() {
    await page.goto('/?page=app&tab=roster', { waitUntil: 'domcontentloaded' })
    await findStudent()
    await studentRow().getByRole('button', { name: 'Open student' }).click()
    await page.getByRole('button', { name: 'Edit student', exact: true }).click()
  }
  async function grades(field, value) {
    await coursePage('grades')
    await page.getByLabel(`${field}: ${name}`).fill(value)
    const row = page.getByLabel(`${field}: ${name}`).locator('xpath=ancestor::tr')
    await check(row.getByRole('button', { name: 'Save grades' })).toBeVisible()
    await write(
      () => row.getByRole('button', { name: 'Save grades' }).click(),
      '/api/admin/enrollments/grades',
    )
    await reload()
    await check(page.getByLabel(`${field}: ${name}`)).toHaveValue(value)
  }
  await page.goto('/?page=app&view=courses', { waitUntil: 'domcontentloaded' })
  await page.getByLabel('Phone number', { exact: true }).fill('+12025551000')
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await check(page.getByRole('button', { name: 'Create course' })).toBeVisible()

  await step('01-create-course', async () => {
    await page.getByRole('button', { name: 'Create course' }).click()
    await page.getByLabel('Course name').fill(courseName)
    await write(
      () => page.getByRole('button', { name: 'Save course' }).click(),
      '/api/admin/courses',
    )
    await check(page.getByRole('row').filter({ hasText: courseName })).toBeVisible()
    await reload()
    await check(page.getByRole('row').filter({ hasText: courseName })).toBeVisible()
  })
  await step('02-edit-course', async () => {
    await page
      .getByRole('row')
      .filter({ hasText: courseName })
      .getByRole('button', { name: 'Edit', exact: true })
      .click()
    await page.getByLabel('Course name').fill(renamedCourse)
    await write(
      () => page.getByRole('button', { name: 'Save course' }).click(),
      '/api/admin/courses',
    )
    await check(courseRow()).toBeVisible()
    await reload()
    await check(courseRow()).toBeVisible()
    await courseRow().getByRole('button', { name: 'Manage students' }).click()
    course = new URL(page.url()).searchParams.get('course')
    if (!course) throw new Error('Course navigation did not contain an ID')
  })
  await step('03-create-roster-student', async () => {
    await page.goto('/?page=app', { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: 'Add student', exact: true }).click()
    await form().getByLabel('First name').fill(first)
    await form().getByLabel('Last name').fill('Learner')
    await form().getByLabel('Level', { exact: true }).fill('2')
    await saveStudent()
    await coursePage('students')
    await findStudent()
    await check(membership()).not.toBeChecked()
  })
  await step('04-search-and-edit-student-fields', async () => {
    await editStudent()
    await form().getByLabel('WhatsApp number').fill('+12025559999')
    await form().getByLabel('Location').fill('Synthetic district')
    await form().getByLabel('Birth year').fill('2001')
    await saveStudent()
    await editStudent()
    await check(form().getByLabel('Location')).toHaveValue('Synthetic district')
    await check(form().getByLabel('Birth year')).toHaveValue('2001')
    await check(form().getByLabel('WhatsApp number')).toHaveValue('+12025559999')
  })
  await step('05-enroll-student-separately', async () => {
    await coursePage('students')
    await findStudent()
    await write(() => membership().click(), '/api/admin/enrollments/membership')
    await check(membership()).toBeChecked()
    await reload()
    await findStudent()
    await check(membership()).toBeChecked()
  })
  await step('06-assign-course-teacher', async () => {
    const teacher = page.getByLabel('Teacher: ' + name)
    const option = await teacher
      .getByRole('option', { name: 'Fixture teacher 1', exact: true })
      .getAttribute('value')
    if (!option) throw new Error('Synthetic teacher missing')
    await write(() => teacher.selectOption(option), '/api/admin/enrollments/assignment')
    await reload()
    await findStudent()
    await check(teacher).toHaveValue(option)
  })
  await step('07-move-course-teacher-group', async () => {
    await coursePage('groups')
    const group = page
      .locator('details')
      .filter({ has: page.locator('summary').filter({ hasText: 'Fixture teacher 1' }) })
    await group.locator('summary').click()
    await group.getByRole('button', { name: `Move ${name} to group` }).click()
    await write(
      () =>
        page
          .getByRole('dialog')
          .getByRole('button', { name: 'Fixture teacher 2', exact: true })
          .click(),
      '/api/admin/enrollments/assignment',
    )
    await coursePage('students')
    await findStudent()
    const teacher = page.getByLabel('Teacher: ' + name)
    const expected = await teacher
      .getByRole('option', { name: 'Fixture teacher 2', exact: true })
      .getAttribute('value')
    if (!expected) throw new Error('Destination teacher missing')
    await check(teacher).toHaveValue(expected)
  })
  await step('08-mark-handbook-received', async () => {
    await write(() => handbook().click(), '/api/admin/enrollments/handbook')
    await check(handbook()).toBeChecked()
    await reload()
    await findStudent()
    await check(handbook()).toBeChecked()
  })
  await step('09-mark-today-attendance', async () => {
    await page.goto(`/?page=app&tab=attendance&course=${course}&date=${date}`, {
      waitUntil: 'domcontentloaded',
    })
    const mark = page
      .getByLabel('Attendance for ' + name)
      .getByRole('button', { name: 'present', exact: true })
    const response = await write(() => mark.click(), '/api/attendance/sync')
    if ((await response.json()).outcomes[0]?.kind !== 'saved')
      throw new Error('Attendance was not saved')
    await reload()
    await check(mark).toHaveAttribute('aria-pressed', 'true')
  })
  await step('10-save-practical-grade', () => grades('Practical', '81'))
  await step('11-save-theory-grade', () => grades('Theory', '82'))
  await step('12-save-course-note', () => grades('Course performance note', 'Synthetic audit note'))
  await step('13-clear-course-note', () => grades('Course performance note', ''))
  await step('14-clear-theory-grade', () => grades('Theory', ''))
  await step('15-clear-practical-grade', () => grades('Practical', ''))
  await step('16-correct-attendance', async () => {
    await page.goto(`/?page=app&tab=attendance&course=${course}&date=${date}`, {
      waitUntil: 'domcontentloaded',
    })
    await page.getByRole('button', { name: `Correct this mark: ${name}` }).click()
    await page.getByLabel('Reason', { exact: true }).fill('Synthetic audit correction')
    await write(
      () => page.getByRole('button', { name: 'Append correction' }).click(),
      '/api/events',
    )
    await check(page.getByRole('dialog')).not.toBeVisible()
    await reload()
    await check(
      page
        .getByLabel('Attendance for ' + name)
        .getByRole('button', { name: 'present', exact: true }),
    ).toHaveAttribute('aria-pressed', 'false')
  })
  await step('17-clear-handbook-receipt', async () => {
    await coursePage('students')
    await findStudent()
    await write(() => handbook().click(), '/api/admin/enrollments/handbook')
    await check(handbook()).not.toBeChecked()
    await reload()
    await findStudent()
    await check(handbook()).not.toBeChecked()
  })
  await step('18-withdraw-course-membership', async () => {
    await write(() => membership().click(), '/api/admin/enrollments/assignment')
    await reload()
    await findStudent()
    await check(membership()).not.toBeChecked()
  })
  for (const [number, field] of [
    ['19', 'WhatsApp number'],
    ['20', 'Location'],
    ['21', 'Birth year'],
  ]) {
    await step(`${number}-clear-student-${field.toLowerCase().replaceAll(' ', '-')}`, async () => {
      await editStudent()
      await form().getByLabel(field).fill('')
      await saveStudent()
      await editStudent()
      await check(form().getByLabel(field)).toHaveValue('')
    })
  }
  await step('22-deactivate-created-student', async () => {
    await editStudent()
    await form().getByLabel('Active', { exact: true }).uncheck()
    await saveStudent()
    await editStudent()
    await check(form().getByLabel('Active', { exact: true })).not.toBeChecked()
  })
  await step('23-close-created-course', async () => {
    await courses()
    await write(
      () => courseRow().getByRole('button', { name: 'Close course' }).click(),
      '/api/admin/courses/status',
    )
    await reload()
    await check(courseRow()).toContainText('Closed')
  })
} finally {
  if (browser) await browser.close()
  await meter.close()
  const resources = stopResources ? await stopResources() : []
  await writeFile(
    output + label + '-audit.json',
    JSON.stringify({ label, date, steps, errors, requests: meter.samples, resources }, null, 2) +
      '\n',
  )
}
