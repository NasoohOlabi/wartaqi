import { readdir, readFile } from 'node:fs/promises'
import { hashPassword } from 'better-auth/crypto'
import { Pool, type PoolClient } from 'pg'
import { z } from 'zod'
import { phoneSchema } from '../shared/invitations'
import { neonAdminGrantSchema } from '../shared/neon'
import { studentBirthYearSchema, studentFatherNameSchema } from '../shared/studentIdentity'
import { revokeTelegramGrants } from '../shared/telegram-grants'
import { revokeInvitationLinks } from '../server/invitation-links'

const teacherFields = {
  id: z.uuid().default(() => crypto.randomUUID()),
  name: z.string().trim().min(1).max(100),
  expiresAt: z.iso.datetime().nullable().default(null),
}
const identity = z.union([
  z.strictObject({ authUserId: z.string().trim().min(1).max(200) }),
  z.strictObject({ email: z.email() }),
])
const confirmedPhone = { phone: phoneSchema, phoneConfirmed: z.literal(true) }
const phoneInput = z.union([
  identity.options[0].extend(confirmedPhone),
  identity.options[1].extend(confirmedPhone),
])
const bootstrapInput = z.strictObject({
  ...confirmedPhone,
  name: teacherFields.name,
  password: z.string().min(8).max(128),
})
const teacherInput = z.union([
  z.strictObject({ ...teacherFields, authUserId: z.string().trim().min(1).max(200) }),
  z.strictObject({ ...teacherFields, email: z.email() }),
])
const accountInput = z.union([
  ...(['administrator', 'teacher', 'student'] as const).flatMap((role) => {
    const fields =
      role === 'student'
        ? {
            role: z.literal(role),
            studentId: z.uuid(),
            expiresAt: z.iso.datetime().nullable().default(null),
          }
        : role === 'teacher'
          ? {
              role: z.literal(role),
              name: teacherFields.name,
              expiresAt: teacherFields.expiresAt,
            }
          : { role: z.literal(role), name: teacherFields.name }
    return [
      z.strictObject({ ...fields, email: z.email() }),
      z.strictObject({ ...fields, authUserId: z.string().trim().min(1).max(200) }),
    ]
  }),
])
const studentInput = z
  .array(
    z.strictObject({
      id: z.uuid(),
      teacherId: z.uuid().nullable(),
      name: z.string().trim().min(1).max(200),
      group: z.string().trim().max(100),
      active: z.boolean(),
      whatsapp: z.string().trim().max(40).nullable().optional(),
      location: z.string().trim().max(200).nullable().optional(),
      birthYear: studentBirthYearSchema,
      fatherName: studentFatherNameSchema,
    }),
  )
  .max(10000)

