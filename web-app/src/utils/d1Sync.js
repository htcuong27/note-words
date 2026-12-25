/**
 * Cloudflare D1 Hot-Sync client for NoteWords Web App.
 *
 * Uses same-origin `/api/sync` (Cloudflare Pages Function) with Bearer auth
 * (`profileToken` or Google `idToken`). Zero external API calls inside `/api/sync`.
 */

import { getAuthSession } from './auth';
import { cloudApiUrl } from './cloudApi';
import { getSm2Mode, getTodayDateString, isWordDue } from './sm2';

export const D1_STORAGE_KEYS = {
  SYNC_BACKEND: 'NOTE_WORD_SYNC_BACKEND_V1', // 'gas' | 'd1'
  CURSOR_MAP: 'NOTE_WORD_D1_CURSOR_V1',
};

const SYNC_ENDPOINT = cloudApiUrl('/api/sync');
const MIRROR_ENDPOINT = cloudApiUrl('/api/mirror');
const MIGRATE_CHUNK_SIZE = 50;
const d1SyncChains = new Map();

export function getSyncBackend() {
  try {
    const val = localStorage.getItem(D1_STORAGE_KEYS.SYNC_BACKEND);
    return val === 'd1' ? 'd1' : 'gas';
  } catch {
    return 'gas';
  }
}

export function setSyncBackend(mode) {
  const valid = mode === 'd1' ? 'd1' : 'gas';
  try {
    localStorage.setItem(D1_STORAGE_KEYS.SYNC_BACKEND, valid);
  } catch {
    // Ignore storage errors
  }
  return valid;
}

export function getD1BearerToken() {
  const session = getAuthSession();
  if (!session) return '';
  const profileToken = String(session.profileToken || '').trim();
  if (profileToken) return profileToken;
  return String(session.idToken || '').trim();
}

export function isD1SyncActive() {
  return getSyncBackend() === 'd1' && Boolean(getD1BearerToken());
}

function buildCursorKey(lang, emailOverride = '') {
  const email = String(emailOverride || getAuthSession()?.email || '')
    .trim()
    .toLowerCase();
  return `${email}::${lang || 'English'}`;
}

