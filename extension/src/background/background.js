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
  saveCloudProfile,
  setGasUrlForEmail,
  signInWithGoogle,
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

const inflightDueSyncs = new Map();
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
      await chrome.storage.local.remove(CACHE_STORAGE_KEYS);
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
      await chrome.storage.local.remove(CACHE_STORAGE_KEYS);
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
    ]);
    const uiLang = stored.UI_LANG === 'en' ? 'en' : 'vi';
    const gasUrl = normalizeGasUrl(stored.GAS_WEB_APP_URL);
    const sheetLang =
      String(stored.NOTE_WORD_LANG || DEFAULT_SHEET_LANG).trim() ||
      DEFAULT_SHEET_LANG;

    if (!gasUrl) {
      await chrome.storage.local.remove(CACHE_STORAGE_KEYS);
      await applyBadgeCount(0);
      return { ok: false, code: 'MISSING_URL', words: [] };
    }

    const authSession = await ensureFreshAuthSession(gasUrl);
    if (!hasAuthToken(authSession)) {
      await chrome.storage.local.remove(CACHE_STORAGE_KEYS);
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
          await chrome.storage.local.remove(CACHE_STORAGE_KEYS);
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

    const stored = await chrome.storage.sync.get(['GAS_WEB_APP_URL', 'UI_LANG']);
    const uiLang = stored.UI_LANG === 'en' ? 'en' : 'vi';
    const activeGasUrl = normalizeGasUrl(stored.GAS_WEB_APP_URL);
    if (!activeGasUrl) {
      return { ok: false, flushed: 0, remaining: pending.length };
    }

    const authSession = await ensureFreshAuthSession(activeGasUrl);
    if (!hasAuthToken(authSession)) {
      return { ok: false, flushed: 0, remaining: pending.length };
    }

    const activeEmail = String(authSession.email || '').trim().toLowerCase();
    const remaining = [];
    let flushedCount = 0;
    let stopFlushing = false;

    for (const item of pending) {
      if (
        stopFlushing ||
        item.gasUrl !== activeGasUrl ||
        (item.email && activeEmail && item.email !== activeEmail)
      ) {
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

    const stored = await chrome.storage.sync.get(['GAS_WEB_APP_URL', 'UI_LANG']);
    const uiLang = stored.UI_LANG === 'en' ? 'en' : 'vi';
    const activeGasUrl = normalizeGasUrl(stored.GAS_WEB_APP_URL);
    if (!activeGasUrl) {
      return { ok: false, flushed: 0, remaining: pending.length };
    }

    const authSession = await ensureFreshAuthSession(activeGasUrl);
    if (!hasAuthToken(authSession)) {
      return { ok: false, flushed: 0, remaining: pending.length };
    }

    const activeEmail = String(authSession.email || '').trim().toLowerCase();
    const remaining = [];
    let flushedCount = 0;
    let stopFlushing = false;

    for (const item of pending) {
      if (
        stopFlushing ||
        item.gasUrl !== activeGasUrl ||
        (item.email && activeEmail && item.email !== activeEmail)
      ) {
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
  ]);
  const uiLang = stored.UI_LANG === 'en' ? 'en' : 'vi';
  const gasUrl = normalizeGasUrl(stored.GAS_WEB_APP_URL);
  if (!gasUrl) {
    return { ok: false, code: 'MISSING_URL' };
  }

  const authSession = await ensureFreshAuthSession(gasUrl);
  if (!hasAuthToken(authSession)) {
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

  // Update local due cache & badge immediately so popup/badge stay consistent
  await removeWordFromDueCache(gasUrl, lang, userEmail, id);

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
  ]);
  const uiLang = stored.UI_LANG === 'en' ? 'en' : 'vi';
  const gasUrl = normalizeGasUrl(stored.GAS_WEB_APP_URL);

  if (!gasUrl) {
    return {
      ok: false,
      code: 'MISSING_URL',
      error:
        uiLang === 'en'
          ? 'GAS_WEB_APP_URL is not configured in the extension settings.'
          : 'Chưa cấu hình GAS_WEB_APP_URL trong cài đặt Extension.',
    };
  }

  const authSession = await ensureFreshAuthSession(gasUrl);
  if (!hasAuthToken(authSession)) {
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
  const saveLockKey = `${buildCacheKey(gasUrl, lang, userEmail)}::${wordKey}`;
  if (inflightWordSaves.has(saveLockKey)) {
    return await inflightWordSaves.get(saveLockKey);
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
  const stored = await chrome.storage.sync.get(['GAS_WEB_APP_URL']);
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
    ]);
    const extGasUrl = normalizeGasUrl(stored.GAS_WEB_APP_URL);
    const extSheetLang =
      String(stored.NOTE_WORD_LANG || DEFAULT_SHEET_LANG).trim() ||
      DEFAULT_SHEET_LANG;

    if (!extGasUrl) {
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
      (!webGasUrl || webGasUrl === extGasUrl) &&
      webSheetLang === extSheetLang &&
      Boolean(webEmail && webEmail === authSession.email);

    if (!matchesConfig) {
      return { ok: true, skipped: true };
    }

    if (Array.isArray(payload?.dueWords)) {
      const cacheKey = buildCacheKey(extGasUrl, extSheetLang, authSession.email);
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
  await flushPendingWordSaves();
  await flushPendingReviewUpdates();
  await fetchAndSyncDueWords({ force: false });
});

chrome.runtime.onStartup.addListener(async () => {
  await chrome.alarms.create(ALARM_NAME, { periodInMinutes: 15 });
  await setupContextMenu();
  await flushPendingWordSaves();
  await flushPendingReviewUpdates();
  await fetchAndSyncDueWords({ force: false });
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_NAME) {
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
  if (areaName === 'sync' && (changes.GAS_WEB_APP_URL || changes.NOTE_WORD_LANG)) {
    await fetchAndSyncDueWords({ force: true });
  }
});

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

  if (message.type === 'REFRESH_DUE_WORDS') {
    (async () => {
      if (message.force) {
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
      if (result.ok && result.gasUrl) {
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
      await chrome.storage.local.remove(CACHE_STORAGE_KEYS);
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
      const savedUrl = await setGasUrlForEmail(email, payload.gasUrl);
      const cloudRes = await saveCloudProfile({
        gasUrl: savedUrl,
        defaultLang: payload.defaultLang || DEFAULT_SHEET_LANG,
        uiLang: payload.uiLang === 'en' ? 'en' : 'vi',
      });
      sendResponse({ ok: true, gasUrl: savedUrl, synced: Boolean(cloudRes) });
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
      const session = await ensureFreshAuthSession(gasUrl);
      sendResponse({ ok: true, session });
    })();
    return true;
  }

  return false;
});
