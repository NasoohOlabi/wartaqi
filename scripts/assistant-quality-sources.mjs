import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'

import { z } from 'zod'

const project = 'c6fef2bc-da82-436b-b359-7a6bff9ff753'
const target = ['--project', project, '--environment', 'production']
const marker = 'wartaq_assistant_quality'
const websiteLimit = 50_000
const logLimit = 500
export const DAY = 24 * 60 * 60 * 1000
export const TTL = 7 * DAY

const sql = `BEGIN READ ONLY;
SET LOCAL statement_timeout = '30s';
SELECT row_to_json(review) FROM (
  SELECT to_char(observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS observed_at,
         to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
         role, locale, provider, model, version, build, tools, signal, intent,
         tokens, elapsed_ms, route, features, repeated, rating, flagged, session_number, turn_number
  FROM public.assistant_quality_review
  LIMIT ${websiteLimit + 1}
) AS review;
COMMIT;
SELECT '{"complete":true}';
`

const tools = z.enum([
  'get_account',
  'get_profile',
  'get_my_attendance',
  'list_courses',
  'find_students',
  'get_student_details',
  'get_course_attendance_view',
  'get_course_workflow',
  'get_notebook_history',
  'export_course_report',
  'update_profile',
  'update_student',
  'sync_attendance',
  'sync_student',
  'append_events',
  'save_student',
  'create_student_in_course',
  'save_course',
  'set_course_status',
  'set_course_thresholds',
  'save_enrollment',
  'save_grades',
  'save_grade_decision',
  'set_handbook_received',
])
const feature = z.enum([
  'language_en',
  'language_ar',
  'exact_date',
  'relative_date',
  'date_range',
  'course_reference',
  'student_reference',
  'own_attendance',
  'count_requested',
  'file_requested',
  'status_requested',
  'has_context',
  'followup',
  'repeated_question',
  'dissatisfaction_cue',
  'guidance_requested',
  'write_requested',
  'approval',
  'report',
  'weekday',
  'correction',
  'month_name',
  'mixed_language',
])
// Retain historical labels for read-only reports over pre-retirement events.
const observation = z.object({
  provider: z.enum(['none', 'openai', 'lm_studio']),
  model: z.enum([
    'none',
    'custom',
    'gpt-6-luna',
    'gpt-6.1-terra',
    'gpt-6.2-sol',
    'gpt-6.2-astra',
    'gpt-6.3-astra',
    'gpt-4.1',
    'gpt-4.1-mini',
    'gpt-4.1-nano',
    'gpt-4o',
    'gpt-4o-mini',
    'gpt-5',
    'gpt-5-mini',
    'gpt-5-nano',
    'prism-ml/bonsai-27b',
  ]),
  version: z.enum(['wartaq_agent_v1', 'wartaq_agent_v3', 'wartaq_agent_v4']),
  tools: z.array(tools).max(16),
  signal: z.enum([
    'ok',
    'unsupported',
    'provider_failure',
    'rate_limited',
    'denied',
    'no_evidence',
    'clarification',
    'clarification_loop',
    'repeat',
    'likely_dissatisfaction',
    'wrong_tool',
    'invalid',
    'unavailable',
  ]),
  intent: z.enum([
    'attendance_read',
    'attendance_write',
    'attendance_report',
    'courses',
    'enrollment',
    'grades',
    'students',
    'notes',
    'account',
    'help',
    'unknown',
  ]),
  tokens: z.int().min(0).max(0xffffffff).nullable(),
  elapsed_ms: z.int().min(0).max(0xffffffff),
  route: z.enum(['help', 'deterministic', 'inference']),
  features: z.array(feature).max(24),
})

const timestamp = z.iso.datetime({ offset: true }).max(35)
export const rating = z.enum(['up', 'down']).nullable()
const role = z.enum(['administrator', 'teacher', 'student'])
const locale = z.enum(['en', 'ar'])
const website = observation
  .extend({
    observed_at: timestamp,
    updated_at: timestamp,
    role,
    locale,
    build: z
      .string()
      .regex(/^(?:[0-9a-f]{16}|[0-9a-f]{40})$/)
      .nullable(),
    repeated: z.boolean(),
    rating,
    flagged: z.boolean(),
    session_number: z.int().positive(),
    turn_number: z.int().positive(),
  })
  .strict()
const telegram = observation
  .extend({
    message: z.literal(marker),
    channel: z.literal('telegram'),
  })
  .strict()
