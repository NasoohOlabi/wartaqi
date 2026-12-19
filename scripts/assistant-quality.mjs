import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { buildReview, reviewWindow, stateSchema } from './assistant-quality-review.mjs'
import { DAY, parseTelegram, parseWebsite, readSources } from './assistant-quality-sources.mjs'

const errors = new Set([
  'usage',
  'state_invalid',
  'state_busy',
  'state_unavailable',
  'state_clock_invalid',
  'railway_cli_unavailable',
  'ssh_unavailable',
  'logs_unavailable',
  'website_incomplete',
  'website_limit',
  'website_metadata_invalid',
  'telegram_limit',
  'telegram_metadata_invalid',
])

function stateDirectory() {
  const root =
    process.platform === 'win32'
      ? process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
      : process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state')
  return join(root, 'wartaqi', 'assistant-quality')
}

async function loadState(path) {
  let bytes
  try {
    if ((await stat(path)).size > 32 * 1024 * 1024) throw new Error('state_invalid')
    bytes = await readFile(path, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw new Error(error.message === 'state_invalid' ? 'state_invalid' : 'state_unavailable')
  }
  try {
    return stateSchema.parse(JSON.parse(bytes))
  } catch {
    throw new Error('state_invalid')
  }
}

async function saveState(file, state) {
  const pending = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(pending, `${JSON.stringify(state)}\n`, { flag: 'wx', mode: 0o600, flush: true })
    await rename(pending, file)
  } catch {
    await rm(pending, { force: true }).catch(() => {})
    throw new Error('state_unavailable')
  }
}

async function collect(directory, action) {
  const lock = join(directory, 'collect.lock')
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await mkdir(lock, { mode: 0o700 })
  } catch (error) {
    throw new Error(error.code === 'EEXIST' ? 'state_busy' : 'state_unavailable')
  }
  try {
    return await action()
  } finally {
    await rmdir(lock).catch(() => {})
  }
}

function demo(now) {
  const observation = {
    provider: 'none',
    model: 'none',
    version: 'wartaq_agent_v1',
    tools: [],
    signal: 'clarification',
    intent: 'attendance_read',
    tokens: null,
    elapsed_ms: 10,
    route: 'deterministic',
    features: ['language_en', 'exact_date'],
  }
  const first = new Date(now - (9 * DAY) / 24).toISOString()
  const second = new Date(now - (8 * DAY) / 24).toISOString()
  const web = {
    ...observation,
    observed_at: first,
    updated_at: first,
    role: 'student',
    locale: 'en',
    build: null,
    repeated: false,
    rating: null,
    flagged: false,
    session_number: 1,
    turn_number: 1,
  }
  const followup = {
    ...web,
    observed_at: second,
    updated_at: second,
    turn_number: 2,
    features: ['language_en', 'relative_date', 'followup'],
  }
  const telegram = parseTelegram(
    JSON.stringify({
      timestamp: new Date(now - (36 * DAY) / 24).toISOString(),
      message: JSON.stringify({
        ...observation,
        message: 'wartaq_assistant_quality',
        channel: 'telegram',
        provider: 'openai',
        model: 'gpt-4.1-mini',
        route: 'inference',
        signal: 'provider_failure',
      }),
    }),
  )
  const unresolved = parseTelegram(
    JSON.stringify({
      timestamp: second,
      message: 'wartaq_assistant_quality',
      channel: 'telegram',
      ...observation,
      version: 'wartaq_agent_v4',
      signal: 'no_evidence',
      tools: ['get_course_attendance_view'],
    }),
  )
  const feedback = parseTelegram(
    JSON.stringify({
      timestamp: new Date(now - (7 * DAY) / 24).toISOString(),
      message: 'wartaq_assistant_quality',
      channel: 'telegram',
      event: 'feedback',
      rating: 'down',
      signal: 'no_evidence',
      intent: 'attendance_read',
      locale: 'ar',
    }),
  )
  return [
    ...parseWebsite(
      [web, followup, { complete: true }].map((row) => JSON.stringify(row)).join('\n'),
    ),
    telegram,
    unresolved,
    feedback,
  ]
}

async function main(args) {
  const [mode] = args
  if (args.length !== 1 || !['--collect', '--check-live', '--dry-run'].includes(mode)) {
    throw new Error('usage')
  }
  if (mode === '--dry-run') {
    const now = Date.now()
    return { mode: 'dry_run', ...buildReview(demo(now), reviewWindow(now), null).report }
  }

  const directory = stateDirectory()
  const file = join(directory, 'state.json')
  const review = async () => {
    const previous = await loadState(file)
    const window = reviewWindow(Date.now(), previous)
    const { report, next } = buildReview(readSources(window), window, previous)
    if (mode === '--collect') await saveState(file, next)
    return { mode: mode === '--collect' ? 'collect' : 'check_live', ...report }
  }
  return mode === '--collect' ? collect(directory, review) : review()
}

try {
  const report = await main(process.argv.slice(2))
  process.stdout.write(`${JSON.stringify(report)}\n`)
} catch (error) {
  const code = errors.has(error.message) ? error.message : 'review_unavailable'
  process.stderr.write(`${JSON.stringify({ error: code })}\n`)
  process.exitCode = 1
}
