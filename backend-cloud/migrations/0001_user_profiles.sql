-- NoteWords User Profile Registry (Cloudflare D1)
-- Maps each authenticated Google account email to its own GAS Web App URL and preferences.

CREATE TABLE IF NOT EXISTS user_profiles (
  email TEXT PRIMARY KEY,
  gas_url TEXT NOT NULL,
  default_lang TEXT NOT NULL DEFAULT 'English',
  ui_lang TEXT NOT NULL DEFAULT 'vi',
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS _app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