async function transaction<T>(pool: Pool, action: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await action(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}
async function resolveIdentity(client: PoolClient, input: z.infer<typeof identity>) {
  const result =
    'authUserId' in input
      ? await client.query('SELECT id FROM neon_auth."user" WHERE id::text = $1', [
          input.authUserId,
        ])
      : await client.query('SELECT id FROM neon_auth."user" WHERE lower(email) = lower($1)', [
          input.email,
        ])
  if (result.rows.length !== 1) throw new Error('Auth user not found or ambiguous')
  return z.object({ id: z.string().min(1) }).parse(result.rows[0]).id
}
async function grant(client: PoolClient, raw: unknown, requestedId: string = crypto.randomUUID()) {
  const input = z
    .object({ email: z.email().optional(), authUserId: z.string().optional() })
    .parse(raw)
  const authUserId = await resolveIdentity(
    client,
    identity.parse(input.email ? { email: input.email } : { authUserId: input.authUserId }),
  )
  const object = z.record(z.string(), z.unknown()).parse(raw)
  const { email: _email, ...withoutEmail } = object
  const account = neonAdminGrantSchema.parse({ ...withoutEmail, authUserId })
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [authUserId])
  if (account.role === 'student') {
    await client.query(
      `INSERT INTO app_accounts (auth_user_id, role, student_id, active, expires_at) VALUES ($1, 'student', $2, true, $3)
      ON CONFLICT (auth_user_id) DO UPDATE SET role = EXCLUDED.role, teacher_id = NULL, student_id = EXCLUDED.student_id, active = true, expires_at = EXCLUDED.expires_at`,
      [authUserId, account.studentId, account.expiresAt],
    )
  } else {
    const mode = 'read_write'
    const expiry = account.role === 'teacher' ? account.expiresAt : null
    const staff = await client.query(
      `INSERT INTO teachers (id, auth_user_id, name, active, access_mode, expires_at) VALUES ($1, $2, $3, true, $4, $5)
      ON CONFLICT (auth_user_id) DO UPDATE SET name = EXCLUDED.name, active = true, access_mode = EXCLUDED.access_mode, expires_at = EXCLUDED.expires_at RETURNING id`,
      [requestedId, authUserId, account.name, mode, expiry],
    )
    const staffId = z.object({ id: z.uuid() }).parse(staff.rows[0]).id
    await client.query(
      `INSERT INTO app_accounts (auth_user_id, role, teacher_id, active, expires_at) VALUES ($1, $2, $3, true, $4)
      ON CONFLICT (auth_user_id) DO UPDATE SET role = EXCLUDED.role, teacher_id = EXCLUDED.teacher_id, student_id = NULL, active = true, expires_at = EXCLUDED.expires_at`,
      [authUserId, account.role, staffId, expiry],
    )
  }
  await revokeTelegramGrants(client, authUserId)
}
async function setSignInPhone(client: PoolClient, authUserId: string, phone: string) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [authUserId])
  const account = await client.query(
    `SELECT a.verified_phone, a.role, a.student_id, a.teacher_id FROM app_accounts a WHERE a.auth_user_id = $1 AND EXISTS (
      SELECT 1 FROM neon_auth.account c WHERE c."userId"::text = $1
        AND c."providerId" = 'credential'
    ) FOR UPDATE`,
    [authUserId],
  )
  const previous = z
    .discriminatedUnion('role', [
      z.object({ role: z.literal('student'), student_id: z.uuid() }),
      z.object({ role: z.literal('teacher'), teacher_id: z.uuid() }),
      z.object({ role: z.literal('administrator'), verified_phone: z.string().nullable() }),
    ])
    .parse(account.rows[0])
  if (previous.role === 'administrator') {
    await client.query('UPDATE app_accounts SET verified_phone = $2 WHERE auth_user_id = $1', [
      authUserId,
      phone,
    ])
    if (previous.verified_phone !== phone) {
      await client.query('DELETE FROM neon_auth.session WHERE "userId"::text = $1', [authUserId])
      await revokeTelegramGrants(client, authUserId)
      await revokeInvitationLinks(client, authUserId)
    }
  } else {
    const rosterId = previous.role === 'student' ? previous.student_id : previous.teacher_id
    const current =
      previous.role === 'student'
        ? await client.query('SELECT whatsapp AS phone FROM students WHERE id = $1 FOR UPDATE', [
            rosterId,
          ])
        : await client.query(
            'SELECT COALESCE(roster_phone, $2) AS phone FROM teachers WHERE id = $1 FOR UPDATE',
            [rosterId, account.rows[0]?.verified_phone],
          )
    const { phone: oldRosterPhone } = z
      .object({ phone: z.string().nullable() })
      .parse(current.rows[0])
    if (previous.role === 'student')
      await client.query('UPDATE students SET whatsapp = $2 WHERE id = $1', [rosterId, phone])
    else
      await client.query(
        'UPDATE teachers SET roster_phone = $2, roster_managed = true WHERE id = $1',
        [rosterId, phone],
      )
    await client.query(
      'SELECT wartaq_reconcile_roster_accounts($1, ARRAY[$2::uuid], ARRAY[wartaq_roster_phone($3)], ARRAY[$2::uuid])',
      [previous.role, rosterId, oldRosterPhone],
    )
    if (
      !(
        await client.query(
          'SELECT 1 FROM app_accounts WHERE auth_user_id = $1 AND verified_phone = $2',
          [authUserId, phone],
        )
      ).rowCount
    )
      throw new Error('Phone already in use or the roster record is inactive')
  }
  await client.query(
    `UPDATE app_accounts SET invitation_username = NULL,
       invitation_request_id = CASE WHEN invitation_username IS NOT NULL
         THEN COALESCE(invitation_request_id, gen_random_uuid()) ELSE invitation_request_id END
     WHERE auth_user_id = $1`,
    [authUserId],
  )
  await client.query(
    'UPDATE neon_auth."user" SET email = $2, "updatedAt" = now() WHERE id::text = $1 AND email IS DISTINCT FROM $2',
    [authUserId, `${authUserId}@invitation.invalid`],
  )
}

