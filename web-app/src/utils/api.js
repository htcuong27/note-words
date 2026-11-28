/**
 * Google Apps Script API Client
 *
 * Uses `Content-Type: text/plain;charset=utf-8` on POST requests with JSON.stringify
 * payload to avoid CORS preflight (OPTIONS) which GAS Web Apps do not handle.
 */

import { isWordDue } from './sm2';
import {
  clearAuthSession,
  getAuthSession,
  getValidIdToken,
} from './auth';

export const STORAGE_KEYS = {
  GAS_URL: 'GAS_WEB_APP_URL',
  LANG: 'NOTE_WORD_LANG',
  UI_LANG: 'NOTE_WORD_UI_LANG',
  UI_LANG_UPDATED_AT: 'NOTE_WORD_UI_LANG_UPDATED_AT',
  WORDS_CACHE: 'NOTE_WORD_WORDS_CACHE_V1',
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
  const baseUrl = url !== undefined ? String(url).trim() : getApiUrl();
  if (!baseUrl || !id || !patch) return;
  const cacheKey = buildCacheKey(baseUrl, lang);
  mutateWordsCache(cacheKey, (words) =>
    words.map((item) => (item.id === id ? { ...item, ...patch } : item))
  );
}

export function getCachedDueWords({ lang = getCurrentLang(), url } = {}) {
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

export function getApiUrl() {
  try {
    return (localStorage.getItem(STORAGE_KEYS.GAS_URL) || '').trim();
  } catch {
    return '';
  }
}

export function setApiUrl(url) {
  const trimmed = String(url || '').trim();
  if (trimmed) {
    localStorage.setItem(STORAGE_KEYS.GAS_URL, trimmed);
  } else {
    localStorage.removeItem(STORAGE_KEYS.GAS_URL);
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

async function postGas(payload, overrideUrl, overrideIdToken) {
  const baseUrl = requireApiUrl(overrideUrl);
  const idToken =
    overrideIdToken !== undefined ? String(overrideIdToken || '').trim() : getValidIdToken();
  if (!idToken) {
    const isEn = getUiLang() === 'en';
    const err = new Error(
      isEn
        ? 'Please sign in with Google to access your vocabulary.'
        : 'Vui lòng đăng nhập bằng Google để truy cập sổ từ vựng.'
    );
    err.code = 'UNAUTHORIZED';
    throw err;
  }

  const response = await fetch(baseUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/plain;charset=utf-8',
    },
    body: JSON.stringify({
      ...payload,
      idToken,
    }),
  });
  return parseGasResponse(response);
}

/**
 * Verify Google ID token with the GAS backend and return the authorized user profile.
 */
export async function verifyAuthSession({ url, idToken } = {}) {
  const json = await postGas({ action: 'AUTH_ME' }, url, idToken);
  return json.user || null;
}

/**
 * Fetch words from Google Sheets with localStorage TTL cache & in-flight deduplication.
 * Uses authenticated POST (`GET_WORDS`) so Google ID tokens are never placed in URL query strings.
 * @param {{ lang?: string, dueOnly?: boolean, url?: string, forceRefresh?: boolean }} options
 */
export async function getWords({
  lang = getCurrentLang(),
  dueOnly = false,
  url,
  forceRefresh = false,
} = {}) {
  const baseUrl = requireApiUrl(url);
  const cacheKey = buildCacheKey(baseUrl, lang);

  if (!forceRefresh) {
    const cached = readWordsCache(cacheKey);
    if (cached?.isFresh) {
      return dueOnly ? cached.words.filter((w) => isWordDue(w)) : cached.words;
    }
  }

  let fetchPromise = inflightRequests.get(cacheKey);
  if (!fetchPromise) {
    fetchPromise = postGas(
      {
        action: 'GET_WORDS',
        lang,
        dueOnly: false,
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

  const allWords = await fetchPromise;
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
  lang = getCurrentLang(),
}) {
  const baseUrl = requireApiUrl();
  const cleanedWord = cleanWordText(word);
  if (!cleanedWord) {
    const isEn = getUiLang() === 'en';
    throw new Error(isEn ? 'Word cannot be empty.' : 'Từ vựng không được để trống.');
  }

  const json = await postGas(
    {
      action: 'ADD_WORD',
      lang,
      word: cleanedWord,
      meaning: String(meaning || '').trim(),
      context: String(context || '').trim(),
      sourceUrl: String(sourceUrl || '').trim(),
      phonetic: String(phonetic || '').trim(),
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
 * Sync SM-2 review result to Google Sheets.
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
}) {
  const baseUrl = requireApiUrl();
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
      },
      baseUrl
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
 * Edit an existing word's text, meaning, context, or sourceUrl.
 */
export async function editWord({
  id,
  word,
  meaning,
  context,
  sourceUrl,
  phonetic,
  lang = getCurrentLang(),
}) {
  const baseUrl = requireApiUrl();
  const cleanedWord = word !== undefined ? cleanWordText(word) : undefined;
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
export async function deleteWord({ id, lang = getCurrentLang() }) {
  const baseUrl = requireApiUrl();
  const json = await postGas(
    {
      action: 'DELETE_WORD',
      lang,
      id,
    },
    baseUrl
  );
  const deletedId = json.deletedId || id;
  const cacheKey = buildCacheKey(baseUrl, lang);
  mutateWordsCache(cacheKey, (words) => words.filter((item) => item.id !== deletedId));
  return deletedId;
}
