use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, LogicalPosition, Manager};

pub const CAPTURE_PILL_WINDOW_LABEL: &str = "capture-pill";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturedSelection {
    pub word: String,
    pub context: String,
    pub app_name: String,
    pub bundle_id: String,
    pub mouse_x: f64,
    pub mouse_y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannerStatus {
    pub enabled: bool,
    pub accessibility_granted: bool,
    pub excluded_browsers: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct FrontmostAppInfo {
    pub pid: i32,
    pub bundle_id: String,
    pub app_name: String,
}

pub struct ScannerRuntime {
    pub enabled: AtomicBool,
    pub dismissed_key: Mutex<String>,
    pub pill_busy: AtomicBool,
}

impl ScannerRuntime {
    pub fn new(initial_enabled: bool) -> Self {
        Self {
            enabled: AtomicBool::new(initial_enabled),
            dismissed_key: Mutex::new(String::new()),
            pill_busy: AtomicBool::new(false),
        }
    }

    pub fn set_enabled(&self, enabled: bool) {
        self.enabled.store(enabled, Ordering::Relaxed);
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled.load(Ordering::Relaxed)
    }

    pub fn mark_dismissed(&self, key: &str) {
        if let Ok(mut guard) = self.dismissed_key.lock() {
            *guard = key.to_string();
        }
    }

    pub fn is_dismissed(&self, key: &str) -> bool {
        self.dismissed_key
            .lock()
            .map(|g| !g.is_empty() && *g == key)
            .unwrap_or(false)
    }

    pub fn clear_dismissed(&self) {
        if let Ok(mut guard) = self.dismissed_key.lock() {
            guard.clear();
        }
    }
}

/// Exact & prefix macOS Bundle IDs of web browsers excluded from native scanning
/// (because NoteWords provides a dedicated browser extension for browsers).
const EXCLUDED_BROWSER_BUNDLE_IDS: &[&str] = &[
    "com.apple.safari",
    "com.apple.safaritechnologypreview",
    "com.google.chrome",
    "com.google.chrome.beta",
    "com.google.chrome.canary",
    "com.google.chrome.dev",
    "company.thebrowser.browser", // Arc
    "company.thebrowser.dia",     // Dia
    "com.brave.browser",
    "com.brave.browser.beta",
    "com.brave.browser.nightly",
    "com.microsoft.edgemac",
    "com.microsoft.edgemac.beta",
    "com.microsoft.edgemac.dev",
    "com.microsoft.edgemac.canary",
    "org.mozilla.firefox",
    "org.mozilla.firefoxdeveloperedition",
    "org.mozilla.nightly",
    "org.mozilla.torbrowser",
    "org.mozilla.librewolf",
    "org.mozilla.floorp",
    "net.waterfox.waterfox",
    "com.operasoftware.opera",
    "com.operasoftware.operagx",
    "com.operasoftware.operabeta",
    "com.operasoftware.operadeveloper",
    "com.vivaldi.vivaldi",
    "com.vivaldi.vivaldi.snapshot",
    "com.kagi.kagimacos", // Orion
    "app.zen-browser.zen",
    "io.github.zen-browser.zen",
    "org.chromium.chromium",
    "org.chromium.thorium",
    "com.duckduckgo.macos.browser",
    "ai.perplexity.comet",
    "com.sigmaos.sigmaos.macos",
    "com.pushplaylabs.sidekick",
    "com.bookry.wavebox",
    "com.minbrowser.min",
];

const EXCLUDED_BROWSER_DISPLAY_NAMES: &[&str] = &[
    "Safari",
    "Google Chrome",
    "Arc",
    "Brave",
    "Microsoft Edge",
    "Firefox",
    "Vivaldi",
    "Opera / Opera GX",
    "Orion",
    "Zen Browser",
    "Dia / Comet / Chromium",
];

pub fn excluded_browser_labels() -> Vec<String> {
    EXCLUDED_BROWSER_DISPLAY_NAMES
        .iter()
        .map(|s| (*s).to_string())
        .collect()
}

/// Returns true if the frontmost app should be skipped (any web browser or NoteWords itself).
pub fn is_excluded_app(bundle_id: &str, app_name: &str, pid: i32) -> bool {
    if pid > 0 && pid == std::process::id() as i32 {
        return true;
    }

    let bid = bundle_id.trim().to_lowercase();
    if bid == "com.notewords.macos" || bid.starts_with("com.notewords.") {
        return true;
    }

    if EXCLUDED_BROWSER_BUNDLE_IDS
        .iter()
        .any(|ex| bid == *ex || bid.starts_with(&format!("{ex}.")))
    {
        return true;
    }

    let name = app_name.trim().to_lowercase();
    if name == "notewords" || name == "notewords-macos" {
        return true;
    }

    // Fallback check by app name for browsers without standard bundle IDs
    matches!(
        name.as_str(),
        "safari"
            | "safari technology preview"
            | "google chrome"
            | "google chrome beta"
            | "google chrome canary"
            | "google chrome dev"
            | "chromium"
            | "arc"
            | "dia"
            | "brave browser"
            | "microsoft edge"
            | "firefox"
            | "firefox developer edition"
            | "firefox nightly"
            | "opera"
            | "opera gx"
            | "vivaldi"
            | "orion"
            | "zen"
            | "zen browser"
            | "tor browser"
            | "duckduckgo"
            | "comet"
            | "librewolf"
            | "waterfox"
            | "floorp"
            | "sigmaos"
    )
}

/// Clean & validate whether selected text looks like a vocabulary word or short phrase (1..=5 words).
pub fn normalize_capturable_word(raw: &str) -> Option<String> {
    if raw.contains('\n') || raw.contains('\r') || raw.contains('\t') {
        return None;
    }

    let stripped: String = raw
        .chars()
        .filter(|&c| !matches!(c, '\u{200B}'..='\u{200D}' | '\u{FEFF}'))
        .collect();

    let collapsed = stripped.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed
        .trim_matches(|c: char| {
            matches!(
                c,
                '.' | ','
                    | '!'
                    | '?'
                    | ';'
                    | ':'
                    | '('
                    | ')'
                    | '['
                    | ']'
                    | '{'
                    | '}'
                    | '"'
                    | '\''
                    | '`'
                    | '“'
                    | '”'
                    | '‘'
                    | '’'
                    | '«'
                    | '»'
                    | '—'
                    | '–'
            )
        })
        .trim();

    let char_count = trimmed.chars().count();
    if !(2..=60).contains(&char_count) {
        return None;
    }

    let lower = trimmed.to_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("www.")
        || lower.contains("://")
        || lower.contains('@')
    {
        return None;
    }

    let word_count = trimmed.split_whitespace().count();
    if word_count == 0 || word_count > 5 {
        return None;
    }

    let letter_count = trimmed.chars().filter(|c| c.is_alphabetic()).count();
    if letter_count < 2 {
        return None;
    }

    // Reject code-like tokens containing operators/brackets
    if trimmed
        .chars()
        .any(|c| matches!(c, '<' | '>' | '=' | '\\' | '/' | '{' | '}' | '[' | ']' | ';'))
    {
        return None;
    }

    Some(trimmed.to_string())
}

/// Extract the surrounding sentence containing the selection from the focused element's text.
pub fn extract_context_sentence(full_text: &str, utf16_loc: usize, utf16_len: usize) -> String {
    if full_text.is_empty() {
        return String::new();
    }

    // Map UTF-16 code-unit offsets (used by macOS CFRange) to UTF-8 byte indices
    let mut byte_start = full_text.len();
    let mut byte_end = full_text.len();
    let mut u16_pos = 0usize;

    for (idx, ch) in full_text.char_indices() {
        if u16_pos >= utf16_loc && byte_start == full_text.len() {
            byte_start = idx;
        }
        u16_pos += ch.len_utf16();
        if u16_pos >= utf16_loc + utf16_len {
            byte_end = idx + ch.len_utf8();
            break;
        }
    }

    if byte_start >= full_text.len() || byte_start >= byte_end {
        return String::new();
    }

    // Scan backward to sentence boundary (max 160 chars)
    let mut sent_start = byte_start;
    let mut back_chars = 0usize;
    for (idx, ch) in full_text[..byte_start].char_indices().rev() {
        back_chars += 1;
        if matches!(ch, '\n' | '\r' | '.' | '!' | '?') || back_chars > 160 {
            sent_start = idx + ch.len_utf8();
            break;
        }
        sent_start = idx;
    }

    // Scan forward to sentence boundary (max 160 chars)
    let mut sent_end = byte_end;
    let mut fwd_chars = 0usize;
    for (rel_idx, ch) in full_text[byte_end..].char_indices() {
        fwd_chars += 1;
        let abs_idx = byte_end + rel_idx;
        if matches!(ch, '\n' | '\r') {
            sent_end = abs_idx;
            break;
        }
        if matches!(ch, '.' | '!' | '?') {
            sent_end = abs_idx + ch.len_utf8();
            break;
        }
        sent_end = abs_idx + ch.len_utf8();
        if fwd_chars > 160 {
            break;
        }
    }

    let raw_sentence = full_text[sent_start..sent_end]
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");

    if raw_sentence.chars().count() > 280 {
        raw_sentence.chars().take(280).collect::<String>()
    } else {
        raw_sentence
    }
}

#[cfg(target_os = "macos")]
mod macos_ax {
    use super::*;
    use std::ffi::{c_char, c_void, CStr, CString};
    use std::ptr;

    type CFTypeRef = *const c_void;
    type CFStringRef = *const c_void;
    type CFDictionaryRef = *const c_void;
    type CFAllocatorRef = *const c_void;
    type CFBooleanRef = *const c_void;
    type AXUIElementRef = *const c_void;
    type AXValueRef = *const c_void;
    type CGEventRef = *const c_void;

    const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
    const K_AX_ERROR_SUCCESS: i32 = 0;
    const K_AX_VALUE_TYPE_CF_RANGE: u32 = 4;

    #[repr(C)]
    #[derive(Debug, Clone, Copy, Default)]
    struct CFRange {
        location: isize,
        length: isize,
    }

    #[repr(C)]
    #[derive(Debug, Clone, Copy, Default)]
    struct CGPoint {
        x: f64,
        y: f64,
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        static kCFBooleanTrue: CFBooleanRef;
        fn CFRelease(cf: CFTypeRef);
        fn CFGetTypeID(cf: CFTypeRef) -> usize;
        fn CFStringGetTypeID() -> usize;
        fn CFStringCreateWithCString(
            alloc: CFAllocatorRef,
            c_str: *const c_char,
            encoding: u32,
        ) -> CFStringRef;
        fn CFStringGetLength(the_string: CFStringRef) -> isize;
        fn CFStringGetMaximumSizeForEncoding(length: isize, encoding: u32) -> isize;
        fn CFStringGetCString(
            the_string: CFStringRef,
            buffer: *mut c_char,
            buffer_size: isize,
            encoding: u32,
        ) -> bool;
        fn CFDictionaryCreate(
            allocator: CFAllocatorRef,
            keys: *const *const c_void,
            values: *const *const c_void,
            num_values: isize,
            key_callbacks: *const c_void,
            value_callbacks: *const c_void,
        ) -> CFDictionaryRef;
    }

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        static kAXTrustedCheckOptionPrompt: CFStringRef;
        fn AXIsProcessTrusted() -> bool;
        fn AXIsProcessTrustedWithOptions(options: CFDictionaryRef) -> bool;
        fn AXUIElementCreateSystemWide() -> AXUIElementRef;
        fn AXUIElementCreateApplication(pid: i32) -> AXUIElementRef;
        fn AXUIElementCopyAttributeValue(
            element: AXUIElementRef,
            attribute: CFStringRef,
            value: *mut CFTypeRef,
        ) -> i32;
        fn AXUIElementSetAttributeValue(
            element: AXUIElementRef,
            attribute: CFStringRef,
            value: CFTypeRef,
        ) -> i32;
        fn AXValueGetValue(value: AXValueRef, the_type: u32, value_ptr: *mut c_void) -> bool;
    }

    static MANUAL_AX_PIDS: std::sync::OnceLock<Mutex<std::collections::HashSet<i32>>> =
        std::sync::OnceLock::new();

    /// Enable `AXManualAccessibility = true` once per target PID so Electron / Chromium-based
    /// desktop apps (VS Code, Cursor, Slack, Notion, Discord, Obsidian) expose `AXSelectedText`.
    unsafe fn ensure_manual_accessibility_for_pid(pid: i32) {
        if pid <= 0 {
            return;
        }
        let cache = MANUAL_AX_PIDS.get_or_init(|| Mutex::new(std::collections::HashSet::new()));
        if let Ok(mut guard) = cache.lock() {
            if !guard.insert(pid) {
                return;
            }
            // Prevent unbounded growth across long sessions
            if guard.len() > 256 {
                guard.clear();
                guard.insert(pid);
            }
        }
        let app_elem = AXUIElementCreateApplication(pid);
        if app_elem.is_null() {
            return;
        }
        if let Ok(c_attr) = CString::new("AXManualAccessibility") {
            let cf_attr =
                CFStringCreateWithCString(ptr::null(), c_attr.as_ptr(), K_CF_STRING_ENCODING_UTF8);
            if !cf_attr.is_null() {
                let _ = AXUIElementSetAttributeValue(app_elem, cf_attr, kCFBooleanTrue);
                CFRelease(cf_attr);
            }
        }
        CFRelease(app_elem);
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventCreate(source: *const c_void) -> CGEventRef;
        fn CGEventGetLocation(event: CGEventRef) -> CGPoint;
    }

    #[link(name = "objc")]
    #[link(name = "AppKit", kind = "framework")]
    extern "C" {
        fn objc_getClass(name: *const c_char) -> *mut c_void;
        fn sel_registerName(name: *const c_char) -> *mut c_void;
        fn objc_msgSend();
    }

    unsafe fn msg_send_ptr(obj: *mut c_void, sel_name: &str) -> *mut c_void {
        if obj.is_null() {
            return ptr::null_mut();
        }
        let Ok(c_sel) = CString::new(sel_name) else {
            return ptr::null_mut();
        };
        let sel = sel_registerName(c_sel.as_ptr());
        let f: extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const ());
        f(obj, sel)
    }

    unsafe fn msg_send_i32(obj: *mut c_void, sel_name: &str) -> i32 {
        if obj.is_null() {
            return 0;
        }
        let Ok(c_sel) = CString::new(sel_name) else {
            return 0;
        };
        let sel = sel_registerName(c_sel.as_ptr());
        let f: extern "C" fn(*mut c_void, *mut c_void) -> i32 =
            std::mem::transmute(objc_msgSend as *const ());
        f(obj, sel)
    }

    unsafe fn nsstring_to_rust(ns_str: *mut c_void) -> String {
        if ns_str.is_null() {
            return String::new();
        }
        let utf8_ptr = msg_send_ptr(ns_str, "UTF8String") as *const c_char;
        if utf8_ptr.is_null() {
            return String::new();
        }
        CStr::from_ptr(utf8_ptr).to_string_lossy().into_owned()
    }

    unsafe fn cfstring_to_rust(cf_str: CFStringRef) -> Option<String> {
        if cf_str.is_null() || CFGetTypeID(cf_str) != CFStringGetTypeID() {
            return None;
        }
        let len = CFStringGetLength(cf_str);
        if len <= 0 {
            return Some(String::new());
        }
        let max_size = CFStringGetMaximumSizeForEncoding(len, K_CF_STRING_ENCODING_UTF8) + 1;
        if max_size <= 0 || max_size > 2_000_000 {
            return None;
        }
        let mut buf = vec![0u8; max_size as usize];
        let ok = CFStringGetCString(
            cf_str,
            buf.as_mut_ptr() as *mut c_char,
            max_size,
            K_CF_STRING_ENCODING_UTF8,
        );
        if !ok {
            return None;
        }
        let cstr = CStr::from_ptr(buf.as_ptr() as *const c_char);
        Some(cstr.to_string_lossy().into_owned())
    }

    unsafe fn copy_ax_attr(element: AXUIElementRef, attr_name: &str) -> Option<CFTypeRef> {
        let c_attr = CString::new(attr_name).ok()?;
        let cf_attr =
            CFStringCreateWithCString(ptr::null(), c_attr.as_ptr(), K_CF_STRING_ENCODING_UTF8);
        if cf_attr.is_null() {
            return None;
        }
        let mut out: CFTypeRef = ptr::null();
        let err = AXUIElementCopyAttributeValue(element, cf_attr, &mut out);
        CFRelease(cf_attr);
        if err == K_AX_ERROR_SUCCESS && !out.is_null() {
            Some(out)
        } else {
            None
        }
    }

    pub fn is_accessibility_trusted() -> bool {
        unsafe { AXIsProcessTrusted() }
    }

    pub fn request_accessibility_permission() -> bool {
        unsafe {
            let keys = [kAXTrustedCheckOptionPrompt as *const c_void];
            let values = [kCFBooleanTrue as *const c_void];
            let dict = CFDictionaryCreate(
                ptr::null(),
                keys.as_ptr(),
                values.as_ptr(),
                1,
                ptr::null(),
                ptr::null(),
            );
            let trusted = if !dict.is_null() {
                let res = AXIsProcessTrustedWithOptions(dict);
                CFRelease(dict);
                res
            } else {
                AXIsProcessTrusted()
            };
            trusted
        }
    }

    pub fn get_frontmost_app() -> Option<FrontmostAppInfo> {
        unsafe {
            let pool_cls = objc_getClass(c"NSAutoreleasePool".as_ptr());
            let pool = msg_send_ptr(msg_send_ptr(pool_cls, "alloc"), "init");

            let ws_cls = objc_getClass(c"NSWorkspace".as_ptr());
            let ws = msg_send_ptr(ws_cls, "sharedWorkspace");
            let app = msg_send_ptr(ws, "frontmostApplication");

            let result = if app.is_null() {
                None
            } else {
                let pid = msg_send_i32(app, "processIdentifier");
                let bid = nsstring_to_rust(msg_send_ptr(app, "bundleIdentifier"));
                let name = nsstring_to_rust(msg_send_ptr(app, "localizedName"));
                Some(FrontmostAppInfo {
                    pid,
                    bundle_id: bid,
                    app_name: name,
                })
            };

            if !pool.is_null() {
                let _ = msg_send_ptr(pool, "drain");
            }
            result
        }
    }

    pub fn get_mouse_location() -> (f64, f64) {
        unsafe {
            let ev = CGEventCreate(ptr::null());
            if ev.is_null() {
                return (300.0, 200.0);
            }
            let pt = CGEventGetLocation(ev);
            CFRelease(ev);
            (pt.x, pt.y)
        }
    }

    pub fn read_focused_selection() -> Option<CapturedSelection> {
        if !is_accessibility_trusted() {
            return None;
        }

        let app = get_frontmost_app()?;
        if is_excluded_app(&app.bundle_id, &app.app_name, app.pid) {
            return None;
        }

        unsafe {
            ensure_manual_accessibility_for_pid(app.pid);

            let system_wide = AXUIElementCreateSystemWide();
            if system_wide.is_null() {
                return None;
            }

            let focused_ref = copy_ax_attr(system_wide, "AXFocusedUIElement");
            CFRelease(system_wide);
            let focused = focused_ref?;

            // Never read from password / secure text fields
            if let Some(subrole_ref) = copy_ax_attr(focused, "AXSubrole") {
                let subrole = cfstring_to_rust(subrole_ref).unwrap_or_default();
                CFRelease(subrole_ref);
                if subrole == "AXSecureTextField" {
                    CFRelease(focused);
                    return None;
                }
            }

            let selected_ref = copy_ax_attr(focused, "AXSelectedText");
            let selected_raw = selected_ref.and_then(|r| {
                let s = cfstring_to_rust(r);
                CFRelease(r);
                s
            });

            let Some(word) = selected_raw.as_deref().and_then(normalize_capturable_word) else {
                CFRelease(focused);
                return None;
            };

            // Best-effort context sentence extraction from AXValue + AXSelectedTextRange
            let mut context = String::new();
            if let Some(range_ref) = copy_ax_attr(focused, "AXSelectedTextRange") {
                let mut cf_range = CFRange::default();
                let has_range = AXValueGetValue(
                    range_ref,
                    K_AX_VALUE_TYPE_CF_RANGE,
                    (&mut cf_range as *mut CFRange).cast::<c_void>(),
                );
                CFRelease(range_ref);

                if has_range && cf_range.location >= 0 && cf_range.length > 0 {
                    if let Some(val_ref) = copy_ax_attr(focused, "AXValue") {
                        if let Some(full_text) = cfstring_to_rust(val_ref) {
                            if full_text.len() <= 200_000 {
                                context = extract_context_sentence(
                                    &full_text,
                                    cf_range.location as usize,
                                    cf_range.length as usize,
                                );
                            }
                        }
                        CFRelease(val_ref);
                    }
                }
            }

            CFRelease(focused);

            let (mouse_x, mouse_y) = get_mouse_location();
            Some(CapturedSelection {
                word,
                context,
                app_name: app.app_name,
                bundle_id: app.bundle_id,
                mouse_x,
                mouse_y,
            })
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod macos_ax {
    use super::*;
    pub fn is_accessibility_trusted() -> bool {
        false
    }
    pub fn request_accessibility_permission() -> bool {
        false
    }
    pub fn read_focused_selection() -> Option<CapturedSelection> {
        None
    }
}

pub fn is_accessibility_trusted() -> bool {
    macos_ax::is_accessibility_trusted()
}

pub fn request_accessibility_permission() -> bool {
    let trusted = macos_ax::request_accessibility_permission();
    if !trusted {
        let _ = std::process::Command::new("/usr/bin/open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
            .spawn();
    }
    trusted
}

pub fn read_focused_selection() -> Option<CapturedSelection> {
    macos_ax::read_focused_selection()
}

pub fn hide_capture_pill(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(CAPTURE_PILL_WINDOW_LABEL) {
        let _ = win.hide();
    }
}

pub fn show_capture_pill(app: &AppHandle, selection: &CapturedSelection) {
    let Some(win) = app.get_webview_window(CAPTURE_PILL_WINDOW_LABEL) else {
        return;
    };

    // Position the pill slightly below-right of the cursor, keeping it on-screen
    let pill_w = 340.0;
    let pill_h = 68.0;
    let mut x = (selection.mouse_x - pill_w * 0.35).max(16.0);
    let mut y = (selection.mouse_y + 20.0).max(32.0);

    if let Ok(Some(monitor)) = win.current_monitor() {
        let scale = monitor.scale_factor();
        let mon_pos = monitor.position();
        let mon_size = monitor.size();
        let min_x = mon_pos.x as f64 / scale + 12.0;
        let min_y = mon_pos.y as f64 / scale + 28.0;
        let max_x = (mon_pos.x + mon_size.width as i32) as f64 / scale - pill_w - 12.0;
        let max_y = (mon_pos.y + mon_size.height as i32) as f64 / scale - pill_h - 12.0;
        if max_x > min_x {
            x = x.clamp(min_x, max_x);
        }
        if max_y > min_y {
            y = y.clamp(min_y, max_y);
        }
    }

    let _ = win.set_visible_on_all_workspaces(true);
    let _ = win.set_position(LogicalPosition::new(x, y));
    let _ = win.emit("notewords:captured-selection", selection);
    let _ = win.show();
}

/// Spawns the lightweight background selection watcher loop (active while NoteWords is open).
pub fn start_selection_watcher(app: AppHandle, runtime: Arc<ScannerRuntime>) {
    tauri::async_runtime::spawn(async move {
        let mut last_shown_key = String::new();
        let mut pending_key = String::new();
        let mut stable_ticks: u8 = 0;

        loop {
            tokio::time::sleep(Duration::from_millis(420)).await;

            if !runtime.is_enabled() {
                if !last_shown_key.is_empty() {
                    last_shown_key.clear();
                    pending_key.clear();
                    stable_ticks = 0;
                    hide_capture_pill(&app);
                }
                continue;
            }

            if !is_accessibility_trusted() {
                continue;
            }

            // Skip polling while user is actively interacting with the pill
            if runtime.pill_busy.load(Ordering::Relaxed) {
                continue;
            }

            let captured = tokio::task::spawn_blocking(read_focused_selection)
                .await
                .ok()
                .flatten();

            match captured {
                Some(sel) => {
                    let key = format!("{}::{}", sel.bundle_id.to_lowercase(), sel.word.to_lowercase());
                    if runtime.is_dismissed(&key) {
                        continue;
                    }
                    if key == last_shown_key {
                        continue;
                    }
                    if key == pending_key {
                        stable_ticks = stable_ticks.saturating_add(1);
                    } else {
                        pending_key = key.clone();
                        stable_ticks = 1;
                    }

                    // Show after selection stays stable across 2 polls (~420-840ms) so dragging doesn't flicker
                    if stable_ticks >= 2 {
                        last_shown_key = key;
                        show_capture_pill(&app, &sel);
                    }
                }
                None => {
                    pending_key.clear();
                    stable_ticks = 0;
                    if !last_shown_key.is_empty() {
                        last_shown_key.clear();
                        runtime.clear_dismissed();
                    }
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn excludes_all_major_browsers_and_self() {
        assert!(is_excluded_app("com.google.Chrome", "Google Chrome", 99999));
        assert!(is_excluded_app("com.apple.Safari", "Safari", 99999));
        assert!(is_excluded_app("company.thebrowser.Browser", "Arc", 99999));
        assert!(is_excluded_app("com.brave.Browser", "Brave Browser", 99999));
        assert!(is_excluded_app("com.microsoft.edgemac", "Microsoft Edge", 99999));
        assert!(is_excluded_app("org.mozilla.firefox", "Firefox", 99999));
        assert!(is_excluded_app("app.zen-browser.zen", "Zen", 99999));
        assert!(is_excluded_app("com.kagi.kagimacOS", "Orion", 99999));
        assert!(is_excluded_app("com.notewords.macos", "NoteWords", 99999));
        assert!(is_excluded_app("", "Any", std::process::id() as i32));
    }

    #[test]
    fn allows_non_browser_macos_apps() {
        assert!(!is_excluded_app("com.apple.Preview", "Preview", 99999));
        assert!(!is_excluded_app("com.apple.Notes", "Notes", 99999));
        assert!(!is_excluded_app("com.microsoft.VSCode", "Code", 99999));
        assert!(!is_excluded_app("com.tinyspeck.slackmacgap", "Slack", 99999));
        assert!(!is_excluded_app("com.apple.iBooksX", "Books", 99999));
        assert!(!is_excluded_app("notion.id", "Notion", 99999));
    }

    #[test]
    fn validates_capturable_words_and_phrases() {
        assert_eq!(normalize_capturable_word("  resilient, ").as_deref(), Some("resilient"));
        assert_eq!(normalize_capturable_word("break down").as_deref(), Some("break down"));
        assert_eq!(normalize_capturable_word("a"), None);
        assert_eq!(normalize_capturable_word("https://example.com"), None);
        assert_eq!(normalize_capturable_word("123456"), None);
        assert_eq!(normalize_capturable_word("line one\nline two"), None);
        assert_eq!(
            normalize_capturable_word("one two three four five six"),
            None
        );
        assert_eq!(normalize_capturable_word("foo<bar>"), None);
    }

    #[test]
    fn extracts_context_sentence_from_text() {
        let text = "First sentence here. She remained resilient despite the setbacks. Another sentence.";
        let loc = text.find("resilient").unwrap();
        let ctx = extract_context_sentence(text, loc, "resilient".len());
        assert_eq!(ctx, "She remained resilient despite the setbacks.");
    }
}
