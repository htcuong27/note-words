use std::collections::HashMap;
use std::sync::Arc;

use chrono::Utc;
use tauri::{AppHandle, Emitter, State};

use crate::gas_client;
use crate::models::{
    AddWordInput, AppConfig, AppStateSnapshot, AuthSession, BackfillPosResult, EditWordInput,
    FillCheckResult, IntervalPreviews, PhoneticInfo, ReviewWordInput, ReviewWordOutput, SyncResult,
    Word,
};
use crate::oauth;
use crate::phonetics;
use crate::scanner::{self, ScannerStatus};
use crate::sm2;
use crate::speech::SpeechPlayer;
use crate::storage::LocalStore;
use crate::tray;
use crate::word_fill;

pub struct AppServices {
    pub store: Arc<LocalStore>,
    pub http: reqwest::Client,
    pub speech: Arc<SpeechPlayer>,
}

fn clean_word_text(raw: &str) -> String {
    raw.chars()
        .filter(|&c| !matches!(c, '\u{200B}'..='\u{200D}' | '\u{FEFF}'))
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn refresh_tray(app: &AppHandle, store: &LocalStore, lang: &str) {
    if let Ok(stats) = store.get_stats(lang) {
        tray::update_tray_due_badge(app, stats.due_words);
    }
}

#[tauri::command]
pub fn get_app_state(services: State<'_, AppServices>) -> Result<AppStateSnapshot, String> {
    let config = services.store.get_config()?;
    let auth_session = services.store.get_auth_session()?;
    let stats = services.store.get_stats(&config.lang)?;
    Ok(AppStateSnapshot {
        config,
        auth_session,
        stats,
    })
}

#[tauri::command]
pub fn save_config(
    app: AppHandle,
    services: State<'_, AppServices>,
    config: AppConfig,
) -> Result<AppStateSnapshot, String> {
    let mut normalized = config;
    normalized.gas_url = normalized.gas_url.trim().to_string();
    normalized.lang = if normalized.lang.trim().is_empty() {
        "English".to_string()
    } else {
        normalized.lang.trim().to_string()
    };
    normalized.ui_lang = if normalized.ui_lang == "en" {
        "en".to_string()
    } else {
        "vi".to_string()
    };
    normalized.spelling_mode = match normalized.spelling_mode.as_str() {
        "off" | "fill" | "full" => normalized.spelling_mode,
        _ => "fill".to_string(),
    };
    normalized.google_client_id = normalized.google_client_id.trim().to_string();

    services.store.save_config(&normalized)?;
    refresh_tray(&app, &services.store, &normalized.lang);

    let auth_session = services.store.get_auth_session()?;
    let stats = services.store.get_stats(&normalized.lang)?;
    Ok(AppStateSnapshot {
        config: normalized,
        auth_session,
        stats,
    })
}

#[tauri::command]
pub fn list_words(
    services: State<'_, AppServices>,
    lang: Option<String>,
    due_only: Option<bool>,
    search: Option<String>,
) -> Result<Vec<Word>, String> {
    let config = services.store.get_config()?;
    let target_lang = lang.unwrap_or(config.lang);
    services
        .store
        .list_words(&target_lang, due_only.unwrap_or(false), search.as_deref())
}

#[tauri::command]
pub async fn add_word(
    app: AppHandle,
    services: State<'_, AppServices>,
    mut input: AddWordInput,
) -> Result<Word, String> {
    let config = services.store.get_config()?;
    let lang = input.lang.clone().unwrap_or_else(|| config.lang.clone());
    let cleaned_word = clean_word_text(&input.word);
    if cleaned_word.is_empty() {
        return Err("Word cannot be empty.".to_string());
    }
    input.word = cleaned_word.clone();
    input.source_url = "macos".into();

    if let Some(existing) = services.store.find_word_by_text(&lang, &cleaned_word)? {
        if existing.context.trim().is_empty() && !input.context.trim().is_empty() {
            let edit = EditWordInput {
                id: existing.id,
                lang: Some(lang),
                context: Some(input.context),
                ..Default::default()
            };
            let updated = edit_word(app.clone(), services, edit).await?;
            let _ = app.emit("notewords:words-changed", ());
            return Ok(updated);
        }
        return Ok(existing);
    }

    // Fast local IPA cache lookup (no network blocking)
    let mut needs_ipa = false;
    if input.phonetic.trim().is_empty() && lang.eq_ignore_ascii_case("English") {
        let key = phonetics::normalize_lookup_word(&cleaned_word);
        if let Some(cached) = services.store.get_cached_phonetic(&key)? {
            input.phonetic = cached;
        } else {
            needs_ipa = true;
        }
    }

    let session = services.store.get_auth_session()?;
    let has_cloud = !config.gas_url.trim().is_empty() && session.is_some();

    let local_id = uuid::Uuid::new_v4().to_string();
    let word = Word {
        id: local_id.clone(),
        word: cleaned_word.clone(),
        meaning: input.meaning.trim().to_string(),
        context: input.context.trim().to_string(),
        source_url: input.source_url.trim().to_string(),
        created_at: Utc::now().to_rfc3339(),
        repetition: 0,
        interval: 0,
        ease_factor: 2.5,
        next_review_date: sm2::get_today_date_string(),
        last_reviewed_at: String::new(),
        phonetic: input.phonetic.trim().to_string(),
        owner_email: session
            .as_ref()
            .map(|s| s.email.clone())
            .unwrap_or_default(),
        part_of_speech: input.part_of_speech.trim().to_string(),
    };

    // Save locally FIRST so UI, macOS Services, and Anki confirm immediately (<10ms).
    services.store.upsert_word(&lang, &word)?;
    let pending_op_id = if has_cloud {
        let payload = serde_json::json!({ "lang": lang, "localId": local_id, "input": input });
        services
            .store
            .enqueue_pending_op("ADD_WORD", &payload.to_string())
            .ok()
    } else {
        None
    };

    refresh_tray(&app, &services.store, &lang);
    let _ = app.emit("notewords:words-changed", ());

    // Background enrichment (Datamuse IPA, Google Apps Script sync, or offline EN->VI translation)
    let bg_app = app.clone();
    let bg_store = Arc::clone(&services.store);
    let bg_http = services.http.clone();
    let bg_gas_url = config.gas_url.clone();
    let bg_lang = lang.clone();
    let mut bg_input = input;

    tauri::async_runtime::spawn(async move {
        if needs_ipa {
            let key = phonetics::normalize_lookup_word(&cleaned_word);
            let fetched = phonetics::fetch_datamuse_ipa(&bg_http, &cleaned_word).await;
            let _ = bg_store.set_cached_phonetic(&key, &fetched);
            if !fetched.is_empty() {
                bg_input.phonetic = fetched.clone();
                if bg_store
                    .update_word_enrichment(&local_id, Some(&fetched), None)
                    .unwrap_or(false)
                {
                    let _ = bg_app.emit("notewords:words-changed", ());
                }
            }
        }

        if has_cloud {
            if let Some(sess) = session {
                match gas_client::add_word(&bg_http, &bg_gas_url, &sess, &bg_lang, &bg_input).await
                {
                    Ok(saved) => {
                        let has_followup = pending_op_id
                            .map(|op_id| bg_store.has_followup_pending_op_for_id(&local_id, op_id))
                            .unwrap_or(false);
                        if !has_followup {
                            let _ = bg_store.replace_local_word(&local_id, &bg_lang, &saved);
                            if let Some(op_id) = pending_op_id {
                                let _ = bg_store.remove_pending_op(op_id);
                            }
                            refresh_tray(&bg_app, &bg_store, &bg_lang);
                            let _ = bg_app.emit("notewords:words-changed", ());
                        }
                        return;
                    }
                    Err(err) => {
                        if gas_client::is_terminal_sync_error(&err) {
                            if let Some(op_id) = pending_op_id {
                                let _ = bg_store.remove_pending_op(op_id);
                            }
                        }
                        // Fall through to best-effort local EN -> VI translation while queued offline
                    }
                }
            }
        }

        if bg_input.meaning.trim().is_empty() && bg_lang.eq_ignore_ascii_case("English") {
            let translated = gas_client::translate_en_to_vi(&bg_http, &cleaned_word).await;
            if bg_store
                .update_word_enrichment(&local_id, None, Some(&translated))
                .unwrap_or(false)
            {
                let _ = bg_app.emit("notewords:words-changed", ());
            }
        }
    });

    Ok(word)
}

#[tauri::command]
pub async fn edit_word(
    app: AppHandle,
    services: State<'_, AppServices>,
    input: EditWordInput,
) -> Result<Word, String> {
    let config = services.store.get_config()?;
    let lang = input.lang.clone().unwrap_or_else(|| config.lang.clone());
    let mut existing = services
        .store
        .get_word_by_id(&input.id)?
        .ok_or_else(|| "Word not found.".to_string())?;

    if let Some(ref w) = input.word {
        let cleaned = clean_word_text(w);
        if !cleaned.is_empty() {
            existing.word = cleaned;
        }
    }
    if let Some(ref m) = input.meaning {
        existing.meaning = m.trim().to_string();
    }
    if let Some(ref c) = input.context {
        existing.context = c.trim().to_string();
    }
    if let Some(ref s) = input.source_url {
        existing.source_url = s.trim().to_string();
    }
    if let Some(ref p) = input.phonetic {
        existing.phonetic = p.trim().to_string();
    }
    if let Some(ref pos) = input.part_of_speech {
        existing.part_of_speech = pos.trim().to_string();
    }

    services.store.upsert_word(&lang, &existing)?;

    let session = services.store.get_auth_session()?;
    if !config.gas_url.trim().is_empty() {
        if let Some(sess) = session {
            if services.store.has_pending_add_for_local_id(&input.id) {
                let payload = serde_json::json!({ "lang": lang, "input": input });
                let _ = services
                    .store
                    .enqueue_pending_op("EDIT_WORD", &payload.to_string());
            } else {
                match gas_client::edit_word(&services.http, &config.gas_url, &sess, &lang, &input)
                    .await
                {
                    Ok(Some(remote)) => {
                        services.store.upsert_word(&lang, &remote)?;
                        refresh_tray(&app, &services.store, &lang);
                        return Ok(remote);
                    }
                    Ok(None) => {}
                    Err(err) => {
                        if !gas_client::is_terminal_sync_error(&err) {
                            let payload = serde_json::json!({ "lang": lang, "input": input });
                            let _ = services
                                .store
                                .enqueue_pending_op("EDIT_WORD", &payload.to_string());
                        }
                    }
                }
            }
        }
    }

    refresh_tray(&app, &services.store, &lang);
    Ok(existing)
}

#[tauri::command]
pub async fn delete_word(
    app: AppHandle,
    services: State<'_, AppServices>,
    id: String,
    lang: Option<String>,
) -> Result<String, String> {
    let config = services.store.get_config()?;
    let target_lang = lang.unwrap_or(config.lang);
    services.store.delete_word(&id)?;

    let session = services.store.get_auth_session()?;
    if !config.gas_url.trim().is_empty() {
        if let Some(sess) = session {
            if services.store.has_pending_add_for_local_id(&id) {
                let payload = serde_json::json!({ "lang": target_lang, "id": id });
                let _ = services
                    .store
                    .enqueue_pending_op("DELETE_WORD", &payload.to_string());
            } else if let Err(err) =
                gas_client::delete_word(&services.http, &config.gas_url, &sess, &target_lang, &id)
                    .await
            {
                if !gas_client::is_terminal_sync_error(&err) {
                    let payload = serde_json::json!({ "lang": target_lang, "id": id });
                    let _ = services
                        .store
                        .enqueue_pending_op("DELETE_WORD", &payload.to_string());
                }
            }
        }
    }

    refresh_tray(&app, &services.store, &target_lang);
    Ok(id)
}

#[tauri::command]
pub async fn review_word(
    app: AppHandle,
    services: State<'_, AppServices>,
    input: ReviewWordInput,
) -> Result<ReviewWordOutput, String> {
    let config = services.store.get_config()?;
    let lang = input.lang.unwrap_or(config.lang);
    let mut word = services
        .store
        .get_word_by_id(&input.id)?
        .ok_or_else(|| "Word not found.".to_string())?;

    let sm2_result = sm2::calculate_sm2(&word, input.quality);
    word.repetition = sm2_result.repetition;
    word.interval = sm2_result.interval;
    word.ease_factor = sm2_result.ease_factor;
    word.next_review_date = sm2_result.next_review_date.clone();
    word.last_reviewed_at = sm2_result.last_reviewed_at.clone();

    services.store.upsert_word(&lang, &word)?;
    refresh_tray(&app, &services.store, &lang);

    let mut synced_to_cloud = false;
    if !config.gas_url.trim().is_empty() {
        if let Some(sess) = services.store.get_auth_session()? {
            if services.store.has_pending_add_for_local_id(&word.id) {
                let payload = serde_json::json!({
                    "lang": lang,
                    "id": word.id,
                    "sm2": sm2_result,
                    "quality": input.quality,
                });
                let _ = services
                    .store
                    .enqueue_pending_op("UPDATE_REVIEW", &payload.to_string());
            } else {
                match gas_client::update_review(
                    &services.http,
                    &config.gas_url,
                    &sess,
                    &lang,
                    &word.id,
                    &sm2_result,
                    input.quality,
                )
                .await
                {
                    Ok(Some(remote)) => {
                        services.store.upsert_word(&lang, &remote)?;
                        word = remote;
                        synced_to_cloud = true;
                    }
                    Ok(None) => {
                        synced_to_cloud = true;
                    }
                    Err(err) => {
                        if !gas_client::is_terminal_sync_error(&err) {
                            let payload = serde_json::json!({
                                "lang": lang,
                                "id": word.id,
                                "sm2": sm2_result,
                                "quality": input.quality,
                            });
                            let _ = services
                                .store
                                .enqueue_pending_op("UPDATE_REVIEW", &payload.to_string());
                        }
                    }
                }
            }
        }
    }

    Ok(ReviewWordOutput {
        word,
        sm2: sm2_result,
        synced_to_cloud,
    })
}

#[tauri::command]
pub fn preview_intervals(word: Word, ui_lang: String) -> IntervalPreviews {
    sm2::preview_next_intervals(&word, &ui_lang)
}

#[tauri::command]
pub fn pick_blanks(
    word: String,
    wrong_attempts: usize,
    prev_blanks: Option<Vec<usize>>,
) -> Vec<usize> {
    word_fill::pick_random_blank_indices(&word, wrong_attempts, prev_blanks.as_deref())
}

#[tauri::command]
pub fn check_fill(
    word: String,
    blank_indices: Vec<usize>,
    user_inputs: HashMap<usize, String>,
) -> FillCheckResult {
    word_fill::check_fill_answer(&word, &blank_indices, &user_inputs)
}

#[tauri::command]
pub fn check_full_word(word: String, user_input: String) -> bool {
    word_fill::check_full_word_answer(&word, &user_input)
}

#[tauri::command]
pub fn analyze_phonetic(ipa: String) -> PhoneticInfo {
    phonetics::analyze_ipa_stress(&ipa)
}

#[tauri::command]
pub async fn lookup_phonetic(
    services: State<'_, AppServices>,
    word: String,
    lang: Option<String>,
) -> Result<PhoneticInfo, String> {
    let target_lang = lang.unwrap_or_else(|| "English".to_string());
    if !target_lang.eq_ignore_ascii_case("English") {
        return Ok(phonetics::analyze_ipa_stress(""));
    }

    let key = phonetics::normalize_lookup_word(&word);
    if key.is_empty() {
        return Ok(phonetics::analyze_ipa_stress(""));
    }

    if let Some(cached) = services.store.get_cached_phonetic(&key)? {
        return Ok(phonetics::analyze_ipa_stress(&cached));
    }

    let fetched = phonetics::fetch_datamuse_ipa(&services.http, &word).await;
    let _ = services.store.set_cached_phonetic(&key, &fetched);
    Ok(phonetics::analyze_ipa_stress(&fetched))
}

#[tauri::command]
pub async fn speak_word(
    services: State<'_, AppServices>,
    text: String,
    lang: Option<String>,
) -> Result<String, String> {
    let target_lang = lang.unwrap_or_else(|| "English".to_string());
    services
        .speech
        .speak(&services.http, &text, &target_lang)
        .await
}

#[tauri::command]
pub fn stop_speaking(services: State<'_, AppServices>) {
    services.speech.stop();
}

#[tauri::command]
pub async fn sync_with_cloud(
    app: AppHandle,
    services: State<'_, AppServices>,
) -> Result<SyncResult, String> {
    let mut config = services.store.get_config()?;
    let lang = config.lang.clone();

    if config.gas_url.trim().is_empty() {
        let words = services.store.list_words(&lang, false, None)?;
        let today = sm2::get_today_date_string();
        let due_count = words
            .iter()
            .filter(|w| sm2::is_word_due_on(w, &today))
            .count();
        return Ok(SyncResult {
            words,
            due_count,
            synced_at: config.last_synced_at,
            pushed_ops: 0,
            source: "local".to_string(),
        });
    }

    let session = services
        .store
        .get_auth_session()?
        .ok_or_else(|| "Please sign in before syncing with Google Sheets.".to_string())?;

    // 1. Flush pending offline operations first
    let pending = services.store.list_pending_ops()?;
    let mut pushed_ops = 0usize;
    let mut remapped_ids: HashMap<String, String> = HashMap::new();
    let mut first_sync_err: Option<String> = None;

    for op in pending {
        let parsed: serde_json::Value =
            serde_json::from_str(&op.payload_json).unwrap_or(serde_json::Value::Null);
        let op_lang = parsed
            .get("lang")
            .and_then(|v| v.as_str())
            .unwrap_or(&lang)
            .to_string();

        // Ok(true)  = applied on cloud, remove from queue & increment pushed_ops
        // Ok(false) = malformed or terminal error (e.g. NOT_FOUND), drop from queue so sync isn't permanently blocked
        // Err(e)    = transient/auth error, keep in queue for retry
        let outcome: Result<bool, String> = match op.op_type.as_str() {
            "ADD_WORD" => {
                if let Ok(input) = serde_json::from_value::<AddWordInput>(
                    parsed.get("input").cloned().unwrap_or_default(),
                ) {
                    match gas_client::add_word(
                        &services.http,
                        &config.gas_url,
                        &session,
                        &op_lang,
                        &input,
                    )
                    .await
                    {
                        Ok(saved) => {
                            if let Some(local_id) = parsed.get("localId").and_then(|v| v.as_str()) {
                                if !local_id.is_empty() && local_id != saved.id {
                                    remapped_ids.insert(local_id.to_string(), saved.id);
                                }
                            }
                            Ok(true)
                        }
                        Err(err) if gas_client::is_terminal_sync_error(&err) => Ok(false),
                        Err(err) => Err(err),
                    }
                } else {
                    Ok(false)
                }
            }
            "EDIT_WORD" => {
                if let Ok(mut input) = serde_json::from_value::<EditWordInput>(
                    parsed.get("input").cloned().unwrap_or_default(),
                ) {
                    if let Some(remote_id) = remapped_ids.get(&input.id) {
                        input.id = remote_id.clone();
                    }
                    match gas_client::edit_word(
                        &services.http,
                        &config.gas_url,
                        &session,
                        &op_lang,
                        &input,
                    )
                    .await
                    {
                        Ok(_) => Ok(true),
                        Err(err) if gas_client::is_terminal_sync_error(&err) => Ok(false),
                        Err(err) => Err(err),
                    }
                } else {
                    Ok(false)
                }
            }
            "DELETE_WORD" => {
                if let Some(raw_id) = parsed.get("id").and_then(|v| v.as_str()) {
                    let target_id = remapped_ids
                        .get(raw_id)
                        .map(String::as_str)
                        .unwrap_or(raw_id);
                    match gas_client::delete_word(
                        &services.http,
                        &config.gas_url,
                        &session,
                        &op_lang,
                        target_id,
                    )
                    .await
                    {
                        Ok(()) => Ok(true),
                        Err(err) if gas_client::is_terminal_sync_error(&err) => Ok(false),
                        Err(err) => Err(err),
                    }
                } else {
                    Ok(false)
                }
            }
            "UPDATE_REVIEW" => {
                let raw_id = parsed.get("id").and_then(|v| v.as_str()).unwrap_or("");
                let target_id = remapped_ids
                    .get(raw_id)
                    .map(String::as_str)
                    .unwrap_or(raw_id);
                let quality = parsed.get("quality").and_then(|v| v.as_i64()).unwrap_or(4) as i32;
                if let Ok(sm2_res) = serde_json::from_value::<crate::models::Sm2Result>(
                    parsed.get("sm2").cloned().unwrap_or_default(),
                ) {
                    match gas_client::update_review(
                        &services.http,
                        &config.gas_url,
                        &session,
                        &op_lang,
                        target_id,
                        &sm2_res,
                        quality,
                    )
                    .await
                    {
                        Ok(_) => Ok(true),
                        Err(err) if gas_client::is_terminal_sync_error(&err) => Ok(false),
                        Err(err) => Err(err),
                    }
                } else {
                    Ok(false)
                }
            }
            _ => Ok(false),
        };

        match outcome {
            Ok(pushed) => {
                let _ = services.store.remove_pending_op(op.id);
                if pushed {
                    pushed_ops += 1;
                }
            }
            Err(err) => {
                if first_sync_err.is_none() {
                    first_sync_err = Some(err);
                }
            }
        }
    }

    // Never replace local words while an offline change is still pending.
    let before_fetch = services.store.word_revision();
    if !services.store.list_pending_ops()?.is_empty() {
        return Err(match (config.ui_lang.as_str(), first_sync_err) {
            ("vi", Some(err)) => {
                format!("Vẫn còn thay đổi chưa gửi được ({err}). Hãy thử đồng bộ lại.")
            }
            ("vi", None) => "Vẫn còn thay đổi chưa gửi được. Hãy thử đồng bộ lại.".to_string(),
            (_, Some(err)) => {
                format!("Local changes are still pending ({err}). Please retry sync.")
            }
            (_, None) => "Local changes are still pending. Please retry sync.".to_string(),
        });
    }

    // 2. Pull authoritative list from Google Sheets
    let remote_words =
        gas_client::get_words(&services.http, &config.gas_url, &session, &lang).await?;
    services.store.replace_words_for_lang(&lang, &remote_words, before_fetch)?;

    let now = Utc::now().timestamp();
    config.last_synced_at = now;
    services.store.save_config(&config)?;

    let today = sm2::get_today_date_string();
    let due_count = remote_words
        .iter()
        .filter(|w| sm2::is_word_due_on(w, &today))
        .count();
    tray::update_tray_due_badge(&app, due_count);

    Ok(SyncResult {
        words: remote_words,
        due_count,
        synced_at: now,
        pushed_ops,
        source: "cloud".to_string(),
    })
}

#[tauri::command]
pub async fn test_gas_connection(
    services: State<'_, AppServices>,
    gas_url: String,
) -> Result<AuthSession, String> {
    let session = services
        .store
        .get_auth_session()?
        .ok_or_else(|| "Please sign in first to test GAS connection.".to_string())?;
    let auth_res = gas_client::auth_me(&services.http, &gas_url, &session).await?;
    services.store.save_auth_session(&auth_res.session)?;
    Ok(auth_res.session)
}

#[tauri::command]
pub async fn sign_in_with_token(
    services: State<'_, AppServices>,
    raw_token: String,
    gas_url: Option<String>,
    profile_api_url: Option<String>,
) -> Result<AuthSession, String> {
    let mut session = oauth::build_session_from_raw_token(&raw_token)?;
    let mut config = services.store.get_config()?;

    // If a Google idToken was pasted, try fetching saved GAS URL & preferences from D1 registry
    if !session.id_token.is_empty() {
        if let Some(cloud) =
            oauth::fetch_cloud_profile(&services.http, &session.id_token, profile_api_url.as_deref())
                .await
        {
            if !cloud.email.is_empty() {
                session.email = cloud.email;
            }
            if !cloud.profile_token.is_empty() {
                session.profile_token = cloud.profile_token;
                session.profile_exp = cloud.profile_exp;
            }
            if let Some(p) = cloud.profile {
                if !p.gas_url.is_empty() && gas_url.as_deref().unwrap_or("").trim().is_empty() {
                    config.gas_url = p.gas_url;
                }
                if !p.default_lang.is_empty() {
                    config.lang = p.default_lang;
                }
                if p.ui_lang == "en" || p.ui_lang == "vi" {
                    config.ui_lang = p.ui_lang;
                }
            }
        }
    }

    let target_url = gas_url
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| config.gas_url.clone());

    if !target_url.is_empty() {
        let auth_res = gas_client::auth_me(&services.http, &target_url, &session).await?;
        session = auth_res.session;
        config.gas_url = target_url;
    }

    services.store.save_config(&config)?;
    services.store.save_auth_session(&session)?;
    Ok(session)
}

