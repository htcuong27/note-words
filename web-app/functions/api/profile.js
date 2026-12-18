/**
 * Cloudflare Pages Function: /api/profile
 *
 * Per-user registry mapping an authenticated Google email to its own GAS_WEB_APP_URL
 * and preferences in Cloudflare D1 (`env.DB`).
 *
 * Endpoints:
 *   - GET  /api/profile : Verify Google idToken or 30-day profileToken, return saved profile + fresh profileToken
 *   - PUT  /api/profile : Verify token, upsert `{ gasUrl, defaultLang, uiLang }` for the authenticated email
 *   - OPTIONS           : CORS preflight for Chrome Extension & local dev
 */

const TOKEN_INFO_ENDPOINT = 'https://oauth2.googleapis.com/tokeninfo';
const PROFILE_TOKEN_VERSION = 'nwp1';
const PROFILE_TOKEN_TTL_SEC = 30 * 24 * 60 * 60; // 30 days
const SECRET_META_KEY = 'profile_token_secret';

const ALLOWED_ORIGIN_PATTERNS = [
  /^https:\/\/note-word\.pages\.dev$/i,
  /^https:\/\/[a-z0-9-]+\.note-word\.pages\.dev$/i,
  /^http:\/\/localhost(:\d+)?$/i,
  /^http:\/\/127\.0\.0\.1(:\d+)?$/i,
  /^chrome-extension:\/\/[a-z]{32}$/i,
];

function buildCorsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const isAllowed =
    origin && ALLOWED_ORIGIN_PATTERNS.some((pattern) => pattern.test(origin));

  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    Vary: 'Origin',
  });

  if (isAllowed) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Methods', 'GET, PUT, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    headers.set('Access-Control-Max-Age', '86400');
  }

  return headers;
}

function jsonResponse(request, payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: buildCorsHeaders(request),
  });
}

function base64UrlEncodeBytes(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecodeBytes(str) {
  const base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function constantTimeEquals(a, b) {
  const strA = String(a || '');
  const strB = String(b || '');
  if (strA.length !== strB.length) return false;
  let diff = 0;
  for (let i = 0; i < strA.length; i += 1) {
    diff |= strA.charCodeAt(i) ^ strB.charCodeAt(i);
  }
  return diff === 0;
}

async function getOrCreateProfileSecret(env) {
  const envSecret = String(env.PROFILE_TOKEN_SECRET || '').trim();
  if (envSecret) return envSecret;

  const existing = await env.DB.prepare(
    'SELECT value FROM _app_meta WHERE key = ?'
  )
    .bind(SECRET_META_KEY)
    .first();

  if (existing && existing.value) {
    return String(existing.value);
  }

  const randomBytes = new Uint8Array(32);
  crypto.getRandomValues(randomBytes);
  const generated = base64UrlEncodeBytes(randomBytes);

  await env.DB.prepare(
    'INSERT OR IGNORE INTO _app_meta (key, value) VALUES (?, ?)'
  )
    .bind(SECRET_META_KEY, generated)
    .run();

  const persisted = await env.DB.prepare(
    'SELECT value FROM _app_meta WHERE key = ?'
  )
    .bind(SECRET_META_KEY)
    .first();

  return String((persisted && persisted.value) || generated);
}

async function signHmacSha256(signingInput, secret) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuffer = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(signingInput)
  );
  return base64UrlEncodeBytes(new Uint8Array(sigBuffer));
}

async function createProfileToken(email, env) {
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + PROFILE_TOKEN_TTL_SEC;
  const payload = {
    email: String(email || '').trim().toLowerCase(),
    iat: nowSec,
    exp: expSec,
  };
  const payloadB64 = base64UrlEncodeBytes(
    new TextEncoder().encode(JSON.stringify(payload))
  );
  const signingInput = `${PROFILE_TOKEN_VERSION}.${payloadB64}`;
  const secret = await getOrCreateProfileSecret(env);
  const sig = await signHmacSha256(signingInput, secret);
  return {
    token: `${signingInput}.${sig}`,
    exp: expSec,
  };
}

async function verifyProfileToken(token, env) {
  const parts = String(token || '').trim().split('.');
  if (parts.length !== 3 || parts[0] !== PROFILE_TOKEN_VERSION) {
    return null;
  }

  const secret = await getOrCreateProfileSecret(env);
  const expectedSig = await signHmacSha256(`${parts[0]}.${parts[1]}`, secret);
  if (!constantTimeEquals(parts[2], expectedSig)) {
    return null;
  }

  try {
    const json = new TextDecoder().decode(base64UrlDecodeBytes(parts[1]));
    const payload = JSON.parse(json);
    const email = String(payload?.email || '').trim().toLowerCase();
    const expSec = Number(payload?.exp) || 0;
    const nowSec = Math.floor(Date.now() / 1000);
    if (!email || !expSec || expSec <= nowSec) {
      return null;
    }
    return { email, exp: expSec };
  } catch {
    return null;
  }
}

