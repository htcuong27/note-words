use serde::Serialize;
use serde_json::{json, Value};

use crate::models::{AuthSession, Word};

pub const DEFAULT_SYNC_API_URL: &str = "https://notewords-api.cuongzhuynh.workers.dev/api/sync";
pub const MAX_D1_BATCH_OPS: usize = 100;

pub fn resolve_sync_api_url() -> String {
    if let Ok(url) = std::env::var("NOTEWORDS_SYNC_API_URL") {
        let trimmed = url.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    if let Some(url) = option_env!("NOTEWORDS_SYNC_API_URL") {
        let trimmed = url.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    DEFAULT_SYNC_API_URL.to_string()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct D1SyncOp {
    pub client_op_id: String,
    #[serde(rename = "type")]
    pub op_type: String,
    pub payload: Value,
}

#[derive(Debug, Clone)]
pub struct D1OpResult {
    pub client_op_id: String,
    pub ok: bool,
    pub code: String,
    pub error: String,
    pub word: Option<Word>,
}

#[derive(Debug, Clone)]
pub struct D1SyncResponse {
    pub results: Vec<D1OpResult>,
    pub upserted: Vec<Word>,
    pub deleted_ids: Vec<String>,
    pub server_time: i64,
    pub full_sync: bool,
}

/// Prefer the 30-day D1 profile token (`nwp1.*`) over a short-lived Google `id_token`.
pub fn resolve_bearer_token(session: &AuthSession) -> String {
    let profile_tok = session.profile_token.trim();
    if !profile_tok.is_empty() {
        return profile_tok.to_string();
    }
    session.id_token.trim().to_string()
}

fn parse_d1_word(value: &Value) -> Option<Word> {
    let id = value.get("id")?.as_str()?.trim().to_string();
    let word = value.get("word")?.as_str()?.trim().to_string();
    if id.is_empty() || word.is_empty() {
        return None;
    }
    Some(Word {
        id,
        word,
        meaning: value.get("meaning").and_then(Value::as_str).unwrap_or("").to_string(),
        context: value.get("context").and_then(Value::as_str).unwrap_or("").to_string(),
        source_url: value.get("sourceUrl").and_then(Value::as_str).unwrap_or("").to_string(),
        created_at: value.get("createdAt").and_then(Value::as_str).unwrap_or("").to_string(),
        repetition: value.get("repetition").and_then(Value::as_i64).unwrap_or(0),
        interval: value.get("interval").and_then(Value::as_i64).unwrap_or(0),
        ease_factor: value.get("easeFactor").and_then(Value::as_f64).unwrap_or(2.5),
        next_review_date: value
            .get("nextReviewDate")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        last_reviewed_at: value
            .get("lastReviewedAt")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        phonetic: value.get("phonetic").and_then(Value::as_str).unwrap_or("").to_string(),
        owner_email: value
            .get("ownerEmail")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        part_of_speech: value
            .get("partOfSpeech")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
    })
}

pub fn parse_d1_sync_response(data: &Value) -> Result<D1SyncResponse, String> {
    if data.get("success").and_then(Value::as_bool) != Some(true) {
        let code = data.get("code").and_then(Value::as_str).unwrap_or("SYNC_ERROR");
        let err = data
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("D1 sync request failed.");
        return Err(format!("[{code}] {err}"));
    }

    let results = data
        .get("results")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|r| D1OpResult {
                    client_op_id: r
                        .get("clientOpId")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    ok: r.get("ok").and_then(Value::as_bool).unwrap_or(false),
                    code: r.get("code").and_then(Value::as_str).unwrap_or("").to_string(),
                    error: r.get("error").and_then(Value::as_str).unwrap_or("").to_string(),
                    word: r.get("item").and_then(parse_d1_word),
                })
                .collect()
        })
        .unwrap_or_default();

    let upserted = data
        .get("upserted")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(parse_d1_word).collect())
        .unwrap_or_default();

    let deleted_ids = data
        .get("deletedIds")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(|s| s.to_string())
                .collect()
        })
        .unwrap_or_default();

    let server_time = data
        .get("serverTime")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let full_sync = data
        .get("fullSync")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    Ok(D1SyncResponse {
        results,
        upserted,
        deleted_ids,
        server_time,
        full_sync,
    })
}

pub async fn sync_delta(
    client: &reqwest::Client,
    session: &AuthSession,
    lang: &str,
    since_ms: i64,
    client_today: &str,
    sm2_mode: &str,
    ops: &[D1SyncOp],
) -> Result<D1SyncResponse, String> {
    let bearer = resolve_bearer_token(session);
    if bearer.is_empty() {
        return Err("[UNAUTHORIZED] Missing D1 profileToken or Google idToken.".to_string());
    }

    let body = json!({
        "lang": lang,
        "since": since_ms.max(0),
        "clientToday": client_today,
        "sm2Mode": sm2_mode,
        "ops": ops,
    });

    let sync_url = resolve_sync_api_url();
    let resp = client
        .post(&sync_url)
        .header("Authorization", format!("Bearer {bearer}"))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("D1 sync network error: {}", crate::gas_client::format_reqwest_error(&e)))?;

    let status = resp.status();
    let json_val: Value = resp
        .json()
        .await
        .map_err(|e| format!("D1 sync invalid JSON ({status}): {e}"))?;

    parse_d1_sync_response(&json_val)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_d1_sync_delta_response() {
        let raw = json!({
            "success": true,
            "action": "SYNC",
            "lang": "English",
            "serverTime": 1734857000000i64,
            "fullSync": false,
            "results": [
                {
                    "clientOpId": "42",
                    "type": "ADD",
                    "ok": true,
                    "item": {
                        "id": "w-1",
                        "word": "resilient",
                        "meaning": "kiên cường",
                        "repetition": 1,
                        "interval": 1,
                        "easeFactor": 2.5,
                        "nextReviewDate": "2026-12-23"
                    }
                }
            ],
            "upserted": [
                {
                    "id": "w-1",
                    "word": "resilient",
                    "meaning": "kiên cường"
                }
            ],
            "deletedIds": ["w-old"]
        });

        let parsed = parse_d1_sync_response(&raw).unwrap();
        assert_eq!(parsed.server_time, 1734857000000);
        assert!(!parsed.full_sync);
        assert_eq!(parsed.results.len(), 1);
        assert_eq!(parsed.results[0].client_op_id, "42");
        assert!(parsed.results[0].ok);
        assert_eq!(parsed.results[0].word.as_ref().unwrap().word, "resilient");
        assert_eq!(parsed.upserted.len(), 1);
        assert_eq!(parsed.deleted_ids, vec!["w-old"]);
    }
}
