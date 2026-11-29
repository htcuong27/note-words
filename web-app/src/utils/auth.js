/**
 * Google Sign-In (Google Identity Services) & Auth Session helpers for NoteWords Web App.
 *
 * - Reads Google OAuth Client ID from Vite build env (`VITE_GOOGLE_CLIENT_ID`) — never shown
 *   as an end-user input in Settings and never hardcoded in source control.
 * - Stores the signed-in Google ID token + decoded profile in localStorage until expiry (`exp`).
 */

export const AUTH_STORAGE_KEYS = {
  AUTH_SESSION: 'NOTE_WORD_AUTH_SESSION_V1',
};

const EXPIRY_BUFFER_SEC = 60;
const SESSION_RENEW_THRESHOLD_SEC = 7 * 24 * 60 * 60; // Renew when < 7 days remain
const authListeners = new Set();

function notifyAuthListeners(session) {
  authListeners.forEach((listener) => {
    try {
      listener(session);
    } catch {
      // Ignore subscriber errors
    }
  });
}

export function subscribeAuthChange(listener) {
  authListeners.add(listener);
  return () => authListeners.delete(listener);
}

export function getGoogleClientId() {
  try {
    return String(import.meta.env?.VITE_GOOGLE_CLIENT_ID || '').trim();
  } catch {
    return '';
  }
}

/**
 * Decode a JWT payload (base64url) safely in the browser for UI display & expiry checks.
 */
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
  return Boolean(session && (session.sessionToken || session.idToken));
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
  // Upgrade legacy 1-hour idToken-only sessions to a 30-day backend sessionToken
  if (!session.sessionToken && session.idToken) return true;
  const exp = Number(session.exp) || 0;
  if (!exp) return false;
  const nowSec = Math.floor(Date.now() / 1000);
  return exp - nowSec < SESSION_RENEW_THRESHOLD_SEC;
}

export function getAuthSession() {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEYS.AUTH_SESSION);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!hasAuthToken(parsed) || isSessionExpired(parsed)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function getValidAuthCredentials() {
  const session = getAuthSession();
  if (!session) return null;
  return {
    sessionToken: String(session.sessionToken || '').trim(),
    idToken: String(session.idToken || '').trim(),
  };
}

export function getValidIdToken() {
  const session = getAuthSession();
  return session ? session.idToken || '' : '';
}

export function saveAuthSessionFromIdToken(idToken, authResult = null, profileAuth = null) {
  const cleanIdToken = String(idToken || '').trim();
  const serverUser = authResult?.user || authResult || null;
  const sessionToken = String(authResult?.sessionToken || '').trim();
  const sessionExp = Number(authResult?.sessionExp) || 0;

  if (!sessionToken && !cleanIdToken) return null;

  const claims = cleanIdToken ? parseJwtPayload(cleanIdToken) || {} : {};
  const existing = getAuthSession();
  const profileToken = String(
    profileAuth?.profileToken || authResult?.profileToken || existing?.profileToken || ''
  ).trim();
  const profileExp = Number(
    profileAuth?.profileExp || authResult?.profileExp || existing?.profileExp || 0
  );

  const session = {
    idToken: sessionToken ? '' : cleanIdToken,
    sessionToken,
    profileToken,
    profileExp,
    email: String(serverUser?.email || claims.email || '').trim().toLowerCase(),
    name: String(serverUser?.name || claims.name || '').trim(),
    picture: String(serverUser?.picture || claims.picture || '').trim(),
    exp: sessionToken ? sessionExp : Number(claims.exp) || 0,
    isAdmin: Boolean(serverUser?.isAdmin),
  };

  try {
    localStorage.setItem(AUTH_STORAGE_KEYS.AUTH_SESSION, JSON.stringify(session));
  } catch {
    // Ignore storage errors
  }
  notifyAuthListeners(session);
  return session;
}

export function saveRefreshedSession(authResult, currentSession = null) {
  const sessionToken = String(authResult?.sessionToken || '').trim();
  const sessionExp = Number(authResult?.sessionExp) || 0;
  if (!sessionToken) return currentSession;

  const serverUser = authResult?.user || null;
  const base = currentSession || getAuthSession() || {};
  const session = {
    idToken: '',
    sessionToken,
    profileToken: String(base.profileToken || '').trim(),
    profileExp: Number(base.profileExp) || 0,
    email: String(serverUser?.email || base.email || '').trim().toLowerCase(),
    name: String(serverUser?.name || base.name || '').trim(),
    picture: String(serverUser?.picture || base.picture || '').trim(),
    exp: sessionExp || Number(base.exp) || 0,
    isAdmin:
      serverUser?.isAdmin !== undefined
        ? Boolean(serverUser.isAdmin)
        : Boolean(base.isAdmin),
  };

  try {
    localStorage.setItem(AUTH_STORAGE_KEYS.AUTH_SESSION, JSON.stringify(session));
  } catch {
    // Ignore storage errors
  }
  notifyAuthListeners(session);
  return session;
}

export function updateSessionProfileToken(profileToken, profileExp = 0) {
  const cleanToken = String(profileToken || '').trim();
  if (!cleanToken) return null;
  const current = getAuthSession();
  if (!current) return null;
  const next = {
    ...current,
    profileToken: cleanToken,
    profileExp: Number(profileExp) || current.profileExp || 0,
  };
  try {
    localStorage.setItem(AUTH_STORAGE_KEYS.AUTH_SESSION, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
  notifyAuthListeners(next);
  return next;
}

export function clearAuthSession() {
  try {
    localStorage.removeItem(AUTH_STORAGE_KEYS.AUTH_SESSION);
  } catch {
    // Ignore storage errors
  }
  try {
    window.google?.accounts?.id?.disableAutoSelect?.();
  } catch {
    // Ignore GIS errors
  }
  notifyAuthListeners(null);
}
