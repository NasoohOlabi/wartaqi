import { expect, test, type Page } from '@playwright/test'
import type { AssistantSettings, AssistantSettingsAction } from '../src/siteAssistantApi'
import { clickAccountAction } from './profileActions'
import { mockSyntheticNotebook } from './syntheticNotebook'

const adminId = '10000000-0000-4000-8000-000000000001'
const settingsUrl = '/?page=app&view=settings&settingsSection=hub'
const sol = 'gpt-6.2-sol'
const luna = 'gpt-6-luna'
const astra = 'gpt-6.3-astra'
const today = '2026-12-03'

function fixture(): AssistantSettings {
  const levels = ['low', 'medium', 'high', 'xhigh', 'max']
  const modes = ['standard', 'pro']
  return {
    revision: 0,
    defaultSelection: { model: luna, effort: 'none', mode: 'standard', fastMode: false },
    selection: null,
    options: [
      { model: luna, efforts: ['none', ...levels], modes },
      { model: 'gpt-6.1-terra', efforts: ['none', ...levels], modes },
      { model: sol, efforts: levels, modes },
      { model: 'gpt-6.2-astra', efforts: levels, modes },
      { model: astra, efforts: levels, modes: ['standard'] },
    ],
    today,
    usage: [
      {
        date: '2026-11-29',
        channel: 'telegram',
        model: luna,
        requests: 2,
        meteredRequests: 1,
        inputTokens: 400,
        cachedTokens: 0,
        cacheTrackedTokens: 0,
        outputTokens: 300,
        reasoningTokens: 180,
      },
      {
        date: today,
        channel: 'site',
        model: sol,
        requests: 3,
        meteredRequests: 2,
        inputTokens: 2100,
        cachedTokens: 1050,
        cacheTrackedTokens: 2100,
        outputTokens: 600,
        reasoningTokens: 120,
      },
    ],
  }
}

async function mockSettings(page: Page, initial: AssistantSettings, statuses: number[] = []) {
  const calls: AssistantSettingsAction[] = []
  let settings = initial
  await page.route('**/api/assistant/settings', async (route) => {
    const request = route.request()
    expect(request.method()).toBe('POST')
    expect(await request.headerValue('x-user-id')).toBe(adminId)
    expect(await request.headerValue('origin')).toBe(new URL(request.url()).origin)
    expect(await request.headerValue('content-type')).toBe('application/json')
    const action: AssistantSettingsAction = request.postDataJSON()
    calls.push(action)
    const status = statuses.shift()
    if (status === 409) {
      settings = {
        ...settings,
        revision: settings.revision + 1,
        selection: { model: sol, mode: 'standard', effort: 'medium', fastMode: false },
      }
    }
    if (status) return route.fulfill({ status })
    if (action.action === 'save') {
      expect(action.revision).toBe(settings.revision)
      settings = { ...settings, revision: settings.revision + 1, selection: action.selection }
    }
    return route.fulfill({ json: settings })
  })
  return calls
}

async function mockInbox(page: Page) {
  for (const path of ['rooms', 'direct/rooms'])
    await page.route(`**/api/messages/${path}`, (route) => route.fulfill({ json: { rooms: [] } }))
  await page.route('**/api/assistant/chats', (route) => route.fulfill({ json: { chats: [] } }))
  await page.route('**/api/assistant/fixes', (route) => route.fulfill({ status: 403 }))
  await page.route('**/api/assistant/quality', (route) =>
    route.fulfill({
      json: {
        days: 7,
        turns: 0,
        flagged: 0,
        up: 0,
        down: 0,
        groups: [],
        daily: Array.from({ length: 7 }, (_, index) => ({
          date: `2026-12-0${index + 1}`,
          turns: 0,
          flagged: 0,
          up: 0,
          down: 0,
        })),
      },
    }),
  )
}

async function noOverflow(page: Page) {
  expect(
    await page.evaluate(() =>
      [
        document.documentElement,
        ...document.querySelectorAll(
          '.assistant-settings, .site-assistant-quality-scroll, .assistant-model-panel, .assistant-fast-mode',
        ),
      ].every((element) => element.scrollWidth <= element.clientWidth + 1),
    ),
  ).toBe(true)
}

