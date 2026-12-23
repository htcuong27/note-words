use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use chrono::{Duration, Local, NaiveDate, Utc};
use rusqlite::functions::FunctionFlags;
use rusqlite::{params, Connection, OptionalExtension};

use crate::keychain::{self, SecretTokens};
use crate::models::{
    AppConfig, AuthSession, ForecastDay, HeatmapDay, LeechWord, ReviewAnalytics, StorageStats,
    Word, WordSynonymsEntry,
};
use crate::sm2::get_today_date_string;

/// Fold Vietnamese diacritics and uppercase letters to plain ASCII lowercase
/// so accent-insensitive search ("phu du" -> "phù du", "dinh" -> "Định") works cleanly in SQLite.
pub fn fold_vietnamese_ascii(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        let mapped = match ch {
            'á' | 'à' | 'ả' | 'ã' | 'ạ' | 'ă' | 'ắ' | 'ằ' | 'ẳ' | 'ẵ' | 'ặ' | 'â' | 'ấ'
            | 'ầ' | 'ẩ' | 'ẫ' | 'ậ' | 'Á' | 'À' | 'Ả' | 'Ã' | 'Ạ' | 'Ă' | 'Ắ' | 'Ằ'
            | 'Ẳ' | 'Ẵ' | 'Ặ' | 'Â' | 'Ấ' | 'Ầ' | 'Ẩ' | 'Ẫ' | 'Ậ' => Some('a'),
            'é' | 'è' | 'ẻ' | 'ẽ' | 'ẹ' | 'ê' | 'ế' | 'ề' | 'ể' | 'ễ' | 'ệ' | 'É' | 'È'
            | 'Ẻ' | 'Ẽ' | 'Ẹ' | 'Ê' | 'Ế' | 'Ề' | 'Ể' | 'Ễ' | 'Ệ' => Some('e'),
            'í' | 'ì' | 'ỉ' | 'ĩ' | 'ị' | 'Í' | 'Ì' | 'Ỉ' | 'Ĩ' | 'Ị' => Some('i'),
            'ó' | 'ò' | 'ỏ' | 'õ' | 'ọ' | 'ô' | 'ố' | 'ồ' | 'ổ' | 'ỗ' | 'ộ' | 'ơ' | 'ớ'
            | 'ờ' | 'ở' | 'ỡ' | 'ợ' | 'Ó' | 'Ò' | 'Ỏ' | 'Õ' | 'Ọ' | 'Ô' | 'Ố' | 'Ồ'
            | 'Ổ' | 'Ỗ' | 'Ộ' | 'Ơ' | 'Ớ' | 'Ờ' | 'Ở' | 'Ỡ' | 'Ợ' => Some('o'),
            'ú' | 'ù' | 'ủ' | 'ũ' | 'ụ' | 'ư' | 'ứ' | 'ừ' | 'ử' | 'ữ' | 'ự' | 'Ú' | 'Ù'
            | 'Ủ' | 'Ũ' | 'Ụ' | 'Ư' | 'Ứ' | 'Ừ' | 'Ử' | 'Ữ' | 'Ự' => Some('u'),
            'ý' | 'ỳ' | 'ỷ' | 'ỹ' | 'ỵ' | 'Ý' | 'Ỳ' | 'Ỷ' | 'Ỹ' | 'Ỵ' => Some('y'),
            'đ' | 'Đ' => Some('d'),
            _ => None,
        };
        if let Some(ascii) = mapped {
            out.push(ascii);
        } else {
            for lc in ch.to_lowercase() {
                out.push(lc);
            }
        }
    }
    out
}

const HIT_TTL_SECS: i64 = 7 * 24 * 60 * 60;
const MISS_TTL_SECS: i64 = 12 * 60 * 60;

#[derive(Debug, Clone)]
pub struct PendingOp {
    pub id: i64,
    pub op_type: String,
    pub payload_json: String,
}

pub struct LocalStore {
    conn: Mutex<Connection>,
    word_revision: AtomicU64,
    db_path: PathBuf,
}

