/**
 * Authentication & Authorization for NoteWords GAS Backend (Google OAuth2 / ID Token)
 *
 * All Script Properties are optional (Apps Script → Project Settings → Script Properties):
 *   - ALLOWED_GOOGLE_CLIENT_IDS : (Optional) Comma-separated Google OAuth Client IDs to enforce `aud` match
 *   - ALLOWED_EMAILS            : (Optional) Comma-separated email allowlist (empty = any verified Google user)
 *   - ADMIN_EMAILS              : (Optional) Comma-separated admin emails
 *   - LEGACY_OWNER_EMAIL        : (Optional) Comma-separated email(s) allowed to access pre-auth rows with an empty
 *                                 `ownerEmail` column (empty = any authenticated user; set `NONE` to block all)
 *   - SESSION_TTL_DAYS          : (Optional) App session lifetime in days (default: 30, max: 90)
 *   - SESSION_SECRET            : (Auto-generated) HMAC-SHA256 secret for signing long-lived app session tokens
 *   - MIN_SESSION_IAT           : (Optional) Unix epoch seconds; revokes any sessionToken minted before this time
 */

const TOKEN_INFO_ENDPOINT = "https://oauth2.googleapis.com/tokeninfo";
const AUTH_CACHE_PREFIX = "nw_auth_v1_";
const MAX_AUTH_CACHE_SECONDS = 300; // 5 minutes
const SESSION_TOKEN_VERSION = "nw1";
const DEFAULT_SESSION_TTL_DAYS = 30;
const MAX_SESSION_TTL_DAYS = 90;
const SESSION_SECRET_PROP = "SESSION_SECRET";
let cachedScriptProperties = null;
let cachedLegacyOwnerSet = null;
let cachedSessionSecret = null;

/**
 * Load all Script Properties once per request execution to minimize PropertiesService RPCs.
 */
function getCachedScriptProperties() {
  if (cachedScriptProperties !== null) {
    return cachedScriptProperties;
  }
  try {
    const props = PropertiesService.getScriptProperties();
    if (props && typeof props.getProperties === "function") {
      cachedScriptProperties = props.getProperties() || {};
      return cachedScriptProperties;
    }
  } catch (_err) {
    // Fall back to empty map
  }
  cachedScriptProperties = {};
  return cachedScriptProperties;
}

function getScriptProp(propName) {
  const map = getCachedScriptProperties();
  if (Object.prototype.hasOwnProperty.call(map, propName)) {
    return map[propName] || "";
  }
  try {
    const props = PropertiesService.getScriptProperties();
    if (props && typeof props.getProperty === "function") {
      const val = props.getProperty(propName) || "";
      map[propName] = val;
      return val;
    }
  } catch (_err) {
    // Non-fatal fallback
  }
  return "";
}

/**
 * Create an Error with a structured error code for JSON responses.
 */
