import { expect, test } from '@playwright/test'
import { studentSearchHistoryKey } from '../src/studentSearchHistory'
import { today } from '../src/queryState'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'
import { missedDates, mockDashboardAbsences, secondCourse } from './dashboardAbsencesFixture'

const date = '2026-12-12'

test('staff selections rank close searches across Attendance, Students and Dashboard', async ({
  page,
}, testInfo) => {
  const ar = testInfo.project.name === 'mobile'
  const date = today()
  if (ar) await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
  await mockSyntheticNotebook(page, {
    role: 'teacher',
    names: ['Mira Hadad', 'Mira Haddad', 'جُمعة'],
    details: [{}, { whatsapp: '+1 (202) 555-0147' }],
    teacherNames: ['Zain', 'Amin', 'Yara'],
    sessionDate: date,
  })
  const courseDate = `page=app&course=${courseId}&date=${date}`
  await page.goto(`/?${courseDate}&tab=attendance`)
  const findStudent = ar ? 'ابحث عن طالب' : 'Find a student'
  const search = page.getByRole('searchbox', { name: findStudent })
  const attendance = page.getByRole('region', { name: ar ? 'قائمة الحضور' : 'Attendance list' })
  const names = attendance.locator('.student-name-link')
  const order = ['Mira Haddad', 'جُمعة', 'Mira Hadad']
  await expect(names).toHaveText(order)
  await search.fill('Mira Had')
  await expect(names).toHaveText(['Mira Hadad', 'Mira Haddad'])
  const chosen = attendance.getByRole('button', { name: 'Mira Haddad', exact: true })
  for (let selection = 0; selection < 2; selection++) {
    await chosen.click()
    await expect(
      page.getByRole('heading', { name: ar ? 'معلومات الطالب' : 'Student information' }),
    ).toBeVisible()
    await page.goBack()
    await expect(chosen).toBeFocused()
    await expect(names).toHaveText(['Mira Hadad', 'Mira Haddad'])
  }
  await search.clear()
  await expect(names).toHaveText(order)
  await search.fill('Mira Had')
  await expect(names).toHaveText(['Mira Haddad', 'Mira Hadad'])
  const mark = attendance.getByRole('group', {
    name: `${ar ? 'الحضور للطالب' : 'Attendance for'} Mira Haddad`,
  })
  await mark.getByRole('button', { name: ar ? 'حاضر' : 'present', exact: true }).click()
  await expect(mark.getByRole('button', { pressed: true })).toBeVisible()
  await expect(names).toHaveText(['Mira Haddad', 'Mira Hadad'])
  await search.fill('Mira Hadad')
  await expect(names.first()).toHaveText('Mira Hadad')
  await search.fill('٢٠٢٥٥٥٠١٤٧')
  await expect(names).toHaveText(['Mira Haddad'])
  expect(new URL(page.url()).searchParams.has('q')).toBe(false)
  await search.fill('0000000000')
  await page
    .getByRole('button', { name: ar ? 'مسح البحث والتصفية' : 'Clear search and filters' })
    .click()
  await expect(search).toHaveValue('')
  await expect(names).toHaveText(order)
  await search.fill('[lum')
  await expect(names).toHaveText(['جُمعة'])

  await page.goto(`/?${courseDate}&tab=roster`)
  await search.fill('Mira Had')
  const roster = page.getByRole('region', { name: ar ? 'قائمة الطلاب' : 'Student list' })
  await expect(roster.locator('tbody .roster-first-name')).toHaveText(['Mira Haddad', 'Mira Hadad'])
  await page.goto(`/?${courseDate}&tab=dashboard`)
  await search.fill('Mira Had')
  const results = page.getByRole('list', { name: findStudent })
  await expect(results.getByRole('button')).toHaveText(['Mira Haddad', 'Mira Hadad'])
  const local = await page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? '[]'),
    studentSearchHistoryKey,
  )
  expect(local).toHaveLength(1)
  expect(JSON.stringify(local)).not.toMatch(/Mira|5550147|جُمعة/)
})

