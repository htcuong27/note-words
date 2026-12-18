use std::path::PathBuf;

const LAUNCH_AGENT_LABEL: &str = "com.notewords.macos";
const LAUNCH_AGENT_FILENAME: &str = "com.notewords.macos.plist";

fn launch_agent_path() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or_else(|| "Unable to resolve HOME directory.".to_string())?;
    Ok(home
        .join("Library")
        .join("LaunchAgents")
        .join(LAUNCH_AGENT_FILENAME))
}

fn xml_escape(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

pub fn build_launch_agent_plist(exe_path: &str) -> String {
    let escaped_exe = xml_escape(exe_path);
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>{LAUNCH_AGENT_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
        <string>{escaped_exe}</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <false/>
</dict>
</plist>
"#
    )
}

pub fn is_launch_at_login_enabled() -> bool {
    launch_agent_path().map(|p| p.exists()).unwrap_or(false)
}

pub fn set_launch_at_login(enabled: bool) -> Result<bool, String> {
    let plist_path = launch_agent_path()?;
    if enabled {
        if let Some(parent) = plist_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create LaunchAgents directory: {e}"))?;
        }
        let exe = std::env::current_exe()
            .map_err(|e| format!("Failed to resolve executable path: {e}"))?;
        let exe_str = exe.to_string_lossy();
        let content = build_launch_agent_plist(&exe_str);
        std::fs::write(&plist_path, content)
            .map_err(|e| format!("Failed to write LaunchAgent plist: {e}"))?;
        Ok(true)
    } else {
        if plist_path.exists() {
            std::fs::remove_file(&plist_path)
                .map_err(|e| format!("Failed to remove LaunchAgent plist: {e}"))?;
        }
        Ok(false)
    }
}

pub fn normalize_reminder_time(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let mut parts = trimmed.split(':');
    let h_str = parts.next()?;
    let m_str = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    let h: u32 = h_str.parse().ok()?;
    let m: u32 = m_str.parse().ok()?;
    if h > 23 || m > 59 {
        return None;
    }
    Some(format!("{h:02}:{m:02}"))
}

pub fn is_reminder_due_now(reminder_hhmm: &str, current_hhmm: &str) -> bool {
    let Some(target) = normalize_reminder_time(reminder_hhmm) else {
        return false;
    };
    let Some(now) = normalize_reminder_time(current_hhmm) else {
        return false;
    };
    now >= target
}

fn applescript_escape(raw: &str) -> String {
    raw.replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', " ")
        .replace('\r', " ")
}

#[cfg(target_os = "macos")]
pub fn send_native_notification(title: &str, subtitle: &str, body: &str) -> Result<(), String> {
    let script = format!(
        "display notification \"{}\" with title \"{}\" subtitle \"{}\" sound name \"default\"",
        applescript_escape(body),
        applescript_escape(title),
        applescript_escape(subtitle),
    );
    let output = std::process::Command::new("/usr/bin/osascript")
        .arg("-e")
        .arg(&script)
        .output()
        .map_err(|e| format!("Failed to invoke osascript for notification: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("macOS notification failed: {}", stderr.trim()));
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub fn send_native_notification(_title: &str, _subtitle: &str, _body: &str) -> Result<(), String> {
    Ok(())
}

pub fn send_due_reminder_notification(ui_lang: &str, due_count: usize) -> Result<(), String> {
    let (subtitle, body) = if ui_lang == "en" {
        (
            "Daily Vocabulary Reminder",
            format!(
                "You have {due_count} {} due for review today.",
                if due_count == 1 { "word" } else { "words" }
            ),
        )
    } else {
        (
            "Nhắc ôn tập từ vựng",
            format!("Bạn có {due_count} từ cần ôn hôm nay. Mở NoteWords để ôn nhanh nhé!"),
        )
    };
    send_native_notification("NoteWords", subtitle, &body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_and_compares_reminder_times() {
        assert_eq!(normalize_reminder_time("9:5").as_deref(), Some("09:05"));
        assert_eq!(normalize_reminder_time("20:00").as_deref(), Some("20:00"));
        assert_eq!(normalize_reminder_time("24:00"), None);
        assert_eq!(normalize_reminder_time("12:60"), None);
        assert_eq!(normalize_reminder_time("invalid"), None);

        assert!(is_reminder_due_now("20:00", "20:00"));
        assert!(is_reminder_due_now("20:00", "20:15"));
        assert!(!is_reminder_due_now("20:00", "19:59"));
    }

    #[test]
    fn builds_valid_launch_agent_plist_with_xml_escaping() {
        let plist = build_launch_agent_plist("/Applications/NoteWords & Co.app/Contents/MacOS/nw");
        assert!(plist.contains("<string>com.notewords.macos</string>"));
        assert!(plist.contains("NoteWords &amp; Co.app"));
        assert!(plist.contains("<key>RunAtLoad</key>"));
    }

    #[test]
    fn escapes_applescript_strings_safely() {
        assert_eq!(
            applescript_escape("Hello \"world\"\nline2"),
            "Hello \\\"world\\\" line2"
        );
    }
}
