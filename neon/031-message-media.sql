DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'public.course_messages'::regclass
      AND conname = 'course_messages_body_length_check'
  ) THEN
    ALTER TABLE public.course_messages DROP CONSTRAINT IF EXISTS course_messages_body_check;
    ALTER TABLE public.course_messages ADD CONSTRAINT course_messages_body_length_check
      CHECK (char_length(body) BETWEEN 0 AND 2000);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.course_message_media (
  message_id uuid PRIMARY KEY REFERENCES public.course_messages(id) ON DELETE CASCADE,
  kind text NOT NULL,
  mime_type text NOT NULL,
  filename text NOT NULL CHECK (octet_length(filename) BETWEEN 1 AND 255),
  bytes bytea NOT NULL,
  byte_length integer GENERATED ALWAYS AS (octet_length(bytes)) STORED,
  digest bytea GENERATED ALWAYS AS (sha256(bytes)) STORED,
  CHECK (
    (kind = 'image' AND mime_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif')
      AND byte_length BETWEEN 1 AND 8388608) OR
    (kind = 'video' AND mime_type IN ('video/mp4', 'video/webm', 'video/quicktime')
      AND byte_length BETWEEN 1 AND 25165824) OR
    (kind = 'voice' AND mime_type IN ('audio/webm', 'audio/ogg', 'audio/mp4')
      AND byte_length BETWEEN 1 AND 4194304)
  )
);
ALTER TABLE public.course_message_media ALTER COLUMN bytes SET STORAGE EXTERNAL;

CREATE INDEX IF NOT EXISTS course_messages_author_created_idx
  ON public.course_messages(author_subject, created_at);

REVOKE ALL ON TABLE public.course_message_media FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.course_message_media FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.course_message_media FROM authenticated;
  END IF;
END $$;
