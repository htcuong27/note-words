/**
 * One-way D1 -> Google Apps Script (Sheets) delta mirror route & Cron job.
 *
 * Endpoints:
 *   - OPTIONS /api/mirror
 *   - GET     /api/mirror?action=STATUS : Return latest mirror status for signed-in user
 *   - POST    /api/mirror               : Trigger immediate delta mirror for signed-in user
 *
 * Scheduled:
 *   - runScheduledMirrors(env)          : Runs via Cloudflare Worker Cron Trigger
 */

import { verifyAuthToken } from '../lib/auth.js';
import { jsonResponse, optionsResponse } from '../lib/http.js';

export const MAX_MIRROR_ROWS_PER_RUN = 200;
export const MAX_MIRROR_CHUNK_SIZE = 100;
const MAX_SCHEDULED_USERS = 50;
const MAX_ERROR_LEN = 300;

function sanitizeError(err) {
  const msg = err?.message || String(err || 'Mirror error');
  return msg.slice(0, MAX_ERROR_LEN);
}

function rowToMirrorWord(row) {
  const updatedAtMs = Number(row.updated_at) || 0;
  const deletedAtMs =
    row.deleted_at === null || row.deleted_at === undefined ? null : Number(row.deleted_at);
  return {
    id: String(row.id || ''),
    lang: String(row.lang || 'English'),
    word: String(row.word || ''),
    meaning: String(row.meaning || ''),
    context: String(row.context || ''),
    sourceUrl: String(row.source_url || ''),
    createdAt: String(row.created_at || ''),
    repetition: Number(row.repetition) || 0,
    interval: Number(row.interval) || 0,
    easeFactor: Number(row.ease_factor) || 2.5,
    nextReviewDate: String(row.next_review_date || ''),
    lastReviewedAt: String(row.last_reviewed_at || ''),
    phonetic: String(row.phonetic || ''),
    ownerEmail: String(row.owner_email || ''),
    partOfSpeech: String(row.part_of_speech || ''),
    tags: String(row.tags || ''),
    updatedAt: updatedAtMs > 0 ? new Date(updatedAtMs).toISOString() : '',
    updatedAtMs,
    deletedAt: deletedAtMs && deletedAtMs > 0 ? new Date(deletedAtMs).toISOString() : '',
  };
}

export function groupMirrorRowsByLang(rows = []) {
  const groups = new Map();
  for (const row of rows) {
    const word = rowToMirrorWord(row);
    if (!word.id) continue;
    const lang = word.lang || 'English';
    if (!groups.has(lang)) {
      groups.set(lang, { lang, upserted: [], deletedIds: [], maxUpdatedAt: 0 });
    }
    const bucket = groups.get(lang);
    if (word.deletedAt) {
      bucket.deletedIds.push(word.id);
    } else {
      bucket.upserted.push(word);
    }
    if (word.updatedAtMs > bucket.maxUpdatedAt) {
      bucket.maxUpdatedAt = word.updatedAtMs;
    }
  }
  return Array.from(groups.values());
}

export function chunkArray(arr, size) {
  const chunks = [];
  for (let i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size));
  }
  return chunks;
}

async function postMirrorChunkToGas(gasUrl, body, fetchImpl = fetch) {
  const res = await fetchImpl(gasUrl, {
    method: 'POST',
    redirect: 'follow',
    headers: {
      // Required for Google Apps Script CORS / preflight compatibility
      'Content-Type': 'text/plain;charset=utf-8',
    },
    body: JSON.stringify(body),
  });

  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`GAS returned non-JSON response (HTTP ${res.status}).`);
  }

  if (!res.ok || !json || json.success === false) {
    throw new Error(json?.error || `GAS mirror failed (HTTP ${res.status}).`);
  }

  return json;
}

async function updateMirrorStatus(db, email, { lastGasSyncAt, status, error = '' }) {
  if (typeof lastGasSyncAt === 'number') {
    await db
      .prepare(
        `UPDATE user_profiles
         SET last_gas_sync_at = ?, last_gas_sync_status = ?, last_gas_sync_error = ?
         WHERE email = ?`
      )
      .bind(lastGasSyncAt, status, sanitizeError(error), email)
      .run();
    return;
  }

  await db
    .prepare(
      `UPDATE user_profiles
       SET last_gas_sync_status = ?, last_gas_sync_error = ?
       WHERE email = ?`
    )
    .bind(status, sanitizeError(error), email)
    .run();
}

