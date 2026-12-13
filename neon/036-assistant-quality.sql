CREATE TABLE IF NOT EXISTS public.assistant_quality_events (
  feedback_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chat_id uuid NOT NULL REFERENCES public.assistant_chats(id) ON DELETE CASCADE,
  message_index integer NOT NULL CHECK (message_index > 0),
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  role text NOT NULL CHECK (role IN ('administrator', 'teacher', 'student')),
  locale text NOT NULL CHECK (locale IN ('en', 'ar')),
  provider text NOT NULL CHECK (provider IN ('none', 'lm_studio', 'openai')),
  model text NOT NULL CHECK (model IN (
    'none', 'custom', 'gpt-6-luna', 'gpt-4.1', 'gpt-4.1-mini', 'gpt-4.1-nano',
    'gpt-4o', 'gpt-4o-mini', 'gpt-5', 'gpt-5-mini', 'gpt-5-nano', 'prism-ml/bonsai-27b'
  )),
  version text NOT NULL CHECK (version ~ '^wartaq_agent_v[0-9]{1,6}$'),
  build text CHECK (build ~ '^([0-9a-f]{16}|[0-9a-f]{40})$'),
  tools text[] NOT NULL CHECK (cardinality(tools) <= 16 AND tools <@ ARRAY[
    'get_account', 'get_profile', 'get_my_attendance', 'list_courses', 'find_students',
    'get_student_details', 'get_course_attendance_view', 'get_course_workflow',
    'get_notebook_history', 'export_course_report', 'update_profile', 'update_student',
    'sync_attendance', 'sync_student', 'append_events', 'save_student',
    'create_student_in_course', 'save_course', 'set_course_status', 'set_course_thresholds',
    'save_enrollment', 'save_grades', 'save_grade_decision', 'set_handbook_received'
  ]),
  features text[] NOT NULL CHECK (cardinality(features) <= 24 AND features <@ ARRAY[
    'language_en', 'language_ar', 'exact_date', 'relative_date', 'date_range', 'course_reference',
    'student_reference', 'own_attendance', 'count_requested', 'file_requested', 'status_requested',
    'has_context', 'followup', 'repeated_question', 'dissatisfaction_cue', 'guidance_requested',
    'write_requested', 'approval', 'report', 'weekday', 'correction', 'month_name', 'mixed_language'
  ]),
  signal text NOT NULL CHECK (signal IN (
    'ok', 'unsupported', 'provider_failure', 'rate_limited', 'denied', 'no_evidence', 'clarification',
    'clarification_loop', 'repeat', 'likely_dissatisfaction', 'wrong_tool', 'invalid', 'unavailable'
  )),
  intent text NOT NULL CHECK (intent IN (
    'attendance_read', 'attendance_write', 'attendance_report', 'courses', 'enrollment',
    'grades', 'students', 'notes', 'account', 'help', 'unknown'
  )),
  tokens integer CHECK (tokens >= 0),
  elapsed_ms integer NOT NULL CHECK (elapsed_ms >= 0),
  route text NOT NULL CHECK (route IN ('help', 'deterministic', 'inference')),
  repeated boolean NOT NULL,
  rating text CHECK (rating IN ('up', 'down')),
  UNIQUE (chat_id, message_index)
);

CREATE INDEX IF NOT EXISTS assistant_quality_expiry_idx
  ON public.assistant_quality_events(observed_at);

-- Website deletion retains the chat UUID to prevent stale creation replay.
-- Clear its feedback even when an older web image performs that deletion.
CREATE OR REPLACE FUNCTION public.clear_deleted_assistant_chat_quality()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  DELETE FROM public.assistant_quality_events WHERE chat_id = NEW.id;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS assistant_chat_quality_delete ON public.assistant_chats;
CREATE TRIGGER assistant_chat_quality_delete
  AFTER UPDATE OF access_fingerprint ON public.assistant_chats
  FOR EACH ROW
  WHEN (OLD.access_fingerprint IS NOT NULL AND NEW.access_fingerprint IS NULL)
  EXECUTE FUNCTION public.clear_deleted_assistant_chat_quality();

-- Session and turn numbers are ordinals within the retained review window.
-- They can change as turns expire and cannot be used to address chats or feedback.
CREATE OR REPLACE VIEW public.assistant_quality_review AS
SELECT observed_at, updated_at, role, locale, provider, model, version, build,
       tools, features, signal, intent, tokens, elapsed_ms, route, repeated, rating,
       (signal NOT IN ('ok', 'clarification') OR repeated OR coalesce(rating = 'down', false)) AS flagged,
       dense_rank() OVER (ORDER BY chat_id) AS session_number,
       row_number() OVER (PARTITION BY chat_id ORDER BY message_index) AS turn_number
FROM public.assistant_quality_events
WHERE observed_at > statement_timestamp() - interval '168 hours';

REVOKE ALL ON TABLE public.assistant_quality_events, public.assistant_quality_review FROM PUBLIC;
REVOKE ALL ON FUNCTION public.clear_deleted_assistant_chat_quality() FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.assistant_quality_events, public.assistant_quality_review FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.assistant_quality_events, public.assistant_quality_review FROM authenticated;
  END IF;
END $$;
