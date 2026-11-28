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

export function isSessionExpired(session) {
  if (!session || !session.idToken) return true;
  const exp = Number(session.exp) || 0;
  if (!exp) return false;
  const nowSec = Math.floor(Date.now() / 1000);
  return exp <= nowSec + EXPIRY_BUFFER_SEC;
}

export function getAuthSession() {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEYS.AUTH_SESSION);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.idToken || isSessionExpired(parsed)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function getValidIdToken() {
  const session = getAuthSession();
  return session ? session.idToken : '';
}

export function saveAuthSessionFromIdToken(idToken, serverUser = null) {
  const cleanToken = String(idToken || '').trim();
  if (!cleanToken) return null;

  const claims = parseJwtPayload(cleanToken) || {};
  const session = {
    idToken: cleanToken,
    email: String(serverUser?.email || claims.email || '').trim().toLowerCase(),
    name: String(serverUser?.name || claims.name || '').trim(),
    picture: String(serverUser?.picture || claims.picture || '').trim(),
    exp: Number(claims.exp) || 0,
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
