/**
 * NoteWords Background Service Worker (Manifest V3)
 *
 * - Receives SAVE_WORD messages from content.js and posts ADD_WORD to Google Apps Script
 *   (with AbortController timeout, quick retry, and offline PENDING_WORD_SAVES queue).
 * - Registers Context Menu ("Save to NoteWords") and Keyboard Shortcut (`Alt+S`).
 * - Fetches due words count from GAS and updates the extension toolbar badge (`chrome.action`).
 * - Stores no persistent state in global variables (MV3 service worker safe); persists cache in chrome.storage.
 */

import {
  clearStoredAuthSession,
  ensureFreshAuthSession,
  getStoredAuthSession,
  hasAuthToken,
  hasD1Token,
  normalizeSyncBackend,
  pullAndApplyCloudProfile,
  saveCloudProfile,
  setGasUrlForEmail,
  signInWithGoogle,
  SYNC_BACKEND_KEY,
} from './auth';
import {
  DEFAULT_SHEET_LANG,
  fetchWithTimeout,
  getTodayDateString,
  normalizeGasUrl,
} from '../utils/common';

const ALARM_NAME = 'notewords-refresh-due-badge';
const CONTEXT_MENU_ID = 'notewords-save-selection';
const BADGE_BG_COLOR = '#2563eb';
const CACHE_TTL_MS = 15 * 60 * 1000;
const QUICK_RETRY_DELAY_MS = 1200;
const MAX_PENDING_SAVES = 100;
const MAX_RETRY_ATTEMPTS = 10;

const DEFAULT_SYNC_API_URL = 'https://notewords-api.cuongzhuynh.workers.dev/api/sync';
const D1_SYNC_CURSOR_KEY = 'D1_SYNC_CURSOR';
const D1_WORDS_CACHE_KEY = 'D1_WORDS_CACHE';
const D1_MAX_OPS_PER_BATCH = 100;

const PENDING_SAVES_KEY = 'PENDING_WORD_SAVES';
const PENDING_REVIEWS_KEY = 'PENDING_REVIEW_UPDATES';
const WEB_APP_TAB_PATTERNS = [
  'https://note-word.pages.dev/*',
  'https://*.note-word.pages.dev/*',
  'http://localhost/*',
  'http://127.0.0.1/*',
];
const CACHE_STORAGE_KEYS = [
  'CACHED_DUE_WORDS',
  'CACHED_DUE_UPDATED_AT',
  'CACHED_DUE_KEY',
  'CACHED_DUE_DATE',
];
const ALL_CACHE_STORAGE_KEYS = [
  'CACHED_ALL_WORDS',
  'CACHED_ALL_UPDATED_AT',
  'CACHED_ALL_KEY',
  'CACHED_ALL_DATE',
];
const ALL_CACHE_TTL_MS = 30 * 60 * 1000;

const inflightDueSyncs = new Map();
const inflightAllSyncs = new Map();
const inflightWordSaves = new Map();
let inflightPendingFlush = null;
let inflightReviewFlush = null;

function cleanWordText(raw) {
  return String(raw || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[\u2018\u2019\u02BC\u2032\uFF07]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeWordKey(raw) {
  return cleanWordText(raw).toLowerCase();
}

function buildCacheKey(gasUrl, sheetLang, userEmail = '') {
  const email = String(userEmail || '').trim().toLowerCase();
  return `${gasUrl}::${email}::${sheetLang}`;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function applyBadgeCount(count) {
  const numeric = Math.max(0, Number(count) || 0);
  const text = numeric > 0 ? (numeric > 99 ? '99+' : String(numeric)) : '';
  await chrome.action.setBadgeBackgroundColor({ color: BADGE_BG_COLOR });
  if (chrome.action.setBadgeTextColor) {
    await chrome.action.setBadgeTextColor({ color: '#ffffff' });
  }
  await chrome.action.setBadgeText({ text });
}

function buildAuthPayload(authSession) {
  if (authSession?.sessionToken) {
    return { sessionToken: authSession.sessionToken };
  }
  return { idToken: authSession?.idToken || '' };
}

function getSyncApiUrl() {
  try {
    const explicit = String(import.meta.env?.VITE_SYNC_API_URL || '').trim();
    if (explicit) return explicit;
    const base = String(import.meta.env?.VITE_CLOUD_API_BASE || '')
      .trim()
      .replace(/\/+$/, '');
    if (base) return `${base}/api/sync`;
    return DEFAULT_SYNC_API_URL;
  } catch {
    return DEFAULT_SYNC_API_URL;
  }
}

function getD1Bearer(authSession) {
  return String(authSession?.profileToken || authSession?.idToken || '').trim();
}

function makeClientOpId(prefix = 'op') {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function filterDueWords(words, todayStr) {
  if (!Array.isArray(words)) return [];
  return words.filter((w) => {
    const nextDate = String(w?.nextReviewDate || '').slice(0, 10);
    return !nextDate || nextDate <= todayStr;
  });
}

function buildD1ScopeKey(email, lang) {
  return `${String(email || '').trim().toLowerCase()}::${lang}`;
}

async function getD1Cursor(email, lang) {
  const data = await chrome.storage.local.get([D1_SYNC_CURSOR_KEY]);
  const map =
    data[D1_SYNC_CURSOR_KEY] && typeof data[D1_SYNC_CURSOR_KEY] === 'object'
      ? data[D1_SYNC_CURSOR_KEY]
      : {};
  return Number(map[buildD1ScopeKey(email, lang)]) || 0;
}

async function getD1WordsMap(email, lang) {
  const data = await chrome.storage.local.get([D1_WORDS_CACHE_KEY]);
  const all =
    data[D1_WORDS_CACHE_KEY] && typeof data[D1_WORDS_CACHE_KEY] === 'object'
      ? data[D1_WORDS_CACHE_KEY]
      : {};
  const list = all[buildD1ScopeKey(email, lang)];
  return Array.isArray(list) ? list : [];
}

async function mergeD1Delta(email, lang, syncData) {
  const scopeKey = buildD1ScopeKey(email, lang);
  const stored = await chrome.storage.local.get([
    D1_WORDS_CACHE_KEY,
    D1_SYNC_CURSOR_KEY,
  ]);
  const wordsCache =
    stored[D1_WORDS_CACHE_KEY] && typeof stored[D1_WORDS_CACHE_KEY] === 'object'
      ? { ...stored[D1_WORDS_CACHE_KEY] }
      : {};
  const cursorMap =
    stored[D1_SYNC_CURSOR_KEY] && typeof stored[D1_SYNC_CURSOR_KEY] === 'object'
      ? { ...stored[D1_SYNC_CURSOR_KEY] }
      : {};

  const byId = new Map();
  if (!syncData?.fullSync && Array.isArray(wordsCache[scopeKey])) {
    for (const w of wordsCache[scopeKey]) {
      if (w?.id) byId.set(w.id, w);
    }
  }
  if (Array.isArray(syncData?.upserted)) {
    for (const w of syncData.upserted) {
      if (w?.id) byId.set(w.id, w);
    }
  }
  if (Array.isArray(syncData?.deletedIds)) {
    for (const id of syncData.deletedIds) {
      byId.delete(id);
    }
  }

  const merged = Array.from(byId.values());
  wordsCache[scopeKey] = merged;
  if (Number(syncData?.serverTime) > 0) {
    cursorMap[scopeKey] = Number(syncData.serverTime);
  }

  await chrome.storage.local.set({
    [D1_WORDS_CACHE_KEY]: wordsCache,
    [D1_SYNC_CURSOR_KEY]: cursorMap,
  });

  return merged;
}

async function postD1Sync(authSession, { lang, since = 0, ops = [] }, uiLang = 'vi') {
  const bearer = getD1Bearer(authSession);
  if (!bearer) {
    return {
      ok: false,
      code: 'UNAUTHORIZED',
      error:
        uiLang === 'en'
          ? 'Please sign in with Google to sync with Cloudflare D1.'
          : 'Vui lòng đăng nhập Google để đồng bộ với Cloudflare D1.',
    };
  }

  let response;
  try {
    response = await fetchWithTimeout(getSyncApiUrl(), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bearer}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        lang,
        since: Number(since) || 0,
        clientToday: getTodayDateString(),
        ops: Array.isArray(ops) ? ops.slice(0, D1_MAX_OPS_PER_BATCH) : [],
      }),
    });
  } catch (err) {
    const isTimeout =
      err?.name === 'AbortError' || err?.message === 'REQUEST_TIMEOUT';
    return {
      ok: false,
      code: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
      error: isTimeout
        ? uiLang === 'en'
          ? 'Request to Cloudflare D1 timed out.'
          : 'Yêu cầu tới Cloudflare D1 quá thời gian chờ.'
        : err?.message || 'Network error',
    };
  }

  if (response.status === 401) {
    await clearStoredAuthSession();
    await chrome.storage.local.remove(CACHE_STORAGE_KEYS);
    await applyBadgeCount(0);
    return {
      ok: false,
      code: 'UNAUTHORIZED',
      httpStatus: 401,
      error:
        uiLang === 'en'
          ? 'Session expired. Please sign in again.'
          : 'Phiên đăng nhập hết hạn. Vui lòng đăng nhập lại.',
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      httpStatus: response.status,
      error: `HTTP ${response.status}`,
    };
  }

  let json;
  try {
    json = await response.json();
  } catch {
    return {
      ok: false,
      code: 'INVALID_JSON',
      error: 'Invalid JSON response from D1 sync API',
    };
  }

  if (!json || json.success === false) {
    return {
      ok: false,
      code: json?.code,
      error: json?.error || 'D1 sync failed',
    };
  }

  return { ok: true, data: json };
}

