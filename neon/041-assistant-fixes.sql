CREATE TABLE IF NOT EXISTS public.assistant_fix_owners (
  owner_user_id text PRIMARY KEY REFERENCES public.app_accounts(auth_user_id) ON DELETE CASCADE,
  bridge_hash bytea NOT NULL UNIQUE CHECK (octet_length(bridge_hash) = 32)
);

CREATE TABLE IF NOT EXISTS public.assistant_fix_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id text NOT NULL REFERENCES public.assistant_fix_owners(owner_user_id) ON DELETE CASCADE,
  session_id uuid NOT NULL,
  grant_id uuid NOT NULL,
  grant_expiry text,
  bridge_hash bytea NOT NULL CHECK (octet_length(bridge_hash) = 32),
  brief text NOT NULL CHECK (char_length(brief) BETWEEN 5 AND 1000),
  status text NOT NULL DEFAULT 'prepared' CHECK (status IN (
    'prepared', 'queued', 'claimed', 'started', 'declined', 'failed', 'cancelled', 'expired'
  )),
  prepared_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  confirmed_at timestamptz,
  claimed_at timestamptz,
  authorized_at timestamptz,
  thread_id text CHECK (char_length(thread_id) IN (36, 40)),
  CHECK ((status = 'prepared') = (confirmed_at IS NULL)),
  CONSTRAINT assistant_fix_requests_claim_state CHECK (
    status = 'expired' OR (status IN ('claimed', 'started', 'declined', 'failed')) = (claimed_at IS NOT NULL)
  ),
  CONSTRAINT assistant_fix_requests_authorization_state CHECK (authorized_at IS NULL OR claimed_at IS NOT NULL),
  CONSTRAINT assistant_fix_requests_started_state CHECK (
    status <> 'started' OR (authorized_at IS NOT NULL AND thread_id IS NOT NULL)
  ),
  CHECK (thread_id IS NULL OR status IN ('started', 'declined', 'failed'))
);

CREATE INDEX IF NOT EXISTS assistant_fix_requests_owner_idx
  ON public.assistant_fix_requests(owner_user_id, confirmed_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS assistant_fix_requests_prepared_idx
  ON public.assistant_fix_requests(prepared_at);
CREATE INDEX IF NOT EXISTS assistant_fix_requests_queued_idx
  ON public.assistant_fix_requests(confirmed_at, id) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS assistant_fix_requests_claimed_idx
  ON public.assistant_fix_requests(COALESCE(authorized_at, claimed_at), id) WHERE status = 'claimed';

REVOKE ALL ON TABLE public.assistant_fix_owners, public.assistant_fix_requests FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.assistant_fix_owners, public.assistant_fix_requests FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.assistant_fix_owners, public.assistant_fix_requests FROM authenticated;
  END IF;
END $$;
