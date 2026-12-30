import { expect, test, type Page } from '@playwright/test'
import { expectIconOnlyAction } from './recordActions'
import { courseId as fixtureCourse, mockSyntheticNotebook } from './syntheticNotebook'

async function mockWhatsAppNotebook(
  page: Page,
  language: 'en' | 'ar',
  role: 'administrator' | 'teacher' = 'teacher',
) {
  const peerName = language === 'ar' ? 'أحمد طالب' : 'Sample Learner'
  await page.addInitScript(
    (value) => localStorage.setItem('halaqa-language-preference', value),
    language,
  )
  const [student] = await mockSyntheticNotebook(page, {
    names: [peerName],
    role,
    sessionDate: '2026-10-15',
  })
  await page.route(/\/api\/messages\/(direct\/)?rooms$/, (route) =>
    route.fulfill({ json: { rooms: [] } }),
  )
  await page.route('**/api/messages/push', (route) => route.fulfill({ json: { publicKey: null } }))
  await page.route('**/api/assistant/chats', (route) => route.fulfill({ json: { chats: [] } }))
  return { learner: { peerId: student.studentId, peerName } }
}

test.use({ trace: 'off' })
test.beforeEach(async ({ page }, { project }) => {
  if (project.name === 'mobile') await page.setViewportSize({ width: 320, height: 844 })
})
for (const lang of ['en', 'ar'] as const) {
  test('Dashboard and student shortcuts return to their source ' + lang, async ({ page }) => {
    const ar = lang === 'ar'
    const { learner } = await mockWhatsAppNotebook(page, lang)
    const calls: { action: string; course: string; day: string }[] = []
    await page.route('**/api/messages/whatsapp', (route) => {
      calls.push(route.request().postDataJSON())
      return route.fulfill({
        json: {
          course: fixtureCourse,
          courses: [{ id: fixtureCourse, name: 'Synthetic course' }],
          activity: [],
          absent: [learner.peerId],
          people: [
            {
              studentId: learner.peerId,
              name: learner.peerName,
              roster: '',
              groupId: null,
              groupName: '',
              contacts: [],
            },
          ],
        },
      })
    })
    async function openWhatsApp(label: string) {
      const shortcut = page.getByRole('button', { name: label, exact: true })
      await expect(shortcut).toHaveAttribute('title', label)
      await expect(shortcut).toHaveText('')
      await expect(shortcut.locator('svg.whatsapp-icon')).toBeVisible()
      const box = await shortcut.boundingBox()
      expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(44)
      await shortcut.click()
    }
    async function back() {
      const label = ar ? 'رجوع' : 'Back'
      const button = page.getByRole('button', { name: label, exact: true })
      await expectIconOnlyAction(button, label, 'arrow-left')
      await expect(button.locator('svg')).toHaveCSS(
        'transform',
        ar ? 'matrix(-1, 0, 0, 1, 0, 0)' : 'none',
      )
      await button.click()
    }
    const dashboard = '/?page=app&course=' + fixtureCourse + '&date=2026-10-15'
    await page.goto(dashboard)
    await openWhatsApp(ar ? 'مراجعة الغياب عبر واتساب' : 'Review absences in WhatsApp')
    await expect(
      page.getByRole('heading', { name: ar ? 'مراجعة الغياب' : 'Review absences' }),
    ).toBeVisible()
    expect(calls.at(-1)).toEqual({ action: 'list', course: fixtureCourse, day: '2026-10-15' })
    await back()
    await expect(page.locator('.dashboard-actions')).toBeVisible()
    await expect(page).toHaveURL(/date=2026-10-15/)

    await page.goto('/?page=app&view=student&student=' + learner.peerId)
    const meta = page.locator('.student-detail-meta')
    await expect(meta.locator('.copy-view-link')).toHaveCSS('position', 'static')
    const title = ar ? 'رسالة متابعة' : 'Follow-up message'
    const followUp = page.getByRole('button', { name: new RegExp(title) })
    await expect(meta.getByText(title)).toHaveCount(0)
    await expect(followUp).toContainText(ar ? 'واتساب' : 'WhatsApp')
    await followUp.locator('svg').last().click()
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible()
    await expect(page.locator('.outreach')).toContainText(learner.peerName)
    await back()
    await expect(
      page.getByRole('heading', { name: ar ? 'معلومات الطالب' : 'Student information' }),
    ).toBeVisible()
  })

  test('Edit a private follow-up before confirming permission ' + lang, async ({ page }, info) => {
    const ar = lang === 'ar'
    const { learner } = await mockWhatsAppNotebook(page, lang, 'administrator')
    const contact = {
      field: 'primary',
      phone: '+12025550123',
      language: lang,
      shared: false,
      blocked: false,
      revision: fixtureCourse,
      purposes: [] as string[],
    }
    const draft = ar ? 'رسالة اختبار خاصة' : 'Private test draft'
    const writes: unknown[] = []
    await page.route('**/api/messages/whatsapp', (route) => {
      const input = route.request().postDataJSON()
      if (input.action === 'list')
        return route.fulfill({
          json: {
            course: fixtureCourse,
            courses: [{ id: fixtureCourse, name: 'Synthetic course' }],
            activity: [],
            absent: [],
            people: [
              {
                studentId: learner.peerId,
                name: learner.peerName,
                roster: '',
                groupId: null,
                groupName: '',
                contacts: [contact],
              },
            ],
          },
        })
      writes.push(input)
      if (input.action === 'verify') {
        contact.purposes = input.purposes
        contact.revision = '00000000-0000-4000-8000-000000000033'
      }
      return route.fulfill({ json: { link: null } })
    })
    await page.goto('/?page=app&view=student&student=' + learner.peerId)
    const card = page.getByRole('button', { name: ar ? /رسالة متابعة/ : /Follow-up message/ })
    await expect(card).toBeVisible()
    const overview = page.locator('.student-details-overview')
    const bounds = await card.boundingBox()
    expect(bounds?.width).toBe((await overview.boundingBox())?.width)
    await info.attach('profile', {
      body: await page.screenshot({ scale: 'css' }),
      contentType: 'image/png',
    })
    await card.click()
    const ui = page.locator('.outreach')
    const editor = ui.locator('textarea')
    await expect(editor).toBeEditable()
    const switches = ui.getByRole('switch')
    await expect(switches).toHaveCount(5)
    await expect(switches.first()).toHaveCSS('appearance', 'none')
    const pill = await switches.first().boundingBox()
    expect(pill!.width).toBeGreaterThan(pill!.height * 1.5)
    expect(await editor.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThan(
      await switches.first().evaluate((el) => el.getBoundingClientRect().top),
    )
    await expect(ui.getByRole('checkbox')).toHaveCount(0)
    await info.attach('draft-first', {
      body: await page.screenshot({ fullPage: true, scale: 'css' }),
      contentType: 'image/png',
    })
    await editor.fill(draft)
    const languages = ui.getByRole('group', { name: ar ? 'لغة الرسالة' : 'Message language' })
    await languages.getByRole('button', { name: ar ? 'English' : 'العربية' }).click()
    await expect(editor).toHaveAttribute('dir', ar ? 'ltr' : 'rtl')
    await languages.getByRole('button', { name: ar ? 'العربية' : 'English' }).click()
    await expect(editor).toHaveValue(draft)
    const copy = ui.getByRole('button', {
      name: ar ? 'نسخ الرسالة للإرسال' : 'Copy message to send',
    })
    await expect(copy).toBeDisabled()
    const save = ui.getByRole('button', { name: ar ? 'حفظ الموافقة' : 'Save permission' })
    await ui.locator('select[name="source"]').selectOption('phone')
    await ui.getByRole('switch', { name: ar ? /اطمئنان/ : /Check-in/ }).click()
    await expect(save).toBeDisabled()
    await switches.last().click()
    expect(writes).toEqual([])
    await save.click()
    await expect(copy).toBeEnabled()
    await expect(editor).toHaveValue(draft)
    expect(writes).toEqual([
      expect.objectContaining({ action: 'verify', source: 'phone', purposes: ['general'] }),
    ])
    expect(JSON.stringify(writes)).not.toContain(draft)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.evaluate(() => localStorage.setItem('halaqa-theme', 'dark'))
    await page.reload()
    await expect(copy).toBeEnabled()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await info.attach('verified-dark', {
      body: await page.screenshot({ fullPage: true, scale: 'css' }),
      contentType: 'image/png',
    })
  })

  test(
    'Switch courses inside WhatsApp Community ' + lang,
    { tag: ['@landscape', '@offline'] },
    async ({ page, context }) => {
      const ar = lang === 'ar'
      await mockWhatsAppNotebook(page, lang, 'administrator')
      const first = '00000000-0000-4000-8000-000000000033'
      const linked = '00000000-0000-4000-8000-000000000034'
      await page.route('**/api/messages/whatsapp', (route) =>
        route.fulfill({
          json: {
            course: route.request().postDataJSON().course === linked ? linked : first,
            courses: [
              { id: first, name: 'Winter' },
              { id: linked, name: 'Summer' },
            ],
            people: [],
            activity: [],
            absent: [],
          },
        }),
      )
      await page.route('**/api/admin/whatsapp', (route) =>
        route.fulfill({
          json:
            route.request().postDataJSON().courseId === linked
              ? { phase: 'ready', snapshot: { groups: [] } }
              : { phase: 'other' },
        }),
      )
      await page.goto('/?page=app&view=messages&messageView=whatsapp')
      const ui = page.locator('.outreach')
      await ui.getByText(ar ? 'المجتمع' : 'Community', { exact: true }).click()
      await expect(
        ui.getByText(ar ? /اختر الدورة المرتبطة/ : /Choose the course linked/),
      ).toBeVisible()
      await ui.getByRole('combobox', { name: ar ? 'الدورة' : 'Course' }).selectOption(linked)
      await expect(ui.locator('.wa-nav')).toBeVisible()
      await expect(page).toHaveURL(new RegExp('waCourse=' + linked))
      await context.setOffline(true)
      await expect(ui).toHaveCount(0)
    },
  )
  test(
    'Link a WhatsApp number from Messages ' + lang,
    { tag: ['@landscape', '@offline'] },
    async ({ page, context }, info) => {
      const ar = lang === 'ar'
      const { learner } = await mockWhatsAppNotebook(page, lang, 'administrator')
      const course = '00000000-0000-4000-8000-000000000033'
      const phone = '+12025550129'
      const second = '+12025550128'
      const newcomer = '00000000-0000-4000-8000-000000000044'
      const group = '00000000-0000-4000-8000-000000000055'
      const writes: string[] = []
      let saved = false
      for (const path of ['admin/enrollments/membership', 'admin/google-contact']) {
        await page.route('**/api/' + path, (route) => {
          const body = route.request().postDataJSON()
          if (path === 'admin/google-contact')
            expect(body).toEqual({
              studentId: newcomer,
              phone: second,
              account: 'office@example.org',
            })
          else
            expect(body).toMatchObject({
              courseId: course,
              studentId: newcomer,
              teacherId: group,
              active: true,
            })
          writes.push(path)
          return route.fulfill({ json: { saved: true } })
        })
      }
      await page.route('**/api/messages/whatsapp', (route) =>
        route.fulfill({
          json: {
            course,
            courses: [{ id: course, name: 'Winter' }],
            activity: [],
            absent: [],
            people: [
              {
                studentId: learner.peerId,
                name: learner.peerName,
                roster: 'Al Fajr',
                groupId: null,
                groupName: '',
                contacts: saved
                  ? [
                      {
                        field: 'primary',
                        phone,
                        language: lang,
                        shared: false,
                        blocked: false,
                        revision: course,
                        purposes: [],
                      },
                    ]
                  : [],
              },
            ],
          },
        }),
      )
      await page.route('**/api/admin/whatsapp', (route) =>
        route.fulfill({
          json: {
            account: 'office@example.org',
            students: [
              {
                studentId: newcomer,
                name: ar ? 'أحمد جديد' : 'Sample New Student',
                fatherName: null,
                birthYear: null,
                groupName: 'Morning',
                whatsapp: null,
                enrollmentId: null,
                enrolled: false,
                groupId: null,
              },
            ],
            groups: [{ id: group, name: 'Evening' }],
            phase: 'ready',
            owner: true,
            fresh: false,
            snapshot: {
              groups: [{ id: 'one', name: 'Community', phones: [phone, second], hidden: 0 }],
            },
          },
        }),
      )
      await page.route('**/api/admin/whatsapp/contact', (route) => {
        const { studentId } = route.request().postDataJSON()
        expect([learner.peerId, newcomer]).toContain(studentId)
        expect(route.request().postDataJSON()).toEqual({
          courseId: course,
          studentId,
          field: 'whatsapp',
          phone: studentId === learner.peerId ? phone : second,
        })
        if (studentId === learner.peerId) saved = true
        return route.fulfill({ json: { saved: true } })
      })
      await page.goto('/?page=app&view=messages&messageView=whatsapp')
      const ui = page.locator('.outreach')
      await ui.getByText(ar ? 'المجتمع' : 'Community', { exact: true }).click()
      const assign = ui.getByRole('button', {
        name: (ar ? 'ربط بطالب ' : 'Assign to student ') + phone,
      })
      await expect(assign).toBeVisible()
      const lists = ui.locator('.wa-lists')
      const width = await page.locator('.messages-main').evaluate((el) => {
        const style = getComputedStyle(el)
        return el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      })
      expect(await lists.evaluate((el) => el.clientWidth)).toBeGreaterThan(width * 0.9)
      expect(await ui.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      await info.attach('comparison', { body: await page.screenshot(), contentType: 'image/png' })
      await assign.click()
      await ui.getByRole('button', { name: ar ? 'إلغاء' : 'Cancel', exact: true }).click()
      expect(saved).toBe(false)
      await assign.click()
      await ui.getByRole('button', { name: new RegExp(learner.peerName) }).click()
      await ui.getByRole('group').getByRole('combobox').selectOption('whatsapp')
      await ui.getByRole('button', { name: ar ? 'حفظ الرقم' : 'Save number' }).click()
      await expect(ui.getByRole('progressbar')).toHaveAttribute('value', '1')
      const root = page.locator('html')
      const original = await root.getAttribute('data-theme')
      for (const theme of ['light', 'dark']) {
        await root.evaluate((el, theme) => el.setAttribute('data-theme', theme), theme)
        expect(await ui.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
        await info.attach(`comparison-${theme}`, {
          body: await ui.screenshot({ scale: 'css' }),
          contentType: 'image/png',
        })
      }
      await root.evaluate((el, theme) => {
        if (theme) el.setAttribute('data-theme', theme)
        else el.removeAttribute('data-theme')
      }, original)
      await expect(assign).toHaveCount(0)
      expect(writes).toEqual([])
      const add = ui.getByRole('button', {
        name: (ar ? 'ربط بطالب ' : 'Assign to student ') + second,
      })
      await add.click()
      const picker = ui.locator('.wa-assign')
      await expect(
        picker.getByRole('region', { name: ar ? 'المسجلون' : 'Enrolled', exact: true }),
      ).toBeVisible()
      await picker.getByRole('searchbox').fill(ar ? 'احمد' : 'Sample')
      await expect(picker.getByRole('region')).toHaveCount(2)
      await expect(picker.getByRole('region').first()).toContainText(learner.peerName)
      expect(await picker.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      await info.attach('student-search', {
        body: await picker.screenshot(),
        contentType: 'image/png',
      })
      await picker.getByRole('searchbox').fill(ar ? 'جديد' : 'New Student')
      await expect(picker.getByRole('region')).toHaveCount(1)
      await expect(
        picker.getByRole('region', { name: ar ? 'غير المسجلين' : 'Not enrolled' }),
      ).toBeVisible()
      await ui.getByRole('button', { name: ar ? /أحمد جديد/ : /New Student/ }).click()
      await ui
        .getByRole('combobox', { name: ar ? 'مجموعة الدورة' : 'Course group', exact: true })
        .selectOption(group)
      await ui
        .getByRole('combobox', { name: ar ? 'حفظ الرقم بصفة' : 'Save number as' })
        .selectOption('whatsapp')
      await ui.getByRole('checkbox', { name: /Google/ }).check()
      await ui.getByRole('button', { name: ar ? 'حفظ وتسجيل' : 'Save and enroll' }).click()
      await expect(ui.getByText(/Google contact created|تم إنشاء جهة اتصال Google/)).toBeVisible()
      expect(writes).toEqual(['admin/enrollments/membership', 'admin/google-contact'])
      await ui
        .getByRole('button', { name: (ar ? 'ربط بطالب ' : 'Assign to student ') + second })
        .click()
      await ui.getByRole('button', { name: new RegExp(learner.peerName) }).click()
      await ui.getByRole('group').getByRole('combobox').selectOption('fatherPhone')
      await context.setOffline(true)
      await expect(ui).toHaveCount(0)
    },
  )
  test(
    'WhatsApp reviewed organization batch ' + lang,
    { tag: ['@landscape', '@offline'] },
    async ({ page, context }) => {
      const ar = lang === 'ar'
      const { learner } = await mockWhatsAppNotebook(page, lang, 'administrator')
      const course = '00000000-0000-4000-8000-000000000033'
      const messages: unknown[] = []
      await page.route('**/api/messages/whatsapp', (route) =>
        route.fulfill({
          json: {
            managed: true,
            course,
            courses: [{ id: course, name: 'Winter' }],
            activity: [],
            absent: [],
            people: [],
          },
        }),
      )
      await page.route('**/api/messages/organization', (route) => {
        const input = route.request().postDataJSON()
        if (input.action === 'queue') {
          expect(input.recipients).toEqual([learner.peerId])
          messages.push({
            id: course,
            phone: '+12025550129',
            body: 'Test',
            batch: input.batch,
            at: new Date().toISOString(),
            due: new Date().toISOString(),
            unread: false,
            closed: false,
            mine: true,
            state: 'queued',
          })
        }
        if (input.action === 'cancel') messages.pop()
        return route.fulfill({
          json: {
            messages,
            sender: 'Test',
            enabled: true,
            cap: 5000,
            templates: [{ name: 'reminder', language: lang, body: 'Test', cost_micros: 500 }],
            contacts: [
              {
                name: learner.peerName,
                language: lang,
                phone: '+12025550129',
                revision: learner.peerId,
                announce: true,
              },
            ],
          },
        })
      })
      await page.goto('/?page=app&view=messages&messageView=whatsapp')
      const ui = page.locator('.outreach')
      await ui.getByText(ar ? 'محادثات المؤسسة' : 'Organization conversations').click()
      await ui.getByText(ar ? 'جدولة قالب معتمد' : 'Schedule an approved template').click()
      await ui
        .getByLabel(ar ? 'القالب' : 'Template', { exact: true })
        .selectOption('reminder-' + lang)
      const submit = ui.getByRole('button', { name: ar ? /جدولة الرسائل/ : /Schedule messages/ })
      await expect(submit).toBeDisabled()
      await ui.getByRole('checkbox').check()
      page.once('dialog', (d) => d.accept())
      await submit.click()
      const cancel = ui.getByRole('button', { name: ar ? /إلغاء المتبقي/ : /Cancel remaining/ })
      await cancel.click()
      await expect(cancel).toHaveCount(0)
      expect(messages).toHaveLength(0)
      await context.setOffline(true)
      await expect(ui).toHaveCount(0)
    },
  )
  test(
    'WhatsApp handoff and outcome ' + lang,
    { tag: ['@landscape', '@offline'] },
    async ({ page, context }, info) => {
      const ar = lang === 'ar'
      const { learner } = await mockWhatsAppNotebook(page, lang)
      const course = '00000000-0000-4000-8000-000000000033'
      const actions: unknown[] = []
      await page.route('**/api/messages/whatsapp', (route) => {
        const input = route.request().postDataJSON()
        if (input.action === 'list')
          return route.fulfill({
            json: {
              course,
              courses: [{ id: course, name: 'Winter' }],
              activity: actions,
              absent: [learner.peerId],
              people: [
                {
                  studentId: learner.peerId,
                  name: learner.peerName,
                  roster: 'Al Fajr',
                  groupId: null,
                  groupName: '',
                  contacts: [
                    {
                      field: 'mother',
                      phone: '+12025550123',
                      language: lang,
                      shared: false,
                      blocked: false,
                      revision: course,
                      purposes: ['absence'],
                    },
                  ],
                },
              ],
            },
          })
        expect(input).not.toHaveProperty('body')
        actions.unshift({
          id: input.id,
          student: input.student,
          action: input.action,
          topic: input.topic,
          owner: 'Test',
          at: new Date().toISOString(),
          field: input.field,
          due: null,
          mine: true,
        })
        return route.fulfill({ json: { link: null } })
      })
      await page.goto('/?page=app&view=messages')
      await page.getByRole('button', { name: ar ? 'واتساب' : 'WhatsApp', exact: true }).click()
      const ui = page.locator('.outreach')
      await expect(ui).toBeVisible()
      const newLabel = ar ? 'رسالة جديدة' : 'New message'
      await expectIconOnlyAction(
        ui.getByRole('button', { name: newLabel }),
        newLabel,
        'message-square-plus',
      )
      const refreshLabel = ar ? 'تحديث' : 'Refresh'
      await expectIconOnlyAction(
        ui.getByRole('button', { name: refreshLabel }),
        refreshLabel,
        'refresh-cw',
      )
      await expect(ui.getByText(ar ? 'المجتمع' : 'Community', { exact: true })).toHaveCount(0)
      await ui.getByText(ar ? 'مراجعة الغياب' : 'Review absences', { exact: true }).click()
      await ui.getByText(learner.peerName, { exact: true }).click()
      await expect(ui.locator('textarea')).toContainText(learner.peerName)
      await info.attach('recipient', {
        body: await page.screenshot({ scale: 'css' }),
        contentType: 'image/png',
      })
      await ui.getByText(ar ? 'نسخ الرسالة للإرسال' : 'Copy message to send').click()
      await expect(ui.getByRole('link')).toHaveAttribute('href', 'https://wa.me/12025550123')
      expect(actions).toHaveLength(1)
      await ui.getByText(ar ? 'أرسلت الرسالة' : 'I sent it', { exact: true }).click()
      await expect(ui.getByRole('link')).toHaveCount(0)
      expect(actions).toHaveLength(2)
      expect(page.url()).not.toContain('12025550123')
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
      await context.setOffline(true)
      await expect(ui).toHaveCount(0)
    },
  )
}
