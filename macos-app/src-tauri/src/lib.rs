mod commands;
mod d1_client;
mod gas_client;
mod keychain;
mod logger;
mod models;
mod oauth;
mod phonetics;
mod scanner;
mod services;
mod sm2;
mod speech;
mod storage;
mod synonyms;
mod system;
mod tray;
mod word_fill;

use std::sync::Arc;
use std::time::{Duration, Instant};

use chrono::{Local, Utc};
use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::commands::AppServices;
use crate::speech::SpeechPlayer;
use crate::storage::LocalStore;

const PERIODIC_SYNC_INTERVAL_SECS: i64 = 15 * 60;
const MAX_RETRY_BACKOFF_SECS: u64 = 15 * 60;

pub fn register_quick_capture_shortcut(
    app: &AppHandle,
    raw_shortcut: &str,
) -> Result<String, String> {
    let trimmed = raw_shortcut.trim();
    if trimmed.is_empty() {
        return Err("Shortcut cannot be empty.".to_string());
    }
    let parsed: Shortcut = trimmed
        .parse()
        .map_err(|e| format!("Invalid shortcut '{trimmed}': {e}"))?;
    if parsed.mods.is_empty() {
        return Err("Global shortcut must include at least one modifier (⌘, ⌥, ⌃, or ⇧).".to_string());
    }

    let gs = app.global_shortcut();
    let _ = gs.unregister_all();

    let handle = app.clone();
    gs.on_shortcut(parsed, move |_app, _shortcut, event| {
        if event.state == ShortcutState::Pressed {
            let scanner_enabled = handle
                .state::<AppServices>()
                .store
                .get_config()
                .ok()
                .map(|cfg| cfg.scanner_enabled)
                .unwrap_or(true);

            let (word, context, source) = if scanner_enabled {
                if let Some(sel) = scanner::read_focused_selection() {
                    (sel.word, sel.context, "selection")
                } else if let Some(clip) = scanner::read_clipboard_word() {
                    (clip.word, clip.context, "clipboard")
                } else {
                    (String::new(), String::new(), "")
                }
            } else if let Some(clip) = scanner::read_clipboard_word() {
                (clip.word, clip.context, "clipboard")
            } else {
                (String::new(), String::new(), "")
            };

            tray::show_quick_capture_window(
                &handle,
                serde_json::json!({
                    "word": word,
                    "context": context,
                    "source": source,
                }),
            );
        }
    })
    .map_err(|e| format!("Failed to register global shortcut '{trimmed}': {e}"))?;

    Ok(trimmed.to_string())
}

