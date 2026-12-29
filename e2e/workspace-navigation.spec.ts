import { expect, test } from '@playwright/test'
import { startDeploymentFixture } from './deploymentFixture'
import { expectIconOnlyAction } from './recordActions'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

const otherCourse = '40000000-0000-4000-8000-000000000002'
const accountId = '10000000-0000-4000-8000-000000000001'

for (const language of ['en', 'ar'] as const) {
  const ar = language === 'ar'
  const name = (english: string, arabic: string) => (ar ? arabic : english)

  test(`deep links and section switches follow their parents in ${language}`, async ({ page }) => {
    await mockSyntheticNotebook(page, {
      courses: [
        { id: courseId, name: 'Default course', open: true },
        { id: otherCourse, name: 'Linked course', open: true },
      ],
    })
    await page.addInitScript(
      (locale) => localStorage.setItem('halaqa-language-preference', locale),
      language,
    )
    await page.route('**/before-workspace', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<title>Previous site</title>' }),
    )
    await page.goto('/before-workspace')
    await page.goto(`/?page=app&view=settings&settingsSection=students&course=${otherCourse}`)
    await expect(
      page
        .getByRole('main')
        .getByRole('heading', { name: name('Students', 'الطلاب'), exact: true }),
    ).toBeVisible()
    await page.reload()
    const backLabel = name('Back to settings', 'العودة إلى الإعدادات')
    const back = page.getByRole('button', { name: backLabel, exact: true })
    await expectIconOnlyAction(back, backLabel, 'arrow-left')
    await expect(back.locator('svg')).toHaveCSS(
      'transform',
      ar ? 'matrix(-1, 0, 0, 1, 0, 0)' : 'none',
    )
    await back.click()
    await expect(page).toHaveURL(
      (url) =>
        url.searchParams.get('settingsSection') === 'hub' &&
        url.searchParams.get('course') === otherCourse,
    )
    const nav = page.getByRole('navigation', { name: name('Main navigation', 'التنقل الرئيسي') })
    await nav.getByRole('button', { name: name('Students', 'الطلاب'), exact: true }).click()
    await expect(page).toHaveURL(/tab=roster/)
    await page.goBack()
    await expect(page).toHaveURL(
      (url) => !url.searchParams.has('tab') && url.searchParams.get('course') === otherCourse,
    )
    await page.goBack()
    await expect(page).toHaveURL(/\/before-workspace$/)
  })

  test(`Messages keeps the notebook and selected course in ${language}`, async ({ page }) => {
    await mockSyntheticNotebook(page, {
      role: 'teacher',
      courses: [
        { id: courseId, name: 'Default course', open: true },
        { id: otherCourse, name: 'Linked course', open: true },
      ],
    })
    await page.addInitScript(
      (locale) => localStorage.setItem('halaqa-language-preference', locale),
      language,
    )
    await page.route('**/api/messages/rooms', (route) => route.fulfill({ json: { rooms: [] } }))
    await page.route('**/api/messages/direct/rooms', (route) =>
      route.fulfill({ json: { rooms: [] } }),
    )
    await page.route('**/api/messages/push', (route) =>
      route.fulfill({ json: { publicKey: null } }),
    )
    await page.route('**/api/assistant/chats', (route) => route.fulfill({ json: { chats: [] } }))
    await page.route('**/api/assistant/fixes', (route) => route.fulfill({ status: 403 }))
    let notebookReads = 0
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/notebook') notebookReads++
    })
    await page.goto(`/?page=app&tab=attendance&course=${otherCourse}`)
    const nav = page.getByRole('navigation', { name: name('Main navigation', 'التنقل الرئيسي') })
    const attendance = nav.getByRole('button', { name: name('Attendance', 'الحضور'), exact: true })
    await expect(attendance).toHaveAttribute('aria-current', 'page')
    await expect.poll(() => notebookReads).toBeGreaterThan(0)
    const initialReads = notebookReads
    await nav.getByRole('link', { name: name('Messages', 'الرسائل') }).click()
    await expect(page).toHaveURL(
      (url) =>
        url.searchParams.get('view') === 'messages' &&
        url.searchParams.get('course') === otherCourse,
    )
    await expect(
      page.getByRole('heading', { name: name('Messages', 'الرسائل'), exact: true }),
    ).toBeVisible()
    await attendance.click()
    await expect(attendance).toHaveAttribute('aria-current', 'page')
    await expect(page).toHaveURL(
      (url) =>
        url.searchParams.get('tab') === 'attendance' &&
        url.searchParams.get('course') === otherCourse,
    )
    expect(notebookReads).toBe(initialReads)
    await nav.getByRole('link', { name: name('Messages', 'الرسائل') }).click()
    await expect(page.getByRole('searchbox')).toBeVisible()
    const checkLoading = await page.evaluateHandle(() => {
      let flashed = false
      const observer = new MutationObserver(() => {
        if (document.querySelector('.workspace-loading')) flashed = true
      })
      observer.observe(document.body, { childList: true, subtree: true })
      return () => {
        observer.disconnect()
        return flashed
      }
    })
    await nav.getByRole('button', { name: name('Students', 'الطلاب'), exact: true }).click()
    await expect(
      page.getByRole('searchbox', { name: name('Find a student', 'ابحث عن طالب') }),
    ).toBeVisible()
    expect(await checkLoading.evaluate((check) => check())).toBe(false)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    expect(notebookReads).toBe(initialReads)
  })
}

