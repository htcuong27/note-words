use std::collections::HashMap;
use std::sync::Arc;

use chrono::Utc;
use tauri::{AppHandle, Emitter, State};

use crate::d1_client;
use crate::gas_client;
use crate::logger;
use crate::models::{
    AddWordInput, AppConfig, AppStateSnapshot, AuthSession, BackfillPosResult, EditWordInput,
    FillCheckResult, ImportResult, IntervalPreviews, LeechWord, PhoneticInfo, ReviewAnalytics,
    ReviewWordInput, ReviewWordOutput, ReviewWordsBatchInput, ReviewWordsBatchOutput,
    StorageStats, SyncResult, Word, WordSynonymsEntry,
};
use crate::oauth;
use crate::phonetics;
use crate::scanner::{self, ScannerStatus};
use crate::sm2;
use crate::speech::SpeechPlayer;
use crate::storage::LocalStore;
use crate::synonyms;
use crate::system;
use crate::tray;
use crate::word_fill;

pub struct AppServices {
    pub store: Arc<LocalStore>,
    pub http: reqwest::Client,
    pub speech: Arc<SpeechPlayer>,
    pub sync_lock: Arc<tokio::sync::Mutex<()>>,
}

fn clean_word_text(raw: &str) -> String {
    raw.chars()
        .filter(|&c| !matches!(c, '\u{200B}'..='\u{200D}' | '\u{FEFF}'))
        .map(|c| match c {
            '\u{2018}' | '\u{2019}' | '\u{02BC}' | '\u{2032}' | '\u{FF07}' => '\'',
            _ => c,
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn is_d1_backend(config: &AppConfig) -> bool {
    config.sync_backend.trim().eq_ignore_ascii_case("d1")
}

fn is_d1_terminal_error(code: &str) -> bool {
    matches!(
        code.trim().to_uppercase().as_str(),
        "NOT_FOUND" | "BAD_REQUEST" | "CONFLICT" | "DUPLICATE_WORD"
    )
}

pub(crate) fn refresh_tray(app: &AppHandle, store: &LocalStore, lang: &str) {
    if let Ok(due_words) = store.get_due_count(lang) {
        tray::update_tray_due_badge(app, due_words);
    }
}

fn pick_profile_bearer(session: &AuthSession) -> String {
    if !session.profile_token.trim().is_empty() {
        session.profile_token.trim().to_string()
    } else {
        session.id_token.trim().to_string()
    }
}

async fn push_cloud_profile(
    store: &LocalStore,
    http: &reqwest::Client,
    config: &AppConfig,
    profile_api_url: Option<&str>,
) {
    let Ok(Some(mut session)) = store.get_auth_session() else {
        return;
    };
    let bearer = pick_profile_bearer(&session);
    if bearer.is_empty() {
        return;
    }
    let sync_backend = oauth::normalize_sync_backend(&config.sync_backend);
    if config.gas_url.trim().is_empty() && sync_backend != "d1" {
        return;
    }
    if let Some(synced) = oauth::save_cloud_profile(
        http,
        &bearer,
        &config.gas_url,
        &config.lang,
        &config.ui_lang,
        sync_backend,
        profile_api_url,
    )
    .await
    {
        if !synced.profile_token.is_empty() {
            session.profile_token = synced.profile_token;
            session.profile_exp = synced.profile_exp;
            let _ = store.save_auth_session(&session);
        }
    }
}

async fn pull_cloud_profile_into_state(
    store: &LocalStore,
    http: &reqwest::Client,
    config: &mut AppConfig,
    profile_api_url: Option<&str>,
) -> (bool, Option<AuthSession>) {
    let Ok(Some(mut session)) = store.get_auth_session() else {
        return (false, None);
    };
    let bearer = pick_profile_bearer(&session);
    if bearer.is_empty() {
        return (false, Some(session));
    }

    let Some(cloud) = oauth::fetch_cloud_profile(http, &bearer, profile_api_url).await else {
        return (false, Some(session));
    };

    let mut session_changed = false;
    if !cloud.email.is_empty() && cloud.email != session.email {
        session.email = cloud.email;
        session_changed = true;
    }
    if !cloud.profile_token.is_empty()
        && (cloud.profile_token != session.profile_token
            || cloud.profile_exp != session.profile_exp)
    {
        session.profile_token = cloud.profile_token;
        session.profile_exp = cloud.profile_exp;
        session_changed = true;
    }
    if session_changed {
        let _ = store.save_auth_session(&session);
    }

    let mut lang_changed = false;
    let mut config_changed = false;
    if let Some(p) = cloud.profile {
        if !p.gas_url.is_empty() && p.gas_url != config.gas_url {
            config.gas_url = p.gas_url;
            config_changed = true;
        }
        if !p.default_lang.is_empty() && p.default_lang != config.lang {
            config.lang = p.default_lang;
            lang_changed = true;
            config_changed = true;
        }
        if (p.ui_lang == "en" || p.ui_lang == "vi") && p.ui_lang != config.ui_lang {
            config.ui_lang = p.ui_lang;
            config_changed = true;
        }
        if (p.sync_backend == "d1" || p.sync_backend == "gas")
            && p.sync_backend != config.sync_backend
        {
            config.sync_backend = p.sync_backend;
            config_changed = true;
        }
    }
    if config_changed {
        let _ = store.save_config(config);
    }

    (lang_changed, Some(session))
}

#[tauri::command]
pub fn get_app_state(services: State<'_, AppServices>) -> Result<AppStateSnapshot, String> {
    let mut config = services.store.get_config()?;
    config.launch_at_login = system::is_launch_at_login_enabled();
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
    normalized.sm2_speed = match normalized.sm2_speed.trim().to_lowercase().as_str() {
        "gentle" => sm2::SM2_SPEED_GENTLE.to_string(),
        _ => sm2::SM2_SPEED_STANDARD.to_string(),
    };
    normalized.ai_mode = match normalized.ai_mode.trim().to_lowercase().as_str() {
        "byok" => "byok".to_string(),
        "off" => "off".to_string(),
        _ => "auto".to_string(),
    };
    normalized.ai_cefr_level = match normalized.ai_cefr_level.trim().to_uppercase().as_str() {
        "B1" => "B1".to_string(),
        "C1" => "C1".to_string(),
        _ => "B2".to_string(),
    };
    normalized.gemini_api_key = normalized.gemini_api_key.trim().to_string();
    normalized.sync_backend = if normalized.sync_backend.trim().eq_ignore_ascii_case("d1") {
        "d1".to_string()
    } else {
        "gas".to_string()
    };
    normalized.google_client_id = normalized.google_client_id.trim().to_string();
    if normalized.quick_capture_shortcut.trim().is_empty() {
        normalized.quick_capture_shortcut = crate::models::default_quick_capture_shortcut();
    } else {
        normalized.quick_capture_shortcut = normalized.quick_capture_shortcut.trim().to_string();
    }
    normalized.daily_reminder_time = system::normalize_reminder_time(&normalized.daily_reminder_time)
        .unwrap_or_else(crate::models::default_reminder_time);
    normalized.launch_at_login = system::is_launch_at_login_enabled();

    let prev_config = services.store.get_config().ok();
    services.store.save_config(&normalized)?;
    refresh_tray(&app, &services.store, &normalized.lang);

    let profile_fields_changed = match prev_config {
        Some(ref prev) => {
            prev.sync_backend != normalized.sync_backend
                || prev.gas_url != normalized.gas_url
                || prev.lang != normalized.lang
                || prev.ui_lang != normalized.ui_lang
        }
        None => true,
    };

    let auth_session = services.store.get_auth_session()?;
    if profile_fields_changed && auth_session.is_some() {
        let bg_store = Arc::clone(&services.store);
        let bg_http = services.http.clone();
        let bg_cfg = normalized.clone();
        tauri::async_runtime::spawn(async move {
            push_cloud_profile(&bg_store, &bg_http, &bg_cfg, None).await;
        });
    }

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
    let use_d1 = is_d1_backend(&config);
    let has_cloud = (use_d1 || !config.gas_url.trim().is_empty()) && session.is_some();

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
            .enqueue_pending_op("ADD_WORD", &local_id, &payload.to_string())
            .ok()
    } else {
        None
    };

    refresh_tray(&app, &services.store, &lang);
    let _ = app.emit("notewords:words-changed", ());

    // Background enrichment (Datamuse IPA, Google Apps Script sync, or offline EN->VI translation)
    let bg_app = app.clone();
    let bg_store = Arc::clone(&services.store);
    let bg_sync_lock = Arc::clone(&services.sync_lock);
    let bg_http = services.http.clone();
    let bg_gas_url = config.gas_url.clone();
    let bg_use_d1 = use_d1;
    let bg_sm2_speed = config.sm2_speed.clone();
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
                let _sync_guard = bg_sync_lock.lock().await;
                if let Some(op_id) = pending_op_id {
                    // If `sync_with_cloud` already flushed this ADD_WORD while we waited, skip.
                    if !bg_store.has_pending_op(op_id) {
                        return;
                    }
                }

                if bg_use_d1 {
                    let client_op_id = pending_op_id
                        .map(|id| id.to_string())
                        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
                    let op = d1_client::D1SyncOp {
                        client_op_id,
                        op_type: "ADD".to_string(),
                        payload: serde_json::json!({
                            "id": local_id,
                            "word": bg_input.word.trim(),
                            "meaning": bg_input.meaning.trim(),
                            "context": bg_input.context.trim(),
                            "sourceUrl": bg_input.source_url.trim(),
                            "phonetic": bg_input.phonetic.trim(),
                            "partOfSpeech": bg_input.part_of_speech.trim(),
                        }),
                    };
                    let since = bg_store
                        .get_config()
                        .map(|c| c.d1_sync_cursor)
                        .unwrap_or(0);
                    let today = sm2::get_today_date_string();
                    match d1_client::sync_delta(
                        &bg_http,
                        &sess,
                        &bg_lang,
                        since,
                        &today,
                        &bg_sm2_speed,
                        &[op],
                    )
                    .await
                    {
                        Ok(res) => {
                            if let Some(first) = res.results.first() {
                                if first.ok {
                                    let has_followup = pending_op_id
                                        .map(|op_id| {
                                            bg_store.has_followup_pending_op_for_id(&local_id, op_id)
                                        })
                                        .unwrap_or(false);
                                    if !has_followup {
                                        if let Some(ref saved) = first.word {
                                            let _ = bg_store.replace_local_word(
                                                &local_id, &bg_lang, saved,
                                            );
                                        }
                                        if let Some(op_id) = pending_op_id {
                                            let _ = bg_store.remove_pending_op(op_id);
                                        }
                                        if res.server_time > 0 {
                                            if let Ok(mut cfg) = bg_store.get_config() {
                                                cfg.d1_sync_cursor = res.server_time;
                                                let _ = bg_store.save_config(&cfg);
                                            }
                                        }
                                        refresh_tray(&bg_app, &bg_store, &bg_lang);
                                        let _ = bg_app.emit("notewords:words-changed", ());
                                    }
                                    return;
                                } else if is_d1_terminal_error(&first.code) {
                                    if let Some(op_id) = pending_op_id {
                                        let _ = bg_store.remove_pending_op(op_id);
                                    }
                                }
                            }
                        }
                        Err(err) => {
                            if gas_client::is_terminal_sync_error(&err) {
                                if let Some(op_id) = pending_op_id {
                                    let _ = bg_store.remove_pending_op(op_id);
                                }
                            }
                        }
                    }
                } else {
                    match gas_client::add_word(&bg_http, &bg_gas_url, &sess, &bg_lang, &bg_input)
                        .await
                    {
                        Ok(saved) => {
                            let has_followup = pending_op_id
                                .map(|op_id| {
                                    bg_store.has_followup_pending_op_for_id(&local_id, op_id)
                                })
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
    let use_d1 = is_d1_backend(&config);
    if use_d1 {
        if let Some(sess) = session {
            if services.store.has_pending_add_for_local_id(&input.id) {
                let payload = serde_json::json!({ "lang": lang, "input": input });
                let _ = services.store.enqueue_pending_op(
                    "EDIT_WORD",
                    &input.id,
                    &payload.to_string(),
                );
            } else {
                let _sync_guard = services.sync_lock.lock().await;
                let mut p = serde_json::to_value(&input).unwrap_or_default();
                if let Some(obj) = p.as_object_mut() {
                    obj.retain(|_, v| !v.is_null());
                }
                let op = d1_client::D1SyncOp {
                    client_op_id: uuid::Uuid::new_v4().to_string(),
                    op_type: "EDIT".to_string(),
                    payload: p,
                };
                let today = sm2::get_today_date_string();
                match d1_client::sync_delta(
                    &services.http,
                    &sess,
                    &lang,
                    config.d1_sync_cursor,
                    &today,
                    &config.sm2_speed,
                    &[op],
                )
                .await
                {
                    Ok(res) => {
                        if let Some(first) = res.results.first() {
                            if first.ok {
                                if res.server_time > 0 {
                                    let mut cfg = services.store.get_config()?;
                                    cfg.d1_sync_cursor = res.server_time;
                                    let _ = services.store.save_config(&cfg);
                                }
                                if let Some(ref remote) = first.word {
                                    services.store.upsert_word(&lang, remote)?;
                                    refresh_tray(&app, &services.store, &lang);
                                    return Ok(remote.clone());
                                }
                            } else if !is_d1_terminal_error(&first.code) {
                                let payload = serde_json::json!({ "lang": lang, "input": input });
                                let _ = services.store.enqueue_pending_op(
                                    "EDIT_WORD",
                                    &input.id,
                                    &payload.to_string(),
                                );
                            }
                        }
                    }
                    Err(err) => {
                        if !gas_client::is_terminal_sync_error(&err) {
                            let payload = serde_json::json!({ "lang": lang, "input": input });
                            let _ = services.store.enqueue_pending_op(
                                "EDIT_WORD",
                                &input.id,
                                &payload.to_string(),
                            );
                        }
                    }
                }
            }
        }
    } else if !config.gas_url.trim().is_empty() {
        if let Some(sess) = session {
            if services.store.has_pending_add_for_local_id(&input.id) {
                let payload = serde_json::json!({ "lang": lang, "input": input });
                let _ = services.store.enqueue_pending_op(
                    "EDIT_WORD",
                    &input.id,
                    &payload.to_string(),
                );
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
                            let _ = services.store.enqueue_pending_op(
                                "EDIT_WORD",
                                &input.id,
                                &payload.to_string(),
                            );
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
    let target_lang = lang.unwrap_or_else(|| config.lang.clone());
    services.store.delete_word(&id)?;

    let session = services.store.get_auth_session()?;
    let use_d1 = is_d1_backend(&config);
    if use_d1 {
        if let Some(sess) = session {
            if services.store.has_pending_add_for_local_id(&id) {
                let payload = serde_json::json!({ "lang": target_lang, "id": id });
                let _ = services.store.enqueue_pending_op(
                    "DELETE_WORD",
                    &id,
                    &payload.to_string(),
                );
            } else {
                let _sync_guard = services.sync_lock.lock().await;
                let op = d1_client::D1SyncOp {
                    client_op_id: uuid::Uuid::new_v4().to_string(),
                    op_type: "DELETE".to_string(),
                    payload: serde_json::json!({ "id": id }),
                };
                let today = sm2::get_today_date_string();
                match d1_client::sync_delta(
                    &services.http,
                    &sess,
                    &target_lang,
                    config.d1_sync_cursor,
                    &today,
                    &config.sm2_speed,
                    &[op],
                )
                .await
                {
                    Ok(res) => {
                        if let Some(first) = res.results.first() {
                            if first.ok {
                                if res.server_time > 0 {
                                    let mut cfg = services.store.get_config()?;
                                    cfg.d1_sync_cursor = res.server_time;
                                    let _ = services.store.save_config(&cfg);
                                }
                            } else if !is_d1_terminal_error(&first.code) {
                                let payload =
                                    serde_json::json!({ "lang": target_lang, "id": id });
                                let _ = services.store.enqueue_pending_op(
                                    "DELETE_WORD",
                                    &id,
                                    &payload.to_string(),
                                );
                            }
                        }
                    }
                    Err(err) => {
                        if !gas_client::is_terminal_sync_error(&err) {
                            let payload = serde_json::json!({ "lang": target_lang, "id": id });
                            let _ = services.store.enqueue_pending_op(
                                "DELETE_WORD",
                                &id,
                                &payload.to_string(),
                            );
                        }
                    }
                }
            }
        }
    } else if !config.gas_url.trim().is_empty() {
        if let Some(sess) = session {
            if services.store.has_pending_add_for_local_id(&id) {
                let payload = serde_json::json!({ "lang": target_lang, "id": id });
                let _ = services.store.enqueue_pending_op(
                    "DELETE_WORD",
                    &id,
                    &payload.to_string(),
                );
            } else if let Err(err) =
                gas_client::delete_word(&services.http, &config.gas_url, &sess, &target_lang, &id)
                    .await
            {
                if !gas_client::is_terminal_sync_error(&err) {
                    let payload = serde_json::json!({ "lang": target_lang, "id": id });
                    let _ = services.store.enqueue_pending_op(
                        "DELETE_WORD",
                        &id,
                        &payload.to_string(),
                    );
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
    let lang = input.lang.unwrap_or_else(|| config.lang.clone());
    let mut word = services
        .store
        .get_word_by_id(&input.id)?
        .ok_or_else(|| "Word not found.".to_string())?;

    let sm2_result = sm2::calculate_sm2_with_speed(&word, input.quality, &config.sm2_speed);
    word.repetition = sm2_result.repetition;
    word.interval = sm2_result.interval;
    word.ease_factor = sm2_result.ease_factor;
    word.next_review_date = sm2_result.next_review_date.clone();
    word.last_reviewed_at = sm2_result.last_reviewed_at.clone();

    services.store.upsert_word(&lang, &word)?;
    let _ = services.store.log_review(&word.id, &lang, input.quality);
    refresh_tray(&app, &services.store, &lang);
    let _ = app.emit("notewords:words-changed", ());

    let mut synced_to_cloud = false;
    let use_d1 = is_d1_backend(&config);
    if use_d1 {
        if let Some(sess) = services.store.get_auth_session()? {
            if services.store.has_pending_add_for_local_id(&word.id) {
                let payload = serde_json::json!({
                    "lang": lang,
                    "id": word.id,
                    "sm2": sm2_result,
                    "quality": input.quality,
                });
                let _ = services.store.enqueue_pending_op(
                    "UPDATE_REVIEW",
                    &word.id,
                    &payload.to_string(),
                );
            } else {
                let _sync_guard = services.sync_lock.lock().await;
                let today = sm2::get_today_date_string();
                let op = d1_client::D1SyncOp {
                    client_op_id: uuid::Uuid::new_v4().to_string(),
                    op_type: "REVIEW".to_string(),
                    payload: serde_json::json!({
                        "id": word.id,
                        "quality": input.quality,
                        "sm2Mode": config.sm2_speed,
                        "repetition": sm2_result.repetition,
                        "interval": sm2_result.interval,
                        "easeFactor": sm2_result.ease_factor,
                        "nextReviewDate": sm2_result.next_review_date,
                        "lastReviewedAt": sm2_result.last_reviewed_at,
                        "reviewDate": today,
                    }),
                };
                match d1_client::sync_delta(
                    &services.http,
                    &sess,
                    &lang,
                    config.d1_sync_cursor,
                    &today,
                    &config.sm2_speed,
                    &[op],
                )
                .await
                {
                    Ok(res) => {
                        if let Some(first) = res.results.first() {
                            if first.ok {
                                if let Some(ref remote) = first.word {
                                    services.store.upsert_word(&lang, remote)?;
                                    word = remote.clone();
                                }
                                if res.server_time > 0 {
                                    let mut cfg = services.store.get_config()?;
                                    cfg.d1_sync_cursor = res.server_time;
                                    let _ = services.store.save_config(&cfg);
                                }
                                synced_to_cloud = true;
                            } else if !is_d1_terminal_error(&first.code) {
                                let payload = serde_json::json!({
                                    "lang": lang,
                                    "id": word.id,
                                    "sm2": sm2_result,
                                    "quality": input.quality,
                                });
                                let _ = services.store.enqueue_pending_op(
                                    "UPDATE_REVIEW",
                                    &word.id,
                                    &payload.to_string(),
                                );
                            }
                        } else {
                            let payload = serde_json::json!({
                                "lang": lang,
                                "id": word.id,
                                "sm2": sm2_result,
                                "quality": input.quality,
                            });
                            let _ = services.store.enqueue_pending_op(
                                "UPDATE_REVIEW",
                                &word.id,
                                &payload.to_string(),
                            );
                        }
                    }
                    Err(err) => {
                        if !gas_client::is_terminal_sync_error(&err) {
                            let payload = serde_json::json!({
                                "lang": lang,
                                "id": word.id,
                                "sm2": sm2_result,
                                "quality": input.quality,
                            });
                            let _ = services.store.enqueue_pending_op(
                                "UPDATE_REVIEW",
                                &word.id,
                                &payload.to_string(),
                            );
                        }
                    }
                }
            }
        }
    } else if !config.gas_url.trim().is_empty() {
        if let Some(sess) = services.store.get_auth_session()? {
            if services.store.has_pending_add_for_local_id(&word.id) {
                let payload = serde_json::json!({
                    "lang": lang,
                    "id": word.id,
                    "sm2": sm2_result,
                    "quality": input.quality,
                });
                let _ = services.store.enqueue_pending_op(
                    "UPDATE_REVIEW",
                    &word.id,
                    &payload.to_string(),
                );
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
                            let _ = services.store.enqueue_pending_op(
                                "UPDATE_REVIEW",
                                &word.id,
                                &payload.to_string(),
                            );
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
pub async fn review_words_batch(
    app: AppHandle,
    services: State<'_, AppServices>,
    input: ReviewWordsBatchInput,
) -> Result<ReviewWordsBatchOutput, String> {
    let config = services.store.get_config()?;
    let lang = input.lang.unwrap_or_else(|| config.lang.clone());
    let today = sm2::get_today_date_string();

    let mut local_entries: Vec<(Word, crate::models::Sm2Result, i32)> = Vec::new();
    for item in &input.items {
        let Some(mut word) = services.store.get_word_by_id(&item.id)? else {
            continue;
        };
        let sm2_result = sm2::calculate_sm2_with_speed(&word, item.quality, &config.sm2_speed);
        word.repetition = sm2_result.repetition;
        word.interval = sm2_result.interval;
        word.ease_factor = sm2_result.ease_factor;
        word.next_review_date = sm2_result.next_review_date.clone();
        word.last_reviewed_at = sm2_result.last_reviewed_at.clone();

        services.store.upsert_word(&lang, &word)?;
        let _ = services.store.log_review(&word.id, &lang, item.quality);
        local_entries.push((word, sm2_result, item.quality));
    }

    let reviewed_count = local_entries.len();
    refresh_tray(&app, &services.store, &lang);
    let _ = app.emit("notewords:words-changed", ());

    if local_entries.is_empty() {
        return Ok(ReviewWordsBatchOutput {
            reviewed_count: 0,
            synced_to_cloud: true,
            pending_count: 0,
        });
    }

    let use_d1 = is_d1_backend(&config);
    let session = services.store.get_auth_session()?;
    let mut synced_to_cloud = false;
    let mut pending_count = 0usize;

    if (use_d1 || !config.gas_url.trim().is_empty()) && session.is_some() {
        let sess = session.unwrap();
        let mut ready: Vec<(Word, crate::models::Sm2Result, i32)> = Vec::new();
        for (w, sm2_res, q) in local_entries {
            if services.store.has_pending_add_for_local_id(&w.id) {
                let payload = serde_json::json!({
                    "lang": lang,
                    "id": w.id,
                    "sm2": sm2_res,
                    "quality": q,
                });
                let _ = services.store.enqueue_pending_op(
                    "UPDATE_REVIEW",
                    &w.id,
                    &payload.to_string(),
                );
                pending_count += 1;
            } else {
                ready.push((w, sm2_res, q));
            }
        }

        if !ready.is_empty() {
            let _sync_guard = services.sync_lock.lock().await;
            if use_d1 {
                let mut ops: Vec<d1_client::D1SyncOp> = Vec::with_capacity(ready.len());
                let mut by_op_id: HashMap<String, (Word, crate::models::Sm2Result, i32)> =
                    HashMap::new();
                for (w, sm2_res, q) in &ready {
                    let op_id = uuid::Uuid::new_v4().to_string();
                    ops.push(d1_client::D1SyncOp {
                        client_op_id: op_id.clone(),
                        op_type: "REVIEW".to_string(),
                        payload: serde_json::json!({
                            "id": w.id,
                            "quality": q,
                            "sm2Mode": config.sm2_speed,
                            "repetition": sm2_res.repetition,
                            "interval": sm2_res.interval,
                            "easeFactor": sm2_res.ease_factor,
                            "nextReviewDate": sm2_res.next_review_date,
                            "lastReviewedAt": sm2_res.last_reviewed_at,
                            "reviewDate": today,
                        }),
                    });
                    by_op_id.insert(op_id, (w.clone(), sm2_res.clone(), *q));
                }

                match d1_client::sync_delta(
                    &services.http,
                    &sess,
                    &lang,
                    config.d1_sync_cursor,
                    &today,
                    &config.sm2_speed,
                    &ops,
                )
                .await
                {
                    Ok(res) => {
                        let mut handled_op_ids = std::collections::HashSet::new();
                        let mut any_failed = false;
                        for r in &res.results {
                            handled_op_ids.insert(r.client_op_id.clone());
                            if r.ok {
                                if let Some(ref remote) = r.word {
                                    let _ = services.store.upsert_word(&lang, remote);
                                }
                            } else if !is_d1_terminal_error(&r.code) {
                                any_failed = true;
                                if let Some((w, sm2_res, q)) = by_op_id.get(&r.client_op_id) {
                                    let payload = serde_json::json!({
                                        "lang": lang,
                                        "id": w.id,
                                        "sm2": sm2_res,
                                        "quality": q,
                                    });
                                    let _ = services.store.enqueue_pending_op(
                                        "UPDATE_REVIEW",
                                        &w.id,
                                        &payload.to_string(),
                                    );
                                    pending_count += 1;
                                }
                            }
                        }
                        for (op_id, (w, sm2_res, q)) in &by_op_id {
                            if !handled_op_ids.contains(op_id) {
                                any_failed = true;
                                let payload = serde_json::json!({
                                    "lang": lang,
                                    "id": w.id,
                                    "sm2": sm2_res,
                                    "quality": q,
                                });
                                let _ = services.store.enqueue_pending_op(
                                    "UPDATE_REVIEW",
                                    &w.id,
                                    &payload.to_string(),
                                );
                                pending_count += 1;
                            }
                        }
                        if !any_failed {
                            if res.server_time > 0 {
                                let mut cfg = services.store.get_config()?;
                                cfg.d1_sync_cursor = res.server_time;
                                let _ = services.store.save_config(&cfg);
                            }
                            synced_to_cloud = pending_count == 0;
                        }
                    }
                    Err(err) => {
                        logger::log_warn(
                            "D1_SYNC",
                            format!("Batch review failed, queued offline: {err}"),
                        );
                        if !gas_client::is_terminal_sync_error(&err) {
                            for (w, sm2_res, q) in ready {
                                let payload = serde_json::json!({
                                    "lang": lang,
                                    "id": w.id,
                                    "sm2": sm2_res,
                                    "quality": q,
                                });
                                let _ = services.store.enqueue_pending_op(
                                    "UPDATE_REVIEW",
                                    &w.id,
                                    &payload.to_string(),
                                );
                                pending_count += 1;
                            }
                        }
                    }
                }
            } else {
                let mut batch_ops: Vec<gas_client::BatchSyncOp> = Vec::with_capacity(ready.len());
                let mut by_op_id: HashMap<String, (Word, crate::models::Sm2Result, i32)> =
                    HashMap::new();
                for (w, sm2_res, q) in &ready {
                    let op_id = uuid::Uuid::new_v4().to_string();
                    batch_ops.push(gas_client::BatchSyncOp {
                        client_op_id: op_id.clone(),
                        op_type: "REVIEW".to_string(),
                        payload: serde_json::json!({
                            "id": w.id,
                            "repetition": sm2_res.repetition,
                            "interval": sm2_res.interval,
                            "easeFactor": sm2_res.ease_factor,
                            "nextReviewDate": sm2_res.next_review_date,
                            "lastReviewedAt": sm2_res.last_reviewed_at,
                            "quality": q,
                        }),
                    });
                    by_op_id.insert(op_id, (w.clone(), sm2_res.clone(), *q));
                }

                match gas_client::batch_sync(
                    &services.http,
                    &config.gas_url,
                    &sess,
                    &lang,
                    &today,
                    &batch_ops,
                )
                .await
                {
                    Ok(batch_res) => {
                        let mut handled_op_ids = std::collections::HashSet::new();
                        let mut any_failed = false;
                        for r in batch_res.results {
                            handled_op_ids.insert(r.client_op_id.clone());
                            if r.ok {
                                if let Some(ref remote) = r.word {
                                    let _ = services.store.upsert_word(&lang, remote);
                                }
                            } else {
                                let formatted = if !r.code.is_empty() {
                                    format!("[{}] {}", r.code, r.error)
                                } else {
                                    r.error.clone()
                                };
                                if !gas_client::is_terminal_sync_error(&formatted) {
                                    any_failed = true;
                                    if let Some((w, sm2_res, q)) = by_op_id.get(&r.client_op_id) {
                                        let payload = serde_json::json!({
                                            "lang": lang,
                                            "id": w.id,
                                            "sm2": sm2_res,
                                            "quality": q,
                                        });
                                        let _ = services.store.enqueue_pending_op(
                                            "UPDATE_REVIEW",
                                            &w.id,
                                            &payload.to_string(),
                                        );
                                        pending_count += 1;
                                    }
                                }
                            }
                        }
                        for (op_id, (w, sm2_res, q)) in &by_op_id {
                            if !handled_op_ids.contains(op_id) {
                                any_failed = true;
                                let payload = serde_json::json!({
                                    "lang": lang,
                                    "id": w.id,
                                    "sm2": sm2_res,
                                    "quality": q,
                                });
                                let _ = services.store.enqueue_pending_op(
                                    "UPDATE_REVIEW",
                                    &w.id,
                                    &payload.to_string(),
                                );
                                pending_count += 1;
                            }
                        }
                        if !any_failed {
                            synced_to_cloud = pending_count == 0;
                        }
                    }
                    Err(err) if gas_client::is_invalid_action_error(&err) => {
                        let mut any_failed = false;
                        for (w, sm2_res, q) in ready {
                            match gas_client::update_review(
                                &services.http,
                                &config.gas_url,
                                &sess,
                                &lang,
                                &w.id,
                                &sm2_res,
                                q,
                            )
                            .await
                            {
                                Ok(Some(remote)) => {
                                    let _ = services.store.upsert_word(&lang, &remote);
                                }
                                Ok(None) => {}
                                Err(seq_err) => {
                                    if !gas_client::is_terminal_sync_error(&seq_err) {
                                        any_failed = true;
                                        let payload = serde_json::json!({
                                            "lang": lang,
                                            "id": w.id,
                                            "sm2": sm2_res,
                                            "quality": q,
                                        });
                                        let _ = services.store.enqueue_pending_op(
                                            "UPDATE_REVIEW",
                                            &w.id,
                                            &payload.to_string(),
                                        );
                                        pending_count += 1;
                                    }
                                }
                            }
                        }
                        if !any_failed {
                            synced_to_cloud = pending_count == 0;
                        }
                    }
                    Err(err) => {
                        logger::log_warn(
                            "SYNC",
                            format!("GAS batch review failed, queued offline: {err}"),
                        );
                        if !gas_client::is_terminal_sync_error(&err) {
                            for (w, sm2_res, q) in ready {
                                let payload = serde_json::json!({
                                    "lang": lang,
                                    "id": w.id,
                                    "sm2": sm2_res,
                                    "quality": q,
                                });
                                let _ = services.store.enqueue_pending_op(
                                    "UPDATE_REVIEW",
                                    &w.id,
                                    &payload.to_string(),
                                );
                                pending_count += 1;
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(ReviewWordsBatchOutput {
        reviewed_count,
        synced_to_cloud,
        pending_count,
    })
}

#[tauri::command]
pub fn preview_intervals(
    services: State<'_, AppServices>,
    word: Word,
    ui_lang: String,
    speed: Option<String>,
) -> IntervalPreviews {
    let resolved_speed = speed
        .or_else(|| services.store.get_config().ok().map(|c| c.sm2_speed))
        .unwrap_or_else(|| sm2::SM2_SPEED_STANDARD.to_string());
    sm2::preview_next_intervals_with_speed(&word, &ui_lang, &resolved_speed)
}

#[tauri::command]
pub fn get_leeches(
    services: State<'_, AppServices>,
    lang: Option<String>,
) -> Result<Vec<LeechWord>, String> {
    let config = services.store.get_config()?;
    let target_lang = lang.unwrap_or(config.lang);
    services.store.get_leeches(&target_lang)
}

#[tauri::command]
pub fn get_storage_stats(
    services: State<'_, AppServices>,
    lang: Option<String>,
) -> Result<StorageStats, String> {
    let config = services.store.get_config()?;
    let target_lang = lang.unwrap_or(config.lang);
    services.store.get_stats(&target_lang)
}

#[tauri::command]
pub async fn get_word_synonyms_batch(
    services: State<'_, AppServices>,
    words: Vec<String>,
) -> Result<HashMap<String, WordSynonymsEntry>, String> {
    Ok(synonyms::get_word_synonyms_batch(&services.http, &services.store, words).await)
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
pub fn analyze_phonetics_batch(ipas: Vec<String>) -> HashMap<String, PhoneticInfo> {
    let mut map = HashMap::with_capacity(ipas.len());
    for raw in ipas {
        let trimmed = raw.trim();
        if trimmed.is_empty() || map.contains_key(trimmed) {
            continue;
        }
        map.insert(trimmed.to_string(), phonetics::analyze_ipa_stress(trimmed));
    }
    map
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
    rate: Option<f32>,
) -> Result<String, String> {
    let target_lang = lang.unwrap_or_else(|| "English".to_string());
    services
        .speech
        .speak_with_rate(&services.http, &text, &target_lang, rate)
        .await
}

#[tauri::command]
pub async fn speak_context(
    services: State<'_, AppServices>,
    text: String,
    lang: Option<String>,
    rate: Option<f32>,
) -> Result<String, String> {
    let target_lang = lang.unwrap_or_else(|| "English".to_string());
    services
        .speech
        .speak_with_rate(&services.http, &text, &target_lang, rate)
        .await
}

#[tauri::command]
pub fn stop_speaking(services: State<'_, AppServices>) {
    services.speech.stop();
}

pub async fn run_sync_with_d1(
    app: &AppHandle,
    services: &AppServices,
    config: &mut AppConfig,
) -> Result<SyncResult, String> {
    let lang = config.lang.clone();
    let session = services
        .store
        .get_auth_session()?
        .ok_or_else(|| "Please sign in before syncing with Cloudflare D1.".to_string())?;

    let today = sm2::get_today_date_string();
    let pending = services.store.list_pending_ops()?;
    let mut pushed_ops = 0usize;
    let mut d1_ops: Vec<d1_client::D1SyncOp> = Vec::new();
    let mut op_by_id: HashMap<String, &crate::storage::PendingOp> = HashMap::new();

    for op in &pending {
        let parsed: serde_json::Value =
            serde_json::from_str(&op.payload_json).unwrap_or(serde_json::Value::Null);
        let op_lang = parsed.get("lang").and_then(|v| v.as_str()).unwrap_or(&lang);
        if op_lang != lang {
            continue;
        }
        let mapped = match op.op_type.as_str() {
            "ADD_WORD" => serde_json::from_value::<AddWordInput>(
                parsed.get("input").cloned().unwrap_or_default(),
            )
            .ok()
            .map(|input| d1_client::D1SyncOp {
                client_op_id: op.id.to_string(),
                op_type: "ADD".to_string(),
                payload: serde_json::json!({
                    "id": parsed.get("localId").and_then(|v| v.as_str()).unwrap_or(""),
                    "word": input.word.trim(),
                    "meaning": input.meaning.trim(),
                    "context": input.context.trim(),
                    "sourceUrl": input.source_url.trim(),
                    "phonetic": input.phonetic.trim(),
                    "partOfSpeech": input.part_of_speech.trim(),
                }),
            }),
            "EDIT_WORD" => serde_json::from_value::<EditWordInput>(
                parsed.get("input").cloned().unwrap_or_default(),
            )
            .ok()
            .map(|input| {
                let mut p = serde_json::to_value(&input).unwrap_or_default();
                if let Some(obj) = p.as_object_mut() {
                    obj.retain(|_, v| !v.is_null());
                }
                d1_client::D1SyncOp {
                    client_op_id: op.id.to_string(),
                    op_type: "EDIT".to_string(),
                    payload: p,
                }
            }),
            "DELETE_WORD" => parsed
                .get("id")
                .and_then(|v| v.as_str())
                .map(|raw_id| d1_client::D1SyncOp {
                    client_op_id: op.id.to_string(),
                    op_type: "DELETE".to_string(),
                    payload: serde_json::json!({ "id": raw_id }),
                }),
            "UPDATE_REVIEW" => {
                let raw_id = parsed.get("id").and_then(|v| v.as_str()).unwrap_or("");
                let quality = parsed.get("quality").and_then(|v| v.as_i64()).unwrap_or(4);
                serde_json::from_value::<crate::models::Sm2Result>(
                    parsed.get("sm2").cloned().unwrap_or_default(),
                )
                .ok()
                .map(|sm2_res| d1_client::D1SyncOp {
                    client_op_id: op.id.to_string(),
                    op_type: "REVIEW".to_string(),
                    payload: serde_json::json!({
                        "id": raw_id,
                        "quality": quality,
                        "sm2Mode": config.sm2_speed,
                        "repetition": sm2_res.repetition,
                        "interval": sm2_res.interval,
                        "easeFactor": sm2_res.ease_factor,
                        "nextReviewDate": sm2_res.next_review_date,
                        "lastReviewedAt": sm2_res.last_reviewed_at,
                        "reviewDate": today,
                    }),
                })
            }
            _ => None,
        };
        if let Some(d1_op) = mapped {
            op_by_id.insert(d1_op.client_op_id.clone(), op);
            d1_ops.push(d1_op);
        }
    }

    let chunks: Vec<&[d1_client::D1SyncOp]> = if d1_ops.is_empty() {
        vec![&[]]
    } else {
        d1_ops.chunks(d1_client::MAX_D1_BATCH_OPS).collect()
    };

    let mut first_sync_err: Option<String> = None;

    for (idx, chunk) in chunks.iter().enumerate() {
        let is_last = idx + 1 == chunks.len();
        let since_ms = if is_last { config.d1_sync_cursor } else { 0 };
        let res = d1_client::sync_delta(
            &services.http,
            &session,
            &lang,
            since_ms,
            &today,
            &config.sm2_speed,
            chunk,
        )
        .await?;

        for item in res.results {
            let Ok(op_id) = item.client_op_id.parse::<i64>() else {
                continue;
            };
            if item.ok {
                if let (Some(saved), Some(orig)) = (item.word, op_by_id.get(&item.client_op_id)) {
                    if orig.op_type == "ADD_WORD" {
                        if let Ok(parsed) =
                            serde_json::from_str::<serde_json::Value>(&orig.payload_json)
                        {
                            if let Some(lid) = parsed.get("localId").and_then(|v| v.as_str()) {
                                let _ = services.store.replace_local_word(lid, &lang, &saved);
                            }
                        }
                    }
                }
                let _ = services.store.remove_pending_op(op_id);
                pushed_ops += 1;
            } else if is_d1_terminal_error(&item.code) {
                logger::log_warn(
                    "D1_SYNC",
                    format!(
                        "Dropping terminal op {} [{}]: {}",
                        item.client_op_id, item.code, item.error
                    ),
                );
                let _ = services.store.remove_pending_op(op_id);
            } else {
                logger::log_warn(
                    "D1_SYNC",
                    format!("Op {} failed [{}]: {}", item.client_op_id, item.code, item.error),
                );
                if first_sync_err.is_none() {
                    first_sync_err = Some(if !item.code.is_empty() {
                        format!("[{}] {}", item.code, item.error)
                    } else {
                        item.error.clone()
                    });
                }
            }
        }

        if is_last {
            // Never overwrite local SQLite with cloud state while a pending op failed to push.
            if let Some(err) = first_sync_err {
                return Err(match config.ui_lang.as_str() {
                    "vi" => format!("Vẫn còn thay đổi chưa gửi được lên D1 ({err}). Hãy thử đồng bộ lại."),
                    _ => format!("Local changes are still pending for D1 ({err}). Please retry sync."),
                });
            }
            if res.full_sync {
                services.store.merge_words_for_lang(&lang, &res.upserted)?;
            } else {
                services
                    .store
                    .apply_delta_for_lang(&lang, &res.upserted, &res.deleted_ids)?;
            }
            if res.server_time > 0 {
                config.d1_sync_cursor = res.server_time;
            }
        }
    }

    let now = Utc::now().timestamp();
    config.last_synced_at = now;
    services.store.save_config(config)?;

    let merged_words = services.store.list_words(&lang, false, None)?;
    let due_count = merged_words
        .iter()
        .filter(|w| sm2::is_word_due_on(w, &today))
        .count();
    tray::update_tray_due_badge(app, due_count);

    Ok(SyncResult {
        words: merged_words,
        due_count,
        synced_at: now,
        pushed_ops,
        source: "d1".to_string(),
    })
}

pub async fn run_sync_with_cloud(
    app: &AppHandle,
    services: &AppServices,
) -> Result<SyncResult, String> {
    let _sync_guard = services.sync_lock.lock().await;

    let mut config = services.store.get_config()?;
    let (lang_changed, _) =
        pull_cloud_profile_into_state(&services.store, &services.http, &mut config, None).await;
    if lang_changed {
        refresh_tray(app, &services.store, &config.lang);
    }
    let lang = config.lang.clone();

    if config.sync_backend.eq_ignore_ascii_case("d1") {
        return run_sync_with_d1(app, services, &mut config).await;
    }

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
    // Prefer BATCH_SYNC when >1 independent ops exist for the current lang, gracefully falling back
    // to sequential legacy actions if the GAS backend returns INVALID_ACTION.
    let pending = services.store.list_pending_ops()?;
    let mut pushed_ops = 0usize;
    let mut remapped_ids: HashMap<String, String> = HashMap::new();
    let mut first_sync_err: Option<String> = None;
    let today_for_sync = sm2::get_today_date_string();

    let mut handled_via_batch = false;
    if pending.len() > 1 && pending.len() <= 100 {
        let mut batch_ops: Vec<gas_client::BatchSyncOp> = Vec::with_capacity(pending.len());
        let mut local_add_ids: std::collections::HashSet<String> = std::collections::HashSet::new();
        let mut can_batch = true;

        for op in &pending {
            let parsed: serde_json::Value =
                serde_json::from_str(&op.payload_json).unwrap_or(serde_json::Value::Null);
            let op_lang = parsed.get("lang").and_then(|v| v.as_str()).unwrap_or(&lang);
            if op_lang != lang {
                can_batch = false;
                break;
            }
            match op.op_type.as_str() {
                "ADD_WORD" => {
                    if let Some(lid) = parsed.get("localId").and_then(|v| v.as_str()) {
                        local_add_ids.insert(lid.to_string());
                    }
                    if let Ok(input) = serde_json::from_value::<AddWordInput>(
                        parsed.get("input").cloned().unwrap_or_default(),
                    ) {
                        batch_ops.push(gas_client::BatchSyncOp {
                            client_op_id: op.id.to_string(),
                            op_type: "ADD".to_string(),
                            payload: serde_json::json!({
                                "word": input.word.trim(),
                                "meaning": input.meaning.trim(),
                                "context": input.context.trim(),
                                "sourceUrl": input.source_url.trim(),
                                "phonetic": input.phonetic.trim(),
                                "partOfSpeech": input.part_of_speech.trim(),
                            }),
                        });
                    }
                }
                "EDIT_WORD" => {
                    if let Ok(input) = serde_json::from_value::<EditWordInput>(
                        parsed.get("input").cloned().unwrap_or_default(),
                    ) {
                        if local_add_ids.contains(&input.id) {
                            can_batch = false;
                            break;
                        }
                        let mut p = serde_json::to_value(&input).unwrap_or_default();
                        if let Some(obj) = p.as_object_mut() {
                            obj.retain(|_, v| !v.is_null());
                        }
                        batch_ops.push(gas_client::BatchSyncOp {
                            client_op_id: op.id.to_string(),
                            op_type: "EDIT".to_string(),
                            payload: p,
                        });
                    }
                }
                "DELETE_WORD" => {
                    if let Some(raw_id) = parsed.get("id").and_then(|v| v.as_str()) {
                        if local_add_ids.contains(raw_id) {
                            can_batch = false;
                            break;
                        }
                        batch_ops.push(gas_client::BatchSyncOp {
                            client_op_id: op.id.to_string(),
                            op_type: "DELETE".to_string(),
                            payload: serde_json::json!({ "id": raw_id }),
                        });
                    }
                }
                "UPDATE_REVIEW" => {
                    let raw_id = parsed.get("id").and_then(|v| v.as_str()).unwrap_or("");
                    if local_add_ids.contains(raw_id) {
                        can_batch = false;
                        break;
                    }
                    let quality = parsed.get("quality").and_then(|v| v.as_i64()).unwrap_or(4);
                    if let Ok(sm2_res) = serde_json::from_value::<crate::models::Sm2Result>(
                        parsed.get("sm2").cloned().unwrap_or_default(),
                    ) {
                        batch_ops.push(gas_client::BatchSyncOp {
                            client_op_id: op.id.to_string(),
                            op_type: "REVIEW".to_string(),
                            payload: serde_json::json!({
                                "id": raw_id,
                                "repetition": sm2_res.repetition,
                                "interval": sm2_res.interval,
                                "easeFactor": sm2_res.ease_factor,
                                "nextReviewDate": sm2_res.next_review_date,
                                "lastReviewedAt": sm2_res.last_reviewed_at,
                                "quality": quality,
                            }),
                        });
                    }
                }
                _ => {}
            }
        }

        if can_batch && !batch_ops.is_empty() {
            match gas_client::batch_sync(
                &services.http,
                &config.gas_url,
                &session,
                &lang,
                &today_for_sync,
                &batch_ops,
            )
            .await
            {
                Ok(batch_res) => {
                    handled_via_batch = true;
                    let op_by_id: HashMap<String, &crate::storage::PendingOp> =
                        pending.iter().map(|op| (op.id.to_string(), op)).collect();
                    for item in batch_res.results {
                        let Ok(op_id) = item.client_op_id.parse::<i64>() else {
                            continue;
                        };
                        if item.ok {
                            if let (Some(saved), Some(orig)) =
                                (item.word, op_by_id.get(&item.client_op_id))
                            {
                                if orig.op_type == "ADD_WORD" {
                                    if let Ok(parsed) =
                                        serde_json::from_str::<serde_json::Value>(&orig.payload_json)
                                    {
                                        if let Some(lid) =
                                            parsed.get("localId").and_then(|v| v.as_str())
                                        {
                                            let _ = services
                                                .store
                                                .replace_local_word(lid, &lang, &saved);
                                        }
                                    }
                                }
                            }
                            let _ = services.store.remove_pending_op(op_id);
                            pushed_ops += 1;
                        } else {
                            let formatted_err = if !item.code.is_empty() {
                                format!("[{}] {}", item.code, item.error)
                            } else {
                                item.error.clone()
                            };
                            if gas_client::is_terminal_sync_error(&formatted_err) {
                                let _ = services.store.remove_pending_op(op_id);
                            } else if first_sync_err.is_none() {
                                first_sync_err = Some(formatted_err);
                            }
                        }
                    }
                }
                Err(err) if gas_client::is_invalid_action_error(&err) => {
                    // Legacy GAS backend — fall back to sequential flush below
                }
                Err(err) => {
                    logger::log_warn("SYNC", format!("BATCH_SYNC failed, falling back: {err}"));
                }
            }
        }
    }

    if !handled_via_batch {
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
                                    remapped_ids.insert(local_id.to_string(), saved.id.clone());
                                }
                                let _ =
                                    services.store.replace_local_word(local_id, &op_lang, &saved);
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
    }

    // Never pull/merge while an earlier pending op failed to push.
    if let Some(err) = first_sync_err {
        return Err(match config.ui_lang.as_str() {
            "vi" => format!("Vẫn còn thay đổi chưa gửi được ({err}). Hãy thử đồng bộ lại."),
            _ => format!("Local changes are still pending ({err}). Please retry sync."),
        });
    }

    // 2. Pull changes from Google Sheets — prefer incremental SYNC_DELTA with graceful fallback to GET_WORDS.
    let mut used_delta = false;
    match gas_client::sync_delta(
        &services.http,
        &config.gas_url,
        &session,
        &lang,
        &config.last_sync_server_time,
        &today_for_sync,
    )
    .await
    {
        Ok(delta) => {
            if delta.full_sync {
                services.store.merge_words_for_lang(&lang, &delta.upserted)?;
            } else {
                services
                    .store
                    .apply_delta_for_lang(&lang, &delta.upserted, &delta.deleted_ids)?;
            }
            if !delta.server_time.is_empty() {
                config.last_sync_server_time = delta.server_time;
            }
            used_delta = true;
        }
        Err(err) if gas_client::is_invalid_action_error(&err) => {
            // Legacy GAS backend — fall back to full GET_WORDS below
        }
        Err(err) => {
            logger::log_warn("SYNC", format!("SYNC_DELTA failed, falling back to GET_WORDS: {err}"));
        }
    }

    if !used_delta {
        let remote_words =
            gas_client::get_words(&services.http, &config.gas_url, &session, &lang).await?;
        services.store.merge_words_for_lang(&lang, &remote_words)?;
    }

    let now = Utc::now().timestamp();
    config.last_synced_at = now;
    services.store.save_config(&config)?;

    let merged_words = services.store.list_words(&lang, false, None)?;
    let today = sm2::get_today_date_string();
    let due_count = merged_words
        .iter()
        .filter(|w| sm2::is_word_due_on(w, &today))
        .count();
    tray::update_tray_due_badge(app, due_count);

    Ok(SyncResult {
        words: merged_words,
        due_count,
        synced_at: now,
        pushed_ops,
        source: "cloud".to_string(),
    })
}

#[tauri::command]
pub async fn sync_with_cloud(
    app: AppHandle,
    services: State<'_, AppServices>,
) -> Result<SyncResult, String> {
    run_sync_with_cloud(&app, services.inner()).await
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
                if p.sync_backend == "d1" || p.sync_backend == "gas" {
                    config.sync_backend = p.sync_backend;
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
            if p.sync_backend == "d1" || p.sync_backend == "gas" {
                config.sync_backend = p.sync_backend.clone();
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
                &config.sync_backend,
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
    let bearer = pick_profile_bearer(&session);
    if !bearer.is_empty() {
        if let Some(synced) = oauth::save_cloud_profile(
            &services.http,
            &bearer,
            &clean_url,
            &config.lang,
            &config.ui_lang,
            &config.sync_backend,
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
    push_cloud_profile(
        &services.store,
        &services.http,
        &config,
        profile_api_url.as_deref(),
    )
    .await;
    Ok(())
}

#[tauri::command]
pub async fn renew_session_if_needed(
    app: AppHandle,
    services: State<'_, AppServices>,
) -> Result<AppStateSnapshot, String> {
    let mut config = services.store.get_config()?;
    let (lang_changed, mut auth_session) =
        pull_cloud_profile_into_state(&services.store, &services.http, &mut config, None).await;
    if auth_session.is_none() {
        auth_session = services.store.get_auth_session()?;
    }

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

    if lang_changed {
        refresh_tray(&app, &services.store, &config.lang);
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

#[tauri::command]
pub fn hide_window(app: AppHandle, label: String) {
    tray::hide_window(&app, &label);
}

#[tauri::command]
pub fn open_main_window(app: AppHandle) {
    tray::hide_window(&app, tray::QUICK_CAPTURE_LABEL);
    tray::hide_window(&app, tray::MINI_REVIEW_LABEL);
    tray::focus_main_window(&app);
}

#[tauri::command]
pub fn open_quick_capture(app: AppHandle, services: State<'_, AppServices>) {
    let scanner_enabled = services
        .store
        .get_config()
        .ok()
        .map(|c| c.scanner_enabled)
        .unwrap_or(true);
    let captured = scanner::read_selection_with_clipboard_fallback(scanner_enabled);
    let payload = match captured {
        Some(sel) => serde_json::json!({
            "word": sel.word,
            "context": sel.context,
            "source": "clipboard",
        }),
        None => serde_json::json!({
            "word": "",
            "context": "",
            "source": "",
        }),
    };
    tray::show_quick_capture_window(&app, payload);
}

#[tauri::command]
pub fn open_mini_review(app: AppHandle) {
    tray::show_mini_review_window(&app);
}

#[tauri::command]
pub fn update_quick_capture_shortcut(
    app: AppHandle,
    services: State<'_, AppServices>,
    shortcut: String,
) -> Result<AppStateSnapshot, String> {
    let mut config = services.store.get_config()?;
    let previous = config.quick_capture_shortcut.clone();

    match crate::register_quick_capture_shortcut(&app, &shortcut) {
        Ok(normalized) => {
            config.quick_capture_shortcut = normalized;
            config.launch_at_login = system::is_launch_at_login_enabled();
            services.store.save_config(&config)?;
            let auth_session = services.store.get_auth_session()?;
            let stats = services.store.get_stats(&config.lang)?;
            Ok(AppStateSnapshot {
                config,
                auth_session,
                stats,
            })
        }
        Err(err) => {
            // Restore previous working shortcut if the new one failed to register
            if !previous.trim().is_empty() {
                let _ = crate::register_quick_capture_shortcut(&app, &previous);
            }
            Err(err)
        }
    }
}

#[tauri::command]
pub fn set_launch_at_login(
    services: State<'_, AppServices>,
    enabled: bool,
) -> Result<AppStateSnapshot, String> {
    let actual = system::set_launch_at_login(enabled)?;
    let mut config = services.store.get_config()?;
    config.launch_at_login = actual;
    services.store.save_config(&config)?;
    let auth_session = services.store.get_auth_session()?;
    let stats = services.store.get_stats(&config.lang)?;
    Ok(AppStateSnapshot {
        config,
        auth_session,
        stats,
    })
}

#[tauri::command]
pub fn send_test_notification(services: State<'_, AppServices>) -> Result<(), String> {
    let config = services.store.get_config()?;
    let due_count = services.store.get_due_count(&config.lang).unwrap_or(0);
    if due_count > 0 {
        system::send_due_reminder_notification(&config.ui_lang, due_count)
    } else if config.ui_lang == "en" {
        system::send_native_notification(
            "NoteWords",
            "Notifications Enabled",
            "You're all caught up! Daily reminders will appear here when words are due.",
        )
    } else {
        system::send_native_notification(
            "NoteWords",
            "Đã bật thông báo",
            "Hôm nay bạn đã ôn hết từ! Thông báo nhắc ôn hàng ngày sẽ hiển thị tại đây.",
        )
    }
}

#[tauri::command]
pub fn get_review_analytics(
    services: State<'_, AppServices>,
    lang: Option<String>,
    days: Option<usize>,
) -> Result<ReviewAnalytics, String> {
    let config = services.store.get_config()?;
    let target_lang = lang.unwrap_or(config.lang);
    services
        .store
        .get_review_analytics(&target_lang, days.unwrap_or(90))
}

fn csv_escape(field: &str) -> String {
    if field.contains(',') || field.contains('"') || field.contains('\n') || field.contains('\r') {
        format!("\"{}\"", field.replace('"', "\"\""))
    } else {
        field.to_string()
    }
}

fn parse_csv_line(line: &str) -> Vec<String> {
    let mut fields = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut chars = line.chars().peekable();
    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    current.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                current.push(ch);
            }
        } else if ch == '"' {
            in_quotes = true;
        } else if ch == ',' {
            fields.push(current.trim().to_string());
            current.clear();
        } else {
            current.push(ch);
        }
    }
    fields.push(current.trim().to_string());
    fields
}

#[tauri::command]
pub fn export_words_data(
    services: State<'_, AppServices>,
    format: String,
    lang: Option<String>,
) -> Result<String, String> {
    let config = services.store.get_config()?;
    let target_lang = lang.unwrap_or(config.lang);
    let words = services.store.list_words(&target_lang, false, None)?;

    match format.trim().to_lowercase().as_str() {
        "json" => serde_json::to_string_pretty(&words)
            .map_err(|e| format!("Failed to serialize JSON export: {e}")),
        "csv" => {
            let mut out = String::from("word,meaning,phonetic,partOfSpeech,context,nextReviewDate\n");
            for w in words {
                out.push_str(&format!(
                    "{},{},{},{},{},{}\n",
                    csv_escape(&w.word),
                    csv_escape(&w.meaning),
                    csv_escape(&w.phonetic),
                    csv_escape(&w.part_of_speech),
                    csv_escape(&w.context),
                    csv_escape(&w.next_review_date),
                ));
            }
            Ok(out)
        }
        "anki" | "tsv" => {
            let mut out = String::new();
            for w in words {
                let clean = |s: &str| s.replace(['\t', '\r', '\n'], " ");
                out.push_str(&format!(
                    "{}\t{}\t{}\t{}\t{}\n",
                    clean(&w.word),
                    clean(&w.meaning),
                    clean(&w.phonetic),
                    clean(&w.context),
                    clean(&w.part_of_speech),
                ));
            }
            Ok(out)
        }
        other => Err(format!("Unsupported export format: {other}")),
    }
}

#[tauri::command]
pub fn import_words_data(
    app: AppHandle,
    services: State<'_, AppServices>,
    format: String,
    content: String,
    lang: Option<String>,
) -> Result<ImportResult, String> {
    let config = services.store.get_config()?;
    let target_lang = lang.unwrap_or_else(|| config.lang.clone());
    let session = services.store.get_auth_session()?;
    let use_d1 = is_d1_backend(&config);
    let has_cloud = (use_d1 || !config.gas_url.trim().is_empty()) && session.is_some();
    let owner_email = session.as_ref().map(|s| s.email.clone()).unwrap_or_default();

    let mut parsed_items: Vec<AddWordInput> = Vec::new();
    match format.trim().to_lowercase().as_str() {
        "json" => {
            let arr: Vec<serde_json::Value> = serde_json::from_str(&content)
                .map_err(|e| format!("Invalid JSON import file: {e}"))?;
            for item in arr {
                let word = item
                    .get("word")
                    .and_then(|v| v.as_str())
                    .map(clean_word_text)
                    .unwrap_or_default();
                if word.is_empty() {
                    continue;
                }
                parsed_items.push(AddWordInput {
                    word,
                    meaning: item.get("meaning").and_then(|v| v.as_str()).unwrap_or("").trim().to_string(),
                    context: item.get("context").and_then(|v| v.as_str()).unwrap_or("").trim().to_string(),
                    source_url: "import".to_string(),
                    phonetic: item.get("phonetic").and_then(|v| v.as_str()).unwrap_or("").trim().to_string(),
                    part_of_speech: item.get("partOfSpeech").and_then(|v| v.as_str()).unwrap_or("").trim().to_string(),
                    lang: Some(target_lang.clone()),
                });
            }
        }
        "csv" => {
            for (idx, line) in content.lines().enumerate() {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let cols = parse_csv_line(trimmed);
                if idx == 0 && cols.first().map(|s| s.eq_ignore_ascii_case("word")).unwrap_or(false) {
                    continue;
                }
                let word = cols.first().map(|s| clean_word_text(s)).unwrap_or_default();
                if word.is_empty() {
                    continue;
                }
                parsed_items.push(AddWordInput {
                    word,
                    meaning: cols.get(1).cloned().unwrap_or_default(),
                    phonetic: cols.get(2).cloned().unwrap_or_default(),
                    part_of_speech: cols.get(3).cloned().unwrap_or_default(),
                    context: cols.get(4).cloned().unwrap_or_default(),
                    source_url: "import".to_string(),
                    lang: Some(target_lang.clone()),
                });
            }
        }
        "anki" | "tsv" => {
            for (idx, line) in content.lines().enumerate() {
                let trimmed = line.trim();
                if trimmed.is_empty() || trimmed.starts_with('#') {
                    continue;
                }
                let cols: Vec<&str> = line.split('\t').collect();
                if idx == 0 && cols.first().map(|s| s.trim().eq_ignore_ascii_case("word")).unwrap_or(false) {
                    continue;
                }
                let word = cols.first().map(|s| clean_word_text(s)).unwrap_or_default();
                if word.is_empty() {
                    continue;
                }
                parsed_items.push(AddWordInput {
                    word,
                    meaning: cols.get(1).map(|s| s.trim().to_string()).unwrap_or_default(),
                    phonetic: cols.get(2).map(|s| s.trim().to_string()).unwrap_or_default(),
                    context: cols.get(3).map(|s| s.trim().to_string()).unwrap_or_default(),
                    part_of_speech: cols.get(4).map(|s| s.trim().to_string()).unwrap_or_default(),
                    source_url: "import".to_string(),
                    lang: Some(target_lang.clone()),
                });
            }
        }
        other => return Err(format!("Unsupported import format: {other}")),
    }

    let total_parsed = parsed_items.len();
    let mut imported_count = 0usize;
    let mut skipped_count = 0usize;
    let today = sm2::get_today_date_string();

    for input in parsed_items {
        if services
            .store
            .find_word_by_text(&target_lang, &input.word)?
            .is_some()
        {
            skipped_count += 1;
            continue;
        }
        let local_id = uuid::Uuid::new_v4().to_string();
        let word = Word {
            id: local_id.clone(),
            word: input.word.clone(),
            meaning: input.meaning.clone(),
            context: input.context.clone(),
            source_url: "import".to_string(),
            created_at: Utc::now().to_rfc3339(),
            repetition: 0,
            interval: 0,
            ease_factor: 2.5,
            next_review_date: today.clone(),
            last_reviewed_at: String::new(),
            phonetic: input.phonetic.clone(),
            owner_email: owner_email.clone(),
            part_of_speech: input.part_of_speech.clone(),
        };
        services.store.upsert_word(&target_lang, &word)?;
        if has_cloud {
            let payload = serde_json::json!({
                "lang": target_lang,
                "localId": local_id,
                "input": input,
            });
            let _ = services
                .store
                .enqueue_pending_op("ADD_WORD", &local_id, &payload.to_string());
        }
        imported_count += 1;
    }

    if imported_count > 0 {
        refresh_tray(&app, &services.store, &target_lang);
        let _ = app.emit("notewords:words-changed", ());
    }

    Ok(ImportResult {
        imported_count,
        skipped_count,
        total_parsed,
    })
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

    #[test]
    fn detects_d1_backend_and_terminal_errors() {
        let mut cfg = AppConfig::default();
        cfg.sync_backend = "d1".to_string();
        assert!(is_d1_backend(&cfg));
        cfg.sync_backend = " D1 ".to_string();
        assert!(is_d1_backend(&cfg));
        cfg.sync_backend = "gas".to_string();
        assert!(!is_d1_backend(&cfg));

        assert!(is_d1_terminal_error("NOT_FOUND"));
        assert!(is_d1_terminal_error("bad_request"));
        assert!(is_d1_terminal_error("CONFLICT"));
        assert!(is_d1_terminal_error("DUPLICATE_WORD"));
        assert!(!is_d1_terminal_error("LOCK_TIMEOUT"));
        assert!(!is_d1_terminal_error("INTERNAL_ERROR"));
        assert!(!is_d1_terminal_error(""));
    }
}
