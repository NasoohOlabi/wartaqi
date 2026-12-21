import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { checkOutageGate, checkOutageResults } from '../check-outage-results.mjs'
import { partitionCases } from './offline-matrix.mjs'
import { scenarios } from './offline-scenarios.mjs'

const [
  image,
  label,
  workersArg = '3',
  prefix = 'wartaq-perf',
  portArg = '48617',
  policy = 'strict',
  ...extra
] = process.argv.slice(2)
const workers = Number(workersArg)
const port = Number(portArg)
const filter = process.env.WARTAQ_PERF_OFFLINE_FILTER ?? '.'
const engine = process.env.WARTAQ_PERF_BROWSER ?? 'chromium'
const device = process.env.WARTAQ_PERF_OFFLINE_DEVICE ?? 'phone'
if (
  extra.length ||
  !image ||
  image.startsWith('-') ||
  !/^[a-z0-9-]+$/.test(label ?? '') ||
  !/^wartaq-perf(?:-[a-z0-9-]+)?$/.test(prefix) ||
  !Number.isInteger(port) ||
  port < 1024 ||
  port + workers * 2 > 65536 ||
  !['strict', 'gate'].includes(policy)
)
  throw new Error('Expected IMAGE LABEL [WORKERS PREFIX PORT strict|gate]')
if (policy === 'gate' && (filter !== '.' || engine !== 'chromium' || device !== 'phone'))
  throw new Error('Gate requires the complete phone Chromium matrix')

const { isolated, parallel } = partitionCases(scenarios, workers, new RegExp(filter))
const output = '.artifacts/performance/'
const root = output + label
const run = randomUUID()
const marker = `${root}.pending`
const stopFile = `${root}-${run}.stop`
const reports = []
const errors = []
let interrupted = false
let stopRequested

function interrupt() {
  if (interrupted) return
  interrupted = true
  stopRequested = writeFile(stopFile, run).catch((error) => {
    errors.push(String(error))
  })
}

async function runWorker(cases, index) {
  if (!cases.length || interrupted) return
  const worker = `${label}-${index}`
  const base = port + 2 * (index === 'isolated' ? 0 : index)
  let issue
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(
        process.platform === 'win32' ? 'powershell.exe' : 'pwsh',
        [
          '-NoProfile',
          '-File',
          'scripts/performance/run.ps1',
          '-Mode',
          'offline',
          '-Fixture',
          'large',
          '-Image',
          image,
          '-Label',
          worker,
          '-Worker',
          worker,
          '-ResourcePrefix',
          prefix,
          ...(process.env.WARTAQ_PERF_PASSWORD_PATH
            ? ['-PasswordPath', process.env.WARTAQ_PERF_PASSWORD_PATH]
            : []),
          '-AppPort',
          String(base),
          '-ProxyPort',
          String(base + 1),
        ],
        {
          stdio: 'inherit',
          windowsHide: true,
          // On POSIX, the coordinator handles interrupt and lets PowerShell finish its finally block.
          detached: process.platform !== 'win32',
          env: {
            ...process.env,
            WARTAQ_PERF_RUN: run,
            WARTAQ_PERF_SHARD: String(index),
            WARTAQ_PERF_WORKERS: String(workers),
            WARTAQ_PERF_STOP_FILE: stopFile,
          },
        },
      )
      child.once('error', reject)
      child.once('close', (code, signal) =>
        code === 0 ? resolve() : reject(new Error(`${worker} exited with ${signal ?? code}`)),
      )
    })
  } catch (error) {
    issue = String(error)
  }
  try {
    const report = JSON.parse(await readFile(`${output}${worker}-offline.json`, 'utf8'))
    if (report.run !== run) throw new Error('Report belongs to an earlier run')
    reports.push(report)
  } catch (error) {
    errors.push(`${worker}: ${error.message}`)
  }
  if (issue) errors.push(issue)
}

async function writeSummary() {
  const summary = { label, run, workers, filter, engine, device, reports, errors, interrupted }
  let failed = false
  let message
  try {
    if (errors.length || interrupted) throw new Error('Offline workers did not finish cleanly')
    const { results, failures, passed } = checkOutageResults(summary)
    message = `${passed}/${results.length} outage cases passed`
    if (policy === 'gate') checkOutageGate(summary)
    if (failures.length) {
      failed = true
      message += `. Failed: ${failures.map(({ id }) => id).join(', ')}`
    }
  } catch (error) {
    failed = true
    message = error.message
  }
  await writeFile(root + '-summary.json.tmp', JSON.stringify(summary, null, 2) + '\n')
  await rename(root + '-summary.json.tmp', root + '-summary.json')
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(
      process.env.GITHUB_STEP_SUMMARY,
      `### Offline capability audit\n\n${message}\n`,
    )
  console.log(message)
  for (const error of errors) console.error(error)
  if (failed) process.exitCode = 1
}

await mkdir(output, { recursive: true })
await writeFile(marker, run, { flag: 'wx' })
process.on('SIGINT', interrupt)
process.on('SIGTERM', interrupt)
try {
  await runWorker(isolated, 'isolated')
  const outcomes = await Promise.allSettled(parallel.map(runWorker))
  for (const outcome of outcomes)
    if (outcome.status === 'rejected') errors.push(String(outcome.reason))
} catch (error) {
  errors.push(String(error))
} finally {
  try {
    await writeSummary()
  } finally {
    await stopRequested
    await rm(stopFile, { force: true })
    await rm(marker)
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', interrupt)
  }
}
