import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { partitionCases, readShard } from './performance/offline-matrix.mjs'
import { scenarios } from './performance/offline-scenarios.mjs'

export function checkOutageResults({
  reports,
  label,
  run,
  workers,
  filter = '.',
  engine = 'chromium',
  device = 'phone',
}) {
  if (
    !Array.isArray(reports) ||
    typeof run !== 'string' ||
    !run ||
    typeof label !== 'string' ||
    !/^[a-z0-9-]+$/.test(label)
  )
    throw new Error('Invalid offline run identity')
  const { isolated, parallel } = partitionCases(scenarios, workers, new RegExp(filter))
  const shards = [
    ['isolated', isolated],
    ...parallel.map((cases, index) => [String(index), cases]),
  ].filter(([, cases]) => cases.length)
  const parsed = new Map()
  for (const report of reports) {
    const planned = shards.find(([shard]) => shard === report?.shard)
    if (!planned || parsed.has(report.shard))
      throw new Error(`Unexpected or duplicate offline shard ${report?.shard}`)
    const [shard, cases] = planned
    parsed.set(
      shard,
      readShard(report, cases, {
        label: `${label}-${shard}`,
        run,
        shard,
        engine,
        device,
        fixture: 'large',
      }),
    )
  }
  for (const [shard] of shards)
    if (!parsed.has(shard)) throw new Error(`Missing offline shard ${shard}`)
  const snapshots = [...parsed.values()]
  if (new Set(snapshots.map(({ browser }) => browser)).size !== 1)
    throw new Error('Offline shards used different browser versions')
  if (new Set(snapshots.map(({ imageId }) => imageId)).size !== 1)
    throw new Error('Offline shards used different web images')
  const results = snapshots.flatMap(({ results }) => results)
  const failures = results.filter(({ passed }) => !passed)
  return { results, failures, passed: results.length - failures.length }
}

export function checkOutageGate(summary) {
  if (summary.filter !== '.' || summary.engine !== 'chromium' || summary.device !== 'phone')
    throw new Error('The CI gate requires the complete phone Chromium matrix')
  if (summary.errors?.length || summary.interrupted)
    throw new Error('Offline worker setup or cleanup failed')
  const { failures, passed, results } = checkOutageResults(summary)
  if (failures.length)
    throw new Error(
      `${passed}/${results.length} outage cases passed. Failed: ${failures.map(({ id }) => id).join(', ')}`,
    )
  return { passed, total: results.length }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, ...extra] = process.argv.slice(2)
  if (!file || extra.length) throw new Error('Expected the offline summary JSON path')
  const { passed, total } = checkOutageGate(JSON.parse(await readFile(file, 'utf8')))
  console.log(`${passed}/${total} outage cases passed`)
}
