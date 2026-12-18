#[cfg(not(test))]
use std::fs::OpenOptions;
#[cfg(not(test))]
use std::io::Write;
use std::path::PathBuf;
#[cfg(not(test))]
use std::sync::Mutex;

use chrono::Local;

const MAX_LOG_BYTES: u64 = 2 * 1024 * 1024; // 2 MB

#[cfg(not(test))]
static LOG_LOCK: Mutex<()> = Mutex::new(());

#[cfg(not(test))]
fn log_file_path() -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from)?;
    Some(
        home.join("Library")
            .join("Logs")
            .join("com.notewords.macos")
            .join("app.log"),
    )
}

fn rotate_if_needed(path: &PathBuf) {
    if let Ok(meta) = std::fs::metadata(path) {
        if meta.len() >= MAX_LOG_BYTES {
            let backup = path.with_extension("log.1");
            let _ = std::fs::rename(path, backup);
        }
    }
}

fn write_line(level: &str, scope: &str, message: &str) {
    let ts = Local::now().format("%Y-%m-%d %H:%M:%S%.3f");
    let line = format!("[{ts}] [{level}] [{scope}] {message}\n");
    eprint!("{line}");

    #[cfg(not(test))]
    {
        let Ok(_guard) = LOG_LOCK.lock() else {
            return;
        };
        let Some(path) = log_file_path() else {
            return;
        };
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        rotate_if_needed(&path);
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
            let _ = file.write_all(line.as_bytes());
        }
    }
}

pub fn log_warn(scope: &str, message: impl AsRef<str>) {
    write_line("WARN", scope, message.as_ref());
}

pub fn log_error(scope: &str, message: impl AsRef<str>) {
    write_line("ERROR", scope, message.as_ref());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rotate_replaces_large_log_file() {
        let tmp = std::env::temp_dir().join(format!("nw_log_{}.log", uuid::Uuid::new_v4()));
        let big = vec![b'x'; (MAX_LOG_BYTES as usize) + 16];
        std::fs::write(&tmp, &big).unwrap();
        rotate_if_needed(&tmp);
        assert!(!tmp.exists());
        let backup = tmp.with_extension("log.1");
        assert!(backup.exists());
        let _ = std::fs::remove_file(backup);
    }
}
