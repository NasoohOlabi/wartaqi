SELECT pg_advisory_xact_lock(hashtextextended('auth-mutations', 0));

ALTER TABLE teachers ADD COLUMN IF NOT EXISTS roster_phone text;
ALTER TABLE teachers ADD COLUMN IF NOT EXISTS roster_managed boolean NOT NULL DEFAULT false;

-- Migration 002 can seed a legacy grant when all migrations are reapplied. Reserved
-- identities for the new roster-only teachers must stay unprovisioned until eligible.
DELETE FROM app_accounts a USING teachers t
WHERE a.teacher_id = t.id AND a.role = 'teacher' AND t.roster_managed
  AND NOT EXISTS (SELECT FROM neon_auth."user" u WHERE u.id::text = a.auth_user_id);

CREATE OR REPLACE FUNCTION wartaq_roster_phone(raw_phone text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  WITH normalized AS (
    SELECT translate(
      btrim(raw_phone, E' \t\n\r\f' || chr(11) || chr(160)),
      '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹ ()-', '01234567890123456789'
    ) AS digits
    WHERE length(raw_phone) <= 40
  ), international AS (
    SELECT CASE
      WHEN digits LIKE '00%' THEN '+' || substr(digits, 3)
      WHEN digits ~ '^09[0-9]{8}$' THEN '+963' || substr(digits, 2)
      WHEN digits ~ '^[1-9][0-9]{10,14}$' THEN '+' || digits
      ELSE digits
    END AS phone
    FROM normalized
  )
  SELECT phone FROM international WHERE phone ~ '^\+[1-9][0-9]{6,14}$'
$$;

CREATE OR REPLACE FUNCTION wartaq_reconcile_roster_accounts(
  roster_role text DEFAULT NULL,
  roster_ids uuid[] DEFAULT NULL,
  previous_numbers text[] DEFAULT ARRAY[]::text[],
  phone_edits uuid[] DEFAULT ARRAY[]::uuid[]
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  affected_numbers text[];
  withdrawn_accounts text[];
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('auth-mutations', 0));

  SELECT previous_numbers || COALESCE(array_agg(phone), ARRAY[]::text[])
    INTO affected_numbers
    FROM (
      SELECT wartaq_roster_phone(whatsapp) AS phone FROM students WHERE roster_role = 'student' AND id = ANY(roster_ids)
      UNION ALL
      SELECT wartaq_roster_phone(roster_phone) FROM teachers WHERE roster_role = 'teacher' AND id = ANY(roster_ids)
      UNION ALL
      SELECT verified_phone FROM app_accounts WHERE role = roster_role
        AND COALESCE(student_id, teacher_id) = ANY(roster_ids)
    ) AS selected;

  -- Release conflicted and replaced usernames before assigning newly eligible numbers.
  WITH roster AS MATERIALIZED (
    SELECT id, 'student' AS role, active, wartaq_roster_phone(whatsapp) AS phone FROM students
    UNION ALL
    SELECT id, 'teacher', active AND (expires_at IS NULL OR expires_at > now()), wartaq_roster_phone(roster_phone)
    FROM teachers WHERE roster_managed
  ), shared AS (
    SELECT phone FROM roster WHERE active AND phone IS NOT NULL GROUP BY phone HAVING count(*) > 1
  ), changed AS (
    UPDATE app_accounts a SET verified_phone = NULL
    FROM roster r WHERE a.role = r.role AND COALESCE(a.student_id, a.teacher_id) = r.id AND a.verified_phone IS NOT NULL AND (
      (r.role = roster_role AND r.id = ANY(roster_ids) AND NOT r.active)
      OR (r.role = roster_role AND r.id = ANY(phone_edits) AND a.verified_phone IS DISTINCT FROM r.phone)
      OR (r.active AND a.verified_phone = r.phone
        AND (roster_ids IS NULL OR r.phone = ANY(affected_numbers))
        AND r.phone IN (SELECT phone FROM shared))
    ) RETURNING a.auth_user_id
  )
  SELECT array_agg(auth_user_id) INTO withdrawn_accounts FROM changed;

  IF withdrawn_accounts IS NOT NULL THEN
    DELETE FROM neon_auth.session WHERE "userId"::text = ANY(withdrawn_accounts);
    DELETE FROM neon_auth.verification v WHERE EXISTS (
      SELECT FROM unnest(withdrawn_accounts) AS changed(subject)
      WHERE (starts_with(v.identifier, 'wartaq:invitation-link:') AND starts_with(v.value, changed.subject || ':'))
         OR (starts_with(v.identifier, 'wartaq:telegram:') AND right(v.identifier, length(changed.subject) + 1) = ':' || changed.subject)
    );
  END IF;

  WITH roster AS MATERIALIZED (
    SELECT id, name, 'student' AS role, NULL::uuid AS reserved_id, wartaq_roster_phone(whatsapp) AS phone FROM students WHERE active
    UNION ALL
    SELECT id, name, 'teacher', auth_user_id::uuid, wartaq_roster_phone(roster_phone)
    FROM teachers WHERE roster_managed AND active AND (expires_at IS NULL OR expires_at > now())
      AND auth_user_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
  ), unique_numbers AS (
    SELECT phone FROM roster WHERE phone IS NOT NULL GROUP BY phone HAVING count(*) = 1
  ), eligible AS MATERIALIZED (
    SELECT r.id AS roster_id, r.name, r.role, r.reserved_id, r.phone, a.auth_user_id
    FROM roster r JOIN unique_numbers USING (phone)
    LEFT JOIN app_accounts a ON a.role = r.role AND COALESCE(a.student_id, a.teacher_id) = r.id
    WHERE (roster_ids IS NULL OR (r.role = roster_role AND r.id = ANY(roster_ids)) OR r.phone = ANY(affected_numbers))
      AND a.verified_phone IS NULL
      AND NOT EXISTS (SELECT FROM app_accounts existing WHERE existing.verified_phone = r.phone)
  ), updated_accounts AS (
    UPDATE app_accounts a SET verified_phone = e.phone
    FROM eligible e WHERE a.auth_user_id = e.auth_user_id
      AND EXISTS (SELECT FROM neon_auth."user" u WHERE u.id::text = e.auth_user_id)
  ), identities AS MATERIALIZED (
    SELECT roster_id, role, name, phone, COALESCE(reserved_id, gen_random_uuid()) AS user_id FROM eligible e
    WHERE auth_user_id IS NULL AND (reserved_id IS NULL
      OR NOT EXISTS (SELECT FROM neon_auth."user" u WHERE u.id = e.reserved_id))
  ), users AS (
    INSERT INTO neon_auth."user" (id, name, email, "emailVerified")
    SELECT user_id, name, user_id::text || '@invitation.invalid', true FROM identities
    RETURNING id
  ), credentials AS (
    INSERT INTO neon_auth.account ("accountId", "providerId", "userId")
    SELECT id::text, 'credential', id FROM users
    RETURNING "userId"
  )
  INSERT INTO app_accounts (auth_user_id, role, teacher_id, student_id, verified_phone)
  SELECT i.user_id::text, i.role, CASE WHEN i.role = 'teacher' THEN i.roster_id END,
    CASE WHEN i.role = 'student' THEN i.roster_id END, i.phone FROM identities i
  JOIN credentials c ON c."userId" = i.user_id;
END
$$;

-- Existing identities and passwords are preserved. Legacy verified numbers distinct from the
-- contact field remain in place until an administrator explicitly edits the roster phone.
DO $$ BEGIN
  -- The all-files migration runner replays this before migration 039.
  -- Skip the historical bulk provisioning after that migration has run.
  IF to_regclass('public.students_teacher_idx') IS NULL THEN
    PERFORM wartaq_reconcile_roster_accounts();
  END IF;
END $$;
