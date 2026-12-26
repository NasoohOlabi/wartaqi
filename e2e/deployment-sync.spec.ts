import { expect, test as base, type Page } from '@playwright/test'
import { setTimeout as delay } from 'node:timers/promises'
import { startDeploymentFixture } from './deploymentFixture'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

const test = base.extend<{ deployment: Awaited<ReturnType<typeof startDeploymentFixture>> }>({
  // oxlint-disable-next-line eslint/no-empty-pattern -- Playwright requires fixture destructuring.
  deployment: async ({}, run) => {
    const deployment = await startDeploymentFixture(process.env.WARTAQ_DEPLOYMENT_ASSETS)
    try {
      await run(deployment)
    } finally {
      await deployment.close()
    }
  },
})

const version = (page: Page) => page.locator('meta[name="wartaq-asset-version"]')
async function controlled(page: Page) {
  expect(
    await page.evaluate(() => navigator.onLine),
    'Deployment fixtures start online. Give Chromium a network interface and use the browser context to disconnect.',
  ).toBe(true)
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
    .toBe(true)
}

test('a signed-in home reloads onto new assets after the socket reconnects', async ({
  page,
  context,
  deployment,
}) => {
  await context.addCookies([deployment.cookie])
  await context.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'en'))
  const url = `${deployment.origin}/?page=home`
  await page.goto(url)
  await controlled(page)
  await expect(version(page)).toHaveAttribute('content', deployment.initialVersion)
  await expect.poll(() => deployment.counts.connections).toBe(1)
  await expect(page.getByText('App updated', { exact: true })).toHaveCount(0)
  const workerRequests = deployment.counts.workerRequests
  deployment.hint({ version: deployment.nextVersion })
  deployment.hint(deployment.initialVersion)

  // Give a redundant worker request time to reach the local fixture.
  await delay(300)
  expect(deployment.counts.workerRequests).toBe(workerRequests)
  expect(deployment.counts.navigations).toBe(1)

  // The socket can reach the replacement before a worker request reaches it.
  deployment.hint(deployment.nextVersion)
  deployment.hint(deployment.nextVersion)
  await expect.poll(() => deployment.counts.workerRequests).toBe(workerRequests + 1)
  await expect(version(page)).toHaveAttribute('content', deployment.initialVersion)

  deployment.deploy()
  await expect(version(page)).toHaveAttribute('content', deployment.nextVersion, { timeout: 15000 })
  await expect(page.getByText('App updated', { exact: true })).toBeVisible()
  await expect(page).toHaveURL(url)
  expect(deployment.counts.navigations).toBe(2)

  await context.setOffline(true)
  await page.reload()
  await expect(version(page)).toHaveAttribute('content', deployment.nextVersion)
  await expect(page.getByText('App updated', { exact: true })).toHaveCount(0)
  const icon = await page.evaluate(() => fetch('./favicon.svg').then((response) => response.text()))
  expect(icon).toContain(`fixture release ${deployment.nextVersion}`)
})

test('a notebook keeps its URL and saved state when the first precache fails', async ({
  page,
  context,
  deployment,
}) => {
  await context.addCookies([deployment.cookie])
  await context.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
  await mockSyntheticNotebook(page, { role: 'teacher' })
  const url = `${deployment.origin}/?page=app&tab=attendance&date=2026-11-18&course=${courseId}`
  await page.goto(url)
  await controlled(page)
  const student = page.getByText('Omar', { exact: true })
  await expect(student).toBeVisible()
  await expect.poll(() => deployment.counts.connections).toBe(1)
  await page.evaluate(async () => {
    localStorage.setItem('deployment-fixture-pending', 'saved')
    const registration = await navigator.serviceWorker.ready
    registration.addEventListener(
      'updatefound',
      () => {
        const worker = registration.installing
        worker?.addEventListener('statechange', () => {
          if (worker.state === 'redundant') document.documentElement.dataset.failedPrecache = 'true'
        })
      },
      { once: true },
    )
  })

  deployment.deploy({ breakPrecache: true })
  await expect.poll(() => deployment.counts.failedPrecache).toBeGreaterThan(0)
  await expect(page.locator('html')).toHaveAttribute('data-failed-precache', 'true', {
    timeout: 15000,
  })
  await expect(version(page)).toHaveAttribute('content', deployment.initialVersion)
  await expect(page.getByText('تم تحديث التطبيق', { exact: true })).toHaveCount(0)
  expect(deployment.counts.navigations).toBe(1)

  await context.setOffline(true)
  await page.reload()
  await expect(version(page)).toHaveAttribute('content', deployment.initialVersion)
  await expect(page).toHaveURL(url)
  expect(deployment.counts.navigations).toBe(1)

  // A loaded notebook defers automatic reloads to protect edits. Observe the
  // replacement controller separately from loading the repaired shell.
  await expect(student).toBeVisible()
  await page.evaluate(() => {
    navigator.serviceWorker.addEventListener(
      'controllerchange',
      () => {
        document.documentElement.dataset.workerChanged = 'true'
      },
      { once: true },
    )
  })
  const { connections, workerRequests } = deployment.counts
  deployment.deploy()
  await context.setOffline(false)
  await expect.poll(() => deployment.counts.connections).toBeGreaterThan(connections)
  await expect.poll(() => deployment.counts.workerRequests).toBeGreaterThan(workerRequests)
  await expect(page.locator('html')).toHaveAttribute('data-worker-changed', 'true', {
    timeout: 15000,
  })
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.state))
    .toBe('activated')
  await expect(version(page)).toHaveAttribute('content', deployment.initialVersion)
  await expect(page).toHaveURL(url)
  await page.reload()
  await expect(version(page)).toHaveAttribute('content', deployment.nextVersion, { timeout: 15000 })
  await expect(page.getByText('تم تحديث التطبيق', { exact: true })).toBeVisible()
  await expect(page).toHaveURL(url)
  expect(deployment.counts.navigations).toBe(2)
  expect(await page.evaluate(() => localStorage.getItem('deployment-fixture-pending'))).toBe(
    'saved',
  )
  await context.setOffline(true)
  await page.reload()
  await expect(version(page)).toHaveAttribute('content', deployment.nextVersion)
  await expect(page.getByText('تم تحديث التطبيق', { exact: true })).toHaveCount(0)
  const previous = await page.evaluate(async (previousVersion) => {
    const prefix = 'wartaq-%2F-'
    const keys = (await caches.keys()).filter((key) => key.startsWith(prefix))
    const previousKey = prefix + previousVersion
    const icon = keys.includes(previousKey)
      ? await (await caches.open(previousKey)).match('./favicon.svg')
      : undefined
    return { keys, icon: await icon?.text() }
  }, deployment.initialVersion)
  expect(previous.keys.sort()).toEqual(
    [`wartaq-%2F-${deployment.initialVersion}`, `wartaq-%2F-${deployment.nextVersion}`].sort(),
  )
  expect(previous.icon).toContain(`fixture release ${deployment.initialVersion}`)
})

test('the public home opens without a socket and picks up updates when it comes online', async ({
  page,
  deployment,
}) => {
  await page.goto(deployment.origin)
  await controlled(page)
  await expect(page.locator('main h1')).toBeVisible()
  deployment.deploy()
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(version(page)).toHaveAttribute('content', deployment.nextVersion, { timeout: 15000 })
  expect(deployment.counts.socketAttempts).toBe(0)
})