async function syncAndCacheD1DueWords({ lang, authSession, uiLang, force = false }) {
  const userEmail = String(authSession?.email || '').trim().toLowerCase();
  const cacheKey = buildCacheKey('d1', lang, userEmail);
  const todayStr = getTodayDateString();

  if (!force) {
    const cached = await chrome.storage.local.get(CACHE_STORAGE_KEYS);
    const updatedAt = Number(cached.CACHED_DUE_UPDATED_AT) || 0;
    const isFresh =
      cached.CACHED_DUE_KEY === cacheKey &&
      cached.CACHED_DUE_DATE === todayStr &&
      Array.isArray(cached.CACHED_DUE_WORDS) &&
      Date.now() - updatedAt < CACHE_TTL_MS;

    if (isFresh) {
      await applyBadgeCount(cached.CACHED_DUE_WORDS.length);
      return {
        ok: true,
        words: cached.CACHED_DUE_WORDS,
        fromCache: true,
        updatedAt,
      };
    }
  }

  if (inflightDueSyncs.has(cacheKey)) {
    return await inflightDueSyncs.get(cacheKey);
  }

  const syncPromise = (async () => {
    const existingList = await getD1WordsMap(userEmail, lang);
    const since = existingList.length > 0 ? await getD1Cursor(userEmail, lang) : 0;
    const res = await postD1Sync(authSession, { lang, since, ops: [] }, uiLang);
    if (!res.ok) {
      return { ...res, words: [] };
    }

    const merged = await mergeD1Delta(userEmail, lang, res.data);
    const dueWords = filterDueWords(merged, todayStr);
    const updatedAt = Date.now();
    await chrome.storage.local.set({
      CACHED_DUE_WORDS: dueWords,
      CACHED_DUE_UPDATED_AT: updatedAt,
      CACHED_DUE_KEY: cacheKey,
      CACHED_DUE_DATE: todayStr,
    });
    await applyBadgeCount(dueWords.length);
    return { ok: true, words: dueWords, fromCache: false, updatedAt };
  })();

  inflightDueSyncs.set(cacheKey, syncPromise);
  try {
    return await syncPromise;
  } finally {
    if (inflightDueSyncs.get(cacheKey) === syncPromise) {
      inflightDueSyncs.delete(cacheKey);
    }
  }
}

function isRetryableResponse(res) {
  if (!res) return true;
  if (res.code === 'LOCK_TIMEOUT' || res.code === 'TIMEOUT' || res.code === 'NETWORK_ERROR') {
    return true;
  }
  if (res.httpStatus && (res.httpStatus === 429 || res.httpStatus >= 500)) {
    return true;
  }
  return false;
}

async function getPendingWordSaves() {
  const data = await chrome.storage.local.get([PENDING_SAVES_KEY]);
  return Array.isArray(data[PENDING_SAVES_KEY]) ? data[PENDING_SAVES_KEY] : [];
}

async function setPendingWordSaves(items) {
  const trimmed = Array.isArray(items) ? items.slice(-MAX_PENDING_SAVES) : [];
  await chrome.storage.local.set({ [PENDING_SAVES_KEY]: trimmed });
  return trimmed;
}

async function enqueuePendingWordSave(entry) {
  const current = await getPendingWordSaves();
  const idx = current.findIndex((item) => item.key === entry.key);
  if (idx >= 0) {
    current[idx] = {
      ...current[idx],
      context: entry.context || current[idx].context,
      sourceUrl: entry.sourceUrl || current[idx].sourceUrl,
      lastError: entry.lastError || current[idx].lastError,
      updatedAt: Date.now(),
    };
  } else {
    current.push({
      ...entry,
      attempts: 1,
      queuedAt: Date.now(),
      updatedAt: Date.now(),
    });
  }
  await setPendingWordSaves(current);
}

async function getPendingReviewUpdates() {
  const data = await chrome.storage.local.get([PENDING_REVIEWS_KEY]);
  return Array.isArray(data[PENDING_REVIEWS_KEY]) ? data[PENDING_REVIEWS_KEY] : [];
}

async function setPendingReviewUpdates(items) {
  const trimmed = Array.isArray(items) ? items.slice(-MAX_PENDING_SAVES) : [];
  await chrome.storage.local.set({ [PENDING_REVIEWS_KEY]: trimmed });
  return trimmed;
}

async function enqueuePendingReviewUpdate(entry) {
  const current = await getPendingReviewUpdates();
  const idx = current.findIndex((item) => item.key === entry.key);
  if (idx >= 0) {
    current[idx] = {
      ...current[idx],
      ...entry,
      attempts: (Number(current[idx].attempts) || 1),
      updatedAt: Date.now(),
    };
  } else {
    current.push({
      ...entry,
      attempts: 1,
      queuedAt: Date.now(),
      updatedAt: Date.now(),
    });
  }
  await setPendingReviewUpdates(current);
}

async function removeWordFromDueCache(gasUrl, lang, userEmail, wordId) {
  if (!wordId) return;
  const cacheKey = buildCacheKey(gasUrl, lang, userEmail);
  const todayStr = getTodayDateString();
  const cached = await chrome.storage.local.get(CACHE_STORAGE_KEYS);

  if (
    cached.CACHED_DUE_KEY === cacheKey &&
    cached.CACHED_DUE_DATE === todayStr &&
    Array.isArray(cached.CACHED_DUE_WORDS)
  ) {
    const nextWords = cached.CACHED_DUE_WORDS.filter((w) => w.id !== wordId);
    if (nextWords.length !== cached.CACHED_DUE_WORDS.length) {
      await chrome.storage.local.set({
        CACHED_DUE_WORDS: nextWords,
        CACHED_DUE_UPDATED_AT: Date.now(),
      });
      await applyBadgeCount(nextWords.length);
    }
  }
}

async function notifyWebTabsReviewUpdated(payload) {
  if (!chrome.tabs?.query) return;
  try {
    const tabs = await chrome.tabs.query({ url: WEB_APP_TAB_PATTERNS });
    for (const tab of tabs) {
      if (tab?.id === undefined) continue;
      chrome.tabs
        .sendMessage(tab.id, {
          type: 'EXT_REVIEW_UPDATED',
          payload,
        })
        .catch(() => {
          // Ignore tabs without active content script
        });
    }
  } catch {
    // Ignore tabs query errors
  }
}

async function postUpdateReviewOnce(gasUrl, authSession, reviewPayload, uiLang) {
  let response;
  try {
    response = await fetchWithTimeout(gasUrl, {
      method: 'POST',
      redirect: 'follow',
      credentials: 'omit',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify({
        action: 'UPDATE_REVIEW',
        lang: reviewPayload.lang,
        id: reviewPayload.id,
        repetition: reviewPayload.repetition,
        interval: reviewPayload.interval,
        easeFactor: reviewPayload.easeFactor,
        nextReviewDate: reviewPayload.nextReviewDate,
        lastReviewedAt: reviewPayload.lastReviewedAt,
        quality: reviewPayload.quality,
        clientToday: getTodayDateString(),
        ...buildAuthPayload(authSession),
      }),
    });
  } catch (err) {
    const isTimeout =
      err?.name === 'AbortError' || err?.message === 'REQUEST_TIMEOUT';
    return {
      ok: false,
      code: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
      error: isTimeout
        ? uiLang === 'en'
          ? 'Request to Google Apps Script timed out.'
          : 'Yêu cầu tới Google Apps Script quá thời gian chờ.'
        : err?.message || 'Network error',
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      httpStatus: response.status,
      error: `HTTP ${response.status}`,
    };
  }

  let json;
  try {
    json = await response.json();
  } catch {
    return {
      ok: false,
      code: 'INVALID_JSON',
      error: 'Invalid JSON response from GAS',
    };
  }

  if (json && json.success === false) {
    if (json.code === 'UNAUTHORIZED') {
      await clearStoredAuthSession();
      await chrome.storage.local.remove([
        ...CACHE_STORAGE_KEYS,
        ...ALL_CACHE_STORAGE_KEYS,
      ]);
      await applyBadgeCount(0);
    }
    return {
      ok: false,
      code: json.code,
      error: json.error || 'Failed to update review',
    };
  }

  return {
    ok: true,
    data: json ? json.data : null,
  };
}

