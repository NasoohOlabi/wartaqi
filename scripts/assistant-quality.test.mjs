import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { buildReview, reviewWindow, stateSchema } from './assistant-quality-review.mjs'
import { DAY, parseTelegram, parseWebsite, readSources } from './assistant-quality-sources.mjs'

const now = Date.parse('2026-12-13T16:00:00.000Z')
const hour = DAY / 24
const at = (hours) => new Date(now + hours * hour).toISOString()
const timestamp = at(-12)
const observation = {
  provider: 'openai',
  model: 'gpt-6-luna',
  version: 'wartaq_agent_v1',
  tools: ['get_my_attendance'],
  signal: 'ok',
  intent: 'attendance_read',
  tokens: 22,
  elapsed_ms: 10,
  route: 'inference',
  features: ['language_ar', 'weekday', 'correction', 'month_name', 'mixed_language'],
}
const telegram = { ...observation, message: 'wartaq_assistant_quality', channel: 'telegram' }
const wrapped = (payload, timestamp = at(-12)) =>
  JSON.stringify({ timestamp, level: 'error', message: JSON.stringify(payload) })
const telegramFeedback = {
  message: telegram.message,
  channel: 'telegram',
  event: 'feedback',
  rating: 'down',
  locale: 'ar',
  signal: 'ok',
  intent: 'attendance_read',
}
const website = {
  ...observation,
  observed_at: timestamp,
  updated_at: timestamp,
  role: 'student',
  locale: 'ar',
  build: 'a'.repeat(40),
  rating: null,
  repeated: false,
  flagged: false,
  session_number: 1,
  turn_number: 1,
}
const webOutput = (...rows) =>
  [...rows, { complete: true }].map((row) => JSON.stringify(row)).join('\n')

test('accepts each supported assistant model on both channels', () => {
  for (const model of [
    'gpt-6-luna',
    'gpt-6.1-terra',
    'gpt-6.2-sol',
    'gpt-6.2-astra',
    'gpt-6.3-astra',
  ]) {
    const config = { provider: 'openai', model }
    assert.equal(parseWebsite(webOutput({ ...website, ...config }))[0].model, model)
    assert.equal(parseTelegram(wrapped({ ...telegram, ...config })).model, model)
  }
})

test('distinguishes upstream rate limits from failures to understand the request', () => {
  const rows = parseWebsite(webOutput({ ...website, signal: 'rate_limited', flagged: true }))
  const log = parseTelegram(wrapped({ ...telegram, signal: 'rate_limited' }))
  const { report } = buildReview([...rows, log], reviewWindow(now), null)
  assert.deepEqual(report.new_findings.website, { rate_limited: 1 })
  assert.deepEqual(report.new_findings.telegram, { rate_limited: 1 })
  assert.equal(report.current_24h.all.failures, 2)
})

test('accepts student report metadata on both channels without admitting report contents', () => {
  const report = {
    version: 'wartaq_agent_v4',
    tools: ['find_students', 'get_student_details'],
    features: ['language_ar', 'student_reference', 'report'],
    intent: 'attendance_report',
  }
  const [site] = parseWebsite(webOutput({ ...website, ...report }))
  const bot = parseTelegram(wrapped({ ...telegram, ...report }))
  assert.deepEqual(site.tools, report.tools)
  assert.deepEqual(bot.features, report.features)
  for (const extra of [{ html: '<p>Private</p>' }, { version: 'wartaq_agent_v99' }]) {
    assert.throws(() => parseWebsite(webOutput({ ...website, ...report, ...extra })))
    assert.throws(() => parseTelegram(wrapped({ ...telegram, ...report, ...extra })))
  }
})

test('reports an unresolved Telegram attendance lookup without failing empty results or a first clarification', () => {
  const rows = [
    { version: 'wartaq_agent_v3', signal: 'no_evidence', tools: ['get_course_attendance_view'] },
    { version: 'wartaq_agent_v3', signal: 'clarification', tools: ['list_courses'] },
    { version: 'wartaq_agent_v3', signal: 'ok', tools: ['get_course_attendance_view'] },
    { version: 'wartaq_agent_v1', signal: 'no_evidence', tools: ['get_course_attendance_view'] },
  ].map((row, index) => parseTelegram(wrapped({ ...telegram, ...row }, at(-12 + index))))
  const { report } = buildReview(rows, reviewWindow(now), null)
  assert.deepEqual(report.new_findings.telegram, { no_evidence: 2 })
  assert.equal(report.current_24h.telegram.turns, 4)
  assert.equal(report.current_24h.telegram.failures, 1)
  assert.equal(report.current_24h.telegram.unresolved_answers, 1)
  assert.equal(report.current_24h.telegram.failure_rate_basis_points, 2500)
})

