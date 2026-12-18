import { createHash } from 'node:crypto'

import { z } from 'zod'

import { DAY, TTL, rating } from './assistant-quality-sources.mjs'

const hour = DAY / 24
const overlap = 2 * hour
const abandonmentDelay = 6 * hour
const failures = new Set([
  'provider_failure',
  'rate_limited',
  'wrong_tool',
  'invalid',
  'unavailable',
])
const clarifying = new Set(['clarification', 'clarification_loop'])
const baseIssues = new Set([
  ...failures,
  'unsupported',
  'denied',
  'no_evidence',
  'clarification_loop',
  'likely_dissatisfaction',
])
const issue = z.enum([
  ...baseIssues,
  'repeated_request',
  'possible_abandonment',
  'negative_feedback',
])
const timestamp = z.int().nonnegative()
export const stateSchema = z.strictObject({
  version: z.literal(1),
  through: timestamp,
  seen: z.record(
    z.string().regex(/^[0-9a-f]{64}$/),
    z.strictObject({
      rating,
      issues: z.array(issue).max(issue.options.length),
    }),
  ),
})

export function reviewWindow(now, previous) {
  if (previous?.through > now) throw new Error('state_clock_invalid')
  const retention = now - TTL
  const since = previous ? previous.through - overlap : now - DAY
  return {
    from: Math.max(retention, Math.min(since, now - 2 * DAY)),
    until: now,
    since: Math.max(retention, since),
    retentionGap: previous ? previous.through < retention : false,
  }
}

function identity(row) {
  // The view's ordinals can change every time its seven-day horizon moves.
  return createHash('sha256')
    .update(
      JSON.stringify([
        row.channel,
        row.observed_at,
        row.role,
        row.locale,
        row.provider,
        row.model,
        row.version,
        row.tools,
        row.signal,
        row.intent,
        row.tokens,
        row.elapsed_ms,
        row.route,
        row.features,
      ]),
    )
    .digest('hex')
}

function annotate(rows, until) {
  const seen = new Set()
  const sessions = new Map()
  const turns = []
  for (const row of rows) {
    if (row.event === 'feedback') continue
    const observed = Date.parse(row.observed_at)
    if (observed >= until || observed < until - TTL) continue
    const key = identity(row)
    if (seen.has(key)) continue
    seen.add(key)
    const turn = { row, key, observed, issues: [], prior: [] }
    if (baseIssues.has(row.signal)) turn.issues.push(row.signal)
    if (row.repeated || row.signal === 'repeat') turn.issues.push('repeated_request')
    if (row.rating === 'down') turn.issues.push('negative_feedback')
    turns.push(turn)
    if (row.channel === 'website') {
      const session = sessions.get(row.session_number) ?? []
      session.push(turn)
      sessions.set(row.session_number, session)
    }
  }
  for (const session of sessions.values()) {
    session.sort((a, b) => a.row.turn_number - b.row.turn_number)
    for (const [index, turn] of session.entries()) {
      turn.prior = session.slice(Math.max(0, index - 2), index).map(({ row }) => row)
      const previous = turn.prior.at(-1)
      if (
        clarifying.has(turn.row.signal) &&
        previous &&
        clarifying.has(previous.signal) &&
        ((previous.intent === turn.row.intent && turn.row.intent !== 'unknown') ||
          turn.row.features.includes('followup') ||
          turn.row.repeated) &&
        !turn.issues.includes('clarification_loop')
      ) {
        turn.issues.push('clarification_loop')
      }
      if (
        index === session.length - 1 &&
        clarifying.has(turn.row.signal) &&
        turn.observed + abandonmentDelay <= until
      ) {
        turn.issues.push('possible_abandonment')
      }
    }
  }
  return turns
}

function reactionsInRetention(rows, until) {
  const reactions = new Map()
  for (const row of rows) {
    if (row.event !== 'feedback') continue
    const observed = Date.parse(row.observed_at)
    if (observed >= until || observed < until - TTL) continue
    const key = createHash('sha256')
      .update(
        JSON.stringify([
          row.channel,
          row.event,
          row.observed_at,
          row.rating,
          row.intent,
          row.signal,
          row.locale,
        ]),
      )
      .digest('hex')
    reactions.set(key, { row, observed })
  }
  return reactions
}

function count(counts, key) {
  counts.set(key, (counts.get(key) ?? 0) + 1)
}

