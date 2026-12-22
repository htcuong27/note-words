import {
  DEFAULT_SHEET_LANG,
  getTodayDateString,
  normalizeGasUrl,
  normalizeHostname,
} from '../utils/common';

export {
  DEFAULT_SHEET_LANG,
  getTodayDateString,
  normalizeGasUrl,
  normalizeHostname,
};

export const WEB_APP_URL = 'https://note-word.pages.dev';
export const CACHE_TTL_MS = 15 * 60 * 1000;

export async function loadSyncSettings() {
  if (typeof chrome !== 'undefined' && chrome.storage?.sync) {
    return await chrome.storage.sync.get([
      'GAS_WEB_APP_URL',
      'NOTE_WORD_LANG',
      'UI_LANG',
      'UI_LANG_UPDATED_AT',
      'DISABLED_DOMAINS',
      'PAUSED_UNTIL',
      'WEB_HIGHLIGHT_ENABLED',
      'WEB_HIGHLIGHT_SCOPE',
      'SYNC_BACKEND',
    ]);
  }
  let disabledDomains = [];
  try {
    const raw = localStorage.getItem('DISABLED_DOMAINS');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) disabledDomains = parsed;
    }
  } catch {
    disabledDomains = [];
  }
  return {
    GAS_WEB_APP_URL: localStorage.getItem('GAS_WEB_APP_URL') || '',
    NOTE_WORD_LANG: DEFAULT_SHEET_LANG,
    UI_LANG: localStorage.getItem('UI_LANG') || 'vi',
    UI_LANG_UPDATED_AT: Number(localStorage.getItem('UI_LANG_UPDATED_AT')) || 0,
    DISABLED_DOMAINS: disabledDomains,
    PAUSED_UNTIL: Number(localStorage.getItem('PAUSED_UNTIL')) || 0,
    WEB_HIGHLIGHT_ENABLED: localStorage.getItem('WEB_HIGHLIGHT_ENABLED') === 'true',
    WEB_HIGHLIGHT_SCOPE: localStorage.getItem('WEB_HIGHLIGHT_SCOPE') || 'due_only',
    SYNC_BACKEND: localStorage.getItem('SYNC_BACKEND') === 'd1' ? 'd1' : 'gas',
  };
}

export async function saveSyncSettings(values) {
  if (typeof chrome !== 'undefined' && chrome.storage?.sync) {
    await chrome.storage.sync.set(values);
  } else {
    if (values.GAS_WEB_APP_URL !== undefined) {
      localStorage.setItem('GAS_WEB_APP_URL', values.GAS_WEB_APP_URL);
    }
    if (values.NOTE_WORD_LANG !== undefined) {
      localStorage.setItem('NOTE_WORD_LANG', values.NOTE_WORD_LANG);
    }
    if (values.UI_LANG !== undefined) {
      localStorage.setItem('UI_LANG', values.UI_LANG);
    }
    if (values.UI_LANG_UPDATED_AT !== undefined) {
      localStorage.setItem(
        'UI_LANG_UPDATED_AT',
        String(values.UI_LANG_UPDATED_AT)
      );
    }
    if (values.DISABLED_DOMAINS !== undefined) {
      localStorage.setItem(
        'DISABLED_DOMAINS',
        JSON.stringify(values.DISABLED_DOMAINS)
      );
    }
    if (values.PAUSED_UNTIL !== undefined) {
      localStorage.setItem('PAUSED_UNTIL', String(values.PAUSED_UNTIL));
    }
    if (values.WEB_HIGHLIGHT_ENABLED !== undefined) {
      localStorage.setItem(
        'WEB_HIGHLIGHT_ENABLED',
        String(Boolean(values.WEB_HIGHLIGHT_ENABLED))
      );
    }
    if (values.WEB_HIGHLIGHT_SCOPE !== undefined) {
      localStorage.setItem(
        'WEB_HIGHLIGHT_SCOPE',
        String(values.WEB_HIGHLIGHT_SCOPE)
      );
    }
    if (values.SYNC_BACKEND !== undefined) {
      localStorage.setItem(
        'SYNC_BACKEND',
        values.SYNC_BACKEND === 'd1' ? 'd1' : 'gas'
      );
    }
  }
}

export async function loadActiveTabHostname() {
  if (typeof chrome !== 'undefined' && chrome.tabs?.query) {
    try {
      const [tab] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });
      return normalizeHostname(tab?.url || '');
    } catch {
      return '';
    }
  }
  return '';
}

export async function loadPendingSavesCount() {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    const data = await chrome.storage.local.get([
      'PENDING_WORD_SAVES',
      'PENDING_REVIEW_UPDATES',
    ]);
    const saves = Array.isArray(data.PENDING_WORD_SAVES)
      ? data.PENDING_WORD_SAVES.length
      : 0;
    const reviews = Array.isArray(data.PENDING_REVIEW_UPDATES)
      ? data.PENDING_REVIEW_UPDATES.length
      : 0;
    return saves + reviews;
  }
  return 0;
}

export async function submitReviewWord(payload) {
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    try {
      return await chrome.runtime.sendMessage({
        type: 'REVIEW_WORD',
        payload,
      });
    } catch {
      return { ok: false };
    }
  }
  return { ok: true };
}

