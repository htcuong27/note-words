use serde::{Deserialize, Serialize};

#[cfg(not(test))]
const KEYCHAIN_SERVICE: &str = "com.notewords.macos";
#[cfg(not(test))]
const KEYCHAIN_ACCOUNT: &str = "auth_tokens";

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SecretTokens {
    #[serde(default)]
    pub session_token: String,
    #[serde(default)]
    pub id_token: String,
    #[serde(default)]
    pub access_token: String,
    #[serde(default)]
    pub profile_token: String,
}

impl SecretTokens {
    pub fn is_empty(&self) -> bool {
        self.session_token.trim().is_empty()
            && self.id_token.trim().is_empty()
            && self.access_token.trim().is_empty()
            && self.profile_token.trim().is_empty()
    }
}

#[cfg(not(test))]
mod backend {
    use super::*;

    fn entry() -> Result<keyring::Entry, String> {
        keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT)
            .map_err(|e| format!("Failed to initialize macOS Keychain entry: {e}"))
    }

    pub fn save_tokens(tokens: &SecretTokens) -> Result<(), String> {
        if tokens.is_empty() {
            return delete_tokens();
        }
        let raw = serde_json::to_string(tokens)
            .map_err(|e| format!("Failed to serialize auth tokens: {e}"))?;
        let entry = entry()?;
        entry
            .set_password(&raw)
            .map_err(|e| format!("Failed to save auth tokens to macOS Keychain: {e}"))
    }

    pub fn load_tokens() -> Result<Option<SecretTokens>, String> {
        let entry = entry()?;
        match entry.get_password() {
            Ok(raw) => {
                let parsed: SecretTokens = serde_json::from_str(&raw)
                    .map_err(|e| format!("Failed to parse Keychain auth tokens: {e}"))?;
                Ok(Some(parsed))
            }
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(format!("Failed to read auth tokens from macOS Keychain: {e}")),
        }
    }

    pub fn delete_tokens() -> Result<(), String> {
        let entry = entry()?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(format!(
                "Failed to delete auth tokens from macOS Keychain: {e}"
            )),
        }
    }
}

#[cfg(test)]
mod backend {
    use super::*;
    use std::sync::{Mutex, OnceLock};

    fn store() -> &'static Mutex<Option<SecretTokens>> {
        static TEST_KEYCHAIN: OnceLock<Mutex<Option<SecretTokens>>> = OnceLock::new();
        TEST_KEYCHAIN.get_or_init(|| Mutex::new(None))
    }

    pub fn save_tokens(tokens: &SecretTokens) -> Result<(), String> {
        let mut guard = store().lock().map_err(|_| "Test keychain mutex poisoned")?;
        if tokens.is_empty() {
            *guard = None;
        } else {
            *guard = Some(tokens.clone());
        }
        Ok(())
    }

    pub fn load_tokens() -> Result<Option<SecretTokens>, String> {
        let guard = store().lock().map_err(|_| "Test keychain mutex poisoned")?;
        Ok(guard.clone())
    }

    pub fn delete_tokens() -> Result<(), String> {
        let mut guard = store().lock().map_err(|_| "Test keychain mutex poisoned")?;
        *guard = None;
        Ok(())
    }
}

pub fn save_tokens(tokens: &SecretTokens) -> Result<(), String> {
    backend::save_tokens(tokens)
}

pub fn load_tokens() -> Result<Option<SecretTokens>, String> {
    backend::load_tokens()
}

pub fn delete_tokens() -> Result<(), String> {
    backend::delete_tokens()
}