async function appendWordToDueCache(gasUrl, lang, userEmail, savedItem) {
  if (!savedItem) return false;
  const cacheKey = buildCacheKey(gasUrl, lang, userEmail);
  const todayStr = getTodayDateString();
  const cached = await chrome.storage.local.get(CACHE_STORAGE_KEYS);

  if (
    cached.CACHED_DUE_KEY === cacheKey &&
    cached.CACHED_DUE_DATE === todayStr &&
    Array.isArray(cached.CACHED_DUE_WORDS)
  ) {
    const savedKey = normalizeWordKey(savedItem.word);
    const exists = cached.CACHED_DUE_WORDS.some(
      (w) => w.id === savedItem.id || normalizeWordKey(w.word) === savedKey
    );
    const nextWords = exists
      ? cached.CACHED_DUE_WORDS
      : [...cached.CACHED_DUE_WORDS, savedItem];
    await chrome.storage.local.set({
      CACHED_DUE_WORDS: nextWords,
      CACHED_DUE_UPDATED_AT: Date.now(),
    });
    await applyBadgeCount(nextWords.length);
    return true;
  }
  return false;
}

async function postAddWordOnce(gasUrl, authSession, { lang, word, meaning, context, sourceUrl }, uiLang) {
  let response;
  try {
    const reqBody = {
      action: 'ADD_WORD',
      lang,
      word,
      context,
      sourceUrl,
      clientToday: getTodayDateString(),
      ...buildAuthPayload(authSession),
    };
    if (meaning) {
      reqBody.meaning = meaning;
    }
    response = await fetchWithTimeout(gasUrl, {
      method: 'POST',
      redirect: 'follow',
      credentials: 'omit',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify(reqBody),
    });
  } catch (err) {
    const isTimeout =
      err?.name === 'AbortError' || err?.message === 'REQUEST_TIMEOUT';
    return {
      ok: false,
      code: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
      error: isTimeout
        ? uiLang === 'en'
          ? 'Request to Google Apps Script timed out.'
          : 'Yêu cầu tới Google Apps Script quá thời gian chờ.'
        : err?.message || 'Network error',
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      httpStatus: response.status,
      error:
        uiLang === 'en'
          ? `Google Apps Script returned HTTP ${response.status}.`
          : `Google Apps Script trả về lỗi HTTP ${response.status}.`,
    };
  }

  let json;
  try {
    json = await response.json();
  } catch {
    return {
      ok: false,
      code: 'INVALID_JSON',
      error:
        uiLang === 'en'
          ? 'Invalid JSON response from GAS. Please check your Web App URL.'
          : 'Phản hồi từ GAS không phải JSON hợp lệ. Kiểm tra lại URL Web App.',
    };
  }

  if (json && json.success === false) {
    if (json.code === 'UNAUTHORIZED') {
      await clearStoredAuthSession();
      await chrome.storage.local.remove([
        ...CACHE_STORAGE_KEYS,
        ...ALL_CACHE_STORAGE_KEYS,
      ]);
      await applyBadgeCount(0);
    }
    return {
      ok: false,
      code: json.code,
      duplicate: Boolean(json.duplicate),
      error:
        json.error ||
        (uiLang === 'en'
          ? 'Could not save word to Google Sheets.'
          : 'Không thể lưu từ lên Google Sheets.'),
    };
  }

  return {
    ok: true,
    duplicate: Boolean(json && json.duplicate),
    data: json ? json.data : null,
  };
}

async function setupContextMenu(explicitUiLang) {
  if (!chrome.contextMenus) return;
  try {
    let uiLang = explicitUiLang;
    if (!uiLang) {
      const stored = await chrome.storage.sync.get(['UI_LANG']);
      uiLang = stored.UI_LANG === 'en' ? 'en' : 'vi';
    }
    const title =
      uiLang === 'en'
        ? 'Save "%s" to NoteWords'
        : 'Lưu "%s" vào NoteWords';

    await chrome.contextMenus.removeAll();
    chrome.contextMenus.create(
      {
        id: CONTEXT_MENU_ID,
        title,
        contexts: ['selection'],
      },
      () => {
        // Ignore benign duplicate-id runtime errors during fast SW restarts
        void chrome.runtime.lastError;
      }
    );
  } catch {
    // Ignore contextMenus errors
  }
}

async function fetchAndSyncDueWords({ force = false } = {}) {
  try {
    const stored = await chrome.storage.sync.get([
      'GAS_WEB_APP_URL',
      'NOTE_WORD_LANG',
      'UI_LANG',
      SYNC_BACKEND_KEY,
    ]);
    const uiLang = stored.UI_LANG === 'en' ? 'en' : 'vi';
    const syncBackend = normalizeSyncBackend(stored[SYNC_BACKEND_KEY]);
    const gasUrl = normalizeGasUrl(stored.GAS_WEB_APP_URL);
    const sheetLang =
      String(stored.NOTE_WORD_LANG || DEFAULT_SHEET_LANG).trim() ||
      DEFAULT_SHEET_LANG;

    if (syncBackend === 'd1') {
      const authSession = await ensureFreshAuthSession('');
      if (!hasD1Token(authSession)) {
        await chrome.storage.local.remove([
        ...CACHE_STORAGE_KEYS,
        ...ALL_CACHE_STORAGE_KEYS,
      ]);
        await applyBadgeCount(0);
        return {
          ok: false,
          code: 'UNAUTHORIZED',
          error:
            uiLang === 'en'
              ? 'Please sign in with Google to sync due words.'
              : 'Vui lòng đăng nhập Google để đồng bộ từ cần học.',
          words: [],
        };
      }
      return await syncAndCacheD1DueWords({
        lang: sheetLang,
        authSession,
        uiLang,
        force,
      });
    }

    if (!gasUrl) {
      await chrome.storage.local.remove([
        ...CACHE_STORAGE_KEYS,
        ...ALL_CACHE_STORAGE_KEYS,
      ]);
      await applyBadgeCount(0);
      return { ok: false, code: 'MISSING_URL', words: [] };
    }

    const authSession = await ensureFreshAuthSession(gasUrl);
    if (!hasAuthToken(authSession)) {
      await chrome.storage.local.remove([
        ...CACHE_STORAGE_KEYS,
        ...ALL_CACHE_STORAGE_KEYS,
      ]);
      await applyBadgeCount(0);
      return {
        ok: false,
        code: 'UNAUTHORIZED',
        error:
          uiLang === 'en'
            ? 'Please sign in with Google to sync due words.'
            : 'Vui lòng đăng nhập Google để đồng bộ từ cần học.',
        words: [],
      };
    }

    const userEmail = authSession.email || '';
    const cacheKey = buildCacheKey(gasUrl, sheetLang, userEmail);
    const todayStr = getTodayDateString();

    if (!force) {
      const cached = await chrome.storage.local.get(CACHE_STORAGE_KEYS);
      const updatedAt = Number(cached.CACHED_DUE_UPDATED_AT) || 0;
      const isFresh =
        cached.CACHED_DUE_KEY === cacheKey &&
        cached.CACHED_DUE_DATE === todayStr &&
        Array.isArray(cached.CACHED_DUE_WORDS) &&
        Date.now() - updatedAt < CACHE_TTL_MS;

      if (isFresh) {
        await applyBadgeCount(cached.CACHED_DUE_WORDS.length);
        return {
          ok: true,
          words: cached.CACHED_DUE_WORDS,
          fromCache: true,
          updatedAt,
        };
      }
    }

    if (inflightDueSyncs.has(cacheKey)) {
      return await inflightDueSyncs.get(cacheKey);
    }

    const syncPromise = (async () => {
      const response = await fetchWithTimeout(gasUrl, {
        method: 'POST',
        redirect: 'follow',
        credentials: 'omit',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: JSON.stringify({
          action: 'GET_WORDS',
          lang: sheetLang,
          dueOnly: true,
          ...buildAuthPayload(authSession),
        }),
      });

      if (!response.ok) {
        return {
          ok: false,
          error: `HTTP ${response.status}`,
          words: [],
        };
      }

      const json = await response.json();
      if (!json || json.success === false) {
        if (json?.code === 'UNAUTHORIZED') {
          await clearStoredAuthSession();
          await chrome.storage.local.remove([
        ...CACHE_STORAGE_KEYS,
        ...ALL_CACHE_STORAGE_KEYS,
      ]);
          await applyBadgeCount(0);
        }
        return {
          ok: false,
          code: json?.code,
          error: json?.error || 'GAS request failed',
          words: [],
        };
      }

      const words = Array.isArray(json.data) ? json.data : [];
      const updatedAt = Date.now();
      await chrome.storage.local.set({
        CACHED_DUE_WORDS: words,
        CACHED_DUE_UPDATED_AT: updatedAt,
        CACHED_DUE_KEY: cacheKey,
        CACHED_DUE_DATE: todayStr,
      });
      await applyBadgeCount(words.length);

      return { ok: true, words, fromCache: false, updatedAt };
    })();

    inflightDueSyncs.set(cacheKey, syncPromise);
    try {
      return await syncPromise;
    } finally {
      if (inflightDueSyncs.get(cacheKey) === syncPromise) {
        inflightDueSyncs.delete(cacheKey);
      }
    }
  } catch (err) {
    const isTimeout =
      err?.name === 'AbortError' || err?.message === 'REQUEST_TIMEOUT';
    return {
      ok: false,
      code: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
      error: isTimeout ? 'Request timed out' : err?.message || 'Network error',
      words: [],
    };
  }
}