for (const language of ['en', 'ar'] as const) {
  test(`admin opens shared assistant settings and saves and resets across entry points in ${language}`, async ({
    page,
  }, info) => {
    const t = (en: string, ar: string) => (language === 'ar' ? ar : en)
    const title = t('Assistant settings', 'إعدادات المساعد')
    const quality = t('Assistant quality', 'جودة المساعد')
    const mobile = info.project.name === 'mobile'
    await page.setViewportSize({ width: mobile ? 320 : 1440, height: 800 })
    await page.addInitScript(
      (locale) => localStorage.setItem('halaqa-language-preference', locale),
      language,
    )
    await mockSyntheticNotebook(page)
    await mockInbox(page)
    const calls = await mockSettings(page, fixture())
    await page.goto(settingsUrl)
    const opener = page.getByRole('button', { name: title, exact: true })
    await expect(opener).toBeVisible()
    if (!mobile) {
      await clickAccountAction(page, t('Dark', 'داكن'))
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    }
    const search = page.getByRole('searchbox', { name: t('Search settings', 'البحث في الإعدادات') })
    await search.fill('OpenAI')
    await expect(opener).toBeVisible()
    expect(calls).toEqual([])
    await search.clear()
    await opener.click()
    await expect(opener).toHaveAttribute('aria-expanded', 'true')
    const form = page.getByRole('form', { name: 'Assistant settings' })
    await expect(form).toHaveAttribute('lang', 'en')
    await expect(form).toHaveCSS('direction', 'ltr')
    await expect(form.getByRole('combobox')).toHaveCount(0)
    const trigger = form.getByRole('button', { name: /^GPT-.* · / })
    const save = form.getByRole('button', { name: 'Save settings' })
    const fastModeName = t('Fast mode', 'الوضع السريع')
    const fastMode = form.getByRole('switch', { name: fastModeName })
    await expect(trigger).toHaveAccessibleName('GPT-6 Luna · None · Standard')
    await expect(fastMode).not.toBeChecked()
    await expect(fastMode).toHaveAccessibleDescription(
      t('Replies may be faster and cost more.', 'قد تصل الردود أسرع وتكون تكلفتها أعلى.'),
    )
    await expect(fastMode).toHaveCSS('direction', t('ltr', 'rtl'))
    await expect(save).toBeDisabled()
    await fastMode.press('Space')
    await expect(fastMode).toBeChecked()
    await expect(save).toBeEnabled()
    await fastMode.press('Space')
    await expect(save).toBeDisabled()
    await form.getByText(fastModeName, { exact: true }).click()
    await expect(fastMode).toBeChecked()
    await trigger.click()
    const panel = form.getByRole('region', { name: 'Model picker' })
    const find = panel.getByRole('searchbox', { name: 'Search models' })
    const choice = (name: string) => panel.getByRole('button', { name, exact: true })
    await expect(find).toBeFocused()
    await expect(panel).toHaveCSS('direction', 'ltr')
    if (!mobile) {
      const models = await panel.getByRole('group', { name: 'Models' }).boundingBox()
      const levels = await panel.getByRole('group', { name: 'Reasoning' }).boundingBox()
      expect(models!.x + models!.width).toBeLessThanOrEqual(levels!.x)
    }
    await expect(choice('GPT-6 Luna')).toHaveAttribute('aria-pressed', 'true')
    await choice('Pro').click()
    await expect(choice('None')).toHaveCount(0)
    await expect(form).toContainText('Pro can take longer and use more tokens.')
    await find.fill('no-such-model-xyz')
    await expect(panel.getByText('No models found.')).toBeVisible()
    await find.press('Enter')
    await expect(panel).toBeVisible()
    expect(calls).toEqual([{ action: 'read' }])
    await find.fill('astra')
    await expect(choice('GPT-6.2 Astra')).toBeVisible()
    await expect(choice('GPT-6 Luna')).toHaveCount(0)
    await choice('GPT-6.3 Astra').click()
    await expect(choice('Pro')).toHaveCount(0)
    await expect(choice('Standard')).toHaveAttribute('aria-pressed', 'true')
    await find.fill('Sol')
    await choice('GPT-6.2 Sol').click()
    await find.clear()
    await expect(choice('None')).toHaveCount(0)
    await choice('High').click()
    await expect(trigger).toHaveAccessibleName('GPT-6.2 Sol · High · Standard')
    await choice('Low').click()
    await choice('Pro').click()
    await expect(choice('Low')).toHaveAttribute('aria-pressed', 'true')
    await expect(trigger).toHaveAccessibleName('GPT-6.2 Sol · Low · Pro')
    await noOverflow(page)
    await panel.screenshot({ path: info.outputPath(`picker-${language}.png`), scale: 'css' })
    for (const control of [
      opener,
      trigger,
      fastMode,
      choice('GPT-6.2 Sol'),
      choice('Low'),
      choice('Pro'),
    ]) {
      const box = await control.boundingBox()
      expect(Math.min(box?.height ?? 0, box?.width ?? 0)).toBeGreaterThanOrEqual(44)
    }
    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()
    await expect(trigger).toBeFocused()
    expect(calls).toEqual([{ action: 'read' }])
    await save.click()
    await expect(form.getByRole('status')).toHaveText('Assistant settings saved.')
    expect(calls[1]).toEqual({
      action: 'save',
      revision: 0,
      selection: { model: sol, mode: 'pro', effort: 'low', fastMode: true },
    })

    const usage = page.getByRole('region', { name: t('OpenAI token usage', 'استخدام رموز OpenAI') })
    await expect(usage.getByRole('table')).toHaveCount(0)
    await usage.screenshot({ path: info.outputPath(`metrics-${language}.png`), scale: 'css' })
    expect(await usage.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await usage.locator('summary').first().click()
    const table = usage.getByRole('table', {
      name: t('Daily token counts', 'أعداد الرموز اليومية'),
    })
    const dates = await table
      .locator('time')
      .evaluateAll((days) => days.map((day) => day.getAttribute('datetime')))
    expect(dates).toEqual([
      '2026-11-27',
      '2026-11-28',
      '2026-11-29',
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
      today,
    ])
    const number = new Intl.NumberFormat(language)
    await expect(table.locator('tbody tr').first().getByRole('cell')).toHaveText([
      number.format(0),
      number.format(0),
    ])
    await expect(table.locator('tfoot td')).toHaveText([number.format(2500), number.format(900)])
    await expect(usage.locator('dl').first().locator('dd')).toHaveText([
      '$0.0084',
      new Intl.NumberFormat(language, { style: 'percent' }).format(0.5),
      `${number.format(1050)} / ${number.format(2100)}`,
      number.format(1133),
      number.format(3400),
      number.format(300),
      `${number.format(3)} / ${number.format(5)}`,
    ])
    await usage.getByText(t('Usage by model and channel', 'الاستخدام حسب النموذج والقناة')).click()
    await expect(usage.getByRole('listitem')).toHaveCount(2)
    await expect(usage.getByRole('listitem').first()).toContainText(t('Wartaq site', 'موقع وارتق'))
    await expect(usage.getByRole('listitem').last()).toContainText(t('Telegram', 'تيليغرام'))
    await noOverflow(page)
    await page
      .locator('.assistant-settings')
      .screenshot({ path: info.outputPath(`assistant-settings-${language}.png`), scale: 'css' })

    await page.getByRole('link', { name: t('Messages', 'الرسائل'), exact: true }).click()
    await page.getByRole('button', { name: t('Open site assistant', 'فتح مساعد الموقع') }).click()
    const dialog = page.getByRole('dialog', { name: t('Site assistant', 'مساعد الموقع') })
    await dialog.getByRole('button', { name: quality }).click()
    const dashboard = dialog.getByRole('region', { name: quality })
    const inQuality = dashboard.getByRole('button', { name: title })
    await expect(inQuality).toBeVisible()
    expect(calls).toHaveLength(2)
    await inQuality.click()
    const qualityForm = dashboard.getByRole('form', { name: 'Assistant settings' })
    const qualityFastMode = qualityForm.getByRole('switch', { name: fastModeName })
    await expect(qualityFastMode).toBeChecked()
    const summary = qualityForm.getByRole('button', { name: 'GPT-6.2 Sol · Low · Pro' })
    await summary.press('Enter')
    const lookup = dashboard.getByRole('searchbox', { name: 'Search models' })
    await expect(lookup).toBeFocused()
    await noOverflow(page)
    await lookup.press('Escape')
    await expect(summary).toBeFocused()
    await expect(summary).toHaveAttribute('aria-expanded', 'false')
    await expect(dashboard).toBeVisible()
    await qualityForm
      .getByRole('button', {
        name: 'Reset to environment default',
      })
      .click()
    await expect(qualityForm.getByRole('status')).toHaveText(
      'Restored the server environment default.',
    )
    await expect(
      qualityForm.getByRole('button', { name: 'GPT-6 Luna · None · Standard' }),
    ).toHaveAttribute('aria-expanded', 'false')
    await expect(qualityFastMode).not.toBeChecked()
    expect(calls.slice(2)).toEqual([
      { action: 'read' },
      { action: 'save', revision: 1, selection: null },
    ])
    await noOverflow(page)
  })
}

test('settings handle offline, rejected reads, failed saves, stale revisions and empty usage', async ({
  context,
  page,
}) => {
  await mockSyntheticNotebook(page)
  const calls = await mockSettings(page, { ...fixture(), usage: [] }, [503, 0, 503, 409])
  await page.goto(settingsUrl)
  const opener = page.getByRole('button', { name: 'Assistant settings', exact: true })
  await expect(opener).toBeVisible()
  await context.setOffline(true)
  await opener.click()
  await expect(
    page.getByText('Connect to Wartaq to load or save assistant settings.'),
  ).toBeVisible()
  expect(calls).toHaveLength(0)
  await context.setOffline(false)
  await expect(page.getByText('Could not load assistant settings.')).toBeVisible()
  await page.locator('.assistant-settings').getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByText('No OpenAI requests recorded in this period.')).toBeVisible()
  const form = page.getByRole('form', { name: 'Assistant settings' })
  const trigger = form.getByRole('button', { name: /^GPT-.* · / })
  const save = form.getByRole('button', { name: 'Save settings' })
  const fastMode = form.getByRole('switch', { name: 'Fast mode' })
  await context.setOffline(true)
  await expect(fastMode).toBeDisabled()
  await context.setOffline(false)
  await fastMode.check()
  await trigger.click()
  await form.getByRole('button', { name: 'GPT-6.2 Sol', exact: true }).click()
  await save.click()
  await expect(form.getByRole('alert')).toHaveText('Could not confirm the save. Try again.')
  await expect(trigger).toHaveAccessibleName('GPT-6.2 Sol · Low · Standard')
  await expect(fastMode).toBeChecked()
  await save.click()
  await expect(form.getByRole('alert')).toContainText('changed since you opened them')
  await expect(save).toBeDisabled()
  await expect(trigger).toBeDisabled()
  await expect(fastMode).toBeDisabled()
  await form.getByRole('button', { name: 'Reload settings' }).click()
  await expect(trigger).toHaveAccessibleName('GPT-6.2 Sol · Medium · Standard')
  await expect(fastMode).not.toBeChecked()
  expect(calls.map(({ action }) => action)).toEqual(['read', 'read', 'save', 'save', 'read'])
  await fastMode.check()
  await save.click()
  await expect(form.getByRole('status')).toHaveText('Assistant settings saved.')
  expect(calls.at(-1)).toEqual({
    action: 'save',
    revision: 1,
    selection: { model: sol, mode: 'standard', effort: 'medium', fastMode: true },
  })
})

