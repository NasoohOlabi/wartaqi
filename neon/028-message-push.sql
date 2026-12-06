CREATE TABLE IF NOT EXISTS message_push_subscriptions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_id uuid NOT NULL UNIQUE REFERENCES neon_auth.session(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE CHECK (octet_length(endpoint) BETWEEN 1 AND 2048),
  p256dh text NOT NULL CHECK (length(p256dh) = 87),
  auth text NOT NULL CHECK (length(auth) = 22),
  locale text NOT NULL CHECK (locale IN ('en', 'ar'))
);

CREATE TABLE IF NOT EXISTS message_push_deliveries (
  subscription_id bigint NOT NULL REFERENCES message_push_subscriptions(id) ON DELETE CASCADE,
  course_id uuid NOT NULL,
  group_id text NOT NULL,
  message_id uuid NOT NULL REFERENCES course_messages(id) ON DELETE CASCADE,
  session_id uuid NOT NULL REFERENCES neon_auth.session(id) ON DELETE CASCADE,
  attempts smallint NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT statement_timestamp() + interval '15 minutes',
  PRIMARY KEY (subscription_id, course_id, group_id)
);

CREATE INDEX IF NOT EXISTS message_push_deliveries_available
  ON message_push_deliveries (available_at, subscription_id);
CREATE INDEX IF NOT EXISTS message_push_deliveries_expiry
  ON message_push_deliveries (expires_at);
CREATE INDEX IF NOT EXISTS message_push_deliveries_session
  ON message_push_deliveries (session_id);
CREATE INDEX IF NOT EXISTS message_push_deliveries_message
  ON message_push_deliveries (message_id);

REVOKE ALL ON message_push_subscriptions, message_push_deliveries FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON message_push_subscriptions, message_push_deliveries FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON message_push_subscriptions, message_push_deliveries FROM authenticated;
  END IF;
END $$;
