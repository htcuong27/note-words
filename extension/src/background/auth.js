/**
 * Google OAuth2 (OpenID Connect ID Token) helper for Chrome Extension (MV3 Service Worker).
 *
 * Uses `chrome.identity.launchWebAuthFlow()` with the user's configured `GOOGLE_CLIENT_ID`
 * (stored in `chrome.storage.sync`) and `chrome.identity.getRedirectURL()`.
 */

import { fetchWithTimeout, normalizeGasUrl } from '../utils/common';

export const AUTH_SESSION_KEY = 'AUTH_SESSION';
export const AUTH_EXPLICIT_SIGN_OUT_KEY = 'AUTH_EXPLICIT_SIGN_OUT';
export const GAS_URLS_BY_EMAIL_KEY = 'GAS_WEB_APP_URLS_BY_EMAIL';
export const SYNC_BACKEND_KEY = 'SYNC_BACKEND';
const DEFAULT_PROFILE_API_URL = 'https://notewords-api.cuongzhuynh.workers.dev/api/profile';
const EXPIRY_BUFFER_SEC = 60;
const SESSION_RENEW_THRESHOLD_SEC = 7 * 24 * 60 * 60; // Renew when < 7 days remain
let inflightProfilePull = null;

export function normalizeSyncBackend(value) {
  return value === 'd1' ? 'd1' : 'gas';
}

function getProfileApiUrl() {
  try {
    const explicit = String(import.meta.env?.VITE_PROFILE_API_URL || '').trim();
    if (explicit) return explicit;
    const base = String(import.meta.env?.VITE_CLOUD_API_BASE || '')
      .trim()
      .replace(/\/+$/, '');
    if (base) return `${base}/api/profile`;
    return DEFAULT_PROFILE_API_URL;
  } catch {
    return DEFAULT_PROFILE_API_URL;
  }
}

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

export function hasAuthToken(session) {
  return Boolean(session && (session.sessionToken || session.idToken || session.profileToken));
}

export function hasD1Token(session) {
  return Boolean(session && (session.profileToken || session.idToken));
}

export function isSessionExpired(session) {
  if (!hasAuthToken(session)) return true;
  const exp = Number(session.exp) || 0;
  if (!exp) return false;
  const nowSec = Math.floor(Date.now() / 1000);
  return exp <= nowSec + EXPIRY_BUFFER_SEC;
}

export function shouldRenewSession(session) {
  if (!hasAuthToken(session) || isSessionExpired(session)) return false;
  if (!session.sessionToken && session.idToken) return true;
  const exp = Number(session.exp) || 0;
  if (!exp) return false;
  const nowSec = Math.floor(Date.now() / 1000);
  return exp - nowSec < SESSION_RENEW_THRESHOLD_SEC;
}

export async function getStoredAuthSession() {
  const data = await chrome.storage.local.get([AUTH_SESSION_KEY]);
  const session = data[AUTH_SESSION_KEY];
  if (!hasAuthToken(session) || isSessionExpired(session)) {
    return null;
  }
  return session;
}

export async function clearStoredAuthSession({ explicit = false } = {}) {
  await chrome.storage.local.remove([AUTH_SESSION_KEY]);
  if (explicit) {
    await chrome.storage.local.set({ [AUTH_EXPLICIT_SIGN_OUT_KEY]: true });
  }
}

export async function isExplicitlySignedOut() {
  const data = await chrome.storage.local.get([AUTH_EXPLICIT_SIGN_OUT_KEY]);
  return Boolean(data[AUTH_EXPLICIT_SIGN_OUT_KEY]);
}

export async function getGasUrlForEmail(email) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const stored = await chrome.storage.sync.get([
    GAS_URLS_BY_EMAIL_KEY,
    'GAS_WEB_APP_URL',
  ]);
  const map =
    stored[GAS_URLS_BY_EMAIL_KEY] &&
    typeof stored[GAS_URLS_BY_EMAIL_KEY] === 'object'
      ? stored[GAS_URLS_BY_EMAIL_KEY]
      : {};

  if (normalizedEmail) {
    if (map[normalizedEmail]) {
      return normalizeGasUrl(map[normalizedEmail]);
    }
    if (Object.keys(map).length === 0) {
      return normalizeGasUrl(stored.GAS_WEB_APP_URL);
    }
    return '';
  }

  return normalizeGasUrl(stored.GAS_WEB_APP_URL);
}

