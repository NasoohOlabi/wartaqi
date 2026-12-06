import { createHash, randomBytes } from 'node:crypto'
import type { PoolClient } from 'pg'
import { z } from 'zod'

const prefix = 'wartaq:invitation-link:'

export const signInEligibility = `
  a.active AND (a.expires_at IS NULL OR a.expires_at > now())
  AND ((a.role = 'student' AND EXISTS (SELECT 1 FROM students s WHERE s.id = a.student_id AND s.active))
    OR (a.role IN ('teacher', 'administrator') AND EXISTS (
      SELECT 1 FROM teachers t WHERE t.id = a.teacher_id AND t.active
        AND (t.expires_at IS NULL OR t.expires_at > now())
    )))`

export const invitationEligibility = `
  a.verified_phone IS NOT NULL AND a.role IN ('student', 'teacher') AND ${signInEligibility}`

export const invitationBinding = `
  concat(a.auth_user_id, ':', a.verified_phone, ':', a.role, ':', coalesce(a.student_id, a.teacher_id))`

export function invitationIdentifier(code: string) {
  return prefix + createHash('sha256').update(code).digest('base64url')
}

export async function revokeInvitationLinks(client: PoolClient, userId: string) {
  await client.query(
    'DELETE FROM neon_auth.verification WHERE starts_with(identifier, $1) AND starts_with(value, $2)',
    [prefix, userId + ':'],
  )
}

export async function issueInvitationLink(client: PoolClient, userId: string) {
  const found = await client.query(
    `SELECT ${invitationBinding} AS binding FROM app_accounts a
     JOIN neon_auth."user" u ON u.id::text = a.auth_user_id
     WHERE a.auth_user_id = $1 AND ${invitationEligibility} FOR UPDATE OF a`,
    [userId],
  )
  if (!found.rowCount) return null
  const binding = z.string().parse(found.rows[0]?.binding)
  const code = randomBytes(32).toString('base64url')
  await revokeInvitationLinks(client, userId)
  await client.query(
    `DELETE FROM neon_auth.verification
     WHERE starts_with(identifier, $1) AND "expiresAt" <= statement_timestamp()`,
    [prefix],
  )
  await client.query(
    `INSERT INTO neon_auth.verification (identifier, value, "expiresAt")
     VALUES ($1, $2, statement_timestamp() + interval '7 days')`,
    [invitationIdentifier(code), binding],
  )
  return code
}