#[tauri::command]
pub async fn sign_in_with_google_oauth(
    app: AppHandle,
    services: State<'_, AppServices>,
    client_id: String,
    gas_url: Option<String>,
    redirect_port: Option<u16>,
    profile_api_url: Option<String>,
) -> Result<AppStateSnapshot, String> {
    let mut config = services.store.get_config()?;
    let mut session =
        oauth::start_google_loopback_oauth(&client_id, redirect_port, &config.ui_lang).await?;

    // Bring NoteWords macOS window back to the foreground after browser auth
    tray::focus_main_window(&app);

    config.google_client_id = client_id.trim().to_string();

    // Fetch per-user GAS URL & preferences from Cloudflare D1 registry (just like web-app)
    let cloud_res = if !session.id_token.is_empty() {
        oauth::fetch_cloud_profile(&services.http, &session.id_token, profile_api_url.as_deref())
            .await
    } else {
        None
    };

    let mut had_cloud_gas_url = false;
    if let Some(ref cloud) = cloud_res {
        if !cloud.email.is_empty() {
            session.email = cloud.email.clone();
        }
        if !cloud.profile_token.is_empty() {
            session.profile_token = cloud.profile_token.clone();
            session.profile_exp = cloud.profile_exp;
        }
        if let Some(ref p) = cloud.profile {
            if !p.gas_url.is_empty() {
                had_cloud_gas_url = true;
                config.gas_url = p.gas_url.clone();
            }
            if !p.default_lang.is_empty() {
                config.lang = p.default_lang.clone();
            }
            if p.ui_lang == "en" || p.ui_lang == "vi" {
                config.ui_lang = p.ui_lang.clone();
            }
        }
    }

    let explicit_url = gas_url
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let resolved_url = if had_cloud_gas_url {
        config.gas_url.clone()
    } else {
        explicit_url.unwrap_or_else(|| config.gas_url.clone())
    };

    if !resolved_url.is_empty() {
        let auth_res = gas_client::auth_me(&services.http, &resolved_url, &session).await?;
        session = auth_res.session;
        config.gas_url = resolved_url.clone();

        // Backfill D1 registry if user already had a local GAS URL but no D1 record yet
        if !had_cloud_gas_url && !session.profile_token.is_empty() {
            if let Some(synced) = oauth::save_cloud_profile(
                &services.http,
                &session.profile_token,
                &resolved_url,
                &config.lang,
                &config.ui_lang,
                profile_api_url.as_deref(),
            )
            .await
            {
                if !synced.profile_token.is_empty() {
                    session.profile_token = synced.profile_token;
                    session.profile_exp = synced.profile_exp;
                }
            }
        }
    }

    services.store.save_config(&config)?;
    services.store.save_auth_session(&session)?;
    refresh_tray(&app, &services.store, &config.lang);
    let stats = services.store.get_stats(&config.lang)?;

    Ok(AppStateSnapshot {
        config,
        auth_session: Some(session),
        stats,
    })
}