async function verifyGoogleIdToken(idToken, env) {
  const cleanToken = String(idToken || '').trim();
  if (!cleanToken) return null;

  const res = await fetch(
    `${TOKEN_INFO_ENDPOINT}?id_token=${encodeURIComponent(cleanToken)}`
  );
  if (!res.ok) return null;

  let info;
  try {
    info = await res.json();
  } catch {
    return null;
  }

  const emailVerified =
    info.email_verified === true ||
    String(info.email_verified || '').toLowerCase() === 'true';
  const email = String(info.email || '').trim().toLowerCase();
  if (!email || !emailVerified) return null;

  const allowedClients = String(
    env.ALLOWED_GOOGLE_CLIENT_IDS || env.VITE_GOOGLE_CLIENT_ID || ''
  )
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

  if (allowedClients.length > 0) {
    const aud = String(info.aud || '').trim();
    const azp = String(info.azp || '').trim();
    if (!allowedClients.includes(aud) && !(azp && allowedClients.includes(azp))) {
      return null;
    }
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = Number(info.exp) || 0;
  if (expSec && expSec <= nowSec) return null;

  return { email, exp: expSec };
}

async function authenticateBearer(request, env) {
  const authHeader = request.headers.get('Authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = match ? match[1].trim() : '';
  if (!token) return null;

  if (token.startsWith(`${PROFILE_TOKEN_VERSION}.`)) {
    return await verifyProfileToken(token, env);
  }
  return await verifyGoogleIdToken(token, env);
}

const GAS_EXEC_PATTERN =
  /^https:\/\/script\.google\.com\/macros\/(u\/\d+\/)?s\/[^/]+\/exec(\?.*)?$/i;

function normalizeGasUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return '';
    parsed.pathname = parsed.pathname.replace(/\/+$/, '');
    const normalized = parsed.toString();
    if (!GAS_EXEC_PATTERN.test(normalized)) return '';
    return normalized;
  } catch {
    return '';
  }
}

export async function onRequestOptions(context) {
  return new Response(null, {
    status: 204,
    headers: buildCorsHeaders(context.request),
  });
}

export async function onRequestGet(context) {
  const { request, env } = context;

  if (!env.DB) {
    return jsonResponse(
      request,
      {
        ok: false,
        code: 'DB_NOT_CONFIGURED',
        error: 'Cloudflare D1 binding (DB) is not configured.',
      },
      503
    );
  }

  const identity = await authenticateBearer(request, env);
  if (!identity?.email) {
    return jsonResponse(
      request,
      {
        ok: false,
        code: 'UNAUTHORIZED',
        error: 'Invalid or expired authentication token.',
      },
      401
    );
  }

  const row = await env.DB.prepare(
    'SELECT email, gas_url, default_lang, ui_lang, updated_at FROM user_profiles WHERE email = ?'
  )
    .bind(identity.email)
    .first();

  const minted = await createProfileToken(identity.email, env);

  return jsonResponse(request, {
    ok: true,
    email: identity.email,
    profile: row
      ? {
          gasUrl: String(row.gas_url || ''),
          defaultLang: String(row.default_lang || 'English'),
          uiLang: row.ui_lang === 'en' ? 'en' : 'vi',
          updatedAt: Number(row.updated_at) || 0,
        }
      : null,
    profileToken: minted.token,
    profileExp: minted.exp,
  });
}

export async function onRequestPut(context) {
  const { request, env } = context;

  if (!env.DB) {
    return jsonResponse(
      request,
      {
        ok: false,
        code: 'DB_NOT_CONFIGURED',
        error: 'Cloudflare D1 binding (DB) is not configured.',
      },
      503
    );
  }

  const identity = await authenticateBearer(request, env);
  if (!identity?.email) {
    return jsonResponse(
      request,
      {
        ok: false,
        code: 'UNAUTHORIZED',
        error: 'Invalid or expired authentication token.',
      },
      401
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(
      request,
      { ok: false, code: 'BAD_REQUEST', error: 'Invalid JSON body.' },
      400
    );
  }

  const gasUrl = normalizeGasUrl(body?.gasUrl);
  if (!gasUrl) {
    return jsonResponse(
      request,
      {
        ok: false,
        code: 'BAD_REQUEST',
        error: 'A valid HTTPS gasUrl is required.',
      },
      400
    );
  }

  const defaultLang =
    String(body?.defaultLang || 'English').trim().slice(0, 50) || 'English';
  const uiLang = body?.uiLang === 'en' ? 'en' : 'vi';
  const updatedAt = Date.now();

  await env.DB.prepare(
    `INSERT INTO user_profiles (email, gas_url, default_lang, ui_lang, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(email) DO UPDATE SET
       gas_url = excluded.gas_url,
       default_lang = excluded.default_lang,
       ui_lang = excluded.ui_lang,
       updated_at = excluded.updated_at`
  )
    .bind(identity.email, gasUrl, defaultLang, uiLang, updatedAt)
    .run();

  const minted = await createProfileToken(identity.email, env);

  return jsonResponse(request, {
    ok: true,
    email: identity.email,
    profile: {
      gasUrl,
      defaultLang,
      uiLang,
      updatedAt,
    },
    profileToken: minted.token,
    profileExp: minted.exp,
  });
}
