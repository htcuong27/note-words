/**
 * Authentication & Authorization for NoteWords GAS Backend (Google OAuth2 / ID Token)
 *
 * All Script Properties are optional (Apps Script → Project Settings → Script Properties):
 *   - ALLOWED_GOOGLE_CLIENT_IDS : (Optional) Comma-separated Google OAuth Client IDs to enforce `aud` match
 *   - ALLOWED_EMAILS            : (Optional) Comma-separated email allowlist (empty = any verified Google user)
 *   - ADMIN_EMAILS              : (Optional) Comma-separated admin emails
 *   - LEGACY_OWNER_EMAIL        : (Optional) Comma-separated email(s) allowed to access pre-auth rows with an empty
 *                                 `ownerEmail` column (empty = any authenticated user; set `NONE` to block all)
 */

const TOKEN_INFO_ENDPOINT = "https://oauth2.googleapis.com/tokeninfo";
const AUTH_CACHE_PREFIX = "nw_auth_v1_";
const MAX_AUTH_CACHE_SECONDS = 300; // 5 minutes
let cachedLegacyOwnerSet = null;

/**
 * Create an Error with a structured error code for JSON responses.
 */
function createAuthError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function parseCsvProperty(propName) {
  const raw = PropertiesService.getScriptProperties().getProperty(propName) || "";
  return raw
    .split(",")
    .map(function (item) {
      return item.trim();
    })
    .filter(function (item) {
      return item.length > 0;
    });
}

function parseEmailSetProperty(propName) {
  const items = parseCsvProperty(propName);
  const set = {};
  for (let i = 0; i < items.length; i++) {
    set[items[i].toLowerCase()] = true;
  }
  return set;
}

function getAllowedGoogleClientIds() {
  return parseCsvProperty("ALLOWED_GOOGLE_CLIENT_IDS");
}

function getLegacyOwnerSet() {
  if (cachedLegacyOwnerSet !== null) {
    return cachedLegacyOwnerSet;
  }
  cachedLegacyOwnerSet = parseEmailSetProperty("LEGACY_OWNER_EMAIL");
  return cachedLegacyOwnerSet;
}

function hashTokenForCache(token) {
  const digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    token,
    Utilities.Charset.UTF_8,
  );
  return Utilities.base64EncodeWebSafe(digest).slice(0, 40);
}

/**
 * Verify a Google ID Token (or Access Token) via Google's tokeninfo endpoint,
 * with short-lived caching in CacheService.
 */
