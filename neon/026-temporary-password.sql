ALTER TABLE app_accounts ADD COLUMN IF NOT EXISTS password_is_temporary boolean NOT NULL DEFAULT false;