async function migrate(pool: Pool) {
  const directory = new URL('../neon/', import.meta.url)
  const files = (await readdir(directory)).filter((name) => /^\d+[-_].*\.sql$/.test(name)).sort()
  // Versioned SQL stays repeatable; apply it atomically without hidden schema metadata.
  await transaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('halaqa-migrations', 0))")
    for (const file of files) await client.query(await readFile(new URL(file, directory), 'utf8'))
  })
}
async function main() {
  const [command, ...args] = process.argv.slice(2)
  if (!process.env.DATABASE_URL_UNPOOLED) throw new Error('Database required')
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL_UNPOOLED,
    max: 1,
    connectionTimeoutMillis: 10000,
    statement_timeout: 30000,
  })
  try {
    if (command === 'migrate' && args.length === 0) {
      await migrate(pool)
      console.log('Migrations applied')
    } else if (command === 'teacher' && args[0] === 'grant' && args.length === 2) {
      const teacher = teacherInput.parse(JSON.parse(await readFile(args[1], 'utf8')))
      const { id, ...fields } = teacher
      await transaction(pool, (client) => grant(client, { ...fields, role: 'teacher' }, id))
      console.log('Teacher granted')
    } else if (command === 'account' && args[0] === 'grant' && args.length === 2) {
      const account = accountInput.parse(JSON.parse(await readFile(args[1], 'utf8')))
      await transaction(pool, (client) => grant(client, account))
      console.log('Account granted')
    } else if (command === 'account' && args[0] === 'phone' && args.length === 2) {
      const input = z
        .union([phoneInput, z.array(phoneInput).min(1).max(1000)])
        .parse(JSON.parse(await readFile(args[1], 'utf8')))
      const mappings = Array.isArray(input) ? input : [input]
      await transaction(pool, async (client) => {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('auth-mutations', 0))")
        const seen = new Set<string>()
        for (const { phone, phoneConfirmed: _phoneConfirmed, ...account } of mappings) {
          const authUserId = await resolveIdentity(client, account)
          if (seen.has(authUserId)) throw new Error('Duplicate account mapping')
          seen.add(authUserId)
          await setSignInPhone(client, authUserId, phone)
        }
      })
      console.log(`Sign-in phones saved: ${mappings.length}`)
    } else if (command === 'account' && args[0] === 'bootstrap' && args.length === 2) {
      const input = bootstrapInput.parse(JSON.parse(await readFile(args[1], 'utf8')))
      const passwordHash = await hashPassword(input.password)
      await transaction(pool, async (client) => {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('halaqa-bootstrap', 0))")
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('auth-mutations', 0))")
        if (
          (await client.query("SELECT 1 FROM app_accounts WHERE role = 'administrator'")).rowCount
        )
          throw new Error('Administrator already exists')
        const authUserId = crypto.randomUUID()
        await client.query(
          'INSERT INTO neon_auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
          [authUserId, input.name, `${authUserId}@invitation.invalid`],
        )
        await client.query(
          `INSERT INTO neon_auth.account ("accountId", "providerId", "userId", password)
           VALUES ($1::text, 'credential', $1::text::uuid, $2)`,
          [authUserId, passwordHash],
        )
        await grant(client, { role: 'administrator', authUserId, name: input.name })
        await setSignInPhone(client, authUserId, input.phone)
      })
      console.log('Administrator created')
    } else if (command === 'account' && args[0] === 'disable' && args.length === 2) {
      const id = z.string().trim().min(1).max(200).parse(args[1])
      await transaction(pool, async (client) => {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [id])
        const result = await client.query(
          'UPDATE app_accounts SET active = false WHERE auth_user_id = $1',
          [id],
        )
        if (!result.rowCount) throw new Error('Account not found')
        await revokeTelegramGrants(client, id)
      })
      console.log('Account disabled')
    } else if (command === 'teacher' && args[0] === 'disable' && args.length === 2) {
      const id = z.uuid().parse(args[1])
      await transaction(pool, async (client) => {
        const row = await client.query('SELECT auth_user_id FROM teachers WHERE id = $1', [id])
        const authUserId = z.object({ auth_user_id: z.string() }).parse(row.rows[0]).auth_user_id
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [authUserId])
        await client.query('UPDATE teachers SET active = false WHERE id = $1', [id])
      })
      console.log('Teacher disabled')
    } else if (command === 'students' && args[0] === 'upsert' && args.length === 2) {
      const students = studentInput.parse(JSON.parse(await readFile(args[1], 'utf8')))
      await transaction(pool, async (client) => {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('auth-mutations', 0))")
        const ids = students.map(({ id }) => id.toLowerCase())
        const previous = z
          .array(z.object({ id: z.uuid(), whatsapp: z.string().nullable() }))
          .parse(
            (
              await client.query(
                'SELECT id, whatsapp FROM students WHERE id = ANY($1::uuid[]) FOR UPDATE',
                [ids],
              )
            ).rows,
          )
        const oldPhones = new Map(previous.map(({ id, whatsapp }) => [id, whatsapp]))
        const phoneEdits = students
          .filter(
            ({ id, whatsapp }) =>
              whatsapp !== undefined &&
              (whatsapp || null) !== (oldPhones.get(id.toLowerCase()) ?? null),
          )
          .map(({ id }) => id)
        for (const student of students)
          await client.query(
            `INSERT INTO students (id, teacher_id, name, group_name, active, whatsapp, location, birth_year, father_name) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $12)
            ON CONFLICT (id) DO UPDATE SET teacher_id = EXCLUDED.teacher_id, name = EXCLUDED.name, group_name = EXCLUDED.group_name, active = EXCLUDED.active,
              first_name = CASE WHEN students.name = EXCLUDED.name THEN students.first_name ELSE NULL END,
              last_name = CASE WHEN students.name = EXCLUDED.name THEN students.last_name ELSE NULL END,
              whatsapp = CASE WHEN $9 THEN EXCLUDED.whatsapp ELSE students.whatsapp END,
              location = CASE WHEN $10 THEN EXCLUDED.location ELSE students.location END,
              birth_year = CASE WHEN $11 THEN EXCLUDED.birth_year ELSE students.birth_year END,
              father_name = CASE WHEN $13 THEN EXCLUDED.father_name ELSE students.father_name END`,
            [
              student.id,
              student.teacherId,
              student.name,
              student.group,
              student.active,
              student.whatsapp || null,
              student.location || null,
              student.birthYear ?? null,
              student.whatsapp !== undefined,
              student.location !== undefined,
              student.birthYear !== undefined,
              student.fatherName || null,
              student.fatherName !== undefined,
            ],
          )
        await client.query(
          `SELECT wartaq_reconcile_roster_accounts('student', $1::uuid[],
            ARRAY(SELECT wartaq_roster_phone(phone) FROM unnest($2::text[]) AS phone), $3::uuid[])`,
          [ids, previous.map(({ whatsapp }) => whatsapp), phoneEdits],
        )
      })
      console.log('Students saved')
    } else throw new Error('Invalid command')
  } finally {
    await pool.end()
  }
}
main().catch(() => {
  console.error('Command failed; check arguments, private input, and database access')
  process.exitCode = 1
})
