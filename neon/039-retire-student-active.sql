-- Keep the legacy column for backup and older roster payloads. Runtime scope
-- follows the roster assignment, course membership and account grant.
CREATE INDEX IF NOT EXISTS students_teacher_idx ON public.students(teacher_id);
DROP INDEX IF EXISTS public.students_teacher_active_idx;

CREATE OR REPLACE FUNCTION public.wartaq_message_rooms(
  subject text, target_course uuid DEFAULT NULL, target_group text DEFAULT NULL
)
RETURNS TABLE (course_id uuid, course_name text, group_id text, group_name text, can_post boolean)
LANGUAGE sql STABLE
AS $$
  WITH actor AS (
    SELECT a.role, a.student_id, a.teacher_id,
      a.role IN ('student', 'teacher') OR staff.access_mode <> 'read_only' AS can_write
    FROM public.app_accounts a
    LEFT JOIN public.students learner ON learner.id = a.student_id
    LEFT JOIN public.teachers staff ON staff.id = a.teacher_id
    WHERE a.auth_user_id = subject AND a.active
      AND (a.expires_at IS NULL OR a.expires_at > statement_timestamp())
      AND NOT a.invitation_requires_setup AND NOT a.password_is_temporary
      AND (
        (a.role = 'student' AND learner.id IS NOT NULL) OR
        (a.role IN ('teacher', 'administrator') AND staff.active
          AND (staff.expires_at IS NULL OR staff.expires_at > statement_timestamp())
          AND (a.role = 'teacher' OR staff.access_mode <> 'write_only'))
      )
  ), own_groups AS (
    SELECT e.course_id, e.teacher_id
    FROM actor a JOIN public.course_enrollments e ON e.student_id = a.student_id
    WHERE a.role = 'student' AND e.active AND (target_course IS NULL OR e.course_id = target_course)
      AND (target_group IS NULL OR target_group = 'announcements' OR target_group = COALESCE(e.teacher_id::text, 'unassigned'))
    UNION
    SELECT e.course_id, e.teacher_id
    FROM actor a JOIN public.course_enrollments e ON e.teacher_id = a.teacher_id
    WHERE a.role = 'teacher' AND e.active AND (target_course IS NULL OR e.course_id = target_course)
      AND (target_group IS NULL OR target_group = 'announcements' OR target_group = e.teacher_id::text)
  ), admin_groups AS (
    SELECT e.course_id, COALESCE(e.teacher_id::text, 'unassigned') AS group_id
    FROM actor a CROSS JOIN public.course_enrollments e
    WHERE a.role = 'administrator' AND e.active AND (target_course IS NULL OR e.course_id = target_course)
      AND (target_group IS NULL OR target_group = COALESCE(e.teacher_id::text, 'unassigned'))
    UNION
    SELECT r.course_id, r.group_id
    FROM actor a CROSS JOIN public.course_message_rooms r
    WHERE a.role = 'administrator' AND r.group_id <> 'announcements'
      AND (target_course IS NULL OR r.course_id = target_course)
      AND (target_group IS NULL OR r.group_id = target_group)
  ), rooms AS (
    SELECT c.id AS course_id, 'announcements' AS group_id
    FROM actor a CROSS JOIN public.courses c
    WHERE a.role = 'administrator' AND (target_course IS NULL OR c.id = target_course)
      AND (target_group IS NULL OR target_group = 'announcements')
    UNION ALL
    SELECT DISTINCT g.course_id, 'announcements' FROM own_groups g
    UNION ALL
    SELECT g.course_id, COALESCE(g.teacher_id::text, 'unassigned') FROM own_groups g
    UNION ALL
    SELECT g.course_id, g.group_id FROM admin_groups g
  )
  SELECT c.id, c.name, r.group_id, t.name,
    c.open AND a.can_write AND (a.role <> 'student' OR r.group_id <> 'announcements')
  FROM rooms r
  JOIN public.courses c ON c.id = r.course_id
  CROSS JOIN actor a
  LEFT JOIN public.teachers t ON t.id = (
    CASE WHEN r.group_id NOT IN ('announcements', 'unassigned') THEN r.group_id::uuid END
  )
  WHERE target_group IS NULL OR r.group_id = target_group;
