import { expect, test, type Page } from '@playwright/test'

test.use({ trace: 'off' })

const adminId = '10000000-0000-4000-8000-000000000001'
const recipientId = '10000000-0000-4000-8000-000000000002'
const teacherId = '20000000-0000-4000-8000-000000000001'
const previous = { id: '40000000-0000-4000-8000-000000000001', name: 'Morning course', open: true }
const selected = { id: '40000000-0000-4000-8000-000000000002', name: 'Evening course', open: true }
const closed = { id: '40000000-0000-4000-8000-000000000003', name: 'Closed course', open: false }
const admin = {
  id: adminId,
  role: 'administrator',
  name: 'Synthetic administrator',
  expiresAt: null,
  canRead: true,
  canWrite: true,
}
const teacher = { ...admin, role: 'teacher', id: teacherId, name: 'Synthetic teacher' }
const teacherAccount = {
  authUserId: recipientId,
  role: 'teacher',
  name: teacher.name,
  active: true,
  expiresAt: null,
  verifiedPhone: '+12025550101',
  teacherId,
  studentId: null,
}
const board = {
  students: [],
  teachers: [{ teacherId, name: teacher.name, active: true }],
  accounts: [teacherAccount],
}

async function mockWorkspace(page: Page) {
  let signedIn = adminId
  let recipientCourses = [previous, selected]
  await page.route('**/api/**', (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const account = signedIn === adminId ? admin : teacher
    const user = {
      id: signedIn,
      name: account.name,
      email: 'synthetic@example.test',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }
    switch (url.pathname) {
      case '/api/auth/get-session':
        return route.fulfill({
          json: {
            user,
            session: {
              id: signedIn,
              userId: signedIn,
              token: 'synthetic',
              expiresAt: new Date(Date.now() + 3600000).toISOString(),
              createdAt: user.createdAt,
              updatedAt: user.updatedAt,
            },
          },
        })
      case '/api/device-accounts':
        return route.fulfill({ json: { accounts: [] } })
      case '/api/me':
        return route.fulfill({ json: { account } })
      case '/api/admin':
        return route.fulfill({ json: board })
      case '/api/notebook':
        if (request.headers()['x-user-id'] !== signedIn)
          return route.fulfill({ status: 401, json: { error: 'Unauthorized' } })
        return route.fulfill({
          json: {
            teacher: account,
            students: [],
            events: [],
            courses: signedIn === adminId ? [previous, selected, closed] : recipientCourses,
            enrollments: [],
          },
        })
      default:
        return route.fulfill({ status: 404 })
    }
  })
  return {
    signIn: () => (signedIn = recipientId),
    setRecipientCourses: (courses: typeof recipientCourses) => (recipientCourses = courses),
  }
}

test('course registration handles hidden identity conflicts and preserves the enrollment draft', async ({
  page,
  isMobile,
}) => {
  await mockWorkspace(page)
  await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
  if (isMobile) await page.setViewportSize({ width: 320, height: 800 })
  const attempts: unknown[] = []
  await page.route('**/api/admin/students/enroll', (route) => {
    const body = route.request().postDataJSON()
    attempts.push(body)
    const error = [
      'student_father_name_required',
      'student_birth_year_required',
      'student_duplicate',
    ][attempts.length - 1]
    return route.fulfill(error ? { status: 409, json: { error } } : { json: board })
  })
  await page.goto(`/?page=app&view=add-student&courseView=students&course=${selected.id}`)
  const form = page.locator('form.role-editor')
  const father = form.getByLabel('اسم الأب')
  const year = form.getByLabel('سنة الميلاد')
  const save = form.getByRole('button', { name: 'حفظ الطالب' })
  const courseTeacher = form.getByLabel(`المعلم للدورة ${selected.name}`)
  await form.getByLabel('الاسم الأول').fill('أحمد')
  await form.getByLabel('اسم العائلة').fill('الاختبار')
  await form.getByLabel('المنطقة').fill('دمشق')
  await courseTeacher.selectOption(teacherId)
  await expect(father).toHaveCount(0)
  await save.click()
  await expect(father).toBeFocused()
  await expect(father).toHaveAttribute('aria-invalid', 'true')
  await expect(form.getByRole('alert')).toContainText('أدخل اسم الأب')
  await father.fill('  خالد  ')
  await save.click()
  await expect(year).toBeFocused()
  await expect(form.getByRole('alert')).toContainText('أدخل سنة الميلاد')
  await year.fill('١٨٩٩')
  await save.click()
  await expect(year).toHaveAttribute('aria-invalid', 'true')
  await expect(form.getByRole('alert')).toContainText('1900')
  expect(attempts).toHaveLength(2)
  await year.fill('٢٠١٣')
  await save.click()
  await expect(form.getByRole('alert')).toContainText('راجع البيانات قبل الحفظ')
  await expect(courseTeacher).toHaveValue(teacherId)
  await expect(form.getByLabel('المنطقة')).toHaveValue('دمشق')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await year.fill('٢٠١٢')
  await save.click()
  await expect(form).toHaveCount(0)
  const [first, second, duplicate, saved] = attempts
  expect(first).toMatchObject({
    student: { studentId: expect.any(String), birthYear: null, location: 'دمشق' },
    enrollments: [{ id: expect.any(String), courseId: selected.id, teacherId }],
  })
  const draft = first as { student: object; enrollments: object[] }
  expect(second).toEqual({ ...draft, student: { ...draft.student, fatherName: 'خالد' } })
  expect(duplicate).toEqual({
    ...draft,
    student: { ...draft.student, fatherName: 'خالد', birthYear: 2013 },
  })
  expect(saved).toEqual({
    ...draft,
    student: { ...draft.student, fatherName: 'خالد', birthYear: 2012 },
  })
})

