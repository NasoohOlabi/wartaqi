import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

import { z } from 'zod'

const root = new URL('../', import.meta.url)
const separator = ' :: '

function isCaseId(value) {
  const splitAt = value.indexOf(separator)
  if (splitAt <= 0) return false
  const file = value.slice(0, splitAt)
  const title = value.slice(splitAt + separator.length)
  if (!/^[\w.-]+\.spec\.ts$/.test(file)) return false
  if (title.length === 0 || title.trim() !== title) return false
  if (/[\r\n*?]/.test(value)) return false
  return true
}

const caseId = z.string().refine(isCaseId, {
  message: 'case id must be "file.spec.ts :: title" and cannot contain a wildcard',
})
const evidence = z.string().trim().min(1)
const benchmark = z.array(z.string().min(1)).optional()
const classification = z
  .object({
    selected: z.array(z.object({ id: caseId, evidence, benchmark }).strict()).min(1),
    mapped: z.array(z.object({ id: caseId, offline: caseId, evidence, benchmark }).strict()),
    excluded: z
      .array(
        z
          .object({
            kind: z.enum(['online-fault', 'online-hold', 'unasserted']),
            reason: evidence,
            tests: z.array(caseId).min(1),
            benchmark,
          })
          .strict(),
      )
      .min(1),
  })
  .strict()

const spec = z.object({ file: z.string(), title: z.string() }).passthrough()
const suite = z.lazy(() =>
  z
    .object({
      specs: z.array(spec).default([]),
      suites: z.array(suite).default([]),
    })
    .passthrough(),
)
const report = z.object({ suites: z.array(suite) }).passthrough()

function exclusionLabel(kind) {
  switch (kind) {
    case 'online-fault':
    case 'online-hold':
    case 'unasserted':
      return kind
    default: {
      const unknown = kind
      throw new Error(`Unknown exclusion kind: ${String(unknown)}`)
    }
  }
}

function audit(online, offline, doc) {
  const errors = []
  const seen = new Map()
  function claim(id, where) {
    const previous = seen.get(id)
    if (previous) errors.push(`Duplicate classification for ${id}: ${previous} and ${where}`)
    else seen.set(id, where)
  }

  const selected = new Set(doc.selected.map((entry) => entry.id))
  for (const entry of doc.selected) claim(entry.id, 'selected')
  for (const entry of doc.mapped) claim(entry.id, 'mapped')
  for (const group of doc.excluded) {
    exclusionLabel(group.kind)
    for (const id of group.tests) claim(id, `excluded ${group.kind}`)
  }

  for (const id of online) {
    if (!seen.has(id)) errors.push(`Added case is unclassified: ${id}`)
  }
  for (const id of seen.keys()) {
    if (!online.has(id)) errors.push(`Deleted or renamed case is still classified: ${id}`)
  }
  for (const id of selected) {
    if (!offline.has(id)) errors.push(`Selected case is not in the offline project: ${id}`)
  }
  for (const id of offline) {
    if (!online.has(id))
      errors.push(`Offline project includes a case the online project does not list: ${id}`)
    if (!selected.has(id))
      errors.push(`Offline project includes a case that is not selected: ${id}`)
  }
  for (const entry of doc.mapped) {
    if (offline.has(entry.id))
      errors.push(`Mapped case also runs offline. Select it instead of mapping it: ${entry.id}`)
    if (!selected.has(entry.offline))
      errors.push(`Mapped evidence is not a selected offline case: ${entry.id} -> ${entry.offline}`)
  }
  for (const group of doc.excluded) {
    for (const id of group.tests) {
      if (offline.has(id)) errors.push(`Excluded case runs in the offline project: ${id}`)
    }
  }
  return errors
}

