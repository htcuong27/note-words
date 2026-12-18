use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

use tokio::process::Command;
use tokio::sync::oneshot;

use crate::logger;

const MAX_CACHE_BYTES: u64 = 50 * 1024 * 1024; // 50 MB LRU cap
const MAX_GOOGLE_TTS_CHARS: usize = 180;

pub struct SpeechPlayer {
    active_cancel: Mutex<Option<oneshot::Sender<()>>>,
    cache_dir: PathBuf,
}

/// Deterministic 64-bit FNV-1a hash so cached MP3 filenames remain stable across app restarts.
pub fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn resolve_tts_cache_dir() -> PathBuf {
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        let dir = home
            .join("Library")
            .join("Caches")
            .join("com.notewords.macos")
            .join("tts");
        if std::fs::create_dir_all(&dir).is_ok() {
            return dir;
        }
    }
    let fallback = std::env::temp_dir().join("notewords-macos-tts");
    let _ = std::fs::create_dir_all(&fallback);
    fallback
}

/// Enforce 50 MB LRU limit in the TTS cache directory by removing oldest files first.
pub fn enforce_cache_limit(cache_dir: &PathBuf, max_bytes: u64) {
    let Ok(entries) = std::fs::read_dir(cache_dir) else {
        return;
    };
    let mut files: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
    let mut total: u64 = 0;

    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("mp3") {
            continue;
        }
        if let Ok(meta) = entry.metadata() {
            let len = meta.len();
            let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
            total = total.saturating_add(len);
            files.push((path, len, modified));
        }
    }

    if total <= max_bytes {
        return;
    }

    // Oldest modified first
    files.sort_by_key(|(_, _, mtime)| *mtime);
    for (path, len, _) in files {
        if total <= max_bytes {
            break;
        }
        if std::fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(len);
        }
    }
}

impl SpeechPlayer {
    pub fn new() -> Self {
        let cache_dir = resolve_tts_cache_dir();
        Self {
            active_cancel: Mutex::new(None),
            cache_dir,
        }
    }

    pub fn stop(&self) {
        if let Ok(mut guard) = self.active_cancel.lock() {
            if let Some(tx) = guard.take() {
                let _ = tx.send(());
            }
        }
    }

    fn spawn_managed_child(&self, mut child: tokio::process::Child) {
        self.stop();
        let (tx, rx) = oneshot::channel::<()>();
        if let Ok(mut guard) = self.active_cancel.lock() {
            *guard = Some(tx);
        }

        // Always await or kill+await child in a background task so no zombie processes accumulate.
        tauri::async_runtime::spawn(async move {
            tokio::select! {
                _ = child.wait() => {}
                _ = rx => {
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                }
            }
        });
    }