test('Telegram feedback contributes findings once without becoming a turn', () => {
  const downAt = at(-25)
  const down = parseTelegram(wrapped(telegramFeedback, downAt))
  assert.deepEqual(parseTelegram(JSON.stringify({ timestamp: downAt, ...telegramFeedback })), down)
  const turn = parseTelegram(wrapped(telegram, at(-28)))
  const previous = buildReview([turn], reviewWindow(now - 2 * DAY), null).next
  const { report, next } = buildReview([turn, down, down], reviewWindow(now, previous), previous)
  assert.deepEqual(report.new_findings.telegram, { negative_feedback: 1 })
  assert.equal(report.backlog_findings, 1)
  assert.equal(report.current_24h.telegram.turns, 0)
  assert.equal(report.previous_24h.telegram.turns, 1)
  assert.equal(report.previous_24h.telegram.failures, 0)
  assert.deepEqual(report.previous_24h.telegram.feedback, { up: 0, down: 1 })
  assert.deepEqual(report.feedback_changes, { down: 1 })
  assert.deepEqual(report.telegram_feedback_changes, { down: 1 })
  assert.deepEqual(report.patterns[0].rating_context, {
    intent: 'attendance_read',
    signal: 'ok',
    locale: 'ar',
  })
  assert.ok(stateSchema.safeParse(next).success)

  const up = parseTelegram(wrapped({ ...telegramFeedback, rating: 'up' }, at(0.5)))
  const clear = parseTelegram(wrapped({ ...telegramFeedback, rating: 'cleared' }, at(1)))
  const later = now + 2 * hour
  const rerun = buildReview([down, up, clear, clear], reviewWindow(later, next), next)
  assert.deepEqual(rerun.report.new_findings.telegram, {})
  assert.deepEqual(rerun.report.telegram_feedback_changes, { cleared: 1, up: 1 })
  assert.deepEqual(rerun.report.current_24h.telegram.feedback, { up: 1, down: 0 })
  assert.equal(rerun.report.current_24h.telegram.turns, 0)
  assert.deepEqual(rerun.report.current_24h.telegram.issues, {})
  const overlap = buildReview([up, clear], reviewWindow(later + hour, rerun.next), rerun.next)
  assert.deepEqual(overlap.report.telegram_feedback_changes, {})
})

test('uses fixed read-only Railway commands and scope and accepts both JSON log envelopes', () => {
  const calls = []
  const window = reviewWindow(now)
  const events = readSources({ from: window.until - DAY, until: window.until }, (args, input) => {
    calls.push({ args, input })
    return args[0] === 'ssh' ? webOutput(website) : `${wrapped(telegram)}\n`
  })
  assert.equal(events.length, 2)
  const [ssh, logs] = calls
  for (const { args } of calls) {
    assert.deepEqual(args.slice(1, 5), [
      '--project',
      'c6fef2bc-da82-436b-b359-7a6bff9ff753',
      '--environment',
      'production',
    ])
  }
  assert.deepEqual(ssh.args.slice(5), [
    '--service',
    'Postgres',
    '--',
    'psql',
    '-X',
    '-qAt',
    '-U',
    'postgres',
    '-d',
    'railway',
    '-v',
    'ON_ERROR_STOP=1',
    '-f',
    '-',
  ])
  assert.match(ssh.input, /^BEGIN READ ONLY;/)
  assert.deepEqual(
    [...ssh.input.matchAll(/\bFROM public\.\w+/g)].map(([value]) => value),
    ['FROM public.assistant_quality_review'],
  )
  assert.doesNotMatch(ssh.input, /chat_id|feedback_id|message_index|\bSELECT \*/i)
  assert.deepEqual(logs.args.slice(5, 11), [
    '--service',
    'wartaq-telegram',
    '--deployment',
    '--json',
    '--filter',
    'wartaq_assistant_quality',
  ])
  assert.ok(logs.args.includes('--since') && logs.args.includes('--until'))
  assert.equal(logs.input, undefined)
  assert.deepEqual(parseTelegram(JSON.stringify({ timestamp, ...telegram })), events[1])
})

