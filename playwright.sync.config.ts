import { defineConfig } from '@playwright/test'

// Each run starts its own loopback server and signs in two synthetic users.
// The ordinary UI suite still runs this journey once on desktop Chromium.
if (!process.env.TEST_RAILWAY_DATABASE_URL)
  throw new Error('Set TEST_RAILWAY_DATABASE_URL to a disposable migrated database')

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/workspace-sync.spec.ts',
  workers: 1,
  outputDir: '.artifacts/workspace-sync',
  reporter: 'list',
  use: { trace: 'off', screenshot: 'off', video: 'off' },
  projects: (['chromium', 'webkit', 'firefox'] as const).map((browserName) => ({
    name: browserName,
    use: { browserName },
  })),
})