function ranked(counts) {
  return [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
}

function summarize(turns, reactions) {
  const issues = new Map()
  const signals = new Map()
  const feedback = { up: 0, down: 0 }
  let failuresFound = 0
  let unresolvedAnswers = 0
  for (const { row, issues: observedIssues } of turns) {
    const unresolved = row.version !== 'wartaq_agent_v1' && row.signal === 'no_evidence'
    if (failures.has(row.signal) || unresolved) failuresFound += 1
    if (unresolved) unresolvedAnswers += 1
    if (row.rating) feedback[row.rating] += 1
    count(signals, row.signal)
    for (const label of observedIssues) count(issues, label)
  }
  for (const { row } of reactions) {
    if (row.rating === 'cleared') continue
    feedback[row.rating] += 1
    if (row.rating === 'down') count(issues, 'negative_feedback')
  }
  return {
    turns: turns.length,
    failures: failuresFound,
    unresolved_answers: unresolvedAnswers,
    failure_rate_basis_points: turns.length
      ? Math.round((failuresFound / turns.length) * 10_000)
      : null,
    feedback,
    signals: Object.fromEntries(ranked(signals)),
    issues: Object.fromEntries(ranked(issues)),
  }
}

function period(turns, reactions, from, until) {
  const inWindow = turns.filter(({ observed }) => observed >= from && observed < until)
  const ratings = [...reactions.values()].filter(
    ({ observed }) => observed >= from && observed < until,
  )
  return {
    all: summarize(inWindow, ratings),
    website: summarize(
      inWindow.filter(({ row }) => row.channel === 'website'),
      [],
    ),
    telegram: summarize(
      inWindow.filter(({ row }) => row.channel === 'telegram'),
      ratings,
    ),
  }
}

function safeTurn(row) {
  return {
    intent: row.intent,
    route: row.route,
    signal: row.signal,
    version: row.version,
    provider: row.provider,
    model: row.model,
    tools: row.tools,
    features: [...new Set(row.features)].sort(),
  }
}

export function buildReview(rows, window, previous) {
  const { since, until, retentionGap } = window
  const turns = annotate(rows, until)
  const reactions = reactionsInRetention(rows, until)
  const current = period(turns, reactions, until - DAY, until)
  const prior = period(turns, reactions, until - 2 * DAY, until - DAY)
  const next = { version: 1, through: until, seen: {} }
  const patterns = new Map()
  const findings = { website: new Map(), telegram: new Map() }
  const feedbackChanges = new Map()
  const telegramFeedbackChanges = new Map()
  let backlogFindings = 0

  for (const { row, key, observed, issues, prior: preceding } of turns) {
    const before = previous?.seen[key]
    const updated = Date.parse(row.updated_at)
    for (const label of issues) {
      const becameEligible =
        label === 'possible_abandonment'
          ? observed + abandonmentDelay
          : label === 'negative_feedback'
            ? updated
            : observed
      if (becameEligible < since || before?.issues.includes(label)) continue
      if (becameEligible < until - DAY) backlogFindings += 1
      count(findings[row.channel], label)
      const pattern = {
        channel: row.channel,
        issue: label,
        turns: [...preceding, row].map(safeTurn),
      }
      count(patterns, JSON.stringify(pattern))
    }
    if ((before?.rating ?? null) !== row.rating && (before || updated >= since)) {
      count(feedbackChanges, row.rating ?? 'cleared')
    }
    const agedOutOfClarification =
      issues.includes('possible_abandonment') && observed + abandonmentDelay >= since
    if (
      (issues.length || row.rating || before) &&
      (updated >= since || agedOutOfClarification || before)
    ) {
      next.seen[key] = { issues, rating: row.rating }
    }
  }

  for (const [key, { row, observed }] of reactions) {
    const before = previous?.seen[key]
    if (observed < since && !before) continue
    const issues = row.rating === 'down' ? ['negative_feedback'] : []
    next.seen[key] = { issues, rating: row.rating === 'cleared' ? null : row.rating }
    if (before) continue
    count(feedbackChanges, row.rating)
    count(telegramFeedbackChanges, row.rating)
    if (row.rating === 'down') {
      count(findings.telegram, 'negative_feedback')
      if (observed < until - DAY) backlogFindings += 1
      count(
        patterns,
        JSON.stringify({
          channel: 'telegram',
          issue: 'negative_feedback',
          rating_context: { signal: row.signal, intent: row.intent, locale: row.locale },
        }),
      )
    }
  }

  const currentRate = current.all.failure_rate_basis_points
  const priorRate = prior.all.failure_rate_basis_points
  return {
    report: {
      window_end: new Date(until).toISOString(),
      review_since: new Date(since).toISOString(),
      retention_gap: retentionGap,
      current_24h: current,
      previous_24h: prior,
      failure_rate_change_basis_points:
        currentRate === null || priorRate === null ? null : currentRate - priorRate,
      new_findings: Object.fromEntries(
        Object.entries(findings).map(([channel, counts]) => [
          channel,
          Object.fromEntries(ranked(counts)),
        ]),
      ),
      backlog_findings: backlogFindings,
      feedback_changes: Object.fromEntries(ranked(feedbackChanges)),
      telegram_feedback_changes: Object.fromEntries(ranked(telegramFeedbackChanges)),
      patterns: ranked(patterns)
        .slice(0, 12)
        .map(([pattern, count]) => ({ ...JSON.parse(pattern), count })),
    },
    next,
  }
}
