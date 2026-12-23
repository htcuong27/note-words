/**
 * Cloudflare Pages Function: /api/profile
 *
 * Per-user registry mapping an authenticated Google email to its own GAS_WEB_APP_URL
 * and preferences (including optional syncBackend: 'gas' | 'd1') in Cloudflare D1 (`env.DB`).
 *
 * Endpoints:
 *   - GET  /api/profile : Verify Google idToken or 30-day profileToken, return saved profile + fresh profileToken
 *   - PUT  /api/profile : Verify token, upsert `{ gasUrl, defaultLang, uiLang, syncBackend? }` for the authenticated email
 *   - OPTIONS           : CORS preflight for Chrome Extension & local dev
 */

import { issueProfileToken, verifyAuthToken } from '../lib/auth.js';
import { jsonResponse, optionsResponse } from '../lib/http.js';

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

function normalizeSyncBackend(raw) {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'd1') return 'd1';
  if (val === 'gas') return 'gas';
  return null;
}

export async function onRequestOptions(context) {
  return optionsResponse(context.request);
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

  const identity = await verifyAuthToken(request, env);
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
    `SELECT email, gas_url, default_lang, ui_lang, sync_backend, updated_at,
            gas_mirror_enabled, last_gas_sync_at, last_gas_sync_status,
            last_gas_sync_error, gas_mirror_secret
     FROM user_profiles WHERE email = ?`
  )
    .bind(identity.email)
    .first();

  const minted = await issueProfileToken(identity.email, env);

  return jsonResponse(request, {
    ok: true,
    email: identity.email,
    profile: row
      ? {
          gasUrl: String(row.gas_url || ''),
          defaultLang: String(row.default_lang || 'English'),
          uiLang: row.ui_lang === 'en' ? 'en' : 'vi',
          syncBackend: row.sync_backend === 'd1' ? 'd1' : 'gas',
          updatedAt: Number(row.updated_at) || 0,
          gasMirrorEnabled: Number(row.gas_mirror_enabled) !== 0,
          hasGasMirrorSecret: Boolean(String(row.gas_mirror_secret || '').trim()),
          lastGasSyncAt: Number(row.last_gas_sync_at) || 0,
          lastGasSyncStatus: String(row.last_gas_sync_status || ''),
          lastGasSyncError: String(row.last_gas_sync_error || ''),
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

  const identity = await verifyAuthToken(request, env);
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

  const requestedBackend = normalizeSyncBackend(body?.syncBackend);
  const rawGasUrl = String(body?.gasUrl || '').trim();
  const gasUrl = rawGasUrl ? normalizeGasUrl(rawGasUrl) : '';

  if (rawGasUrl && !gasUrl) {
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

  if (!gasUrl && requestedBackend !== 'd1') {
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

  const existing = await env.DB.prepare(
    `SELECT sync_backend, gas_mirror_enabled, gas_mirror_secret,
            last_gas_sync_at, last_gas_sync_status, last_gas_sync_error
     FROM user_profiles WHERE email = ?`
  )
    .bind(identity.email)
    .first();

  const syncBackend =
    requestedBackend || (existing?.sync_backend === 'd1' ? 'd1' : 'gas');
  const defaultLang =
    String(body?.defaultLang || 'English').trim().slice(0, 50) || 'English';
  const uiLang = body?.uiLang === 'en' ? 'en' : 'vi';
  const gasMirrorEnabled =
    typeof body?.gasMirrorEnabled === 'boolean'
      ? body.gasMirrorEnabled
        ? 1
        : 0
      : existing
        ? Number(existing.gas_mirror_enabled) !== 0
          ? 1
          : 0
        : 1;
  const gasMirrorSecret =
    typeof body?.gasMirrorSecret === 'string'
      ? body.gasMirrorSecret.trim().slice(0, 256)
      : String(existing?.gas_mirror_secret || '');
  const updatedAt = Date.now();

  await env.DB.prepare(
    `INSERT INTO user_profiles (
       email, gas_url, default_lang, ui_lang, sync_backend,
       gas_mirror_enabled, gas_mirror_secret, updated_at
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(email) DO UPDATE SET
       gas_url = excluded.gas_url,
       default_lang = excluded.default_lang,
       ui_lang = excluded.ui_lang,
       sync_backend = excluded.sync_backend,
       gas_mirror_enabled = excluded.gas_mirror_enabled,
       gas_mirror_secret = excluded.gas_mirror_secret,
       updated_at = excluded.updated_at`
  )
    .bind(
      identity.email,
      gasUrl,
      defaultLang,
      uiLang,
      syncBackend,
      gasMirrorEnabled,
      gasMirrorSecret,
      updatedAt
    )
    .run();

  const minted = await issueProfileToken(identity.email, env);

  return jsonResponse(request, {
    ok: true,
    email: identity.email,
    profile: {
      gasUrl,
      defaultLang,
      uiLang,
      syncBackend,
      updatedAt,
      gasMirrorEnabled: gasMirrorEnabled === 1,
      hasGasMirrorSecret: Boolean(gasMirrorSecret),
      lastGasSyncAt: Number(existing?.last_gas_sync_at) || 0,
      lastGasSyncStatus: String(existing?.last_gas_sync_status || ''),
      lastGasSyncError: String(existing?.last_gas_sync_error || ''),
    },
    profileToken: minted.token,
    profileExp: minted.exp,
  });
}
