import { expect, test } from '@playwright/test'
import { startDeploymentFixture } from './deploymentFixture'

test('a prepared public build restarts offline after Cache Storage eviction', async ({
  context,
  page,
}) => {
  const deployment = await startDeploymentFixture()
  try {
    await context.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'en'))
    const app = deployment.origin + '/?page=app&tab=attendance'
    await page.goto(app)
    await page.evaluate(() => navigator.serviceWorker.ready)
    await expect
      .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
      .toBe(true)
    await page.evaluate(async () => {
      for (const key of await caches.keys()) await caches.delete(key)
    })

    await context.setOffline(true)
    const restart = await context.newPage()
    const response = await restart.goto(app)
    expect(response?.fromServiceWorker()).toBe(true)
    await expect(restart).toHaveURL(app)
    await expect(restart.locator('meta[name="wartaq-asset-version"]')).toHaveAttribute(
      'content',
      deployment.initialVersion,
    )
    // The React bundle also loaded from the backup. A signed-out device sees
    // recovery UI and has no access to notebook contents.
    await expect(restart.getByRole('button', { name: 'Try again' })).toBeVisible()
    await expect(restart.locator('main')).toBeVisible()
    expect(
      await restart.evaluate(async () => {
        try {
          await fetch('/api/notebook')
          return false
        } catch {
          return true
        }
      }),
    ).toBe(true)
  } finally {
    await context.setOffline(false)
    await deployment.close()
  }
})
