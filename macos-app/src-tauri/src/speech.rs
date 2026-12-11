use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::PathBuf;
use std::process::{Child, Command};
use std::sync::Mutex;
use std::time::Duration;

pub struct SpeechPlayer {
    active_child: Mutex<Option<Child>>,
    cache_dir: PathBuf,
}

impl SpeechPlayer {
    pub fn new() -> Self {
        let cache_dir = std::env::temp_dir().join("notewords-macos-tts");
        let _ = std::fs::create_dir_all(&cache_dir);
        Self {
            active_child: Mutex::new(None),
            cache_dir,
        }
    }

    pub fn stop(&self) {
        if let Ok(mut guard) = self.active_child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }

    fn set_child(&self, child: Child) {
        self.stop();
        if let Ok(mut guard) = self.active_child.lock() {
            *guard = Some(child);
        }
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
        let mut hasher = DefaultHasher::new();
        tl.hash(&mut hasher);
        text.to_lowercase().hash(&mut hasher);
        let hash = hasher.finish();
        self.cache_dir.join(format!("tts_{tl}_{hash:016x}.mp3"))
    }

    /// Speak using Google Translate TTS MP3 (cached on disk, played with macOS `afplay`),
    /// automatically falling back to native macOS `say` when offline or on timeout.
    pub async fn speak(
        &self,
        client: &reqwest::Client,
        text: &str,
        lang: &str,
    ) -> Result<String, String> {
        let cleaned = text.trim();
        if cleaned.is_empty() {
            return Ok("empty".to_string());
        }

        self.stop();

        let tl = Self::google_tts_lang(lang);
        if cleaned.chars().count() <= 180 {
            let mp3_path = self.cache_path(cleaned, tl);
            let mut has_mp3 = mp3_path.exists()
                && std::fs::metadata(&mp3_path)
                    .map(|m| m.len() > 256)
                    .unwrap_or(false);

            if !has_mp3 {
                let encoded: String =
                    url::form_urlencoded::byte_serialize(cleaned.as_bytes()).collect();
                let url = format!(
                    "https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl={tl}&q={encoded}"
                );
                if let Ok(resp) = client
                    .get(&url)
                    .header("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")
                    .timeout(Duration::from_millis(2200))
                    .send()
                    .await
                {
                    if resp.status().is_success() {
                        if let Ok(bytes) = resp.bytes().await {
                            if bytes.len() > 256 && std::fs::write(&mp3_path, &bytes).is_ok() {
                                has_mp3 = true;
                            }
                        }
                    }
                }
            }

            if has_mp3 {
                if let Ok(child) = Command::new("/usr/bin/afplay").arg(&mp3_path).spawn() {
                    self.set_child(child);
                    return Ok("google-tts".to_string());
                }
            }
        }

        // Offline / fallback: native macOS `say`
        let mut cmd = Command::new("/usr/bin/say");
        cmd.arg("-r").arg("175");
        if tl == "en" {
            cmd.arg("-v").arg("Samantha");
        }
        cmd.arg(cleaned);

        match cmd.spawn() {
            Ok(child) => {
                self.set_child(child);
                Ok("macos-say".to_string())
            }
            Err(_) => {
                // Retry without explicit voice in case Samantha is not installed
                let child = Command::new("/usr/bin/say")
                    .arg(cleaned)
                    .spawn()
                    .map_err(|e| format!("Failed to play speech via macOS say: {e}"))?;
                self.set_child(child);
                Ok("macos-say-default".to_string())
            }
        }
    }
}