async function flushPendingWordSaves() {
  if (inflightPendingFlush) {
    return await inflightPendingFlush;
  }

  inflightPendingFlush = (async () => {
    const pending = await getPendingWordSaves();
    if (pending.length === 0) {
      return { ok: true, flushed: 0, remaining: 0 };
    }

    const stored = await chrome.storage.sync.get([
      'GAS_WEB_APP_URL',
      'UI_LANG',
      SYNC_BACKEND_KEY,
    ]);
    const uiLang = stored.UI_LANG === 'en' ? 'en' : 'vi';
    const syncBackend = normalizeSyncBackend(stored[SYNC_BACKEND_KEY]);
    const activeGasUrl = normalizeGasUrl(stored.GAS_WEB_APP_URL);
    if (syncBackend !== 'd1' && !activeGasUrl) {
      return { ok: false, flushed: 0, remaining: pending.length };
    }

    const authSession = await ensureFreshAuthSession(
      syncBackend === 'd1' ? '' : activeGasUrl
    );
    if (
      syncBackend === 'd1'
        ? !hasD1Token(authSession)
        : !hasAuthToken(authSession)
    ) {
      return { ok: false, flushed: 0, remaining: pending.length };
    }

    const activeEmail = String(authSession.email || '').trim().toLowerCase();
    const remaining = [];
    let flushedCount = 0;
    let stopFlushing = false;

    for (const item of pending) {
      const itemIsD1 = item.syncBackend === 'd1' || item.gasUrl === 'd1';
      if (stopFlushing || (item.email && activeEmail && item.email !== activeEmail)) {
        remaining.push(item);
        continue;
      }

      if (itemIsD1 && syncBackend === 'd1') {
        const lang = item.lang || DEFAULT_SHEET_LANG;
        const since = await getD1Cursor(activeEmail, lang);
        const d1Res = await postD1Sync(
          authSession,
          {
            lang,
            since,
            ops: [
              {
                clientOpId: item.clientOpId || makeClientOpId('add'),
                type: 'ADD',
                payload: {
                  word: item.word,
                  meaning: item.meaning || '',
                  context: item.context || '',
                  sourceUrl: item.sourceUrl || '',
                },
              },
            ],
          },
          uiLang
        );

        if (d1Res.ok) {
          flushedCount += 1;
          const merged = await mergeD1Delta(activeEmail, lang, d1Res.data);
          const todayStr = getTodayDateString();
          const dueWords = filterDueWords(merged, todayStr);
          await chrome.storage.local.set({
            CACHED_DUE_WORDS: dueWords,
            CACHED_DUE_UPDATED_AT: Date.now(),
            CACHED_DUE_KEY: buildCacheKey('d1', lang, activeEmail),
            CACHED_DUE_DATE: todayStr,
          });
          await applyBadgeCount(dueWords.length);
          continue;
        }

        if (d1Res.code === 'UNAUTHORIZED') {
          remaining.push(item);
          stopFlushing = true;
          continue;
        }
        if (isRetryableResponse(d1Res)) {
          const nextAttempts = (Number(item.attempts) || 1) + 1;
          if (nextAttempts < MAX_RETRY_ATTEMPTS) {
            remaining.push({
              ...item,
              attempts: nextAttempts,
              lastError: d1Res.error || '',
              updatedAt: Date.now(),
            });
          }
          if (d1Res.code === 'NETWORK_ERROR' || d1Res.code === 'TIMEOUT') {
            stopFlushing = true;
          }
        }
        continue;
      }

      if (itemIsD1 || item.gasUrl !== activeGasUrl || syncBackend === 'd1') {
        remaining.push(item);
        continue;
      }

      const res = await postAddWordOnce(
        activeGasUrl,
        authSession,
        {
          lang: item.lang || DEFAULT_SHEET_LANG,
          word: item.word,
          meaning: item.meaning || '',
          context: item.context || '',
          sourceUrl: item.sourceUrl || '',
        },
        uiLang
      );

      if (res.ok || res.duplicate) {
        flushedCount += 1;
        if (res.ok && !res.duplicate && res.data) {
          await appendWordToDueCache(
            activeGasUrl,
            item.lang || DEFAULT_SHEET_LANG,
            activeEmail,
            res.data
          );
        }
        continue;
      }

      if (res.code === 'UNAUTHORIZED') {
        remaining.push(item);
        stopFlushing = true;
        continue;
      }

      if (isRetryableResponse(res)) {
        const nextAttempts = (Number(item.attempts) || 1) + 1;
        if (nextAttempts < MAX_RETRY_ATTEMPTS) {
          remaining.push({
            ...item,
            attempts: nextAttempts,
            lastError: res.error || '',
            updatedAt: Date.now(),
          });
        }
        // Network/timeout/lock still failing — stop remaining items for this pass
        if (res.code === 'NETWORK_ERROR' || res.code === 'TIMEOUT') {
          stopFlushing = true;
        }
      }
      // Non-retryable permanent error (e.g. invalid payload): drop from queue
    }

    await setPendingWordSaves(remaining);
    return { ok: true, flushed: flushedCount, remaining: remaining.length };
  })();

  try {
    return await inflightPendingFlush;
  } finally {
    inflightPendingFlush = null;
  }
}

