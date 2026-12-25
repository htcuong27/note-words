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
import { analyzeCapturedWord, detectContextPhrase } from './battleAnalyzer';

const ALARM_NAME = 'notewords-refresh-due-badge';
const CONTEXT_MENU_ID = 'notewords-save-selection';
const BATTLE_CONTEXT_MENU_ID = 'notewords-open-battle-mode';
const BATTLE_PORT_NAME = 'notewords-battle-panel';
const BATTLE_STATE_ACTIVE_KEY = 'BATTLE_MODE_ACTIVE';
const BATTLE_STATE_PAUSED_KEY = 'BATTLE_MODE_PAUSED';
const BATTLE_INDEX_PREFIX = 'BATTLE_INDEX_';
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
const WEB_HL_REVIEWED_TODAY_KEY = 'WEB_HL_REVIEWED_TODAY_V1';
const WEB_HL_REVIEWED_TODAY_MAX = 500;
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
const inflightReviews = new Set();
const d1SyncChains = new Map();
let inflightPendingFlush = null;
let inflightReviewFlush = null;

// Ephemeral Battle Mode port registry & per-tab AbortControllers (durable flags live in chrome.storage.session)
const battlePorts = new Set();
const tabAbortControllers = new Map();

function createTabAbortSignal(tabId, timeoutMs = 6000) {
  const controller = new AbortController();
  const key = tabId !== undefined && tabId !== null ? String(tabId) : '__global__';
  let set = tabAbortControllers.get(key);
  if (!set) {
    set = new Set();
    tabAbortControllers.set(key, set);
  }
  set.add(controller);

  let timer = null;
  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs);
  }

  const cleanup = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    const currSet = tabAbortControllers.get(key);
    if (currSet) {
      currSet.delete(controller);
      if (currSet.size === 0) tabAbortControllers.delete(key);
    }
  };

  return { signal: controller.signal, cleanup };
}

function broadcastToBattlePorts(message) {
  for (const port of battlePorts) {
    try {
      port.postMessage(message);
    } catch {
      battlePorts.delete(port);
    }
  }
}

async function getBattleSessionState() {
  if (!chrome.storage?.session) {
    return { active: battlePorts.size > 0, paused: false };
  }
  try {
    const data = await chrome.storage.session.get([
      BATTLE_STATE_ACTIVE_KEY,
      BATTLE_STATE_PAUSED_KEY,
    ]);
    return {
      active: Boolean(data[BATTLE_STATE_ACTIVE_KEY]),
      paused: Boolean(data[BATTLE_STATE_PAUSED_KEY]),
    };
  } catch {
    return { active: battlePorts.size > 0, paused: false };
  }
}

async function syncBattleStateToTab(tabId) {
  if (tabId === undefined || tabId === null) return;
  const state = await getBattleSessionState();
  try {
    await chrome.tabs.sendMessage(tabId, {
      type: 'BATTLE_STATE_SYNC',
      active: state.active,
      paused: state.paused,
    });
  } catch {
    // Ignore tabs where content script is unavailable
  }
}

async function broadcastBattleStateToAllTabs(active, paused) {
  if (!chrome.tabs?.query) return;
  try {
    const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
    for (const tab of tabs) {
      if (tab?.id === undefined) continue;
      chrome.tabs
        .sendMessage(tab.id, {
          type: 'BATTLE_STATE_SYNC',
          active: Boolean(active),
          paused: Boolean(paused),
        })
        .catch(() => {});
    }
  } catch {
    // Ignore query errors
  }
}

function abortTabWork(tabId, reason = 'navigated') {
  const key = tabId !== undefined && tabId !== null ? String(tabId) : '__global__';
  const set = tabAbortControllers.get(key);
  if (set) {
    for (const controller of set) {
      try {
        controller.abort();
      } catch {
        // Ignore abort errors
      }
    }
    set.clear();
    tabAbortControllers.delete(key);
  }
  if (tabId !== undefined && tabId !== null && chrome.storage?.session) {
    chrome.storage.session.remove(`${BATTLE_INDEX_PREFIX}${tabId}`).catch(() => {});
  }
  if (battlePorts.size > 0) {
    broadcastToBattlePorts({
      type: 'BATTLE_TAB_RESET',
      tabId,
      reason,
    });
  }
}

function abortAllBattleWork(reason = 'panel_closed') {
  for (const [, set] of tabAbortControllers.entries()) {
    for (const controller of set) {
      try {
        controller.abort();
      } catch {
        // Ignore abort errors
      }
    }
    set.clear();
  }
  tabAbortControllers.clear();
  if (battlePorts.size > 0) {
    broadcastToBattlePorts({
      type: 'BATTLE_TAB_RESET',
      tabId: null,
      reason,
    });
  }
}

function isD1TerminalErrorCode(code) {
  const upper = String(code || '').trim().toUpperCase();
  return (
    upper === 'NOT_FOUND' ||
    upper === 'BAD_REQUEST' ||
    upper === 'CONFLICT' ||
    upper === 'DUPLICATE_WORD'
  );
}

