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
        (a.role = 'student' AND learner.active) OR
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