async function flushPendingReviewUpdates() {
  if (inflightReviewFlush) {
    return await inflightReviewFlush;
  }

  inflightReviewFlush = (async () => {
    const pending = await getPendingReviewUpdates();
    if (pending.length === 0) {
      return { ok: true, flushed: 0, remaining: 0 };
    }

    const stored = await chrome.storage.sync.get([
      'GAS_WEB_APP_URL',
      'UI_LANG',
      SYNC_BACKEND_KEY,
    ]);
    const uiLang = stored.UI_LANG === 'en' ? 'en' : 'vi';
    const syncBackend = normalizeSyncBackend(stored[SYNC_BACKEND_KEY]);
    const activeGasUrl = normalizeGasUrl(stored.GAS_WEB_APP_URL);
    if (syncBackend !== 'd1' && !activeGasUrl) {
      return { ok: false, flushed: 0, remaining: pending.length };
    }

    const authSession = await ensureFreshAuthSession(
      syncBackend === 'd1' ? '' : activeGasUrl
    );
    if (
      syncBackend === 'd1'
        ? !hasD1Token(authSession)
        : !hasAuthToken(authSession)
    ) {
      return { ok: false, flushed: 0, remaining: pending.length };
    }

    const activeEmail = String(authSession.email || '').trim().toLowerCase();
    const remaining = [];
    let flushedCount = 0;
    let stopFlushing = false;

    for (const item of pending) {
      const itemIsD1 = item.syncBackend === 'd1' || item.gasUrl === 'd1';
      if (stopFlushing || (item.email && activeEmail && item.email !== activeEmail)) {
        remaining.push(item);
        continue;
      }

      if (itemIsD1 && syncBackend === 'd1') {
        const lang = item.lang || DEFAULT_SHEET_LANG;
        const since = await getD1Cursor(activeEmail, lang);
        const d1Res = await postD1Sync(
          authSession,
          {
            lang,
            since,
            ops: [
              {
                clientOpId: item.clientOpId || makeClientOpId('rev'),
                type: 'REVIEW',
                payload: {
                  id: item.id,
                  repetition: item.repetition,
                  interval: item.interval,
                  easeFactor: item.easeFactor,
                  nextReviewDate: item.nextReviewDate,
                  lastReviewedAt: item.lastReviewedAt,
                  quality: item.quality,
                  reviewDate: getTodayDateString(),
                },
              },
            ],
          },
          uiLang
        );

        if (d1Res.ok) {
          flushedCount += 1;
          await mergeD1Delta(activeEmail, lang, d1Res.data);
          await removeWordFromDueCache('d1', lang, activeEmail, item.id);
          await notifyWebTabsReviewUpdated({
            id: item.id,
            word: item.word || '',
            sheetLang: lang,
            gasUrl: activeGasUrl,
            userEmail: activeEmail,
            repetition: item.repetition,
            interval: item.interval,
            easeFactor: item.easeFactor,
            nextReviewDate: item.nextReviewDate,
            lastReviewedAt: item.lastReviewedAt,
            quality: item.quality,
          });
          continue;
        }

        if (d1Res.code === 'UNAUTHORIZED') {
          remaining.push(item);
          stopFlushing = true;
          continue;
        }
        if (isRetryableResponse(d1Res)) {
          const nextAttempts = (Number(item.attempts) || 1) + 1;
          if (nextAttempts < MAX_RETRY_ATTEMPTS) {
            remaining.push({
              ...item,
              attempts: nextAttempts,
              lastError: d1Res.error || '',
              updatedAt: Date.now(),
            });
          }
          if (d1Res.code === 'NETWORK_ERROR' || d1Res.code === 'TIMEOUT') {
            stopFlushing = true;
          }
        }
        continue;
      }

      if (itemIsD1 || item.gasUrl !== activeGasUrl || syncBackend === 'd1') {
        remaining.push(item);
        continue;
      }

      const res = await postUpdateReviewOnce(
        activeGasUrl,
        authSession,
        {
          lang: item.lang || DEFAULT_SHEET_LANG,
          id: item.id,
          repetition: item.repetition,
          interval: item.interval,
          easeFactor: item.easeFactor,
          nextReviewDate: item.nextReviewDate,
          lastReviewedAt: item.lastReviewedAt,
          quality: item.quality,
        },
        uiLang
      );

      if (res.ok || res.code === 'NOT_FOUND') {
        flushedCount += 1;
        await removeWordFromDueCache(
          activeGasUrl,
          item.lang || DEFAULT_SHEET_LANG,
          activeEmail,
          item.id
        );
        if (res.ok) {
          await notifyWebTabsReviewUpdated({
            id: item.id,
            word: item.word || '',
            sheetLang: item.lang || DEFAULT_SHEET_LANG,
            gasUrl: activeGasUrl,
            userEmail: activeEmail,
            repetition: item.repetition,
            interval: item.interval,
            easeFactor: item.easeFactor,
            nextReviewDate: item.nextReviewDate,
            lastReviewedAt: item.lastReviewedAt,
            quality: item.quality,
          });
        }
        continue;
      }

      if (res.code === 'UNAUTHORIZED') {
        remaining.push(item);
        stopFlushing = true;
        continue;
      }

      if (isRetryableResponse(res)) {
        const nextAttempts = (Number(item.attempts) || 1) + 1;
        if (nextAttempts < MAX_RETRY_ATTEMPTS) {
          remaining.push({
            ...item,
            attempts: nextAttempts,
            lastError: res.error || '',
            updatedAt: Date.now(),
          });
        }
        if (res.code === 'NETWORK_ERROR' || res.code === 'TIMEOUT') {
          stopFlushing = true;
        }
      }
    }

    await setPendingReviewUpdates(remaining);
    return { ok: true, flushed: flushedCount, remaining: remaining.length };
  })();

  try {
    return await inflightReviewFlush;
  } finally {
    inflightReviewFlush = null;
  }
}

async function handleReviewWord(payload) {
  const stored = await chrome.storage.sync.get([
    'GAS_WEB_APP_URL',
    'NOTE_WORD_LANG',
    'UI_LANG',
    SYNC_BACKEND_KEY,
  ]);
  const uiLang = stored.UI_LANG === 'en' ? 'en' : 'vi';
  const syncBackend = normalizeSyncBackend(stored[SYNC_BACKEND_KEY]);
  const gasUrl = normalizeGasUrl(stored.GAS_WEB_APP_URL);
  if (syncBackend !== 'd1' && !gasUrl) {
    return { ok: false, code: 'MISSING_URL' };
  }

  const authSession = await ensureFreshAuthSession(syncBackend === 'd1' ? '' : gasUrl);
  if (syncBackend === 'd1' ? !hasD1Token(authSession) : !hasAuthToken(authSession)) {
    return { ok: false, code: 'UNAUTHORIZED' };
  }

  const lang =
    String(payload?.lang || stored.NOTE_WORD_LANG || DEFAULT_SHEET_LANG).trim() ||
    DEFAULT_SHEET_LANG;
  const userEmail = String(authSession.email || '').trim().toLowerCase();
  const id = String(payload?.id || '').trim();
  if (!id) {
    return { ok: false, error: 'Missing word id' };
  }

  const reviewPayload = {
    lang,
    id,
    word: String(payload?.word || '').trim(),
    repetition: Number(payload?.repetition) || 0,
    interval: Number(payload?.interval) || 1,
    easeFactor: Number(payload?.easeFactor) || 2.5,
    nextReviewDate: String(payload?.nextReviewDate || '').trim(),
    lastReviewedAt: String(payload?.lastReviewedAt || new Date().toISOString()),
    quality: Number(payload?.quality) || 1,
  };

  const backendKey = syncBackend === 'd1' ? 'd1' : gasUrl;
  // Update local due cache & badge immediately so popup/badge stay consistent
  await removeWordFromDueCache(backendKey, lang, userEmail, id);

  if (syncBackend === 'd1') {
    const clientOpId = makeClientOpId('rev');
    const since = await getD1Cursor(userEmail, lang);
    let result = await postD1Sync(
      authSession,
      {
        lang,
        since,
        ops: [
          {
            clientOpId,
            type: 'REVIEW',
            payload: {
              id,
              repetition: reviewPayload.repetition,
              interval: reviewPayload.interval,
              easeFactor: reviewPayload.easeFactor,
              nextReviewDate: reviewPayload.nextReviewDate,
              lastReviewedAt: reviewPayload.lastReviewedAt,
              quality: reviewPayload.quality,
              reviewDate: getTodayDateString(),
            },
          },
        ],
      },
      uiLang
    );

    if (!result.ok && isRetryableResponse(result)) {
      await enqueuePendingReviewUpdate({
        key: `${buildCacheKey('d1', lang, userEmail)}::${id}`,
        syncBackend: 'd1',
        gasUrl: 'd1',
        clientOpId,
        email: userEmail,
        ...reviewPayload,
        lastError: result.error || '',
      });
      return { ok: true, queued: true };
    }
    if (!result.ok) return result;

    await mergeD1Delta(userEmail, lang, result.data);
    await notifyWebTabsReviewUpdated({
      id,
      word: reviewPayload.word,
      sheetLang: lang,
      gasUrl,
      userEmail,
      repetition: reviewPayload.repetition,
      interval: reviewPayload.interval,
      easeFactor: reviewPayload.easeFactor,
      nextReviewDate: reviewPayload.nextReviewDate,
      lastReviewedAt: reviewPayload.lastReviewedAt,
      quality: reviewPayload.quality,
    });
    return { ok: true, data: result.data };
  }

  let result = await postUpdateReviewOnce(gasUrl, authSession, reviewPayload, uiLang);

  if (
    !result.ok &&
    (result.code === 'LOCK_TIMEOUT' ||
      (result.httpStatus && (result.httpStatus === 429 || result.httpStatus >= 500)))
  ) {
    await delay(QUICK_RETRY_DELAY_MS);
    result = await postUpdateReviewOnce(gasUrl, authSession, reviewPayload, uiLang);
  }

  if (!result.ok) {
    if (isRetryableResponse(result)) {
      await enqueuePendingReviewUpdate({
        key: `${buildCacheKey(gasUrl, lang, userEmail)}::${id}`,
        gasUrl,
        email: userEmail,
        ...reviewPayload,
        lastError: result.error || '',
      });
      return { ok: true, queued: true };
    }
    return result;
  }

  await notifyWebTabsReviewUpdated({
    id,
    word: reviewPayload.word,
    sheetLang: lang,
    gasUrl,
    userEmail,
    repetition: reviewPayload.repetition,
    interval: reviewPayload.interval,
    easeFactor: reviewPayload.easeFactor,
    nextReviewDate: reviewPayload.nextReviewDate,
    lastReviewedAt: reviewPayload.lastReviewedAt,
    quality: reviewPayload.quality,
  });

  return result;
}