function runSerializedD1(scopeKey, fn) {
  const prev = d1SyncChains.get(scopeKey) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  d1SyncChains.set(scopeKey, next);
  next
    .finally(() => {
      if (d1SyncChains.get(scopeKey) === next) {
        d1SyncChains.delete(scopeKey);
      }
    })
    .catch(() => {});
  return next;
}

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
    const battleTitle =
      uiLang === 'en'
        ? 'Open Battle Mode (Side Panel)'
        : 'Mở Chế độ Chiến đấu (Side Panel)';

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
    chrome.contextMenus.create(
      {
        id: BATTLE_CONTEXT_MENU_ID,
        title: battleTitle,
        contexts: ['page', 'selection', 'video'],
      },
      () => {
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
        clientToday: getTodayDateString(),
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
                  phonetic: item.phonetic || '',
                  partOfSpeech: item.partOfSpeech || '',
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

async function recordReviewedToday({ id, word }) {
  try {
    const todayStr = getTodayDateString();
    const data = await chrome.storage.local.get([WEB_HL_REVIEWED_TODAY_KEY]);
    const prev = data[WEB_HL_REVIEWED_TODAY_KEY];
    const base =
      prev && prev.date === todayStr
        ? {
            date: todayStr,
            ids: Array.isArray(prev.ids) ? prev.ids : [],
            words: Array.isArray(prev.words) ? prev.words : [],
          }
        : { date: todayStr, ids: [], words: [] };

    const cleanId = id !== undefined && id !== null ? String(id).trim() : '';
    const cleanWord = normalizeWordKey(word || '');

    let changed = !prev || prev.date !== todayStr;
    if (cleanId && !base.ids.includes(cleanId)) {
      base.ids.push(cleanId);
      if (base.ids.length > WEB_HL_REVIEWED_TODAY_MAX) {
        base.ids = base.ids.slice(-WEB_HL_REVIEWED_TODAY_MAX);
      }
      changed = true;
    }
    if (cleanWord && !base.words.includes(cleanWord)) {
      base.words.push(cleanWord);
      if (base.words.length > WEB_HL_REVIEWED_TODAY_MAX) {
        base.words = base.words.slice(-WEB_HL_REVIEWED_TODAY_MAX);
      }
      changed = true;
    }

    if (changed) {
      await chrome.storage.local.set({ [WEB_HL_REVIEWED_TODAY_KEY]: base });
    }
  } catch {
    // Non-fatal local storage update failure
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
  // Update local due cache, reviewed-today list & badge immediately across all open tabs
  await Promise.all([
    removeWordFromDueCache(backendKey, lang, userEmail, id),
    recordReviewedToday({ id, word: reviewPayload.word }),
  ]);

  if (syncBackend === 'd1') {
    const clientOpId = makeClientOpId('rev');
    const scopeKey = buildD1ScopeKey(userEmail, lang);
    const result = await runSerializedD1(scopeKey, async () => {
      const since = await getD1Cursor(userEmail, lang);
      const res = await postD1Sync(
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

      if (!res.ok) {
        return res;
      }

      const opResult = Array.isArray(res.data?.results) ? res.data.results[0] : null;
      if (opResult && opResult.ok === false) {
        return {
          ok: false,
          code: opResult.code || 'D1_OP_ERROR',
          error: opResult.error || 'D1 review failed',
          opFailed: true,
        };
      }

      const merged = await mergeD1Delta(userEmail, lang, res.data);
      const pendingReviews = await getPendingReviewUpdates();
      const pendingIds = new Set(
        pendingReviews
          .filter(
            (p) =>
              p &&
              (p.syncBackend === 'd1' || p.gasUrl === 'd1') &&
              (p.lang || DEFAULT_SHEET_LANG) === lang &&
              (!p.email || p.email === userEmail)
          )
          .map((p) => p.id)
      );
      const todayStr = getTodayDateString();
      const dueWords = filterDueWords(merged, todayStr).filter(
        (w) => !pendingIds.has(w.id)
      );
      await chrome.storage.local.set({
        CACHED_DUE_WORDS: dueWords,
        CACHED_DUE_UPDATED_AT: Date.now(),
        CACHED_DUE_KEY: buildCacheKey('d1', lang, userEmail),
        CACHED_DUE_DATE: todayStr,
      });
      await applyBadgeCount(dueWords.length);
      return res;
    });

    if (!result.ok) {
      if (result.opFailed && isD1TerminalErrorCode(result.code)) {
        return result;
      }
      if (result.opFailed || isRetryableResponse(result)) {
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
  let meaning = String(payload?.meaning || '').trim();
  const context = String(payload?.context || '').trim();
  const sourceUrl = String(payload?.sourceUrl || '').trim();
  let phonetic = String(payload?.phonetic || '').trim();
  let partOfSpeech = String(payload?.partOfSpeech || '').trim();

  const userEmail = String(authSession.email || '').trim().toLowerCase();
  const wordKey = normalizeWordKey(word);
  const backendKey = syncBackend === 'd1' ? 'd1' : gasUrl;
  const saveLockKey = `${buildCacheKey(backendKey, lang, userEmail)}::${wordKey}`;
  if (inflightWordSaves.has(saveLockKey)) {
    return await inflightWordSaves.get(saveLockKey);
  }

  if (syncBackend === 'd1') {
    const savePromise = (async () => {
      // D1 /api/sync does not call external APIs — enrich meaning, IPA & POS here before saving
      if (!meaning || !phonetic || !partOfSpeech) {
        try {
          const enriched = await handleLookupWord({ word, lang });
          if (enriched?.ok && enriched.data) {
            if (!meaning && enriched.data.meaning) {
              meaning = String(enriched.data.meaning).trim();
            }
            if (!phonetic && enriched.data.phonetic) {
              phonetic = String(enriched.data.phonetic).trim();
            }
            if (!partOfSpeech && enriched.data.partOfSpeech) {
              partOfSpeech = String(enriched.data.partOfSpeech).trim();
            }
          }
        } catch {
          // Fall through to direct GTX translation below
        }
        if (!meaning) {
          meaning = await translateWordGtx(word, lang);
        }
      }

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
              payload: { word, meaning, context, sourceUrl, phonetic, partOfSpeech },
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
            phonetic,
            partOfSpeech,
            lastError: res.error || '',
          });
          return {
            ok: true,
            queued: true,
            data: { word, meaning, context, sourceUrl, phonetic, partOfSpeech },
          };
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

const LANG_SOURCE_CODE_MAP = {
  english: 'en',
  japanese: 'ja',
  korean: 'ko',
  chinese: 'zh-CN',
  french: 'fr',
  german: 'de',
  spanish: 'es',
};

function parseGtxTranslation(json) {
  if (!Array.isArray(json) || !Array.isArray(json[0])) return '';
  const parts = [];
  for (let i = 0; i < json[0].length; i += 1) {
    const seg = json[0][i];
    if (Array.isArray(seg) && typeof seg[0] === 'string' && seg[0].trim()) {
      parts.push(seg[0]);
    }
  }
  return parts.join('').replace(/\s+/g, ' ').trim();
}

async function translateWordGtx(word, sheetLang = DEFAULT_SHEET_LANG) {
  const cleaned = cleanWordText(word);
  if (!cleaned) return '';
  const langKey = String(sheetLang || DEFAULT_SHEET_LANG).trim().toLowerCase();
  const sl = LANG_SOURCE_CODE_MAP[langKey] || 'en';
  const query = `client=gtx&sl=${encodeURIComponent(sl)}&tl=vi&dt=t&q=${encodeURIComponent(cleaned)}`;
  const endpoints = [
    `https://translate.googleapis.com/translate_a/single?${query}`,
    `https://translate.google.com/translate_a/single?${query}`,
  ];

  for (let i = 0; i < endpoints.length; i += 1) {
    try {
      const res = await fetchWithTimeout(endpoints[i], {}, 5000);
      if (!res.ok) continue;
      const json = await res.json();
      const translated = parseGtxTranslation(json);
      if (translated) return translated;
    } catch {
      // Try next endpoint
    }
  }
  return '';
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
            const gasMeaning = String(json.data.meaning || '').trim();
            let gasPhonetic = String(json.data.phonetic || '').trim();
            let gasPos = String(json.data.partOfSpeech || '').trim();

            if (!gasMeaning || (!gasPhonetic && !gasPos)) {
              const [dmData, gtxMeaning] = await Promise.all([
                !gasPhonetic && !gasPos
                  ? lookupDatamuseFallback(word)
                  : Promise.resolve(null),
                !gasMeaning ? translateWordGtx(word, lang) : Promise.resolve(''),
              ]);
              if (dmData) {
                if (!gasPhonetic && dmData.phonetic) gasPhonetic = dmData.phonetic;
                if (!gasPos && dmData.partOfSpeech) gasPos = dmData.partOfSpeech;
              }
              return {
                ok: true,
                data: {
                  word: json.data.word || word,
                  meaning: gasMeaning || gtxMeaning,
                  phonetic: gasPhonetic,
                  partOfSpeech: gasPos,
                  source: gasMeaning ? 'gas' : gtxMeaning ? 'gtx' : 'datamuse',
                },
              };
            }

            return {
              ok: true,
              data: {
                word: json.data.word || word,
                meaning: gasMeaning,
                phonetic: gasPhonetic,
                partOfSpeech: gasPos,
                source: 'gas',
              },
            };
          }
        }
      } catch {
        // Fall through to parallel Datamuse + GTX translation fallback
      }
    }
  }

  const [fallbackData, gtxMeaning] = await Promise.all([
    lookupDatamuseFallback(word),
    translateWordGtx(word, lang),
  ]);
  return {
    ok: true,
    data: {
      ...fallbackData,
      meaning: gtxMeaning || fallbackData.meaning || '',
      source: gtxMeaning ? 'gtx' : fallbackData.source,
    },
  };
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
      const pendingReviews = await getPendingReviewUpdates();
      const pendingIds = new Set(
        pendingReviews
          .filter(
            (p) =>
              p &&
              (p.lang || DEFAULT_SHEET_LANG) === extSheetLang &&
              (!p.email || p.email === authSession.email)
          )
          .map((p) => p.id)
      );
      const filteredDueWords = payload.dueWords.filter(
        (w) => w && !pendingIds.has(w.id)
      );
      const cacheKey = buildCacheKey(
        syncBackend === 'd1' ? 'd1' : extGasUrl,
        extSheetLang,
        authSession.email
      );
      const todayStr = getTodayDateString();
      const updatedAt = Date.now();
      await chrome.storage.local.set({
        CACHED_DUE_WORDS: filteredDueWords,
        CACHED_DUE_UPDATED_AT: updatedAt,
        CACHED_DUE_KEY: cacheKey,
        CACHED_DUE_DATE: todayStr,
      });
      await applyBadgeCount(filteredDueWords.length);
      return {
        ok: true,
        count: filteredDueWords.length,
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
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === BATTLE_CONTEXT_MENU_ID) {
      if (tab?.windowId !== undefined && chrome.sidePanel?.open) {
        chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
      }
      return;
    }
    if (info.menuItemId !== CONTEXT_MENU_ID) return;
    const selectionText = cleanWordText(info.selectionText);
    if (!selectionText) return;

    (async () => {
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
    })();
  });
}

if (chrome.commands?.onCommand) {
  chrome.commands.onCommand.addListener((command, tab) => {
    if (command === 'open-battle-mode') {
      if (tab?.windowId !== undefined && chrome.sidePanel?.open) {
        chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
        return;
      }
      chrome.tabs
        .query({ active: true, currentWindow: true })
        .then(([activeTab]) => {
          if (activeTab?.windowId !== undefined && chrome.sidePanel?.open) {
            return chrome.sidePanel.open({ windowId: activeTab.windowId });
          }
          return undefined;
        })
        .catch(() => {});
      return;
    }
    if (command !== 'save-selected-word') return;
    (async () => {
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
    })();
  });
}

if (chrome.runtime?.onConnect) {
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== BATTLE_PORT_NAME) return;
    battlePorts.add(port);

    (async () => {
      if (chrome.storage?.session) {
        await chrome.storage.session.set({
          [BATTLE_STATE_ACTIVE_KEY]: true,
        });
      }
      const state = await getBattleSessionState();
      await broadcastBattleStateToAllTabs(true, state.paused);
      // Warm full vocabulary cache in the background for instant duplicate checks & ⭐ badges
      fetchAllWordsForHighlight({ force: false }).catch(() => {});
    })().catch(() => {});

    port.onDisconnect.addListener(() => {
      battlePorts.delete(port);
      if (battlePorts.size === 0) {
        abortAllBattleWork('panel_closed');
        if (chrome.storage?.session) {
          chrome.storage.session
            .set({
              [BATTLE_STATE_ACTIVE_KEY]: false,
              [BATTLE_STATE_PAUSED_KEY]: false,
            })
            .catch(() => {});
        }
        broadcastBattleStateToAllTabs(false, false).catch(() => {});
      }
    });
  });
}

