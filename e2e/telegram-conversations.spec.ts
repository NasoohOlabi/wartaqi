import { expect, test } from '@playwright/test'
import { mockSyntheticNotebook } from './syntheticNotebook'
import { clickAccountAction } from './profileActions'
import { expectMobileBack } from './headerLayout'
import { expectIconOnlyAction } from './recordActions'

for (const language of ['en', 'ar'] as const) {
  for (const width of [320, 1280]) {
    test(`Telegram conversations ${language} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await mockSyntheticNotebook(page)
      const conversationId = 'a'.repeat(64)
      const failed = new Set<string>()
      await page.route('**/api/diagnostics/telegram/**', async (route) => {
        const url = new URL(route.request().url())
        const before = url.searchParams.get('before')
        if (before && !failed.has(url.pathname)) {
          failed.add(url.pathname)
          return route.fulfill({ status: 500, json: { error: 'Server error' } })
        }
        if (url.pathname.endsWith('/conversations')) {
          if (before) expect(before).toBe('2')
          await route.fulfill({
            json: {
              items: [
                {
                  conversationId: before ? 'b'.repeat(64) : conversationId,
                  lastSeenAt: before ? '2026-11-22T12:00:00.000Z' : '2026-11-23T12:00:00.000Z',
                  turnCount: 2,
                },
              ],
              nextCursor: before ? null : '2',
            },
          })
        } else {
          expect(url.searchParams.get('conversation')).toBe(conversationId)
          const older = before === '1'
          await route.fulfill({
            json: {
              items: [
                {
                  trace: older ? 'oldertrace01' : 'newertrace01',
                  question: older ? 'Older question' : '<img src=x onerror=alert(1)>',
                  reply: older ? 'Older reply' : 'New reply',
                  delivery: older ? 'sent' : 'failed',
                  outcome: older ? 'ok' : 'timeout',
                  promptVersion: 'wartaq-help-v1',
                  model: 'synthetic',
                  elapsedMs: 120,
                  receivedAt: older ? '2026-11-23T11:00:00.000Z' : '2026-11-23T12:00:00.000Z',
                },
              ],
              nextCursor: older ? null : '1',
            },
          })
        }
      })
      await page.goto('/?page=app')
      await expect(page.getByRole('heading', { name: 'Attendance & notes' })).toBeVisible()
      if (language === 'ar') await clickAccountAction(page, 'العربية')
      await clickAccountAction(page, language === 'ar' ? 'الإعدادات' : 'Settings')
      await page
        .getByRole('navigation', {
          name: language === 'ar' ? 'دليل الإعدادات' : 'Settings directory',
        })
        .getByRole('link', { name: language === 'ar' ? 'تيليغرام' : 'Telegram', exact: true })
        .click()
      const open = page.getByRole('button', {
        name: language === 'ar' ? 'فتح المحادثة' : 'Open conversation',
      })
      const retry = page.getByRole('button', {
        name: language === 'ar' ? 'إعادة المحاولة' : 'Retry',
        exact: true,
      })
      await page
        .getByRole('button', { name: language === 'ar' ? 'تحميل المزيد' : 'Load more' })
        .click()
      await retry.click()
      await expect(open).toHaveCount(2)
      await open.first().click()
      const backLabel = language === 'ar' ? 'العودة إلى القائمة' : 'Back to list'
      const back =
        width === 320
          ? await expectMobileBack(page, backLabel)
          : page.getByRole('button', { name: backLabel, exact: true })
      await expectIconOnlyAction(back, backLabel, 'arrow-left')
      await expect(page.getByText('<img src=x onerror=alert(1)>', { exact: true })).toBeVisible()
      await expect(page.locator('img[src="x"]')).toHaveCount(0)
      await page
        .getByRole('button', {
          name: language === 'ar' ? 'تحميل الرسائل الأقدم' : 'Load older messages',
        })
        .click()
      await retry.click()
      await expect(page.getByText('Older question')).toBeVisible()
      const messages = await page.locator('article').allTextContents()
      expect(messages[0]).toContain('Older question')
      expect(messages[1]).toContain('New reply')
      expect(await page.locator('main').innerText()).not.toContain(conversationId)
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      ).toBe(true)
      await back.click()
      await expect(open).toHaveCount(2)
    })
  }
}

test('teacher cannot open Telegram diagnostics', async ({ page }) => {
  await mockSyntheticNotebook(page, { role: 'teacher' })
  let reads = 0
  await page.route('**/api/diagnostics/telegram/**', (route) => {
    reads++
    return route.abort()
  })
  await page.goto('/?page=app&view=telegram')
  await expect(page.getByRole('heading', { name: 'Attendance & notes' })).toBeVisible()
  await expect(page.getByText('Telegram conversations')).toHaveCount(0)
  expect(reads).toBe(0)
})
