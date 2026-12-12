extern "C" {
    fn nw_set_book_icon(item: *const std::ffi::c_void);
}

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

pub const TRAY_ID: &str = "notewords-tray";

pub fn focus_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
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
    let show_item = MenuItem::with_id(app, "show", "Open NoteWords", true, None::<&str>)?;
    let quick_add_item = MenuItem::with_id(
        app,
        "quick_add",
        "Quick Add Word  (⌘⇧N)",
        true,
        None::<&str>,
    )?;
    let sync_item = MenuItem::with_id(app, "sync", "Sync with Google Sheets", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit NoteWords", true, Some("CmdOrCtrl+Q"))?;

    let menu = Menu::with_items(app, &[&show_item, &quick_add_item, &sync_item, &sep, &quit_item])?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => focus_main_window(app),
            "quick_add" => {
                focus_main_window(app);
                let _ = app.emit("notewords:quick-add", ());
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
