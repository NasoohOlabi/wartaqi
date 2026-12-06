ALTER TABLE public.course_messages ADD COLUMN IF NOT EXISTS poll jsonb;

CREATE TABLE IF NOT EXISTS public.course_message_poll_votes (
  message_id uuid NOT NULL REFERENCES public.course_messages(id) ON DELETE CASCADE,
  voter_subject text NOT NULL,
  option_index smallint NOT NULL CHECK (option_index BETWEEN 0 AND 11),
  PRIMARY KEY (message_id, voter_subject, option_index)
);

CREATE INDEX IF NOT EXISTS course_message_poll_votes_option_idx
  ON public.course_message_poll_votes(message_id, option_index);

REVOKE ALL ON TABLE public.course_message_poll_votes FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.course_message_poll_votes FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.course_message_poll_votes FROM authenticated;
  END IF;
END $$;
