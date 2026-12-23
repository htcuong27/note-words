use base64::Engine;
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::time::{timeout, Duration};

use crate::models::AuthSession;

pub const DEFAULT_OAUTH_LOOPBACK_PORT: u16 = 43821;
pub const DEFAULT_PROFILE_API_URL: &str = "https://notewords-api.cuongzhuynh.workers.dev/api/profile";

#[derive(Debug, Clone)]
pub struct CloudUserProfile {
    pub gas_url: String,
    pub default_lang: String,
    pub ui_lang: String,
    pub sync_backend: String,
}

#[derive(Debug, Clone)]
pub struct CloudProfileResponse {
    pub email: String,
    pub profile: Option<CloudUserProfile>,
    pub profile_token: String,
    pub profile_exp: i64,
}

/// Decode a JWT payload (base64url) to extract user email/name/picture/exp/nonce if available.
pub fn parse_jwt_claims(token: &str) -> Option<Value> {
    let parts: Vec<&str> = token.trim().split('.').collect();
    if parts.len() < 2 {
        return None;
    }
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(parts[1])
        .or_else(|_| base64::engine::general_purpose::URL_SAFE.decode(parts[1]))
        .ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// Build an AuthSession from a pasted NoteWords `sessionToken` (`nw1.<b64>.<sig>`) or Google `idToken`.
pub fn build_session_from_raw_token(raw_token: &str) -> Result<AuthSession, String> {
    let trimmed = raw_token.trim();
    if trimmed.is_empty() {
        return Err("Token cannot be empty.".to_string());
    }

    if trimmed.starts_with("nw1.") {
        let claims = parse_jwt_claims(trimmed);
        return Ok(AuthSession {
            session_token: trimmed.to_string(),
            id_token: String::new(),
            access_token: String::new(),
            profile_token: String::new(),
            profile_exp: 0,
            email: claims
                .as_ref()
                .and_then(|c| c.get("email"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_lowercase(),
            name: claims
                .as_ref()
                .and_then(|c| c.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string(),
            picture: claims
                .as_ref()
                .and_then(|c| c.get("picture"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string(),
            exp: claims
                .as_ref()
                .and_then(|c| c.get("exp"))
                .and_then(|v| v.as_i64())
                .unwrap_or(0),
            is_admin: false,
        });
    }

    // Otherwise treat as Google ID token (JWT) or OAuth access token
    let claims = parse_jwt_claims(trimmed);
    let is_jwt = claims.is_some();
    Ok(AuthSession {
        session_token: String::new(),
        id_token: if is_jwt {
            trimmed.to_string()
        } else {
            String::new()
        },
        access_token: if is_jwt {
            String::new()
        } else {
            trimmed.to_string()
        },
        profile_token: String::new(),
        profile_exp: 0,
        email: claims
            .as_ref()
            .and_then(|c| c.get("email"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_lowercase(),
        name: claims
            .as_ref()
            .and_then(|c| c.get("name"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string(),
        picture: claims
            .as_ref()
            .and_then(|c| c.get("picture"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string(),
        exp: claims
            .as_ref()
            .and_then(|c| c.get("exp"))
            .and_then(|v| v.as_i64())
            .unwrap_or(0),
        is_admin: false,
    })
}

/// Start a native macOS browser Google OIDC loopback flow on `http://127.0.0.1:<port>/callback`.
/// Requests `response_type=id_token` with `nonce` & `state` (same OIDC flow as the Chrome Extension),
/// returning a verified Google ID token that works with both Cloudflare D1 `/api/profile` and
/// `backend-gas/Auth.gs` (which exchanges it for a 30-day HMAC-SHA256 `sessionToken`).
pub async fn start_google_loopback_oauth(
    client_id: &str,
    preferred_port: Option<u16>,
    ui_lang: &str,
) -> Result<AuthSession, String> {
    let clean_client_id = client_id.trim();
    if clean_client_id.is_empty() {
        return Err(if ui_lang == "en" {
            "Google OAuth Client ID is required for sign-in.".to_string()
        } else {
            "Cần cấu hình Google OAuth Client ID để đăng nhập.".to_string()
        });
    }

    let port = preferred_port.unwrap_or(DEFAULT_OAUTH_LOOPBACK_PORT);
    let bind_addr = format!("127.0.0.1:{port}");
    let listener = TcpListener::bind(&bind_addr).await.map_err(|e| {
        if ui_lang == "en" {
            format!("Failed to bind local OAuth callback port {port}: {e}")
        } else {
            format!("Không thể mở cổng xác thực cục bộ {port}: {e}")
        }
    })?;
    let actual_port = listener
        .local_addr()
        .map_err(|e| format!("Failed to inspect local port: {e}"))?
        .port();

    let redirect_uri = format!("http://127.0.0.1:{actual_port}/callback");
    let state = uuid::Uuid::new_v4().to_string();
    let nonce = uuid::Uuid::new_v4().simple().to_string();

    let auth_url = format!(
        "https://accounts.google.com/o/oauth2/v2/auth?client_id={}&redirect_uri={}&response_type=id_token&scope={}&state={}&nonce={}&prompt=select_account",
        url::form_urlencoded::byte_serialize(clean_client_id.as_bytes()).collect::<String>(),
        url::form_urlencoded::byte_serialize(redirect_uri.as_bytes()).collect::<String>(),
        url::form_urlencoded::byte_serialize(b"openid email profile").collect::<String>(),
        url::form_urlencoded::byte_serialize(state.as_bytes()).collect::<String>(),
        url::form_urlencoded::byte_serialize(nonce.as_bytes()).collect::<String>(),
    );

    // Open in macOS default browser (RFC 8252 recommended native OAuth flow)
    tokio::process::Command::new("/usr/bin/open")
        .arg(&auth_url)
        .spawn()
        .map_err(|e| format!("Failed to open macOS browser for Google Sign-In: {e}"))?;

    let (title_completing, msg_success, msg_failed) = if ui_lang == "en" {
        (
            "Completing Google Sign-In...",
            "Signed in! You can close this tab and return to NoteWords.",
            "Sign-in was cancelled or failed. Please return to NoteWords.",
        )
    } else {
        (
            "Đang hoàn tất đăng nhập Google...",
            "Đăng nhập thành công! Bạn có thể đóng tab này và quay lại NoteWords.",
            "Đăng nhập bị hủy hoặc thất bại. Vui lòng quay lại NoteWords.",
        )
    };

    // Wait up to 3 minutes for the two-step browser callback:
    // 1) GET /callback (serves tiny HTML bridge that reads URL #fragment and posts to /token)
    // 2) GET /token?id_token=...&state=...
    let deadline = Duration::from_secs(180);
    timeout(deadline, async {
        loop {
            let (mut stream, _) = listener
                .accept()
                .await
                .map_err(|e| format!("OAuth callback accept error: {e}"))?;

            let mut buf = vec![0u8; 16384];
            let n = stream.read(&mut buf).await.unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]);
            let first_line = req.lines().next().unwrap_or("");
            let path = first_line.split_whitespace().nth(1).unwrap_or("/");

            if path.starts_with("/callback") {
                let html = format!(
                    r#"<!doctype html><html><head><meta charset="utf-8"><title>NoteWords Sign-In</title></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Inter',sans-serif;background:#FAF8F4;color:#1C1917;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;">
<div style="text-align:center;max-width:380px;padding:28px;background:#fff;border:1px solid #E5DFD5;border-radius:16px;box-shadow:0 4px 20px rgba(28,25,23,0.06);">
<h2 style="margin:0 0 8px;font-size:20px;font-weight:700;">NoteWords</h2>
<p id="msg" style="color:#57534E;font-size:14px;line-height:1.5;margin:0;">{title_completing}</p>
</div>
<script>
const hash = new URLSearchParams(window.location.hash.slice(1));
const query = new URLSearchParams(window.location.search);
const idToken = hash.get('id_token') || '';
const accessToken = hash.get('access_token') || '';
const st = hash.get('state') || query.get('state') || '';
const err = hash.get('error') || query.get('error') || '';
if (idToken || accessToken) {{
  const params = new URLSearchParams();
  if (idToken) params.set('id_token', idToken);
  if (accessToken) params.set('access_token', accessToken);
  if (st) params.set('state', st);
  fetch('/token?' + params.toString())
    .then(() => {{ document.getElementById('msg').textContent = {msg_success_js}; }});
}} else {{
  fetch('/token?error=' + encodeURIComponent(err || 'missing_token'))
    .then(() => {{ document.getElementById('msg').textContent = {msg_failed_js}; }});
}}
</script></body></html>"#,
                    title_completing = title_completing,
                    msg_success_js = serde_json::to_string(msg_success).unwrap_or_else(|_| "\"Signed in!\"".to_string()),
                    msg_failed_js = serde_json::to_string(msg_failed).unwrap_or_else(|_| "\"Sign-in failed.\"".to_string()),
                );
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    html.len(),
                    html
                );
                let _ = stream.write_all(resp.as_bytes()).await;
                continue;
            }

            if path.starts_with("/token") {
                let full_url = format!("http://127.0.0.1{path}");
                let parsed = url::Url::parse(&full_url).ok();
                let mut id_token = String::new();
                let mut access_token = String::new();
                let mut returned_state = String::new();
                let mut err_param = String::new();

                if let Some(u) = parsed {
                    for (k, v) in u.query_pairs() {
                        match k.as_ref() {
                            "id_token" => id_token = v.to_string(),
                            "access_token" => access_token = v.to_string(),
                            "state" => returned_state = v.to_string(),
                            "error" => err_param = v.to_string(),
                            _ => {}
                        }
                    }
                }

                let ok_resp = "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK";
                let _ = stream.write_all(ok_resp.as_bytes()).await;

                if !err_param.is_empty() {
                    return Err(format!("Google Sign-In failed: {err_param}"));
                }
                if returned_state != state {
                    return Err("OAuth state mismatch. Please try signing in again.".to_string());
                }
                if id_token.is_empty() && access_token.is_empty() {
                    return Err("Google Sign-In did not return a valid token.".to_string());
                }

                let claims = if !id_token.is_empty() {
                    parse_jwt_claims(&id_token)
                } else {
                    None
                };

                if let Some(ref c) = claims {
                    if let Some(claim_nonce) = c.get("nonce").and_then(Value::as_str) {
                        if claim_nonce != nonce {
                            return Err(
                                "Security nonce mismatch. Please try signing in again.".to_string(),
                            );
                        }
                    }
                }

                return Ok(AuthSession {
                    session_token: String::new(),
                    id_token,
                    access_token,
                    profile_token: String::new(),
                    profile_exp: 0,
                    email: claims
                        .as_ref()
                        .and_then(|c| c.get("email"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_lowercase(),
                    name: claims
                        .as_ref()
                        .and_then(|c| c.get("name"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string(),
                    picture: claims
                        .as_ref()
                        .and_then(|c| c.get("picture"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string(),
                    exp: claims
                        .as_ref()
                        .and_then(|c| c.get("exp"))
                        .and_then(Value::as_i64)
                        .unwrap_or(0),
                    is_admin: false,
                });
            }

            let not_found =
                "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            let _ = stream.write_all(not_found.as_bytes()).await;
        }
    })
    .await
    .map_err(|_| {
        if ui_lang == "en" {
            "Google Sign-In timed out. Please try again.".to_string()
        } else {
            "Hết thời gian chờ đăng nhập Google. Vui lòng thử lại.".to_string()
        }
    })?
}

fn parse_cloud_profile_response(json_val: &Value) -> Option<CloudProfileResponse> {
    if json_val.get("ok").and_then(Value::as_bool) != Some(true) {
        return None;
    }

    let profile = json_val.get("profile").and_then(Value::as_object).map(|p| {
        CloudUserProfile {
            gas_url: p
                .get("gasUrl")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string(),
            default_lang: p
                .get("defaultLang")
                .and_then(Value::as_str)
                .unwrap_or("English")
                .trim()
                .to_string(),
            ui_lang: if p.get("uiLang").and_then(Value::as_str) == Some("en") {
                "en".to_string()
            } else {
                "vi".to_string()
            },
            sync_backend: if p.get("syncBackend").and_then(Value::as_str) == Some("d1") {
                "d1".to_string()
            } else {
                "gas".to_string()
            },
        }
    });

    Some(CloudProfileResponse {
        email: json_val
            .get("email")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_lowercase(),
        profile,
        profile_token: json_val
            .get("profileToken")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string(),
        profile_exp: json_val
            .get("profileExp")
            .and_then(Value::as_i64)
            .unwrap_or(0),
    })
}

pub fn resolve_profile_api_url() -> String {
    if let Ok(url) = std::env::var("NOTEWORDS_PROFILE_API_URL") {
        let trimmed = url.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    if let Some(url) = option_env!("NOTEWORDS_PROFILE_API_URL") {
        let trimmed = url.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    DEFAULT_PROFILE_API_URL.to_string()
}

/// Fetch per-user GAS_WEB_APP_URL & preferences from Cloudflare D1 registry (/api/profile).
/// Returns None on any network/backend unavailability (graceful fallback, matching web-app).
pub async fn fetch_cloud_profile(
    client: &reqwest::Client,
    bearer_token: &str,
    profile_api_url: Option<&str>,
) -> Option<CloudProfileResponse> {
    let bearer = bearer_token.trim();
    if bearer.is_empty() {
        return None;
    }
    let fallback_endpoint = resolve_profile_api_url();
    let endpoint = profile_api_url
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback_endpoint.as_str());

    let resp = match client
        .get(endpoint)
        .header("Authorization", format!("Bearer {bearer}"))
        .send()
        .await
    {
        Ok(r) => r,
        Err(err) => {
            crate::logger::log_warn(
                "PROFILE",
                format!(
                    "GET /api/profile failed: {}",
                    crate::gas_client::format_reqwest_error(&err)
                ),
            );
            return None;
        }
    };

    if !resp.status().is_success() {
        crate::logger::log_warn(
            "PROFILE",
            format!("GET /api/profile returned HTTP {}", resp.status()),
        );
        return None;
    }
    let json_val: Value = match resp.json().await {
        Ok(v) => v,
        Err(err) => {
            crate::logger::log_warn(
                "PROFILE",
                format!(
                    "GET /api/profile invalid JSON: {}",
                    crate::gas_client::format_reqwest_error(&err)
                ),
            );
            return None;
        }
    };
    parse_cloud_profile_response(&json_val)
}

/// Normalize sync backend value to `"d1"` or `"gas"`.
pub fn normalize_sync_backend(raw: &str) -> &'static str {
    if raw.trim().eq_ignore_ascii_case("d1") {
        "d1"
    } else {
        "gas"
    }
}

/// Persist per-user GAS_WEB_APP_URL & preferences to Cloudflare D1 registry (/api/profile).
/// Empty `gas_url` is allowed when `sync_backend == "d1"`.
/// Non-fatal if D1 or network is unavailable.
pub async fn save_cloud_profile(
    client: &reqwest::Client,
    bearer_token: &str,
    gas_url: &str,
    default_lang: &str,
    ui_lang: &str,
    sync_backend: &str,
    profile_api_url: Option<&str>,
) -> Option<CloudProfileResponse> {
    let bearer = bearer_token.trim();
    let clean_gas_url = gas_url.trim();
    let clean_sync_backend = normalize_sync_backend(sync_backend);
    if bearer.is_empty() || (clean_gas_url.is_empty() && clean_sync_backend != "d1") {
        return None;
    }
    let fallback_endpoint = resolve_profile_api_url();
    let endpoint = profile_api_url
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback_endpoint.as_str());

    let resp = match client
        .put(endpoint)
        .header("Authorization", format!("Bearer {bearer}"))
        .json(&json!({
            "gasUrl": clean_gas_url,
            "defaultLang": if default_lang.trim().is_empty() { "English" } else { default_lang.trim() },
            "uiLang": if ui_lang == "en" { "en" } else { "vi" },
            "syncBackend": clean_sync_backend,
        }))
        .send()
        .await
    {
        Ok(r) => r,
        Err(err) => {
            crate::logger::log_warn(
                "PROFILE",
                format!(
                    "PUT /api/profile failed: {}",
                    crate::gas_client::format_reqwest_error(&err)
                ),
            );
            return None;
        }
    };

    if !resp.status().is_success() {
        crate::logger::log_warn(
            "PROFILE",
            format!("PUT /api/profile returned HTTP {}", resp.status()),
        );
        return None;
    }
    let json_val: Value = match resp.json().await {
        Ok(v) => v,
        Err(err) => {
            crate::logger::log_warn(
                "PROFILE",
                format!(
                    "PUT /api/profile invalid JSON: {}",
                    crate::gas_client::format_reqwest_error(&err)
                ),
            );
            return None;
        }
    };
    parse_cloud_profile_response(&json_val)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_jwt_claims_and_builds_session() {
        let payload = serde_json::json!({
            "email": "User@Example.com",
            "name": "Test User",
            "picture": "https://example.com/avatar.png",
            "exp": 4_102_444_800i64
        });
        let b64 = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(payload.to_string().as_bytes());
        let fake_jwt = format!("eyJhbGciOiJSUzI1NiJ9.{b64}.signature");

        let session = build_session_from_raw_token(&fake_jwt).unwrap();
        assert_eq!(session.email, "user@example.com");
        assert_eq!(session.name, "Test User");
        assert_eq!(session.picture, "https://example.com/avatar.png");
        assert_eq!(session.id_token, fake_jwt);
        assert!(session.session_token.is_empty());
        assert!(session.should_renew());
    }

    #[test]
    fn builds_nw1_session_token() {
        let payload = serde_json::json!({
            "email": "alice@example.com",
            "name": "Alice",
            "exp": chrono::Utc::now().timestamp() + 20 * 24 * 60 * 60
        });
        let b64 = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(payload.to_string().as_bytes());
        let token = format!("nw1.{b64}.sig");

        let session = build_session_from_raw_token(&token).unwrap();
        assert_eq!(session.session_token, token);
        assert_eq!(session.email, "alice@example.com");
        assert!(!session.should_renew());
    }

    #[test]
    fn parses_cloud_profile_with_d1_backend_and_empty_gas_url() {
        let payload = json!({
            "ok": true,
            "email": "User@Example.com",
            "profileToken": "pt_123",
            "profileExp": 4_102_444_800i64,
            "profile": {
                "gasUrl": "",
                "defaultLang": "Japanese",
                "uiLang": "en",
                "syncBackend": "d1"
            }
        });
        let parsed = parse_cloud_profile_response(&payload).unwrap();
        assert_eq!(parsed.email, "user@example.com");
        assert_eq!(parsed.profile_token, "pt_123");
        assert_eq!(parsed.profile_exp, 4_102_444_800i64);
        let profile = parsed.profile.unwrap();
        assert_eq!(profile.gas_url, "");
        assert_eq!(profile.default_lang, "Japanese");
        assert_eq!(profile.ui_lang, "en");
        assert_eq!(profile.sync_backend, "d1");
    }

    #[test]
    fn normalizes_sync_backend() {
        assert_eq!(normalize_sync_backend("d1"), "d1");
        assert_eq!(normalize_sync_backend(" D1 "), "d1");
        assert_eq!(normalize_sync_backend("gas"), "gas");
        assert_eq!(normalize_sync_backend(""), "gas");
    }
}