#[tauri::command]
pub async fn complete_gas_setup(
    app: AppHandle,
    services: State<'_, AppServices>,
    gas_url: String,
    profile_api_url: Option<String>,
) -> Result<AppStateSnapshot, String> {
    let clean_url = gas_client::validate_gas_url(&gas_url)?;
    let mut session = services
        .store
        .get_auth_session()?
        .ok_or_else(|| "Please sign in with Google first.".to_string())?;
    let mut config = services.store.get_config()?;

    let auth_res = gas_client::auth_me(&services.http, &clean_url, &session).await?;
    session = auth_res.session;
    config.gas_url = clean_url.clone();

    // Persist GAS URL to Cloudflare D1 registry (non-fatal if unavailable)
    let bearer = if !session.profile_token.is_empty() {
        session.profile_token.clone()
    } else {
        session.id_token.clone()
    };
    if !bearer.is_empty() {
        if let Some(synced) = oauth::save_cloud_profile(
            &services.http,
            &bearer,
            &clean_url,
            &config.lang,
            &config.ui_lang,
            profile_api_url.as_deref(),
        )
        .await
        {
            if !synced.profile_token.is_empty() {
                session.profile_token = synced.profile_token;
                session.profile_exp = synced.profile_exp;
            }
        }
    }

    services.store.save_config(&config)?;
    services.store.save_auth_session(&session)?;
    refresh_tray(&app, &services.store, &config.lang);
    let stats = services.store.get_stats(&config.lang)?;

    Ok(AppStateSnapshot {
        config,
        auth_session: Some(session),
        stats,
    })
}