test('a transient request error expires while notifications have focus', async ({
  context,
  page,
}) => {
  await mockSyntheticNotebook(page, { role: 'teacher' })
  const lockOwner = await context.newPage()
  await lockOwner.goto('/')
  try {
    await lockOwner.evaluate(async (id) => {
      await new Promise<void>((acquired) => {
        void navigator.locks.request(`halaqa-pending-neon:${location.origin}:${id}`, async () => {
          acquired()
          await new Promise<void>(() => {})
        })
      })
    }, accountId)
    await page.goto(`/?page=app&tab=attendance&course=${courseId}`)
    await page.getByRole('button', { name: 'present', exact: true }).first().click()
    const notice = page.locator('[data-slot="toast"]').filter({
      hasText: 'Another tab is saving this account. Wait and try again.',
    })
    await expect(notice).toBeVisible()
    await notice.getByRole('button', { name: 'Dismiss notification' }).focus()
    await expect(notice).toBeHidden({ timeout: 5000 })
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible()
  } finally {
    await lockOwner.close()
  }
})

test('a ready build waits for a section switch and preserves course and Back', async ({
  context,
  page,
}) => {
  const deployment = await startDeploymentFixture(process.env.WARTAQ_DEPLOYMENT_ASSETS)
  try {
    await context.addCookies([deployment.cookie])
    await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'en'))
    const [student] = await mockSyntheticNotebook(page, { role: 'teacher' })
    await page.goto(
      `${deployment.origin}/?page=app&view=student&tab=roster&course=${courseId}&student=${student.studentId}`,
    )
    const version = page.locator('meta[name="wartaq-asset-version"]')
    const note = page.getByRole('textbox', { name: 'Note', exact: true })
    await page.getByRole('button', { name: 'Add note', exact: true }).click()
    await note.fill('Keep this draft through worker activation.')
    await expect
      .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
      .toBe(true)
    await page.evaluate(() =>
      navigator.serviceWorker.addEventListener(
        'controllerchange',
        () => {
          document.documentElement.dataset.workerChanged = 'true'
        },
        { once: true },
      ),
    )
    deployment.deploy()
    await page.evaluate(async () => (await navigator.serviceWorker.ready).update())
    await expect(page.locator('html')).toHaveAttribute('data-worker-changed', 'true', {
      timeout: 15000,
    })
    // clients.claim() can change the controller before activate's waitUntil settles.
    await expect
      .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.state))
      .toBe('activated')
    await expect(version).toHaveAttribute('content', deployment.initialVersion)
    await expect(note).toHaveValue('Keep this draft through worker activation.')
    await page.getByRole('button', { name: 'Save note', exact: true }).click()
    await expect(note).toHaveCount(0)
    await expect(
      page.getByText('Keep this draft through worker activation.', { exact: true }),
    ).toBeVisible()
    await expect(page.getByText('Changes saved.', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Back to students', exact: true }).click()
    await expect(version).toHaveAttribute('content', deployment.initialVersion)
    await expect(page).toHaveURL(
      (url) =>
        url.searchParams.get('view') === 'notebook' && url.searchParams.get('tab') === 'roster',
    )
    await expect(page.locator('.roster-students-table')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled()
    const nav = page.getByRole('navigation', { name: 'Main navigation' })
    await nav.getByRole('button', { name: 'Attendance', exact: true }).click()
    await expect(version).toHaveAttribute('content', deployment.nextVersion)
    await expect(page).toHaveURL(
      (url) =>
        url.searchParams.get('tab') === 'attendance' && url.searchParams.get('course') === courseId,
    )
    await expect(page.getByText('App updated', { exact: true })).toBeVisible()
    expect(deployment.counts.navigations).toBe(2)
    await page.goBack()
    await expect(page).toHaveURL(
      (url) => !url.searchParams.has('tab') && url.searchParams.get('course') === courseId,
    )
  } finally {
    await deployment.close()
  }
})

test('course save confirmations use the light and dark workspace colors', async ({ page }) => {
  await mockSyntheticNotebook(page)
  await page.route('**/api/admin/courses', (route) => route.fulfill({ json: { saved: true } }))
  for (const [theme, color] of [
    ['light', 'rgb(98, 93, 48)'],
    ['dark', 'rgb(54, 57, 60)'],
  ]) {
    await page.goto('/?page=app&view=courses&courseView=create')
    await page.evaluate((value) => localStorage.setItem('halaqa-theme', value), theme)
    await page.reload()
    await page.getByLabel('Course name').fill('Synthetic saved course')
    await page.getByRole('button', { name: 'Save course' }).click()
    await expect(page.locator('[data-slot="toast"]').filter({ hasText: /^Saved$/ })).toHaveCSS(
      'background-color',
      color,
    )
  }
})