$$;

CREATE OR REPLACE FUNCTION public.wartaq_direct_message_peers(
  subject text, target_peer uuid DEFAULT NULL, target_student uuid DEFAULT NULL
)
RETURNS TABLE (peer_id uuid, peer_name text, staff_subject uuid, student_subject uuid)
LANGUAGE sql STABLE
AS $$
  WITH eligible AS NOT MATERIALIZED (
    SELECT a.auth_user_id, u.id, a.role, staff.id AS teacher_id,
      learner.id AS student_id, learner.teacher_id AS assigned_teacher_id,
      COALESCE(learner.name, staff.name) AS name,
      NOT (a.invitation_requires_setup OR a.password_is_temporary) AS setup_complete
    FROM public.app_accounts a
    JOIN neon_auth."user" u ON u.id = CASE
      WHEN pg_input_is_valid(a.auth_user_id, 'uuid') THEN a.auth_user_id::uuid END
      AND u.id::text = a.auth_user_id
    LEFT JOIN public.students learner ON learner.id = a.student_id
    LEFT JOIN public.teachers staff ON staff.id = a.teacher_id
    WHERE a.active AND (a.expires_at IS NULL OR a.expires_at > statement_timestamp())
      AND (a.role = 'teacher' OR NOT (a.invitation_requires_setup OR a.password_is_temporary))
      AND (
        (a.role = 'student' AND learner.id IS NOT NULL) OR
        (a.role IN ('teacher', 'administrator') AND staff.active
          AND (staff.expires_at IS NULL OR staff.expires_at > statement_timestamp())
          AND (a.role = 'teacher' OR staff.access_mode = 'read_write'))
      )
  )
  -- Keep staff/student rooms in their original order. Staff pairs use UUID order.
  SELECT peer.id, peer.name,
    CASE
      WHEN actor.role = 'student' THEN peer.id
      WHEN peer.role = 'student' THEN actor.id
      ELSE LEAST(actor.id, peer.id)
    END,
    CASE
      WHEN actor.role = 'student' THEN actor.id
      WHEN peer.role = 'student' THEN peer.id
      ELSE GREATEST(actor.id, peer.id)
    END
  FROM eligible actor
  JOIN eligible peer ON (
    (actor.role = 'student' AND (peer.role = 'administrator' OR
      (peer.role = 'teacher' AND peer.setup_complete AND peer.teacher_id = actor.assigned_teacher_id))) OR
    (peer.role = 'student' AND (actor.role = 'administrator' OR
      (actor.role = 'teacher' AND actor.setup_complete AND actor.teacher_id = peer.assigned_teacher_id))) OR
    (actor.role = 'teacher' AND peer.role IN ('teacher', 'administrator') AND peer.id <> actor.id) OR
    (actor.role = 'administrator' AND peer.role = 'teacher')
  )
  WHERE actor.auth_user_id = $1
    AND ($2 IS NULL OR peer.auth_user_id = $2::text)
    AND ($3 IS NULL OR peer.student_id = $3);
$$;

-- Replacing the function does not reconcile or provision any existing account.
-- A student identity is created only when the student's phone is explicitly saved.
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
    SELECT id, 'student' AS role, true AS active, wartaq_roster_phone(whatsapp) AS phone FROM students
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
    SELECT id, name, 'student' AS role, NULL::uuid AS reserved_id, wartaq_roster_phone(whatsapp) AS phone FROM students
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
    WHERE auth_user_id IS NULL
      AND (role <> 'student' OR (roster_role = 'student' AND roster_id = ANY(phone_edits)))
      AND (reserved_id IS NULL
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
