use serde_json::{json, Value};

use crate::models::{
    AddWordInput, AuthSession, BackfillPosResult, EditWordInput, Sm2Result, Word,
};

#[derive(Debug, Clone)]
pub struct GasAuthResponse {
    pub session: AuthSession,
}

/// Returns true when the GAS backend does not support a newer Wave 2/3 action
/// (e.g. `BATCH_SYNC` or `SYNC_DELTA`), allowing graceful fallback to legacy actions.
pub fn is_invalid_action_error(err: &str) -> bool {
    let upper = err.trim().to_uppercase();
    upper.starts_with("[INVALID_ACTION]")
        || upper.contains("UNKNOWN ACTION")
        || upper.contains("INVALID ACTION")
        || upper.contains("UNSUPPORTED POST ACTION")
        || upper.contains("UNSUPPORTED ACTION")
}

#[derive(Debug, Clone)]
pub struct BatchSyncOp {
    pub client_op_id: String,
    pub op_type: String,
    pub payload: Value,
}

#[derive(Debug, Clone)]
pub struct BatchSyncItemResult {
    pub client_op_id: String,
    pub ok: bool,
    pub word: Option<Word>,
    pub code: String,
    pub error: String,
}

#[derive(Debug, Clone)]
pub struct BatchSyncResponse {
    pub results: Vec<BatchSyncItemResult>,
    #[allow(dead_code)]
    pub server_time: String,
}

#[derive(Debug, Clone)]
pub struct SyncDeltaResponse {
    pub upserted: Vec<Word>,
    pub deleted_ids: Vec<String>,
    pub server_time: String,
    pub full_sync: bool,
}

/// Returns true for deterministic GAS errors where retrying the exact same
/// queued mutation will never succeed (e.g., word already deleted on server,
/// malformed payload, or duplicate-word rename conflict).
pub fn is_terminal_sync_error(err: &str) -> bool {
    let trimmed = err.trim();
    trimmed.starts_with("[NOT_FOUND]")
        || trimmed.starts_with("[BAD_REQUEST]")
        || trimmed.starts_with("[CONFLICT]")
}

/// Format a `reqwest::Error` with category flags and the full `source()` chain
/// so DNS, TLS, proxy, and timeout failures are directly diagnosable.
pub fn format_reqwest_error(err: &reqwest::Error) -> String {
    let mut flags = Vec::new();
    if err.is_timeout() {
        flags.push("timeout");
    }
    if err.is_connect() {
        flags.push("connect");
    }
    if err.is_redirect() {
        flags.push("redirect");
    }
    if err.is_request() {
        flags.push("request");
    }

    let mut msg = if flags.is_empty() {
        err.to_string()
    } else {
        format!("[{}] {err}", flags.join(","))
    };

    let mut source = std::error::Error::source(err);
    while let Some(cause) = source {
        let cause_str = cause.to_string();
        if !cause_str.is_empty() && !msg.contains(&cause_str) {
            msg.push_str(" | caused by: ");
            msg.push_str(&cause_str);
        }
        source = cause.source();
    }

    msg
}

pub fn validate_gas_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("GAS Web App URL cannot be empty.".to_string());
    }
    let parsed = url::Url::parse(trimmed).map_err(|_| "Invalid URL format.".to_string())?;
    if parsed.scheme() != "https" {
        return Err("GAS Web App URL must start with https://".to_string());
    }
    Ok(trimmed.trim_end_matches('/').to_string())
}

