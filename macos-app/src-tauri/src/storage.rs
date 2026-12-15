use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};

use crate::models::{AppConfig, AuthSession, StorageStats, Word};
use crate::sm2::{get_today_date_string, is_word_due_on};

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

            CREATE TABLE IF NOT EXISTS pending_ops (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                op_type TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            ",
        )
        .map_err(|e| format!("Failed to initialize SQLite schema: {e}"))?;

        Ok(Self {
            conn: Mutex::new(conn),
            word_revision: AtomicU64::new(0),
            db_path,
        })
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

    pub fn get_auth_session(&self) -> Result<Option<AuthSession>, String> {
        match self.get_kv("auth_session")? {
            Some(raw) => {
                let parsed: Option<AuthSession> = serde_json::from_str(&raw).ok();
                Ok(parsed.filter(|s| s.has_token() && !s.is_expired()))
            }
            None => Ok(None),
        }
    }

    pub fn save_auth_session(&self, session: &AuthSession) -> Result<(), String> {
        let raw = serde_json::to_string(session)
            .map_err(|e| format!("Failed to serialize auth session: {e}"))?;
        self.set_kv("auth_session", &raw)
    }

    pub fn clear_auth_session(&self) -> Result<(), String> {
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

        let words: Vec<Word> = if let Some(q) = search.map(str::trim).filter(|s| !s.is_empty()) {
            let pattern = format!("%{}%", q.to_lowercase());
            let mut stmt = conn
                .prepare(
                    "SELECT id, word, meaning, context, source_url, created_at,
                            repetition, interval, ease_factor, next_review_date,
                            last_reviewed_at, phonetic, owner_email, part_of_speech
                     FROM words
                     WHERE lang = ?1
                       AND (
                         LOWER(word) LIKE ?2 OR
                         LOWER(meaning) LIKE ?2 OR
                         LOWER(context) LIKE ?2 OR
                         LOWER(phonetic) LIKE ?2 OR
                         LOWER(part_of_speech) LIKE ?2
                       )
                     ORDER BY created_at DESC, word COLLATE NOCASE ASC",
                )
                .map_err(|e| format!("SQLite prepare search failed: {e}"))?;

            let rows = stmt
                .query_map(params![lang, pattern], Self::row_to_word)
                .map_err(|e| format!("SQLite query search failed: {e}"))?;

            rows.filter_map(Result::ok).collect()
        } else {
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
        };

        if due_only {
            Ok(words
                .into_iter()
                .filter(|w| is_word_due_on(w, &today))
                .collect())
        } else {
            Ok(words)
        }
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

    pub fn word_revision(&self) -> u64 {
        self.word_revision.load(Ordering::Relaxed)
    }

    pub fn replace_words_for_lang(
        &self, lang: &str, words: &[Word], before_fetch: u64,
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        // A service save can finish while the remote snapshot is in flight.
        if self.word_revision() != before_fetch {
            return Err("Local data changed during sync. Please refresh again.".into());
        }
        let tx = conn
            .transaction()
            .map_err(|e| format!("SQLite begin tx failed: {e}"))?;

        tx.execute("DELETE FROM words WHERE lang = ?1", params![lang])
            .map_err(|e| format!("SQLite clear lang words failed: {e}"))?;

        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO words (
                        id, lang, word, meaning, context, source_url, created_at,
                        repetition, interval, ease_factor, next_review_date,
                        last_reviewed_at, phonetic, owner_email, part_of_speech
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                )
                .map_err(|e| format!("SQLite prepare bulk insert failed: {e}"))?;

            for word in words {
                stmt.execute(params![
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
                .map_err(|e| format!("SQLite bulk insert failed: {e}"))?;
            }
        }

        tx.commit()
            .map_err(|e| format!("SQLite commit tx failed: {e}"))?;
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

    pub fn enqueue_pending_op(&self, op_type: &str, payload_json: &str) -> Result<i64, String> {
        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let now = Utc::now().timestamp();
        conn.execute(
            "INSERT INTO pending_ops (op_type, payload_json, created_at) VALUES (?1, ?2, ?3)",
            params![op_type, payload_json, now],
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
        if local_id.trim().is_empty() {
            return false;
        }
        let Ok(ops) = self.list_pending_ops() else {
            return false;
        };
        ops.into_iter().any(|op| {
            op.op_type == "ADD_WORD"
                && serde_json::from_str::<serde_json::Value>(&op.payload_json)
                    .ok()
                    .and_then(|v| {
                        v.get("localId")
                            .and_then(|id| id.as_str())
                            .map(|id| id == local_id)
                    })
                    .unwrap_or(false)
        })
    }

    pub fn has_followup_pending_op_for_id(&self, local_id: &str, exclude_op_id: i64) -> bool {
        if local_id.trim().is_empty() {
            return false;
        }
        let Ok(ops) = self.list_pending_ops() else {
            return false;
        };
        ops.into_iter().any(|op| {
            if op.id == exclude_op_id {
                return false;
            }
            serde_json::from_str::<serde_json::Value>(&op.payload_json)
                .ok()
                .map(|v| {
                    v.get("id").and_then(|id| id.as_str()) == Some(local_id)
                        || v.get("input")
                            .and_then(|inp| inp.get("id"))
                            .and_then(|id| id.as_str())
                            == Some(local_id)
                })
                .unwrap_or(false)
        })
    }

    pub fn get_stats(&self, lang: &str) -> Result<StorageStats, String> {
        let config = self.get_config()?;
        let session = self.get_auth_session()?;
        let words = self.list_words(lang, false, None)?;
        let today = get_today_date_string();
        let due_words = words.iter().filter(|w| is_word_due_on(w, &today)).count();

        let conn = self.conn.lock().map_err(|_| "DB mutex poisoned".to_string())?;
        let cached_phonetics: i64 = conn
            .query_row("SELECT COUNT(*) FROM phonetics_cache", [], |r| r.get(0))
            .unwrap_or(0);
        let pending_ops: i64 = conn
            .query_row("SELECT COUNT(*) FROM pending_ops", [], |r| r.get(0))
            .unwrap_or(0);

        let is_cloud_connected = !config.gas_url.trim().is_empty() && session.is_some();

        Ok(StorageStats {
            total_words: words.len(),
            due_words,
            cached_phonetics: cached_phonetics.max(0) as usize,
            pending_ops: pending_ops.max(0) as usize,
            db_path: self.db_path_string(),
            is_cloud_connected,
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
        assert!(store.replace_words_for_lang("English", &[], before_save).is_err());
        let all = store.list_words("English", false, None).unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].word, "ephemeral");

        let found = store.list_words("English", false, Some("phù du")).unwrap();
        assert_eq!(found.len(), 1);

        let due = store.list_words("English", true, None).unwrap();
        assert_eq!(due.len(), 1);

        assert!(store.delete_word("test-1").unwrap());
        assert!(store.list_words("English", false, None).unwrap().is_empty());

        let op_id = store
            .enqueue_pending_op(
                "ADD_WORD",
                r#"{"lang":"English","localId":"local-123","input":{"word":"ephemeral"}}"#,
            )
            .unwrap();
        assert!(store.has_pending_add_for_local_id("local-123"));
        assert!(!store.has_pending_add_for_local_id("other-id"));
        assert!(!store.has_followup_pending_op_for_id("local-123", op_id));
        store
            .enqueue_pending_op(
                "EDIT_WORD",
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

        let _ = std::fs::remove_file(tmp);
    }
}