#[tauri::command]
pub async fn sync_profile_to_cloud(
    services: State<'_, AppServices>,
    profile_api_url: Option<String>,
) -> Result<(), String> {
    let config = services.store.get_config()?;
    let Some(mut session) = services.store.get_auth_session()? else {
        return Ok(());
    };
    if config.gas_url.trim().is_empty() {
        return Ok(());
    }
    let bearer = if !session.profile_token.is_empty() {
        session.profile_token.clone()
    } else {
        session.id_token.clone()
    };
    if bearer.is_empty() {
        return Ok(());
    }
    if let Some(synced) = oauth::save_cloud_profile(
        &services.http,
        &bearer,
        &config.gas_url,
        &config.lang,
        &config.ui_lang,
        profile_api_url.as_deref(),
    )
    .await
    {
        if !synced.profile_token.is_empty() {
            session.profile_token = synced.profile_token;
            session.profile_exp = synced.profile_exp;
            let _ = services.store.save_auth_session(&session);
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn renew_session_if_needed(
    services: State<'_, AppServices>,
) -> Result<AppStateSnapshot, String> {
    let config = services.store.get_config()?;
    let mut auth_session = services.store.get_auth_session()?;

    if let Some(ref current) = auth_session {
        if !config.gas_url.trim().is_empty() && current.should_renew() {
            if let Ok(auth_res) =
                gas_client::auth_me(&services.http, &config.gas_url, current).await
            {
                let _ = services.store.save_auth_session(&auth_res.session);
                auth_session = Some(auth_res.session);
            }
        }
    }

    let stats = services.store.get_stats(&config.lang)?;
    Ok(AppStateSnapshot {
        config,
        auth_session,
        stats,
    })
}

#[tauri::command]
pub fn sign_out(
    app: AppHandle,
    services: State<'_, AppServices>,
    clear_local_words: Option<bool>,
) -> Result<AppStateSnapshot, String> {
    services.store.clear_auth_session()?;
    let _ = services.store.clear_pending_ops();
    if clear_local_words.unwrap_or(false) {
        services.store.clear_words()?;
    }
    let config = services.store.get_config()?;
    refresh_tray(&app, &services.store, &config.lang);
    let stats = services.store.get_stats(&config.lang)?;
    Ok(AppStateSnapshot {
        config,
        auth_session: None,
        stats,
    })
}

#[tauri::command]
pub async fn backfill_pos(
    services: State<'_, AppServices>,
    limit: Option<usize>,
) -> Result<BackfillPosResult, String> {
    let config = services.store.get_config()?;
    let session = services
        .store
        .get_auth_session()?
        .ok_or_else(|| "Sign in required for Backfill POS.".to_string())?;
    if config.gas_url.trim().is_empty() {
        return Err("GAS Web App URL is not configured.".to_string());
    }

    let (result, pairs) = gas_client::backfill_pos(
        &services.http,
        &config.gas_url,
        &session,
        &config.lang,
        limit.unwrap_or(20),
    )
    .await?;

    for (id, pos) in pairs {
        if let Ok(Some(mut word)) = services.store.get_word_by_id(&id) {
            word.part_of_speech = pos;
            let _ = services.store.upsert_word(&config.lang, &word);
        }
    }

    Ok(result)
}

#[tauri::command]
pub fn reveal_data_folder(services: State<'_, AppServices>) -> Result<(), String> {
    let db_path = services.store.db_path_string();
    let folder = std::path::Path::new(&db_path)
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or(db_path);
    std::process::Command::new("open")
        .arg(&folder)
        .spawn()
        .map_err(|e| format!("Failed to open Finder: {e}"))?;
    Ok(())
}

pub fn validate_external_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    let parsed = url::Url::parse(trimmed).map_err(|_| "Invalid URL.".to_string())?;
    match parsed.scheme() {
        "http" | "https" => Ok(parsed.to_string()),
        _ => Err("Only http:// and https:// URLs can be opened.".to_string()),
    }
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let safe_url = validate_external_url(&url)?;
    std::process::Command::new("/usr/bin/open")
        .arg(&safe_url)
        .spawn()
        .map_err(|e| format!("Failed to open browser: {e}"))?;
    Ok(())
}

#[tauri::command]
pub fn get_scanner_status(services: State<'_, AppServices>) -> Result<ScannerStatus, String> {
    let config = services.store.get_config()?;
    Ok(ScannerStatus {
        enabled: config.scanner_enabled,
        accessibility_granted: scanner::is_accessibility_trusted(),
        excluded_browsers: scanner::excluded_browser_labels(),
    })
}

#[tauri::command]
pub fn set_scanner_enabled(
    services: State<'_, AppServices>,
    enabled: bool,
) -> Result<ScannerStatus, String> {
    let mut config = services.store.get_config()?;
    config.scanner_enabled = enabled;
    services.store.save_config(&config)?;
    Ok(ScannerStatus {
        enabled,
        accessibility_granted: scanner::is_accessibility_trusted(),
        excluded_browsers: scanner::excluded_browser_labels(),
    })
}

#[tauri::command]
pub fn request_accessibility_permission() -> bool {
    scanner::request_accessibility_permission()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn external_url_validation_allows_http_and_blocks_unsafe_schemes() {
        assert!(validate_external_url("https://example.com/article").is_ok());
        assert!(validate_external_url("http://localhost:5173").is_ok());
        assert!(validate_external_url("javascript:alert(1)").is_err());
        assert!(validate_external_url("file:///etc/passwd").is_err());
        assert!(validate_external_url("not-a-url").is_err());
    }
}
