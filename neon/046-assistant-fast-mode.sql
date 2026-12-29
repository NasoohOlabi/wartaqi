ALTER TABLE public.assistant_model_settings
  ADD COLUMN IF NOT EXISTS fast_mode boolean NOT NULL DEFAULT false;