export async function saveWordFromPopup(payload) {
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    try {
      return await chrome.runtime.sendMessage({
        type: 'SAVE_WORD',
        payload,
      });
    } catch (err) {
      return { ok: false, error: err?.message || 'Connection error' };
    }
  }
  return {
    ok: false,
    error: 'Saving words requires running inside the Chrome Extension.',
  };
}

export async function fetchAvailableLangs() {
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'LIST_LANGS' });
      if (res?.ok && Array.isArray(res.langs) && res.langs.length > 0) {
        return res.langs;
      }
    } catch {
      // Ignore if backend does not support LIST_LANGS yet
    }
  }
  return [];
}

export async function updateBadgeCountOnly(count) {
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    try {
      await chrome.runtime.sendMessage({
        type: 'SYNC_BADGE_COUNT',
        count,
      });
    } catch {
      // Ignore if SW unavailable
    }
  }
}

export async function flushPendingSaves() {
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    try {
      return await chrome.runtime.sendMessage({ type: 'FLUSH_PENDING_SAVES' });
    } catch {
      return { ok: false };
    }
  }
  return { ok: false };
}

export async function loadAuthState() {
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'AUTH_GET_STATE' });
      return res?.session || null;
    } catch {
      return null;
    }
  }
  return null;
}

export async function signInGoogleExtension() {
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    return await chrome.runtime.sendMessage({
      type: 'AUTH_SIGN_IN',
    });
  }
  return {
    ok: false,
    error: 'Google Sign-In requires running inside the Chrome Extension.',
  };
}

export async function signOutGoogleExtension() {
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    return await chrome.runtime.sendMessage({ type: 'AUTH_SIGN_OUT' });
  }
  return { ok: true };
}

export async function saveUserProfileCloud({
  gasUrl = '',
  defaultLang = DEFAULT_SHEET_LANG,
  uiLang = 'vi',
  syncBackend = 'gas',
}) {
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    try {
      return await chrome.runtime.sendMessage({
        type: 'SAVE_USER_PROFILE',
        payload: { gasUrl, defaultLang, uiLang, syncBackend },
      });
    } catch {
      return { ok: false };
    }
  }
  return { ok: false };
}

export async function loadCachedDueWords() {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    const data = await chrome.storage.local.get([
      'CACHED_DUE_WORDS',
      'CACHED_DUE_UPDATED_AT',
      'CACHED_DUE_KEY',
      'CACHED_DUE_DATE',
    ]);
    if (!Array.isArray(data.CACHED_DUE_WORDS)) return null;
    return {
      words: data.CACHED_DUE_WORDS,
      updatedAt: Number(data.CACHED_DUE_UPDATED_AT) || 0,
      key: String(data.CACHED_DUE_KEY || ''),
      date: String(data.CACHED_DUE_DATE || ''),
    };
  }
  try {
    const raw = localStorage.getItem('NOTEWORDS_DEV_DUE_CACHE');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.words)) return null;
    return {
      words: parsed.words,
      updatedAt: Number(parsed.updatedAt) || 0,
      key: String(parsed.key || ''),
      date: String(parsed.date || ''),
    };
  } catch {
    return null;
  }
}

export async function syncExtensionBadge(count, words, cacheKey, todayStr) {
  const updatedAt = Date.now();
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({
      CACHED_DUE_WORDS: words,
      CACHED_DUE_UPDATED_AT: updatedAt,
      CACHED_DUE_KEY: cacheKey,
      CACHED_DUE_DATE: todayStr,
    });
  } else {
    try {
      localStorage.setItem(
        'NOTEWORDS_DEV_DUE_CACHE',
        JSON.stringify({ words, updatedAt, key: cacheKey, date: todayStr })
      );
    } catch {
      // Ignore storage errors
    }
  }
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    try {
      await chrome.runtime.sendMessage({
        type: 'SYNC_BADGE_COUNT',
        count,
      });
    } catch {
      // Ignore if background SW is unavailable in dev mode
    }
  }
  return updatedAt;
}

export async function fetchDueWordsData({
  copy,
  force = false,
}) {
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    const response = await chrome.runtime.sendMessage({
      type: 'REFRESH_DUE_WORDS',
      force,
    });
    if (!response || response.ok === false) {
      if (response?.error === 'HTTP 404') {
        throw new Error(copy.fetch404Hint);
      }
      const err = new Error(response?.error || 'Network error');
      if (response?.code) {
        err.code = response.code;
      }
      throw err;
    }
    return {
      words: Array.isArray(response.words) ? response.words : [],
      updatedAt: response.updatedAt || Date.now(),
    };
  }

  // Dev preview outside Chrome Extension runtime: return local dev cache without unauthenticated GAS GET
  const devCached = await loadCachedDueWords();
  if (devCached && Array.isArray(devCached.words)) {
    return {
      words: devCached.words,
      updatedAt: devCached.updatedAt || Date.now(),
    };
  }
  throw new Error('Extension runtime is required to sync authenticated GAS data.');
}

export async function openWebAppTab() {
  if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
    await chrome.tabs.create({ url: WEB_APP_URL });
  } else {
    window.open(WEB_APP_URL, '_blank', 'noopener,noreferrer');
  }
}
