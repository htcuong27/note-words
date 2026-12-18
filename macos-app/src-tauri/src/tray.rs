extern "C" {
    fn nw_set_book_icon(item: *const std::ffi::c_void);
}

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition};

pub const TRAY_ID: &str = "notewords-tray";
pub const QUICK_CAPTURE_LABEL: &str = "quick-capture";
pub const MINI_REVIEW_LABEL: &str = "mini-review";

pub fn focus_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn hide_window(app: &AppHandle, label: &str) {
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.hide();
    }
}

pub fn show_quick_capture_window(app: &AppHandle, payload: serde_json::Value) {
    // Hide mini-review if open so panels don't overlap
    hide_window(app, MINI_REVIEW_LABEL);

    if let Some(window) = app.get_webview_window(QUICK_CAPTURE_LABEL) {
        if let Ok(Some(monitor)) = window.current_monitor().or_else(|_| window.primary_monitor()) {
            let mon_pos = monitor.position();
            let mon_size = monitor.size();
            let scale = monitor.scale_factor();
            let win_w = (540.0 * scale) as i32;
            let x = mon_pos.x + (mon_size.width as i32 - win_w) / 2;
            let y = mon_pos.y + ((mon_size.height as f64) * 0.18) as i32;
            let _ = window.set_position(PhysicalPosition::new(x, y));
        }
        let _ = window.show();
        let _ = window.set_focus();
        let _ = app.emit_to(QUICK_CAPTURE_LABEL, "notewords:quick-capture-open", payload);
    } else {
        // Fallback to main window modal if quick-capture window is unavailable
        focus_main_window(app);
        let _ = app.emit("notewords:quick-add", payload);
    }
}

pub fn show_mini_review_window(app: &AppHandle) {
    // Hide quick-capture if open so panels don't overlap
    hide_window(app, QUICK_CAPTURE_LABEL);

    if let Some(window) = app.get_webview_window(MINI_REVIEW_LABEL) {
        if let Ok(Some(monitor)) = window.primary_monitor().or_else(|_| window.current_monitor()) {
            let mon_pos = monitor.position();
            let mon_size = monitor.size();
            let scale = monitor.scale_factor();
            let win_w = (400.0 * scale) as i32;
            let margin_right = (16.0 * scale) as i32;
            let menu_bar_offset = (36.0 * scale) as i32;
            let x = mon_pos.x + mon_size.width as i32 - win_w - margin_right;
            let y = mon_pos.y + menu_bar_offset;
            let _ = window.set_position(PhysicalPosition::new(x.max(mon_pos.x), y));
        }
        let _ = window.show();
        let _ = window.set_focus();
        let _ = app.emit_to(MINI_REVIEW_LABEL, "notewords:mini-review-open", ());
    } else {
        focus_main_window(app);
    }
}

pub fn update_tray_due_badge(app: &AppHandle, due_count: usize) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let title = if due_count == 0 {
            String::new()
        } else if due_count > 99 {
            " 99+".to_string()
        } else {
            format!(" {due_count}")
        };
        let tooltip = if due_count == 0 {
            "NoteWords — All caught up".to_string()
        } else {
            format!("NoteWords — {due_count} due for review")
        };
        let _ = tray.set_title(Some(&title));
        let _ = tray.set_tooltip(Some(&tooltip));
    }
}

pub fn setup_tray(app: &AppHandle, initial_due_count: usize) -> tauri::Result<()> {
    let mini_review_item = MenuItem::with_id(
        app,
        "mini_review",
        "Mini-Review  (Quick Study)",
        true,
        None::<&str>,
    )?;
    let quick_add_item = MenuItem::with_id(
        app,
        "quick_add",
        "Quick Capture Panel",
        true,
        None::<&str>,
    )?;
    let sep_top = PredefinedMenuItem::separator(app)?;
    let show_item = MenuItem::with_id(app, "show", "Open NoteWords", true, None::<&str>)?;
    let sync_item = MenuItem::with_id(app, "sync", "Sync with Google Sheets", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit NoteWords", true, Some("CmdOrCtrl+Q"))?;

    let menu = Menu::with_items(
        app,
        &[
            &mini_review_item,
            &quick_add_item,
            &sep_top,
            &show_item,
            &sync_item,
            &sep,
            &quit_item,
        ],
    )?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "mini_review" => show_mini_review_window(app),
            "show" => focus_main_window(app),
            "quick_add" => {
                let captured = crate::scanner::read_clipboard_word();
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
                show_quick_capture_window(app, payload);
            }
            "sync" => {
                focus_main_window(app);
                let _ = app.emit("notewords:sync-now", ());
            }
            "quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                focus_main_window(tray.app_handle());
            }
        });

    if initial_due_count > 0 {
        let title = if initial_due_count > 99 {
            " 99+".to_string()
        } else {
            format!(" {initial_due_count}")
        };
        builder = builder.title(&title);
    }

    let tray = builder.build(app)?;
    tray.with_inner_tray_icon(|inner| {
        if let Some(item) = inner.ns_status_item() {
            unsafe { nw_set_book_icon(&*item as *const _ as *const std::ffi::c_void) };
        }
    })?;
    update_tray_due_badge(app, initial_due_count);
    Ok(())
}
