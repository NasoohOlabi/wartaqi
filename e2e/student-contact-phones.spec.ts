import { expect, test } from '@playwright/test'
import { neonAdminStudentWriteSchema } from '../shared/neon'
import { expectIconOnlyAction } from './recordActions'
import { mockSyntheticNotebook } from './syntheticNotebook'

for (const language of ['en', 'ar'] as const) {
  const t = (en: string, ar: string) => (language === 'ar' ? ar : en)

  test(`administrator can save and clear additional student phone numbers in ${language}`, async ({
    page,
  }, testInfo) => {
    await page.addInitScript(
      (value) => localStorage.setItem('halaqa-language-preference', value),
      language,
    )
    await mockSyntheticNotebook(page)
    let saved: Record<string, unknown> | undefined
    let lastPost: Record<string, unknown> | undefined
    const board = () => ({ accounts: [], teachers: [], students: saved ? [saved] : [] })
    await page.route('**/api/admin', (route) => route.fulfill({ json: board() }))
    await page.route('**/api/admin/students', (route) => {
      const body = neonAdminStudentWriteSchema.parse(route.request().postDataJSON())
      if (!('firstName' in body)) throw new Error('Expected separate name fields')
      lastPost = body
      saved = {
        active: true,
        ...saved,
        ...body,
        name: `${body.firstName} ${body.lastName}`,
      }
      return route.fulfill({ json: board() })
    })

    await page.goto('/?page=app&view=settings&settingsSection=students')
    const addLabel = t('Add student', 'إضافة طالب')
    const add = page.getByRole('button', { name: addLabel, exact: true })
    await expectIconOnlyAction(add, addLabel, 'user-round-plus')
    await add.click()
    const form = page.locator('form.role-editor')
    const field = (en: string, ar: string) => form.getByLabel(t(en, ar), { exact: true })
    const toggle = form.getByRole('button', {
      name: t('Additional phone numbers', 'أرقام هاتف إضافية'),
      exact: true,
    })
    const save = form.getByRole('button', { name: t('Save student', 'حفظ الطالب'), exact: true })
    const editLabel = t('Edit', 'تعديل')
    const edit = page
      .getByRole('row')
      .filter({ hasText: 'Learner' })
      .getByRole('button', { name: editLabel, exact: true })
    const personal = field('Personal phone', 'رقم الهاتف الشخصي')
    const father = field('Father’s phone', 'رقم هاتف الأب')
    const mother = field('Mother’s phone', 'رقم هاتف الأم')
    const other = field('Other phone', 'رقم هاتف آخر')
    const label = field('Phone label', 'تسمية الرقم')
    const primary = field('WhatsApp number', 'رقم واتساب')
    const custom = t('Older sister', 'الأخت الكبرى')
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(personal).toBeHidden()
    await field('First name', 'الاسم الأول').fill('Synthetic')
    await field('Last name', 'اسم العائلة').fill('Learner')
    await primary.fill('0900000000')
    await toggle.click()
    expect((await toggle.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    for (const [index, input] of [personal, father, mother, other].entries()) {
      await expect(input).toHaveAttribute('dir', 'ltr')
      await input.fill(`090000000${index + 1}`)
    }
    await label.fill(custom)
    await toggle.scrollIntoViewIfNeeded()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    )
    if (testInfo.project.name === 'mobile') {
      await page.setViewportSize({ width: 320, height: 800 })
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      ).toBe(true)
    }
    await testInfo.attach(`student-phones-${language}`, {
      body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
      contentType: 'image/png',
    })
    await toggle.click()
    await save.click()
    await expectIconOnlyAction(edit, editLabel, 'pencil')
    expect(saved).toMatchObject({
      personalPhone: '0900000001',
      fatherPhone: '0900000002',
      motherPhone: '0900000003',
      otherPhone: '0900000004',
      otherPhoneLabel: custom,
      whatsapp: '0900000000',
    })
    await page.reload()
    await edit.click()
    await toggle.click()
    await expect(label).toHaveValue(custom)
    await expect(father).toHaveValue('0900000002')
    await expect(other).toHaveValue('0900000004')
    // Simulate an independent save while this editor still has the old record open.
    saved = { ...saved, motherPhone: '0900000006' }
    await other.clear()
    await father.fill('0900000005')
    await save.click()
    await edit.click()
    await toggle.click()
    expect(lastPost).toMatchObject({
      fatherPhone: '0900000005',
      otherPhone: null,
      otherPhoneLabel: null,
    })
    expect(lastPost).not.toHaveProperty('personalPhone')
    expect(lastPost).not.toHaveProperty('motherPhone')
    expect(lastPost).not.toHaveProperty('whatsapp')
    await expect(other).toHaveValue('')
    await expect(label).toHaveValue('')
    await expect(father).toHaveValue('0900000005')
    await expect(mother).toHaveValue('0900000006')
    await expect(primary).toHaveValue('0900000000')
  })

  test(`staff can dial family contacts from Student information in ${language}`, async ({
    page,
  }) => {
    await page.addInitScript(
      (value) => localStorage.setItem('halaqa-language-preference', value),
      language,
    )
    const [student] = await mockSyntheticNotebook(page, {
      role: 'teacher',
      names: ['Synthetic Learner'],
      courses: [],
    })
    await page.route('**/api/notebook*', (route) =>
      route.fulfill({
        json: {
          teacher: {
            id: '10000000-0000-4000-8000-000000000001',
            role: 'teacher',
            name: 'Synthetic User',
            canRead: true,
            canWrite: true,
            expiresAt: null,
          },
          students: [
            {
              ...student,
              whatsapp: '0900000000',
              fatherPhone: '0900000002',
              otherPhone: '0900000004',
              otherPhoneLabel: t('Older sister', 'الأخت الكبرى'),
            },
          ],
          events: [],
        },
      }),
    )
    await page.goto(`/?page=app&view=student&student=${student.studentId}`)
    const contacts = page.locator('dl').filter({
      has: page.getByText(t('Older sister', 'الأخت الكبرى'), { exact: true }),
    })
    await expect(contacts).toHaveAttribute(
      'aria-label',
      t('Additional phone numbers', 'أرقام هاتف إضافية'),
    )
    await expect(contacts.getByText(t('Father’s phone', 'رقم هاتف الأب'))).toBeVisible()
    for (const number of ['0900000002', '0900000004']) {
      const dial = contacts.locator(`a[href="tel:${number}"]`)
      await expect(dial).toBeVisible()
      await expect(dial).toHaveAttribute('dir', 'ltr')
      expect((await dial.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    )
  })
}
