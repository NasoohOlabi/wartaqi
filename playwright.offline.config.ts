import { readFileSync } from 'node:fs'

import { defineConfig } from '@playwright/test'
import { z } from 'zod'

import online from './playwright.config'

const separator = ' :: '
const selectedIds = z
  .object({
    selected: z.array(z.object({ id: z.string().min(1) })).min(1),
  })
  .parse(JSON.parse(readFileSync(new URL('./docs/offline-coverage.json', import.meta.url), 'utf8')))
  .selected.map((entry) => entry.id)

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function grepTitle(id: string) {
  const splitAt = id.indexOf(separator)
  const file = id.slice(0, splitAt)
  const title = id.slice(splitAt + separator.length)
  if (splitAt <= 0 || title.length === 0 || file.includes('/') || file.includes('\\'))
    throw new Error(`Offline case id must be "file.spec.ts :: title": ${id}`)
  return `${file} ${title}`
}

const knownTitles = selectedIds.map((id) => escapeRegExp(grepTitle(id))).join('|')
const projects = online.projects
if (!projects) throw new Error('Playwright config has no projects')

export default defineConfig({
  ...online,
  // Wartaqi has no mobile-landscape project. Drop that project if one is added later.
  projects: projects.filter((project) => project.name !== 'mobile-landscape'),
  grep: new RegExp(`(?:^| )(?:${knownTitles})$|@offline\\b`),
  metadata: { offline: true },
  outputDir: '.artifacts/offline-test-results',
  reporter: [
    ['list'],
    ['json', { outputFile: '.artifacts/offline-playwright.json' }],
    ['html', { outputFolder: '.artifacts/offline-playwright-report', open: 'never' }],
  ],
  use: { ...online.use, trace: 'retain-on-failure' },
})
