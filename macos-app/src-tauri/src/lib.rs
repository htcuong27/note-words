mod commands;
mod gas_client;
mod models;
mod oauth;
mod phonetics;
mod scanner;
mod sm2;
mod speech;
mod storage;
mod tray;
mod word_fill;

use std::sync::Arc;
use std::time::Duration;

use tauri::{Emitter, Manager};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use crate::commands::AppServices;
use crate::scanner::ScannerRuntime;
use crate::speech::SpeechPlayer;
use crate::storage::LocalStore;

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
            let initial_due = store
                .get_stats(&initial_cfg.lang)
                .map(|s| s.due_words)
                .unwrap_or(0);
            let scanner_runtime = Arc::new(ScannerRuntime::new(initial_cfg.scanner_enabled));

            app.manage(AppServices {
                store,
                http,
                speech,
                scanner: scanner_runtime.clone(),
            });

            if let Err(err) = tray::setup_tray(app.handle(), initial_due) {
                eprintln!("[NoteWords] Tray initialization warning: {err}");
            }

            // Start native macOS cross-app selection watcher (excludes browsers)
            scanner::start_selection_watcher(app.handle().clone(), scanner_runtime);

            // Register global macOS hotkey: Cmd+Shift+N to Quick Add Word from anywhere
            // Auto-captures selected text + context from non-browser macOS apps when available
            let quick_add_shortcut =
                Shortcut::new(Some(Modifiers::SUPER | Modifiers::SHIFT), Code::KeyN);
            let handle = app.handle().clone();
            if let Err(err) =
                app.global_shortcut()
                    .on_shortcut(quick_add_shortcut, move |_app, _shortcut, event| {
                        if event.state == ShortcutState::Pressed {
                            let captured = scanner::read_focused_selection();
                            scanner::hide_capture_pill(&handle);
                            tray::focus_main_window(&handle);
                            if let Some(sel) = captured {
                                let _ = handle.emit(
                                    "notewords:quick-add",
                                    serde_json::json!({
                                        "word": sel.word,
                                        "context": sel.context,
                                    }),
                                );
                            } else {
                                let _ = handle.emit("notewords:quick-add", ());
                            }
                        }
                    })
            {
                eprintln!("[NoteWords] Global shortcut Cmd+Shift+N unavailable: {err}");
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_app_state,
            commands::save_config,
            commands::list_words,
            commands::add_word,
            commands::edit_word,
            commands::delete_word,
            commands::review_word,
            commands::preview_intervals,
            commands::pick_blanks,
            commands::check_fill,
            commands::check_full_word,
            commands::analyze_phonetic,
            commands::lookup_phonetic,
            commands::speak_word,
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
            commands::dismiss_capture_pill,
            commands::set_capture_pill_busy,
            commands::open_quick_add_with_selection,
        ])
        .run(tauri::generate_context!())
        .expect("error while running NoteWords macOS application");
}