test('the editor is unavailable when the server has no environment selection', async ({ page }) => {
  await mockSyntheticNotebook(page)
  const calls = await mockSettings(page, {
    ...fixture(),
    defaultSelection: null,
    options: [],
    usage: [],
  })
  await page.goto(settingsUrl)
  await page.getByRole('button', { name: 'Assistant settings', exact: true }).click()
  await expect(
    page.getByText('Model settings are unavailable for the current server configuration.'),
  ).toBeVisible()
  await expect(page.getByRole('region', { name: 'OpenAI token usage' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save settings' })).toHaveCount(0)
  await expect(page.getByRole('switch', { name: 'Fast mode' })).toHaveCount(0)
  expect(calls).toEqual([{ action: 'read' }])
})

for (const role of ['teacher', 'student'] as const) {
  test(`${role} sees neither admin assistant settings entry point`, async ({ page }) => {
    await mockSyntheticNotebook(page, { role: 'teacher' })
    if (role === 'student') {
      await page.route('**/api/me', (route) =>
        route.fulfill({
          json: {
            account: {
              role,
              id: adminId,
              name: 'Synthetic Student',
              canRead: true,
              canWrite: false,
              expiresAt: null,
            },
          },
        }),
      )
      await page.route('**/api/student/attendance', (route) =>
        route.fulfill({
          json: {
            student: { studentId: adminId, name: 'Synthetic Student', group: '' },
            attendance: [],
          },
        }),
      )
    }
    await mockInbox(page)
    const calls = await mockSettings(page, fixture())
    await page.goto(settingsUrl)
    const messages = page.getByRole('link', { name: 'Messages', exact: true })
    await expect(messages).toBeVisible()
    await expect(page.getByRole('button', { name: 'Assistant settings', exact: true })).toHaveCount(
      0,
    )
    await expect(page.getByRole('switch', { name: 'Fast mode' })).toHaveCount(0)
    await messages.click()
    await page.getByRole('button', { name: 'Open site assistant' }).click()
    const dialog = page.getByRole('dialog', { name: 'Site assistant' })
    await expect(dialog.getByRole('button', { name: 'Assistant quality' })).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'Assistant settings' })).toHaveCount(0)
    await expect(dialog.getByRole('switch', { name: 'Fast mode' })).toHaveCount(0)
    expect(calls).toHaveLength(0)
  })
}