test('rejects free text, unknown labels and malformed responses with fixed errors', () => {
  const privateText = 'synthetic secret https://example.test/secret?token=example'
  for (const payload of [
    { ...website, secret: privateText },
    { ...website, tools: [privateText] },
    { ...website, build: privateText },
    { ...website, version: privateText },
    { ...website, rating: 'invalid' },
    { ...website, updated_at: at(-13) },
  ]) {
    assert.throws(() => parseWebsite(webOutput(payload)), { message: 'website_metadata_invalid' })
  }
  assert.throws(() => parseWebsite(privateText), { message: 'website_incomplete' })
  assert.throws(() => parseWebsite(`${privateText}\n${webOutput()}`), {
    message: 'website_metadata_invalid',
  })
  for (const payload of [
    { ...telegram, arguments: privateText },
    { ...telegram, model: privateText },
    { ...telegram, features: [privateText] },
    { ...telegram, message: privateText },
    { ...telegram, elapsed_ms: -10 },
    { ...telegramFeedback, role: 'teacher' },
    { ...telegramFeedback, message_id: 1 },
    { ...telegramFeedback, rating: privateText },
    { ...telegramFeedback, intent: privateText },
    { ...telegramFeedback, locale: privateText },
  ]) {
    assert.throws(() => parseTelegram(wrapped(payload)), { message: 'telegram_metadata_invalid' })
  }
  assert.throws(() => parseTelegram(privateText), { message: 'telegram_metadata_invalid' })
  assert.throws(() => parseTelegram(JSON.stringify({ timestamp, ...telegram, privateText })), {
    message: 'telegram_metadata_invalid',
  })
  const outerMetadata = parseTelegram(
    JSON.stringify({ timestamp, message: JSON.stringify(telegram), privateText }),
  )
  assert.doesNotMatch(JSON.stringify(outerMetadata), /synthetic secret/)
})

test('compares periods and detects repeats, loops and possible website abandonment without identifiers', () => {
  const web = parseWebsite(
    webOutput(
      { ...website, signal: 'clarification' },
      {
        ...website,
        observed_at: at(-11),
        updated_at: at(-11),
        turn_number: 2,
        signal: 'clarification',
        repeated: true,
      },
      {
        ...website,
        observed_at: at(-36),
        updated_at: at(-36),
        session_number: 2,
        signal: 'provider_failure',
      },
    ),
  )
  const log = parseTelegram(wrapped({ ...telegram, signal: 'clarification' }))
  const { report, next } = buildReview([...web, log, log], reviewWindow(now), null)
  assert.deepEqual(report.new_findings.website, {
    clarification_loop: 1,
    possible_abandonment: 1,
    repeated_request: 1,
  })
  assert.deepEqual(report.new_findings.telegram, {})
  assert.equal(report.current_24h.telegram.turns, 1)
  assert.equal(report.previous_24h.all.failures, 1)
  assert.equal(report.failure_rate_change_basis_points, -10_000)
  assert.equal(report.patterns[0].turns.length, 2)
  assert.ok(stateSchema.safeParse(next).success)
  assert.doesNotMatch(
    JSON.stringify({ report, next }),
    /session_number|turn_number|observed_at|updated_at|a{40}/,
  )
})

