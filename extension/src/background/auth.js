/**
 * Google OAuth2 (OpenID Connect ID Token) helper for Chrome Extension (MV3 Service Worker).
 *
 * Uses `chrome.identity.launchWebAuthFlow()` with the user's configured `GOOGLE_CLIENT_ID`
 * (stored in `chrome.storage.sync`) and `chrome.identity.getRedirectURL()`.
 */

export const AUTH_SESSION_KEY = 'AUTH_SESSION';
const EXPIRY_BUFFER_SEC = 60;

export function parseJwtPayload(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length < 2) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const decoded = new TextDecoder().decode(bytes);
    return JSON.parse(decoded);
  } catch {
    return null;
  }
}

export function isSessionExpired(session) {
  if (!session || !session.idToken) return true;
  const exp = Number(session.exp) || 0;
  if (!exp) return false;
  const nowSec = Math.floor(Date.now() / 1000);
  return exp <= nowSec + EXPIRY_BUFFER_SEC;
}

export async function getStoredAuthSession() {
  const data = await chrome.storage.local.get([AUTH_SESSION_KEY]);
  const session = data[AUTH_SESSION_KEY];
  if (!session || !session.idToken || isSessionExpired(session)) {
    return null;
  }
  return session;
}

export async function clearStoredAuthSession() {
  await chrome.storage.local.remove([AUTH_SESSION_KEY]);
}

function generateNonce() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Launch Google OAuth2 web auth flow to obtain an OpenID Connect `id_token`.
 * Reads `VITE_GOOGLE_CLIENT_ID` from build environment (no user-facing Client ID setting).
 */
export async function signInWithGoogle({ interactive = true } = {}) {
  const syncData = await chrome.storage.sync.get(['UI_LANG']);
  const uiLang = syncData.UI_LANG === 'en' ? 'en' : 'vi';
  const clientId = String(import.meta.env?.VITE_GOOGLE_CLIENT_ID || '').trim();

  if (!clientId) {
    return {
      ok: false,
      code: 'MISSING_CLIENT_ID',
      error:
        uiLang === 'en'
          ? 'Extension build is missing VITE_GOOGLE_CLIENT_ID.'
          : 'Bản build Extension chưa cấu hình biến môi trường VITE_GOOGLE_CLIENT_ID.',
    };
  }

  const redirectUri = chrome.identity.getRedirectURL();
  const nonce = generateNonce();
  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'id_token');
  authUrl.searchParams.set('scope', 'openid email profile');
  authUrl.searchParams.set('nonce', nonce);
  authUrl.searchParams.set('prompt', 'select_account');

  let responseUrl;
  try {
    responseUrl = await chrome.identity.launchWebAuthFlow({
      url: authUrl.toString(),
      interactive,
    });
  } catch (err) {
    return {
      ok: false,
      code: 'AUTH_CANCELLED',
      error:
        err?.message ||
        (uiLang === 'en'
          ? 'Google sign-in was cancelled or failed.'
          : 'Đăng nhập Google bị hủy hoặc thất bại.'),
    };
  }

  if (!responseUrl) {
    return {
      ok: false,
      code: 'AUTH_FAILED',
      error:
        uiLang === 'en'
          ? 'No redirect URL received from Google.'
          : 'Không nhận được phản hồi đăng nhập từ Google.',
    };
  }

  const hash = responseUrl.includes('#') ? responseUrl.split('#')[1] : '';
  const params = new URLSearchParams(hash);
  const idToken = String(params.get('id_token') || '').trim();
  const authErr = params.get('error');

  if (authErr || !idToken) {
    return {
      ok: false,
      code: 'AUTH_FAILED',
      error:
        authErr ||
        (uiLang === 'en'
          ? 'Google did not return an ID token.'
          : 'Google không trả về ID token hợp lệ.'),
    };
  }

  const claims = parseJwtPayload(idToken) || {};
  if (claims.nonce && claims.nonce !== nonce) {
    return {
      ok: false,
      code: 'AUTH_FAILED',
      error:
        uiLang === 'en'
          ? 'Security nonce mismatch. Please try signing in again.'
          : 'Lỗi xác thực bảo mật (nonce). Vui lòng đăng nhập lại.',
    };
  }

  const session = {
    idToken,
    email: String(claims.email || '').trim().toLowerCase(),
    name: String(claims.name || '').trim(),
    picture: String(claims.picture || '').trim(),
    exp: Number(claims.exp) || 0,
  };

  await chrome.storage.local.set({ [AUTH_SESSION_KEY]: session });
  return { ok: true, session };
}