fn spawn_background_scheduler(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_secs(60));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        // Skip immediate first tick so frontend startup sync runs first.
        ticker.tick().await;

        let mut last_date = sm2::get_today_date_string();
        let mut consecutive_failures: u32 = 0;
        let mut next_retry_at = Instant::now();

        loop {
            ticker.tick().await;

            let services = app.state::<AppServices>();
            let cfg = match services.store.get_config() {
                Ok(c) => c,
                Err(_) => continue,
            };

            // 1. Midnight / day-rollover tray badge & UI refresh
            let today = sm2::get_today_date_string();
            if today != last_date {
                last_date = today.clone();
                commands::refresh_tray(&app, &services.store, &cfg.lang);
                let _ = app.emit("notewords:words-changed", ());
            }

            // 1b. Daily native macOS reminder notification when words are due
            if cfg.daily_reminder_enabled && cfg.last_reminder_date != today {
                let now_hhmm = Local::now().format("%H:%M").to_string();
                if system::is_reminder_due_now(&cfg.daily_reminder_time, &now_hhmm) {
                    let due_count = services.store.get_due_count(&cfg.lang).unwrap_or(0);
                    if due_count > 0 {
                        if let Err(err) =
                            system::send_due_reminder_notification(&cfg.ui_lang, due_count)
                        {
                            eprintln!("[NoteWords] Daily reminder notification failed: {err}");
                        }
                    }
                    let mut updated_cfg = cfg.clone();
                    updated_cfg.last_reminder_date = today.clone();
                    let _ = services.store.save_config(&updated_cfg);
                }
            }

            if cfg.gas_url.trim().is_empty() && !cfg.sync_backend.eq_ignore_ascii_case("d1") {
                continue;
            }
            let has_session = services
                .store
                .get_auth_session()
                .ok()
                .flatten()
                .is_some();
            if !has_session {
                continue;
            }

            let pending_count = services.store.get_pending_ops_count().unwrap_or(0);
            let now_instant = Instant::now();

            // 2. Auto-retry queued offline ops with exponential backoff
            if pending_count > 0 {
                if now_instant < next_retry_at {
                    continue;
                }
                match commands::run_sync_with_cloud(&app, services.inner()).await {
                    Ok(_) => {
                        consecutive_failures = 0;
                        next_retry_at = Instant::now();
                        let _ = app.emit("notewords:words-changed", ());
                    }
                    Err(err) => {
                        consecutive_failures = consecutive_failures.saturating_add(1);
                        let exp_secs = 60u64.saturating_mul(1u64 << consecutive_failures.min(4));
                        let backoff_secs = exp_secs.min(MAX_RETRY_BACKOFF_SECS);
                        next_retry_at = Instant::now() + Duration::from_secs(backoff_secs);
                        logger::log_warn(
                            "SYNC",
                            format!("Background pending-ops retry failed (next in {backoff_secs}s): {err}"),
                        );
                    }
                }
                continue;
            }

            consecutive_failures = 0;

            // 3. Periodic cloud sync (every 15 minutes)
            let now_ts = Utc::now().timestamp();
            if now_ts - cfg.last_synced_at >= PERIODIC_SYNC_INTERVAL_SECS {
                match commands::run_sync_with_cloud(&app, services.inner()).await {
                    Ok(_) => {
                        let _ = app.emit("notewords:words-changed", ());
                    }
                    Err(err) => {
                        logger::log_warn("SYNC", format!("Periodic background sync failed: {err}"));
                    }
                }
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .expect("failed to resolve macOS Application Support directory");
            let db_path = data_dir.join("notewords.db");

            let store = Arc::new(
                LocalStore::open(db_path).expect("failed to initialize local SQLite database"),
            );
            let http = reqwest::Client::builder()
                .timeout(Duration::from_secs(18))
                .build()
                .expect("failed to initialize HTTP client");
            let speech = Arc::new(SpeechPlayer::new());

            let initial_cfg = store.get_config().unwrap_or_default();
            let initial_due = store.get_due_count(&initial_cfg.lang).unwrap_or(0);

            app.manage(AppServices {
                store,
                http,
                speech,
                sync_lock: Arc::new(tokio::sync::Mutex::new(())),
            });

            if let Err(err) = tray::setup_tray(app.handle(), initial_due) {
                eprintln!("[NoteWords] Tray initialization warning: {err}");
            }

            services::register(app.handle());
            spawn_background_scheduler(app.handle().clone());

            // Register global macOS hotkey (customizable, default CmdOrCtrl+Shift+N) to open Spotlight-style Quick Capture Panel
            let shortcut_to_bind = if initial_cfg.quick_capture_shortcut.trim().is_empty() {
                models::default_quick_capture_shortcut()
            } else {
                initial_cfg.quick_capture_shortcut.clone()
            };
            if let Err(err) = register_quick_capture_shortcut(app.handle(), &shortcut_to_bind) {
                eprintln!("[NoteWords] Global shortcut {shortcut_to_bind} unavailable: {err}");
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            let label = window.label();
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    if label == "main"
                        || label == tray::QUICK_CAPTURE_LABEL
                        || label == tray::MINI_REVIEW_LABEL
                    {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                }
                WindowEvent::Focused(false) => {
                    if label == tray::QUICK_CAPTURE_LABEL || label == tray::MINI_REVIEW_LABEL {
                        let _ = window.hide();
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_app_state,
            commands::save_config,
            commands::list_words,
            commands::add_word,
            commands::edit_word,
            commands::delete_word,
            commands::review_word,
            commands::review_words_batch,
            commands::preview_intervals,
            commands::get_leeches,
            commands::get_storage_stats,
            commands::get_word_synonyms_batch,
            commands::pick_blanks,
            commands::check_fill,
            commands::check_full_word,
            commands::analyze_phonetic,
            commands::analyze_phonetics_batch,
            commands::lookup_phonetic,
            commands::speak_word,
            commands::speak_context,
            commands::stop_speaking,
            commands::sync_with_cloud,
            commands::test_gas_connection,
            commands::sign_in_with_token,
            commands::sign_in_with_google_oauth,
            commands::complete_gas_setup,
            commands::sync_profile_to_cloud,
            commands::renew_session_if_needed,
            commands::sign_out,
            commands::backfill_pos,
            commands::reveal_data_folder,
            commands::open_external_url,
            commands::get_scanner_status,
            commands::set_scanner_enabled,
            commands::request_accessibility_permission,
            commands::hide_window,
            commands::open_main_window,
            commands::open_quick_capture,
            commands::open_mini_review,
            commands::update_quick_capture_shortcut,
            commands::set_launch_at_login,
            commands::send_test_notification,
            commands::get_review_analytics,
            commands::export_words_data,
            commands::import_words_data,
        ])
        .build(tauri::generate_context!())
        .expect("error while building NoteWords macOS application")
        .run(|app_handle, event| {
            #[cfg(target_os = "macos")]
            match event {
                tauri::RunEvent::Reopen {
                    has_visible_windows,
                    ..
                } => {
                    if !has_visible_windows {
                        tray::focus_main_window(app_handle);
                    }
                }
                tauri::RunEvent::Opened { urls } => {
                    for url in urls {
                        handle_deep_link_url(app_handle, url.as_str());
                    }
                }
                _ => {}
            }
        });
}

#[derive(Debug, PartialEq, Eq)]
enum DeepLinkAction {
    Add {
        word: String,
        context: String,
        meaning: String,
    },
    Review,
    Open,
}

fn parse_deep_link(raw_url: &str) -> Option<DeepLinkAction> {
    let parsed = url::Url::parse(raw_url.trim()).ok()?;
    if !parsed.scheme().eq_ignore_ascii_case("notewords") {
        return None;
    }
    let host = parsed.host_str().unwrap_or("").to_lowercase();
    match host.as_str() {
        "add" => {
            let mut word = String::new();
            let mut context = String::new();
            let mut meaning = String::new();
            for (k, v) in parsed.query_pairs() {
                match k.as_ref() {
                    "word" | "w" => word = v.trim().to_string(),
                    "context" | "ctx" => context = v.trim().to_string(),
                    "meaning" | "m" => meaning = v.trim().to_string(),
                    _ => {}
                }
            }
            Some(DeepLinkAction::Add {
                word,
                context,
                meaning,
            })
        }
        "review" | "mini-review" => Some(DeepLinkAction::Review),
        _ => Some(DeepLinkAction::Open),
    }
}

#[cfg(target_os = "macos")]
fn handle_deep_link_url(app: &AppHandle, raw_url: &str) {
    let Some(action) = parse_deep_link(raw_url) else {
        return;
    };
    match action {
        DeepLinkAction::Add {
            word,
            context,
            meaning,
        } => {
            tray::show_quick_capture_window(
                app,
                serde_json::json!({
                    "word": word,
                    "context": context,
                    "meaning": meaning,
                    "source": "url",
                }),
            );
        }
        DeepLinkAction::Review => {
            tray::show_mini_review_window(app);
        }
        DeepLinkAction::Open => {
            tray::focus_main_window(app);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_notewords_deep_links() {
        assert_eq!(
            parse_deep_link("notewords://add?word=ephemeral&context=Life%20is%20ephemeral"),
            Some(DeepLinkAction::Add {
                word: "ephemeral".into(),
                context: "Life is ephemeral".into(),
                meaning: String::new(),
            })
        );
        assert_eq!(
            parse_deep_link("notewords://review"),
            Some(DeepLinkAction::Review)
        );
        assert_eq!(parse_deep_link("https://example.com"), None);
    }
}
