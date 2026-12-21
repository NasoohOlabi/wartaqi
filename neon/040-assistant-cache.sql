ALTER TABLE public.assistant_model_usage
  ADD COLUMN IF NOT EXISTS cache_tracked_tokens bigint NOT NULL DEFAULT 0
    CHECK (cache_tracked_tokens BETWEEN 0 AND input_tokens),
  ADD COLUMN IF NOT EXISTS cached_tokens bigint NOT NULL DEFAULT 0
    CHECK (cached_tokens BETWEEN 0 AND cache_tracked_tokens);