function createAuthError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function parseCsvProperty(propName) {
  const raw = getScriptProp(propName) || "";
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

function getSessionTtlSeconds() {
  const raw = getScriptProp("SESSION_TTL_DAYS");
  const parsed = Number(raw);
  const days =
    Number.isFinite(parsed) && parsed >= 1
      ? Math.min(MAX_SESSION_TTL_DAYS, Math.floor(parsed))
      : DEFAULT_SESSION_TTL_DAYS;
  return days * 24 * 60 * 60;
}

function getMinSessionIatSeconds() {
  const raw = String(getScriptProp("MIN_SESSION_IAT") || "").trim();
  if (!raw) return 0;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

function getOrCreateSessionSecret() {
  if (cachedSessionSecret) {
    return cachedSessionSecret;
  }

  let secret = String(getScriptProp(SESSION_SECRET_PROP) || "").trim();
  if (secret) {
    cachedSessionSecret = secret;
    return secret;
  }

  const props = PropertiesService.getScriptProperties();

  // Generate and persist a random secret under ScriptLock so concurrent logins agree on the same key
  return withScriptLock(function () {
    secret = String(props.getProperty(SESSION_SECRET_PROP) || "").trim();
    if (!secret) {
      const entropy =
        Utilities.getUuid() +
        ":" +
        Utilities.getUuid() +
        ":" +
        Date.now() +
        ":" +
        Math.random();
      const digest = Utilities.computeDigest(
        Utilities.DigestAlgorithm.SHA_256,
        entropy,
        Utilities.Charset.UTF_8,
      );
      secret = Utilities.base64EncodeWebSafe(digest).replace(/=+$/, "");
      props.setProperty(SESSION_SECRET_PROP, secret);
    }
    cachedSessionSecret = secret;
    if (cachedScriptProperties !== null) {
      cachedScriptProperties[SESSION_SECRET_PROP] = secret;
    }
    return secret;
  });
}

function computeSessionSignature(signingInput, secret) {
  const sigBytes = Utilities.computeHmacSha256Signature(
    signingInput,
    secret,
    Utilities.Charset.UTF_8,
  );
  return Utilities.base64EncodeWebSafe(sigBytes).replace(/=+$/, "");
}

function constantTimeEquals(a, b) {
  const strA = String(a || "");
  const strB = String(b || "");
  if (strA.length !== strB.length) return false;
  let diff = 0;
  for (let i = 0; i < strA.length; i++) {
    diff |= strA.charCodeAt(i) ^ strB.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Mint an HMAC-SHA256 signed app session token (default 30 days) after verifying Google identity.
 */
function createSessionToken(identity) {
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + getSessionTtlSeconds();
  const payloadObj = {
    email: String(identity.email || "").trim().toLowerCase(),
    name: String(identity.name || "").trim(),
    picture: String(identity.picture || "").trim(),
    iat: nowSec,
    exp: expSec,
  };
  const payloadB64 = Utilities.base64EncodeWebSafe(
    JSON.stringify(payloadObj),
    Utilities.Charset.UTF_8,
  ).replace(/=+$/, "");
  const signingInput = SESSION_TOKEN_VERSION + "." + payloadB64;
  const signature = computeSessionSignature(
    signingInput,
    getOrCreateSessionSecret(),
  );
  return {
    token: signingInput + "." + signature,
    exp: expSec,
  };
}

/**
 * Verify a long-lived NoteWords HMAC-SHA256 session token.
 */
function verifySessionToken(sessionToken) {
  const raw = String(sessionToken || "").trim();
  const parts = raw.split(".");
  if (parts.length !== 3 || parts[0] !== SESSION_TOKEN_VERSION) {
    throw createAuthError(
      "UNAUTHORIZED",
      "Invalid session token. Please sign in again.",
    );
  }

  const signingInput = parts[0] + "." + parts[1];
  const expectedSig = computeSessionSignature(
    signingInput,
    getOrCreateSessionSecret(),
  );
  if (!constantTimeEquals(parts[2], expectedSig)) {
    throw createAuthError(
      "UNAUTHORIZED",
      "Invalid session signature. Please sign in again.",
    );
  }

  let payload;
  try {
    const decodedBytes = Utilities.base64DecodeWebSafe(parts[1]);
    const decodedJson = Utilities.newBlob(decodedBytes).getDataAsString("UTF-8");
    payload = JSON.parse(decodedJson);
  } catch (_err) {
    throw createAuthError(
      "UNAUTHORIZED",
      "Malformed session token. Please sign in again.",
    );
  }

  const email = String((payload && payload.email) || "").trim().toLowerCase();
  const iatSec = Number(payload && payload.iat) || 0;
  const expSec = Number(payload && payload.exp) || 0;
  const nowSec = Math.floor(Date.now() / 1000);

  if (!email || !expSec || expSec <= nowSec) {
    throw createAuthError(
      "UNAUTHORIZED",
      "Session has expired. Please sign in again.",
    );
  }

  const minSessionIat = getMinSessionIatSeconds();
  if (minSessionIat > 0 && (!iatSec || iatSec < minSessionIat)) {
    throw createAuthError(
      "UNAUTHORIZED",
      "Session has been revoked. Please sign in again.",
    );
  }

  return {
    email: email,
    name: String((payload && payload.name) || "").trim(),
    picture: String((payload && payload.picture) || "").trim(),
    exp: expSec,
  };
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
  const cleanSessionToken = String((payload && payload.sessionToken) || "").trim();
  const cleanIdToken = String((payload && payload.idToken) || "").trim();
  const cleanAccessToken = String((payload && payload.accessToken) || "").trim();

  let identity;
  if (cleanSessionToken) {
    try {
      identity = verifySessionToken(cleanSessionToken);
    } catch (sessionErr) {
      if (cleanIdToken || cleanAccessToken) {
        identity = verifyGoogleToken(cleanIdToken, cleanAccessToken);
      } else {
        throw sessionErr;
      }
    }
  } else {
    identity = verifyGoogleToken(cleanIdToken, cleanAccessToken);
  }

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
