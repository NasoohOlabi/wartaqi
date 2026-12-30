import { expect, test } from '@playwright/test'
import { expectIconOnlyAction } from './recordActions'
import { mockSyntheticNotebook } from './syntheticNotebook'

for (const language of ['en', 'ar'] as const) {
  test(`administrators manage account access from the roster editor (${language})`, async ({
    page,
    isMobile,
  }) => {
    const t = (en: string, ar: string) => (language === 'ar' ? ar : en)
    if (isMobile) await page.setViewportSize({ width: 320, height: 844 })
    await page.addInitScript(
      (value) => localStorage.setItem('halaqa-language-preference', value),
      language,
    )
    await mockSyntheticNotebook(page)

    const studentId = crypto.randomUUID()
    const teacherId = crypto.randomUUID()
    const studentName = 'Synthetic Learner'
    const teacherName = 'Synthetic Instructor'
    const pendingName = 'Synthetic Pending'
    const studentPhone = '+12025550183'
    const teacherPhone = '+12025550184'
    const linkCode = 'S'.repeat(43)
    const updatedExpiry = '2099-12-10T10:00'
    const expiresAt = await page.evaluate((value) => new Date(value).toISOString(), updatedExpiry)
    const temporaryPassword = 'Synthetic-reset-1'
    const student = {
      studentId,
      teacherId,
      name: studentName,
      firstName: 'Synthetic',
      lastName: 'Learner',
      whatsapp: studentPhone,
      group: '',
      active: true,
    }
    const teacher = { teacherId, name: teacherName, active: true }
    const teacherAccount = {
      authUserId: crypto.randomUUID(),
      teacherId,
      studentId: null,
      name: teacherName,
      role: 'teacher',
      active: true,
      verifiedPhone: teacherPhone,
      expiresAt: '2099-12-01T10:00:00Z',
    }
    const studentAccount = {
      authUserId: crypto.randomUUID(),
      studentId,
      teacherId: null,
      name: studentName,
      role: 'student',
      active: true,
      verifiedPhone: studentPhone,
      expiresAt: null,
    }
    const pendingAccount = {
      authUserId: crypto.randomUUID(),
      studentId: null,
      teacherId: null,
      name: pendingName,
      role: null,
      active: false,
      expiresAt: null,
    }
    let linked = false
    const board = () => ({
      students: [student],
      teachers: [teacher],
      teacherDirectory: [
        { ...teacher, authUserId: teacherAccount.authUserId, phone: teacherPhone },
      ],
      accounts: [teacherAccount, pendingAccount, ...(linked ? [studentAccount] : [])],
    })
    const writes: string[] = []
    await page.route('**/api/admin/**', async (route) => {
      const request = route.request()
      if (request.method() !== 'POST') return route.fallback()
      const path = new URL(request.url()).pathname
      writes.push(path)
      const body = request.postDataJSON()
      switch (path) {
        case '/api/admin/teachers/save':
          expect(body).toEqual({ id: teacherId, name: 'Updated Synthetic Instructor' })
          teacher.name = body.name
          teacherAccount.name = body.name
          break
        case '/api/admin/accounts/create-linked':
          expect(body).toEqual({
            role: 'student',
            studentId,
            phone: studentPhone,
            phoneConfirmed: true,
          })
          linked = true
          break
        case '/api/admin/accounts/disable':
          expect(body).toEqual({ authUserId: teacherAccount.authUserId })
          teacherAccount.active = false
          break
        case '/api/admin/accounts/grant':
          expect(body).toEqual({
            authUserId: teacherAccount.authUserId,
            role: 'teacher',
            name: teacher.name,
            expiresAt,
          })
          teacherAccount.active = true
          teacherAccount.expiresAt = expiresAt
          break
        case '/api/admin/accounts/reset-password-generated':
          expect(body).toEqual({ authUserId: teacherAccount.authUserId })
          return route.fulfill({
            json: { loginIdentifier: teacherPhone, loginMethod: 'phone', temporaryPassword },
          })
        case '/api/admin/accounts/create-sign-in-link':
          expect(body).toEqual({ authUserId: studentAccount.authUserId })
          return route.fulfill({ json: { code: linkCode } })
        default:
          throw new Error(`Unexpected roster write: ${path}`)
      }
      return route.fulfill({ json: board() })
    })
    await page.route('**/api/admin', (route) => route.fulfill({ json: board() }))

    const accessLabel = t('Account access', 'الوصول إلى الحساب')
    const summary = page.locator('summary').filter({ hasText: accessLabel })
    const access = page.locator('details').filter({ has: summary })
    const role = access.getByRole('combobox', { name: t('Role', 'الدور'), exact: true })
    const phone = access.getByLabel(t('Sign-in phone number', 'رقم هاتف الدخول'))
    const create = access.getByRole('button', {
      name: t('Create linked account', 'إنشاء حساب مرتبط'),
      exact: true,
    })
    const openAccess = async () => {
      await expect(access).not.toHaveAttribute('open', '')
      await summary.focus()
      await page.keyboard.press('Enter')
      await expect(access).toHaveAttribute('open', '')
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      ).toBe(true)
    }

    await page.goto('/?page=app&view=settings&settingsSection=students')
    const edit = t('Edit', 'تعديل')
    const studentEdit = page
      .getByRole('row')
      .filter({ hasText: 'Learner' })
      .getByRole('button', { name: edit, exact: true })
    await expectIconOnlyAction(studentEdit, edit, 'pencil')
    await studentEdit.click()
    await expect(page.getByLabel(t('First name', 'الاسم الأول'), { exact: true })).toHaveValue(
      'Synthetic',
    )
    await expect(create).toBeHidden()
    await openAccess()
    await expect(phone).toHaveValue(studentPhone)
    await expect(create).toBeDisabled()
    const confirm = access.getByRole('checkbox', {
      name: t(
        'I confirmed this phone number with the account holder.',
        'تحققت من رقم الهاتف مع صاحب الحساب.',
      ),
    })
    await confirm.check()
    await phone.fill('+12025550185')
    await expect(confirm).not.toBeChecked()
    await expect(create).toBeDisabled()
    await phone.fill(studentPhone)
    await confirm.check()
    expect(writes).toEqual([])
    await create.click()
    await expect(role).toHaveValue('student')
    await expect(create).toHaveCount(0)
    await expect(phone).toHaveValue(studentPhone)
    const signInLink = access.getByRole('button', {
      name: t('Create sign-in link', 'إنشاء رابط تسجيل الدخول'),
    })
    await signInLink.click()
    const linkDialog = page.getByRole('dialog', { name: t('Sign-in link', 'رابط تسجيل الدخول') })
    await expect(linkDialog.getByRole('textbox')).toHaveValue(new RegExp(`#invite=${linkCode}$`))
    await linkDialog.getByRole('button', { name: t('Close', 'إغلاق') }).click()
    await expect(signInLink).toBeFocused()
    await expect
      .poll(() => writes)
      .toEqual(['/api/admin/accounts/create-linked', '/api/admin/accounts/create-sign-in-link'])
    await page.reload()
    await expect(role).toBeHidden()
    await openAccess()
    await expect(role).toHaveValue('student')
    const studentsBackLabel = t('Back to students', 'العودة إلى الطلاب')
    const studentsBack = page.getByRole('button', { name: studentsBackLabel, exact: true })
    await expectIconOnlyAction(studentsBack, studentsBackLabel, 'arrow-left')
    await studentsBack.click()
    await expect(studentEdit).toBeVisible()

    await page.goto(`/?page=app&view=settings&account=${studentAccount.authUserId}`)
    await expect(role).toHaveValue('student')
    await expect(page.getByLabel(t('First name', 'الاسم الأول'), { exact: true })).toHaveValue(
      'Synthetic',
    )

    await page.goto('/?page=app&view=settings&settingsSection=teachers')
    const teacherEditLabel = t(`Edit teacher: ${teacherName}`, `تعديل معلم: ${teacherName}`)
    const teacherEdit = page.getByRole('button', { name: teacherEditLabel, exact: true })
    await expectIconOnlyAction(teacherEdit, teacherEditLabel, 'pencil')
    await teacherEdit.click()
    await expect(page.getByLabel(t('Name', 'الاسم'), { exact: true })).toHaveValue(teacherName)
    await expect(role).toBeHidden()
    await openAccess()
    await expect(role).toHaveValue('teacher')
    const status = access.locator('dd')
    await expect(status).toHaveText(t('Active', 'نشط'))
    await expect(phone).toHaveValue(teacherPhone)
    await expect(
      access.getByLabel(t('Expires (optional)', 'انتهاء الصلاحية (اختياري)')),
    ).toHaveValue(/^2099-12-01T/)
    const disable = access.getByRole('button', { name: t('Disable access', 'تعطيل الوصول') })
    await disable.click()
    await expect(disable).toBeDisabled()
    await expect(status).toHaveText(t('Inactive', 'غير نشط'))
    expect(writes.at(-1)).toBe('/api/admin/accounts/disable')
    await summary.click()
    await expect(role).toBeHidden()
    const profileSaveLabel = t('Save teacher profile', 'حفظ ملف المعلم')
    const save = page.getByRole('button', { name: profileSaveLabel, exact: true })
    const name = page
      .locator('form')
      .filter({ has: save })
      .getByRole('textbox', { name: t('Name', 'الاسم'), exact: true })
    await expect(name).toHaveValue(teacherName)
    await name.fill('Updated Synthetic Instructor')
    await expectIconOnlyAction(save, profileSaveLabel, 'save')
    await save.click()
    await expect.poll(() => writes.at(-1)).toBe('/api/admin/teachers/save')

    await page.goto('/?page=app&view=settings&settingsSection=accounts')
    const pending = page.getByText(pendingName, { exact: true }).filter({ visible: true })
    await expect(pending).toBeVisible()
    await expect(page.getByText(studentName, { exact: true })).toHaveCount(0)
    const inactiveEditLabel = t(
      'Edit account: Updated Synthetic Instructor',
      'تعديل حساب: Updated Synthetic Instructor',
    )
    const inactiveEdit = page.getByRole('link', { name: inactiveEditLabel, exact: true })
    await expectIconOnlyAction(inactiveEdit, inactiveEditLabel, 'pencil')
    await inactiveEdit.click()
    await expect(name).toHaveValue('Updated Synthetic Instructor')
    await expect(role).toHaveValue('teacher')
    await expect(disable).toBeDisabled()
    const expiry = access.getByLabel(t('Expires (optional)', 'انتهاء الصلاحية (اختياري)'))
    await expiry.fill(updatedExpiry)
    await access.getByRole('button', { name: t('Reactivate access', 'إعادة تفعيل الوصول') }).click()
    await expect(disable).toBeEnabled()
    await expect(status).toHaveText(t('Active', 'نشط'))
    await expect(expiry).toHaveValue(updatedExpiry)

    await access
      .getByRole('button', { name: t('Reset password', 'إعادة تعيين كلمة المرور') })
      .click()
    const reset = page.getByRole('dialog', {
      name: t('Password reset', 'تمت إعادة تعيين كلمة المرور'),
    })
    await expect(reset.getByRole('textbox')).toHaveValue(new RegExp(temporaryPassword))
    await reset.getByRole('button', { name: t('Close', 'إغلاق') }).click()

    await page.goto('/?page=app&view=settings&settingsSection=accounts')
    await expect(pending).toBeVisible()
    await expect(inactiveEdit).toHaveCount(0)
  })
}
