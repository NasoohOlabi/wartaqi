-- Separate opt-in organization channel. No personal chat history is imported.
CREATE TABLE IF NOT EXISTS wa_managed (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sender text NOT NULL, provider_id text,
 phone text NOT NULL, course uuid, student uuid, permission uuid, actor uuid, batch uuid,
 body text NOT NULL, template text, language text, state text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), due timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(), cost_micros int NOT NULL DEFAULT 0,
 UNIQUE(sender,provider_id), UNIQUE(sender,batch,phone)
);
CREATE INDEX IF NOT EXISTS wa_dispatch ON wa_managed(sender,due) WHERE state='queued';
CREATE INDEX IF NOT EXISTS wa_thread ON wa_managed(sender,phone,created_at DESC);
CREATE TABLE IF NOT EXISTS wa_receipt (
 sender text, provider_id text, status text, received_at timestamptz DEFAULT now(),
 PRIMARY KEY(sender,provider_id,status)
);
CREATE TABLE IF NOT EXISTS wa_inbox (
 sender text, phone text, owner uuid, seen_at timestamptz, closed boolean DEFAULT false,
 PRIMARY KEY(sender,phone)
);
REVOKE ALL ON wa_managed,wa_receipt,wa_inbox FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
  REVOKE ALL ON wa_managed,wa_receipt,wa_inbox FROM anon;
 END IF;
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
  REVOKE ALL ON wa_managed,wa_receipt,wa_inbox FROM authenticated;
 END IF;
END $$;