function readCursorMap() {
  try {
    const raw = localStorage.getItem(D1_STORAGE_KEYS.CURSOR_MAP);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeCursorMap(map) {
  try {
    localStorage.setItem(D1_STORAGE_KEYS.CURSOR_MAP, JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
}

export function getD1Cursor(lang) {
  const map = readCursorMap();
  const entry = map[buildCursorKey(lang)];
  if (!entry || typeof entry !== 'object') {
    return { words: [], since: 0 };
  }
  return {
    words: Array.isArray(entry.words) ? entry.words : [],
    since: Number(entry.since) || 0,
  };
}

export function clearD1Cursor(lang) {
  const map = readCursorMap();
  if (lang) {
    delete map[buildCursorKey(lang)];
    writeCursorMap(map);
  } else {
    writeCursorMap({});
  }
}

function mergeDelta(existingWords, upserted, deletedIds, fullSync) {
  if (fullSync) {
    return Array.isArray(upserted) ? upserted : [];
  }
  const byId = new Map();
  for (const w of Array.isArray(existingWords) ? existingWords : []) {
    if (w?.id) byId.set(w.id, w);
  }
  for (const id of Array.isArray(deletedIds) ? deletedIds : []) {
    byId.delete(id);
  }
  for (const w of Array.isArray(upserted) ? upserted : []) {
    if (w?.id) byId.set(w.id, w);
  }
  return Array.from(byId.values());
}

function saveD1State(lang, words, serverTime) {
  const map = readCursorMap();
  map[buildCursorKey(lang)] = {
    words: Array.isArray(words) ? words : [],
    since: Number(serverTime) || Date.now(),
  };
  writeCursorMap(map);
}

/**
 * Optimistically patch a single word in the local D1 cache without advancing `since`.
 */
export function patchD1CachedWord({ id, patch, lang = 'English' } = {}) {
  if (!id || !patch) return;
  patchD1CachedWords({ patches: [{ id, patch }], lang });
}

/**
 * Optimistically patch multiple words in the local D1 cache without advancing `since`.
 */
export function patchD1CachedWords({ patches = [], lang = 'English' } = {}) {
  if (!Array.isArray(patches) || patches.length === 0) return;
  const key = buildCursorKey(lang);
  const map = readCursorMap();
  const entry = map[key];
  if (!entry || !Array.isArray(entry.words)) return;

  const byId = new Map();
  for (const item of patches) {
    if (item?.id && item?.patch) {
      byId.set(item.id, item.patch);
    }
  }
  if (byId.size === 0) return;

  map[key] = {
    words: entry.words.map((w) => (byId.has(w?.id) ? { ...w, ...byId.get(w.id) } : w)),
    since: Number(entry.since) || 0,
  };
  writeCursorMap(map);
}

function makeClientOpId(prefix = 'op') {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function fetchD1Json(url, options = {}) {
  const token = getD1BearerToken();
  if (!token) {
    const err = new Error('Missing authentication token for D1 sync.');
    err.code = 'UNAUTHORIZED';
    throw err;
  }

  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });

  const json = await response.json().catch(() => null);
  if (!response.ok || !json || json.success === false) {
    const err = new Error(json?.error || `HTTP ${response.status}`);
    err.code = json?.code || (response.status === 401 ? 'UNAUTHORIZED' : 'D1_SYNC_ERROR');
    err.status = response.status;
    throw err;
  }
  return json;
}

/**
 * Push ops (and/or pull delta since cursor) via POST /api/sync.
 * Serialized per user+lang scope so concurrent requests never read a stale `since` cursor.
 */
export function syncD1({
  lang = 'English',
  ops = [],
  forceFull = false,
  keepalive = false,
} = {}) {
  const scopeKey = buildCursorKey(lang);
  const prevChain = d1SyncChains.get(scopeKey) || Promise.resolve();

  const run = async () => {
    const current = getD1Cursor(lang);
    const since = forceFull ? 0 : current.since;

    const json = await fetchD1Json(SYNC_ENDPOINT, {
      method: 'POST',
      keepalive,
      body: JSON.stringify({
        lang,
        since,
        clientToday: getTodayDateString(),
        sm2Mode: getSm2Mode(),
        ops,
      }),
    });

    const mergedWords = mergeDelta(
      current.words,
      json.upserted,
      json.deletedIds,
      Boolean(json.fullSync)
    );
    saveD1State(lang, mergedWords, json.serverTime);

    return {
      ...json,
      words: mergedWords,
    };
  };

  const nextChain = prevChain.catch(() => {}).then(run);
  d1SyncChains.set(scopeKey, nextChain);
  nextChain
    .finally(() => {
      if (d1SyncChains.get(scopeKey) === nextChain) {
        d1SyncChains.delete(scopeKey);
      }
    })
    .catch(() => {});

  return nextChain;
}

export async function pullD1Words({
  lang = 'English',
  dueOnly = false,
  forceFull = false,
} = {}) {
  const res = await syncD1({ lang, ops: [], forceFull });
  return dueOnly ? res.words.filter((w) => isWordDue(w)) : res.words;
}

export async function pushD1Add({ word, lang = 'English' }) {
  const op = {
    clientOpId: makeClientOpId('add'),
    type: 'ADD',
    payload: word,
  };
  const res = await syncD1({ lang, ops: [op] });
  const first = Array.isArray(res.results) ? res.results[0] : null;
  return first?.item || null;
}

export async function pushD1Edit({ payload, lang = 'English' }) {
  const op = {
    clientOpId: makeClientOpId('edit'),
    type: 'EDIT',
    payload,
  };
  const res = await syncD1({ lang, ops: [op] });
  const first = Array.isArray(res.results) ? res.results[0] : null;
  return first?.item || null;
}

export async function pushD1Review({ payload, lang = 'English', keepalive = false }) {
  const op = {
    clientOpId: makeClientOpId('rev'),
    type: 'REVIEW',
    payload: {
      ...payload,
      sm2Mode: payload.sm2Mode || getSm2Mode(),
      reviewDate: payload.reviewDate || getTodayDateString(),
      clientToday: getTodayDateString(),
    },
  };
  const res = await syncD1({ lang, ops: [op], keepalive });
  const first = Array.isArray(res.results) ? res.results[0] : null;
  if (first && first.ok === false) {
    const err = new Error(first.error || 'D1 review failed.');
    err.code = first.code || 'D1_OP_ERROR';
    throw err;
  }
  return first?.item || null;
}

/**
 * Push multiple REVIEW operations to D1 in a single atomic round-trip.
 */
export async function pushD1ReviewsBatch({
  reviews = [],
  lang = 'English',
  keepalive = false,
} = {}) {
  const list = Array.isArray(reviews) ? reviews.filter((r) => r && r.id) : [];
  if (list.length === 0) {
    return { results: [], items: [], failedOps: [], words: getD1Cursor(lang).words };
  }

  const today = getTodayDateString();
  const defaultMode = getSm2Mode();
  const ops = list.map((payload, idx) => ({
    clientOpId: makeClientOpId(`revb${idx}`),
    type: 'REVIEW',
    payload: {
      ...payload,
      sm2Mode: payload.sm2Mode || defaultMode,
      reviewDate: payload.reviewDate || today,
      clientToday: today,
    },
  }));

  const opIdToWordId = new Map(ops.map((op, idx) => [op.clientOpId, list[idx].id]));
  const res = await syncD1({ lang, ops, keepalive });
  const results = Array.isArray(res.results) ? res.results : [];
  const items = [];
  const failedOps = [];

  for (const r of results) {
    if (r?.ok) {
      if (r.item) items.push(r.item);
    } else if (r?.ok === false) {
      failedOps.push({
        id: opIdToWordId.get(r.clientOpId) || '',
        code: r.code || 'D1_OP_ERROR',
        error: r.error || 'D1 review failed.',
      });
    }
  }

  return { results, items, failedOps, words: res.words };
}

export async function pushD1Delete({ id, lang = 'English', keepalive = false }) {
  const op = {
    clientOpId: makeClientOpId('del'),
    type: 'DELETE',
    payload: { id },
  };
  await syncD1({ lang, ops: [op], keepalive });
  return id;
}

export async function getMirrorStatus() {
  return fetchD1Json(`${MIRROR_ENDPOINT}?action=STATUS`, {
    method: 'GET',
  });
}

export async function triggerGasMirror({
  mirrorSecret,
  idToken,
  sessionToken,
  forceFull = false,
} = {}) {
  const body = { forceFull: Boolean(forceFull) };
  if (mirrorSecret) body.mirrorSecret = String(mirrorSecret).trim();
  if (sessionToken) body.sessionToken = String(sessionToken).trim();
  if (idToken) body.idToken = String(idToken).trim();

  return fetchD1Json(MIRROR_ENDPOINT, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function getD1Stats({ lang = 'English', days = 90 } = {}) {
  const params = new URLSearchParams({
    action: 'STATS',
    lang,
    clientToday: getTodayDateString(),
    days: String(days),
  });
  return fetchD1Json(`${SYNC_ENDPOINT}?${params.toString()}`, { method: 'GET' });
}

export async function listD1Langs() {
  const params = new URLSearchParams({
    action: 'LIST_LANGS',
    clientToday: getTodayDateString(),
  });
  return fetchD1Json(`${SYNC_ENDPOINT}?${params.toString()}`, { method: 'GET' });
}

/**
 * Migrate an array of GAS words to D1 in idempotent chunks of 50.
 */
export async function migrateGasWordsToD1({
  words = [],
  lang = 'English',
  onProgress,
} = {}) {
  const valid = (Array.isArray(words) ? words : []).filter(
    (w) => w && String(w.word || '').trim()
  );
  if (valid.length === 0) {
    return { addedWords: [], failedCount: 0, total: 0 };
  }

  const addedWords = [];
  let failedCount = 0;

  for (let i = 0; i < valid.length; i += MIGRATE_CHUNK_SIZE) {
    const chunk = valid.slice(i, i + MIGRATE_CHUNK_SIZE);
    const ops = chunk.map((w, idx) => ({
      clientOpId: `mig-${lang}-${String(w.id || w.word).toLowerCase()}-${idx}`,
      type: 'ADD',
      payload: {
        id: w.id || undefined,
        word: String(w.word || '').trim(),
        meaning: String(w.meaning || '').trim(),
        context: String(w.context || '').trim(),
        sourceUrl: String(w.sourceUrl || '').trim(),
        phonetic: String(w.phonetic || '').trim(),
        partOfSpeech: String(w.partOfSpeech || '').trim(),
        tags: String(w.tags || '').trim(),
        createdAt: w.createdAt || undefined,
        repetition: Number(w.repetition) || 0,
        interval: Number(w.interval) || 0,
        easeFactor: Number(w.easeFactor) || 2.5,
        nextReviewDate: w.nextReviewDate || '',
        lastReviewedAt: w.lastReviewedAt || '',
      },
    }));

    const res = await syncD1({ lang, ops });
    const results = Array.isArray(res.results) ? res.results : [];
    for (const r of results) {
      if (r?.ok && r.item) {
        addedWords.push(r.item);
      } else if (r?.ok === false) {
        failedCount += 1;
      }
    }
    onProgress?.(Math.min(i + chunk.length, valid.length), valid.length);
  }

  return { addedWords, failedCount, total: valid.length };
}
