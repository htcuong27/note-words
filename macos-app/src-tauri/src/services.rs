use std::ffi::{c_char, CStr};
use std::sync::OnceLock;
use tauri::{AppHandle, Manager};

use crate::{commands, models::AddWordInput, scanner};

static APP: OnceLock<AppHandle> = OnceLock::new();

extern "C" {
    fn nw_register_services();
}

pub fn register(app: &AppHandle) {
    APP.get_or_init(|| app.clone());
    // Tauri setup runs on the AppKit main thread.
    unsafe { nw_register_services() };
}

fn selection_input(raw: &str) -> Option<AddWordInput> {
    let (selected, context) = match raw.strip_prefix("NoteWords-Anki/1\n") {
        Some(data) => data.split_once('\n')?,
        None => (raw, ""),
    };
    let word = scanner::normalize_capturable_word(selected)?;
    let context = context.trim();
    if !context.is_empty() && (!context.contains(&word) || context.chars().count() > 5000) {
        return None;
    }
    Some(AddWordInput {
        word,
        context: context.into(),
        ..Default::default()
    })
}

#[no_mangle]
unsafe extern "C" fn nw_save_selection(text: *const c_char) -> bool {
    let Some(app) = APP.get() else { return false };
    if text.is_null() {
        return false;
    }
    let Some(input) = CStr::from_ptr(text).to_str().ok().and_then(selection_input) else {
        return false;
    };
    tauri::async_runtime::spawn(async move {
        if let Err(err) = commands::add_word(app.clone(), app.state(), input).await {
            eprintln!("[NoteWords] Service save failed: {err}");
            if let Some(tray) = app.tray_by_id(crate::tray::TRAY_ID) {
                let _ = tray.set_title(Some(" !"));
            }
        }
    });
    true
}

#[test]
fn selection_preserves_anki_context_and_plain_services() {
    let input = selection_input("NoteWords-Anki/1\nwine\nWe ordered wine.").unwrap();
    assert_eq!(input.word, "wine");
    assert_eq!(input.context, "We ordered wine.");
    assert!(selection_input("wine").unwrap().context.is_empty());
    assert!(selection_input("NoteWords-Anki/1\nwine\nOther sentence.").is_none());
}