    fn google_tts_lang(lang: &str) -> &'static str {
        match lang {
            "Japanese" => "ja",
            "Korean" => "ko",
            "French" => "fr",
            "German" => "de",
            "Spanish" => "es",
            "Chinese" => "zh-CN",
            _ => "en",
        }
    }

    fn cache_path(&self, text: &str, tl: &str) -> PathBuf {
        let key = format!("{tl}\0{}", text.to_lowercase());
        let hash = fnv1a64(key.as_bytes());
        self.cache_dir.join(format!("tts_{tl}_{hash:016x}.mp3"))
    }

    fn normalize_rate(rate: Option<f32>) -> f32 {
        rate.unwrap_or(1.0).clamp(0.5, 1.5)
    }

    /// Speak using Google Translate TTS MP3 (cached on disk in ~/Library/Caches, played with macOS `afplay`),
    /// automatically falling back to native macOS `say` when offline or on timeout.
    pub async fn speak_with_rate(
        &self,
        client: &reqwest::Client,
        text: &str,
        lang: &str,
        rate: Option<f32>,
    ) -> Result<String, String> {
        let cleaned = text.trim();
        if cleaned.is_empty() {
            return Ok("empty".to_string());
        }

        self.stop();

        let tl = Self::google_tts_lang(lang);
        let playback_rate = Self::normalize_rate(rate);

        if cleaned.chars().count() <= MAX_GOOGLE_TTS_CHARS {
            let mp3_path = self.cache_path(cleaned, tl);
            let mut has_mp3 = tokio::fs::metadata(&mp3_path)
                .await
                .map(|m| m.len() > 256)
                .unwrap_or(false);

            if !has_mp3 {
                let encoded: String =
                    url::form_urlencoded::byte_serialize(cleaned.as_bytes()).collect();
                let url = format!(
                    "https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl={tl}&q={encoded}"
                );
                match client
                    .get(&url)
                    .header(
                        "User-Agent",
                        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
                    )
                    .timeout(Duration::from_millis(2400))
                    .send()
                    .await
                {
                    Ok(resp) if resp.status().is_success() => {
                        if let Ok(bytes) = resp.bytes().await {
                            if bytes.len() > 256 {
                                if tokio::fs::write(&mp3_path, &bytes).await.is_ok() {
                                    has_mp3 = true;
                                    let dir = self.cache_dir.clone();
                                    tokio::task::spawn_blocking(move || {
                                        enforce_cache_limit(&dir, MAX_CACHE_BYTES);
                                    });
                                }
                            }
                        }
                    }
                    Ok(resp) => {
                        logger::log_warn(
                            "TTS",
                            format!("Google TTS HTTP {} — falling back to macOS say", resp.status()),
                        );
                    }
                    Err(err) => {
                        logger::log_warn(
                            "TTS",
                            format!("Google TTS request failed ({err}) — falling back to macOS say"),
                        );
                    }
                }
            }

            if has_mp3 {
                let mut cmd = Command::new("/usr/bin/afplay");
                if (playback_rate - 1.0).abs() > 0.01 {
                    cmd.arg("-r").arg(format!("{playback_rate:.2}"));
                }
                cmd.arg(&mp3_path);
                if let Ok(child) = cmd.spawn() {
                    self.spawn_managed_child(child);
                    return Ok("google-tts".to_string());
                }
            }
        }

        // Offline / long-context fallback: native macOS `say`
        let wpm = (175.0 * playback_rate).round().clamp(90.0, 260.0) as u32;
        let mut cmd = Command::new("/usr/bin/say");
        cmd.arg("-r").arg(wpm.to_string());
        if tl == "en" {
            cmd.arg("-v").arg("Samantha");
        }
        cmd.arg(cleaned);

        match cmd.spawn() {
            Ok(child) => {
                self.spawn_managed_child(child);
                Ok("macos-say".to_string())
            }
            Err(_) => {
                let child = Command::new("/usr/bin/say")
                    .arg("-r")
                    .arg(wpm.to_string())
                    .arg(cleaned)
                    .spawn()
                    .map_err(|e| {
                        let msg = format!("Failed to play speech via macOS say: {e}");
                        logger::log_error("TTS", &msg);
                        msg
                    })?;
                self.spawn_managed_child(child);
                Ok("macos-say-default".to_string())
            }
        }
    }

    #[allow(dead_code)]
    pub async fn speak(
        &self,
        client: &reqwest::Client,
        text: &str,
        lang: &str,
    ) -> Result<String, String> {
        self.speak_with_rate(client, text, lang, None).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fnv1a64_is_deterministic_and_distinct() {
        assert_eq!(fnv1a64(b"en\0resilient"), fnv1a64(b"en\0resilient"));
        assert_ne!(fnv1a64(b"en\0resilient"), fnv1a64(b"en\0ephemeral"));
    }

    #[test]
    fn enforces_lru_cache_limit() {
        let dir = std::env::temp_dir().join(format!("nw_tts_lru_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let f1 = dir.join("a.mp3");
        let f2 = dir.join("b.mp3");
        std::fs::write(&f1, vec![1u8; 600]).unwrap();
        std::thread::sleep(Duration::from_millis(20));
        std::fs::write(&f2, vec![2u8; 600]).unwrap();

        enforce_cache_limit(&dir, 800);
        assert!(!f1.exists(), "oldest mp3 should be evicted");
        assert!(f2.exists(), "newest mp3 should remain");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
