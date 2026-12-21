import assert from 'node:assert/strict'
import test from 'node:test'
import { checkOutageGate } from '../scripts/check-outage-results.mjs'
import { expectedSteps, partitionCases, protocol } from '../scripts/performance/offline-matrix.mjs'
import { scenarios } from '../scripts/performance/offline-scenarios.mjs'

function fixture() {
  const summary = {
    label: 'ci',
    run: 'test-run',
    workers: 3,
    filter: '.',
    engine: 'chromium',
    device: 'phone',
    errors: [],
    reports: [],
  }
  const { isolated, parallel } = partitionCases(scenarios, summary.workers, /./)
  for (const [shard, cases] of [
    ['isolated', isolated],
    ...parallel.map((cases, index) => [String(index), cases]),
  ]) {
    if (!cases.length) continue
    summary.reports.push({
      protocol,
      label: `ci-${shard}`,
      run: summary.run,
      shard,
      engine: summary.engine,
      device: summary.device,
      fixture: 'large',
      browser: '1.0',
      imageId: 'test-image',
      errors: [],
      requests: [],
      selected: cases.length,
      complete: true,
      passed: cases.length,
      results: cases.map((testCase) => ({
        id: testCase.id,
        passed: true,
        steps: expectedSteps(testCase).map(([name, budgetMs]) => ({
          name,
          budgetMs,
          elapsedMs: 42,
          passed: true,
        })),
      })),
    })
  }
  return summary
}

test('filtering and worker count preserve case identity, fixture index and scenario grouping', () => {
  const full = partitionCases(scenarios, 1, /./).parallel[0]
  const { isolated, parallel } = partitionCases(scenarios, 3, /./)
  assert.deepEqual(
    [...isolated, ...parallel.flat()].map(({ index }) => index).sort((a, b) => a - b),
    full.map(({ index }) => index),
  )
  const filtered = partitionCases(scenarios, 3, /attendance-write\/reconnect/)
  assert.deepEqual(
    filtered.parallel.flat(),
    full.filter(({ id }) => id === 'attendance-write/reconnect'),
  )
  assert.ok(isolated.every(({ scenario }) => scenario.runAlone))
  assert.ok(parallel.every((cases) => cases.length))
  assert.throws(() => partitionCases(scenarios, 0, /./), /1 and 12/)
  assert.throws(() => partitionCases(scenarios, 3, /not-a-case/), /no cases/)
})

test('the gate accepts only a complete passing matrix for this run', () => {
  const summary = fixture()
  const total = scenarios.reduce((total, { modes }) => total + modes.length, 0)
  assert.deepEqual(checkOutageGate(summary), { passed: total, total })
  assert.throws(
    () => checkOutageGate({ ...summary, filter: 'attendance' }),
    /complete phone Chromium/,
  )
  assert.throws(
    () => checkOutageGate({ ...summary, reports: summary.reports.slice(1) }),
    /Missing offline shard/,
  )
  assert.throws(() => checkOutageGate({ ...summary, interrupted: true }), /setup or cleanup/)
  assert.throws(() => checkOutageGate({ ...summary, errors: ['exit 1'] }), /setup or cleanup/)
  assert.throws(() => checkOutageGate({ ...summary, run: 'stale' }), /unexpected run/)
  summary.reports.push(summary.reports[0])
  assert.throws(() => checkOutageGate(summary), /duplicate offline shard/)
})

test('incomplete steps, false positive timings, and actual failures fail the gate', () => {
  const summary = fixture()
  const shard = summary.reports[0]
  const result = shard.results[0]
  const [setup, exercise] = result.steps
  result.steps = [setup]
  assert.throws(() => checkOutageGate(summary), /Invalid offline result/)
  result.steps = [setup, { ...exercise, elapsedMs: exercise.budgetMs + 1 }]
  assert.throws(() => checkOutageGate(summary), /Invalid offline result/)
  result.steps[1].passed = false
  result.passed = false
  shard.passed--
  assert.throws(() => checkOutageGate(summary), /outage cases passed.*Failed:/)
  shard.complete = false
  assert.throws(() => checkOutageGate(summary), /Incomplete offline shard/)
})