test('quick student registration keeps the confirmed phone through the identity retry', async ({
  page,
}) => {
  await mockWorkspace(page)
  const attempts: unknown[] = []
  await page.route('**/api/admin/students', (route) => {
    attempts.push(route.request().postDataJSON())
    return route.fulfill(
      attempts.length === 1
        ? { status: 409, json: { error: 'student_father_name_required' } }
        : { json: board },
    )
  })
  await page.goto('/?page=app&view=settings&settingsSection=create-accounts')
  await page.getByRole('combobox', { name: 'Role', exact: true }).selectOption('student')
  await page.getByLabel('First name').fill('Ava')
  await page.getByLabel('Last name').fill('Example')
  await page
    .getByRole('textbox', { name: 'Phone number (optional)', exact: true })
    .fill('+12025550102')
  await page.getByRole('button', { name: 'Confirm phone number after asking directly' }).click()
  const add = page.getByRole('button', { name: 'Add student', exact: true })
  await add.click()
  const father = page.getByLabel('Father’s name')
  await expect(father).toBeFocused()
  await expect(page.getByLabel('Birth year')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Phone number confirmed' })).toBeVisible()
  await father.fill('  Sample  ')
  await add.click()
  await expect(page.getByText('Student added.', { exact: true })).toBeVisible()
  expect(attempts[0]).toMatchObject({ firstName: 'Ava', whatsapp: '+12025550102' })
  expect(attempts[1]).toEqual({ ...(attempts[0] as object), fatherName: 'Sample' })
})

test('administrator edits the father’s name on the correct student record', async ({ page }) => {
  await mockWorkspace(page)
  let students = ['Adam', 'Noah'].map((fatherName) => ({
    studentId: crypto.randomUUID(),
    name: 'Ava Example',
    firstName: 'Ava',
    lastName: 'Example',
    birthYear: 2011,
    fatherName,
    group: '',
    active: true,
    teacherId: null,
  }))
  const [first, second] = students
  await page.route('**/api/admin', (route) => route.fulfill({ json: { ...board, students } }))
  await page.route('**/api/admin/students', (route) => {
    const body = route.request().postDataJSON()
    expect(body).toMatchObject({ studentId: second.studentId, fatherName: 'Noor', birthYear: 2011 })
    students = [first, { ...second, fatherName: body.fatherName }]
    return route.fulfill({ json: { ...board, students } })
  })
  await page.goto('/?page=app&view=settings&settingsSection=students')
  const row = page.getByRole('row').filter({ hasText: 'Noah' })
  await row.getByRole('button', { name: 'Edit', exact: true }).click()
  await expect(page.getByLabel('Father’s name')).toHaveValue('Noah')
  await page.getByLabel('Father’s name').fill(' Noor ')
  await page.getByRole('button', { name: 'Save student' }).click()
  await expect(page.getByRole('row').filter({ hasText: 'Noor' })).toBeVisible()
  await expect(page.getByRole('row').filter({ hasText: 'Adam' })).toBeVisible()
})

test('new and replacement teacher links can choose an open course', async ({ page, isMobile }) => {
  const mock = await mockWorkspace(page)
  if (isMobile) await page.setViewportSize({ width: 320, height: 800 })
  const codes = ['A'.repeat(43), 'B'.repeat(43)]
  let issued = 0
  let redeemed = 0
  await page.route('**/api/admin/accounts/create-sign-in-link', (route) => {
    expect(route.request().postDataJSON()).toEqual({ authUserId: recipientId })
    return route.fulfill({ json: { code: codes[issued++] } })
  })
  await page.route('**/api/auth/sign-in/invitation', (route) => {
    expect(new URL(route.request().url()).search).toBe('')
    const input = route.request().postDataJSON()
    redeemed++
    if (redeemed > 1 || input.code !== codes[1]) return route.fulfill({ status: 401 })
    expect(input).toEqual({ code: codes[1] })
    mock.signIn()
    return route.fulfill({ json: { user: { id: recipientId } } })
  })
  await page.route('**/api/admin/teachers/create', (route) => {
    const body = route.request().postDataJSON()
    expect(body).toMatchObject({ name: teacher.name, phone: '+12025550101', phoneConfirmed: true })
    return route.fulfill({
      json: { ...board, accounts: [{ ...teacherAccount, teacherId: body.teacherId }] },
    })
  })
  await page.goto('/?page=app&view=settings&settingsSection=create-accounts')
  await page.getByLabel('First name').fill('Synthetic')
  await page.getByLabel('Last name').fill('teacher')
  await page
    .getByRole('textbox', { name: 'Phone number (optional)', exact: true })
    .fill('+12025550101')
  await page.getByRole('button', { name: 'Confirm phone number after asking directly' }).click()
  await page.getByRole('button', { name: 'Add teacher', exact: true }).click()
  await page.getByRole('button', { name: 'Open account', exact: true }).click()
  await page.evaluate(
    ({ adminId, recipientId, courseId }) => {
      localStorage.setItem(`halaqa-course:${adminId}`, JSON.stringify(courseId))
      localStorage.setItem(`halaqa-course:${recipientId}`, JSON.stringify(courseId))
    },
    { adminId, recipientId, courseId: previous.id },
  )
  const generate = page.getByRole('button', { name: 'Create sign-in link' })
  const dialog = page.getByRole('dialog', { name: 'Sign-in link' })
  const picker = dialog.getByRole('combobox', { name: 'Default course' })
  const message = dialog.getByLabel('Sign-in message')
  await generate.click()
  await expect(picker.locator('option')).toHaveCount(3)
  await expect(picker.locator('option', { hasText: closed.name })).toHaveCount(0)
  await expect(message).toHaveValue(new RegExp(`#invite=${codes[0]}$`))
  await picker.selectOption(selected.id)
  await expect(message).toHaveValue(new RegExp(`#invite=${codes[0]}&course=${selected.id}$`))
  await dialog.getByRole('button', { name: 'Close' }).click()
  await generate.click()
  await expect(picker).toHaveValue('')
  await picker.selectOption(selected.id)
  const link = (await message.inputValue()).split('\n').at(-1)!
  expect(link).toContain(`#invite=${codes[1]}&course=${selected.id}`)
  await page.goto(link)
  await expect(page).toHaveURL((url) => !url.hash && url.searchParams.get('course') === selected.id)
  await expect(page.locator('.workspace-course-name')).toHaveAccessibleDescription(selected.name)
  const pref = (id: string) =>
    page.evaluate((id) => localStorage.getItem(`halaqa-course:${id}`), id)
  expect(await pref(adminId)).toBe(JSON.stringify(previous.id))
  expect(await pref(recipientId)).toBe(JSON.stringify(selected.id))
  await page.goto('/?page=app')
  await expect(page.locator('.workspace-course-name')).toHaveAccessibleDescription(selected.name)
  await page.goto(link)
  await expect(page.getByRole('alert')).toContainText('invalid or has expired')
  expect(await pref(recipientId)).toBe(JSON.stringify(selected.id))
})

for (const unavailable of ['closed', 'missing', 'mismatched session'] as const) {
  test(`an invitation with a ${unavailable} course hint preserves the teacher’s default`, async ({
    page,
  }) => {
    const mock = await mockWorkspace(page)
    if (unavailable !== 'mismatched session')
      mock.setRecipientCourses([
        previous,
        ...(unavailable === 'closed' ? [{ ...selected, open: false }] : []),
      ])
    await page.addInitScript(
      ({ recipientId, previousId }) => {
        const key = `halaqa-course:${recipientId}`
        if (localStorage.getItem(key) === null)
          localStorage.setItem(key, JSON.stringify(previousId))
      },
      { recipientId, previousId: previous.id },
    )
    await page.route('**/api/auth/sign-in/invitation', (route) => {
      mock.signIn()
      return route.fulfill({
        json: { user: { id: unavailable === 'mismatched session' ? adminId : recipientId } },
      })
    })
    await page.goto(`/?page=app#invite=${'A'.repeat(43)}&course=${selected.id}`)
    await expect(page.locator('.workspace-course-name')).toHaveAccessibleDescription(previous.name)
    expect(
      await page.evaluate((id) => localStorage.getItem(`halaqa-course:${id}`), recipientId),
    ).toBe(JSON.stringify(previous.id))
    expect(
      await page.evaluate((id) => localStorage.getItem(`halaqa-course:${id}`), adminId),
    ).toBeNull()
  })
}