function verifyGoogleToken(idToken, accessToken) {
  const allowedClientIds = getAllowedGoogleClientIds();

  const cleanIdToken = String(idToken || "").trim();
  const cleanAccessToken = String(accessToken || "").trim();
  if (!cleanIdToken && !cleanAccessToken) {
    throw createAuthError(
      "UNAUTHORIZED",
      "Authentication required. Please sign in with Google.",
    );
  }

  const tokenType = cleanIdToken ? "id_token" : "access_token";
  const rawToken = cleanIdToken || cleanAccessToken;
  const cacheKey = AUTH_CACHE_PREFIX + tokenType + "_" + hashTokenForCache(rawToken);
  const cache = CacheService.getScriptCache();

  const cachedJson = cache.get(cacheKey);
  if (cachedJson) {
    try {
      const cached = JSON.parse(cachedJson);
      const nowSec = Math.floor(Date.now() / 1000);
      if (cached && cached.email && (!cached.exp || cached.exp > nowSec + 10)) {
        return cached;
      }
    } catch (_ignore) {
      // Fall through to remote verification
    }
  }

  const queryParam =
    tokenType === "id_token"
      ? "id_token=" + encodeURIComponent(rawToken)
      : "access_token=" + encodeURIComponent(rawToken);

  let response;
  try {
    response = UrlFetchApp.fetch(TOKEN_INFO_ENDPOINT + "?" + queryParam, {
      muteHttpExceptions: true,
    });
  } catch (err) {
    throw createAuthError(
      "AUTH_VERIFY_FAILED",
      "Failed to reach Google token verification service: " +
        (err.message || String(err)),
    );
  }

  if (response.getResponseCode() !== 200) {
    throw createAuthError(
      "UNAUTHORIZED",
      "Invalid or expired Google token. Please sign in again.",
    );
  }

  let info;
  try {
    info = JSON.parse(response.getContentText());
  } catch (_parseErr) {
    throw createAuthError(
      "UNAUTHORIZED",
      "Malformed response from Google token verification.",
    );
  }

  if (allowedClientIds.length > 0) {
    const aud = String(info.aud || "").trim();
    const azp = String(info.azp || "").trim();
    const matchesClientId =
      allowedClientIds.indexOf(aud) !== -1 ||
      (azp && allowedClientIds.indexOf(azp) !== -1);

    if (!matchesClientId) {
      throw createAuthError(
        "UNAUTHORIZED",
        "Token audience (Client ID) is not authorized for this backend.",
      );
    }
  }

  const emailVerified =
    info.email_verified === true ||
    String(info.email_verified || "").toLowerCase() === "true";
  const email = String(info.email || "").trim().toLowerCase();

  if (!email || !emailVerified) {
    throw createAuthError(
      "UNAUTHORIZED",
      "Google account email is missing or not verified.",
    );
  }

  const nowSec = Math.floor(Date.now() / 1000);
  let expSec = Number(info.exp) || 0;
  if (!expSec && info.expires_in) {
    expSec = nowSec + (Number(info.expires_in) || 0);
  }
  if (expSec && expSec <= nowSec) {
    throw createAuthError(
      "UNAUTHORIZED",
      "Google session has expired. Please sign in again.",
    );
  }

  const identity = {
    email: email,
    name: String(info.name || "").trim(),
    picture: String(info.picture || "").trim(),
    exp: expSec,
  };

  const remainingSec = expSec ? expSec - nowSec - 15 : MAX_AUTH_CACHE_SECONDS;
  const ttlSec = Math.min(MAX_AUTH_CACHE_SECONDS, Math.max(0, remainingSec));
  if (ttlSec >= 15) {
    try {
      cache.put(cacheKey, JSON.stringify(identity), ttlSec);
    } catch (_cacheErr) {
      // Non-fatal cache write error
    }
  }

  return identity;
}

/**
 * Authenticate and authorize an incoming request payload.
 * Returns { email, name, picture, isAdmin, exp }.
 */
function authenticateRequest(payload) {
  const identity = verifyGoogleToken(
    payload && payload.idToken,
    payload && payload.accessToken,
  );

  const allowedEmails = parseEmailSetProperty("ALLOWED_EMAILS");
  if (Object.keys(allowedEmails).length > 0 && !allowedEmails[identity.email]) {
    throw createAuthError(
      "FORBIDDEN",
      "Your Google account (" + identity.email + ") is not authorized to access this workspace.",
    );
  }

  const adminEmails = parseEmailSetProperty("ADMIN_EMAILS");
  return {
    email: identity.email,
    name: identity.name,
    picture: identity.picture,
    exp: identity.exp,
    isAdmin: Boolean(adminEmails[identity.email]),
  };
}

/**
 * Check whether a row belongs to the authenticated user.
 * - Rows with an `ownerEmail` are strictly isolated to that email.
 * - Pre-auth rows with an empty `ownerEmail` are accessible to any authenticated user
 *   unless `LEGACY_OWNER_EMAIL` is configured (comma-separated emails, or `NONE` to deny all).
 *   This allows deploying GAS under a different Google account than the signed-in user.
 */
function isRowOwnedByUser(rowOwnerEmail, userEmail) {
  const normalizedUser = String(userEmail || "").trim().toLowerCase();
  if (!normalizedUser) return false;

  const normalizedOwner = String(rowOwnerEmail || "").trim().toLowerCase();
  if (normalizedOwner) {
    return normalizedOwner === normalizedUser;
  }

  const legacyOwners = getLegacyOwnerSet();
  const keys = Object.keys(legacyOwners);
  if (keys.length === 0) {
    return true;
  }
  if (legacyOwners.none) {
    return false;
  }
  return Boolean(legacyOwners[normalizedUser]);
}
