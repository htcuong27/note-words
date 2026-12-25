/**
 * Google Apps Script API Client
 *
 * Uses `Content-Type: text/plain;charset=utf-8` on POST requests with JSON.stringify
 * payload to avoid CORS preflight (OPTIONS) which GAS Web Apps do not handle.
 */

import { getSm2Mode, getTodayDateString, isWordDue } from './sm2';
import {
  clearAuthSession,
  getAuthSession,
  getValidAuthCredentials,
} from './auth';
import {
  getD1Cursor,
  getD1Stats,
  isD1SyncActive,
  migrateGasWordsToD1,
  patchD1CachedWord,
  pullD1Words,
  pushD1Add,
  pushD1Delete,
  pushD1Edit,
  pushD1Review,
  pushD1ReviewsBatch,
} from './d1Sync';

export const STORAGE_KEYS = {
  GAS_URL: 'GAS_WEB_APP_URL',
  GAS_URLS_BY_EMAIL: 'NOTE_WORD_GAS_URLS_BY_EMAIL_V1',
  LANG: 'NOTE_WORD_LANG',
  UI_LANG: 'NOTE_WORD_UI_LANG',
  UI_LANG_UPDATED_AT: 'NOTE_WORD_UI_LANG_UPDATED_AT',
  WORDS_CACHE: 'NOTE_WORD_WORDS_CACHE_V1',
  REVIEW_OUTBOX: 'NOTE_WORD_REVIEW_OUTBOX_V1',
};

export const WORDS_CACHE_TTL_MS = 5 * 60 * 1000;

export const DEFAULT_LANG = 'English';
export const DEFAULT_UI_LANG = 'vi';

const inflightRequests = new Map();
const reviewSyncChains = new Map();
const reviewSyncSeq = new Map();
let memoryWordsCache = null;

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === null || event.key === STORAGE_KEYS.WORDS_CACHE) {
      memoryWordsCache = null;
    }
  });
}