export async function setGasUrlForEmail(email, rawUrl) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const cleanUrl = normalizeGasUrl(rawUrl);
  const stored = await chrome.storage.sync.get([GAS_URLS_BY_EMAIL_KEY]);
  const map =
    stored[GAS_URLS_BY_EMAIL_KEY] &&
    typeof stored[GAS_URLS_BY_EMAIL_KEY] === 'object'
      ? { ...stored[GAS_URLS_BY_EMAIL_KEY] }
      : {};

  if (normalizedEmail) {
    if (cleanUrl) {
      map[normalizedEmail] = cleanUrl;
    } else {
      delete map[normalizedEmail];
    }
  }

  await chrome.storage.sync.set({
    [GAS_URLS_BY_EMAIL_KEY]: map,
    GAS_WEB_APP_URL: cleanUrl,
  });

  return cleanUrl;
}

export async function fetchCloudProfile({ idToken, profileToken } = {}) {
  const bearer = String(profileToken || idToken || '').trim();
  if (!bearer) return null;

  try {
    const response = await fetchWithTimeout(getProfileApiUrl(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${bearer}`,
      },
    });
    if (!response.ok) return null;
    const json = await response.json();
    if (!json || json.ok !== true) return null;
    return {
      email: String(json.email || '').trim().toLowerCase(),
      profile: json.profile || null,
      profileToken: String(json.profileToken || '').trim(),
      profileExp: Number(json.profileExp) || 0,
    };
  } catch {
    return null;
  }
}

/**
 * Pull the signed-in user's cloud profile from `/api/profile`, refresh `profileToken`
 * in `AUTH_SESSION` when returned, and apply changed `syncBackend` / `gasUrl` /
 * `defaultLang` / `uiLang` values into `chrome.storage.sync`.
 */
export async function pullAndApplyCloudProfile({ session } = {}) {
  if (inflightProfilePull) {
    return await inflightProfilePull;
  }

  inflightProfilePull = (async () => {
    const activeSession = session || (await getStoredAuthSession());
    if (!hasD1Token(activeSession)) {
      return { ok: false, skipped: true, changed: false, session: activeSession };
    }

    const cloudRes = await fetchCloudProfile({
      idToken: activeSession.idToken,
      profileToken: activeSession.profileToken,
    });
    if (!cloudRes) {
      return { ok: false, changed: false, session: activeSession };
    }

    let nextSession = activeSession;
    const nextProfileToken = String(cloudRes.profileToken || '').trim();
    const nextProfileExp = Number(cloudRes.profileExp) || 0;
    const nextEmail = String(cloudRes.email || activeSession.email || '')
      .trim()
      .toLowerCase();

    if (
      (nextProfileToken && nextProfileToken !== activeSession.profileToken) ||
      (nextProfileExp && nextProfileExp !== activeSession.profileExp) ||
      (nextEmail && nextEmail !== activeSession.email)
    ) {
      nextSession = {
        ...activeSession,
        email: nextEmail,
        profileToken: nextProfileToken || activeSession.profileToken || '',
        profileExp: nextProfileExp || Number(activeSession.profileExp) || 0,
      };
      await chrome.storage.local.set({ [AUTH_SESSION_KEY]: nextSession });
    }

    const cloudProfile = cloudRes.profile;
    if (!cloudProfile) {
      return {
        ok: true,
        changed: false,
        gasUrlChanged: false,
        session: nextSession,
        profile: null,
        syncUpdates: {},
      };
    }

    const currentSync = await chrome.storage.sync.get([
      SYNC_BACKEND_KEY,
      'GAS_WEB_APP_URL',
      'NOTE_WORD_LANG',
      'UI_LANG',
    ]);

    const syncUpdates = {};
    if (cloudProfile.syncBackend === 'd1' || cloudProfile.syncBackend === 'gas') {
      const nextSyncBackend = normalizeSyncBackend(cloudProfile.syncBackend);
      if (nextSyncBackend !== normalizeSyncBackend(currentSync[SYNC_BACKEND_KEY])) {
        syncUpdates[SYNC_BACKEND_KEY] = nextSyncBackend;
      }
    }

    const nextLang = String(cloudProfile.defaultLang || '').trim();
    if (nextLang && nextLang !== String(currentSync.NOTE_WORD_LANG || '').trim()) {
      syncUpdates.NOTE_WORD_LANG = nextLang;
    }

    const nextUiLang =
      cloudProfile.uiLang === 'en'
        ? 'en'
        : cloudProfile.uiLang === 'vi'
          ? 'vi'
          : '';
    if (nextUiLang && nextUiLang !== currentSync.UI_LANG) {
      syncUpdates.UI_LANG = nextUiLang;
      syncUpdates.UI_LANG_UPDATED_AT = Date.now();
    }

    const nextGasUrl = normalizeGasUrl(cloudProfile.gasUrl || '');
    const currentGasUrl = normalizeGasUrl(currentSync.GAS_WEB_APP_URL);
    let gasUrlChanged = false;
    if (nextGasUrl && nextGasUrl !== currentGasUrl) {
      await setGasUrlForEmail(nextEmail, nextGasUrl);
      gasUrlChanged = true;
    }

    const hasSyncUpdates = Object.keys(syncUpdates).length > 0;
    if (hasSyncUpdates) {
      await chrome.storage.sync.set(syncUpdates);
    }

    return {
      ok: true,
      changed: hasSyncUpdates || gasUrlChanged,
      gasUrlChanged,
      session: nextSession,
      profile: cloudProfile,
      syncUpdates,
    };
  })();

  try {
    return await inflightProfilePull;
  } finally {
    inflightProfilePull = null;
  }
}

export async function saveCloudProfile({
  gasUrl = '',
  defaultLang = 'English',
  uiLang = 'vi',
  syncBackend = 'gas',
  idToken,
  profileToken,
} = {}) {
  const cleanGasUrl = normalizeGasUrl(gasUrl);
  const normalizedBackend = normalizeSyncBackend(syncBackend);
  const storedSession = await getStoredAuthSession();
  const bearer = String(
    profileToken ||
      storedSession?.profileToken ||
      idToken ||
      storedSession?.idToken ||
      ''
  ).trim();
  if (!bearer || (normalizedBackend !== 'd1' && !cleanGasUrl)) return null;

  const payload = {
    defaultLang,
    uiLang,
    syncBackend: normalizedBackend,
  };
  if (cleanGasUrl) {
    payload.gasUrl = cleanGasUrl;
  }

  try {
    const response = await fetchWithTimeout(getProfileApiUrl(), {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${bearer}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    if (!response.ok) return null;
    const json = await response.json();
    if (!json || json.ok !== true) return null;

    if (json.profileToken && storedSession) {
      await chrome.storage.local.set({
        [AUTH_SESSION_KEY]: {
          ...storedSession,
          profileToken: String(json.profileToken).trim(),
          profileExp: Number(json.profileExp) || storedSession.profileExp || 0,
        },
      });
    }

    return {
      email: String(json.email || '').trim().toLowerCase(),
      profile: json.profile || null,
      profileToken: String(json.profileToken || '').trim(),
      profileExp: Number(json.profileExp) || 0,
    };
  } catch {
    return null;
  }
}

/**
 * Exchange a Google `idToken` (or renew an existing `sessionToken`) with GAS `AUTH_ME`
 * for a long-lived HMAC-signed `sessionToken` (default 30 days).
 */
export async function exchangeForBackendSession(gasUrl, currentSession) {
  const cleanUrl = normalizeGasUrl(gasUrl);
  if (!cleanUrl || !hasAuthToken(currentSession)) {
    return { ok: true, session: currentSession };
  }

  const body = { action: 'AUTH_ME' };
  if (currentSession.sessionToken) {
    body.sessionToken = currentSession.sessionToken;
  }
  if (currentSession.idToken) {
    body.idToken = currentSession.idToken;
  }

  try {
    const response = await fetchWithTimeout(cleanUrl, {
      method: 'POST',
      redirect: 'follow',
      credentials: 'omit',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      return { ok: true, session: currentSession };
    }

    const json = await response.json();
    if (!json || json.success === false) {
      if (json?.code === 'UNAUTHORIZED') {
        await clearStoredAuthSession();
        return {
          ok: false,
          code: 'UNAUTHORIZED',
          error: json?.error || 'Session expired. Please sign in again.',
        };
      }
      return { ok: true, session: currentSession };
    }

    const nextSessionToken = String(json.sessionToken || '').trim();
    const nextSessionExp = Number(json.sessionExp) || 0;
    if (!nextSessionToken) {
      // Older GAS deployment without sessionToken support — keep current idToken session
      return { ok: true, session: currentSession };
    }

    const serverUser = json.user || {};
    const upgraded = {
      idToken: '',
      sessionToken: nextSessionToken,
      profileToken: String(currentSession.profileToken || '').trim(),
      profileExp: Number(currentSession.profileExp) || 0,
      email: String(serverUser.email || currentSession.email || '').trim().toLowerCase(),
      name: String(serverUser.name || currentSession.name || '').trim(),
      picture: String(serverUser.picture || currentSession.picture || '').trim(),
      exp: nextSessionExp || Number(currentSession.exp) || 0,
      isAdmin: Boolean(serverUser.isAdmin),
    };

    await chrome.storage.local.set({ [AUTH_SESSION_KEY]: upgraded });
    return { ok: true, session: upgraded };
  } catch {
    // Non-fatal network error: keep using the existing valid token
    return { ok: true, session: currentSession };
  }
}

/**
 * Return a valid auth session, upgrading/renewing the 30-day backend session when needed,
 * or attempting a silent non-interactive Google re-auth if expired.
 */
export async function ensureFreshAuthSession(gasUrl = '') {
  let session = await getStoredAuthSession();
  if (!session) {
    if (await isExplicitlySignedOut()) {
      return null;
    }
    const silentRes = await signInWithGoogle({ interactive: false });
    if (silentRes?.ok && hasAuthToken(silentRes.session)) {
      session = silentRes.session;
    } else {
      return null;
    }
  }

  if (gasUrl && shouldRenewSession(session)) {
    const exchanged = await exchangeForBackendSession(gasUrl, session);
    if (!exchanged.ok) {
      return null;
    }
    session = exchanged.session;
  }

  return session;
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
  const syncData = await chrome.storage.sync.get(['UI_LANG', 'GAS_WEB_APP_URL']);
  const uiLang = syncData.UI_LANG === 'en' ? 'en' : 'vi';
  const gasUrl = normalizeGasUrl(syncData.GAS_WEB_APP_URL);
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
  if (interactive) {
    authUrl.searchParams.set('prompt', 'select_account');
  }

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

  const email = String(claims.email || '').trim().toLowerCase();
  const cloudRes = await fetchCloudProfile({ idToken });
  const cloudProfile = cloudRes?.profile || null;
  const resolvedEmail = cloudRes?.email || email;
  const localGasUrl = await getGasUrlForEmail(resolvedEmail);
  const resolvedGasUrl = normalizeGasUrl(cloudProfile?.gasUrl || localGasUrl);
  const resolvedSyncBackend = normalizeSyncBackend(cloudProfile?.syncBackend);

  const syncUpdates = {
    [SYNC_BACKEND_KEY]: resolvedSyncBackend,
  };
  if (cloudProfile?.defaultLang) {
    syncUpdates.NOTE_WORD_LANG = cloudProfile.defaultLang;
  }
  if (cloudProfile?.uiLang) {
    syncUpdates.UI_LANG = cloudProfile.uiLang;
    syncUpdates.UI_LANG_UPDATED_AT = Date.now();
  }
  await chrome.storage.sync.set(syncUpdates);

  // Always isolate active GAS_WEB_APP_URL to the signed-in account
  await setGasUrlForEmail(resolvedEmail, resolvedGasUrl);

  const session = {
    idToken,
    sessionToken: '',
    profileToken: String(cloudRes?.profileToken || '').trim(),
    profileExp: Number(cloudRes?.profileExp) || 0,
    email: resolvedEmail,
    name: String(claims.name || '').trim(),
    picture: String(claims.picture || '').trim(),
    exp: Number(claims.exp) || 0,
  };

  await chrome.storage.local.set({ [AUTH_SESSION_KEY]: session });
  await chrome.storage.local.remove([AUTH_EXPLICIT_SIGN_OUT_KEY]);

  // Backfill D1 registry if user already had a local GAS URL for this email
  if (resolvedGasUrl && !cloudProfile?.gasUrl && cloudRes?.profileToken) {
    const currentSync = await chrome.storage.sync.get([
      'NOTE_WORD_LANG',
      'UI_LANG',
    ]);
    await saveCloudProfile({
      gasUrl: resolvedGasUrl,
      defaultLang: currentSync.NOTE_WORD_LANG || 'English',
      uiLang: currentSync.UI_LANG === 'en' ? 'en' : 'vi',
      syncBackend: resolvedSyncBackend,
      profileToken: cloudRes.profileToken,
    });
  }

  if (resolvedGasUrl) {
    const exchanged = await exchangeForBackendSession(resolvedGasUrl, session);
    if (!exchanged.ok) {
      return exchanged;
    }
    return {
      ok: true,
      session: exchanged.session,
      gasUrl: resolvedGasUrl,
      syncBackend: resolvedSyncBackend,
    };
  }

  return { ok: true, session, gasUrl: '', syncBackend: resolvedSyncBackend };
}