async fn post_gas(
    client: &reqwest::Client,
    gas_url: &str,
    mut payload: Value,
    session: &AuthSession,
) -> Result<Value, String> {
    let url = validate_gas_url(gas_url)?;
    if let Some(obj) = payload.as_object_mut() {
        if !session.session_token.trim().is_empty() {
            obj.insert(
                "sessionToken".to_string(),
                Value::String(session.session_token.trim().to_string()),
            );
        }
        if !session.id_token.trim().is_empty() {
            obj.insert(
                "idToken".to_string(),
                Value::String(session.id_token.trim().to_string()),
            );
        }
        if !session.access_token.trim().is_empty() {
            obj.insert(
                "accessToken".to_string(),
                Value::String(session.access_token.trim().to_string()),
            );
        }
    }

    let body = serde_json::to_string(&payload)
        .map_err(|e| format!("Failed to encode GAS payload: {e}"))?;

    // NoteWords GAS CORS/POST convention: Content-Type: text/plain;charset=utf-8
    let resp = client
        .post(&url)
        .header("Content-Type", "text/plain;charset=utf-8")
        .body(body)
        .send()
        .await
        .map_err(|e| format!("Failed to reach Google Apps Script: {}", format_reqwest_error(&e)))?;

    let status = resp.status();
    if !status.is_success() {
        return Err(format!("GAS server returned HTTP {}", status.as_u16()));
    }

    let text = resp
        .text()
        .await
        .map_err(|e| format!("Failed to read GAS response: {e}"))?;

    let json_val: Value = serde_json::from_str(&text).map_err(|_| {
        "Invalid JSON from Google Apps Script. Verify Web App URL and \"Anyone\" access."
            .to_string()
    })?;

    if json_val.get("success").and_then(Value::as_bool) == Some(false) {
        let code = json_val
            .get("code")
            .and_then(Value::as_str)
            .unwrap_or("GAS_ERROR");
        let msg = json_val
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("Google Apps Script request failed.");
        return Err(format!("[{code}] {msg}"));
    }

    Ok(json_val)
}

pub async fn auth_me(
    client: &reqwest::Client,
    gas_url: &str,
    session: &AuthSession,
) -> Result<GasAuthResponse, String> {
    let val = post_gas(client, gas_url, json!({ "action": "AUTH_ME" }), session).await?;
    let user = val.get("user").cloned().unwrap_or(Value::Null);
    let session_token = val
        .get("sessionToken")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let session_exp = val.get("sessionExp").and_then(Value::as_i64).unwrap_or(0);

    let next_session = AuthSession {
        session_token: if !session_token.is_empty() {
            session_token.clone()
        } else {
            session.session_token.clone()
        },
        id_token: if !session_token.is_empty() {
            String::new()
        } else {
            session.id_token.clone()
        },
        access_token: if !session_token.is_empty() {
            String::new()
        } else {
            session.access_token.clone()
        },
        profile_token: session.profile_token.clone(),
        profile_exp: session.profile_exp,
        email: user
            .get("email")
            .and_then(Value::as_str)
            .unwrap_or(&session.email)
            .trim()
            .to_lowercase(),
        name: user
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or(&session.name)
            .trim()
            .to_string(),
        picture: user
            .get("picture")
            .and_then(Value::as_str)
            .unwrap_or(&session.picture)
            .trim()
            .to_string(),
        exp: if session_exp > 0 {
            session_exp
        } else {
            session.exp
        },
        is_admin: user
            .get("isAdmin")
            .and_then(Value::as_bool)
            .unwrap_or(session.is_admin),
    };

    Ok(GasAuthResponse {
        session: next_session,
    })
}

pub async fn get_words(
    client: &reqwest::Client,
    gas_url: &str,
    session: &AuthSession,
    lang: &str,
) -> Result<Vec<Word>, String> {
    let val = post_gas(
        client,
        gas_url,
        json!({
            "action": "GET_WORDS",
            "lang": lang,
            "dueOnly": false,
        }),
        session,
    )
    .await?;

    let data = val.get("data").cloned().unwrap_or_else(|| json!([]));
    serde_json::from_value(data).map_err(|e| format!("Failed to parse words from GAS: {e}"))
}

pub async fn sync_delta(
    client: &reqwest::Client,
    gas_url: &str,
    session: &AuthSession,
    lang: &str,
    since: &str,
    client_today: &str,
) -> Result<SyncDeltaResponse, String> {
    let val = post_gas(
        client,
        gas_url,
        json!({
            "action": "SYNC_DELTA",
            "lang": lang,
            "since": since,
            "clientToday": client_today,
        }),
        session,
    )
    .await?;

    let data = val.get("data").unwrap_or(&val);
    let upserted: Vec<Word> = serde_json::from_value(
        data.get("upserted").cloned().unwrap_or_else(|| json!([])),
    )
    .map_err(|e| format!("Failed to parse SYNC_DELTA upserted words: {e}"))?;
    let deleted_ids: Vec<String> = serde_json::from_value(
        data.get("deletedIds").cloned().unwrap_or_else(|| json!([])),
    )
    .unwrap_or_default();
    let server_time = data
        .get("serverTime")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let full_sync = data
        .get("fullSync")
        .and_then(Value::as_bool)
        .unwrap_or(since.trim().is_empty());

    Ok(SyncDeltaResponse {
        upserted,
        deleted_ids,
        server_time,
        full_sync,
    })
}

