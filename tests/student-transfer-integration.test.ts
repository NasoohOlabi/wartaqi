import { expect, test } from 'vitest-runner'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { Pool } from 'pg'
import { z } from 'zod'

// The database user must be allowed to create disposable databases on a synthetic-only server.
const url = process.env.TEST_STUDENT_TRANSFER_DATABASE_URL
const integration = url ? test : test.skip

integration(
  'versioned backups round-trip domain records, edit versions, credentials and roster details',
  async () => {
    if (!url) throw new Error('Disposable database required')
    const admin = new Pool({ connectionString: url })
    const names = Array.from(
      { length: 20 },
      () => `transfer_${crypto.randomUUID().replaceAll('-', '')}`,
    )
    const pools: Pool[] = []
    await mkdir(resolve('.local'), { recursive: true })
    const directory = await mkdtemp(resolve('.local/transfer-test-'))
    const localPath = relative(resolve('.local'), directory)
    if (
      isAbsolute(localPath) ||
      localPath.startsWith('..') ||
      !localPath.startsWith('transfer-test-')
    )
      throw new Error('Refusing cleanup outside the disposable transfer directory')
    const files = Array.from({ length: names.length - 1 }, (_, index) =>
      resolve(directory, `v${index + 1}.json`),
    )
    const run = (command: string, file: string, dbUrl: string, succeeds = true) => {
      const result = spawnSync(
        process.execPath,
        ['--import', 'tsx', 'scripts/railway-transfer.ts', command, file],
        {
          env: {
            ...process.env,
            DATABASE_URL_UNPOOLED: dbUrl,
            MIGRATION_TARGET_DATABASE_URL: dbUrl,
          },
          encoding: 'utf8',
        },
      )
      if (result.error) throw result.error
      if (succeeds) expect(result.status, result.stderr).toBe(0)
      else expect(result.status, result.stderr).toBe(1)
    }
    const migrate = async (pool: Pool, file: string) =>
      pool.query((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
    try {
      for (const name of names) await admin.query(`CREATE DATABASE "${name}"`)
      const urls = names.map((name) => {
        const target = new URL(url)
        target.pathname = `/${name}`
        return target.toString()
      })
      for (const dbUrl of urls) pools.push(new Pool({ connectionString: dbUrl }))
      for (const pool of pools) {
        for (const file of [
          'railway/001-auth.sql',
          'neon/001-notebook.sql',
          'neon/002-application-roles.sql',
        ])
          await migrate(pool, file)
      }
      const [source, ...targets] = pools
      const teacher = crypto.randomUUID(),
        student = crypto.randomUUID()
      const courseA = crypto.randomUUID(),
        courseB = crypto.randomUUID()
      const enrollmentA = crypto.randomUUID(),
        enrollmentB = crypto.randomUUID()
      await source.query(
        "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1, 'synthetic', 'Synthetic teacher', 'read_write')",
        [teacher],
      )
      await source.query(
        "INSERT INTO students (id, teacher_id, name, group_name) VALUES ($1, $2, 'Legacy name', 'Level')",
        [student, teacher],
      )
      run('export', files[0], urls[0])
      await migrate(source, 'neon/004-student-names.sql')
      await source.query(
        "UPDATE students SET name = 'First Last', first_name = 'First', last_name = 'Last' WHERE id = $1",
        [student],
      )
      run('export', files[1], urls[0])
      await source.query('CREATE TABLE courses (id uuid PRIMARY KEY, name text NOT NULL)')
      run('export', resolve(directory, 'partial.json'), urls[0], false)
      await source.query('DROP TABLE courses')
      await migrate(source, 'neon/003-courses.sql')
      await source.query(
        "INSERT INTO courses (id, name) VALUES ($1, 'Course A'), ($2, 'Course B')",
        [courseA, courseB],
      )
      await source.query(
        "INSERT INTO course_enrollments (id, course_id, student_id, level, practical, theory) VALUES ($1, $2, $3, 'One', 87.5, 92), ($4, $5, $3, 'Two', 71, 81.5)",
        [enrollmentA, courseA, student, enrollmentB, courseB],
      )
      await source.query(
        "SELECT setval(pg_get_serial_sequence('events', 'sequence'), 9007199254740993, false)",
      )
      for (const enrollment of [enrollmentA, enrollmentB]) {
        const event = crypto.randomUUID()
        await source.query(
          "INSERT INTO events (id, teacher_id, student_id, enrollment_id, actor, client_time, payload) VALUES ($1, $2, $3, $4, 'Synthetic teacher', now(), $5)",
          [
            event,
            teacher,
            student,
            enrollment,
            JSON.stringify({
              kind: 'attendance',
              studentId: student,
              enrollmentId: enrollment,
              date: '2026-11-16',
              status: 'present',
            }),
          ],
        )
      }
      run('export', files[2], urls[0])
      await source.query('ALTER TABLE course_enrollments ADD COLUMN active text')
      run('export', resolve(directory, 'partial-active.json'), urls[0], false)
      await source.query('ALTER TABLE course_enrollments DROP COLUMN active')
      await migrate(source, 'neon/005-active-enrollments.sql')
      await source.query('UPDATE course_enrollments SET active = false WHERE id = $1', [
        enrollmentA,
      ])
      run('export', files[3], urls[0])
      run('compare', files[2], urls[0], false)
      await migrate(source, 'neon/006-closed-courses.sql')
      await migrate(source, 'neon/006-closed-courses.sql')
      expect(
        (await source.query('SELECT bool_and(open) AS all_open FROM courses')).rows[0].all_open,
      ).toBe(true)
      await source.query('UPDATE courses SET open = false WHERE id = $1', [courseA])
      run('export', files[4], urls[0])
      run('compare', files[3], urls[0], false)
      await migrate(source, 'neon/007-student-profiles-handbooks.sql')
      await migrate(source, 'neon/007-student-profiles-handbooks.sql')
      await source.query(
        "UPDATE students SET whatsapp = '+123', location = 'Area', birth_year = 2000",
      )
      await source.query('UPDATE course_enrollments SET handbook_received = true WHERE id = $1', [
        enrollmentA,
      ])
      run('export', files[5], urls[0])
      run('compare', files[4], urls[0], false)
      await migrate(source, 'neon/008-course-grading.sql')
      await migrate(source, 'neon/008-course-grading.sql')
      await source.query(
        'UPDATE courses SET attendance_minimum = 60, practical_minimum = 75.5, theory_minimum = 90 WHERE id = $1',
        [courseA],
      )
      run('export', files[6], urls[0])
      run('compare', files[5], urls[0], false)
      await migrate(source, 'neon/009-unassigned-students.sql')
      await migrate(source, 'neon/009-unassigned-students.sql')
      const unassigned = crypto.randomUUID()
      await source.query(
        "INSERT INTO students (id, teacher_id, name, group_name, active) VALUES ($1, NULL, 'Synthetic unassigned', 'Level', false)",
        [unassigned],
      )
      run('export', files[7], urls[0])
      run('compare', files[6], urls[0], false)
      await migrate(source, 'neon/010-enrollment-notes.sql')
      await migrate(source, 'neon/010-enrollment-notes.sql')
      await source.query("UPDATE course_enrollments SET notes = 'Synthetic note' WHERE id = $1", [
        enrollmentA,
      ])
      run('export', files[8], urls[0])
      run('compare', files[7], urls[0], false)
      await migrate(source, 'neon/011-grade-decisions.sql')
      await migrate(source, 'neon/011-grade-decisions.sql')
      const decision = [
        {
          requestId: crypto.randomUUID(),
          result: 'pass',
          note: 'Synthetic decision',
          actor: 'synthetic',
          at: new Date().toISOString(),
        },
      ]
      await source.query(
        'UPDATE course_enrollments SET grade_decisions = $2::jsonb WHERE id = $1',
        [enrollmentA, JSON.stringify(decision)],
      )
      run('export', files[9], urls[0])
      run('compare', files[8], urls[0], false)
      await migrate(source, 'neon/012-enrollment-teacher.sql')
      run('compare', files[9], urls[0])
      await source.query('UPDATE course_enrollments SET teacher_id = $1 WHERE id = $2', [
        teacher,
        enrollmentA,
      ])
      run('compare', files[9], urls[0], false)
      run('export', files[10], urls[0])
      await source.query('ALTER TABLE app_accounts ADD COLUMN invitation_username text')
      run('export', resolve(directory, 'partial-invitations.json'), urls[0], false)
      await migrate(source, 'neon/013-invitations.sql')
      await migrate(source, 'neon/013-invitations.sql')
      run('compare', files[10], urls[0])
      await source.query(
        `INSERT INTO app_accounts (auth_user_id, role, teacher_id, invitation_request_id,
          invitation_username, invitation_phone, invitation_birth_date)
         VALUES ('synthetic', 'teacher', $1, $2, 'synthetic.teacher', '+12025550100', '2000-01-15')`,
        [teacher, crypto.randomUUID()],
      )
      run('compare', files[10], urls[0], false)
      run('export', files[11], urls[0])
      await migrate(source, 'neon/014-verified-phone.sql')
      await migrate(source, 'neon/014-verified-phone.sql')
      run('compare', files[11], urls[0])
      await source.query(
        "UPDATE app_accounts SET verified_phone = '+12025550140' WHERE auth_user_id = 'synthetic'",
      )
      run('compare', files[11], urls[0], false)
      run('export', files[12], urls[0])
      await migrate(source, 'neon/020-grade-sync-receipts.sql')
      await migrate(source, 'neon/020-grade-sync-receipts.sql')
      run('compare', files[12], urls[0])
      const receipt = { request_id: crypto.randomUUID(), fingerprint: 'a'.repeat(64) }
      await source.query('INSERT INTO grade_sync_receipts VALUES ($1, $2)', [
        receipt.request_id,
        receipt.fingerprint,
      ])
      run('compare', files[12], urls[0], false)
      run('export', files[13], urls[0])
      await migrate(source, 'neon/021-edit-versions.sql')
      await migrate(source, 'neon/021-edit-versions.sql')
      run('compare', files[13], urls[0])
      await source.query('UPDATE course_enrollments SET level = level WHERE id = $1', [enrollmentA])
      run('compare', files[13], urls[0], false)
      await migrate(source, 'neon/023-compact-attendance.sql')
      await migrate(source, 'neon/025-enable-attendance-packing.sql')
      expect(
        (await source.query('SELECT count(*)::int AS count FROM events WHERE payload_packed'))
          .rows[0].count,
      ).toBe(2)
      run('export', files[14], urls[0])
      await migrate(source, 'neon/026-temporary-password.sql')
      await migrate(source, 'neon/026-temporary-password.sql')
      run('compare', files[14], urls[0])
      await source.query(
        "UPDATE app_accounts SET password_is_temporary = true WHERE auth_user_id = 'synthetic'",
      )
      run('compare', files[14], urls[0], false)
      run('export', files[15], urls[0])
      await migrate(source, 'neon/029-roster-accounts.sql')
      await source.query(
        "UPDATE teachers SET roster_phone = '+12025550144', roster_managed = true WHERE id = $1",
        [teacher],
      )
      run('compare', files[15], urls[0], false)
      run('export', files[16], urls[0])
      await migrate(source, 'neon/038-student-father-name.sql')
      await migrate(source, 'neon/038-student-father-name.sql')
      run('compare', files[16], urls[0])
      await source.query("UPDATE students SET father_name = 'Synthetic father' WHERE id = $1", [
        student,
      ])
      run('compare', files[16], urls[0], false)
      run('export', files[17], urls[0])
      await source.query('ALTER TABLE students ADD COLUMN personal_phone text')
      run('export', resolve(directory, 'partial-contacts.json'), urls[0], false)
      await migrate(source, 'neon/042-student-contact-phones.sql')
      await migrate(source, 'neon/042-student-contact-phones.sql')
      run('compare', files[17], urls[0])
      // Change only a field that the old backup cannot see, without also changing its edit version.
      await source.query('ALTER TABLE students DISABLE TRIGGER wartaq_edit_version')
      await source.query("UPDATE students SET other_phone_label = 'Home' WHERE id = $1", [student])
      await source.query('ALTER TABLE students ENABLE TRIGGER wartaq_edit_version')
      run('compare', files[17], urls[0], false)
      await source.query(
        `UPDATE students SET personal_phone = '01001', father_phone = '01002',
         mother_phone = '01003', other_phone = '01004' WHERE id = $1`,
        [student],
      )
      run('export', files[18], urls[0])
      for (let index = 0; index < targets.length; index++) {
        await migrate(targets[index], 'neon/003-courses.sql')
        await migrate(targets[index], 'neon/004-student-names.sql')
        await migrate(targets[index], 'neon/005-active-enrollments.sql')
        await migrate(targets[index], 'neon/006-closed-courses.sql')
        await migrate(targets[index], 'neon/007-student-profiles-handbooks.sql')
        await migrate(targets[index], 'neon/008-course-grading.sql')
        if (index >= 7) {
          run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/009-unassigned-students.sql')
        }
        if (index >= 8) {
          run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/010-enrollment-notes.sql')
        }
        if (index >= 9) {
          run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/011-grade-decisions.sql')
        }
        if (index >= 10) {
          run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/012-enrollment-teacher.sql')
        }
        if (index >= 11) {
          run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/013-invitations.sql')
          if (index >= 12) run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/014-verified-phone.sql')
        }
        if (index >= 12) {
          if (index >= 13) run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/020-grade-sync-receipts.sql')
        }
        if (index >= 13) {
          if (index >= 14) run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/021-edit-versions.sql')
        }
        if (index >= 14) {
          await migrate(targets[index], 'neon/023-compact-attendance.sql')
          await migrate(targets[index], 'neon/025-enable-attendance-packing.sql')
        }
        if (index >= 15) {
          run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/026-temporary-password.sql')
        }
        if (index >= 16) {
          run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/029-roster-accounts.sql')
        }
        if (index >= 17) {
          run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/038-student-father-name.sql')
          if (index === 18) run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/042-student-contact-phones.sql')
        }
        run('import', files[index], urls[index + 1])
        run('compare', files[index], urls[index + 1])
      }
      expect(
        await Promise.all(
          files.map(
            async (file) =>
              z.object({ version: z.number() }).parse(JSON.parse(await readFile(file, 'utf8')))
                .version,
          ),
        ),
      ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19])
      expect(
        (
          await targets[18].query(
            'SELECT personal_phone, father_phone, mother_phone, other_phone, other_phone_label FROM students WHERE id = $1',
            [student],
          )
        ).rows,
      ).toEqual([
        {
          personal_phone: '01001',
          father_phone: '01002',
          mother_phone: '01003',
          other_phone: '01004',
          other_phone_label: 'Home',
        },
      ])
      expect(
        (await targets[17].query('SELECT father_name FROM students WHERE id = $1', [student])).rows,
      ).toEqual([{ father_name: 'Synthetic father' }])
      expect(
        (await targets[16].query('SELECT roster_phone, roster_managed FROM teachers')).rows,
      ).toEqual([{ roster_phone: '+12025550144', roster_managed: true }])
      expect(
        (await targets[15].query('SELECT password_is_temporary FROM app_accounts')).rows,
      ).toEqual([{ password_is_temporary: true }])
      expect(
        (await targets[14].query('SELECT count(*)::int AS count FROM events WHERE payload_packed'))
          .rows[0].count,
      ).toBe(2)
      expect((await targets[12].query('SELECT * FROM grade_sync_receipts')).rows).toEqual([])
      expect((await targets[13].query('SELECT * FROM grade_sync_receipts')).rows).toEqual([receipt])
      run('compare', files[12], urls[14], false)
      expect(
        (
          await targets[12].query(
            "SELECT verified_phone FROM app_accounts WHERE auth_user_id = 'synthetic'",
          )
        ).rows[0],
      ).toEqual({ verified_phone: '+12025550140' })
      expect(
        (
          await targets[10].query('SELECT teacher_id FROM course_enrollments WHERE id = $1', [
            enrollmentA,
          ])
        ).rows[0].teacher_id,
      ).toBe(teacher)
      expect(
        (
          await targets[9].query('SELECT grade_decisions FROM course_enrollments WHERE id = $1', [
            enrollmentA,
          ])
        ).rows[0].grade_decisions,
      ).toEqual(decision)
      expect(
        (
          await targets[8].query('SELECT notes FROM course_enrollments WHERE id = $1', [
            enrollmentA,
          ])
        ).rows[0].notes,
      ).toBe('Synthetic note')
      expect(
        (
          await targets[7].query('SELECT teacher_id, active FROM students WHERE id = $1', [
            unassigned,
          ])
        ).rows[0],
      ).toEqual({ teacher_id: null, active: false })
      expect(
        (await targets[5].query('SELECT whatsapp, location, birth_year FROM students')).rows[0],
      ).toEqual({ whatsapp: '+123', location: 'Area', birth_year: 2000 })
      expect(
        (
          await targets[5].query('SELECT handbook_received FROM course_enrollments WHERE id = $1', [
            enrollmentA,
          ])
        ).rows[0].handbook_received,
      ).toBe(true)
      expect(
        (
          await targets[6].query(
            'SELECT attendance_minimum, practical_minimum, theory_minimum FROM courses WHERE id = $1',
            [courseA],
          )
        ).rows[0],
      ).toEqual({ attendance_minimum: 60, practical_minimum: 75.5, theory_minimum: 90 })
      expect(
        (
          await targets[5].query(
            'SELECT attendance_minimum, practical_minimum, theory_minimum FROM courses WHERE id = $1',
            [courseA],
          )
        ).rows[0],
      ).toEqual({ attendance_minimum: 70, practical_minimum: 80, theory_minimum: 80 })
      const stored = await targets[2].query(
        'SELECT level, practical::text, theory::text FROM course_enrollments ORDER BY level',
      )
      expect(stored.rows).toEqual([
        { level: 'One', practical: '87.5', theory: '92' },
        { level: 'Two', practical: '71', theory: '81.5' },
      ])
      expect(
        (
          await targets[2].query(
            "SELECT count(*)::int AS count FROM events WHERE enrollment_id::text = payload->>'enrollmentId'",
          )
        ).rows[0].count,
      ).toBe(2)
      expect(
        (
          await targets[2].query('SELECT sequence::text FROM events WHERE enrollment_id = $1', [
            enrollmentA,
          ])
        ).rows[0].sequence,
      ).toBe('9007199254740993')
      expect(
        (
          await targets[2].query(
            "SELECT nextval(pg_get_serial_sequence('events', 'sequence'))::text AS next",
          )
        ).rows[0].next,
      ).toBe('9007199254740995')
      expect(
        (
          await targets[0].query(
            "SELECT nextval(pg_get_serial_sequence('events', 'sequence'))::text AS next",
          )
        ).rows[0].next,
      ).toBe('1')
      expect(
        (await targets[2].query('SELECT first_name, last_name FROM students')).rows[0],
      ).toEqual({ first_name: 'First', last_name: 'Last' })
      expect(
        (
          await targets[3].query('SELECT active FROM course_enrollments WHERE id = $1', [
            enrollmentA,
          ])
        ).rows[0].active,
      ).toBe(false)
      expect(
        (await targets[4].query('SELECT open FROM courses WHERE id = $1', [courseA])).rows[0].open,
      ).toBe(false)
      await targets[0].query("INSERT INTO courses (id, name) VALUES ($1, 'Extra course')", [
        crypto.randomUUID(),
      ])
      run('compare', files[0], urls[1], false)
    } finally {
      await Promise.all(pools.map((pool) => pool.end()))
      for (const name of names) await admin.query(`DROP DATABASE IF EXISTS "${name}"`)
      await admin.end()
      await rm(directory, { recursive: true, force: true })
    }
  },
  // Each legacy version starts several CLI processes, which is slower on Windows.
  process.platform === 'win32' ? 300_000 : 120_000,
)
