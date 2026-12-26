import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve, relative, isAbsolute } from 'node:path'
import { Pool, type PoolClient } from 'pg'
import { z } from 'zod'

// Provider sessions and signing keys deliberately stay on the old host.
const baseTables = [
  {
    name: 'neon_auth.user',
    columns: ['id', 'name', 'email', 'emailVerified', 'image', 'createdAt', 'updatedAt'],
  },
  {
    name: 'neon_auth.account',
    columns: ['id', 'accountId', 'providerId', 'userId', 'password', 'createdAt', 'updatedAt'],
  },
  {
    name: 'public.teachers',
    columns: ['id', 'auth_user_id', 'name', 'active', 'access_mode', 'expires_at'],
  },
  { name: 'public.students', columns: ['id', 'name', 'teacher_id', 'group_name', 'active'] },
  {
    name: 'public.app_accounts',
    columns: ['auth_user_id', 'role', 'teacher_id', 'student_id', 'active', 'expires_at'],
  },
  {
    name: 'public.events',
    columns: [
      'id',
      'sequence',
      'teacher_id',
      'student_id',
      'actor',
      'client_time',
      'received_at',
      'payload',
    ],
  },
] as const
const courseTables = [
  { name: 'public.courses', columns: ['id', 'name'] },
  {
    name: 'public.course_enrollments',
    columns: ['id', 'course_id', 'student_id', 'level', 'practical', 'theory'],
  },
] as const
const invitationColumns = [
  'invitation_request_id',
  'invitation_username',
  'invitation_phone',
  'invitation_birth_date',
  'invitation_requires_setup',
] as const
const gradeReceiptTable = {
  name: 'public.grade_sync_receipts',
  columns: ['request_id', 'fingerprint'],
} as const
const contactPhoneColumns = [
  'personal_phone',
  'father_phone',
  'mother_phone',
  'other_phone',
  'other_phone_label',
]
type Version = Backup['version']
function tablesFor(version: Version) {
  if (version < 3) return [...baseTables]
  return [
    ...baseTables.slice(0, -1),
    ...courseTables,
    baseTables[baseTables.length - 1],
    ...(version >= 14 ? [gradeReceiptTable] : []),
  ]
}
function columnsFor(
  table: ReturnType<typeof tablesFor>[number],
  version: Version,
): readonly string[] {
  const editColumns = version >= 15 ? ['edit_time', 'edit_id'] : []
  if (table.name === 'public.app_accounts' && version >= 12)
    return [
      ...table.columns,
      ...invitationColumns,
      ...(version >= 13 ? ['verified_phone'] : []),
      ...(version >= 16 ? ['password_is_temporary'] : []),
    ]
  if (table.name === 'public.teachers' && version >= 17)
    return [...table.columns, 'roster_phone', 'roster_managed']
  if (table.name === 'public.students' && version >= 2)
    return [
      ...table.columns,
      'first_name',
      'last_name',
      ...(version >= 6 ? ['whatsapp', 'location', 'birth_year'] : []),
      ...(version >= 18 ? ['father_name'] : []),
      ...(version >= 19 ? contactPhoneColumns : []),
      ...editColumns,
    ]
  if (table.name === 'public.courses' && version >= 5)
    return [
      ...table.columns,
      'open',
      ...(version >= 7 ? ['attendance_minimum', 'practical_minimum', 'theory_minimum'] : []),
      ...editColumns,
    ]
  if (table.name === 'public.course_enrollments' && version >= 4)
    return [
      ...table.columns,
      'active',
      ...(version >= 6 ? ['handbook_received'] : []),
      ...(version >= 9 ? ['notes'] : []),
      ...(version >= 10 ? ['grade_decisions'] : []),
      ...(version >= 11 ? ['teacher_id'] : []),
      ...editColumns,
    ]
  if (table.name === 'public.events' && version >= 3)
    return [...table.columns, 'enrollment_id', ...(version >= 15 ? ['edit_time'] : [])]
  return table.columns
}
const rowSchema = z.record(z.string(), z.json())
const backupSchema = z.strictObject({
  version: z.union([
    z.literal(1),
    z.literal(2),
    z.literal(3),
    z.literal(4),
    z.literal(5),
    z.literal(6),
    z.literal(7),
    z.literal(8),
    z.literal(9),
    z.literal(10),
    z.literal(11),
    z.literal(12),
    z.literal(13),
    z.literal(14),
    z.literal(15),
    z.literal(16),
    z.literal(17),
    z.literal(18),
    z.literal(19),
  ]),
  createdAt: z.iso.datetime(),
  tables: z.array(z.strictObject({ name: z.string(), rows: z.array(rowSchema) })),
})
type Backup = z.infer<typeof backupSchema>
const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"'
const sqlTable = (name: string) => name.split('.').map(quote).join('.')
function privateFile(path: string) {
  const result = resolve(path)
  const part = relative(resolve('.local'), result)
  if (!part || part.startsWith('..') || isAbsolute(part))
    throw new Error('Backup must be inside ignored .local/')
  return result
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value !== null && typeof value === 'object')
    return (
      '{' +
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => JSON.stringify(key) + ':' + canonical(item))
        .join(',') +
      '}'
    )
  return JSON.stringify(value)
}
function digest(rows: Backup['tables'][number]['rows']) {
  return createHash('sha256').update(rows.map(canonical).sort().join('\n')).digest('hex')
}
async function snapshot(db: PoolClient, version: Version): Promise<Backup> {
  const data: Backup = {
    version,
    createdAt: new Date().toISOString(),
    tables: [],
  }
  const packedColumn = await db.query(`SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'events' AND column_name = 'payload_packed'
  ) AS present`)
  const packed = z.object({ present: z.boolean() }).parse(packedColumn.rows[0]).present
  for (const table of tablesFor(version)) {
    const columns = columnsFor(table, version).map((column) =>
      table.name === 'public.events' && column === 'sequence'
        ? '"sequence"::text AS "sequence"'
        : table.name === 'public.events' && column === 'payload' && packed
          ? 'wartaq_event_payload(payload, payload_packed, student_id, enrollment_id) AS payload'
          : quote(column),
    )
    const result = await db.query(
      `SELECT row_to_json(item) AS row FROM (SELECT ${columns.join(',')} FROM ${sqlTable(table.name)}) item`,
    )
    data.tables.push({
      name: table.name,
      rows: z
        .array(z.object({ row: rowSchema }))
        .parse(result.rows)
        .map((entry) => entry.row),
    })
  }
  return data
}
function validateBackup(backup: Backup) {
  const tables = tablesFor(backup.version)
  if (backup.tables.length !== tables.length) throw new Error('Unexpected backup tables')
  for (const [index, table] of tables.entries()) {
    const saved = backup.tables[index]
    if (
      !saved ||
      saved.name !== table.name ||
      saved.rows.some((row) => {
        const columns = Object.keys(row).sort()
        const expected = columnsFor(table, backup.version)
        return canonical(columns) !== canonical([...expected].sort())
      })
    )
      throw new Error('Unexpected backup columns')
  }
  for (const row of backup.tables.find((table) => table.name === 'public.events')?.rows ?? []) {
    const sequence = row.sequence
    if (typeof sequence === 'number' && Number.isSafeInteger(sequence) && sequence > 0)
      row.sequence = String(sequence)
    else if (
      typeof sequence !== 'string' ||
      !/^[1-9]\d*$/.test(sequence) ||
      BigInt(sequence) > 9223372036854775807n
    )
      throw new Error('Invalid event sequence in backup')
  }
  if (
    backup.version < 8 &&
    backup.tables
      .find((table) => table.name === 'public.students')
      ?.rows.some((row) => row.teacher_id === null)
  )
    throw new Error('Unassigned students require backup version 8')
  const accounts = backup.tables.find((table) => table.name === 'neon_auth.account')
  if (
    accounts?.rows.some(
      (row) =>
        row.providerId !== 'credential' ||
        typeof row.password !== 'string' ||
        !/^[a-f0-9]+:[a-f0-9]+$/.test(row.password),
    )
  )
    throw new Error('Unsupported credential provider or hash; migration stopped')
}
async function schemaVersion(db: PoolClient): Promise<Version> {
  const editSchema = await db.query(
    `SELECT count(*)::int AS count FROM information_schema.columns WHERE table_schema = 'public'
     AND ((table_name IN ('students', 'courses', 'course_enrollments') AND column_name IN ('edit_time', 'edit_id', 'edit_xid'))
       OR (table_name = 'events' AND column_name = 'edit_time'))`,
  )
  const editColumnCount = z
    .object({ count: z.union([z.literal(0), z.literal(10)]) })
    .parse(editSchema.rows[0]).count
  const result = await db.query(
    `SELECT
    to_regclass('public.grade_sync_receipts') IS NOT NULL AS grade_receipts,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'grade_sync_receipts') AS grade_receipt_columns,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'grade_sync_receipts' AND is_nullable = 'NO' AND ((column_name = 'request_id' AND data_type = 'uuid') OR (column_name = 'fingerprint' AND data_type = 'text'))) AS grade_receipt_fields,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'app_accounts' AND column_name = 'verified_phone' AND data_type = 'text' AND is_nullable = 'YES') AS verified_phone,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'app_accounts' AND column_name = 'password_is_temporary') AS temporary_password_column,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'app_accounts' AND column_name = 'password_is_temporary' AND data_type = 'boolean' AND is_nullable = 'NO' AND column_default = 'false') AS temporary_password,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'teachers' AND column_name IN ('roster_phone', 'roster_managed')) AS teacher_roster_columns,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'teachers' AND ((column_name = 'roster_phone' AND data_type = 'text' AND is_nullable = 'YES') OR (column_name = 'roster_managed' AND data_type = 'boolean' AND is_nullable = 'NO' AND column_default = 'false'))) AS teacher_roster_fields,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'app_accounts' AND column_name = ANY($1::text[])) AS invitation_columns,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'app_accounts' AND (
      (is_nullable = 'YES' AND ((column_name = 'invitation_request_id' AND data_type = 'uuid')
       OR (column_name IN ('invitation_username', 'invitation_phone') AND data_type = 'text')
       OR (column_name = 'invitation_birth_date' AND data_type = 'date')))
      OR (column_name = 'invitation_requires_setup' AND data_type = 'boolean' AND is_nullable = 'NO' AND column_default = 'false')
    )) AS invitation_fields,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'course_enrollments' AND column_name = 'teacher_id') AS teacher_column,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'course_enrollments' AND column_name = 'teacher_id' AND data_type = 'uuid' AND is_nullable = 'YES') AS enrollment_teacher,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'course_enrollments' AND column_name = 'grade_decisions' AND data_type = 'jsonb' AND is_nullable = 'NO' AND column_default = '''[]''::jsonb') AS decisions,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'course_enrollments' AND column_name = 'grade_decisions') AS decisions_column,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'course_enrollments' AND column_name = 'notes' AND data_type = 'text' AND is_nullable = 'NO' AND column_default = '''''::text') AS notes,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'course_enrollments' AND column_name = 'notes') AS notes_column,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'teacher_id' AND is_nullable = 'YES') AS unassigned,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name IN ('first_name', 'last_name')) AS names,
    (SELECT count(*)::int FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('courses', 'course_enrollments')) AS courses,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND ((table_name = 'courses' AND column_name IN ('id', 'name')) OR (table_name = 'course_enrollments' AND column_name IN ('id', 'course_id', 'student_id', 'level', 'practical', 'theory')))) AS course_columns,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'events' AND column_name = 'enrollment_id') AS enrollment,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'course_enrollments' AND column_name = 'active' AND data_type = 'boolean' AND is_nullable = 'NO' AND column_default = 'true') AS membership,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'course_enrollments' AND column_name = 'active') AS membership_column,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'courses' AND column_name = 'open' AND data_type = 'boolean' AND is_nullable = 'NO' AND column_default = 'true') AS course_open,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'courses' AND column_name = 'open') AS course_open_column,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND ((column_name IN ('whatsapp', 'location') AND data_type = 'text' AND is_nullable = 'YES') OR (column_name = 'birth_year' AND data_type = 'integer' AND is_nullable = 'YES'))) AS profile,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name IN ('whatsapp', 'location', 'birth_year')) AS profile_columns,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'father_name') AS father_name_column,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'father_name' AND data_type = 'text' AND is_nullable = 'YES') AS father_name_field,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = ANY($2::text[])) AS contact_phone_columns,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = ANY($2::text[]) AND data_type = 'text' AND is_nullable = 'YES') AS contact_phone_fields,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'course_enrollments' AND column_name = 'handbook_received' AND data_type = 'boolean' AND is_nullable = 'NO' AND column_default = 'false') AS handbook,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'course_enrollments' AND column_name = 'handbook_received') AS handbook_column,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'courses' AND column_name IN ('attendance_minimum', 'practical_minimum', 'theory_minimum') AND data_type = 'double precision' AND is_nullable = 'NO') AS grading,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'courses' AND column_name IN ('attendance_minimum', 'practical_minimum', 'theory_minimum')) AS grading_columns`,
    [invitationColumns, contactPhoneColumns],
  )
  const {
    grade_receipts,
    grade_receipt_columns,
    grade_receipt_fields,
    verified_phone,
    temporary_password_column,
    temporary_password,
    teacher_roster_columns,
    teacher_roster_fields,
    invitation_columns,
    invitation_fields,
    teacher_column,
    enrollment_teacher,
    decisions,
    decisions_column,
    notes,
    notes_column,
    unassigned,
    names,
    courses,
    enrollment,
    course_columns,
    membership,
    membership_column,
    course_open,
    course_open_column,
    profile,
    profile_columns,
    father_name_column,
    father_name_field,
    contact_phone_columns,
    contact_phone_fields,
    handbook,
    handbook_column,
    grading,
    grading_columns,
  } = z
    .object({
      grade_receipts: z.boolean(),
      grade_receipt_columns: z.number(),
      grade_receipt_fields: z.number(),
      verified_phone: z.number(),
      temporary_password_column: z.number(),
      temporary_password: z.number(),
      teacher_roster_columns: z.number(),
      teacher_roster_fields: z.number(),
      invitation_columns: z.number(),
      invitation_fields: z.number(),
      teacher_column: z.number(),
      enrollment_teacher: z.number(),
      decisions: z.number(),
      decisions_column: z.number(),
      notes: z.number(),
      notes_column: z.number(),
      unassigned: z.number(),
      names: z.number(),
      courses: z.number(),
      enrollment: z.number(),
      course_columns: z.number(),
      membership: z.number(),
      membership_column: z.number(),
      course_open: z.number(),
      course_open_column: z.number(),
      profile: z.number(),
      profile_columns: z.number(),
      father_name_column: z.number(),
      father_name_field: z.number(),
      contact_phone_columns: z.number(),
      contact_phone_fields: z.number(),
      handbook: z.number(),
      handbook_column: z.number(),
      grading: z.number(),
      grading_columns: z.number(),
    })
    .parse(result.rows[0])
  if (
    (names !== 0 && names !== 2) ||
    !(
      (courses === 0 && enrollment === 0 && course_columns === 0) ||
      (courses === 2 && enrollment === 1 && course_columns === 8)
    )
  )
    throw new Error('Incomplete application migration')
  if (
    profile !== profile_columns ||
    handbook !== handbook_column ||
    !((profile === 0 && handbook === 0) || (profile === 3 && handbook === 1 && course_open === 1))
  )
    throw new Error('Incomplete application migration')
  if (grading !== grading_columns || ![0, 3].includes(grading) || (grading && profile !== 3))
    throw new Error('Incomplete application migration')
  if (course_open !== course_open_column || (course_open && !membership))
    throw new Error('Incomplete application migration')
  if (membership !== membership_column) throw new Error('Incomplete application migration')
  if (membership && courses !== 2) throw new Error('Incomplete application migration')
  if (decisions !== decisions_column || (decisions && !notes))
    throw new Error('Incomplete application migration')
  if (notes !== notes_column || (notes && !unassigned))
    throw new Error('Incomplete application migration')
  if (unassigned && grading !== 3) throw new Error('Incomplete application migration')
  if (courses === 2 && names !== 2)
    throw new Error('Student name migration required for course backup')
  if (enrollment_teacher !== teacher_column || (enrollment_teacher && !decisions))
    throw new Error('Incomplete enrollment teacher migration')
  if (
    grade_receipts &&
    (grade_receipt_columns !== gradeReceiptTable.columns.length ||
      grade_receipt_fields !== gradeReceiptTable.columns.length ||
      !verified_phone ||
      !invitation_columns)
  )
    throw new Error('Incomplete grade receipt migration')
  if (
    temporary_password !== temporary_password_column ||
    (temporary_password && (!grade_receipts || !editColumnCount))
  )
    throw new Error('Incomplete temporary password migration')
  if (
    teacher_roster_columns !== teacher_roster_fields ||
    (teacher_roster_fields !== 0 && (teacher_roster_fields !== 2 || !temporary_password))
  )
    throw new Error('Incomplete teacher roster migration')
  if (father_name_column !== father_name_field || (father_name_field && !teacher_roster_fields))
    throw new Error('Incomplete student father name migration')
  if (
    contact_phone_columns &&
    (contact_phone_fields !== contactPhoneColumns.length || !father_name_field)
  )
    throw new Error('Incomplete student phone migration')
  if (invitation_columns > 0) {
    if (!enrollment_teacher || invitation_fields !== invitationColumns.length)
      throw new Error('Incomplete account invitation migration')
    if (father_name_field) return contact_phone_fields ? 19 : 18
    if (teacher_roster_fields) return 17
    if (temporary_password) return 16
    return grade_receipts ? (editColumnCount ? 15 : 14) : verified_phone ? 13 : 12
  }
  if (enrollment_teacher) return 11
  return courses === 2
    ? membership
      ? course_open
        ? profile === 3
          ? grading === 3
            ? unassigned
              ? notes
                ? decisions
                  ? 10
                  : 9
                : 8
              : 7
            : 6
          : 5
        : 4
      : 3
    : names === 2
      ? 2
      : 1
}
async function main() {
  const [command, path] = process.argv.slice(2)
  if (!path || !['export', 'import', 'compare'].includes(command ?? ''))
    throw new Error(
      'Usage: npm exec -- tsx scripts/railway-transfer.ts export|import|compare .local/backup.json',
    )
  const file = privateFile(path)
  const connectionString =
    command === 'export'
      ? process.env.DATABASE_URL_UNPOOLED
      : process.env.MIGRATION_TARGET_DATABASE_URL
  if (!connectionString) throw new Error('Explicit source or target database URL required')
  const pool = new Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 15000,
    statement_timeout: 30000,
  })
  const db = await pool.connect()
  try {
    await db.query(
      command === 'import' ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',
    )
    if (command === 'export') {
      const banned = await db.query(
        `SELECT count(*)::int AS count FROM neon_auth."user" u WHERE COALESCE((to_jsonb(u)->>'banned')::boolean, false)`,
      )
      if (z.object({ count: z.literal(0) }).safeParse(banned.rows[0]).success === false)
        throw new Error('Banned identities need explicit migration handling')
      const backup = await snapshot(db, await schemaVersion(db))
      validateBackup(backup)
      await writeFile(file, JSON.stringify(backup), { mode: 0o600, flag: 'wx' })
      console.log(
        JSON.stringify({
          exported: backup.tables.map((table) => ({ table: table.name, rows: table.rows.length })),
        }),
      )
    } else {
      const backup = backupSchema.parse(JSON.parse(await readFile(file, 'utf8')))
      validateBackup(backup)
      const targetVersion = await schemaVersion(db)
      if (targetVersion < backup.version) throw new Error('Target schema is older than backup')
      const targetTables = tablesFor(targetVersion)
      if (command === 'import') {
        await db.query("SELECT pg_advisory_xact_lock(hashtextextended('railway-transfer', 0))")
        await db.query(
          `LOCK TABLE ${targetTables.map((table) => sqlTable(table.name)).join(',')} IN ACCESS EXCLUSIVE MODE`,
        )
        for (const table of targetTables) {
          const result = await db.query(
            `SELECT count(*)::int AS count FROM ${sqlTable(table.name)}`,
          )
          if (!z.object({ count: z.literal(0) }).safeParse(result.rows[0]).success)
            throw new Error('Target must be empty; existing records were preserved')
        }
        const versionedTables = ['students', 'courses', 'course_enrollments']
        if (targetVersion >= 15)
          for (const table of versionedTables)
            await db.query(`ALTER TABLE public.${quote(table)} DISABLE TRIGGER wartaq_edit_version`)
        for (const table of backup.tables) {
          for (const row of table.rows) {
            const columns = Object.keys(row)
            await db.query(
              `INSERT INTO ${sqlTable(table.name)} (${columns.map(quote).join(',')}) ${table.name === 'public.events' ? 'OVERRIDING SYSTEM VALUE ' : ''}VALUES (${columns.map((_, index) => '$' + (index + 1)).join(',')})`,
              columns.map((column) =>
                column === 'grade_decisions' ? JSON.stringify(row[column]) : row[column],
              ),
            )
          }
        }
        if (targetVersion >= 15)
          for (const table of versionedTables)
            await db.query(`ALTER TABLE public.${quote(table)} ENABLE TRIGGER wartaq_edit_version`)
      }
      if (backup.version < 3 && targetVersion >= 3) {
        for (const table of courseTables) {
          const result = await db.query(
            `SELECT count(*)::int AS count FROM ${sqlTable(table.name)}`,
          )
          if (!z.object({ count: z.literal(0) }).safeParse(result.rows[0]).success)
            throw new Error('Legacy backup cannot represent target courses')
        }
      }
      if (backup.version < 4 && targetVersion >= 4) {
        const inactive = await db.query('SELECT 1 FROM course_enrollments WHERE NOT active LIMIT 1')
        if (inactive.rowCount) throw new Error('Legacy backup cannot represent inactive enrollment')
      }
      if (backup.version < 5 && targetVersion >= 5) {
        const closed = await db.query('SELECT 1 FROM courses WHERE NOT open LIMIT 1')
        if (closed.rowCount) throw new Error('Legacy backup cannot represent closed courses')
      }
      if (backup.version < 6 && targetVersion >= 6) {
        const extras = await db.query(
          'SELECT 1 FROM students WHERE whatsapp IS NOT NULL OR location IS NOT NULL OR birth_year IS NOT NULL UNION ALL SELECT 1 FROM course_enrollments WHERE handbook_received LIMIT 1',
        )
        if (extras.rowCount)
          throw new Error('Legacy backup cannot represent student profiles or handbooks')
      }
      if (backup.version < 7 && targetVersion >= 7) {
        const thresholds = await db.query(
          'SELECT 1 FROM courses WHERE attendance_minimum <> 70 OR practical_minimum <> 80 OR theory_minimum <> 80 LIMIT 1',
        )
        if (thresholds.rowCount)
          throw new Error('Legacy backup cannot represent course grading thresholds')
      }
      if (backup.version < 8 && targetVersion >= 8) {
        const unassigned = await db.query('SELECT 1 FROM students WHERE teacher_id IS NULL LIMIT 1')
        if (unassigned.rowCount)
          throw new Error('Legacy backup cannot represent unassigned students')
      }
      if (backup.version < 9 && targetVersion >= 9) {
        const notes = await db.query("SELECT 1 FROM course_enrollments WHERE notes <> '' LIMIT 1")
        if (notes.rowCount) throw new Error('Legacy backup cannot represent enrollment notes')
      }
      if (backup.version < 10 && targetVersion >= 10) {
        const decisions = await db.query(
          "SELECT 1 FROM course_enrollments WHERE grade_decisions <> '[]'::jsonb LIMIT 1",
        )
        if (decisions.rowCount) throw new Error('Legacy backup cannot represent grade decisions')
      }
      if (backup.version < 11 && targetVersion >= 11) {
        const assigned = await db.query(
          'SELECT 1 FROM course_enrollments WHERE teacher_id IS NOT NULL LIMIT 1',
        )
        if (assigned.rowCount) throw new Error('Legacy backup cannot represent enrollment teachers')
      }
      if (backup.version < 12 && targetVersion >= 12) {
        const invited = await db.query(
          'SELECT 1 FROM app_accounts WHERE invitation_request_id IS NOT NULL OR invitation_username IS NOT NULL OR invitation_phone IS NOT NULL OR invitation_birth_date IS NOT NULL OR invitation_requires_setup LIMIT 1',
        )
        if (invited.rowCount) throw new Error('Legacy backup cannot represent invited accounts')
      }
      if (backup.version < 13 && targetVersion >= 13) {
        const phones = await db.query(
          'SELECT 1 FROM app_accounts WHERE verified_phone IS NOT NULL LIMIT 1',
        )
        if (phones.rowCount) throw new Error('Legacy backup cannot represent verified phones')
      }
      if (backup.version < 14 && targetVersion >= 14) {
        const receipts = await db.query('SELECT 1 FROM public.grade_sync_receipts LIMIT 1')
        if (receipts.rowCount) throw new Error('Legacy backup cannot represent grade receipts')
      }
      if (backup.version < 15 && targetVersion >= 15) {
        const versions = await db.query(
          `SELECT 1 FROM students WHERE edit_time IS NOT NULL
           UNION ALL SELECT 1 FROM courses WHERE edit_time IS NOT NULL
           UNION ALL SELECT 1 FROM course_enrollments WHERE edit_time IS NOT NULL
           UNION ALL SELECT 1 FROM events WHERE edit_time IS NOT NULL LIMIT 1`,
        )
        if (versions.rowCount) throw new Error('Legacy backup cannot represent edit versions')
      }
      if (backup.version < 16 && targetVersion >= 16) {
        const temporary = await db.query(
          'SELECT 1 FROM app_accounts WHERE password_is_temporary LIMIT 1',
        )
        if (temporary.rowCount)
          throw new Error('Legacy backup cannot represent temporary passwords')
      }
      if (backup.version < 17 && targetVersion >= 17) {
        const roster = await db.query(
          'SELECT 1 FROM teachers WHERE roster_managed OR roster_phone IS NOT NULL LIMIT 1',
        )
        if (roster.rowCount) throw new Error('Legacy backup cannot represent teacher roster phones')
      }
      if (backup.version < 18 && targetVersion >= 18) {
        const names = await db.query('SELECT 1 FROM students WHERE father_name IS NOT NULL LIMIT 1')
        if (names.rowCount) throw new Error('Legacy backup cannot represent student father names')
      }
      if (backup.version < 19 && targetVersion >= 19) {
        const populated = contactPhoneColumns
          .map((column) => `${quote(column)} IS NOT NULL`)
          .join(' OR ')
        const phones = await db.query(`SELECT 1 FROM public.students WHERE ${populated} LIMIT 1`)
        if (phones.rowCount)
          throw new Error('Legacy backup cannot represent additional student phones')
      }
      const actual = await snapshot(db, backup.version)
      for (const [index, table] of backup.tables.entries()) {
        const other = actual.tables[index]
        if (!other || digest(table.rows) !== digest(other.rows))
          throw new Error('Backup comparison failed for ' + table.name)
      }
      if (command === 'import')
        await db.query(
          "SELECT setval(pg_get_serial_sequence('events', 'sequence'), GREATEST(COALESCE((SELECT max(sequence) FROM events), 1), 1), EXISTS(SELECT 1 FROM events))",
        )
      console.log(
        JSON.stringify({
          verified: backup.tables.map((table) => ({
            table: table.name,
            rows: table.rows.length,
            sha256: digest(table.rows),
          })),
        }),
      )
    }
    await db.query('COMMIT')
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally {
    db.release()
    await pool.end()
  }
}
main().catch(() => {
  console.error(
    'Database transfer failed; no credentials or records were logged. Check configuration, schema and backup compatibility.',
  )
  process.exitCode = 1
})