export function cleanWordText(raw) {
  return String(raw || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[\u2018\u2019\u02BC\u2032\uFF07]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeWordKey(raw) {
  return cleanWordText(raw).toLowerCase();
}

function normalizeApiUrl(url) {
  const trimmed = String(url || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    parsed.pathname = parsed.pathname.replace(/\/+$/, '');
    return parsed.toString();
  } catch {
    return trimmed.replace(/\/+$/, '');
  }
}

function buildCacheKey(baseUrl, lang, userEmail = '') {
  const normalizedEmail = String(userEmail || getAuthSession()?.email || '')
    .trim()
    .toLowerCase();
  return `${normalizeApiUrl(baseUrl)}::${normalizedEmail}::${lang}`;
}

function readAllWordsCache() {
  if (memoryWordsCache !== null) {
    return memoryWordsCache;
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.WORDS_CACHE);
    if (!raw) {
      memoryWordsCache = {};
      return memoryWordsCache;
    }
    const parsed = JSON.parse(raw);
    memoryWordsCache = parsed && typeof parsed === 'object' ? parsed : {};
    return memoryWordsCache;
  } catch {
    memoryWordsCache = {};
    return memoryWordsCache;
  }
}

function writeAllWordsCache(cacheMap) {
  memoryWordsCache = cacheMap;
  try {
    localStorage.setItem(STORAGE_KEYS.WORDS_CACHE, JSON.stringify(cacheMap));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

function readWordsCache(cacheKey) {
  const all = readAllWordsCache();
  const entry = all[cacheKey];
  if (!entry || !Array.isArray(entry.words)) return null;
  const updatedAt = Number(entry.updatedAt) || 0;
  const isFresh = Date.now() - updatedAt < WORDS_CACHE_TTL_MS;
  return {
    words: entry.words,
    updatedAt,
    isFresh,
  };
}

function writeWordsCache(cacheKey, words) {
  const all = readAllWordsCache();
  all[cacheKey] = {
    words: Array.isArray(words) ? words : [],
    updatedAt: Date.now(),
  };
  writeAllWordsCache(all);
}

function mutateWordsCache(cacheKey, updater) {
  const all = readAllWordsCache();
  const entry = all[cacheKey];
  if (!entry || !Array.isArray(entry.words)) return;
  all[cacheKey] = {
    words: updater(entry.words),
    updatedAt: entry.updatedAt,
  };
  writeAllWordsCache(all);
}

export function getWordsCacheMeta({ lang = getCurrentLang(), url } = {}) {
  if (!url && isD1SyncActive()) {
    const cursor = getD1Cursor(lang);
    if (!cursor || (cursor.since <= 0 && cursor.words.length === 0)) {
      return null;
    }
    return {
      updatedAt: cursor.since || Date.now(),
      isFresh: true,
      count: cursor.words.length,
    };
  }
  const baseUrl = url !== undefined ? String(url).trim() : getApiUrl();
  if (!baseUrl) return null;
  const entry = readWordsCache(buildCacheKey(baseUrl, lang));
  if (!entry) return null;
  return {
    updatedAt: entry.updatedAt,
    isFresh: entry.isFresh,
    count: entry.words.length,
  };
}

export function patchCachedWord({ id, patch, lang = getCurrentLang(), url } = {}) {
  if (!id || !patch) return;
  if (isD1SyncActive()) {
    patchD1CachedWord({ id, patch, lang });
  }
  const baseUrl = url !== undefined ? String(url).trim() : getApiUrl();
  if (!baseUrl) return;
  const cacheKey = buildCacheKey(baseUrl, lang);
  mutateWordsCache(cacheKey, (words) =>
    words.map((item) => (item.id === id ? { ...item, ...patch } : item))
  );
}

export function getCachedDueWords({ lang = getCurrentLang(), url } = {}) {
  if (isD1SyncActive()) {
    const cursor = getD1Cursor(lang);
    if (!cursor || (cursor.since <= 0 && cursor.words.length === 0)) {
      return null;
    }
    return cursor.words.filter((w) => isWordDue(w));
  }
  const baseUrl = url !== undefined ? String(url).trim() : getApiUrl();
  if (!baseUrl) return null;
  const entry = readWordsCache(buildCacheKey(baseUrl, lang));
  if (!entry) return null;
  return entry.words.filter((w) => isWordDue(w));
}

export function clearWordsCache() {
  memoryWordsCache = {};
  try {
    localStorage.removeItem(STORAGE_KEYS.WORDS_CACHE);
  } catch {
    // Ignore storage errors
  }
}

export const SUPPORTED_LANGUAGES = [
  {
    value: 'English',
    labelVi: 'English (Mặc định - Phase 1)',
    labelEn: 'English (Default - Phase 1)',
  },
];

function readGasUrlMap() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.GAS_URLS_BY_EMAIL);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeGasUrlMap(map) {
  try {
    localStorage.setItem(STORAGE_KEYS.GAS_URLS_BY_EMAIL, JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
}

export function getApiUrl(emailOverride) {
  try {
    const email = String(
      emailOverride !== undefined ? emailOverride : getAuthSession()?.email || ''
    )
      .trim()
      .toLowerCase();
    const map = readGasUrlMap();

    if (email) {
      if (map[email]) {
        return String(map[email]).trim();
      }
      // Only fall back to legacy single-user GAS_WEB_APP_URL if no account has claimed the map yet
      if (Object.keys(map).length === 0) {
        return (localStorage.getItem(STORAGE_KEYS.GAS_URL) || '').trim();
      }
      return '';
    }

    return (localStorage.getItem(STORAGE_KEYS.GAS_URL) || '').trim();
  } catch {
    return '';
  }
}

export function setApiUrl(url, emailOverride) {
  const trimmed = String(url || '').trim();
  const email = String(
    emailOverride !== undefined ? emailOverride : getAuthSession()?.email || ''
  )
    .trim()
    .toLowerCase();

  try {
    if (email) {
      const map = readGasUrlMap();
      if (trimmed) {
        map[email] = trimmed;
      } else {
        delete map[email];
      }
      writeGasUrlMap(map);
    }

    if (trimmed) {
      localStorage.setItem(STORAGE_KEYS.GAS_URL, trimmed);
    } else {
      localStorage.removeItem(STORAGE_KEYS.GAS_URL);
    }
  } catch {
    // Ignore storage errors
  }
  return trimmed;
}

export function getCurrentLang() {
  try {
    return (localStorage.getItem(STORAGE_KEYS.LANG) || DEFAULT_LANG).trim() || DEFAULT_LANG;
  } catch {
    return DEFAULT_LANG;
  }
}

export function setCurrentLang(lang) {
  const cleaned = String(lang || DEFAULT_LANG).trim() || DEFAULT_LANG;
  localStorage.setItem(STORAGE_KEYS.LANG, cleaned);
  return cleaned;
}

export function getUiLang() {
  try {
    const val = (localStorage.getItem(STORAGE_KEYS.UI_LANG) || DEFAULT_UI_LANG).trim();
    return val === 'en' ? 'en' : 'vi';
  } catch {
    return DEFAULT_UI_LANG;
  }
}

export function hasStoredUiLang() {
  try {
    const val = (localStorage.getItem(STORAGE_KEYS.UI_LANG) || '').trim();
    return val === 'en' || val === 'vi';
  } catch {
    return false;
  }
}

export function getUiLangUpdatedAt() {
  try {
    return Number(localStorage.getItem(STORAGE_KEYS.UI_LANG_UPDATED_AT)) || 0;
  } catch {
    return 0;
  }
}

export function setUiLang(lang, updatedAt = Date.now()) {
  const normalized = lang === 'en' ? 'en' : 'vi';
  const ts = Number(updatedAt) || Date.now();
  try {
    localStorage.setItem(STORAGE_KEYS.UI_LANG, normalized);
    localStorage.setItem(STORAGE_KEYS.UI_LANG_UPDATED_AT, String(ts));
  } catch {
    // Ignore storage errors
  }
  return normalized;
}

function requireApiUrl(overrideUrl) {
  const url = overrideUrl !== undefined ? String(overrideUrl).trim() : getApiUrl();
  if (!url) {
    const isEn = getUiLang() === 'en';
    throw new Error(
      isEn
        ? 'Google Apps Script Web App URL is not configured. Please add it in Settings.'
        : 'Chưa cấu hình Google Apps Script Web App URL. Vui lòng nhập URL trong trang Cài đặt.'
    );
  }
  return url;
}

async function parseGasResponse(response) {
  const isEn = getUiLang() === 'en';
  if (!response.ok) {
    throw new Error(
      isEn
        ? `Server connection error (HTTP ${response.status}).`
        : `Lỗi kết nối máy chủ (HTTP ${response.status}).`
    );
  }

  let json;
  try {
    json = await response.json();
  } catch {
    throw new Error(
      isEn
        ? 'Invalid JSON response from Google Apps Script. Check your Web App URL and "Anyone" access setting.'
        : 'Phản hồi từ Google Apps Script không phải JSON hợp lệ. Hãy kiểm tra lại URL Web App và quyền truy cập "Anyone".'
    );
  }

  if (json && json.success === false) {
    if (json.code === 'UNAUTHORIZED') {
      clearWordsCache();
      clearAuthSession();
    }
    const err = new Error(
      json.error ||
        (isEn
          ? 'Google Apps Script request failed.'
          : 'Yêu cầu tới Google Apps Script thất bại.')
    );
    if (json.code) {
      err.code = json.code;
    }
    throw err;
  }

  return json;
}

async function postGas(payload, overrideUrl, overrideAuth, { keepalive = false } = {}) {
  const baseUrl = requireApiUrl(overrideUrl);
  let sessionToken = '';
  let idToken = '';

  if (typeof overrideAuth === 'string') {
    idToken = overrideAuth.trim();
  } else if (overrideAuth && typeof overrideAuth === 'object') {
    sessionToken = String(overrideAuth.sessionToken || '').trim();
    idToken = String(overrideAuth.idToken || '').trim();
  } else {
    const creds = getValidAuthCredentials();
    sessionToken = creds?.sessionToken || '';
    idToken = creds?.idToken || '';
  }

  if (!sessionToken && !idToken) {
    const isEn = getUiLang() === 'en';
    const err = new Error(
      isEn
        ? 'Please sign in with Google to access your vocabulary.'
        : 'Vui lòng đăng nhập bằng Google để truy cập sổ từ vựng.'
    );
    err.code = 'UNAUTHORIZED';
    throw err;
  }

  const body = { ...payload };
  if (sessionToken) {
    body.sessionToken = sessionToken;
  }
  if (idToken) {
    body.idToken = idToken;
  }

  const response = await fetch(baseUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/plain;charset=utf-8',
    },
    body: JSON.stringify(body),
    ...(keepalive ? { keepalive: true } : {}),
  });
  return parseGasResponse(response);
}

/**
 * Verify Google ID token or renew session token with the GAS backend.
 * Returns `{ user, sessionToken, sessionExp }`.
 */
export async function verifyAuthSession({ url, idToken, sessionToken } = {}) {
  const authOverride =
    idToken || sessionToken ? { idToken, sessionToken } : undefined;
  const json = await postGas({ action: 'AUTH_ME' }, url, authOverride);
  return {
    user: json.user || null,
    sessionToken: String(json.sessionToken || '').trim(),
    sessionExp: Number(json.sessionExp) || 0,
  };
}

/**
 * Fetch words from Google Sheets with Stale-While-Revalidate (SWR) localStorage cache
 * & in-flight deduplication.
 * Uses authenticated POST (`GET_WORDS`) so Google ID tokens are never placed in URL query strings.
 * @param {{ lang?: string, dueOnly?: boolean, url?: string, forceRefresh?: boolean, onRevalidated?: (words: Array) => void }} options
 */
export async function getWords({
  lang = getCurrentLang(),
  dueOnly = false,
  url,
  forceRefresh = false,
  onRevalidated,
} = {}) {
  if (!url && isD1SyncActive()) {
    const words = await pullD1Words({ lang, dueOnly, forceFull: forceRefresh });
    return words;
  }
  const baseUrl = requireApiUrl(url);
  const cacheKey = buildCacheKey(baseUrl, lang);

  const startNetworkFetch = () => {
    let fetchPromise = inflightRequests.get(cacheKey);
    if (!fetchPromise) {
      fetchPromise = postGas(
        {
          action: 'GET_WORDS',
          lang,
          dueOnly: false,
          clientToday: getTodayDateString(),
        },
        baseUrl
      )
        .then((json) => {
          const words = Array.isArray(json.data) ? json.data : [];
          writeWordsCache(cacheKey, words);
          return words;
        })
        .finally(() => {
          inflightRequests.delete(cacheKey);
        });

      inflightRequests.set(cacheKey, fetchPromise);
    }
    return fetchPromise;
  };

  if (!forceRefresh) {
    const cached = readWordsCache(cacheKey);
    if (cached) {
      // Stale-While-Revalidate: return cached words immediately even if >5 min old,
      // and silently revalidate in the background when stale & online.
      if (
        !cached.isFresh &&
        (typeof navigator === 'undefined' || navigator.onLine !== false)
      ) {
        startNetworkFetch()
          .then((freshWords) => {
            if (typeof onRevalidated === 'function') {
              onRevalidated(
                dueOnly ? freshWords.filter((w) => isWordDue(w)) : freshWords
              );
            }
          })
          .catch(() => {
            // Non-fatal background revalidation error
          });
      }
      return dueOnly ? cached.words.filter((w) => isWordDue(w)) : cached.words;
    }
  }

  const allWords = await startNetworkFetch();
  return dueOnly ? allWords.filter((w) => isWordDue(w)) : allWords;
}

/**
 * Add a new word (auto EN->VI translation if meaning is empty).
 */
export async function addWord({
  word,
  meaning = '',
  context = '',
  sourceUrl = '',
  phonetic = '',
  partOfSpeech = '',
  lang = getCurrentLang(),
}) {
  const cleanedWord = cleanWordText(word);
  if (!cleanedWord) {
    const isEn = getUiLang() === 'en';
    throw new Error(isEn ? 'Word cannot be empty.' : 'Từ vựng không được để trống.');
  }

  if (isD1SyncActive()) {
    return pushD1Add({
      lang,
      word: {
        word: cleanedWord,
        meaning: String(meaning || '').trim(),
        context: String(context || '').trim(),
        sourceUrl: String(sourceUrl || '').trim(),
        phonetic: String(phonetic || '').trim(),
        partOfSpeech: String(partOfSpeech || '').trim(),
      },
    });
  }

  const baseUrl = requireApiUrl();

  const json = await postGas(
    {
      action: 'ADD_WORD',
      lang,
      word: cleanedWord,
      meaning: String(meaning || '').trim(),
      context: String(context || '').trim(),
      sourceUrl: String(sourceUrl || '').trim(),
      phonetic: String(phonetic || '').trim(),
      partOfSpeech: String(partOfSpeech || '').trim(),
    },
    baseUrl
  );
  if (json.data && !json.duplicate) {
    const cacheKey = buildCacheKey(baseUrl, lang);
    const savedKey = normalizeWordKey(json.data.word);
    mutateWordsCache(cacheKey, (words) =>
      words.some(
        (item) => item.id === json.data.id || normalizeWordKey(item.word) === savedKey
      )
        ? words
        : [...words, json.data]
    );
  }
  return json.data;
}

/**
 * Sync SM-2 review result to D1 (when active) or Google Sheets.
 * Serializes updates per card ID in FIFO order so rapid repeated ratings
 * (e.g. Again -> requeued -> Good) never land out-of-order or overwrite newer local state.
 */
export function updateReview({
  id,
  repetition,
  interval,
  easeFactor,
  nextReviewDate,
  lastReviewedAt,
  quality,
  lang = getCurrentLang(),
  url,
  keepalive = false,
  forceGas = false,
}) {
  if (!forceGas && isD1SyncActive()) {
    return pushD1Review({
      lang,
      keepalive,
      payload: {
        id,
        repetition,
        interval,
        easeFactor,
        nextReviewDate,
        lastReviewedAt,
        quality,
      },
    });
  }
  const baseUrl = requireApiUrl(url);
  const cacheKey = buildCacheKey(baseUrl, lang);
  const lockKey = `${cacheKey}::${id}`;
  const seq = (reviewSyncSeq.get(lockKey) || 0) + 1;
  reviewSyncSeq.set(lockKey, seq);

  const prevChain = reviewSyncChains.get(lockKey) || Promise.resolve();

  const runSync = async () => {
    const json = await postGas(
      {
        action: 'UPDATE_REVIEW',
        lang,
        id,
        repetition,
        interval,
        easeFactor,
        nextReviewDate,
        lastReviewedAt,
        quality,
        sm2Mode: getSm2Mode(),
        clientToday: getTodayDateString(),
      },
      baseUrl,
      undefined,
      { keepalive }
    );
    // Only apply server response to local cache if no newer rating for this card is queued
    if (json.data && reviewSyncSeq.get(lockKey) === seq) {
      mutateWordsCache(cacheKey, (words) =>
        words.map((item) => (item.id === id ? { ...item, ...json.data } : item))
      );
    }
    return json.data;
  };

  const nextChain = prevChain.catch(() => {}).then(runSync);
  reviewSyncChains.set(lockKey, nextChain);

  nextChain
    .finally(() => {
      if (reviewSyncChains.get(lockKey) === nextChain) {
        reviewSyncChains.delete(lockKey);
      }
    })
    .catch(() => {});

  return nextChain;
}

/**
 * Sync multiple SM-2 review results in a single batch (D1 `/api/sync` or GAS `BATCH_SYNC`),
 * gracefully falling back to sequential `updateReview()` if GAS does not support `BATCH_SYNC`.
 */
export async function updateReviewsBatch({
  reviews = [],
  lang = getCurrentLang(),
  url,
  forceGas = false,
} = {}) {
  const list = Array.isArray(reviews) ? reviews.filter((r) => r && r.id) : [];
  if (list.length === 0) {
    return { syncedIds: [], failedItems: [] };
  }

  if (!forceGas && isD1SyncActive()) {
    try {
      const res = await pushD1ReviewsBatch({ reviews: list, lang });
      const failedById = new Map();
      for (const f of res.failedOps || []) {
        const err = new Error(f.error || 'D1 review failed.');
        err.code = f.code || 'D1_OP_ERROR';
        if (f.id) failedById.set(f.id, err);
      }
      const syncedIds = [];
      const failedItems = [];
      for (const item of list) {
        if (failedById.has(item.id)) {
          failedItems.push({ item, error: failedById.get(item.id) });
        } else {
          syncedIds.push(item.id);
        }
      }
      return { syncedIds, failedItems };
    } catch (err) {
      return {
        syncedIds: [],
        failedItems: list.map((item) => ({ item, error: err })),
      };
    }
  }

  const baseUrl = requireApiUrl(url);
  const cacheKey = buildCacheKey(baseUrl, lang);
  const today = getTodayDateString();
  const sm2Mode = getSm2Mode();

  try {
    const ops = list.map((item, idx) => ({
      clientOpId: `revb-${Date.now()}-${idx}-${item.id}`,
      type: 'REVIEW',
      payload: {
        id: item.id,
        repetition: item.repetition,
        interval: item.interval,
        easeFactor: item.easeFactor,
        nextReviewDate: item.nextReviewDate,
        lastReviewedAt: item.lastReviewedAt,
        quality: item.quality,
        sm2Mode,
        clientToday: today,
      },
    }));

    const json = await postGas(
      {
        action: 'BATCH_SYNC',
        lang,
        clientToday: today,
        sm2Mode,
        ops,
      },
      baseUrl
    );

    const results = Array.isArray(json?.data?.results)
      ? json.data.results
      : Array.isArray(json?.results)
        ? json.results
        : [];
    const byOpId = new Map(ops.map((op, idx) => [op.clientOpId, list[idx]]));
    const updatedMap = new Map();
    const syncedIds = [];
    const failedItems = [];
    const handledIds = new Set();

    for (const r of results) {
      const orig = byOpId.get(r?.clientOpId);
      if (!orig) continue;
      handledIds.add(orig.id);
      if (r.ok) {
        syncedIds.push(orig.id);
        if (r.word && r.word.id) {
          updatedMap.set(r.word.id, r.word);
        }
      } else {
        const err = new Error(r.error || 'Batch review failed.');
        if (r.code) err.code = r.code;
        failedItems.push({ item: orig, error: err });
      }
    }

    for (const item of list) {
      if (!handledIds.has(item.id)) {
        const err = new Error('Missing batch result for word.');
        failedItems.push({ item, error: err });
      }
    }

    if (updatedMap.size > 0) {
      mutateWordsCache(cacheKey, (words) =>
        words.map((w) => (updatedMap.has(w.id) ? { ...w, ...updatedMap.get(w.id) } : w))
      );
    }

    return { syncedIds, failedItems };
  } catch (err) {
    if (err?.code === 'UNAUTHORIZED') {
      return {
        syncedIds: [],
        failedItems: list.map((item) => ({ item, error: err })),
      };
    }

    const msg = String(err?.message || '');
    const isUnsupported =
      err?.code === 'INVALID_ACTION' ||
      /unsupported.*action|unknown.*action|invalid.*action|BATCH_SYNC/i.test(msg);

    if (!isUnsupported) {
      return {
        syncedIds: [],
        failedItems: list.map((item) => ({ item, error: err })),
      };
    }

    // Legacy GAS deployment without BATCH_SYNC: fall back sequentially to avoid ScriptLock contention
    const syncedIds = [];
    const failedItems = [];
    for (const item of list) {
      try {
        await updateReview({
          ...item,
          lang,
          url: baseUrl,
          forceGas: true,
        });
        syncedIds.push(item.id);
      } catch (seqErr) {
        failedItems.push({ item, error: seqErr });
        if (seqErr?.code === 'UNAUTHORIZED') {
          const restIdx = list.indexOf(item) + 1;
          for (let j = restIdx; j < list.length; j += 1) {
            failedItems.push({ item: list[j], error: seqErr });
          }
          break;
        }
      }
    }
    return { syncedIds, failedItems };
  }
}

const inflightOutboxFlushes = new Map();

function readRawReviewOutbox() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.REVIEW_OUTBOX);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeRawReviewOutbox(items) {
  try {
    if (!items || items.length === 0) {
      localStorage.removeItem(STORAGE_KEYS.REVIEW_OUTBOX);
    } else {
      localStorage.setItem(STORAGE_KEYS.REVIEW_OUTBOX, JSON.stringify(items));
    }
  } catch {
    // Ignore storage quota or private mode errors
  }
}

export function isRetryableSyncError(err) {
  if (!err) return true;
  if (err.code === 'UNAUTHORIZED') return false;
  if (err.code === 'LOCK_TIMEOUT') return true;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  const msg = String(err.message || '');
  if (/failed to fetch|networkerror|load failed|timeout|http 5\d\d|http 429/i.test(msg)) {
    return true;
  }
  return err.name === 'TypeError';
}

function resolveOutboxScope(url) {
  if (isD1SyncActive()) return 'd1';
  return url !== undefined ? String(url).trim() : getApiUrl();
}

export function getPendingReviewOutbox({ lang = getCurrentLang(), url } = {}) {
  const scope = resolveOutboxScope(url);
  if (!scope) return [];
  const cacheKey = buildCacheKey(scope, lang);
  return readRawReviewOutbox().filter((item) => item && item.cacheKey === cacheKey);
}

export function enqueueReviewOutbox({
  id,
  word = '',
  repetition,
  interval,
  easeFactor,
  nextReviewDate,
  lastReviewedAt,
  quality,
  lang = getCurrentLang(),
  url,
}) {
  const scope = resolveOutboxScope(url);
  if (!scope || !id) return [];
  const cacheKey = buildCacheKey(scope, lang);
  const existing = readRawReviewOutbox();
  const nextItem = {
    cacheKey,
    url: scope === 'd1' ? '' : scope,
    lang,
    id,
    word,
    repetition,
    interval,
    easeFactor,
    nextReviewDate,
    lastReviewedAt,
    quality,
    queuedAt: Date.now(),
  };
  const filtered = existing.filter(
    (entry) => !(entry && entry.cacheKey === cacheKey && entry.id === id)
  );
  filtered.push(nextItem);
  writeRawReviewOutbox(filtered);
  return filtered.filter((item) => item.cacheKey === cacheKey);
}

export function removeReviewOutboxItem({ id, lang = getCurrentLang(), url } = {}) {
  const scope = resolveOutboxScope(url);
  if (!scope || !id) return [];
  const cacheKey = buildCacheKey(scope, lang);
  const existing = readRawReviewOutbox();
  const next = existing.filter(
    (entry) => !(entry && entry.cacheKey === cacheKey && entry.id === id)
  );
  if (next.length !== existing.length) {
    writeRawReviewOutbox(next);
  }
  return next.filter((item) => item.cacheKey === cacheKey);
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function flushReviewOutbox({
  lang = getCurrentLang(),
  url,
  onItemSynced,
} = {}) {
  const scope = resolveOutboxScope(url);
  if (!scope) {
    return { synced: 0, remaining: 0, lastError: null };
  }
  const cacheKey = buildCacheKey(scope, lang);
  if (inflightOutboxFlushes.has(cacheKey)) {
    return inflightOutboxFlushes.get(cacheKey);
  }

  const promise = (async () => {
    const queue = getPendingReviewOutbox({ lang, url: scope === 'd1' ? undefined : scope });
    if (queue.length === 0) {
      return { synced: 0, remaining: 0, lastError: null };
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { synced: 0, remaining: queue.length, lastError: null };
    }

    let synced = 0;
    let lastError = null;

    if (scope === 'd1' && queue.length > 1) {
      try {
        const res = await pushD1ReviewsBatch({ reviews: queue, lang });
        const failedById = new Map();
        for (const f of res.failedOps || []) {
          const err = new Error(f.error || 'D1 review failed.');
          err.code = f.code || 'D1_OP_ERROR';
          if (f.id) failedById.set(f.id, err);
        }
        for (const item of queue) {
          const err = failedById.get(item.id);
          if (!err) {
            removeReviewOutboxItem({ id: item.id, lang: item.lang });
            synced += 1;
            onItemSynced?.(item);
          } else {
            lastError = err;
            if (!isRetryableSyncError(err) && err.code !== 'UNAUTHORIZED') {
              removeReviewOutboxItem({ id: item.id, lang: item.lang });
            }
          }
        }
      } catch (err) {
        lastError = err;
      }
      return {
        synced,
        remaining: getPendingReviewOutbox({ lang }).length,
        lastError,
      };
    }

    for (const item of queue) {
      let attempt = 0;
      const maxAttempts = 2;
      let succeeded = false;

      while (attempt < maxAttempts && !succeeded) {
        attempt += 1;
        try {
          await updateReview({
            id: item.id,
            repetition: item.repetition,
            interval: item.interval,
            easeFactor: item.easeFactor,
            nextReviewDate: item.nextReviewDate,
            lastReviewedAt: item.lastReviewedAt,
            quality: item.quality,
            lang: item.lang,
            url: scope === 'd1' ? undefined : item.url || scope,
          });
          removeReviewOutboxItem({
            id: item.id,
            lang: item.lang,
            url: scope === 'd1' ? undefined : item.url || scope,
          });
          synced += 1;
          succeeded = true;
          onItemSynced?.(item);
        } catch (err) {
          lastError = err;
          if (err?.code === 'UNAUTHORIZED') {
            // Keep pending items intact until user re-authenticates
            return {
              synced,
              remaining: getPendingReviewOutbox({
                lang,
                url: scope === 'd1' ? undefined : scope,
              }).length,
              lastError,
            };
          }
          if (err?.code === 'LOCK_TIMEOUT' && attempt < maxAttempts) {
            await sleepMs(600 * attempt);
            continue;
          }
          if (!isRetryableSyncError(err)) {
            // Drop permanently failing ops (e.g. NOT_FOUND / BAD_REQUEST / FORBIDDEN) so the queue cannot stall forever
            removeReviewOutboxItem({
              id: item.id,
              lang: item.lang,
              url: scope === 'd1' ? undefined : item.url || scope,
            });
            break;
          }
          break;
        }
      }
    }

    return {
      synced,
      remaining: getPendingReviewOutbox({
        lang,
        url: scope === 'd1' ? undefined : scope,
      }).length,
      lastError,
    };
  })().finally(() => {
    inflightOutboxFlushes.delete(cacheKey);
  });

  inflightOutboxFlushes.set(cacheKey, promise);
  return promise;
}

/**
 * Edit an existing word's text, meaning, context, or sourceUrl.
 */
export async function editWord({
  id,
  word,
  meaning,
  context,
  sourceUrl,
  phonetic,
  partOfSpeech,
  lang = getCurrentLang(),
}) {
  const cleanedWord = word !== undefined ? cleanWordText(word) : undefined;
  if (isD1SyncActive()) {
    return pushD1Edit({
      lang,
      payload: {
        id,
        word: cleanedWord,
        meaning,
        context,
        sourceUrl,
        phonetic,
        partOfSpeech,
      },
    });
  }
  const baseUrl = requireApiUrl();
  const json = await postGas(
    {
      action: 'EDIT_WORD',
      lang,
      id,
      word: cleanedWord,
      meaning,
      context,
      sourceUrl,
      phonetic,
      partOfSpeech,
    },
    baseUrl
  );
  if (json.data) {
    const cacheKey = buildCacheKey(baseUrl, lang);
    mutateWordsCache(cacheKey, (words) =>
      words.map((item) => (item.id === id ? { ...item, ...json.data } : item))
    );
  }
  return json.data;
}

/**
 * Delete a word by id.
 */
export async function deleteWord({ id, lang = getCurrentLang(), keepalive = false }) {
  if (isD1SyncActive()) {
    return pushD1Delete({ id, lang, keepalive });
  }
  const baseUrl = requireApiUrl();
  const json = await postGas(
    {
      action: 'DELETE_WORD',
      lang,
      id,
    },
    baseUrl,
    undefined,
    { keepalive }
  );
  const deletedId = json.deletedId || id;
  const cacheKey = buildCacheKey(baseUrl, lang);
  mutateWordsCache(cacheKey, (words) => words.filter((item) => item.id !== deletedId));
  return deletedId;
}

/**
 * Batch-backfill `partOfSpeech` for existing English words missing POS.
 */
export async function backfillPartOfSpeech({
  lang = getCurrentLang(),
  limit = 20,
  skipIds = [],
} = {}) {
  const baseUrl = requireApiUrl();
  const json = await postGas(
    {
      action: 'BACKFILL_POS',
      lang,
      limit,
      skipIds,
    },
    baseUrl
  );
  const result = json.data || {
    updatedCount: 0,
    checkedCount: 0,
    remainingCount: 0,
    skippedIds: [],
    updatedItems: [],
  };

  if (Array.isArray(result.updatedItems) && result.updatedItems.length > 0) {
    const posById = new Map(
      result.updatedItems.map((entry) => [entry.id, entry.partOfSpeech])
    );
    const cacheKey = buildCacheKey(baseUrl, lang);
    mutateWordsCache(cacheKey, (words) =>
      words.map((item) =>
        posById.has(item.id)
          ? { ...item, partOfSpeech: posById.get(item.id) }
          : item
      )
    );
  }

  return result;
}

/**
 * Fetch aggregated learning statistics (`GET_STATS`) from GAS backend when supported.
 * Returns `null` gracefully on older GAS deployments that do not implement `GET_STATS`.
 */
export async function getStats({
  lang = getCurrentLang(),
  days = 90,
  url,
} = {}) {
  if (!url && isD1SyncActive()) {
    try {
      return await getD1Stats({ lang, days });
    } catch (err) {
      if (err?.code === 'UNAUTHORIZED') throw err;
      return null;
    }
  }
  const baseUrl = requireApiUrl(url);
  try {
    const json = await postGas(
      {
        action: 'GET_STATS',
        lang,
        days,
        clientToday: getTodayDateString(),
      },
      baseUrl
    );
    return json.data || null;
  } catch (err) {
    if (err?.code === 'UNAUTHORIZED') {
      throw err;
    }
    return null;
  }
}

/**
 * Bulk-import words preferring `BATCH_SYNC` when supported by GAS,
 * with automatic fallback to sequential `addWord()` on older deployments.
 */
export async function batchAddWords({
  items = [],
  lang = getCurrentLang(),
  url,
  onProgress,
} = {}) {
  const baseUrl = requireApiUrl(url);
  const validItems = (Array.isArray(items) ? items : [])
    .map((item) => ({
      word: cleanWordText(item?.word),
      meaning: String(item?.meaning || '').trim(),
      context: String(item?.context || '').trim(),
      phonetic: String(item?.phonetic || '').trim(),
      partOfSpeech: String(item?.partOfSpeech || '').trim(),
      sourceUrl: String(item?.sourceUrl || '').trim(),
    }))
    .filter((item) => Boolean(item.word));

  if (validItems.length === 0) {
    return { addedWords: [], failedCount: 0, usedBatch: false };
  }

  if (!url && isD1SyncActive()) {
    const mig = await migrateGasWordsToD1({ words: validItems, lang, onProgress });
    return { addedWords: mig.addedWords, failedCount: mig.failedCount, usedBatch: true };
  }

  const cacheKey = buildCacheKey(baseUrl, lang);
  const addedWords = [];
  let failedCount = 0;

  // Try BATCH_SYNC in chunks of 50 first
  try {
    const CHUNK_SIZE = 50;
    let processed = 0;
    for (let i = 0; i < validItems.length; i += CHUNK_SIZE) {
      const chunk = validItems.slice(i, i + CHUNK_SIZE);
      const ops = chunk.map((item, idx) => ({
        clientOpId: `imp-${Date.now()}-${i + idx}`,
        type: 'ADD',
        payload: item,
      }));
      const json = await postGas(
        {
          action: 'BATCH_SYNC',
          lang,
          clientToday: getTodayDateString(),
          ops,
        },
        baseUrl
      );
      const results = Array.isArray(json?.data?.results)
        ? json.data.results
        : Array.isArray(json?.results)
          ? json.results
          : [];
      for (const res of results) {
        if (res?.ok && res.word) {
          addedWords.push(res.word);
        } else if (!res?.ok) {
          failedCount += 1;
        }
      }
      processed += chunk.length;
      onProgress?.(processed, validItems.length);
    }

    if (addedWords.length > 0) {
      mutateWordsCache(cacheKey, (words) => {
        const existingKeys = new Set(words.map((w) => normalizeWordKey(w.word)));
        const existingIds = new Set(words.map((w) => w.id));
        const uniqueAdded = addedWords.filter(
          (w) => !existingIds.has(w.id) && !existingKeys.has(normalizeWordKey(w.word))
        );
        return [...uniqueAdded, ...words];
      });
    }

    return { addedWords, failedCount, usedBatch: true };
  } catch (err) {
    if (err?.code === 'UNAUTHORIZED') {
      throw err;
    }
    // Fallback to sequential addWord() if backend does not support BATCH_SYNC
  }

  let processed = 0;
  for (const item of validItems) {
    try {
      const saved = await addWord({ ...item, lang });
      if (saved) addedWords.push(saved);
    } catch {
      failedCount += 1;
    }
    processed += 1;
    onProgress?.(processed, validItems.length);
  }

  return { addedWords, failedCount, usedBatch: false };
}
