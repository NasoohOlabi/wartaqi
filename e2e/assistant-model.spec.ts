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
  return {
    revision: 0,
    defaultSelection: { model: luna, effort: 'none', mode: 'standard' },
    selection: null,
    options: [
      { model: sol, efforts: ['low', 'medium', 'high'], modes: ['standard', 'pro'] },
      { model: luna, efforts: ['none', 'low', 'medium'], modes: ['standard', 'pro'] },
      { model: astra, efforts: ['low', 'medium'], modes: ['standard'] },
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
        selection: { model: sol, mode: 'standard', effort: 'medium' },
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
        ...document.querySelectorAll('.assistant-settings, .site-assistant-quality-scroll'),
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
    const model = t('Model', 'النموذج')
    const reasoning = t('Reasoning level', 'مستوى الاستدلال')
    const mode = t('Mode', 'الوضع')
    const save = t('Save settings', 'حفظ الإعدادات')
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
    const form = page.getByRole('form', { name: title })
    const modelSelect = form.getByRole('combobox', { name: model, exact: true })
    const reasoningSelect = form.getByRole('combobox', { name: reasoning, exact: true })
    const modeSelect = form.getByRole('combobox', { name: mode, exact: true })
    await expect(modelSelect).toHaveValue(luna)
    await expect(reasoningSelect).toHaveValue('none')
    await expect(form.getByRole('button', { name: save })).toBeDisabled()
    await modeSelect.selectOption('pro')
    await expect(reasoningSelect.locator('option[value="none"]')).toHaveCount(0)
    await expect(form).toContainText(
      t(
        'Pro can take longer and use more tokens.',
        'قد يستغرق الوضع الاحترافي وقتًا أطول ويستهلك رموزًا أكثر.',
      ),
    )
    await modelSelect.selectOption(astra)
    await expect(modeSelect).toHaveValue('standard')
    await expect(modeSelect.locator('option[value="pro"]')).toHaveCount(0)
    await modelSelect.selectOption(sol)
    await expect(modelSelect.locator('option:checked')).toHaveText('GPT-6.2 Sol')
    await expect(reasoningSelect.locator('option[value="none"]')).toHaveCount(0)
    await reasoningSelect.selectOption('low')
    await modeSelect.selectOption('pro')
    expect(calls).toEqual([{ action: 'read' }])
    await form.getByRole('button', { name: save }).click()
    await expect(form.getByRole('status')).toHaveText(
      t('Assistant settings saved.', 'تم حفظ إعدادات المساعد.'),
    )
    expect(calls[1]).toEqual({
      action: 'save',
      revision: 0,
      selection: { model: sol, mode: 'pro', effort: 'low' },
    })

    const usage = page.getByRole('region', { name: t('OpenAI token usage', 'استخدام رموز OpenAI') })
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
      number.format(3400),
      number.format(300),
      `${number.format(3)} / ${number.format(5)}`,
    ])
    await usage.getByText(t('Usage by model and channel', 'الاستخدام حسب النموذج والقناة')).click()
    await expect(usage.getByRole('listitem')).toHaveCount(2)
    await expect(usage.getByRole('listitem').first()).toContainText(t('Wartaq site', 'موقع وارتق'))
    await expect(usage.getByRole('listitem').last()).toContainText(t('Telegram', 'تيليغرام'))
    for (const control of [opener, modelSelect, reasoningSelect, modeSelect]) {
      const box = await control.boundingBox()
      expect(Math.min(box?.height ?? 0, box?.width ?? 0)).toBeGreaterThanOrEqual(44)
    }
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
    const qualityForm = dashboard.getByRole('form', { name: title })
    await expect(qualityForm.getByRole('combobox', { name: model, exact: true })).toHaveValue(sol)
    await expect(qualityForm.getByRole('combobox', { name: reasoning, exact: true })).toHaveValue(
      'low',
    )
    await expect(qualityForm.getByRole('combobox', { name: mode, exact: true })).toHaveValue('pro')
    await qualityForm
      .getByRole('button', {
        name: t('Reset to environment default', 'استعادة الإعداد الافتراضي للخادم'),
      })
      .click()
    await expect(qualityForm.getByRole('status')).toHaveText(
      t('Restored the server environment default.', 'تمت استعادة الإعداد الافتراضي للخادم.'),
    )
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
  const model = form.getByRole('combobox', { name: 'Model', exact: true })
  const effort = form.getByRole('combobox', { name: 'Reasoning level' })
  const save = form.getByRole('button', { name: 'Save settings' })
  await model.selectOption(sol)
  await save.click()
  await expect(form.getByRole('alert')).toHaveText('Could not confirm the save. Try again.')
  await expect(model).toHaveValue(sol)
  await save.click()
  await expect(form.getByRole('alert')).toContainText('changed since you opened them')
  await expect(save).toBeDisabled()
  await expect(effort).toBeDisabled()
  await form.getByRole('button', { name: 'Reload settings' }).click()
  await expect(effort).toHaveValue('medium')
  expect(calls.map(({ action }) => action)).toEqual(['read', 'read', 'save', 'save', 'read'])
  await effort.selectOption('low')
  await save.click()
  await expect(form.getByRole('status')).toHaveText('Assistant settings saved.')
  expect(calls.at(-1)).toMatchObject({ action: 'save', revision: 1, selection: { effort: 'low' } })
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
    await messages.click()
    await page.getByRole('button', { name: 'Open site assistant' }).click()
    const dialog = page.getByRole('dialog', { name: 'Site assistant' })
    await expect(dialog.getByRole('button', { name: 'Assistant quality' })).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'Assistant settings' })).toHaveCount(0)
    expect(calls).toHaveLength(0)
  })
}