function sample() {
  return classification.parse({
    selected: [{ id: 'a.spec.ts :: alpha', evidence: 'Disconnects and keeps the queued mark.' }],
    mapped: [
      {
        id: 'b.spec.ts :: beta',
        offline: 'a.spec.ts :: alpha',
        evidence: 'Alpha reloads this attendance while disconnected.',
      },
    ],
    excluded: [
      {
        kind: 'online-fault',
        reason: 'The browser stays online and blocks storage.',
        tests: ['c.spec.ts :: gamma'],
      },
      {
        kind: 'online-hold',
        reason: 'The browser stays online while delivery is held.',
        tests: ['d.spec.ts :: delta'],
      },
      {
        kind: 'unasserted',
        reason: 'No selected case asserts this screen.',
        tests: ['e.spec.ts :: epsilon'],
      },
    ],
  })
}

function assertIncludes(errors, text) {
  if (!errors.some((error) => error.includes(text)))
    throw new Error(`Self-test missed ${text}:\n${errors.join('\n')}`)
}

function assertSelfTest() {
  const doc = sample()
  const online = new Set([
    'a.spec.ts :: alpha',
    'b.spec.ts :: beta',
    'c.spec.ts :: gamma',
    'd.spec.ts :: delta',
    'e.spec.ts :: epsilon',
  ])
  const offline = new Set(['a.spec.ts :: alpha'])
  const clean = audit(online, offline, doc)
  if (clean.length) throw new Error(`Self-test baseline failed:\n${clean.join('\n')}`)

  assertIncludes(
    audit(new Set([...online, 'f.spec.ts :: added']), offline, doc),
    'Added case is unclassified',
  )
  assertIncludes(
    audit(new Set([...online].filter((id) => id !== 'e.spec.ts :: epsilon')), offline, doc),
    'Deleted or renamed case is still classified',
  )
  const renamed = audit(
    new Set(
      [...online]
        .filter((id) => id !== 'e.spec.ts :: epsilon')
        .concat('e.spec.ts :: epsilon renamed'),
    ),
    offline,
    doc,
  )
  assertIncludes(renamed, 'Added case is unclassified')
  assertIncludes(renamed, 'Deleted or renamed case is still classified')

  const duplicate = classification.parse({
    ...doc,
    excluded: doc.excluded.map((group, index) =>
      index === 0 ? { ...group, tests: ['a.spec.ts :: alpha'] } : group,
    ),
  })
  assertIncludes(audit(online, offline, duplicate), 'Duplicate classification')
  assertIncludes(audit(online, new Set(), doc), 'Selected case is not in the offline project')
  assertIncludes(
    audit(online, new Set([...offline, 'f.spec.ts :: extra']), doc),
    'Offline project includes a case that is not selected',
  )
  const missingPointer = classification.parse({
    ...doc,
    mapped: [{ ...doc.mapped[0], offline: 'missing.spec.ts :: nowhere' }],
  })
  assertIncludes(
    audit(new Set([...online, 'missing.spec.ts :: nowhere']), offline, missingPointer),
    'Mapped evidence is not a selected offline case',
  )
  assertIncludes(
    audit(online, new Set([...offline, 'c.spec.ts :: gamma']), doc),
    'Excluded case runs in the offline project',
  )

  const rejected = [
    { selected: [{ id: 'a.spec.ts :: *', evidence: 'no' }], mapped: [], excluded: doc.excluded },
    {
      selected: doc.selected,
      mapped: [],
      excluded: [{ kind: 'catch-all', reason: 'everything else', tests: ['e.spec.ts :: epsilon'] }],
    },
    { ...doc, pattern: '*' },
    {
      ...doc,
      selected: [{ id: 'a.spec.ts :: alpha', evidence: '   ' }],
    },
  ]
  for (const value of rejected) {
    if (classification.safeParse(value).success)
      throw new Error(`Self-test accepted an invalid document: ${JSON.stringify(value)}`)
  }
}

function collect(group) {
  return [
    ...group.specs.map((entry) => `${entry.file}${separator}${entry.title}`),
    ...group.suites.flatMap(collect),
  ]
}