test('finds delayed abandonment and missed runs while suppressing duplicates after ordinal changes', () => {
  const initial = { ...website, observed_at: at(-2), updated_at: at(-2), signal: 'clarification' }
  const first = buildReview(parseWebsite(webOutput(initial)), reviewWindow(now), null)
  assert.deepEqual(first.report.new_findings.website, {})
  const shifted = { ...initial, session_number: 17 }
  const missed = { ...website, observed_at: at(1), updated_at: at(1), signal: 'wrong_tool' }
  const later = now + 3 * DAY
  const next = buildReview(
    parseWebsite(webOutput(shifted, missed)),
    reviewWindow(later, first.next),
    first.next,
  )
  assert.equal(next.report.backlog_findings, 2)
  assert.deepEqual(next.report.new_findings.website, { possible_abandonment: 1, wrong_tool: 1 })
  const rerun = buildReview(
    parseWebsite(webOutput({ ...shifted, session_number: 4 }, missed)),
    reviewWindow(later + hour, next.next),
    next.next,
  )
  assert.deepEqual(rerun.report.new_findings.website, {})
  assert.equal(reviewWindow(later + 8 * DAY, next.next).retentionGap, true)
})

test('reflects superseded and cleared ratings without reissuing an unchanged finding', () => {
  const bad = { ...website, signal: 'wrong_tool', rating: 'down' }
  const first = buildReview(parseWebsite(webOutput(bad)), reviewWindow(now), null)
  assert.equal(first.report.new_findings.website.negative_feedback, 1)
  const secondTime = now + hour
  const up = { ...bad, rating: 'up', updated_at: at(0.5) }
  const second = buildReview(
    parseWebsite(webOutput(up)),
    reviewWindow(secondTime, first.next),
    first.next,
  )
  assert.deepEqual(second.report.feedback_changes, { up: 1 })
  assert.deepEqual(second.report.new_findings.website, {})
  assert.deepEqual(second.report.current_24h.website.feedback, { up: 1, down: 0 })
  const cleared = { ...up, rating: null, updated_at: at(1.5) }
  const third = buildReview(
    parseWebsite(webOutput(cleared)),
    reviewWindow(now + 2 * hour, second.next),
    second.next,
  )
  assert.deepEqual(third.report.feedback_changes, { cleared: 1 })
  assert.deepEqual(third.report.current_24h.website.issues, { wrong_tool: 1 })
})

test('accounts for feedback on an otherwise clean turn outside the comparison windows', () => {
  const old = { ...website, observed_at: at(-72), updated_at: at(-72) }
  const first = buildReview(parseWebsite(webOutput(old)), reviewWindow(now), null)
  const rated = { ...old, rating: 'up', updated_at: at(0.5) }
  const second = buildReview(
    parseWebsite(webOutput(rated)),
    reviewWindow(now + hour, first.next),
    first.next,
  )
  assert.deepEqual(second.report.feedback_changes, { up: 1 })
  assert.deepEqual(second.report.new_findings.website, {})
  assert.equal(second.report.current_24h.website.turns, 0)
  const third = buildReview(
    parseWebsite(webOutput(rated)),
    reviewWindow(now + 2 * hour, second.next),
    second.next,
  )
  assert.deepEqual(third.report.feedback_changes, {})
})

test('paginates capped time intervals and does not silently advance on an incomplete website response', () => {
  let logsCalls = 0
  const rows = readSources({ from: now - DAY, until: now }, ([command]) => {
    if (command === 'ssh') return webOutput()
    logsCalls += 1
    return logsCalls === 1 ? `${wrapped(telegram)}\n`.repeat(500) : wrapped(telegram)
  })
  assert.equal(logsCalls, 3)
  assert.equal(rows.length, 2)
  assert.throws(() => readSources(reviewWindow(now), () => ''), { message: 'website_incomplete' })
})

test('offline CLI dry run needs no Railway binary and leaves no state', () => {
  const home = mkdtempSync(join(tmpdir(), 'wartaq-quality-test-'))
  const cli = fileURLToPath(new URL('./assistant-quality.mjs', import.meta.url))
  try {
    const env = { ...process.env, PATH: '', LOCALAPPDATA: home, XDG_STATE_HOME: home }
    const result = spawnSync(process.execPath, [cli, '--dry-run'], { env, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(JSON.parse(result.stdout).mode, 'dry_run')
    const invalid = spawnSync(process.execPath, [cli, '--synthetic-secret'], {
      env,
      encoding: 'utf8',
    })
    assert.equal(invalid.status, 1)
    assert.equal(invalid.stdout, '')
    assert.deepEqual(JSON.parse(invalid.stderr), { error: 'usage' })
    assert.equal(existsSync(join(home, 'wartaqi')), false)
  } finally {
    rmdirSync(home)
  }
})