test('teacher search and follow-up actions keep course, date and keyboard focus', async ({
  page,
}, testInfo) => {
  const ar = testInfo.project.name === 'mobile'
  if (ar) {
    await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
    await page.setViewportSize({ width: 320, height: 800 })
  }
  await mockDashboardAbsences(page)
  const date = missedDates[5]
  await page.goto(`/?page=app&tab=dashboard&course=${courseId}&date=${date}`)
  const findStudent = ar ? 'ابحث عن طالب' : 'Find a student'
  const search = page.getByRole('searchbox', { name: findStudent })
  const results = page.getByRole('list', { name: findStudent })
  await search.fill('Legacy student')
  await expect(results.getByRole('button', { name: 'Legacy student', exact: true })).toBeVisible()
  for (const excluded of ['Withdrawn member', 'Other course only']) {
    await search.fill(excluded)
    await expect(results.getByRole('button', { name: excluded, exact: true })).toHaveCount(0)
  }
  await search.fill('Omar')
  const result = results.getByRole('button', { name: 'Omar', exact: true })
  await result.press('Enter')
  const actions = page.getByRole('dialog', { name: 'Omar' })
  await expect(
    actions.getByRole('button', { name: ar ? 'إضافة ملاحظة' : 'Add note' }),
  ).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(actions).toHaveCount(0)
  await expect(result).toBeFocused()

  const followup = page
    .locator('.dashboard-followups')
    .getByRole('button', { name: 'Omar', exact: true })
  await followup.click()
  await actions.getByRole('button', { name: ar ? 'عرض الملف الكامل' : 'View full profile' }).click()
  await expect(
    page.getByRole('heading', { name: ar ? 'معلومات الطالب' : 'Student information' }),
  ).toBeVisible()
  const context = (url: URL) =>
    url.searchParams.get('course') === courseId && url.searchParams.get('date') === date
  await expect(page).toHaveURL(context)
  await page
    .getByRole('button', { name: ar ? 'العودة إلى الرئيسية' : 'Back to dashboard', exact: true })
    .filter({ visible: true })
    .first()
    .click()
  await expect(page).toHaveURL(context)
  await expect(followup).toBeFocused()
  await expect(search).toHaveValue('Omar')
  await expect(result).toBeVisible()
  await expect(page.getByLabel(/Change course|تغيير الدورة/)).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  // The other course can show its own enrolled students.
  await page.goto(`/?page=app&tab=dashboard&course=${secondCourse.id}&date=${date}`)
  await search.fill('Other course only')
  await expect(
    results.getByRole('button', { name: 'Other course only', exact: true }),
  ).toBeVisible()
})

test('a quick note is queued offline and shown in the student profile', async ({
  context,
  page,
}, testInfo) => {
  const ar = testInfo.project.name === 'mobile'
  if (ar) {
    await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
    await page.setViewportSize({ width: 320, height: 800 })
  }
  const findStudent = ar ? 'ابحث عن طالب' : 'Find a student'
  await mockSyntheticNotebook(page, { role: 'teacher', sessionDate: date })
  let online = true
  await page.route('**/api/**', (route) =>
    online ? route.fallback() : route.abort('internetdisconnected'),
  )
  await page.goto(`/?page=app&tab=dashboard&course=${courseId}&date=${date}`)
  const search = page.getByRole('searchbox', { name: findStudent })
  await expect(search).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => Boolean(localStorage.getItem('halaqa-offline-access'))))
    .toBe(true)
  online = false
  await context.setOffline(true)
  await expect(page.getByText(ar ? 'غير متصل' : 'Offline', { exact: true })).toBeVisible()
  await search.fill('Omar')
  const result = page
    .getByRole('list', { name: findStudent })
    .getByRole('button', { name: 'Omar', exact: true })
  await result.click()
  const actions = page.getByRole('dialog', { name: 'Omar' })
  await actions.getByRole('button', { name: ar ? 'إضافة ملاحظة' : 'Add note', exact: true }).click()
  const note = actions.getByRole('textbox', { name: ar ? 'الملاحظة' : 'Note', exact: true })
  await expect(note).toBeFocused()
  await expect(actions.locator('time')).toHaveAttribute('datetime', date)
  await note.fill('Synthetic quick note')
  await actions
    .getByLabel(ar ? 'الوسوم، مفصولة بفواصل' : 'Tags, separated by commas')
    .fill('Review')
  expect(await actions.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await actions.getByRole('button', { name: ar ? 'حفظ الملاحظة' : 'Save note' }).click()
  await expect(actions).toHaveCount(0)
  await expect(result).toBeFocused()
  await expect(page.getByText(ar ? /1 تغييرات معلقة/ : /1 pending changes/)).toBeVisible()
  await result.click()
  await actions.getByRole('button', { name: ar ? 'عرض الملف الكامل' : 'View full profile' }).click()
  const saved = page.getByRole('list', { name: ar ? 'ملاحظات الطالب' : 'Student notes' })
  await expect(saved.getByText('Synthetic quick note')).toBeVisible()
  await expect(saved.getByText('#review', { exact: true })).toBeVisible()
  await expect(saved.locator('time').filter({ hasText: date })).toHaveCount(1)
})
