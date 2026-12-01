import { mkdir, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, errors, type Browser } from '@playwright/test'
import { z } from 'zod'
import { startDeploymentFixture } from '../../e2e/deploymentFixture'

const args = z
  .tuple([
    z.string().min(1),
    z.string().regex(/^[a-z0-9-]+$/),
    z.coerce.number().int().min(1).max(25),
  ])
  .parse([process.argv[2], process.argv[3], process.argv[4] ?? 5])
const [assets, label, repetitions] = args
const rolloutTimeoutMs = 5_000

async function sample(browser: Browser, signedIn: boolean) {
  const deployment = await startDeploymentFixture(assets)
  const context = await browser.newContext()
  try {
    if (signedIn) await context.addCookies([deployment.cookie])
    const page = await context.newPage()
    const started = performance.now()
    await page.goto(deployment.origin, { waitUntil: 'domcontentloaded' })
    await page.locator('main h1').waitFor({ state: 'visible' })
    const visibleMs = Math.round(performance.now() - started)
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller))
    // Let registration, precache and the optional socket handshake settle before deployment.
    await delay(1000)
    const startup = { ...deployment.counts }
    if (!signedIn) return { signedIn, visibleMs, startup }

    const published = deployment.deploy()
    const updateMs = await page
      .locator(`meta[name="wartaq-asset-version"][content="${deployment.nextVersion}"]`)
      .waitFor({ state: 'attached', timeout: rolloutTimeoutMs })
      .then(
        () => Math.round(performance.now() - published),
        (error: unknown) => {
          if (error instanceof errors.TimeoutError) return null
          throw error
        },
      )
    const update = {
      ms: updateMs,
      requests: deployment.counts.requests - startup.requests,
      bodyBytes: deployment.counts.bytes - startup.bytes,
      workerRequests: deployment.counts.workerRequests - startup.workerRequests,
      reloads: deployment.counts.navigations - startup.navigations,
    }
    return { signedIn, visibleMs, startup, update }
  } finally {
    await context.close()
    await deployment.close()
  }
}

const browser = await chromium.launch()
const samples = []
try {
  for (let run = 0; run < repetitions; run++) {
    samples.push(await sample(browser, false), await sample(browser, true))
  }
} finally {
  await browser.close()
}

const output = '.artifacts/performance'
const report = JSON.stringify(
  { label, browser: browser.version(), rolloutTimeoutMs, samples },
  null,
  2,
)
await mkdir(output, { recursive: true })
const path = `${output}/${label}-deployment-sync.json`
await writeFile(path, report + '\n', { flag: 'wx' })
process.stdout.write(`${path}\n`)