async function handleSaveWord(payload) {
  const stored = await chrome.storage.sync.get([
    'GAS_WEB_APP_URL',
    'NOTE_WORD_LANG',
    'UI_LANG',
    SYNC_BACKEND_KEY,
  ]);
  const uiLang = stored.UI_LANG === 'en' ? 'en' : 'vi';
  const syncBackend = normalizeSyncBackend(stored[SYNC_BACKEND_KEY]);
  const gasUrl = normalizeGasUrl(stored.GAS_WEB_APP_URL);

  if (syncBackend !== 'd1' && !gasUrl) {
    return {
      ok: false,
      code: 'MISSING_URL',
      error:
        uiLang === 'en'
          ? 'GAS_WEB_APP_URL is not configured in the extension settings.'
          : 'Chưa cấu hình GAS_WEB_APP_URL trong cài đặt Extension.',
    };
  }

  const authSession = await ensureFreshAuthSession(syncBackend === 'd1' ? '' : gasUrl);
  if (syncBackend === 'd1' ? !hasD1Token(authSession) : !hasAuthToken(authSession)) {
    return {
      ok: false,
      code: 'UNAUTHORIZED',
      error:
        uiLang === 'en'
          ? 'Please sign in with Google in the NoteWords popup first.'
          : 'Vui lòng mở popup NoteWords và đăng nhập Google trước khi lưu từ.',
    };
  }

  const word = cleanWordText(payload?.word);
  if (!word) {
    return {
      ok: false,
      error:
        uiLang === 'en'
          ? 'Selected word is empty.'
          : 'Từ vựng rỗng, không thể lưu.',
    };
  }

  const lang =
    String(payload?.lang || stored.NOTE_WORD_LANG || DEFAULT_SHEET_LANG).trim() ||
    DEFAULT_SHEET_LANG;
  const meaning = String(payload?.meaning || '').trim();
  const context = String(payload?.context || '').trim();
  const sourceUrl = String(payload?.sourceUrl || '').trim();

  const userEmail = String(authSession.email || '').trim().toLowerCase();
  const wordKey = normalizeWordKey(word);
  const backendKey = syncBackend === 'd1' ? 'd1' : gasUrl;
  const saveLockKey = `${buildCacheKey(backendKey, lang, userEmail)}::${wordKey}`;
  if (inflightWordSaves.has(saveLockKey)) {
    return await inflightWordSaves.get(saveLockKey);
  }

  if (syncBackend === 'd1') {
    const savePromise = (async () => {
      const clientOpId = makeClientOpId('add');
      const since = await getD1Cursor(userEmail, lang);
      const res = await postD1Sync(
        authSession,
        {
          lang,
          since,
          ops: [
            {
              clientOpId,
              type: 'ADD',
              payload: { word, meaning, context, sourceUrl },
            },
          ],
        },
        uiLang
      );

      if (!res.ok) {
        if (isRetryableResponse(res)) {
          await enqueuePendingWordSave({
            key: saveLockKey,
            syncBackend: 'd1',
            gasUrl: 'd1',
            clientOpId,
            email: userEmail,
            lang,
            word,
            meaning,
            context,
            sourceUrl,
            lastError: res.error || '',
          });
          return { ok: true, queued: true, data: { word } };
        }
        return res;
      }

      const merged = await mergeD1Delta(userEmail, lang, res.data);
      const todayStr = getTodayDateString();
      const dueWords = filterDueWords(merged, todayStr);
      await chrome.storage.local.set({
        CACHED_DUE_WORDS: dueWords,
        CACHED_DUE_UPDATED_AT: Date.now(),
        CACHED_DUE_KEY: buildCacheKey('d1', lang, userEmail),
        CACHED_DUE_DATE: todayStr,
      });
      await applyBadgeCount(dueWords.length);

      const firstResult = Array.isArray(res.data?.results) ? res.data.results[0] : null;
      return {
        ok: true,
        duplicate: Boolean(firstResult?.duplicate),
        data: firstResult?.item || { word },
      };
    })();

    inflightWordSaves.set(saveLockKey, savePromise);
    try {
      return await savePromise;
    } finally {
      inflightWordSaves.delete(saveLockKey);
    }
  }

  const savePromise = (async () => {
    let result = await postAddWordOnce(
      gasUrl,
      authSession,
      { lang, word, meaning, context, sourceUrl },
      uiLang
    );

    // Quick retry once on transient LOCK_TIMEOUT or 5xx/429
    if (
      !result.ok &&
      !result.duplicate &&
      (result.code === 'LOCK_TIMEOUT' ||
        (result.httpStatus && (result.httpStatus === 429 || result.httpStatus >= 500)))
    ) {
      await delay(QUICK_RETRY_DELAY_MS);
      result = await postAddWordOnce(
        gasUrl,
        authSession,
        { lang, word, meaning, context, sourceUrl },
        uiLang
      );
    }

    if (!result.ok) {
      if (!result.duplicate && isRetryableResponse(result)) {
        await enqueuePendingWordSave({
          key: saveLockKey,
          gasUrl,
          email: userEmail,
          lang,
          word,
          meaning,
          context,
          sourceUrl,
          lastError: result.error || '',
        });
        return {
          ok: true,
          queued: true,
          data: { word },
        };
      }
      return result;
    }

    const savedItem = result.data;
    if (!result.duplicate && savedItem) {
      const appended = await appendWordToDueCache(gasUrl, lang, userEmail, savedItem);
      if (!appended) {
        await fetchAndSyncDueWords({ force: true });
      }
    } else if (!result.duplicate) {
      await fetchAndSyncDueWords({ force: true });
    }

    return result;
  })();

  inflightWordSaves.set(saveLockKey, savePromise);
  try {
    return await savePromise;
  } finally {
    inflightWordSaves.delete(saveLockKey);
  }
}