export async function mirrorUserToGas(env, profileRow, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const email = String(profileRow?.email || '').trim().toLowerCase();
  const gasUrl = String(profileRow?.gas_url || '').trim();
  const mirrorSecret = String(
    options.mirrorSecret || profileRow?.gas_mirror_secret || ''
  ).trim();
  const idToken = String(options.idToken || '').trim();
  const sessionToken = String(options.sessionToken || '').trim();
  const forceFull = Boolean(options.forceFull);
  const sinceMs = forceFull ? 0 : Math.max(0, Number(profileRow?.last_gas_sync_at) || 0);

  if (!email || !gasUrl) {
    return { ok: false, code: 'GAS_URL_MISSING', error: 'GAS URL is not configured.' };
  }
  if (!mirrorSecret && !idToken && !sessionToken) {
    return {
      ok: false,
      code: 'MIRROR_AUTH_MISSING',
      error: 'Configure gasMirrorSecret (for background Cron) or provide a GAS session/ID token.',
    };
  }

  const queryRes = await env.DB.prepare(
    `SELECT * FROM words
     WHERE owner_email = ? AND updated_at > ?
     ORDER BY updated_at ASC
     LIMIT ?`
  )
    .bind(email, sinceMs, MAX_MIRROR_ROWS_PER_RUN)
    .all();

  const rows = queryRes?.results || [];
  if (rows.length === 0) {
    await updateMirrorStatus(env.DB, email, {
      status: 'ok',
      error: '',
    });
    return {
      ok: true,
      syncedCount: 0,
      deletedCount: 0,
      lastGasSyncAt: sinceMs,
      hasMore: false,
    };
  }

  const maxUpdatedAt = rows.reduce(
    (max, r) => Math.max(max, Number(r.updated_at) || 0),
    sinceMs
  );
  const groups = groupMirrorRowsByLang(rows);
  let syncedCount = 0;
  let deletedCount = 0;

  try {
    for (const group of groups) {
      const upsertChunks = chunkArray(group.upserted, MAX_MIRROR_CHUNK_SIZE);
      const deleteChunks = chunkArray(group.deletedIds, MAX_MIRROR_CHUNK_SIZE);
      const totalCalls = Math.max(upsertChunks.length, deleteChunks.length, 1);

      for (let i = 0; i < totalCalls; i += 1) {
        const upsertedChunk = upsertChunks[i] || [];
        const deletedChunk = deleteChunks[i] || [];
        if (upsertedChunk.length === 0 && deletedChunk.length === 0) continue;

        const payload = {
          action: 'MIRROR_UPSERT',
          lang: group.lang,
          ownerEmail: email,
          upserted: upsertedChunk,
          deletedIds: deletedChunk,
        };
        if (mirrorSecret) {
          payload.mirrorSecret = mirrorSecret;
        } else if (sessionToken) {
          payload.sessionToken = sessionToken;
        } else if (idToken) {
          payload.idToken = idToken;
        }

        await postMirrorChunkToGas(gasUrl, payload, fetchImpl);
        syncedCount += upsertedChunk.length;
        deletedCount += deletedChunk.length;
      }
    }

    await updateMirrorStatus(env.DB, email, {
      lastGasSyncAt: maxUpdatedAt,
      status: 'ok',
      error: '',
    });

    return {
      ok: true,
      syncedCount,
      deletedCount,
      lastGasSyncAt: maxUpdatedAt,
      hasMore: rows.length >= MAX_MIRROR_ROWS_PER_RUN,
    };
  } catch (err) {
    const errMsg = sanitizeError(err);
    await updateMirrorStatus(env.DB, email, {
      status: 'error',
      error: errMsg,
    });
    return {
      ok: false,
      code: 'GAS_MIRROR_FAILED',
      error: errMsg,
      lastGasSyncAt: sinceMs,
    };
  }
}

