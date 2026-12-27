import { defineConfig, devices } from '@playwright/test'

import { z } from 'zod'

const port = z.coerce
  .number()
  .int()
  .min(1024)
  .max(65535)
  .parse(process.env.PLAYWRIGHT_PORT ?? 4173)
const origin = `http://127.0.0.1:${port}`

export default defineConfig({
  testDir: './e2e',
  // Concurrent Chromium instances have exhausted the Windows paging file.
  workers: process.platform === 'win32' ? 1 : 2,
  outputDir: '.artifacts/test-results',
  reporter: [['list'], ['html', { outputFolder: '.artifacts/playwright-report', open: 'never' }]],
  use: {
    baseURL: origin,
    // The existing English workflows start with an explicit language choice.
    storageState: {
      cookies: [],
      origins: [{ origin, localStorage: [{ name: 'halaqa-language-preference', value: 'en' }] }],
    },
    trace: process.env.PLAYWRIGHT_RETAIN_FAILURES_ONLY === '1' ? 'retain-on-failure' : 'on',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['iPhone 13'], defaultBrowserType: 'chromium' } },
  ],
  webServer: {
    command: `npm run preview -- --mode verification --port ${port} --strictPort`,
    url: origin,
    reuseExistingServer: false,
  },
})