if (chrome.tabs?.onUpdated) {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status === 'loading' || changeInfo.url) {
      abortTabWork(tabId, 'navigated');
      if (battlePorts.size > 0) {
        broadcastToBattlePorts({
          type: 'BATTLE_TAB_CHANGED',
          tabId,
          windowId: tab?.windowId ?? null,
          url: changeInfo.url || tab?.url || '',
          title: tab?.title || '',
          favIconUrl: tab?.favIconUrl || '',
          status: changeInfo.status || '',
        });
      }
    } else if (changeInfo.status === 'complete' && battlePorts.size > 0) {
      syncBattleStateToTab(tabId).catch(() => {});
      broadcastToBattlePorts({
        type: 'BATTLE_TAB_CHANGED',
        tabId,
        windowId: tab?.windowId ?? null,
        url: tab?.url || '',
        title: tab?.title || '',
        favIconUrl: tab?.favIconUrl || '',
        status: 'complete',
      });
    } else if (
      (changeInfo.title !== undefined || changeInfo.favIconUrl !== undefined) &&
      battlePorts.size > 0
    ) {
      broadcastToBattlePorts({
        type: 'BATTLE_TAB_CHANGED',
        tabId,
        windowId: tab?.windowId ?? null,
        url: tab?.url || '',
        title: tab?.title || '',
        favIconUrl: tab?.favIconUrl || '',
        status: 'meta',
      });
    }
  });
}