export async function runScheduledMirrors(env, options = {}) {
  if (!env?.DB) {
    return { ok: false, code: 'DB_NOT_CONFIGURED', processed: 0 };
  }

  const usersRes = await env.DB.prepare(
    `SELECT email, gas_url, gas_mirror_secret, last_gas_sync_at
     FROM user_profiles
     WHERE gas_mirror_enabled = 1
       AND gas_url != ''
       AND gas_mirror_secret != ''
     LIMIT ?`
  )
    .bind(MAX_SCHEDULED_USERS)
    .all();

  const users = usersRes?.results || [];
  let succeeded = 0;
  let failed = 0;

  for (const row of users) {
    const res = await mirrorUserToGas(env, row, options);
    if (res.ok) succeeded += 1;
    else failed += 1;
  }

  return {
    ok: true,
    processed: users.length,
    succeeded,
    failed,
  };
}

export async function onRequestOptions(context) {
  return optionsResponse(context.request);
}

export async function onRequestGet(context) {
  const { request, env } = context;
  if (!env.DB) {
    return jsonResponse(
      request,
      { ok: false, code: 'DB_NOT_CONFIGURED', error: 'Cloudflare D1 binding (DB) is not configured.' },
      503
    );
  }

  const identity = await verifyAuthToken(request, env);
  if (!identity?.email) {
    return jsonResponse(
      request,
      { ok: false, code: 'UNAUTHORIZED', error: 'Invalid or expired authentication token.' },
      401
    );
  }

  const row = await env.DB.prepare(
    `SELECT gas_url, gas_mirror_enabled, last_gas_sync_at, last_gas_sync_status,
            last_gas_sync_error, gas_mirror_secret
     FROM user_profiles WHERE email = ?`
  )
    .bind(identity.email)
    .first();

  return jsonResponse(request, {
    ok: true,
    mirror: row
      ? {
          configured: Boolean(String(row.gas_url || '').trim()),
          enabled: Number(row.gas_mirror_enabled) !== 0,
          hasMirrorSecret: Boolean(String(row.gas_mirror_secret || '').trim()),
          lastGasSyncAt: Number(row.last_gas_sync_at) || 0,
          status: String(row.last_gas_sync_status || ''),
          error: String(row.last_gas_sync_error || ''),
        }
      : {
          configured: false,
          enabled: false,
          hasMirrorSecret: false,
          lastGasSyncAt: 0,
          status: '',
          error: '',
        },
  });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!env.DB) {
    return jsonResponse(
      request,
      { ok: false, code: 'DB_NOT_CONFIGURED', error: 'Cloudflare D1 binding (DB) is not configured.' },
      503
    );
  }

  const identity = await verifyAuthToken(request, env);
  if (!identity?.email) {
    return jsonResponse(
      request,
      { ok: false, code: 'UNAUTHORIZED', error: 'Invalid or expired authentication token.' },
      401
    );
  }

  let body = {};
  try {
    const rawText = await request.text();
    if (rawText.trim()) body = JSON.parse(rawText);
  } catch {
    return jsonResponse(
      request,
      { ok: false, code: 'BAD_REQUEST', error: 'Invalid JSON body.' },
      400
    );
  }

  const row = await env.DB.prepare(
    `SELECT email, gas_url, gas_mirror_secret, last_gas_sync_at
     FROM user_profiles WHERE email = ?`
  )
    .bind(identity.email)
    .first();

  if (!row) {
    return jsonResponse(
      request,
      { ok: false, code: 'PROFILE_NOT_FOUND', error: 'User profile not found.' },
      404
    );
  }

  const result = await mirrorUserToGas(env, row, {
    mirrorSecret: body?.mirrorSecret,
    idToken: body?.idToken,
    sessionToken: body?.sessionToken,
    forceFull: Boolean(body?.forceFull),
  });

  if (!result.ok) {
    const status =
      result.code === 'GAS_URL_MISSING' || result.code === 'MIRROR_AUTH_MISSING'
        ? 400
        : 502;
    return jsonResponse(request, result, status);
  }

  return jsonResponse(request, result);
}