async function lookupDatamuseFallback(word) {
  const cleaned = cleanWordText(word)
    .replace(/^[.,!?;:"“”‘’()[\]{}]+|[.,!?;:"“”‘’()[\]{}]+$/g, '')
    .toLowerCase();
  if (!cleaned || !/^[a-z'-]+$/.test(cleaned)) {
    return { word, meaning: '', phonetic: '', partOfSpeech: '', source: 'fallback' };
  }

  try {
    const res = await fetchWithTimeout(
      `https://api.datamuse.com/words?sp=${encodeURIComponent(cleaned)}&md=rp&ipa=1&max=1`,
      {},
      6000
    );
    if (!res.ok) {
      return { word, meaning: '', phonetic: '', partOfSpeech: '', source: 'fallback' };
    }
    const entries = await res.json();
    const exact = Array.isArray(entries)
      ? entries.find((item) => typeof item?.word === 'string' && item.word.toLowerCase() === cleaned)
      : null;
    if (!exact || !Array.isArray(exact.tags)) {
      return { word, meaning: '', phonetic: '', partOfSpeech: '', source: 'fallback' };
    }

    let phonetic = '';
    const posSet = new Set();
    const validPos = new Set(['n', 'v', 'adj', 'adv', 'u']);
    for (const tag of exact.tags) {
      if (typeof tag !== 'string') continue;
      if (tag.startsWith('ipa_pron:')) {
        const raw = tag.slice('ipa_pron:'.length).trim();
        if (raw) {
          phonetic = raw.startsWith('/') ? raw : `/${raw}/`;
        }
      } else if (validPos.has(tag) && tag !== 'u') {
        posSet.add(tag);
      }
    }

    return {
      word,
      meaning: '',
      phonetic,
      partOfSpeech: Array.from(posSet).join(', '),
      source: 'datamuse',
    };
  } catch {
    return { word, meaning: '', phonetic: '', partOfSpeech: '', source: 'fallback' };
  }
}

async function handleLookupWord(payload) {
  const word = cleanWordText(payload?.word);
  if (!word) {
    return { ok: false, error: 'Empty word' };
  }

  const stored = await chrome.storage.sync.get([
    'GAS_WEB_APP_URL',
    'NOTE_WORD_LANG',
  ]);
  const gasUrl = normalizeGasUrl(stored.GAS_WEB_APP_URL);
  const lang =
    String(payload?.lang || stored.NOTE_WORD_LANG || DEFAULT_SHEET_LANG).trim() ||
    DEFAULT_SHEET_LANG;

  if (gasUrl) {
    const authSession = await ensureFreshAuthSession(gasUrl);
    if (hasAuthToken(authSession)) {
      try {
        const response = await fetchWithTimeout(
          gasUrl,
          {
            method: 'POST',
            redirect: 'follow',
            credentials: 'omit',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({
              action: 'LOOKUP_WORD',
              lang,
              word,
              ...buildAuthPayload(authSession),
            }),
          },
          7000
        );
        if (response.ok) {
          const json = await response.json();
          if (json && json.success !== false && json.data) {
            return {
              ok: true,
              data: {
                word: json.data.word || word,
                meaning: String(json.data.meaning || '').trim(),
                phonetic: String(json.data.phonetic || '').trim(),
                partOfSpeech: String(json.data.partOfSpeech || '').trim(),
                source: 'gas',
              },
            };
          }
        }
      } catch {
        // Fall through to Datamuse fallback
      }
    }
  }

  const fallbackData = await lookupDatamuseFallback(word);
  return { ok: true, data: fallbackData };
}

async function handleListLangs() {
  const stored = await chrome.storage.sync.get([
    'GAS_WEB_APP_URL',
    SYNC_BACKEND_KEY,
  ]);
  const syncBackend = normalizeSyncBackend(stored[SYNC_BACKEND_KEY]);
  if (syncBackend === 'd1') {
    const authSession = await ensureFreshAuthSession('');
    const bearer = getD1Bearer(authSession);
    if (!bearer) return { ok: false, langs: [] };
    try {
      const url = `${getSyncApiUrl()}?action=LIST_LANGS&clientToday=${encodeURIComponent(
        getTodayDateString()
      )}`;
      const response = await fetchWithTimeout(
        url,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${bearer}` },
        },
        8000
      );
      if (!response.ok) return { ok: false, langs: [] };
      const json = await response.json();
      const rawList = Array.isArray(json?.languages) ? json.languages : null;
      if (!json || json.success === false || !rawList) {
        return { ok: false, langs: [] };
      }
      const langs = rawList
        .map((item) => (typeof item === 'string' ? item : item?.lang || item?.name || ''))
        .map((s) => String(s).trim())
        .filter(Boolean);
      return { ok: true, langs };
    } catch {
      return { ok: false, langs: [] };
    }
  }

  const gasUrl = normalizeGasUrl(stored.GAS_WEB_APP_URL);
  if (!gasUrl) return { ok: false, langs: [] };

  const authSession = await ensureFreshAuthSession(gasUrl);
  if (!hasAuthToken(authSession)) return { ok: false, langs: [] };

  try {
    const response = await fetchWithTimeout(
      gasUrl,
      {
        method: 'POST',
        redirect: 'follow',
        credentials: 'omit',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          action: 'LIST_LANGS',
          clientToday: getTodayDateString(),
          ...buildAuthPayload(authSession),
        }),
      },
      8000
    );
    if (!response.ok) return { ok: false, langs: [] };
    const json = await response.json();
    const rawList = Array.isArray(json?.languages)
      ? json.languages
      : Array.isArray(json?.data)
        ? json.data
        : null;
    if (!json || json.success === false || !rawList) {
      return { ok: false, langs: [] };
    }
    const langs = rawList
      .map((item) => (typeof item === 'string' ? item : item?.lang || item?.name || ''))
      .map((s) => String(s).trim())
      .filter(Boolean);
    return { ok: true, langs };
  } catch {
    return { ok: false, langs: [] };
  }
}

async function handleSyncDueWordsFromWeb(payload) {
  try {
    const stored = await chrome.storage.sync.get([
      'GAS_WEB_APP_URL',
      'NOTE_WORD_LANG',
      SYNC_BACKEND_KEY,
    ]);
    const syncBackend = normalizeSyncBackend(stored[SYNC_BACKEND_KEY]);
    const extGasUrl = normalizeGasUrl(stored.GAS_WEB_APP_URL);
    const extSheetLang =
      String(stored.NOTE_WORD_LANG || DEFAULT_SHEET_LANG).trim() ||
      DEFAULT_SHEET_LANG;

    if (syncBackend !== 'd1' && !extGasUrl) {
      return { ok: false, code: 'MISSING_URL' };
    }

    const authSession = await getStoredAuthSession();
    if (!authSession?.email) {
      return { ok: true, skipped: true };
    }

    const webGasUrl = normalizeGasUrl(payload?.gasUrl);
    const webSheetLang =
      String(payload?.sheetLang || DEFAULT_SHEET_LANG).trim() ||
      DEFAULT_SHEET_LANG;
    const webEmail = String(payload?.userEmail || '').trim().toLowerCase();

    const matchesConfig =
      (syncBackend === 'd1' || !webGasUrl || webGasUrl === extGasUrl) &&
      webSheetLang === extSheetLang &&
      Boolean(webEmail && webEmail === authSession.email);

    if (!matchesConfig) {
      return { ok: true, skipped: true };
    }

    if (Array.isArray(payload?.dueWords)) {
      const cacheKey = buildCacheKey(
        syncBackend === 'd1' ? 'd1' : extGasUrl,
        extSheetLang,
        authSession.email
      );
      const todayStr = getTodayDateString();
      const updatedAt = Date.now();
      await chrome.storage.local.set({
        CACHED_DUE_WORDS: payload.dueWords,
        CACHED_DUE_UPDATED_AT: updatedAt,
        CACHED_DUE_KEY: cacheKey,
        CACHED_DUE_DATE: todayStr,
      });
      await applyBadgeCount(payload.dueWords.length);
      return {
        ok: true,
        count: payload.dueWords.length,
        updatedAt,
      };
    }

    return await fetchAndSyncDueWords({ force: true });
  } catch (err) {
    return {
      ok: false,
      error: err?.message || 'Sync error',
    };
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.alarms.create(ALARM_NAME, { periodInMinutes: 15 });
  await setupContextMenu();
  await pullAndApplyCloudProfile();
  await flushPendingWordSaves();
  await flushPendingReviewUpdates();
  await fetchAndSyncDueWords({ force: false });
});

chrome.runtime.onStartup.addListener(async () => {
  await chrome.alarms.create(ALARM_NAME, { periodInMinutes: 15 });
  await setupContextMenu();
  await pullAndApplyCloudProfile();
  await flushPendingWordSaves();
  await flushPendingReviewUpdates();
  await fetchAndSyncDueWords({ force: false });
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_NAME) {
    await pullAndApplyCloudProfile();
    await flushPendingWordSaves();
    await flushPendingReviewUpdates();
    await fetchAndSyncDueWords({ force: true });
  }
});

if (chrome.contextMenus?.onClicked) {
  chrome.contextMenus.onClicked.addListener(async (info, tab) => {
    if (info.menuItemId !== CONTEXT_MENU_ID) return;
    const selectionText = cleanWordText(info.selectionText);
    if (!selectionText) return;

    if (tab?.id !== undefined) {
      try {
        const res = await chrome.tabs.sendMessage(tab.id, {
          type: 'SAVE_CURRENT_SELECTION',
          selectionText,
        });
        if (res?.handled) return;
      } catch {
        // Content script unavailable (e.g. PDF viewer / restricted page) — save directly below
      }
    }

    await handleSaveWord({
      word: selectionText,
      context: selectionText,
      sourceUrl: info.pageUrl || tab?.url || '',
    });
  });
}

if (chrome.commands?.onCommand) {
  chrome.commands.onCommand.addListener(async (command) => {
    if (command !== 'save-selected-word') return;
    try {
      const [activeTab] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });
      if (activeTab?.id !== undefined) {
        await chrome.tabs.sendMessage(activeTab.id, {
          type: 'SAVE_CURRENT_SELECTION',
        });
      }
    } catch {
      // Ignore restricted tabs where content scripts cannot run
    }
  });
}

chrome.storage.onChanged.addListener(async (changes, areaName) => {
  if (areaName === 'sync' && changes.UI_LANG) {
    await setupContextMenu(changes.UI_LANG.newValue === 'en' ? 'en' : 'vi');
  }
  if (
    areaName === 'sync' &&
    (changes.GAS_WEB_APP_URL || changes.NOTE_WORD_LANG || changes[SYNC_BACKEND_KEY])
  ) {
    await chrome.storage.local.remove(ALL_CACHE_STORAGE_KEYS);
    await fetchAndSyncDueWords({ force: true });
  }
});

async function fetchAllWordsForHighlight({ force = false } = {}) {
  try {
    const stored = await chrome.storage.sync.get([
      'GAS_WEB_APP_URL',
      'NOTE_WORD_LANG',
      'UI_LANG',
      SYNC_BACKEND_KEY,
    ]);
    const uiLang = stored.UI_LANG === 'en' ? 'en' : 'vi';
    const syncBackend = normalizeSyncBackend(stored[SYNC_BACKEND_KEY]);
    const gasUrl = normalizeGasUrl(stored.GAS_WEB_APP_URL);
    const sheetLang =
      String(stored.NOTE_WORD_LANG || DEFAULT_SHEET_LANG).trim() ||
      DEFAULT_SHEET_LANG;

    if (syncBackend === 'd1') {
      const authSession = await ensureFreshAuthSession('');
      if (!hasD1Token(authSession)) {
        await chrome.storage.local.remove(ALL_CACHE_STORAGE_KEYS);
        return { ok: false, code: 'UNAUTHORIZED', words: [] };
      }
      await syncAndCacheD1DueWords({
        lang: sheetLang,
        authSession,
        uiLang,
        force,
      });
      const userEmail = String(authSession?.email || '').trim().toLowerCase();
      const allWords = (await getD1WordsMap(userEmail, sheetLang)).filter(
        (w) => w && !w.deleted
      );
      await chrome.storage.local.set({
        CACHED_ALL_WORDS: allWords,
        CACHED_ALL_UPDATED_AT: Date.now(),
        CACHED_ALL_KEY: buildCacheKey('d1', sheetLang, userEmail),
        CACHED_ALL_DATE: getTodayDateString(),
      });
      return { ok: true, words: allWords, fromCache: false };
    }

    if (!gasUrl) {
      await chrome.storage.local.remove(ALL_CACHE_STORAGE_KEYS);
      return { ok: false, code: 'MISSING_URL', words: [] };
    }

    const authSession = await ensureFreshAuthSession(gasUrl);
    if (!hasAuthToken(authSession)) {
      await chrome.storage.local.remove(ALL_CACHE_STORAGE_KEYS);
      return { ok: false, code: 'UNAUTHORIZED', words: [] };
    }

    const userEmail = authSession.email || '';
    const cacheKey = buildCacheKey(gasUrl, sheetLang, userEmail);
    const todayStr = getTodayDateString();

    if (!force) {
      const cached = await chrome.storage.local.get(ALL_CACHE_STORAGE_KEYS);
      const updatedAt = Number(cached.CACHED_ALL_UPDATED_AT) || 0;
      const isFresh =
        cached.CACHED_ALL_KEY === cacheKey &&
        cached.CACHED_ALL_DATE === todayStr &&
        Array.isArray(cached.CACHED_ALL_WORDS) &&
        Date.now() - updatedAt < ALL_CACHE_TTL_MS;

      if (isFresh) {
        return {
          ok: true,
          words: cached.CACHED_ALL_WORDS,
          fromCache: true,
          updatedAt,
        };
      }
    }

    if (inflightAllSyncs.has(cacheKey)) {
      return await inflightAllSyncs.get(cacheKey);
    }

    const syncPromise = (async () => {
      const response = await fetchWithTimeout(gasUrl, {
        method: 'POST',
        redirect: 'follow',
        credentials: 'omit',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: JSON.stringify({
          action: 'GET_WORDS',
          lang: sheetLang,
          dueOnly: false,
          ...buildAuthPayload(authSession),
        }),
      });

      if (!response.ok) {
        return { ok: false, error: `HTTP ${response.status}`, words: [] };
      }

      const json = await response.json();
      if (!json || json.success === false) {
        if (json?.code === 'UNAUTHORIZED') {
          await clearStoredAuthSession();
          await chrome.storage.local.remove(ALL_CACHE_STORAGE_KEYS);
        }
        return {
          ok: false,
          code: json?.code,
          error: json?.error || 'GAS request failed',
          words: [],
        };
      }

      const words = Array.isArray(json.data) ? json.data : [];
      const updatedAt = Date.now();
      await chrome.storage.local.set({
        CACHED_ALL_WORDS: words,
        CACHED_ALL_UPDATED_AT: updatedAt,
        CACHED_ALL_KEY: cacheKey,
        CACHED_ALL_DATE: todayStr,
      });
      return { ok: true, words, fromCache: false, updatedAt };
    })();

    inflightAllSyncs.set(cacheKey, syncPromise);
    try {
      return await syncPromise;
    } finally {
      if (inflightAllSyncs.get(cacheKey) === syncPromise) {
        inflightAllSyncs.delete(cacheKey);
      }
    }
  } catch (err) {
    return {
      ok: false,
      error: err?.message || 'Unknown error',
      words: [],
    };
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) {
    return false;
  }

  if (message.type === 'SAVE_WORD') {
    (async () => {
      try {
        const result = await handleSaveWord(message.payload || {});
        sendResponse(result);
      } catch (err) {
        sendResponse({
          ok: false,
          error: err?.message || 'Network error while calling Google Apps Script.',
        });
      }
    })();
    return true;
  }

  if (message.type === 'REVIEW_WORD') {
    (async () => {
      try {
        const result = await handleReviewWord(message.payload || {});
        sendResponse(result);
      } catch (err) {
        sendResponse({
          ok: false,
          error: err?.message || 'Network error while updating review.',
        });
      }
    })();
    return true;
  }

  if (message.type === 'FLUSH_PENDING_SAVES') {
    (async () => {
      const [savesRes, reviewsRes] = await Promise.all([
        flushPendingWordSaves(),
        flushPendingReviewUpdates(),
      ]);
      sendResponse({
        ok: Boolean(savesRes?.ok || reviewsRes?.ok),
        flushed: (savesRes?.flushed || 0) + (reviewsRes?.flushed || 0),
        remaining: (savesRes?.remaining || 0) + (reviewsRes?.remaining || 0),
      });
    })();
    return true;
  }

  if (message.type === 'GET_HIGHLIGHT_WORDS') {
    (async () => {
      const scope = message.scope === 'all' ? 'all' : 'due_only';
      const result =
        scope === 'all'
          ? await fetchAllWordsForHighlight({ force: Boolean(message.force) })
          : await fetchAndSyncDueWords({ force: Boolean(message.force) });
      sendResponse({
        ok: Boolean(result?.ok),
        words: Array.isArray(result?.words) ? result.words : [],
      });
    })();
    return true;
  }

  if (message.type === 'REFRESH_DUE_WORDS') {
    (async () => {
      if (message.force) {
        await pullAndApplyCloudProfile();
        await flushPendingWordSaves();
        await flushPendingReviewUpdates();
      }
      const result = await fetchAndSyncDueWords({
        force: Boolean(message.force),
      });
      sendResponse(result);
    })();
    return true;
  }

  if (message.type === 'SYNC_BADGE_COUNT') {
    (async () => {
      await applyBadgeCount(message.count);
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'SYNC_DUE_WORDS_FROM_WEB') {
    (async () => {
      const result = await handleSyncDueWordsFromWeb(message.payload || {});
      sendResponse(result);
    })();
    return true;
  }

  if (message.type === 'AUTH_SIGN_IN') {
    (async () => {
      const result = await signInWithGoogle({
        interactive: true,
      });
      let dueSync = null;
      if (result.ok && (result.gasUrl || result.syncBackend === 'd1')) {
        await flushPendingWordSaves();
        await flushPendingReviewUpdates();
        dueSync = await fetchAndSyncDueWords({ force: true });
      }
      sendResponse({ ...result, dueSync });
    })();
    return true;
  }

  if (message.type === 'AUTH_SIGN_OUT') {
    (async () => {
      await clearStoredAuthSession({ explicit: true });
      await chrome.storage.sync.set({ GAS_WEB_APP_URL: '' });
      await chrome.storage.local.remove([
        ...CACHE_STORAGE_KEYS,
        ...ALL_CACHE_STORAGE_KEYS,
      ]);
      await applyBadgeCount(0);
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'SAVE_USER_PROFILE') {
    (async () => {
      const payload = message.payload || {};
      const session = await getStoredAuthSession();
      const email = session?.email || '';
      const syncBackend = normalizeSyncBackend(payload.syncBackend);
      const savedUrl = await setGasUrlForEmail(email, payload.gasUrl);
      await chrome.storage.sync.set({ [SYNC_BACKEND_KEY]: syncBackend });
      const cloudRes = await saveCloudProfile({
        gasUrl: savedUrl,
        defaultLang: payload.defaultLang || DEFAULT_SHEET_LANG,
        uiLang: payload.uiLang === 'en' ? 'en' : 'vi',
        syncBackend,
      });
      sendResponse({
        ok: true,
        gasUrl: savedUrl,
        syncBackend,
        synced: Boolean(cloudRes),
      });
    })();
    return true;
  }

  if (message.type === 'LOOKUP_WORD') {
    (async () => {
      try {
        const result = await handleLookupWord(message.payload || {});
        sendResponse(result);
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || 'Lookup failed' });
      }
    })();
    return true;
  }

  if (message.type === 'LIST_LANGS') {
    (async () => {
      const result = await handleListLangs();
      sendResponse(result);
    })();
    return true;
  }

  if (message.type === 'AUTH_GET_STATE') {
    (async () => {
      const stored = await chrome.storage.sync.get(['GAS_WEB_APP_URL']);
      const gasUrl = normalizeGasUrl(stored.GAS_WEB_APP_URL);
      let session = await ensureFreshAuthSession(gasUrl);
      if (session) {
        const pullRes = await pullAndApplyCloudProfile({ session });
        if (pullRes?.session) {
          session = pullRes.session;
        }
      }
      sendResponse({ ok: true, session });
    })();
    return true;
  }

  return false;
});
