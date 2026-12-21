import { deepEqual, equal, match, throws } from 'node:assert/strict'
import { test } from 'node:test'
import { renderReport } from './benchmark-report.mjs'
import { parseProcessMemory } from './notebook-memory.mjs'
import {
  navSlotsRetained,
  signInWaitMs,
  staffTabCoverage,
  summarize,
} from './staff-tabs-metrics.mjs'

test('reads web PID memory and rejects an incomplete proc sample', () => {
  const proc = 'Rss: 32000 kB\nAnonymous: 24000 kB\nVmRSS: 31900 kB\nVmHWM: 33000 kB\nThreads: 8'
  deepEqual(parseProcessMemory(proc), {
    rssKiB: 32000,
    anonymousKiB: 24000,
    vmHwmKiB: 33000,
    threads: 8,
  })
  throws(() => parseProcessMemory(proc.replace('Anonymous:', 'Missing:')))
})

test('sign-in cooldown accounts for time already spent in the previous context', () => {
  equal(signInWaitMs(2, 0, 3, 10_000), 0)
  equal(signInWaitMs(3, 6_999.5, 3, 10_000), 3001)
  equal(signInWaitMs(3, 10_001, 3, 10_000), 0)
})

test('navigation slot checks detect a moved or missing tab', () => {
  const controls = [{ key: 'courses' }, { key: 'attendance' }]
  const startBoxes = { courses: [0, 0, 100, 50], attendance: [100, 0, 200, 50] }
  const retained = (endBoxes) => navSlotsRetained({ startBoxes, endBoxes }, controls, 1)
  equal(retained({ ...startBoxes, courses: [1, 0, 101, 50] }), true)
  equal(retained({ ...startBoxes, courses: [2, 0, 102, 50] }), false)
  equal(retained({ courses: startBoxes.courses }), false)
})

test('staff tab reports preserve partial coverage and exclude missed timings from percentiles', () => {
  const sample = {
    transition: 'students-to-attendance',
    maxMovementPx: 2,
    flashes: { skeleton: 0, loading: 1, blank: 0 },
    reads: [{ status: 200 }],
    navSlotsRetained: false,
  }
  const summary = summarize([
    { ...sample, readyMs: 120 },
    { ...sample, readyMs: 30, navSlotsRetained: true },
    { ...sample, readyMs: null },
  ])
  deepEqual(summary, [
    {
      transition: 'students-to-attendance',
      attempted: 3,
      timed: 2,
      p50Ms: 30,
      p95Ms: 120,
      maxMovementPx: 2,
      skeletonFlashes: 0,
      loadingFlashes: 3,
      blankFlashes: 0,
      reads: 3,
      navSlotChanges: 2,
    },
  ])
  const staffTabs = {
    protocol: 'wartaq-staff-tabs-v1',
    fixture: 'large',
    activeStudents: 480,
    summary,
    configurations: [
      {
        device: 'desktop',
        language: 'en',
        viewport: { width: 1440, height: 900 },
        summary,
        error: '<missed>',
      },
    ],
    screenshots: [],
  }
  const { transitions, passed } = staffTabCoverage(staffTabs).configurations[0]
  deepEqual(transitions, [{ transition: 'students-to-attendance', attempted: 3, timed: 2 }])
  equal(passed, false)
  const html = renderReport(
    {
      label: 'staff-tab-test',
      manifest: { stages: [{ name: 'staff-tabs', report: 'staff-tabs.json', status: 'failed' }] },
      metrics: { staffTabs },
    },
    null,
    '',
  )
  match(html, /href="staff-tabs.json"/)
  match(html, /2 \/ 3/)
  match(html, /&lt;missed&gt;/)
})
