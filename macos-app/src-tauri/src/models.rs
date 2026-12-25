use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Word {
    pub id: String,
    pub word: String,
    #[serde(default)]
    pub meaning: String,
    #[serde(default)]
    pub context: String,
    #[serde(default)]
    pub source_url: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub repetition: i64,
    #[serde(default)]
    pub interval: i64,
    #[serde(default = "default_ease_factor")]
    pub ease_factor: f64,
    #[serde(default)]
    pub next_review_date: String,
    #[serde(default)]
    pub last_reviewed_at: String,
    #[serde(default)]
    pub phonetic: String,
    #[serde(default)]
    pub owner_email: String,
    #[serde(default)]
    pub part_of_speech: String,
}

fn default_ease_factor() -> f64 {
    2.5
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sm2Result {
    pub repetition: i64,
    pub interval: i64,
    pub ease_factor: f64,
    pub next_review_date: String,
    pub last_reviewed_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntervalPreviews {
    pub again: String,
    pub hard: String,
    pub good: String,
    pub easy: String,
}

fn default_true() -> bool {
    true
}

pub fn default_quick_capture_shortcut() -> String {
    "CmdOrCtrl+Shift+N".to_string()
}

pub fn default_reminder_time() -> String {
    "20:00".to_string()
}

pub fn default_sm2_speed() -> String {
    "standard".to_string()
}

pub fn default_ai_mode() -> String {
    "auto".to_string()
}

pub fn default_ai_cefr_level() -> String {
    "B2".to_string()
}

pub fn default_sync_backend() -> String {
    "gas".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    pub gas_url: String,
    pub lang: String,
    pub ui_lang: String,
    pub spelling_mode: String,
    pub google_client_id: String,
    pub last_synced_at: i64,
    #[serde(default = "default_true")]
    pub scanner_enabled: bool,
    #[serde(default = "default_quick_capture_shortcut")]
    pub quick_capture_shortcut: String,
    #[serde(default)]
    pub launch_at_login: bool,
    #[serde(default)]
    pub daily_reminder_enabled: bool,
    #[serde(default = "default_reminder_time")]
    pub daily_reminder_time: String,
    #[serde(default)]
    pub last_reminder_date: String,
    #[serde(default)]
    pub last_sync_server_time: String,
    #[serde(default = "default_sm2_speed")]
    pub sm2_speed: String,
    #[serde(default = "default_ai_mode")]
    pub ai_mode: String,
    #[serde(default = "default_ai_cefr_level")]
    pub ai_cefr_level: String,
    #[serde(default)]
    pub gemini_api_key: String,
    #[serde(default = "default_sync_backend")]
    pub sync_backend: String,
    #[serde(default)]
    pub d1_sync_cursor: i64,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            gas_url: String::new(),
            lang: "English".to_string(),
            ui_lang: "vi".to_string(),
            spelling_mode: "fill".to_string(),
            google_client_id: String::new(),
            last_synced_at: 0,
            scanner_enabled: true,
            quick_capture_shortcut: default_quick_capture_shortcut(),
            launch_at_login: false,
            daily_reminder_enabled: false,
            daily_reminder_time: default_reminder_time(),
            last_reminder_date: String::new(),
            last_sync_server_time: String::new(),
            sm2_speed: default_sm2_speed(),
            ai_mode: default_ai_mode(),
            ai_cefr_level: default_ai_cefr_level(),
            gemini_api_key: String::new(),
            sync_backend: default_sync_backend(),
            d1_sync_cursor: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthSession {
    #[serde(default)]
    pub session_token: String,
    #[serde(default)]
    pub id_token: String,
    #[serde(default)]
    pub access_token: String,
    #[serde(default)]
    pub profile_token: String,
    #[serde(default)]
    pub profile_exp: i64,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub picture: String,
    #[serde(default)]
    pub exp: i64,
    #[serde(default)]
    pub is_admin: bool,
}

impl AuthSession {
    pub fn has_token(&self) -> bool {
        !self.session_token.trim().is_empty()
            || !self.id_token.trim().is_empty()
            || !self.access_token.trim().is_empty()
    }

    pub fn is_expired(&self) -> bool {
        if !self.has_token() {
            return true;
        }
        if self.exp <= 0 {
            return false;
        }
        let now_sec = chrono::Utc::now().timestamp();
        self.exp <= now_sec + 60
    }

    pub fn should_renew(&self) -> bool {
        if !self.has_token() || self.is_expired() {
            return false;
        }
        if self.session_token.trim().is_empty()
            && (!self.id_token.trim().is_empty() || !self.access_token.trim().is_empty())
        {
            return true;
        }
        if self.exp <= 0 {
            return false;
        }
        let now_sec = chrono::Utc::now().timestamp();
        const RENEW_THRESHOLD_SEC: i64 = 7 * 24 * 60 * 60;
        self.exp - now_sec < RENEW_THRESHOLD_SEC
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppStateSnapshot {
    pub config: AppConfig,
    pub auth_session: Option<AuthSession>,
    pub stats: StorageStats,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeechWord {
    pub word_id: String,
    pub total_reviews: usize,
    pub total_lapses: usize,
    pub recent_lapses_14d: usize,
    pub retention_rate: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WordSynonymsEntry {
    pub word: String,
    #[serde(default)]
    pub synonyms: Vec<String>,
    #[serde(default)]
    pub related: Vec<String>,
    #[serde(default)]
    pub fetched_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageStats {
    pub total_words: usize,
    pub due_words: usize,
    pub cached_phonetics: usize,
    pub pending_ops: usize,
    pub db_path: String,
    pub is_cloud_connected: bool,
    #[serde(default)]
    pub leeches: Vec<LeechWord>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AddWordInput {
    pub word: String,
    #[serde(default)]
    pub meaning: String,
    #[serde(default)]
    pub context: String,
    #[serde(default)]
    pub source_url: String,
    #[serde(default)]
    pub phonetic: String,
    #[serde(default)]
    pub part_of_speech: String,
    pub lang: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct EditWordInput {
    pub id: String,
    pub word: Option<String>,
    pub meaning: Option<String>,
    pub context: Option<String>,
    pub source_url: Option<String>,
    pub phonetic: Option<String>,
    pub part_of_speech: Option<String>,
    pub lang: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewWordInput {
    pub id: String,
    pub quality: i32,
    pub lang: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewWordOutput {
    pub word: Word,
    pub sm2: Sm2Result,
    pub synced_to_cloud: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewBatchItem {
    pub id: String,
    pub quality: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewWordsBatchInput {
    pub items: Vec<ReviewBatchItem>,
    pub lang: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewWordsBatchOutput {
    pub reviewed_count: usize,
    pub synced_to_cloud: bool,
    pub pending_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncResult {
    pub words: Vec<Word>,
    pub due_count: usize,
    pub synced_at: i64,
    pub pushed_ops: usize,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IpaToken {
    pub token_type: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhoneticInfo {
    pub ipa: String,
    pub has_primary_stress: bool,
    pub has_secondary_stress: bool,
    pub primary_stress_syllable: Option<usize>,
    pub total_syllables: usize,
    pub tokens: Vec<IpaToken>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FillCheckResult {
    pub is_correct: bool,
    pub wrong_indices: Vec<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackfillPosResult {
    pub updated_count: usize,
    pub checked_count: usize,
    pub remaining_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeatmapDay {
    pub date: String,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForecastDay {
    pub date: String,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewAnalytics {
    pub total_words: usize,
    pub due_words: usize,
    pub new_words: usize,
    pub learning_words: usize,
    pub mastered_words: usize,
    pub reviewed_today: usize,
    pub total_reviews: usize,
    pub retention_rate: f64,
    pub streak: usize,
    pub longest_streak: usize,
    pub heatmap: Vec<HeatmapDay>,
    pub forecast: Vec<ForecastDay>,
    pub hard_words: Vec<Word>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub imported_count: usize,
    pub skipped_count: usize,
    pub total_parsed: usize,
}