const telegramFeedback = telegram
  .pick({ message: true, channel: true, intent: true, signal: true })
  .extend({
    event: z.literal('feedback'),
    rating: z.enum(['up', 'down', 'cleared']),
    locale,
  })
const logEnvelope = z.object({ timestamp, message: z.string().max(4096) })
const logMetadata = {
  timestamp,
  level: z.enum(['info', 'warn', 'error', 'debug', 'trace']).optional(),
  severity: z.enum(['info', 'warn', 'error', 'debug', 'trace']).optional(),
}
const telegramPayload = z.union([telegram, telegramFeedback])
const flatLog = z.union([telegram.extend(logMetadata), telegramFeedback.extend(logMetadata)])
const completion = z.strictObject({ complete: z.literal(true) })

function json(line) {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

function validate(schema, input, failure) {
  const parsed = schema.safeParse(input)
  if (!parsed.success) throw new Error(failure)
  return parsed.data
}

function lines(output) {
  return output.split(/\r?\n/).filter((line) => line.trim())
}

export function parseWebsite(output) {
  const records = lines(output)
  const last = records.pop()
  if (!completion.safeParse(json(last)).success) throw new Error('website_incomplete')
  if (records.length > websiteLimit) throw new Error('website_limit')
  return records.map((line) => {
    const row = validate(website, json(line), 'website_metadata_invalid')
    if (Date.parse(row.updated_at) < Date.parse(row.observed_at)) {
      throw new Error('website_metadata_invalid')
    }
    return { ...row, channel: 'website' }
  })
}

export function parseTelegram(line) {
  const input = json(line)
  const { timestamp: observed_at, message } = validate(
    logEnvelope,
    input,
    'telegram_metadata_invalid',
  )
  // Railway may wrap stdout/stderr JSON as message text or promote its fields.
  const payload =
    message === marker
      ? validate(flatLog, input, 'telegram_metadata_invalid')
      : validate(telegramPayload, json(message), 'telegram_metadata_invalid')
  if ('event' in payload) {
    const { channel, event, intent, signal, rating, locale } = payload
    return { channel, event, intent, signal, rating, locale, observed_at }
  }
  const row = validate(observation, payload, 'telegram_metadata_invalid')
  return {
    ...row,
    channel: 'telegram',
    observed_at,
    updated_at: observed_at,
    repeated: row.signal === 'repeat' || row.features.includes('repeated_question'),
    rating: null,
  }
}

function railwayExecutable() {
  if (process.platform !== 'win32') return 'railway'
  for (const directory of process.env.PATH?.split(delimiter) ?? []) {
    if (!directory) continue
    for (const suffix of ['railway.exe', 'node_modules/@railway/cli/bin/railway.exe']) {
      const path = join(directory.replace(/^"|"$/g, ''), suffix)
      if (existsSync(path)) return path
    }
  }
  throw new Error('railway_cli_unavailable')
}

function runRailway(args, input) {
  const result = spawnSync(railwayExecutable(), args, {
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
    timeout: 45_000,
    maxBuffer: 32 * 1024 * 1024,
  })
  if (result.status !== 0 || result.error) throw new Error(`${args[0]}_unavailable`)
  return result.stdout
}

export function readSources({ from, until }, run = runRailway) {
  const web = parseWebsite(
    run(
      [
        'ssh',
        ...target,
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
      ],
      sql,
    ),
  )

  let requests = 0
  function readLogs(start, end) {
    requests += 1
    if (requests > 64) throw new Error('telegram_limit')
    const page = lines(
      run([
        'logs',
        ...target,
        '--service',
        'wartaq-telegram',
        '--deployment',
        '--json',
        '--filter',
        marker,
        '--since',
        new Date(start - 1).toISOString(),
        '--until',
        new Date(end).toISOString(),
        '--lines',
        String(logLimit),
      ]),
    )
    if (page.length < logLimit) return page.map(parseTelegram)
    const middle = Math.floor((start + end) / 2)
    if (middle <= start) throw new Error('telegram_limit')
    return [...readLogs(start, middle), ...readLogs(middle, end)]
  }

  const logs = []
  for (let start = from; start < until; start += DAY) {
    logs.push(...readLogs(start, Math.min(start + DAY, until)))
    if (logs.length > websiteLimit) throw new Error('telegram_limit')
  }
  return [...web, ...logs]
}
