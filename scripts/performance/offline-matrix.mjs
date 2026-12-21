import { z } from 'zod'

export const protocol = 'wartaq-offline-v1'
export const budgets = { actionMs: 1000, restartMs: 6000, syncMs: 12000, setupMs: 20000 }

export function partitionCases(scenarios, workers, filter) {
  if (!Number.isInteger(workers) || workers < 1 || workers > 12)
    throw new Error('Choose between 1 and 12 offline workers')
  if (new Set(scenarios.map(({ id }) => id)).size !== scenarios.length)
    throw new Error('Duplicate offline scenario ID')

  let index = 0
  const isolated = []
  const parallel = Array.from({ length: workers }, () => [])
  let next = 0
  for (const scenario of scenarios) {
    const cases = scenario.modes
      .map((mode) => ({ id: `${scenario.id}/${mode}`, scenario, mode, index: index++ }))
      .filter(({ id }) => filter.test(id))
    if (!cases.length) continue
    if (workers > 1 && scenario.runAlone) isolated.push(...cases)
    else parallel[next++ % workers].push(...cases)
  }
  if (!index || ![isolated, ...parallel].some((cases) => cases.length))
    throw new Error('The offline filter selected no cases')
  return { isolated, parallel }
}

export function expectedSteps({ scenario, mode }) {
  return [
    ['prepare', budgets.setupMs],
    ['exercise', mode === 'offline' ? budgets.restartMs : budgets.actionMs],
    ...(scenario.persist && mode === 'reconnect' ? [['restart', budgets.restartMs]] : []),
    ...(mode !== 'offline' ? [['recover', budgets.syncMs]] : []),
  ]
}

const stepSchema = z.looseObject({
  name: z.string().min(1),
  elapsedMs: z.number().int().nonnegative(),
  budgetMs: z.number().int().positive(),
  passed: z.boolean(),
  error: z.string().optional(),
})

const reportSchema = z.looseObject({
  protocol: z.literal(protocol),
  label: z.string(),
  run: z.string().nullable(),
  shard: z.string(),
  engine: z.enum(['chromium', 'firefox', 'webkit']),
  device: z.enum(['phone', 'desktop']),
  fixture: z.enum(['small', 'large']),
  browser: z.string().nullable(),
  imageId: z.string().nullable(),
  complete: z.boolean(),
  errors: z.array(z.string()),
  requests: z.array(z.unknown()),
  results: z.array(
    z.looseObject({ id: z.string(), passed: z.boolean(), steps: z.array(stepSchema).min(1) }),
  ),
  selected: z.number().int().positive(),
  passed: z.number().int().nonnegative(),
})

export function readShard(input, cases, identity) {
  const report = reportSchema.parse(input)
  for (const key of ['label', 'run', 'shard', 'engine', 'device', 'fixture']) {
    if (report[key] !== identity[key]) throw new Error(`Offline shard has an unexpected ${key}`)
  }
  if (
    !report.complete ||
    !report.browser ||
    !report.imageId ||
    report.errors.length ||
    report.selected !== cases.length ||
    report.results.length !== cases.length
  )
    throw new Error('Incomplete offline shard')

  for (const [index, result] of report.results.entries()) {
    const testCase = cases[index]
    if (result.id !== testCase.id)
      throw new Error(`Unexpected offline case ${result.id} at position ${index + 1}`)
    const expected = expectedSteps(testCase)
    const valid = result.steps.every((step, position) => {
      const [name, budget] = expected[position] ?? []
      return (
        step.name === name &&
        step.budgetMs === budget &&
        step.passed === (!step.error && step.elapsedMs <= step.budgetMs)
      )
    })
    const passed =
      result.steps.length === expected.length && result.steps.every((step) => step.passed)
    if (!valid || result.passed !== passed || (!passed && result.steps.at(-1).passed))
      throw new Error(`Invalid offline result ${result.id}`)
  }
  if (report.passed !== report.results.filter(({ passed }) => passed).length)
    throw new Error('Invalid offline pass count')
  return report
}
