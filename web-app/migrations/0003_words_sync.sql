-- NoteWords D1 Hot-Sync Schema
-- Stores vocabulary words, review logs, idempotency keys, and sync backend preference.

CREATE TABLE IF NOT EXISTS words (
  owner_email TEXT NOT NULL,
  id TEXT NOT NULL,
  lang TEXT NOT NULL DEFAULT 'English',
  word TEXT NOT NULL,
  meaning TEXT NOT NULL DEFAULT '',
  context TEXT NOT NULL DEFAULT '',
  source_url TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  repetition INTEGER NOT NULL DEFAULT 0,
  interval INTEGER NOT NULL DEFAULT 0,
  ease_factor REAL NOT NULL DEFAULT 2.5,
  next_review_date TEXT NOT NULL DEFAULT '',
  last_reviewed_at TEXT NOT NULL DEFAULT '',
  phonetic TEXT NOT NULL DEFAULT '',
  part_of_speech TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  PRIMARY KEY (owner_email, id)
);

CREATE INDEX IF NOT EXISTS idx_words_delta
  ON words (owner_email, lang, updated_at);

CREATE UNIQUE INDEX IF NOT EXISTS idx_words_active_word
  ON words (owner_email, lang, lower(word))
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS review_logs (
  id TEXT PRIMARY KEY,
  owner_email TEXT NOT NULL,
  lang TEXT NOT NULL,
  word_id TEXT NOT NULL,
  quality INTEGER,
  interval INTEGER NOT NULL DEFAULT 0,
  ease_factor REAL NOT NULL DEFAULT 2.5,
  mode TEXT NOT NULL DEFAULT 'standard',
  reviewed_at INTEGER NOT NULL,
  review_date TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_review_logs_stats
  ON review_logs (owner_email, lang, review_date);

CREATE TABLE IF NOT EXISTS sync_ops_seen (
  owner_email TEXT NOT NULL,
  client_op_id TEXT NOT NULL,
  applied_at INTEGER NOT NULL,
  PRIMARY KEY (owner_email, client_op_id)
);

ALTER TABLE user_profiles ADD COLUMN sync_backend TEXT NOT NULL DEFAULT 'gas';