function list(config) {
  const json = execFileSync(
    process.execPath,
    [
      'node_modules/@playwright/test/cli.js',
      'test',
      '--config',
      config,
      '--project=chromium',
      '--list',
      '--reporter=json',
    ],
    {
      cwd: fileURLToPath(root),
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
      timeout: 60_000,
    },
  )
  const titles = report.parse(JSON.parse(json)).suites.flatMap(collect)
  if (new Set(titles).size !== titles.length)
    throw new Error(`Duplicate browser case title in ${config}`)
  if (titles.length === 0) throw new Error(`No browser cases listed for ${config}`)
  return new Set(titles)
}

async function assertBenchmarks(doc) {
  const ids = [
    ...doc.selected.flatMap((entry) => entry.benchmark ?? []),
    ...doc.mapped.flatMap((entry) => entry.benchmark ?? []),
    ...doc.excluded.flatMap((group) => group.benchmark ?? []),
  ]
  if (ids.length === 0) return
  let loaded
  try {
    loaded = await import(new URL('scripts/performance/offline-scenarios.mjs', root))
  } catch {
    throw new Error(
      `Benchmark ids are present, and scripts/performance/offline-scenarios.mjs is not available: ${ids.join(', ')}`,
    )
  }
  const scenarios = loaded.scenarios
  if (!Array.isArray(scenarios))
    throw new Error('scripts/performance/offline-scenarios.mjs must export scenarios')
  const known = new Set(scenarios.map((item) => item.id))
  for (const id of ids) {
    if (typeof id !== 'string' || !known.has(id))
      throw new Error(`Missing offline benchmark scenario: ${id}`)
  }
}

function countKind(doc, kind) {
  return doc.excluded
    .filter((group) => group.kind === kind)
    .reduce((total, group) => total + group.tests.length, 0)
}

async function writeReport(online, doc) {
  const lines = [
    '# Offline browser coverage',
    '',
    `${online.size} browser cases classified from the chromium project.`,
    '',
    `${doc.selected.length} selected cases run in the offline project.`,
    `${doc.mapped.length} online cases cite a selected case that already asserts the related offline outcome.`,
    `${countKind(doc, 'online-fault')} cases stay online because they block storage, a lock, or a restored batch.`,
    `${countKind(doc, 'online-hold')} cases stay online while a read or delivery is held.`,
    `${countKind(doc, 'unasserted')} cases stay online because no selected case asserts their outcome.`,
    '',
    '## Selected',
    '',
    ...doc.selected.flatMap((entry) => [`- \`${entry.id}\``, '', entry.evidence, '']),
    '## Mapped',
    '',
    ...doc.mapped.flatMap((entry) => [
      `- \`${entry.id}\``,
      '',
      `Selected case: \`${entry.offline}\``,
      '',
      entry.evidence,
      '',
    ]),
    '## Excluded',
    '',
  ]
  for (const group of doc.excluded) {
    lines.push(`### ${exclusionLabel(group.kind)}`, '', group.reason, '')
    for (const id of group.tests) lines.push(`- \`${id}\``)
    lines.push('')
  }
  const artifact = new URL('.artifacts/', root)
  await mkdir(artifact, { recursive: true })
  await writeFile(new URL('offline-coverage.md', artifact), lines.join('\n'))
}

assertSelfTest()

const online = list('playwright.config.ts')
const offline = list('playwright.offline.config.ts')
const doc = classification.parse(
  JSON.parse(await readFile(new URL('docs/offline-coverage.json', root), 'utf8')),
)
const errors = audit(online, offline, doc)
if (errors.length) {
  console.error(errors.join('\n'))
  process.exit(1)
}
await assertBenchmarks(doc)
await writeReport(online, doc)
console.log(
  `${online.size} browser cases classified, ${doc.selected.length} selected, ${doc.mapped.length} mapped, ${countKind(doc, 'online-fault')} online-fault, ${countKind(doc, 'online-hold')} online-hold, ${countKind(doc, 'unasserted')} unasserted.`,
)
