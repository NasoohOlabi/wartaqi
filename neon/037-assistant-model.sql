CREATE TABLE IF NOT EXISTS public.assistant_model_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  model text CHECK (model IN (
    'gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.3-astra'
  )),
  effort text CHECK (effort IN ('none', 'low', 'medium', 'high', 'xhigh', 'max')),
  mode text CHECK (mode IN ('standard', 'pro')),
  CHECK (num_nonnulls(model, effort, mode) IN (0, 3)),
  CHECK (effort <> 'none' OR (mode = 'standard' AND model IN ('gpt-6-luna', 'gpt-6.1-terra'))),
  CHECK (mode <> 'pro' OR model <> 'gpt-6.3-astra')
);

INSERT INTO public.assistant_model_settings DEFAULT VALUES ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS public.assistant_model_usage (
  date date NOT NULL,
  channel text NOT NULL CHECK (channel IN ('site', 'telegram')),
  model text NOT NULL CHECK (model IN (
    'gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.3-astra'
  )),
  requests bigint NOT NULL CHECK (requests > 0),
  metered_requests bigint NOT NULL CHECK (metered_requests BETWEEN 0 AND requests),
  input_tokens bigint NOT NULL CHECK (input_tokens >= 0),
  output_tokens bigint NOT NULL CHECK (output_tokens >= 0),
  reasoning_tokens bigint NOT NULL CHECK (reasoning_tokens BETWEEN 0 AND output_tokens),
  CHECK (metered_requests > 0 OR (input_tokens = 0 AND output_tokens = 0)),
  PRIMARY KEY (date, channel, model)
);

REVOKE ALL ON TABLE public.assistant_model_settings, public.assistant_model_usage FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.assistant_model_settings, public.assistant_model_usage FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.assistant_model_settings, public.assistant_model_usage FROM authenticated;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.assistant_quality_events'::regclass
      AND conname = 'assistant_quality_events_model_allowlist'
  ) THEN
    ALTER TABLE public.assistant_quality_events
      DROP CONSTRAINT IF EXISTS assistant_quality_events_model_check,
      ADD CONSTRAINT assistant_quality_events_model_allowlist CHECK (model IN (
        'none', 'custom', 'gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.3-astra',
        'gpt-4.1', 'gpt-4.1-mini', 'gpt-4.1-nano', 'gpt-4o', 'gpt-4o-mini', 'gpt-5', 'gpt-5-mini',
        'gpt-5-nano', 'prism-ml/bonsai-27b'
      ));
  END IF;
END $$;