impl LocalStore {
    pub fn open(db_path: PathBuf) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create app data directory: {e}"))?;
        }

        let conn = Connection::open(&db_path)
            .map_err(|e| format!("Failed to open SQLite database: {e}"))?;

        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS kv_store (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS words (
                id TEXT PRIMARY KEY,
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
                owner_email TEXT NOT NULL DEFAULT '',
                part_of_speech TEXT NOT NULL DEFAULT ''
            );

            CREATE INDEX IF NOT EXISTS idx_words_lang_review
                ON words(lang, next_review_date);

            CREATE INDEX IF NOT EXISTS idx_words_lang_word
                ON words(lang, word COLLATE NOCASE);

            CREATE TABLE IF NOT EXISTS phonetics_cache (
                word_key TEXT PRIMARY KEY,
                ipa TEXT NOT NULL,
                expires_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS word_synonyms (
                word TEXT PRIMARY KEY,
                synonyms_json TEXT NOT NULL DEFAULT '[]',
                related_json TEXT NOT NULL DEFAULT '[]',
                fetched_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS pending_ops (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                op_type TEXT NOT NULL,
                entity_id TEXT NOT NULL DEFAULT '',
                payload_json TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS review_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                word_id TEXT NOT NULL,
                lang TEXT NOT NULL DEFAULT 'English',
                quality INTEGER NOT NULL,
                reviewed_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_review_logs_lang_date
                ON review_logs(lang, reviewed_at);
            ",
        )
        .map_err(|e| format!("Failed to initialize SQLite schema: {e}"))?;

        conn.create_scalar_function(
            "vn_fold",
            1,
            FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
            |ctx| {
                let s = ctx.get::<String>(0).unwrap_or_default();
                Ok(fold_vietnamese_ascii(&s))
            },
        )
        .map_err(|e| format!("Failed to register SQLite vn_fold function: {e}"))?;

        Self::migrate_pending_ops(&conn)?;

        Ok(Self {
            conn: Mutex::new(conn),
            word_revision: AtomicU64::new(0),
            db_path,
        })
    }

    fn extract_entity_id_from_payload(payload_json: &str) -> String {
        serde_json::from_str::<serde_json::Value>(payload_json)
            .ok()
            .and_then(|v| {
                v.get("localId")
                    .and_then(|x| x.as_str())
                    .or_else(|| v.get("id").and_then(|x| x.as_str()))
                    .or_else(|| {
                        v.get("input")
                            .and_then(|inp| inp.get("id"))
                            .and_then(|x| x.as_str())
                    })
                    .map(|s| s.trim().to_string())
            })
            .unwrap_or_default()
    }

    fn migrate_pending_ops(conn: &Connection) -> Result<(), String> {
        let mut has_entity_id = false;
        {
            let mut stmt = conn
                .prepare("PRAGMA table_info(pending_ops)")
                .map_err(|e| format!("SQLite inspect pending_ops failed: {e}"))?;
            let cols = stmt
                .query_map([], |row| row.get::<_, String>(1))
                .map_err(|e| format!("SQLite read pending_ops schema failed: {e}"))?;
            for col in cols.flatten() {
                if col == "entity_id" {
                    has_entity_id = true;
                    break;
                }
            }
        }

        if !has_entity_id {
            conn.execute(
                "ALTER TABLE pending_ops ADD COLUMN entity_id TEXT NOT NULL DEFAULT ''",
                [],
            )
            .map_err(|e| format!("SQLite add entity_id column failed: {e}"))?;
        }

        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_pending_ops_entity
             ON pending_ops(entity_id, op_type)",
            [],
        )
        .map_err(|e| format!("SQLite create pending_ops index failed: {e}"))?;

        // Backfill entity_id for any legacy rows queued prior to this migration
        let mut rows_to_backfill: Vec<(i64, String)> = Vec::new();
        {
            let mut stmt = conn
                .prepare("SELECT id, payload_json FROM pending_ops WHERE TRIM(entity_id) = ''")
                .map_err(|e| format!("SQLite select legacy pending_ops failed: {e}"))?;
            let iter = stmt
                .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
                .map_err(|e| format!("SQLite query legacy pending_ops failed: {e}"))?;
            for item in iter.flatten() {
                let entity_id = Self::extract_entity_id_from_payload(&item.1);
                if !entity_id.is_empty() {
                    rows_to_backfill.push((item.0, entity_id));
                }
            }
        }
        for (id, entity_id) in rows_to_backfill {
            let _ = conn.execute(
                "UPDATE pending_ops SET entity_id = ?1 WHERE id = ?2",
                params![entity_id, id],
            );
        }

        Ok(())
    }

    pub fn db_path_string(&self) -> String {
        self.db_path.to_string_lossy().to_string()
    }

    fn get_kv(&self, key: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        conn.query_row(
            "SELECT value FROM kv_store WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("SQLite get_kv failed: {e}"))
    }

    fn set_kv(&self, key: &str, value: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        conn.execute(
            "INSERT INTO kv_store (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )
        .map_err(|e| format!("SQLite set_kv failed: {e}"))?;
        Ok(())
    }

    fn delete_kv(&self, key: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        conn.execute("DELETE FROM kv_store WHERE key = ?1", params![key])
            .map_err(|e| format!("SQLite delete_kv failed: {e}"))?;
        Ok(())
    }

    pub fn get_config(&self) -> Result<AppConfig, String> {
        match self.get_kv("app_config")? {
            Some(raw) => Ok(serde_json::from_str(&raw).unwrap_or_default()),
            None => Ok(AppConfig::default()),
        }
    }

    pub fn save_config(&self, config: &AppConfig) -> Result<(), String> {
        let raw = serde_json::to_string(config)
            .map_err(|e| format!("Failed to serialize config: {e}"))?;
        self.set_kv("app_config", &raw)
    }

    fn sanitize_session_for_sqlite(session: &AuthSession) -> AuthSession {
        AuthSession {
            session_token: String::new(),
            id_token: String::new(),
            access_token: String::new(),
            profile_token: String::new(),
            profile_exp: session.profile_exp,
            email: session.email.clone(),
            name: session.name.clone(),
            picture: session.picture.clone(),
            exp: session.exp,
            is_admin: session.is_admin,
        }
    }

    pub fn get_auth_session(&self) -> Result<Option<AuthSession>, String> {
        let Some(raw) = self.get_kv("auth_session")? else {
            return Ok(None);
        };
        let Some(mut session) = serde_json::from_str::<AuthSession>(&raw).ok() else {
            return Ok(None);
        };

        // Seamless migration: if tokens still live in SQLite from an older build,
        // move them into macOS Keychain and scrub the plaintext fields from SQLite.
        let legacy_tokens = SecretTokens {
            session_token: session.session_token.clone(),
            id_token: session.id_token.clone(),
            access_token: session.access_token.clone(),
            profile_token: session.profile_token.clone(),
        };

        if !legacy_tokens.is_empty() {
            if keychain::save_tokens(&legacy_tokens).is_ok() {
                let sanitized = Self::sanitize_session_for_sqlite(&session);
                if let Ok(clean_json) = serde_json::to_string(&sanitized) {
                    let _ = self.set_kv("auth_session", &clean_json);
                }
            }
        } else if let Ok(Some(tokens)) = keychain::load_tokens() {
            session.session_token = tokens.session_token;
            session.id_token = tokens.id_token;
            session.access_token = tokens.access_token;
            session.profile_token = tokens.profile_token;
        }

        Ok(Some(session).filter(|s| s.has_token() && !s.is_expired()))
    }

    pub fn save_auth_session(&self, session: &AuthSession) -> Result<(), String> {
        let tokens = SecretTokens {
            session_token: session.session_token.clone(),
            id_token: session.id_token.clone(),
            access_token: session.access_token.clone(),
            profile_token: session.profile_token.clone(),
        };
        keychain::save_tokens(&tokens)?;

        let sanitized = Self::sanitize_session_for_sqlite(session);
        let raw = serde_json::to_string(&sanitized)
            .map_err(|e| format!("Failed to serialize auth session metadata: {e}"))?;
        self.set_kv("auth_session", &raw)
    }

    pub fn clear_auth_session(&self) -> Result<(), String> {
        let _ = keychain::delete_tokens();
        self.delete_kv("auth_session")
    }

    fn row_to_word(row: &rusqlite::Row<'_>) -> rusqlite::Result<Word> {
        Ok(Word {
            id: row.get(0)?,
            word: row.get(1)?,
            meaning: row.get(2)?,
            context: row.get(3)?,
            source_url: row.get(4)?,
            created_at: row.get(5)?,
            repetition: row.get(6)?,
            interval: row.get(7)?,
            ease_factor: row.get(8)?,
            next_review_date: row.get(9)?,
            last_reviewed_at: row.get(10)?,
            phonetic: row.get(11)?,
            owner_email: row.get(12)?,
            part_of_speech: row.get(13)?,
        })
    }

    pub fn list_words(
        &self,
        lang: &str,
        due_only: bool,
        search: Option<&str>,
    ) -> Result<Vec<Word>, String> {
        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let today = get_today_date_string();

        let words: Vec<Word> = match (
            search.map(str::trim).filter(|s| !s.is_empty()),
            due_only,
        ) {
            (Some(q), true) => {
                let pattern = format!("%{}%", fold_vietnamese_ascii(q));
                let mut stmt = conn
                    .prepare(
                        "SELECT id, word, meaning, context, source_url, created_at,
                                repetition, interval, ease_factor, next_review_date,
                                last_reviewed_at, phonetic, owner_email, part_of_speech
                         FROM words
                         WHERE lang = ?1
                           AND (TRIM(next_review_date) = '' OR SUBSTR(next_review_date, 1, 10) <= ?2)
                           AND (
                             vn_fold(word) LIKE ?3 OR
                             vn_fold(meaning) LIKE ?3 OR
                             vn_fold(context) LIKE ?3 OR
                             vn_fold(phonetic) LIKE ?3 OR
                             vn_fold(part_of_speech) LIKE ?3
                           )
                         ORDER BY created_at DESC, word COLLATE NOCASE ASC",
                    )
                    .map_err(|e| format!("SQLite prepare due search failed: {e}"))?;

                let rows = stmt
                    .query_map(params![lang, today, pattern], Self::row_to_word)
                    .map_err(|e| format!("SQLite query due search failed: {e}"))?;

                rows.filter_map(Result::ok).collect()
            }
            (Some(q), false) => {
                let pattern = format!("%{}%", fold_vietnamese_ascii(q));
                let mut stmt = conn
                    .prepare(
                        "SELECT id, word, meaning, context, source_url, created_at,
                                repetition, interval, ease_factor, next_review_date,
                                last_reviewed_at, phonetic, owner_email, part_of_speech
                         FROM words
                         WHERE lang = ?1
                           AND (
                             vn_fold(word) LIKE ?2 OR
                             vn_fold(meaning) LIKE ?2 OR
                             vn_fold(context) LIKE ?2 OR
                             vn_fold(phonetic) LIKE ?2 OR
                             vn_fold(part_of_speech) LIKE ?2
                           )
                         ORDER BY created_at DESC, word COLLATE NOCASE ASC",
                    )
                    .map_err(|e| format!("SQLite prepare search failed: {e}"))?;

                let rows = stmt
                    .query_map(params![lang, pattern], Self::row_to_word)
                    .map_err(|e| format!("SQLite query search failed: {e}"))?;

                rows.filter_map(Result::ok).collect()
            }
            (None, true) => {
                let mut stmt = conn
                    .prepare(
                        "SELECT id, word, meaning, context, source_url, created_at,
                                repetition, interval, ease_factor, next_review_date,
                                last_reviewed_at, phonetic, owner_email, part_of_speech
                         FROM words
                         WHERE lang = ?1
                           AND (TRIM(next_review_date) = '' OR SUBSTR(next_review_date, 1, 10) <= ?2)
                         ORDER BY created_at DESC, word COLLATE NOCASE ASC",
                    )
                    .map_err(|e| format!("SQLite prepare due list failed: {e}"))?;

                let rows = stmt
                    .query_map(params![lang, today], Self::row_to_word)
                    .map_err(|e| format!("SQLite query due list failed: {e}"))?;

                rows.filter_map(Result::ok).collect()
            }
            (None, false) => {
                let mut stmt = conn
                    .prepare(
                        "SELECT id, word, meaning, context, source_url, created_at,
                                repetition, interval, ease_factor, next_review_date,
                                last_reviewed_at, phonetic, owner_email, part_of_speech
                         FROM words
                         WHERE lang = ?1
                         ORDER BY created_at DESC, word COLLATE NOCASE ASC",
                    )
                    .map_err(|e| format!("SQLite prepare list failed: {e}"))?;

                let rows = stmt
                    .query_map(params![lang], Self::row_to_word)
                    .map_err(|e| format!("SQLite query list failed: {e}"))?;

                rows.filter_map(Result::ok).collect()
            }
        };

        Ok(words)
    }

    pub fn get_word_by_id(&self, id: &str) -> Result<Option<Word>, String> {
        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        conn.query_row(
            "SELECT id, word, meaning, context, source_url, created_at,
                    repetition, interval, ease_factor, next_review_date,
                    last_reviewed_at, phonetic, owner_email, part_of_speech
             FROM words WHERE id = ?1",
            params![id],
            Self::row_to_word,
        )
        .optional()
        .map_err(|e| format!("SQLite get_word_by_id failed: {e}"))
    }

    pub fn find_word_by_text(&self, lang: &str, word_text: &str) -> Result<Option<Word>, String> {
        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        conn.query_row(
            "SELECT id, word, meaning, context, source_url, created_at,
                    repetition, interval, ease_factor, next_review_date,
                    last_reviewed_at, phonetic, owner_email, part_of_speech
             FROM words WHERE lang = ?1 AND LOWER(word) = LOWER(?2) LIMIT 1",
            params![lang, word_text.trim()],
            Self::row_to_word,
        )
        .optional()
        .map_err(|e| format!("SQLite find_word_by_text failed: {e}"))
    }

    pub fn upsert_word(&self, lang: &str, word: &Word) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        conn.execute(
            "INSERT INTO words (
                id, lang, word, meaning, context, source_url, created_at,
                repetition, interval, ease_factor, next_review_date,
                last_reviewed_at, phonetic, owner_email, part_of_speech
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
             ON CONFLICT(id) DO UPDATE SET
                lang = excluded.lang,
                word = excluded.word,
                meaning = excluded.meaning,
                context = excluded.context,
                source_url = excluded.source_url,
                created_at = excluded.created_at,
                repetition = excluded.repetition,
                interval = excluded.interval,
                ease_factor = excluded.ease_factor,
                next_review_date = excluded.next_review_date,
                last_reviewed_at = excluded.last_reviewed_at,
                phonetic = excluded.phonetic,
                owner_email = excluded.owner_email,
                part_of_speech = excluded.part_of_speech",
            params![
                word.id,
                lang,
                word.word,
                word.meaning,
                word.context,
                word.source_url,
                word.created_at,
                word.repetition,
                word.interval,
                word.ease_factor,
                word.next_review_date,
                word.last_reviewed_at,
                word.phonetic,
                word.owner_email,
                word.part_of_speech,
            ],
        )
        .map_err(|e| format!("SQLite upsert_word failed: {e}"))?;
        self.word_revision.fetch_add(1, Ordering::Relaxed);
        Ok(())
    }

    pub fn replace_local_word(
        &self,
        local_id: &str,
        lang: &str,
        remote: &Word,
    ) -> Result<bool, String> {
        let mut conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("SQLite begin tx failed: {e}"))?;

        let exists: bool = tx
            .query_row(
                "SELECT 1 FROM words WHERE id = ?1",
                params![local_id],
                |_| Ok(true),
            )
            .optional()
            .map_err(|e| format!("SQLite check local word failed: {e}"))?
            .unwrap_or(false);

        if !exists {
            return Ok(false);
        }

        if local_id != remote.id {
            tx.execute("DELETE FROM words WHERE id = ?1", params![local_id])
                .map_err(|e| format!("SQLite delete local word failed: {e}"))?;
        }

        tx.execute(
            "INSERT INTO words (
                id, lang, word, meaning, context, source_url, created_at,
                repetition, interval, ease_factor, next_review_date,
                last_reviewed_at, phonetic, owner_email, part_of_speech
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
             ON CONFLICT(id) DO UPDATE SET
                lang = excluded.lang,
                word = excluded.word,
                meaning = excluded.meaning,
                context = excluded.context,
                source_url = excluded.source_url,
                created_at = excluded.created_at,
                repetition = excluded.repetition,
                interval = excluded.interval,
                ease_factor = excluded.ease_factor,
                next_review_date = excluded.next_review_date,
                last_reviewed_at = excluded.last_reviewed_at,
                phonetic = excluded.phonetic,
                owner_email = excluded.owner_email,
                part_of_speech = excluded.part_of_speech",
            params![
                remote.id,
                lang,
                remote.word,
                remote.meaning,
                remote.context,
                remote.source_url,
                remote.created_at,
                remote.repetition,
                remote.interval,
                remote.ease_factor,
                remote.next_review_date,
                remote.last_reviewed_at,
                remote.phonetic,
                remote.owner_email,
                remote.part_of_speech,
            ],
        )
        .map_err(|e| format!("SQLite replace_local_word upsert failed: {e}"))?;

        tx.commit()
            .map_err(|e| format!("SQLite commit replace_local_word failed: {e}"))?;
        self.word_revision.fetch_add(1, Ordering::Relaxed);
        Ok(true)
    }

    pub fn update_word_enrichment(
        &self,
        id: &str,
        phonetic: Option<&str>,
        meaning: Option<&str>,
    ) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let mut updated = false;

        if let Some(ipa) = phonetic.map(str::trim).filter(|s| !s.is_empty()) {
            let n = conn
                .execute(
                    "UPDATE words SET phonetic = ?1 WHERE id = ?2 AND TRIM(phonetic) = ''",
                    params![ipa, id],
                )
                .map_err(|e| format!("SQLite update_word_enrichment phonetic failed: {e}"))?;
            updated |= n > 0;
        }

        if let Some(m) = meaning.map(str::trim).filter(|s| !s.is_empty()) {
            let n = conn
                .execute(
                    "UPDATE words SET meaning = ?1 WHERE id = ?2 AND TRIM(meaning) = ''",
                    params![m, id],
                )
                .map_err(|e| format!("SQLite update_word_enrichment meaning failed: {e}"))?;
            updated |= n > 0;
        }

        if updated {
            self.word_revision.fetch_add(1, Ordering::Relaxed);
        }
        Ok(updated)
    }

    #[cfg(test)]
    pub fn word_revision(&self) -> u64 {
        self.word_revision.load(Ordering::Relaxed)
    }

    /// Diff/upsert merge of remote snapshot into local SQLite for `lang`.
    /// Preserves any local words with queued `pending_ops` and never clobbers
    /// non-empty local enrichments (phonetic, meaning, part_of_speech) with empty remote fields.
    pub fn merge_words_for_lang(&self, lang: &str, remote_words: &[Word]) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("SQLite begin tx failed: {e}"))?;

        let mut pending_ids: HashSet<String> = HashSet::new();
        {
            let mut stmt = tx
                .prepare("SELECT DISTINCT entity_id FROM pending_ops WHERE TRIM(entity_id) != ''")
                .map_err(|e| format!("SQLite read pending entity_ids failed: {e}"))?;
            let iter = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(|e| format!("SQLite query pending entity_ids failed: {e}"))?;
            for id in iter.flatten() {
                pending_ids.insert(id);
            }
        }

        let remote_id_set: HashSet<&str> = remote_words.iter().map(|w| w.id.as_str()).collect();

        {
            let mut upsert_stmt = tx
                .prepare(
                    "INSERT INTO words (
                        id, lang, word, meaning, context, source_url, created_at,
                        repetition, interval, ease_factor, next_review_date,
                        last_reviewed_at, phonetic, owner_email, part_of_speech
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
                     ON CONFLICT(id) DO UPDATE SET
                        lang = excluded.lang,
                        word = excluded.word,
                        meaning = CASE WHEN TRIM(excluded.meaning) != '' THEN excluded.meaning ELSE words.meaning END,
                        context = excluded.context,
                        source_url = excluded.source_url,
                        created_at = excluded.created_at,
                        repetition = excluded.repetition,
                        interval = excluded.interval,
                        ease_factor = excluded.ease_factor,
                        next_review_date = excluded.next_review_date,
                        last_reviewed_at = excluded.last_reviewed_at,
                        phonetic = CASE WHEN TRIM(excluded.phonetic) != '' THEN excluded.phonetic ELSE words.phonetic END,
                        owner_email = excluded.owner_email,
                        part_of_speech = CASE WHEN TRIM(excluded.part_of_speech) != '' THEN excluded.part_of_speech ELSE words.part_of_speech END",
                )
                .map_err(|e| format!("SQLite prepare merge upsert failed: {e}"))?;

            for word in remote_words {
                if pending_ids.contains(&word.id) {
                    continue;
                }
                upsert_stmt
                    .execute(params![
                        word.id,
                        lang,
                        word.word,
                        word.meaning,
                        word.context,
                        word.source_url,
                        word.created_at,
                        word.repetition,
                        word.interval,
                        word.ease_factor,
                        word.next_review_date,
                        word.last_reviewed_at,
                        word.phonetic,
                        word.owner_email,
                        word.part_of_speech,
                    ])
                    .map_err(|e| format!("SQLite merge upsert failed: {e}"))?;
            }
        }

        let mut stale_ids: Vec<String> = Vec::new();
        {
            let mut stmt = tx
                .prepare("SELECT id FROM words WHERE lang = ?1")
                .map_err(|e| format!("SQLite select local word ids failed: {e}"))?;
            let iter = stmt
                .query_map(params![lang], |r| r.get::<_, String>(0))
                .map_err(|e| format!("SQLite query local word ids failed: {e}"))?;
            for id in iter.flatten() {
                if !remote_id_set.contains(id.as_str()) && !pending_ids.contains(&id) {
                    stale_ids.push(id);
                }
            }
        }

        if !stale_ids.is_empty() {
            let mut del_stmt = tx
                .prepare("DELETE FROM words WHERE id = ?1")
                .map_err(|e| format!("SQLite prepare stale delete failed: {e}"))?;
            for id in stale_ids {
                del_stmt
                    .execute(params![id])
                    .map_err(|e| format!("SQLite stale delete failed: {e}"))?;
            }
        }

        tx.commit()
            .map_err(|e| format!("SQLite commit merge tx failed: {e}"))?;
        self.word_revision.fetch_add(1, Ordering::Relaxed);
        Ok(())
    }

    /// Apply incremental SYNC_DELTA changes (upserts + tombstones) for `lang`,
    /// preserving any local words with queued `pending_ops` and local non-empty enrichments.
    pub fn apply_delta_for_lang(
        &self,
        lang: &str,
        upserted: &[Word],
        deleted_ids: &[String],
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("SQLite begin delta tx failed: {e}"))?;

        let mut pending_ids: HashSet<String> = HashSet::new();
        {
            let mut stmt = tx
                .prepare("SELECT DISTINCT entity_id FROM pending_ops WHERE TRIM(entity_id) != ''")
                .map_err(|e| format!("SQLite read pending entity_ids failed: {e}"))?;
            let iter = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(|e| format!("SQLite query pending entity_ids failed: {e}"))?;
            for id in iter.flatten() {
                pending_ids.insert(id);
            }
        }

        if !upserted.is_empty() {
            let mut upsert_stmt = tx
                .prepare(
                    "INSERT INTO words (
                        id, lang, word, meaning, context, source_url, created_at,
                        repetition, interval, ease_factor, next_review_date,
                        last_reviewed_at, phonetic, owner_email, part_of_speech
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
                     ON CONFLICT(id) DO UPDATE SET
                        lang = excluded.lang,
                        word = excluded.word,
                        meaning = CASE WHEN TRIM(excluded.meaning) != '' THEN excluded.meaning ELSE words.meaning END,
                        context = excluded.context,
                        source_url = excluded.source_url,
                        created_at = excluded.created_at,
                        repetition = excluded.repetition,
                        interval = excluded.interval,
                        ease_factor = excluded.ease_factor,
                        next_review_date = excluded.next_review_date,
                        last_reviewed_at = excluded.last_reviewed_at,
                        phonetic = CASE WHEN TRIM(excluded.phonetic) != '' THEN excluded.phonetic ELSE words.phonetic END,
                        owner_email = excluded.owner_email,
                        part_of_speech = CASE WHEN TRIM(excluded.part_of_speech) != '' THEN excluded.part_of_speech ELSE words.part_of_speech END",
                )
                .map_err(|e| format!("SQLite prepare delta upsert failed: {e}"))?;

            for word in upserted {
                if pending_ids.contains(&word.id) {
                    continue;
                }
                upsert_stmt
                    .execute(params![
                        word.id,
                        lang,
                        word.word,
                        word.meaning,
                        word.context,
                        word.source_url,
                        word.created_at,
                        word.repetition,
                        word.interval,
                        word.ease_factor,
                        word.next_review_date,
                        word.last_reviewed_at,
                        word.phonetic,
                        word.owner_email,
                        word.part_of_speech,
                    ])
                    .map_err(|e| format!("SQLite delta upsert failed: {e}"))?;
            }
        }

        if !deleted_ids.is_empty() {
            let mut del_stmt = tx
                .prepare("DELETE FROM words WHERE id = ?1 AND lang = ?2")
                .map_err(|e| format!("SQLite prepare delta delete failed: {e}"))?;
            for id in deleted_ids {
                if pending_ids.contains(id) {
                    continue;
                }
                del_stmt
                    .execute(params![id, lang])
                    .map_err(|e| format!("SQLite delta delete failed: {e}"))?;
            }
        }

        tx.commit()
            .map_err(|e| format!("SQLite commit delta tx failed: {e}"))?;
        self.word_revision.fetch_add(1, Ordering::Relaxed);
        Ok(())
    }

    pub fn delete_word(&self, id: &str) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let affected = conn
            .execute("DELETE FROM words WHERE id = ?1", params![id])
            .map_err(|e| format!("SQLite delete_word failed: {e}"))?;
        self.word_revision.fetch_add(1, Ordering::Relaxed);
        Ok(affected > 0)
    }

    pub fn clear_words(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        conn.execute("DELETE FROM words", [])
            .map_err(|e| format!("SQLite clear_words failed: {e}"))?;
        self.word_revision.fetch_add(1, Ordering::Relaxed);
        Ok(())
    }

    pub fn get_cached_phonetic(&self, word_key: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let now = Utc::now().timestamp();
        let row: Option<(String, i64)> = conn
            .query_row(
                "SELECT ipa, expires_at FROM phonetics_cache WHERE word_key = ?1",
                params![word_key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| format!("SQLite get_cached_phonetic failed: {e}"))?;

        if let Some((ipa, expires_at)) = row {
            if expires_at > now {
                return Ok(Some(ipa));
            }
            let _ = conn.execute(
                "DELETE FROM phonetics_cache WHERE word_key = ?1",
                params![word_key],
            );
        }
        Ok(None)
    }

    pub fn set_cached_phonetic(&self, word_key: &str, ipa: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let ttl = if ipa.is_empty() {
            MISS_TTL_SECS
        } else {
            HIT_TTL_SECS
        };
        let expires_at = Utc::now().timestamp() + ttl;
        conn.execute(
            "INSERT INTO phonetics_cache (word_key, ipa, expires_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(word_key) DO UPDATE SET ipa = excluded.ipa, expires_at = excluded.expires_at",
            params![word_key, ipa, expires_at],
        )
        .map_err(|e| format!("SQLite set_cached_phonetic failed: {e}"))?;
        Ok(())
    }

    pub fn get_word_synonyms(&self, word: &str) -> Result<Option<WordSynonymsEntry>, String> {
        let key = word.trim().to_lowercase();
        if key.is_empty() {
            return Ok(None);
        }
        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let row: Option<(String, String, i64)> = conn
            .query_row(
                "SELECT synonyms_json, related_json, fetched_at
                 FROM word_synonyms WHERE word = ?1",
                params![key],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|e| format!("SQLite get_word_synonyms failed: {e}"))?;

        Ok(row.map(|(syn_json, rel_json, fetched_at)| WordSynonymsEntry {
            word: key,
            synonyms: serde_json::from_str(&syn_json).unwrap_or_default(),
            related: serde_json::from_str(&rel_json).unwrap_or_default(),
            fetched_at,
        }))
    }

    pub fn upsert_word_synonyms(&self, entry: &WordSynonymsEntry) -> Result<(), String> {
        let key = entry.word.trim().to_lowercase();
        if key.is_empty() {
            return Ok(());
        }
        let syn_json = serde_json::to_string(&entry.synonyms).unwrap_or_else(|_| "[]".to_string());
        let rel_json = serde_json::to_string(&entry.related).unwrap_or_else(|_| "[]".to_string());
        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        conn.execute(
            "INSERT INTO word_synonyms (word, synonyms_json, related_json, fetched_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(word) DO UPDATE SET
                synonyms_json = excluded.synonyms_json,
                related_json = excluded.related_json,
                fetched_at = excluded.fetched_at",
            params![key, syn_json, rel_json, entry.fetched_at],
        )
        .map_err(|e| format!("SQLite upsert_word_synonyms failed: {e}"))?;
        Ok(())
    }

    pub fn get_leeches(&self, lang: &str) -> Result<Vec<LeechWord>, String> {
        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        Self::query_leeches(&conn, lang)
    }

    fn query_leeches(conn: &Connection, lang: &str) -> Result<Vec<LeechWord>, String> {
        let cutoff_14d = (Local::now().date_naive() - Duration::days(13))
            .format("%Y-%m-%d")
            .to_string();

        let mut stmt = conn
            .prepare(
                "SELECT
                    word_id,
                    COUNT(*) AS total_reviews,
                    COALESCE(SUM(CASE WHEN quality < 3 THEN 1 ELSE 0 END), 0) AS total_lapses,
                    COALESCE(SUM(CASE WHEN quality < 3 AND SUBSTR(reviewed_at, 1, 10) >= ?2 THEN 1 ELSE 0 END), 0) AS recent_lapses_14d
                 FROM review_logs
                 WHERE lang = ?1
                 GROUP BY word_id
                 ORDER BY recent_lapses_14d DESC, total_lapses DESC",
            )
            .map_err(|e| format!("SQLite query_leeches prepare failed: {e}"))?;

        let rows = stmt
            .query_map(params![lang, cutoff_14d], |r| {
                let word_id: String = r.get(0)?;
                let total_reviews: i64 = r.get(1)?;
                let total_lapses: i64 = r.get(2)?;
                let recent_lapses_14d: i64 = r.get(3)?;
                Ok((word_id, total_reviews, total_lapses, recent_lapses_14d))
            })
            .map_err(|e| format!("SQLite query_leeches failed: {e}"))?;

        let mut leeches = Vec::new();
        for item in rows.flatten() {
            let (word_id, total_reviews_i, total_lapses_i, recent_lapses_i) = item;
            let total_reviews = total_reviews_i.max(0) as usize;
            let total_lapses = total_lapses_i.max(0) as usize;
            let recent_lapses_14d = recent_lapses_i.max(0) as usize;
            if total_reviews == 0 {
                continue;
            }
            let lapse_rate = total_lapses as f64 / total_reviews as f64;
            if recent_lapses_14d >= 3 || (total_reviews >= 4 && lapse_rate >= 0.45) {
                let retention_rate = (((total_reviews - total_lapses) as f64
                    / total_reviews as f64)
                    * 1000.0)
                    .round()
                    / 10.0;
                leeches.push(LeechWord {
                    word_id,
                    total_reviews,
                    total_lapses,
                    recent_lapses_14d,
                    retention_rate,
                });
            }
        }
        Ok(leeches)
    }

    pub fn enqueue_pending_op(
        &self,
        op_type: &str,
        entity_id: &str,
        payload_json: &str,
    ) -> Result<i64, String> {
        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let now = Utc::now().timestamp();
        conn.execute(
            "INSERT INTO pending_ops (op_type, entity_id, payload_json, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![op_type, entity_id.trim(), payload_json, now],
        )
        .map_err(|e| format!("SQLite enqueue_pending_op failed: {e}"))?;
        Ok(conn.last_insert_rowid())
    }

    pub fn list_pending_ops(&self) -> Result<Vec<PendingOp>, String> {
        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let mut stmt = conn
            .prepare("SELECT id, op_type, payload_json FROM pending_ops ORDER BY id ASC")
            .map_err(|e| format!("SQLite list_pending_ops failed: {e}"))?;
        let rows = stmt
            .query_map([], |r| {
                Ok(PendingOp {
                    id: r.get(0)?,
                    op_type: r.get(1)?,
                    payload_json: r.get(2)?,
                })
            })
            .map_err(|e| format!("SQLite query pending_ops failed: {e}"))?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn has_pending_op(&self, id: i64) -> bool {
        let Ok(conn) = self.conn.lock() else {
            return false;
        };
        conn.query_row(
            "SELECT 1 FROM pending_ops WHERE id = ?1 LIMIT 1",
            params![id],
            |_| Ok(true),
        )
        .optional()
        .ok()
        .flatten()
        .unwrap_or(false)
    }

    pub fn get_pending_ops_count(&self) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM pending_ops", [], |r| r.get(0))
            .unwrap_or(0);
        Ok(count.max(0) as usize)
    }

    pub fn remove_pending_op(&self, id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        conn.execute("DELETE FROM pending_ops WHERE id = ?1", params![id])
            .map_err(|e| format!("SQLite remove_pending_op failed: {e}"))?;
        Ok(())
    }

    pub fn clear_pending_ops(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        conn.execute("DELETE FROM pending_ops", [])
            .map_err(|e| format!("SQLite clear_pending_ops failed: {e}"))?;
        Ok(())
    }

    pub fn has_pending_add_for_local_id(&self, local_id: &str) -> bool {
        let trimmed = local_id.trim();
        if trimmed.is_empty() {
            return false;
        }
        let Ok(conn) = self.conn.lock() else {
            return false;
        };
        conn.query_row(
            "SELECT 1 FROM pending_ops WHERE entity_id = ?1 AND op_type = 'ADD_WORD' LIMIT 1",
            params![trimmed],
            |_| Ok(true),
        )
        .optional()
        .ok()
        .flatten()
        .unwrap_or(false)
    }

    pub fn has_followup_pending_op_for_id(&self, local_id: &str, exclude_op_id: i64) -> bool {
        let trimmed = local_id.trim();
        if trimmed.is_empty() {
            return false;
        }
        let Ok(conn) = self.conn.lock() else {
            return false;
        };
        conn.query_row(
            "SELECT 1 FROM pending_ops WHERE entity_id = ?1 AND id != ?2 LIMIT 1",
            params![trimmed, exclude_op_id],
            |_| Ok(true),
        )
        .optional()
        .ok()
        .flatten()
        .unwrap_or(false)
    }

    pub fn get_due_count(&self, lang: &str) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let today = get_today_date_string();
        let due_words: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM words
                 WHERE lang = ?1
                   AND (TRIM(next_review_date) = '' OR SUBSTR(next_review_date, 1, 10) <= ?2)",
                params![lang, today],
                |r| r.get(0),
            )
            .map_err(|e| format!("SQLite get_due_count failed: {e}"))?;
        Ok(due_words.max(0) as usize)
    }

    pub fn get_stats(&self, lang: &str) -> Result<StorageStats, String> {
        let config = self.get_config()?;
        let session = self.get_auth_session()?;
        let today = get_today_date_string();

        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let (total_words, due_words): (i64, i64) = conn
            .query_row(
                "SELECT
                    COUNT(*),
                    COALESCE(SUM(CASE WHEN TRIM(next_review_date) = '' OR SUBSTR(next_review_date, 1, 10) <= ?2 THEN 1 ELSE 0 END), 0)
                 FROM words
                 WHERE lang = ?1",
                params![lang, today],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| format!("SQLite get_stats word counts failed: {e}"))?;

        let cached_phonetics: i64 = conn
            .query_row("SELECT COUNT(*) FROM phonetics_cache", [], |r| r.get(0))
            .unwrap_or(0);
        let pending_ops: i64 = conn
            .query_row("SELECT COUNT(*) FROM pending_ops", [], |r| r.get(0))
            .unwrap_or(0);
        let leeches = Self::query_leeches(&conn, lang).unwrap_or_default();

        let is_cloud_connected = (!config.gas_url.trim().is_empty()
            || config.sync_backend.eq_ignore_ascii_case("d1"))
            && session.is_some();

        Ok(StorageStats {
            total_words: total_words.max(0) as usize,
            due_words: due_words.max(0) as usize,
            cached_phonetics: cached_phonetics.max(0) as usize,
            pending_ops: pending_ops.max(0) as usize,
            db_path: self.db_path_string(),
            is_cloud_connected,
            leeches,
        })
    }

    pub fn log_review(&self, word_id: &str, lang: &str, quality: i32) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let reviewed_at = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
        conn.execute(
            "INSERT INTO review_logs (word_id, lang, quality, reviewed_at) VALUES (?1, ?2, ?3, ?4)",
            params![word_id, lang, quality, reviewed_at],
        )
        .map_err(|e| format!("SQLite log_review failed: {e}"))?;
        Ok(())
    }

    pub fn get_review_analytics(&self, lang: &str, days: usize) -> Result<ReviewAnalytics, String> {
        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let today_date = Local::now().date_naive();
        let today_str = today_date.format("%Y-%m-%d").to_string();
        let heatmap_days = days.clamp(7, 365);

        // 1. Word mastery breakdown
        let (total_words, due_words, new_words, learning_words, mastered_words): (
            i64,
            i64,
            i64,
            i64,
            i64,
        ) = conn
            .query_row(
                "SELECT
                    COUNT(*),
                    COALESCE(SUM(CASE WHEN TRIM(next_review_date) = '' OR SUBSTR(next_review_date, 1, 10) <= ?2 THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN repetition = 0 THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN repetition > 0 AND interval < 21 THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN repetition > 0 AND interval >= 21 THEN 1 ELSE 0 END), 0)
                 FROM words WHERE lang = ?1",
                params![lang, today_str],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .map_err(|e| format!("SQLite analytics word summary failed: {e}"))?;

        // 2. Review logs totals & retention
        let (total_reviews, passed_reviews, reviewed_today): (i64, i64, i64) = conn
            .query_row(
                "SELECT
                    COUNT(*),
                    COALESCE(SUM(CASE WHEN quality >= 3 THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN SUBSTR(reviewed_at, 1, 10) = ?2 THEN 1 ELSE 0 END), 0)
                 FROM review_logs WHERE lang = ?1",
                params![lang, today_str],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap_or((0, 0, 0));

        let retention_rate = if total_reviews > 0 {
            ((passed_reviews as f64 / total_reviews as f64) * 1000.0).round() / 10.0
        } else {
            0.0
        };

        // 3. Daily review counts for heatmap & streak
        let mut counts_by_day: HashMap<String, usize> = HashMap::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT SUBSTR(reviewed_at, 1, 10) AS d, COUNT(*)
                     FROM review_logs
                     WHERE lang = ?1
                     GROUP BY d
                     ORDER BY d ASC",
                )
                .map_err(|e| format!("SQLite analytics daily counts failed: {e}"))?;
            let rows = stmt
                .query_map(params![lang], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
                })
                .map_err(|e| format!("SQLite query daily counts failed: {e}"))?;
            for (day, cnt) in rows.flatten() {
                counts_by_day.insert(day, cnt.max(0) as usize);
            }
        }

        // Compute current streak (allowing today or yesterday as anchor)
        let mut streak = 0usize;
        let mut cursor = if counts_by_day.contains_key(&today_str) {
            today_date
        } else {
            today_date - Duration::days(1)
        };
        while counts_by_day.contains_key(&cursor.format("%Y-%m-%d").to_string()) {
            streak += 1;
            cursor -= Duration::days(1);
        }

        // Compute longest streak across all logged dates
        let mut sorted_dates: Vec<NaiveDate> = counts_by_day
            .keys()
            .filter_map(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok())
            .collect();
        sorted_dates.sort_unstable();
        let mut longest_streak = 0usize;
        let mut run = 0usize;
        let mut prev_date: Option<NaiveDate> = None;
        for d in sorted_dates {
            if let Some(prev) = prev_date {
                if d == prev + Duration::days(1) {
                    run += 1;
                } else if d != prev {
                    run = 1;
                }
            } else {
                run = 1;
            }
            if run > longest_streak {
                longest_streak = run;
            }
            prev_date = Some(d);
        }

        // 90-day heatmap
        let mut heatmap = Vec::with_capacity(heatmap_days);
        for offset in (0..heatmap_days).rev() {
            let d = today_date - Duration::days(offset as i64);
            let key = d.format("%Y-%m-%d").to_string();
            let count = *counts_by_day.get(&key).unwrap_or(&0);
            heatmap.push(HeatmapDay { date: key, count });
        }

        // 7-day due forecast
        let mut forecast_map: HashMap<String, usize> = HashMap::new();
        {
            let end_str = (today_date + Duration::days(6))
                .format("%Y-%m-%d")
                .to_string();
            let mut stmt = conn
                .prepare(
                    "SELECT
                        CASE
                            WHEN TRIM(next_review_date) = '' OR SUBSTR(next_review_date, 1, 10) <= ?2 THEN ?2
                            ELSE SUBSTR(next_review_date, 1, 10)
                        END AS due_day,
                        COUNT(*)
                     FROM words
                     WHERE lang = ?1
                       AND (TRIM(next_review_date) = '' OR SUBSTR(next_review_date, 1, 10) <= ?3)
                     GROUP BY due_day",
                )
                .map_err(|e| format!("SQLite analytics forecast failed: {e}"))?;
            let rows = stmt
                .query_map(params![lang, today_str, end_str], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
                })
                .map_err(|e| format!("SQLite query forecast failed: {e}"))?;
            for (day, cnt) in rows.flatten() {
                forecast_map.insert(day, cnt.max(0) as usize);
            }
        }
        let mut forecast = Vec::with_capacity(7);
        for offset in 0..7 {
            let d = today_date + Duration::days(offset);
            let key = d.format("%Y-%m-%d").to_string();
            let count = *forecast_map.get(&key).unwrap_or(&0);
            forecast.push(ForecastDay { date: key, count });
        }

        // Hard words (lowest ease factor among reviewed or struggled cards)
        let mut hard_words = Vec::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT id, word, meaning, context, source_url, created_at,
                            repetition, interval, ease_factor, next_review_date,
                            last_reviewed_at, phonetic, owner_email, part_of_speech
                     FROM words
                     WHERE lang = ?1 AND (ease_factor < 2.45 OR TRIM(last_reviewed_at) != '')
                     ORDER BY ease_factor ASC, repetition ASC
                     LIMIT 10",
                )
                .map_err(|e| format!("SQLite analytics hard words failed: {e}"))?;
            let rows = stmt
                .query_map(params![lang], Self::row_to_word)
                .map_err(|e| format!("SQLite query hard words failed: {e}"))?;
            for w in rows.flatten() {
                hard_words.push(w);
            }
        }

        Ok(ReviewAnalytics {
            total_words: total_words.max(0) as usize,
            due_words: due_words.max(0) as usize,
            new_words: new_words.max(0) as usize,
            learning_words: learning_words.max(0) as usize,
            mastered_words: mastered_words.max(0) as usize,
            reviewed_today: reviewed_today.max(0) as usize,
            total_reviews: total_reviews.max(0) as usize,
            retention_rate,
            streak,
            longest_streak,
            heatmap,
            forecast,
            hard_words,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sqlite_crud_and_search_work() {
        let tmp = std::env::temp_dir().join(format!("nw_test_{}.db", uuid::Uuid::new_v4()));
        let store = LocalStore::open(tmp.clone()).unwrap();

        let w = Word {
            id: "test-1".into(),
            word: "ephemeral".into(),
            meaning: "phù du, ngắn ngủi".into(),
            context: "Fame is often ephemeral.".into(),
            source_url: "https://example.com".into(),
            created_at: "2026-12-11T00:00:00Z".into(),
            repetition: 0,
            interval: 0,
            ease_factor: 2.5,
            next_review_date: "2026-12-01".into(),
            last_reviewed_at: String::new(),
            phonetic: "/ɪˈfɛmərəl/".into(),
            owner_email: String::new(),
            part_of_speech: "adj".into(),
        };

        let before_save = store.word_revision();
        store.set_cached_phonetic("ephemeral", "test").unwrap();
        assert_eq!(before_save, store.word_revision());
        store.upsert_word("English", &w).unwrap();
        let all = store.list_words("English", false, None).unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].word, "ephemeral");

        let stats = store.get_stats("English").unwrap();
        assert_eq!(stats.total_words, 1);
        assert_eq!(stats.due_words, 1);
        assert_eq!(store.get_due_count("English").unwrap(), 1);

        let found = store.list_words("English", false, Some("phù du")).unwrap();
        assert_eq!(found.len(), 1);
        // Accent-insensitive Vietnamese search
        let found_unaccented = store.list_words("English", false, Some("phu du")).unwrap();
        assert_eq!(found_unaccented.len(), 1);
        let found_unaccented_2 = store.list_words("English", false, Some("ngan ngui")).unwrap();
        assert_eq!(found_unaccented_2.len(), 1);

        // Log reviews & verify analytics
        store.log_review("test-1", "English", 4).unwrap();
        store.log_review("test-1", "English", 1).unwrap();
        let analytics = store.get_review_analytics("English", 30).unwrap();
        assert_eq!(analytics.total_reviews, 2);
        assert_eq!(analytics.reviewed_today, 2);
        assert_eq!(analytics.retention_rate, 50.0);
        assert_eq!(analytics.streak, 1);
        assert_eq!(analytics.heatmap.len(), 30);
        assert_eq!(analytics.forecast.len(), 7);

        let due = store.list_words("English", true, None).unwrap();
        assert_eq!(due.len(), 1);

        let due_search = store.list_words("English", true, Some("ephemeral")).unwrap();
        assert_eq!(due_search.len(), 1);

        assert!(store.delete_word("test-1").unwrap());
        assert!(store.list_words("English", false, None).unwrap().is_empty());

        let op_id = store
            .enqueue_pending_op(
                "ADD_WORD",
                "local-123",
                r#"{"lang":"English","localId":"local-123","input":{"word":"ephemeral"}}"#,
            )
            .unwrap();
        assert!(store.has_pending_op(op_id));
        assert!(store.has_pending_add_for_local_id("local-123"));
        assert!(!store.has_pending_add_for_local_id("other-id"));
        assert!(!store.has_followup_pending_op_for_id("local-123", op_id));
        store
            .enqueue_pending_op(
                "EDIT_WORD",
                "local-123",
                r#"{"lang":"English","input":{"id":"local-123","context":"Updated"}}"#,
            )
            .unwrap();
        assert!(store.has_followup_pending_op_for_id("local-123", op_id));

        let mut local_w = w.clone();
        local_w.id = "local-999".into();
        local_w.meaning = String::new();
        local_w.phonetic = String::new();
        store.upsert_word("English", &local_w).unwrap();
        assert!(store
            .update_word_enrichment("local-999", Some("/ɪˈfɛmərəl/"), Some("ngắn ngủi"))
            .unwrap());
        let enriched = store.get_word_by_id("local-999").unwrap().unwrap();
        assert_eq!(enriched.phonetic, "/ɪˈfɛmərəl/");
        assert_eq!(enriched.meaning, "ngắn ngủi");

        let mut remote_w = w.clone();
        remote_w.id = "remote-999".into();
        assert!(store
            .replace_local_word("local-999", "English", &remote_w)
            .unwrap());
        assert!(store.get_word_by_id("local-999").unwrap().is_none());
        assert!(store.get_word_by_id("remote-999").unwrap().is_some());

        // Test merge_words_for_lang: preserves pending local word & local enrichment, removes stale
        let mut pending_local = w.clone();
        pending_local.id = "local-123".into();
        store.upsert_word("English", &pending_local).unwrap();

        let mut remote_without_ipa = remote_w.clone();
        remote_without_ipa.phonetic = String::new();
        store
            .merge_words_for_lang("English", &[remote_without_ipa])
            .unwrap();
        // Pending word was preserved even though absent from remote snapshot
        assert!(store.get_word_by_id("local-123").unwrap().is_some());
        // Local non-empty phonetic was preserved when remote sent empty phonetic
        let merged_remote = store.get_word_by_id("remote-999").unwrap().unwrap();
        assert_eq!(merged_remote.phonetic, "/ɪˈfɛmərəl/");

        // Test Keychain migration from legacy plaintext SQLite kv_store
        let legacy = AuthSession {
            session_token: "nw1.legacy.sig".into(),
            id_token: String::new(),
            access_token: String::new(),
            profile_token: "prof.tok".into(),
            profile_exp: 0,
            email: "user@example.com".into(),
            name: "User".into(),
            picture: String::new(),
            exp: chrono::Utc::now().timestamp() + 3600,
            is_admin: false,
        };
        store
            .set_kv("auth_session", &serde_json::to_string(&legacy).unwrap())
            .unwrap();
        let migrated = store.get_auth_session().unwrap().unwrap();
        assert_eq!(migrated.session_token, "nw1.legacy.sig");
        assert_eq!(migrated.profile_token, "prof.tok");
        // Verify SQLite no longer holds plaintext tokens
        let raw_kv = store.get_kv("auth_session").unwrap().unwrap();
        assert!(!raw_kv.contains("nw1.legacy.sig"));
        assert!(!raw_kv.contains("prof.tok"));
        assert!(raw_kv.contains("user@example.com"));

        store.clear_auth_session().unwrap();
        assert!(store.get_auth_session().unwrap().is_none());

        // Test leech detection (3 recent lapses in 14d OR >=4 reviews with >=45% lapse rate)
        store.log_review("leech-recent", "English", 1).unwrap();
        store.log_review("leech-recent", "English", 1).unwrap();
        store.log_review("leech-recent", "English", 1).unwrap();
        store.log_review("leech-rate", "English", 1).unwrap();
        store.log_review("leech-rate", "English", 1).unwrap();
        store.log_review("leech-rate", "English", 4).unwrap();
        store.log_review("leech-rate", "English", 4).unwrap();
        store.log_review("healthy-word", "English", 4).unwrap();
        store.log_review("healthy-word", "English", 5).unwrap();
        let leeches = store.get_leeches("English").unwrap();
        let leech_ids: HashSet<&str> = leeches.iter().map(|l| l.word_id.as_str()).collect();
        assert!(leech_ids.contains("leech-recent"));
        assert!(leech_ids.contains("leech-rate"));
        assert!(!leech_ids.contains("healthy-word"));
        let stats_with_leeches = store.get_stats("English").unwrap();
        assert_eq!(stats_with_leeches.leeches.len(), 2);

        // Test word_synonyms cache get/upsert
        let syn_entry = WordSynonymsEntry {
            word: "rapid".into(),
            synonyms: vec!["swift".into(), "fast".into()],
            related: vec!["quick".into(), "brisk".into()],
            fetched_at: 1_700_000_000,
        };
        store.upsert_word_synonyms(&syn_entry).unwrap();
        let loaded_syn = store.get_word_synonyms("RAPID").unwrap().unwrap();
        assert_eq!(loaded_syn.synonyms, vec!["swift", "fast"]);
        assert_eq!(loaded_syn.related, vec!["quick", "brisk"]);
        assert_eq!(loaded_syn.fetched_at, 1_700_000_000);

        let _ = std::fs::remove_file(tmp);
    }
}
