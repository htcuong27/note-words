-- NoteWords One-Way D1 -> Google Apps Script (Sheets) Mirror Metadata

ALTER TABLE user_profiles ADD COLUMN last_gas_sync_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE user_profiles ADD COLUMN last_gas_sync_status TEXT NOT NULL DEFAULT '';
ALTER TABLE user_profiles ADD COLUMN last_gas_sync_error TEXT NOT NULL DEFAULT '';
ALTER TABLE user_profiles ADD COLUMN gas_mirror_enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE user_profiles ADD COLUMN gas_mirror_secret TEXT NOT NULL DEFAULT '';
