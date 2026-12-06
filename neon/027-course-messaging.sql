CREATE TABLE IF NOT EXISTS public.course_message_rooms (
  course_id uuid NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  group_id text NOT NULL CHECK (
    group_id IN ('announcements', 'unassigned') OR
    group_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ),
  PRIMARY KEY (course_id, group_id)
);

CREATE TABLE IF NOT EXISTS public.course_messages (
  id uuid PRIMARY KEY,
  sequence bigint GENERATED ALWAYS AS IDENTITY,
  course_id uuid NOT NULL,
  group_id text NOT NULL,
  author_subject text NOT NULL,
  sender_name text NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (course_id, group_id) REFERENCES public.course_message_rooms(course_id, group_id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS course_messages_room_sequence_idx
  ON public.course_messages(course_id, group_id, sequence);
CREATE INDEX IF NOT EXISTS course_message_active_student_idx
  ON public.course_enrollments(student_id, course_id) WHERE active;
CREATE INDEX IF NOT EXISTS course_message_active_teacher_idx
  ON public.course_enrollments(teacher_id, course_id) WHERE active;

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
        (a.role = 'student' AND learner.active) OR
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
    JOIN public.students learner ON learner.id = e.student_id AND learner.active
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

CREATE OR REPLACE FUNCTION public.notify_course_message_changed()
RETURNS trigger LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM pg_notify('wartaq_course_message', NEW.course_id::text || ':' || NEW.group_id);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE TRIGGER notify_course_message_changed
  AFTER INSERT ON public.course_messages FOR EACH ROW EXECUTE FUNCTION public.notify_course_message_changed();

REVOKE ALL ON TABLE public.course_message_rooms, public.course_messages FROM PUBLIC;
REVOKE ALL ON FUNCTION public.wartaq_message_rooms(text, uuid, text), public.notify_course_message_changed() FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.course_message_rooms, public.course_messages FROM anon;
    REVOKE ALL ON FUNCTION public.wartaq_message_rooms(text, uuid, text), public.notify_course_message_changed() FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.course_message_rooms, public.course_messages FROM authenticated;
    REVOKE ALL ON FUNCTION public.wartaq_message_rooms(text, uuid, text), public.notify_course_message_changed() FROM authenticated;
  END IF;
END $$;
