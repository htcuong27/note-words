/**
 * Bridge for bidirectional sync between the NoteWords Web App and Chrome Extension
 * via `window.postMessage` (handled by `extension/src/content/webBridge.js`).
 *
 * Safe no-op when the extension is not installed.
 */

const WEB_SOURCE = 'notewords-web';
const EXT_SOURCE = 'notewords-extension';

function postToExtension(type, payload = {}) {
  if (typeof window === 'undefined' || !window.postMessage) return;
  try {
    window.postMessage(
      {
        source: WEB_SOURCE,
        type,
        ...payload,
      },
      window.location.origin
    );
  } catch {
    // Ignore cross-origin or restricted window errors
  }
}

/**
 * Notify the extension that the Web App UI language changed.
 */
export function notifyExtensionUiLang(uiLang, updatedAt = Date.now()) {
  const normalized = uiLang === 'en' ? 'en' : 'vi';
  postToExtension('SYNC_UI_LANG', {
    uiLang: normalized,
    updatedAt: Number(updatedAt) || Date.now(),
  });
}

/**
 * Ask the extension for its current UI language state on Web App startup.
 */
export function requestExtensionUiLang() {
  postToExtension('REQUEST_UI_LANG');
}

/**
 * Notify the extension that review progress / due words have updated so it can
 * refresh its cached due list and toolbar badge immediately.
 */
export function notifyExtensionReviewUpdated({
  gasUrl,
  sheetLang,
  userEmail = '',
  dueWords = null,
  forceRefresh = false,
} = {}) {
  postToExtension('SYNC_REVIEW_RESULT', {
    payload: {
      gasUrl: String(gasUrl || '').trim(),
      sheetLang: String(sheetLang || '').trim(),
      userEmail: String(userEmail || '').trim().toLowerCase(),
      dueWords: Array.isArray(dueWords) ? dueWords : null,
      forceRefresh: Boolean(forceRefresh),
    },
  });
}

/**
 * Subscribe to UI language sync messages coming from the Chrome Extension.
 * Returns an unsubscribe function.
 */
export function subscribeExtensionUiLang({ onState, onChanged } = {}) {
  if (typeof window === 'undefined') return () => {};

  const handleMessage = (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== EXT_SOURCE) return;

    if (data.type === 'EXT_UI_LANG_STATE' && typeof onState === 'function') {
      onState({
        uiLang: data.uiLang === 'en' ? 'en' : 'vi',
        updatedAt: Number(data.updatedAt) || 0,
        hasStoredValue: Boolean(data.hasStoredValue),
      });
    } else if (
      data.type === 'EXT_UI_LANG_CHANGED' &&
      typeof onChanged === 'function'
    ) {
      onChanged({
        uiLang: data.uiLang === 'en' ? 'en' : 'vi',
        updatedAt: Number(data.updatedAt) || Date.now(),
      });
    }
  };

  window.addEventListener('message', handleMessage);
  return () => window.removeEventListener('message', handleMessage);
}

/**
 * Subscribe to review updates pushed from the Chrome Extension popup (`EXT_REVIEW_UPDATED`).
 * Normalizes both flat payloads (`{ id, word: "ephemeral", repetition, interval, ... }`)
 * and nested payloads (`{ id, patch | sm2 | word: { ... } }`) into `{ id, patch, sheetLang, ... }`.
 * Returns an unsubscribe function.
 */
export function subscribeExtensionReviewUpdated(onReviewUpdated) {
  if (typeof window === 'undefined' || typeof onReviewUpdated !== 'function') {
    return () => {};
  }

  const handleMessage = (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== EXT_SOURCE) return;
    if (data.type !== 'EXT_REVIEW_UPDATED') return;

    const payload =
      data.payload && typeof data.payload === 'object' ? data.payload : data;
    const wordObj =
      payload?.word && typeof payload.word === 'object' ? payload.word : null;
    const id = String(payload?.id || wordObj?.id || '').trim();
    if (!id) return;

    const sm2Source = payload?.patch || payload?.sm2 || wordObj || payload;
    const patch = {};
    if (sm2Source && typeof sm2Source === 'object') {
      if (sm2Source.repetition !== undefined) patch.repetition = sm2Source.repetition;
      if (sm2Source.interval !== undefined) patch.interval = sm2Source.interval;
      if (sm2Source.easeFactor !== undefined) patch.easeFactor = sm2Source.easeFactor;
      if (sm2Source.nextReviewDate !== undefined) {
        patch.nextReviewDate = sm2Source.nextReviewDate;
      }
      if (sm2Source.lastReviewedAt !== undefined) {
        patch.lastReviewedAt = sm2Source.lastReviewedAt;
      }
    }

    if (Object.keys(patch).length === 0) return;

    onReviewUpdated({
      ...payload,
      id,
      patch,
      sheetLang: String(payload?.sheetLang || payload?.lang || '').trim(),
    });
  };

  window.addEventListener('message', handleMessage);
  return () => window.removeEventListener('message', handleMessage);
}
