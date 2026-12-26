import { test, expect } from '@playwright/test'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'
import { expectIconOnlyAction } from './recordActions'
for (const language of ['ar', 'en']) {
  test('WhatsApp comparison ' + language, { tag: '@landscape' }, async ({ page }, info) => {
    const ar = language === 'ar'
    const students = await mockSyntheticNotebook(page)
    let fatherPhone: string | null = null
    let attempts = 0
    await page.route('**/api/admin/whatsapp/contact', (route) => {
      expect(route.request().postDataJSON()).toEqual({
        courseId,
        studentId: students[1].studentId,
        field: 'fatherPhone',
        phone: '+963999444444',
      })
      if (++attempts === 1) return route.fulfill({ status: 409, json: { error: 'conflict' } })
      fatherPhone = '+963999444444'
      return route.fulfill({ json: { saved: true } })
    })
    await page.addInitScript(
      (lang) => localStorage.setItem('halaqa-language-preference', lang),
      language,
    )
    await page.route('**/api/admin', (route) =>
      route.fulfill({
        json: {
          accounts: [],
          teachers: [],
          students: students.map((s, i) => ({
            ...s,
            firstName: s.name,
            lastName: '',
            teacherId: null,
            whatsapp: '099912345' + i,
            fatherPhone: i === 1 ? fatherPhone : null,
          })),
        },
      }),
    )
    let stage = 'error'
    let interrupted = 0
    await page.route('**/api/admin/whatsapp', (route) => {
      const body = route.request().postDataJSON()
      if (body.action === 'directory')
        return route.fulfill({ json: { students: [], groups: [], account: null } })
      if (body.action === 'disconnect') {
        expect(['error', 'qr']).toContain(stage)
        stage = 'off'
      } else if (body.action === 'pair') {
        expect(body).not.toHaveProperty('phone')
        expect(stage).toBe('off')
        stage = 'qr'
      } else if (body.action === 'pair-code') {
        expect(body.phone).toBe('963999123456')
        expect(stage).toBe('off')
        stage = 'pending'
      } else if (body.action === 'sync') {
        expect(stage).toBe('linked')
        stage = 'syncing'
        return route.fulfill({ json: { phase: 'pending', owner: true, generation: 1 } })
      } else {
        expect(body.action).toBe('status')
        if (stage === 'syncing') {
          interrupted++
          if (interrupted === 1) return route.abort('failed')
          if (interrupted === 2 && ar) return route.fulfill({ status: 429 })
          stage = 'ready'
        }
      }
      if (stage !== 'ready')
        return route.fulfill({
          json: {
            phase: stage === 'linked' ? 'ready' : stage === 'qr' ? 'pending' : stage,
            owner: true,
            generation: 0,
            pairCode: stage === 'pending' ? 'TEST1234' : null,
            qr:
              stage === 'qr'
                ? 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQ1sAAAAASUVORK5CYII='
                : null,
          },
        })
      return route.fulfill({
        json: {
          phase: 'ready',
          generation: 1,
          owner: true,
          fresh: true,
          mapping: { two: 'all' },
          snapshot: {
            groups: [
              {
                id: 'one',
                name: 'Community',
                phones: ['+963999444444'],
                hidden: 1,
                code: 'syntheticExample',
              },
              { id: 'two', name: 'Second group', phones: [], hidden: 0, code: 'syntheticSecond' },
            ],
          },
        },
      })
    })
    await page.goto('/?page=app&view=settings&settingsSection=hub&course=' + courseId)
    await page
      .getByRole('link', { name: ar ? 'ربط الهاتف' : 'Phone connection', exact: true })
      .click()
    const screen = page.locator('.wa-flow')
    await expect(page).toHaveURL(/courseView=whatsapp/)
    await screen
      .getByRole('button', { name: ar ? 'إعادة ضبط الربط والمحاولة مجدداً' : 'Reset and try again' })
      .click()
    await expect(screen.getByRole('textbox')).toBeVisible()
    await info.attach('phone-setup', { body: await page.screenshot(), contentType: 'image/png' })
    await screen.getByRole('button', { name: ar ? 'رمز QR' : 'QR code', exact: true }).click()
    await screen.getByRole('button', { name: ar ? 'عرض رمز QR' : 'Show QR code' }).click()
    await expect(
      screen.getByRole('img', { name: ar ? 'رمز الربط' : 'Pairing QR code' }),
    ).toBeVisible()
    page.once('dialog', (dialog) => void dialog.accept())
    await screen
      .getByRole('button', {
        name: ar ? 'إلغاء الطلب وفصل الهاتف' : 'Cancel request and disconnect',
      })
      .click()
    await expect(
      screen.getByRole('img', { name: ar ? 'رمز الربط' : 'Pairing QR code' }),
    ).toHaveCount(0)
    await screen
      .getByRole('button', { name: ar ? 'رقم الهاتف' : 'Phone number', exact: true })
      .click()
    if ((page.viewportSize()?.height ?? 0) > 640)
      await expect(
        screen.getByRole('button', { name: ar ? 'طلب رمز الربط' : 'Get pairing code' }),
      ).toBeInViewport({ ratio: 1 })
    await screen.getByRole('textbox').fill('٠٩٩٩١٢٣٤٥٦')
    await screen.getByText(ar ? 'طلب رمز الربط' : 'Get pairing code').click()
    await expect(screen.getByText('TEST–1234')).toBeVisible()
    expect(await screen.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    stage = 'linked'
    await page.goto('/?page=app&view=settings&settingsSection=hub&course=' + courseId)
    const category = page
      .locator('.settings-hub-category')
      .filter({ hasText: ar ? 'واتساب' : 'WhatsApp' })
    await expect(category.getByRole('link')).toHaveCount(4)
    await category.getByRole('link', { name: ar ? 'مقارنة العضوية' : 'Compare membership' }).click()
    await expect(page).toHaveURL(/courseView=whatsapp-diff/)
    const refreshLabel = ar ? 'تحديث العضوية' : 'Refresh membership'
    const refresh = screen.getByRole('button', { name: refreshLabel })
    await expectIconOnlyAction(refresh, refreshLabel, 'refresh-cw')
    await refresh.click()
    if (ar) {
      const retry = screen.getByRole('button', { name: 'إعادة التحقق من الحالة' })
      await expect(retry).toBeVisible({ timeout: 10000 })
      await expectIconOnlyAction(retry, 'إعادة التحقق من الحالة', 'refresh-cw')
      await expect(screen.locator('.wa-wait')).toHaveCount(0)
      await retry.click()
    }
    await expect(screen.getByText('+963 999 444 444', { exact: true })).toBeVisible({
      timeout: 10000,
    })
    await expect(screen.getByRole('alert')).toHaveCount(0)
    await expect(screen.getByRole('link', { name: '+963 999 444 444' })).toHaveAttribute(
      'href',
      'tel:+963999444444',
    )
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    const copyLabel = ar ? 'نسخ الرقم +963999444444' : 'Copy number +963999444444'
    const copy = screen.getByRole('button', { name: copyLabel })
    await expectIconOnlyAction(copy, copyLabel, 'copy')
    await info.attach('phone-row', {
      body: await copy.locator('xpath=ancestor::section[1]').screenshot(),
      contentType: 'image/png',
    })
    await copy.click()
    await expect(screen.getByText(ar ? 'تم النسخ' : 'Copied', { exact: true })).toBeAttached()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('+963999444444')
    expect(interrupted).toBe(ar ? 3 : 2)
    const assignLabel = ar ? 'ربط بطالب +963999444444' : 'Assign to student +963999444444'
    const assign = screen.getByRole('button', { name: assignLabel })
    await expectIconOnlyAction(assign, assignLabel, 'user-round-plus')
    await assign.click()
    const form = screen.getByRole('group', { name: ar ? 'ربط بطالب' : 'Assign to student' })
    await form.getByRole('searchbox').fill('Omar')
    await form.getByRole('button', { name: /Omar/ }).click()
    await expect(form.locator('option[value="whatsapp"]')).toHaveCount(0)
    await form.getByRole('combobox').selectOption('fatherPhone')
    expect(await screen.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    const save = form.getByRole('button', { name: ar ? 'حفظ الرقم' : 'Save number' })
    await save.scrollIntoViewIfNeeded()
    await info.attach('assign-contact', { body: await page.screenshot(), contentType: 'image/png' })
    await save.click()
    await expect(form.getByRole('alert')).toBeVisible()
    await expect(save).toBeDisabled()
    await form.getByRole('combobox').selectOption('fatherPhone')
    await save.click()
    await expect(screen.getByText('+963 999 444 444', { exact: true })).toHaveCount(0)
    await expect(screen.getByRole('progressbar')).toHaveAttribute('value', '1')
    await screen.getByRole('button', { name: ar ? 'مجموعات المجتمع' : 'Community groups' }).click()
    await expect(screen.getByText('+963 999 444 444', { exact: true })).toHaveCount(0)
    await expect(screen.getByRole('combobox')).toHaveCount(2)
    await page.goBack()
    await category.getByRole('link', { name: ar ? 'مجموعات المجتمع' : 'Community groups' }).click()
    await expect(page).toHaveURL(/courseView=whatsapp-groups/)
    await expect(screen.getByRole('combobox')).toHaveCount(2)
    await page.goBack()
    await category.getByRole('link', { name: ar ? 'دعوات المجموعات' : 'Group invitations' }).click()
    await expect(page).toHaveURL(/courseView=whatsapp-invites/)
    const invitationLabel = ar ? 'نسخ الدعوة' : 'Copy invitation'
    const invitation = screen.getByRole('button', { name: invitationLabel }).first()
    await expectIconOnlyAction(invitation, invitationLabel, 'copy')
    await invitation.click()
    await expect(screen.getByRole('status')).toContainText(
      ar ? 'تم نسخ الدعوة' : 'Invitation copied',
    )
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
      'https://chat.whatsapp.com/syntheticExample',
    )
    await page.goto('/?page=app&view=courses&courseView=students&course=' + courseId)
    await page.getByRole('button', { name: ar ? 'واتساب' : 'WhatsApp', exact: true }).click()
    await expect(screen.getByText('TEST–1234')).toHaveCount(0)
    await expect(screen.getByRole('progressbar')).toHaveAttribute('value', '1')
    await expect(screen.getByText('+963 999 444 444', { exact: true })).toHaveCount(0)
    await screen.getByRole('combobox').first().selectOption('two')
    await info.attach('membership', { body: await page.screenshot(), contentType: 'image/png' })
    await screen.getByRole('button', { name: ar ? 'دعوات المجموعات' : 'Group invitations' }).click()
    await expect(page).toHaveURL(/courseView=whatsapp-invites/)
    await expect(screen.getByRole('combobox').first()).toHaveValue('two')
    await expect(
      screen.getByRole('button', { name: ar ? 'نسخ الدعوة' : 'Copy invitation' }).first(),
    ).toBeVisible()
    expect(await screen.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    if (info.project.name === 'mobile') {
      await page.setViewportSize({ width: 320, height: 800 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        320,
      )
    }
    await page.goBack()
    await expect(screen).toHaveCount(0)
  })
}

test('WhatsApp maps a subgroup and enrolls an outside contact with Google opt-in', async ({
  page,
}) => {
  const [student] = await mockSyntheticNotebook(page)
  const outsideStudentId = '51000000-0000-4000-8000-000000000001'
  const teacherId = '52000000-0000-4000-8000-000000000001'
  const account = 'contacts@example.test'
  const number = '+963999222222'
  const calls: string[] = []
  let roster = 'all'
  let hasInvites = false
  await page.route('**/api/admin', (route) =>
    route.fulfill({
      json: {
        accounts: [],
        teachers: [{ teacherId, name: 'Course teacher', active: true }],
        students: [
          {
            ...student,
            firstName: student.name,
            lastName: '',
            teacherId: null,
            whatsapp: '0999111111',
          },
        ],
      },
    }),
  )
  await page.route('**/api/admin/whatsapp', async (route) => {
    const body = route.request().postDataJSON()
    expect(body.courseId).toBe(courseId)
    switch (body.action) {
      case 'directory':
        return route.fulfill({
          json: {
            account,
            groups: [{ id: teacherId, name: 'Course teacher' }],
            students: [
              {
                studentId: outsideStudentId,
                name: 'Outside student',
                fatherName: null,
                birthYear: null,
                groupName: '',
                whatsapp: null,
                enrolled: false,
                enrollmentId: null,
                groupId: null,
              },
            ],
          },
        })
      case 'map':
        expect(body).toMatchObject({ group: 'two', generation: 1 })
        roster = body.roster
        break
      case 'invite':
        expect(body).toMatchObject({ group: 'two', generation: 1 })
        hasInvites = true
        break
      default:
        expect(body.action).toBe('status')
    }
    return route.fulfill({
      json: {
        phase: 'ready',
        generation: 1,
        owner: true,
        fresh: true,
        mapping: { two: roster },
        snapshot: {
          groups: [
            { id: 'one', name: 'Community', phones: [number], hidden: 0 },
            {
              id: 'two',
              name: 'Second group',
              phones: [],
              hidden: 0,
              code: hasInvites ? 'syntheticSecond' : undefined,
            },
          ],
        },
      },
    })
  })
  await page.route('**/api/admin/whatsapp/contact', (route) => {
    expect(route.request().postDataJSON()).toEqual({
      courseId,
      studentId: outsideStudentId,
      field: 'whatsapp',
      phone: number,
    })
    calls.push('save')
    return route.fulfill({ json: { saved: true } })
  })
  await page.route('**/api/admin/enrollments/membership', (route) => {
    expect(route.request().postDataJSON()).toEqual({
      id: expect.any(String),
      courseId,
      studentId: outsideStudentId,
      active: true,
      teacherId,
    })
    calls.push('enroll')
    return route.fulfill({ json: { saved: true } })
  })
  await page.route('**/api/admin/google-contact', (route) => {
    expect(route.request().postDataJSON()).toEqual({
      studentId: outsideStudentId,
      phone: number,
      account,
    })
    calls.push('google')
    return route.fulfill({ json: { saved: true } })
  })

  await page.goto('/?page=app&view=courses&courseView=whatsapp-diff&course=' + courseId)
  const screen = page.locator('.wa-flow')
  const group = screen.getByRole('combobox', { name: 'WhatsApp group' })
  const compare = screen.getByRole('combobox', { name: 'Compare with' })
  await expect(compare).toBeDisabled()
  await group.selectOption('two')
  await compare.selectOption(teacherId)
  await expect(compare).toHaveValue(teacherId)
  expect(roster).toBe(teacherId)
  await screen.getByRole('button', { name: 'Group invitations', exact: true }).click()
  await screen.getByRole('button', { name: 'Fetch current invite link' }).click()
  await expect.poll(() => hasInvites).toBe(true)

  await screen.getByRole('button', { name: 'Compare membership', exact: true }).click()
  await group.selectOption('one')
  await screen.getByRole('button', { name: 'Assign to student ' + number }).click()
  const form = screen.getByRole('group', { name: 'Assign to student' })
  await form.getByRole('searchbox').fill('Outside')
  await form.getByRole('button', { name: 'Outside student', exact: true }).click()
  await form.getByRole('combobox', { name: 'Course group' }).selectOption(teacherId)
  await form.getByRole('combobox', { name: 'Save number as' }).selectOption('whatsapp')
  await expect(
    form.getByText('The primary WhatsApp number can affect the student’s sign-in.'),
  ).toBeVisible()
  const google = form.getByRole('checkbox', { name: /Create Google contact/ })
  await expect(google).not.toBeChecked()
  await google.check()
  await form.getByRole('button', { name: 'Save and enroll' }).click()
  await expect(screen.getByText(/Google contact created/)).toBeVisible()
  expect(calls).toEqual(['save', 'enroll', 'google'])
})