pub async fn batch_sync(
    client: &reqwest::Client,
    gas_url: &str,
    session: &AuthSession,
    lang: &str,
    client_today: &str,
    ops: &[BatchSyncOp],
) -> Result<BatchSyncResponse, String> {
    let ops_json: Vec<Value> = ops
        .iter()
        .map(|op| {
            json!({
                "clientOpId": op.client_op_id,
                "type": op.op_type,
                "payload": op.payload,
            })
        })
        .collect();

    let val = post_gas(
        client,
        gas_url,
        json!({
            "action": "BATCH_SYNC",
            "lang": lang,
            "clientToday": client_today,
            "ops": ops_json,
        }),
        session,
    )
    .await?;

    let data = val.get("data").unwrap_or(&val);
    let server_time = data
        .get("serverTime")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    let mut results = Vec::new();
    if let Some(arr) = data.get("results").and_then(Value::as_array) {
        for item in arr {
            let client_op_id = item
                .get("clientOpId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let ok = item.get("ok").and_then(Value::as_bool).unwrap_or(false);
            let word = item
                .get("word")
                .and_then(|w| serde_json::from_value::<Word>(w.clone()).ok());
            let code = item
                .get("code")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let error = item
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            results.push(BatchSyncItemResult {
                client_op_id,
                ok,
                word,
                code,
                error,
            });
        }
    }

    Ok(BatchSyncResponse {
        results,
        server_time,
    })
}

pub async fn add_word(
    client: &reqwest::Client,
    gas_url: &str,
    session: &AuthSession,
    lang: &str,
    input: &AddWordInput,
) -> Result<Word, String> {
    let val = post_gas(
        client,
        gas_url,
        json!({
            "action": "ADD_WORD",
            "lang": lang,
            "word": input.word.trim(),
            "meaning": input.meaning.trim(),
            "context": input.context.trim(),
            "sourceUrl": input.source_url.trim(),
            "phonetic": input.phonetic.trim(),
            "partOfSpeech": input.part_of_speech.trim(),
        }),
        session,
    )
    .await?;

    let data = val
        .get("data")
        .cloned()
        .ok_or_else(|| "GAS ADD_WORD returned empty data".to_string())?;
    serde_json::from_value(data).map_err(|e| format!("Failed to parse added word: {e}"))
}

pub async fn update_review(
    client: &reqwest::Client,
    gas_url: &str,
    session: &AuthSession,
    lang: &str,
    id: &str,
    sm2: &Sm2Result,
    quality: i32,
) -> Result<Option<Word>, String> {
    let val = post_gas(
        client,
        gas_url,
        json!({
            "action": "UPDATE_REVIEW",
            "lang": lang,
            "id": id,
            "repetition": sm2.repetition,
            "interval": sm2.interval,
            "easeFactor": sm2.ease_factor,
            "nextReviewDate": sm2.next_review_date,
            "lastReviewedAt": sm2.last_reviewed_at,
            "quality": quality,
        }),
        session,
    )
    .await?;

    match val.get("data") {
        Some(data) if !data.is_null() => Ok(serde_json::from_value(data.clone()).ok()),
        _ => Ok(None),
    }
}

pub async fn edit_word(
    client: &reqwest::Client,
    gas_url: &str,
    session: &AuthSession,
    lang: &str,
    input: &EditWordInput,
) -> Result<Option<Word>, String> {
    // GAS treats explicit null as an edit. Omit fields that should stay unchanged.
    let mut payload = serde_json::to_value(input).map_err(|e| e.to_string())?;
    if let Some(fields) = payload.as_object_mut() {
        fields.retain(|_, value| !value.is_null());
    }
    payload["action"] = json!("EDIT_WORD");
    payload["lang"] = json!(lang);
    let val = post_gas(client, gas_url, payload, session).await?;

    match val.get("data") {
        Some(data) if !data.is_null() => Ok(serde_json::from_value(data.clone()).ok()),
        _ => Ok(None),
    }
}

pub async fn delete_word(
    client: &reqwest::Client,
    gas_url: &str,
    session: &AuthSession,
    lang: &str,
    id: &str,
) -> Result<(), String> {
    let _ = post_gas(
        client,
        gas_url,
        json!({
            "action": "DELETE_WORD",
            "lang": lang,
            "id": id,
        }),
        session,
    )
    .await?;
    Ok(())
}

pub async fn backfill_pos(
    client: &reqwest::Client,
    gas_url: &str,
    session: &AuthSession,
    lang: &str,
    limit: usize,
) -> Result<(BackfillPosResult, Vec<(String, String)>), String> {
    let val = post_gas(
        client,
        gas_url,
        json!({
            "action": "BACKFILL_POS",
            "lang": lang,
            "limit": limit,
            "skipIds": [],
        }),
        session,
    )
    .await?;

    let data = val.get("data").cloned().unwrap_or_else(|| json!({}));
    let updated_count = data
        .get("updatedCount")
        .and_then(Value::as_u64)
        .unwrap_or(0) as usize;
    let checked_count = data
        .get("checkedCount")
        .and_then(Value::as_u64)
        .unwrap_or(0) as usize;
    let remaining_count = data
        .get("remainingCount")
        .and_then(Value::as_u64)
        .unwrap_or(0) as usize;

    let mut pairs = Vec::new();
    if let Some(items) = data.get("updatedItems").and_then(Value::as_array) {
        for item in items {
            if let (Some(id), Some(pos)) = (
                item.get("id").and_then(Value::as_str),
                item.get("partOfSpeech").and_then(Value::as_str),
            ) {
                pairs.push((id.to_string(), pos.to_string()));
            }
        }
    }

    Ok((
        BackfillPosResult {
            updated_count,
            checked_count,
            remaining_count,
        },
        pairs,
    ))
}

/// Best-effort EN -> VI translation for Local-Only mode (when GAS backend is not connected).
pub async fn translate_en_to_vi(client: &reqwest::Client, text: &str) -> String {
    let cleaned = text.trim();
    if cleaned.is_empty() {
        return String::new();
    }
    let encoded: String = url::form_urlencoded::byte_serialize(cleaned.as_bytes()).collect();
    let url = format!(
        "https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=vi&dt=t&q={encoded}"
    );
    let Ok(resp) = client.get(&url).send().await else {
        return String::new();
    };
    if !resp.status().is_success() {
        return String::new();
    }
    let Ok(val) = resp.json::<Value>().await else {
        return String::new();
    };
    let mut out = String::new();
    if let Some(sentences) = val.get(0).and_then(Value::as_array) {
        for part in sentences {
            if let Some(chunk) = part.get(0).and_then(Value::as_str) {
                out.push_str(chunk);
            }
        }
    }
    out.trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_terminal_vs_retryable_sync_errors() {
        assert!(is_terminal_sync_error("[NOT_FOUND] Word not found with id: abc"));
        assert!(is_terminal_sync_error("[BAD_REQUEST] Field \"id\" is required."));
        assert!(is_terminal_sync_error("[CONFLICT] Word \"test\" already exists."));

        assert!(!is_terminal_sync_error("[UNAUTHORIZED] Session has expired."));
        assert!(!is_terminal_sync_error("[FORBIDDEN] Account not authorized."));
        assert!(!is_terminal_sync_error("[INTERNAL_ERROR] Script timeout"));
        assert!(!is_terminal_sync_error("Failed to reach Google Apps Script: dns error"));
        assert!(!is_terminal_sync_error("GAS server returned HTTP 503"));

        assert!(is_invalid_action_error("[INVALID_ACTION] Unknown action"));
        assert!(is_invalid_action_error("[BAD_REQUEST] Unsupported POST action: SYNC_DELTA"));
        assert!(is_invalid_action_error("[BAD_REQUEST] Unsupported action: BATCH_SYNC"));
        assert!(!is_invalid_action_error("[UNAUTHORIZED] Session has expired."));
    }
}
