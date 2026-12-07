CREATE TABLE IF NOT EXISTS public.direct_messages (
  id uuid PRIMARY KEY,
  sequence bigint GENERATED ALWAYS AS IDENTITY,
  staff_subject uuid NOT NULL,
  student_subject uuid NOT NULL,
  author_subject uuid NOT NULL,
  sender_name text NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (staff_subject <> student_subject),
  CHECK (author_subject IN (staff_subject, student_subject))
);

CREATE UNIQUE INDEX IF NOT EXISTS direct_messages_room_sequence_idx
  ON public.direct_messages(staff_subject, student_subject, sequence);

CREATE OR REPLACE FUNCTION public.wartaq_direct_message_peers(
  subject text, target_peer uuid DEFAULT NULL, target_student uuid DEFAULT NULL
)
RETURNS TABLE (peer_id uuid, peer_name text, staff_subject uuid, student_subject uuid)
LANGUAGE sql STABLE
AS $$
  WITH eligible AS NOT MATERIALIZED (
    SELECT a.auth_user_id, u.id, a.role, staff.id AS teacher_id,
      learner.id AS student_id, learner.teacher_id AS assigned_teacher_id,
      COALESCE(learner.name, staff.name) AS name
    FROM public.app_accounts a
    JOIN neon_auth."user" u ON u.id = CASE
      WHEN pg_input_is_valid(a.auth_user_id, 'uuid') THEN a.auth_user_id::uuid END
      AND u.id::text = a.auth_user_id
    LEFT JOIN public.students learner ON learner.id = a.student_id
    LEFT JOIN public.teachers staff ON staff.id = a.teacher_id
    WHERE a.active AND (a.expires_at IS NULL OR a.expires_at > statement_timestamp())
      AND NOT a.invitation_requires_setup AND NOT a.password_is_temporary
      AND (
        (a.role = 'student' AND learner.active) OR
        (a.role IN ('teacher', 'administrator') AND staff.active
          AND (staff.expires_at IS NULL OR staff.expires_at > statement_timestamp())
          AND (a.role = 'teacher' OR staff.access_mode = 'read_write'))
      )
  )
  SELECT peer.id, peer.name,
    CASE WHEN actor.role = 'student' THEN peer.id ELSE actor.id END,
    CASE WHEN actor.role = 'student' THEN actor.id ELSE peer.id END
  FROM eligible actor
  JOIN eligible peer ON (
    (actor.role = 'student' AND (peer.role = 'administrator' OR
      (peer.role = 'teacher' AND peer.teacher_id = actor.assigned_teacher_id))) OR
    (peer.role = 'student' AND (actor.role = 'administrator' OR
      (actor.role = 'teacher' AND actor.teacher_id = peer.assigned_teacher_id)))
  )
  WHERE actor.auth_user_id = $1
    AND ($2 IS NULL OR peer.auth_user_id = $2::text)
    AND ($3 IS NULL OR peer.student_id = $3);
$$;

CREATE OR REPLACE FUNCTION public.notify_direct_message_changed()
RETURNS trigger LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM pg_notify('wartaq_direct_message', NEW.staff_subject::text || ':' || NEW.student_subject::text);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE TRIGGER notify_direct_message_changed
  AFTER INSERT ON public.direct_messages FOR EACH ROW EXECUTE FUNCTION public.notify_direct_message_changed();

REVOKE ALL ON TABLE public.direct_messages FROM PUBLIC;
REVOKE ALL ON FUNCTION public.wartaq_direct_message_peers(text, uuid, uuid), public.notify_direct_message_changed() FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.direct_messages FROM anon;
    REVOKE ALL ON FUNCTION public.wartaq_direct_message_peers(text, uuid, uuid), public.notify_direct_message_changed() FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.direct_messages FROM authenticated;
    REVOKE ALL ON FUNCTION public.wartaq_direct_message_peers(text, uuid, uuid), public.notify_direct_message_changed() FROM authenticated;
  END IF;
END $$;
