CREATE TABLE IF NOT EXISTS public.assistant_chats (
  id uuid PRIMARY KEY,
  owner_user_id uuid NOT NULL REFERENCES neon_auth."user"(id) ON DELETE CASCADE,
  owner_account_id text NOT NULL REFERENCES public.app_accounts(auth_user_id) ON DELETE CASCADE,
  access_fingerprint bytea CHECK (octet_length(access_fingerprint) = 32),
  teacher_scope uuid[] NOT NULL DEFAULT '{}'::uuid[],
  title text NOT NULL CHECK (char_length(title) <= 80),
  preview text NOT NULL DEFAULT '' CHECK (char_length(preview) <= 160),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  pinned boolean NOT NULL DEFAULT false,
  archived boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  turn_serial bigint NOT NULL DEFAULT 1 CHECK (turn_serial > 0),
  messages jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (
    jsonb_typeof(messages) = 'array' AND octet_length(messages::text) <= 1048576
  ),
  context jsonb CHECK (jsonb_typeof(context) = 'object' AND octet_length(context::text) <= 49152),
  CHECK (owner_user_id::text = owner_account_id),
  CHECK (
    (access_fingerprint IS NOT NULL AND context IS NOT NULL AND char_length(title) > 0) OR
    (access_fingerprint IS NULL AND teacher_scope = '{}'::uuid[] AND context IS NULL
      AND messages = '[]'::jsonb AND title = ''
      AND preview = '' AND NOT pinned AND NOT archived)
  )
);

-- A deleted row keeps only its identity and bookkeeping so a stale create
-- cannot reuse the ID. Full chat history is removed by either ownership cascade.
CREATE INDEX IF NOT EXISTS assistant_chats_history_idx
  ON public.assistant_chats(owner_account_id, access_fingerprint, pinned DESC, updated_at DESC, id)
  WHERE access_fingerprint IS NOT NULL;
CREATE INDEX IF NOT EXISTS assistant_chats_owner_idx
  ON public.assistant_chats(owner_account_id);
CREATE INDEX IF NOT EXISTS assistant_chats_auth_user_idx
  ON public.assistant_chats(owner_user_id);

REVOKE ALL ON TABLE public.assistant_chats FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.assistant_chats FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.assistant_chats FROM authenticated;
  END IF;
END $$;
