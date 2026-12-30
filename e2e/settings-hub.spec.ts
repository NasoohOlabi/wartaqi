import { expect, test, type Locator } from '@playwright/test'
import { expectMobileBack } from './headerLayout'
import { clickAccountAction } from './profileActions'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

const eveningId = '40000000-0000-4000-8000-000000000002'
const adminId = '10000000-0000-4000-8000-000000000001'
const hub = '/?page=app&view=settings&settingsSection=hub'

for (const language of ['en', 'ar'] as const) {
  test(`Settings searches and opens the selected course and creation forms in ${language}`, async ({
    page,
  }, info) => {
    const mobile = info.project.name === 'mobile'
    const t = (en: string, ar: string) => (language === 'ar' ? ar : en)
    const morning = t('Morning recitation', 'دورة التلاوة الصباحية')
    const evening = t('Evening recitation', 'دورة التلاوة المسائية')
    await mockSyntheticNotebook(page, {
      userId: adminId,
      courses: [
        { id: courseId, name: morning, open: true },
        { id: eveningId, name: evening, open: true },
        { id: crypto.randomUUID(), name: t('Last term', 'الفصل الماضي'), open: false },
      ],
    })
    await page.addInitScript(
      (locale) => localStorage.setItem('halaqa-language-preference', locale),
      language,
    )
    const writes: string[] = []
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname
      if (request.method() === 'POST' && path.startsWith('/api/admin/')) writes.push(path)
    })
    const main = page.getByRole('main')
    const nav = page.getByRole('navigation', { name: t('Main navigation', 'التنقل الرئيسي') })
    const settingsName = t('Settings', 'الإعدادات')
    const settings = nav.getByRole('button', { name: settingsName, exact: true })
    const search = main.getByRole('searchbox', { name: t('Search settings', 'البحث في الإعدادات') })
    const clear = main.getByRole('button', { name: t('Clear search', 'مسح البحث') })
    const course = main.getByRole('combobox', { name: t('Select course', 'اختيار الدورة') })
    const backLabel = t('Back to settings', 'العودة إلى الإعدادات')
    const back = page.getByRole('button', { name: backLabel, exact: true })
    const link = (name: string) => main.getByRole('link', { name, exact: true })
    const groups = t('Manage groups', 'إدارة المجموعات')
    const createAccounts = t('Create accounts', 'إنشاء حسابات')
    const edit = t('Edit course', 'تعديل الدورة')
    const courseName = t('Course name', 'اسم الدورة')
    const activate = async (control: Locator) => {
      if (mobile) await control.tap()
      else await control.press('Enter')
    }
    const size = { width: mobile ? 320 : 1440, height: 844 }
    await page.setViewportSize(size)
    await page.goto(`/?page=app&course=${eveningId}&tab=roster&q=stale`)
    await activate(settings)
    await expect(settings).toHaveAttribute('aria-current', 'page')
    await expect(search).toHaveValue('')
    await expect(course).toHaveValue(eveningId)
    await expect(course.locator('option').last()).toContainText(t('closed', 'مغلقة'))
    await expect(main.getByRole('link')).toHaveCount(17)
    await expect(link(t('Compare membership', 'مقارنة العضوية'))).toHaveAttribute(
      'href',
      new RegExp(`course=${eveningId}`),
    )
    for (const control of [search, course, ...(await main.getByRole('link').all())]) {
      const box = await control.boundingBox()
      expect(Math.min(box?.height ?? 0, box?.width ?? 0)).toBeGreaterThanOrEqual(44)
      if (!mobile) await expect(control).toBeInViewport({ ratio: 1 })
    }
    const capture = async (theme: string) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
      await page.screenshot({
        path: `.artifacts/verification/settings-hub-${info.project.name}-${theme}-${language}.png`,
        scale: 'css',
        animations: 'disabled',
        fullPage: !mobile,
      })
    }
    await capture('light')
    await clickAccountAction(page, t('Dark', 'داكن'))
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await capture('dark')
    if (mobile) {
      await page.setViewportSize({ width: 800, height: 360 })
      await capture('landscape')
      await page.setViewportSize(size)
    }
    await search.fill('zzzzzzzz')
    await expect(main.getByRole('link')).toHaveCount(0)
    await expect(main.getByRole('status')).toBeVisible()
    await activate(clear)
    await expect(search).toBeFocused()
    await search.fill(t('Telegram', 'تيليغرام'))
    await expect(link(t('Telegram', 'تيليغرام'))).toBeVisible()
    await expect(link(groups)).toHaveCount(0)
    await search.fill(createAccounts)
    await expect(link(createAccounts)).toBeVisible()
    const term = t('gruops', 'المجموعات')
    await search.fill(term)
    await expect(link(groups)).toHaveAttribute('href', new RegExp(`course=${eveningId}`))
    await course.selectOption(courseId)
    await page.reload()
    await expect(search).toHaveValue(term)
    await expect(course).toHaveValue(courseId)
    await activate(link(groups))
    await expect(page).toHaveURL(
      (url) =>
        url.searchParams.get('courseView') === 'groups' &&
        url.searchParams.get('course') === courseId &&
        !url.searchParams.has('settingsSearch') &&
        !url.searchParams.has('q'),
    )
    await expect(main.getByRole('heading', { name: morning + ' — ' + groups })).toBeVisible()
    await expect(main.locator('summary[data-course-group="unassigned"]')).toContainText(
      t('Unassigned', 'غير معيّن'),
    )
    await page.reload()
    if (mobile) await expectMobileBack(page, backLabel)
    await activate(back)
    await expect(search).toHaveValue(term)
    await activate(clear)
    await course.selectOption(eveningId)
    for (const [label, view] of [
      [t('Manage students', 'إدارة الطلاب'), 'students'],
      [t('Grades', 'الدرجات'), 'grades'],
      [edit, 'edit'],
    ]) {
      await activate(link(label))
      await expect(page).toHaveURL(
        (url) =>
          url.searchParams.get('courseView') === view &&
          url.searchParams.get('course') === eveningId,
      )
      if (view === 'edit') {
        await expect(main.getByRole('textbox', { name: courseName, exact: true })).toHaveValue(
          evening,
        )
        await expect(
          main
            .getByRole('navigation', { name: t('Course sections', 'أقسام الدورة') })
            .getByRole('link', { name: courseName, exact: true }),
        ).toHaveAttribute('aria-current', 'page')
      } else {
        await expect(main.getByRole('heading', { name: evening + ' — ' + label })).toBeVisible()
      }
      await activate(back)
      await expect(course).toHaveValue(eveningId)
    }
    const createCourse = t('Create course', 'إنشاء دورة')
    for (const label of [t('Add student', 'إضافة طالب'), createAccounts, createCourse]) {
      await activate(link(label))
      await expect(main.getByRole('heading', { name: label, exact: true })).toBeVisible()
      await expect(
        main.getByLabel(label === createCourse ? courseName : t('First name', 'الاسم الأول')),
      ).toHaveValue('')
      await activate(back)
      await expect(course).toHaveValue(eveningId)
    }
    const teachers = t('Teachers', 'المعلمون')
    await activate(link(teachers))
    await expect(page).toHaveURL(/settingsSection=teachers/)
    await expect(main.getByRole('heading', { name: teachers, exact: true })).toBeVisible()
    await expect(settings).toHaveAttribute('aria-current', 'page')
    await activate(back)
    await expect(course).toHaveValue(eveningId)
    expect(await page.evaluate((id) => localStorage.getItem('halaqa-course:' + id), adminId)).toBe(
      JSON.stringify(courseId),
    )
    await activate(link(t('Courses', 'الدورات')))
    await activate(link(evening))
    await expect(
      main.getByRole('heading', { name: evening + ' — ' + t('Manage students', 'إدارة الطلاب') }),
    ).toBeVisible()
    await activate(page.getByRole('button', { name: t('All courses', 'كل الدورات'), exact: true }))
    await expect(link(evening)).toBeVisible()
    await activate(back)
    await expect(course).toHaveValue(eveningId)
    await nav.getByRole('button', { name: t('Dashboard', 'الرئيسية'), exact: true }).click()
    await expect(page.locator('.workspace-course-name')).toContainText(morning)
    await page.getByRole('button', { name: t('Profile', 'الملف الشخصي'), exact: true }).click()
    await page
      .locator('.profile-panel')
      .getByRole('button', { name: settingsName, exact: true })
      .click()
    await expect(search).toHaveValue('')
    expect(writes).toEqual([])
  })
}

test('Settings keeps the directory and creation links usable with no courses', async ({ page }) => {
  await mockSyntheticNotebook(page, { courses: [] })
  await page.goto(hub)
  const main = page.getByRole('main')
  await expect(main.getByText('No saved courses')).toBeVisible()
  await expect(main.getByRole('link', { name: 'Manage groups' })).toHaveCount(0)
  await expect(main.getByRole('link', { name: 'Accounts', exact: true })).toBeVisible()
  await expect(main.getByRole('link', { name: 'Teachers', exact: true })).toBeVisible()
  await main.getByRole('link', { name: 'Create course' }).click()
  await expect(main.getByLabel('Course name')).toHaveValue('')
  await page.goBack()
  await expect(main.getByText('No saved courses')).toBeVisible()
})