if (chrome.tabs?.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    abortTabWork(tabId, 'closed');
  });
}

if (chrome.tabs?.onActivated) {
  chrome.tabs.onActivated.addListener((activeInfo) => {
    if (battlePorts.size === 0) return;
    const tabId = activeInfo?.tabId;
    if (tabId === undefined) return;
    syncBattleStateToTab(tabId).catch(() => {});
    chrome.tabs
      .get(tabId)
      .then((tab) => {
        broadcastToBattlePorts({
          type: 'BATTLE_ACTIVE_TAB_CHANGED',
          tabId,
          windowId: activeInfo.windowId ?? tab?.windowId ?? null,
          url: tab?.url || '',
          title: tab?.title || '',
          favIconUrl: tab?.favIconUrl || '',
        });
      })
      .catch(() => {});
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
          clientToday: getTodayDateString(),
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

async function removeWordFromAllCache(wordId, wordKey = '') {
  try {
    const cached = await chrome.storage.local.get(ALL_CACHE_STORAGE_KEYS);
    if (!Array.isArray(cached.CACHED_ALL_WORDS)) return;
    const next = cached.CACHED_ALL_WORDS.filter((w) => {
      if (!w) return false;
      if (wordId && w.id === wordId) return false;
      if (!wordId && wordKey && normalizeWordKey(w.word) === wordKey) return false;
      return true;
    });
    if (next.length !== cached.CACHED_ALL_WORDS.length) {
      await chrome.storage.local.set({
        CACHED_ALL_WORDS: next,
        CACHED_ALL_UPDATED_AT: Date.now(),
      });
    }
  } catch {
    // Ignore cache update errors
  }
}

async function postDeleteWordOnce(gasUrl, authSession, { lang, id }, uiLang) {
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
        action: 'DELETE_WORD',
        lang,
        id,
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
    return { ok: false, httpStatus: response.status, error: `HTTP ${response.status}` };
  }
  let json;
  try {
    json = await response.json();
  } catch {
    return { ok: false, code: 'INVALID_JSON', error: 'Invalid JSON response from GAS' };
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
    return { ok: false, code: json.code, error: json.error || 'Delete failed' };
  }
  return { ok: true, deletedId: json?.deletedId || id };
}

async function handleDeleteWord(payload) {
  const id = String(payload?.id || '').trim();
  const wordKey = normalizeWordKey(payload?.word || '');

  // Always purge any matching unsynced item from the offline save queue first
  if (wordKey || id) {
    const pending = await getPendingWordSaves();
    const filtered = pending.filter((item) => {
      if (!item) return false;
      if (id && item.id && item.id === id) return false;
      if (wordKey && normalizeWordKey(item.word) === wordKey) return false;
      return true;
    });
    if (filtered.length !== pending.length) {
      await setPendingWordSaves(filtered);
    }
  }

  if (!id) {
    return { ok: true, localOnly: true };
  }

  const stored = await chrome.storage.sync.get([
    'GAS_WEB_APP_URL',
    'NOTE_WORD_LANG',
    'UI_LANG',
    SYNC_BACKEND_KEY,
  ]);
  const uiLang = stored.UI_LANG === 'en' ? 'en' : 'vi';
  const syncBackend = normalizeSyncBackend(stored[SYNC_BACKEND_KEY]);
  const gasUrl = normalizeGasUrl(stored.GAS_WEB_APP_URL);
  const lang =
    String(payload?.lang || stored.NOTE_WORD_LANG || DEFAULT_SHEET_LANG).trim() ||
    DEFAULT_SHEET_LANG;

  const authSession = await ensureFreshAuthSession(syncBackend === 'd1' ? '' : gasUrl);
  const userEmail = String(authSession?.email || '').trim().toLowerCase();

  // Optimistically remove from due/all caches so UI & highlighter stay instant
  await removeWordFromDueCache(syncBackend === 'd1' ? 'd1' : gasUrl, lang, userEmail, id);
  await removeWordFromAllCache(id, wordKey);

  if (syncBackend === 'd1') {
    if (!hasD1Token(authSession)) {
      return { ok: false, code: 'UNAUTHORIZED' };
    }
    const clientOpId = makeClientOpId('del');
    const scopeKey = buildD1ScopeKey(userEmail, lang);
    return await runSerializedD1(scopeKey, async () => {
      const since = await getD1Cursor(userEmail, lang);
      const res = await postD1Sync(
        authSession,
        {
          lang,
          since,
          ops: [{ clientOpId, type: 'DELETE', payload: { id } }],
        },
        uiLang
      );
      if (!res.ok) return res;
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
      return { ok: true, deletedId: id };
    });
  }

  if (!gasUrl) {
    return { ok: false, code: 'MISSING_URL' };
  }
  if (!hasAuthToken(authSession)) {
    return { ok: false, code: 'UNAUTHORIZED' };
  }

  let res = await postDeleteWordOnce(gasUrl, authSession, { lang, id }, uiLang);
  if (
    !res.ok &&
    (res.code === 'LOCK_TIMEOUT' ||
      (res.httpStatus && (res.httpStatus === 429 || res.httpStatus >= 500)))
  ) {
    await delay(QUICK_RETRY_DELAY_MS);
    res = await postDeleteWordOnce(gasUrl, authSession, { lang, id }, uiLang);
  }
  return res;
}

async function getUserWordsForCrossRef() {
  try {
    const local = await chrome.storage.local.get(['CACHED_ALL_WORDS', 'CACHED_DUE_WORDS']);
    const all = Array.isArray(local.CACHED_ALL_WORDS) ? local.CACHED_ALL_WORDS : [];
    if (all.length > 0) return all;
    return Array.isArray(local.CACHED_DUE_WORDS) ? local.CACHED_DUE_WORDS : [];
  } catch {
    return [];
  }
}

async function getStoredPageIndex(tabId) {
  if (tabId === undefined || tabId === null || !chrome.storage?.session) return null;
  try {
    const key = `${BATTLE_INDEX_PREFIX}${tabId}`;
    const data = await chrome.storage.session.get([key]);
    return data[key] || null;
  } catch {
    return null;
  }
}

async function appendWordToAllCache(savedItem) {
  if (!savedItem?.word) return;
  try {
    const cached = await chrome.storage.local.get(ALL_CACHE_STORAGE_KEYS);
    if (!Array.isArray(cached.CACHED_ALL_WORDS)) return;
    const savedKey = normalizeWordKey(savedItem.word);
    const exists = cached.CACHED_ALL_WORDS.some(
      (w) => w && ((savedItem.id && w.id === savedItem.id) || normalizeWordKey(w.word) === savedKey)
    );
    if (!exists) {
      await chrome.storage.local.set({
        CACHED_ALL_WORDS: [...cached.CACHED_ALL_WORDS, savedItem],
        CACHED_ALL_UPDATED_AT: Date.now(),
      });
    }
  } catch {
    // Ignore cache update errors
  }
}

async function handleBattleSaveLootWord(payload) {
  const word = cleanWordText(payload?.word);
  if (!word) {
    return { ok: false, code: 'EMPTY_WORD', error: 'Empty word' };
  }
  const res = await handleSaveWord({
    word,
    meaning: String(payload?.meaning || '').trim(),
    context: String(payload?.context || word).trim(),
    sourceUrl: String(payload?.sourceUrl || '').trim(),
    phonetic: String(payload?.phonetic || '').trim(),
    partOfSpeech: String(payload?.partOfSpeech || '').trim(),
  });
  if (!res?.ok) {
    return {
      ok: false,
      code: res?.code || 'SAVE_FAILED',
      error: res?.error || 'Could not save word.',
    };
  }
  if (!res.duplicate && res.data) {
    await appendWordToAllCache(res.data);
  }
  return {
    ok: true,
    duplicate: Boolean(res.duplicate),
    queued: Boolean(res.queued),
    data: res.data || { word },
  };
}

async function handleBattleCaptureWord(payload, sender) {
  const word = cleanWordText(payload?.word);
  if (!word) return { ok: false, error: 'Empty word' };

  const captureId =
    String(payload?.captureId || '').trim() || makeClientOpId('cap');
  const tabId = payload?.tabId ?? sender?.tab?.id ?? null;
  const context = String(payload?.context || word).trim().slice(0, 400);
  const sourceUrl = String(payload?.sourceUrl || sender?.tab?.url || '').trim();
  const sourceType = payload?.sourceType === 'video' ? 'video' : 'article';
  const autoSave = Boolean(payload?.autoSave);
  const timestampSec =
    payload?.timestampSec !== undefined && payload?.timestampSec !== null
      ? Number(payload.timestampSec)
      : null;
  const videoId = String(payload?.videoId || '').trim();
  const pageTitle = String(payload?.pageTitle || sender?.tab?.title || '').trim();

  // Instant synchronous phrase hint for zero-latency optimistic card render
  const instantPhrase = detectContextPhrase(word, context);

  // Immediately broadcast optimistic capture event to Side Panel (spring slide-in!)
  broadcastToBattlePorts({
    type: 'BATTLE_WORD_CAPTURED',
    tabId,
    item: {
      captureId,
      word,
      context,
      sourceUrl,
      sourceType,
      timestampSec,
      videoId,
      pageTitle,
      phraseSuggestion: instantPhrase,
      capturedAt: Date.now(),
      status: autoSave ? 'saving' : 'loading',
    },
  });

  const { signal, cleanup } = createTabAbortSignal(tabId, 12000);
  try {
    const [pageIndex, userWords] = await Promise.all([
      getStoredPageIndex(tabId),
      getUserWordsForCrossRef(),
    ]);

    // Check local notebook for existing word (case-insensitive)
    const wordLower = normalizeWordKey(word);
    const existingWord = Array.isArray(userWords)
      ? userWords.find((uw) => uw && !uw.deleted && normalizeWordKey(uw.word) === wordLower)
      : null;

    let saveRes = null;
    if (autoSave) {
      saveRes = await handleBattleSaveLootWord({
        word,
        meaning: payload?.meaning || existingWord?.meaning || '',
        context,
        sourceUrl,
      });
    }

    const baseData = saveRes?.data || existingWord || {};
    const needLookup = !baseData.meaning || !baseData.phonetic;

    const [lookupRes, analysis] = await Promise.all([
      needLookup && !signal.aborted
        ? handleLookupWord({ word }).catch(() => null)
        : Promise.resolve(null),
      analyzeCapturedWord({
        word,
        context,
        pageIndex: sourceType === 'article' ? pageIndex : null,
        userWords,
        signal,
      }).catch(() => ({
        phraseSuggestion: instantPhrase,
        inArticleEchoes: [],
        similarExpressions: [],
      })),
    ]);

    const isDup = autoSave ? Boolean(saveRes?.duplicate) : Boolean(existingWord);
    const inDb = autoSave ? Boolean(saveRes?.ok) : Boolean(existingWord);
    const resolvedStatus = autoSave
      ? saveRes?.ok
        ? saveRes.duplicate
          ? 'duplicate'
          : 'saved'
        : 'error'
      : existingWord
        ? 'duplicate'
        : 'draft';

    const enrichedPatch = {
      id: baseData.id || '',
      word: baseData.word || word,
      meaning: baseData.meaning || lookupRes?.data?.meaning || '',
      phonetic: baseData.phonetic || lookupRes?.data?.phonetic || '',
      partOfSpeech: baseData.partOfSpeech || lookupRes?.data?.partOfSpeech || '',
      duplicate: isDup,
      inDb,
      queued: Boolean(saveRes?.queued),
      error: autoSave && !saveRes?.ok ? saveRes?.error || '' : '',
      status: resolvedStatus,
      phraseSuggestion: analysis?.aborted
        ? instantPhrase || null
        : analysis?.phraseSuggestion || instantPhrase || null,
      inArticleEchoes:
        analysis?.aborted || !Array.isArray(analysis?.inArticleEchoes)
          ? []
          : analysis.inArticleEchoes,
      similarExpressions:
        analysis?.aborted || !Array.isArray(analysis?.similarExpressions)
          ? []
          : analysis.similarExpressions,
    };

    broadcastToBattlePorts({
      type: 'BATTLE_WORD_ENRICHED',
      tabId,
      captureId,
      patch: enrichedPatch,
    });

    return {
      ok: autoSave ? Boolean(saveRes?.ok) : true,
      captureId,
      duplicate: isDup,
      aborted: Boolean(analysis?.aborted),
      data: enrichedPatch,
      error: enrichedPatch.error || undefined,
    };
  } finally {
    cleanup();
  }
}

async function handleBattleExpandPhrase(payload) {
  const phrase = cleanWordText(payload?.phrase);
  if (!phrase) return { ok: false, error: 'Empty phrase' };

  const saveToDb = payload?.saveToDb !== false;
  const oldId = String(payload?.oldId || '').trim();
  const oldWord = cleanWordText(payload?.oldWord || '');
  const oldWasDuplicate = Boolean(payload?.oldDuplicate);

  if (!saveToDb) {
    const [lookup, userWords] = await Promise.all([
      handleLookupWord({ word: phrase }).catch(() => null),
      getUserWordsForCrossRef(),
    ]);
    const phraseLower = normalizeWordKey(phrase);
    const existing = Array.isArray(userWords)
      ? userWords.find((uw) => uw && !uw.deleted && normalizeWordKey(uw.word) === phraseLower)
      : null;

    return {
      ok: true,
      duplicate: Boolean(existing),
      queued: false,
      inDb: Boolean(existing),
      status: existing ? 'duplicate' : 'draft',
      data: {
        id: existing?.id || '',
        word: existing?.word || phrase,
        meaning: existing?.meaning || lookup?.data?.meaning || '',
        phonetic: existing?.phonetic || lookup?.data?.phonetic || '',
        partOfSpeech: existing?.partOfSpeech || lookup?.data?.partOfSpeech || '',
      },
    };
  }

  const saveRes = await handleBattleSaveLootWord({
    word: phrase,
    context: payload?.context || phrase,
    sourceUrl: payload?.sourceUrl || '',
  });

  if (!saveRes?.ok && !saveRes?.duplicate) {
    return saveRes;
  }

  // Only delete the original single word if it was newly created by this capture
  if (oldWord && oldWord.toLowerCase() !== phrase.toLowerCase() && !oldWasDuplicate && oldId) {
    await handleDeleteWord({ id: oldId, word: oldWord }).catch(() => {});
  }

  const lookup =
    saveRes?.data?.meaning && saveRes?.data?.phonetic
      ? null
      : await handleLookupWord({ word: phrase }).catch(() => null);

  return {
    ok: true,
    duplicate: Boolean(saveRes?.duplicate),
    queued: Boolean(saveRes?.queued),
    inDb: true,
    status: saveRes?.duplicate ? 'duplicate' : 'saved',
    data: {
      ...(saveRes?.data || {}),
      word: saveRes?.data?.word || phrase,
      meaning: saveRes?.data?.meaning || lookup?.data?.meaning || '',
      phonetic: saveRes?.data?.phonetic || lookup?.data?.phonetic || '',
      partOfSpeech: saveRes?.data?.partOfSpeech || lookup?.data?.partOfSpeech || '',
    },
  };
}

function getAiApiUrl() {
  return getSyncApiUrl().replace(/\/api\/sync(?:\?.*)?$/, '/api/ai');
}

async function handleBattleGenerateAiPassage(payload, tabId) {
  const stored = await chrome.storage.sync.get(['UI_LANG', 'GAS_WEB_APP_URL']);
  const uiLang = payload?.uiLang === 'en' ? 'en' : stored.UI_LANG === 'en' ? 'en' : 'vi';
  const authSession = await ensureFreshAuthSession(normalizeGasUrl(stored.GAS_WEB_APP_URL));
  const bearer = getD1Bearer(authSession);
  if (!bearer) {
    return {
      ok: false,
      code: 'AI_NOT_CONFIGURED',
      error:
        uiLang === 'en'
          ? 'Sign in with Google to use AI passage summaries.'
          : 'Đăng nhập Google để dùng tóm tắt AI.',
    };
  }

  const { signal, cleanup } = createTabAbortSignal(tabId, 20000);
  try {
    const res = await fetch(getAiApiUrl(), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bearer}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        action: 'GENERATE_PASSAGE',
        words: Array.isArray(payload?.words) ? payload.words.slice(0, 10) : [],
        topic: String(payload?.topic || '').trim().slice(0, 100),
        level: payload?.level || 'B2',
        uiLang,
      }),
      signal,
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.ok) {
      return {
        ok: false,
        code: json?.code || `HTTP_${res.status}`,
        error: json?.error || `HTTP ${res.status}`,
      };
    }
    return { ok: true, data: json.data, source: json.source, cached: Boolean(json.cached) };
  } catch (err) {
    if (err?.name === 'AbortError') {
      return { ok: false, code: 'ABORTED', error: 'Cancelled' };
    }
    return { ok: false, code: 'NETWORK_ERROR', error: err?.message || 'Network error' };
  } finally {
    cleanup();
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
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

  if (message.type === 'DELETE_WORD') {
    (async () => {
      try {
        const result = await handleDeleteWord(message.payload || {});
        sendResponse(result);
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || 'Delete failed' });
      }
    })();
    return true;
  }

  if (message.type === 'BATTLE_GET_STATE') {
    (async () => {
      const state = await getBattleSessionState();
      sendResponse({ ok: true, ...state });
    })();
    return true;
  }

  if (message.type === 'BATTLE_SET_PAUSED') {
    (async () => {
      const paused = Boolean(message.paused);
      if (chrome.storage?.session) {
        await chrome.storage.session.set({ [BATTLE_STATE_PAUSED_KEY]: paused });
      }
      if (paused) {
        if (message.tabId !== undefined && message.tabId !== null) {
          abortTabWork(message.tabId, 'paused');
        } else {
          abortAllBattleWork('paused');
        }
      }
      const state = await getBattleSessionState();
      await broadcastBattleStateToAllTabs(state.active, paused);
      broadcastToBattlePorts({
        type: 'BATTLE_PAUSED_CHANGED',
        paused,
      });
      sendResponse({ ok: true, active: state.active, paused });
    })();
    return true;
  }

  if (message.type === 'BATTLE_CANCEL_TAB_WORK') {
    const tabId = message.tabId ?? sender?.tab?.id ?? null;
    abortTabWork(tabId, message.reason || 'cancelled');
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'BATTLE_STORE_PAGE_INDEX') {
    (async () => {
      const tabId = sender?.tab?.id;
      if (tabId !== undefined && message.index) {
        if (chrome.storage?.session) {
          await chrome.storage.session.set({
            [`${BATTLE_INDEX_PREFIX}${tabId}`]: message.index,
          });
        }
        const paragraphCount = Array.isArray(message.index.paragraphs)
          ? message.index.paragraphs.length
          : 0;
        const tokenCount =
          message.index.tokens && typeof message.index.tokens === 'object'
            ? Object.keys(message.index.tokens).length
            : 0;
        broadcastToBattlePorts({
          type: 'BATTLE_PAGE_INDEXED',
          tabId,
          url: String(message.index.url || ''),
          paragraphCount,
          tokenCount,
          scannedAt: Date.now(),
        });
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'BATTLE_CAPTURE_WORD') {
    (async () => {
      try {
        const result = await handleBattleCaptureWord(message.payload || {}, sender);
        sendResponse(result);
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || 'Battle capture failed' });
      }
    })();
    return true;
  }

  if (message.type === 'BATTLE_SAVE_LOOT_WORD') {
    (async () => {
      try {
        const result = await handleBattleSaveLootWord(message.payload || {});
        sendResponse(result);
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || 'Save word failed' });
      }
    })();
    return true;
  }

  if (message.type === 'BATTLE_EXPAND_PHRASE') {
    (async () => {
      try {
        const result = await handleBattleExpandPhrase(message.payload || {});
        sendResponse(result);
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || 'Expand phrase failed' });
      }
    })();
    return true;
  }

  if (message.type === 'BATTLE_GENERATE_AI_PASSAGE') {
    (async () => {
      try {
        const result = await handleBattleGenerateAiPassage(
          message.payload || {},
          message.tabId ?? null
        );
        sendResponse(result);
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || 'AI passage failed' });
      }
    })();
    return true;
  }

  if (
    message.type === 'BATTLE_YT_STATE' ||
    message.type === 'BATTLE_YT_TRANSCRIPT' ||
    message.type === 'BATTLE_YT_TRANSCRIPT_CHUNK' ||
    message.type === 'BATTLE_YT_LIVE_PREVIEW' ||
    message.type === 'BATTLE_YT_TIME'
  ) {
    broadcastToBattlePorts({
      ...message,
      tabId: sender?.tab?.id ?? message.tabId ?? null,
    });
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'REVIEW_WORD') {
    const task = (async () => {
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
    inflightReviews.add(task);
    task.finally(() => inflightReviews.delete(task));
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
      // Wait for any in-flight REVIEW_WORD calls and flush offline queues BEFORE pulling fresh due words
      if (inflightReviews.size > 0) {
        await Promise.allSettled(Array.from(inflightReviews));
      }
      await flushPendingWordSaves();
      await flushPendingReviewUpdates();
      if (message.force) {
        await pullAndApplyCloudProfile();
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
