/**
 * NoteWords Content Script (Manifest V3)
 *
 * - Listens to text selection (`mouseup`) on web pages.
 * - Respects per-site denylist (`DISABLED_DOMAINS`) and temporary pause (`PAUSED_UNTIL`).
 * - Responds to Context Menu & Keyboard Shortcut (`SAVE_CURRENT_SELECTION`) even when toolbar is paused.
 * - Renders an isolated Floating Save Button & Toast inside a Shadow DOM root
 *   so host page CSS never conflicts with extension UI.
 * - Supports Vietnamese (`vi`) and English (`en`) UI language from `chrome.storage.sync`.
 */
import { getContentCopy } from './i18n';
import { isContentSpeechSupported, speakSelectedWord } from './speech';
import {
  MAX_WORD_LENGTH,
  cleanSelectedWord,
  extractContext,
  extractPhraseContextFromRange,
  getWordAtPoint,
  isEditableTarget,
} from './contextExtractor';
import { createShadowUi } from './shadowUi';
import { createWebBridge } from './webBridge';
import { createWebHighlighter } from './webHighlighter';
import { createArticleScanner } from './articleScanner';
import { createYouTubeBridge, isYouTubeWatchPage } from './youtubeBridge';
import { calculateSM2, formatIntervalLabel } from './sm2';

function normalizeHostname(rawUrlOrHost) {
  const trimmed = String(rawUrlOrHost || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = trimmed.includes('://')
      ? new URL(trimmed)
      : new URL(`https://${trimmed}`);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    return String(parsed.hostname || '').trim().toLowerCase();
  } catch {
    return '';
  }
}

(function initNoteWordsContentScript() {
  if (window.__NOTEWORDS_CONTENT_LOADED__) return;
  window.__NOTEWORDS_CONTENT_LOADED__ = true;

  const currentHostname = normalizeHostname(window.location.href);

  let currentPayload = null;
  let isSaving = false;
  let uiLang = 'vi';
  let disabledDomains = new Set();
  let pausedUntil = 0;
  let webHighlightEnabled = false;
  let webHighlightScope = 'due_only';
  let selectionTimer = null;
  let toolbarScrollAnchor = null;
  let battleActive = false;
  let battlePaused = false;
  let battleCandidate = null; // { word, range, rect, context }
  const SCROLL_HIDE_THRESHOLD_PX = 24;

  const t = () => getContentCopy(uiLang);
  const webBridge = createWebBridge();

  const isBattleLive = () => battleActive && !battlePaused;

  function safeSendMessage(msg) {
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        chrome.runtime.sendMessage(msg).catch(() => {});
      }
    } catch {
      // Ignore invalidated extension context errors
    }
  }

  const articleScanner = createArticleScanner({
    onIndexReady: (index) => {
      if (!isBattleLive()) return;
      safeSendMessage({
        type: 'BATTLE_STORE_PAGE_INDEX',
        index,
      });
    },
  });

  const youtubeBridge = createYouTubeBridge({
    isActiveAndUnpaused: () => isBattleLive(),
    sendMessage: safeSendMessage,
  });

  function applyBattleState(nextActive, nextPaused) {
    battleActive = Boolean(nextActive);
    battlePaused = Boolean(nextPaused);

    if (isBattleLive()) {
      if (ui.isVisible() && !isSaving) hideButton();
      if (isYouTubeWatchPage()) {
        articleScanner.cancel();
        youtubeBridge.start();
      } else {
        youtubeBridge.cancel();
        articleScanner.start();
      }
    } else {
      battleCandidate = null;
      ui.hideBattleChip();
      articleScanner.cancel();
      youtubeBridge.cancel();
      if (!battleActive) {
        articleScanner.clearCapturedMarks();
      }
    }
  }

  function triggerBattleCapture(candidate) {
    if (!candidate?.word) return;
    ui.hideBattleChip();
    battleCandidate = null;

    if (candidate.rect) {
      ui.playFlyToPanel(candidate.rect, candidate.word);
    }
    if (candidate.range && !isYouTubeWatchPage()) {
      articleScanner.markCapturedRange(candidate.word, candidate.range);
    }

    const captureId = `cap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    safeSendMessage({
      type: 'BATTLE_CAPTURE_WORD',
      payload: {
        captureId,
        word: candidate.word,
        context: candidate.context || candidate.word,
        sourceUrl: window.location.href,
        sourceType: isYouTubeWatchPage() ? 'video' : 'article',
        pageTitle: String(document.title || '').slice(0, 140),
      },
    });
  }

  let lookupSeq = 0;

  const ui = createShadowUi({
    getCopy: t,
    isSpeechSupported: isContentSpeechSupported,
    onSpeak: () => {
      if (currentPayload?.word) {
        speakSelectedWord(currentPayload.word);
      }
    },
    onLookup: () => {
      handleLookupClick();
    },
    onSave: () => {
      handleSaveClick();
    },
    onBattleCapture: () => {
      if (battleCandidate) {
        triggerBattleCapture(battleCandidate);
      }
    },
  });

  async function handleLookupClick() {
    if (!currentPayload?.word) return;
    const word = currentPayload.word;
    const seq = ++lookupSeq;
    ui.showLookupLoading(word);
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'LOOKUP_WORD',
        payload: { word },
      });
      if (seq !== lookupSeq) return;
      if (response?.ok && response.data) {
        ui.showLookupResult(response.data);
      } else {
        ui.showLookupResult({ word, meaning: '', phonetic: '', partOfSpeech: '' });
      }
    } catch {
      if (seq !== lookupSeq) return;
      ui.showLookupResult({ word, meaning: '', phonetic: '', partOfSpeech: '' });
    }
  }

  function isToolbarSuppressed() {
    if (pausedUntil > Date.now()) return true;
    if (currentHostname && disabledDomains.has(currentHostname)) return true;
    return false;
  }

  async function handleRecallRate(wordItem, quality) {
    const copy = t();
    const sm2 = calculateSM2(wordItem, quality);
    const intervalLabel = formatIntervalLabel(sm2.interval, uiLang);
    highlighter.removeWord(wordItem);

    try {
      const response = await chrome.runtime.sendMessage({
        type: 'REVIEW_WORD',
        payload: {
          id: wordItem.id,
          word: wordItem.word,
          repetition: sm2.repetition,
          interval: sm2.interval,
          easeFactor: sm2.easeFactor,
          nextReviewDate: sm2.nextReviewDate,
          lastReviewedAt: sm2.lastReviewedAt,
          quality,
        },
      });
      if (response?.queued) {
        ui.showToast(copy.recallQueued(wordItem.word), 'warning');
      } else if (response?.ok) {
        ui.showToast(copy.recallRated(wordItem.word, intervalLabel), 'success');
      } else if (response?.error) {
        ui.showToast(response.error, 'error');
      }
    } catch (err) {
      ui.showToast(copy.connErr(err?.message || 'Unknown'), 'error');
    }
  }

  const highlighter = createWebHighlighter({
    isSuppressed: isToolbarSuppressed,
    onSelectWord: (wordItem, rect, kind) => {
      if (isToolbarSuppressed() || isSaving) return;
      ui.showRecallPopover({
        wordItem,
        rect,
        kind,
        uiLang,
        onSpeakWord: (w) => speakSelectedWord(w),
        onRateWord: handleRecallRate,
      });
    },
  });

  async function syncHighlightWords() {
    try {
      const isAllScope = webHighlightScope === 'all';
      const cacheKey = isAllScope ? 'CACHED_ALL_WORDS' : 'CACHED_DUE_WORDS';
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        const local = await chrome.storage.local.get([cacheKey, 'WEB_HL_REVIEWED_TODAY_V1']);
        if (local.WEB_HL_REVIEWED_TODAY_V1) {
          highlighter.syncDismissedToday(local.WEB_HL_REVIEWED_TODAY_V1);
        }
        const cached = Array.isArray(local[cacheKey]) ? local[cacheKey] : [];
        if (cached.length > 0) {
          highlighter.updateWords(cached);
          return;
        }
      }
      if (webHighlightEnabled && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        const res = await chrome.runtime.sendMessage({
          type: 'GET_HIGHLIGHT_WORDS',
          scope: webHighlightScope,
        });
        if (res?.ok && Array.isArray(res.words)) {
          highlighter.updateWords(res.words);
        }
      }
    } catch {
      // Ignore storage/runtime errors on restricted pages
    }
  }

  function hideButton() {
    if (selectionTimer !== null) {
      clearTimeout(selectionTimer);
      selectionTimer = null;
    }
    ui.hideToolbar();
    currentPayload = null;
    toolbarScrollAnchor = null;
    isSaving = false;
  }

  function scheduleSelectionCheck(delayMs = 10) {
    if (isToolbarSuppressed()) {
      if (ui.isVisible() && !isSaving) hideButton();
      return;
    }

    if (selectionTimer !== null) {
      clearTimeout(selectionTimer);
      selectionTimer = null;
    }

    const preSelection = window.getSelection();
    if (!preSelection || preSelection.isCollapsed || preSelection.rangeCount === 0) {
      if (ui.isVisible() && !isSaving) {
        hideButton();
      }
      return;
    }

    selectionTimer = setTimeout(() => {
      selectionTimer = null;
      if (isSaving || isToolbarSuppressed()) return;
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
        hideButton();
        return;
      }

      const word = cleanSelectedWord(selection.toString());
      if (!word || word.length > MAX_WORD_LENGTH || !/[a-zA-Z]/.test(word)) {
        hideButton();
        return;
      }

      const range = selection.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        hideButton();
        return;
      }

      // Omit `lang` so background.js uses the active `NOTE_WORD_LANG` from chrome.storage.sync
      currentPayload = {
        word,
        context: extractContext(selection, word),
        sourceUrl: window.location.href,
      };

      toolbarScrollAnchor = {
        x: window.scrollX,
        y: window.scrollY,
        target: null,
        targetTop: 0,
        targetLeft: 0,
      };
      if (isBattleLive() && !isYouTubeWatchPage()) {
        battleCandidate = {
          word,
          range: range.cloneRange(),
          rect,
          context: extractPhraseContextFromRange(range, word),
        };
        ui.showBattleChip(rect, word);
        return;
      }
      ui.positionToolbar(rect);
    }, delayMs);
  }

  function applyDisabledDomains(list) {
    const next = new Set();
    if (Array.isArray(list)) {
      for (const item of list) {
        const host = normalizeHostname(item);
        if (host) next.add(host);
      }
    }
    disabledDomains = next;
  }

  async function syncSettings() {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage?.sync) {
        const stored = await chrome.storage.sync.get([
          'UI_LANG',
          'DISABLED_DOMAINS',
          'PAUSED_UNTIL',
          'WEB_HIGHLIGHT_ENABLED',
          'WEB_HIGHLIGHT_SCOPE',
        ]);
        uiLang = stored.UI_LANG === 'en' ? 'en' : 'vi';
        applyDisabledDomains(stored.DISABLED_DOMAINS);
        pausedUntil = Number(stored.PAUSED_UNTIL) || 0;
        webHighlightEnabled = Boolean(stored.WEB_HIGHLIGHT_ENABLED);
        webHighlightScope =
          stored.WEB_HIGHLIGHT_SCOPE === 'all' ? 'all' : 'due_only';
        ui.updateLabels(isSaving);
        if (isToolbarSuppressed()) {
          if (ui.isVisible() && !isSaving) hideButton();
          if (ui.isRecallVisible()) ui.hideRecallPopover();
        }
        highlighter.updateConfig({
          enabled: webHighlightEnabled,
          scope: webHighlightScope,
        });
        if (webHighlightEnabled) {
          await syncHighlightWords();
        }
      }
    } catch {
      // Ignore storage access errors on restricted pages
    }
  }

  syncSettings();

  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    chrome.runtime
      .sendMessage({ type: 'BATTLE_GET_STATE' })
      .then((res) => {
        if (res?.ok) {
          applyBattleState(res.active, res.paused);
        }
      })
      .catch(() => {});
  }

  if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'local') {
        if (changes.WEB_HL_REVIEWED_TODAY_V1) {
          highlighter.syncDismissedToday(changes.WEB_HL_REVIEWED_TODAY_V1.newValue);
        }
        if (changes.CACHED_DUE_WORDS && webHighlightScope !== 'all') {
          const nextWords = Array.isArray(changes.CACHED_DUE_WORDS.newValue)
            ? changes.CACHED_DUE_WORDS.newValue
            : [];
          highlighter.updateWords(nextWords);
          return;
        }
        if (changes.CACHED_ALL_WORDS && webHighlightScope === 'all') {
          const nextWords = Array.isArray(changes.CACHED_ALL_WORDS.newValue)
            ? changes.CACHED_ALL_WORDS.newValue
            : [];
          highlighter.updateWords(nextWords);
          return;
        }
      }

      if (areaName !== 'sync') return;

      if (changes.UI_LANG) {
        uiLang = changes.UI_LANG.newValue === 'en' ? 'en' : 'vi';
        ui.updateLabels(isSaving);
        webBridge.notifyUiLangChanged(
          uiLang,
          changes.UI_LANG_UPDATED_AT?.newValue || Date.now()
        );
      }

      if (changes.DISABLED_DOMAINS) {
        applyDisabledDomains(changes.DISABLED_DOMAINS.newValue);
        if (isToolbarSuppressed()) {
          if (ui.isVisible() && !isSaving) hideButton();
          if (ui.isRecallVisible()) ui.hideRecallPopover();
        }
        highlighter.refresh();
      }

      if (changes.PAUSED_UNTIL) {
        pausedUntil = Number(changes.PAUSED_UNTIL.newValue) || 0;
        if (isToolbarSuppressed()) {
          if (ui.isVisible() && !isSaving) hideButton();
          if (ui.isRecallVisible()) ui.hideRecallPopover();
        }
        highlighter.refresh();
      }

      if (changes.WEB_HIGHLIGHT_ENABLED || changes.WEB_HIGHLIGHT_SCOPE) {
        if (changes.WEB_HIGHLIGHT_ENABLED) {
          webHighlightEnabled = Boolean(changes.WEB_HIGHLIGHT_ENABLED.newValue);
        }
        if (changes.WEB_HIGHLIGHT_SCOPE) {
          webHighlightScope =
            changes.WEB_HIGHLIGHT_SCOPE.newValue === 'all' ? 'all' : 'due_only';
        }
        highlighter.updateConfig({
          enabled: webHighlightEnabled,
          scope: webHighlightScope,
        });
        if (webHighlightEnabled) {
          syncHighlightWords();
        } else if (ui.isRecallVisible()) {
          ui.hideRecallPopover();
        }
      }
    });
  }

  async function sendSavePayload(payloadToSend, { showToolbarSpinner = true } = {}) {
    if (!payloadToSend || isSaving) return;

    isSaving = true;
    const copy = t();

    if (showToolbarSpinner && ui.isVisible()) {
      ui.setSavingState();
    }

    try {
      const response = await chrome.runtime.sendMessage({
        type: 'SAVE_WORD',
        payload: payloadToSend,
      });

      hideButton();

      if (!response) {
        ui.showToast(copy.noResp, 'error');
        return;
      }

      if (response.ok) {
        if (response.queued) {
          const queuedWord = String(
            response.data?.word || payloadToSend.word
          ).trim();
          ui.showToast(copy.queuedOffline(queuedWord), 'warning');
        } else if (response.duplicate) {
          const matchedWord = String(
            response.data?.word || payloadToSend.word
          ).trim();
          ui.showToast(copy.duplicate(matchedWord), 'warning');
        } else {
          const savedWord = String(
            response.data?.word || payloadToSend.word
          ).trim();
          const phonetic = response.data?.phonetic
            ? ` ${response.data.phonetic}`
            : '';
          const meaning = response.data?.meaning
            ? ` → ${response.data.meaning}`
            : '';
          ui.showToast(copy.saved(savedWord, `${phonetic}${meaning}`), 'success');
        }
      } else if (response.duplicate) {
        ui.showToast(copy.duplicate(payloadToSend.word), 'warning');
      } else if (response.code === 'MISSING_URL') {
        ui.showToast(copy.missingUrl, 'warning');
      } else if (response.code === 'UNAUTHORIZED') {
        ui.showToast(copy.unauthorized, 'warning');
      } else {
        ui.showToast(response.error || copy.saveFailed, 'error');
      }
    } catch (err) {
      hideButton();
      ui.showToast(copy.connErr(err?.message || 'Unknown'), 'error');
    }
  }

  async function handleSaveClick() {
    if (!currentPayload || isSaving) return;
    await sendSavePayload({ ...currentPayload }, { showToolbarSpinner: true });
  }

  // Handle Context Menu, Keyboard Shortcut (`Alt+S`), and Battle Mode messages
  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message?.type) return false;

      if (message.type === 'BATTLE_STATE_SYNC') {
        applyBattleState(message.active, message.paused);
        sendResponse({ ok: true });
        return false;
      }

      if (message.type === 'BATTLE_RESCAN_PAGE') {
        if (message.forceActivate) {
          battleActive = true;
          battlePaused = Boolean(message.paused);
        }
        if (battlePaused) {
          sendResponse({ ok: false, reason: 'PAUSED' });
          return false;
        }
        if (isYouTubeWatchPage()) {
          youtubeBridge.start({ force: true });
          sendResponse({ ok: true, mode: 'video', started: true });
          return false;
        }
        articleScanner.start({ force: true });
        sendResponse({ ok: true, mode: 'article', started: true });
        return false;
      }

      if (message.type === 'BATTLE_SCROLL_TO_TERM') {
        const rect = articleScanner.scrollToTerm(message.paragraphIdx, message.term);
        if (rect) {
          setTimeout(() => {
            const freshRect = articleScanner.scrollToTerm(message.paragraphIdx, message.term);
            if (freshRect) ui.showBattleCapturedPulse(freshRect);
          }, 320);
        }
        sendResponse({ ok: Boolean(rect) });
        return false;
      }

      if (message.type === 'BATTLE_UNMARK_WORD') {
        articleScanner.unmarkWord(message.word);
        sendResponse({ ok: true });
        return false;
      }

      if (message.type === 'BATTLE_YT_GET_SNAPSHOT') {
        sendResponse({ ok: true, snapshot: youtubeBridge.getSnapshot() });
        return false;
      }

      if (message.type === 'BATTLE_YT_START_NOW') {
        if (!battlePaused) {
          battleActive = true;
        }
        if (isBattleLive() && isYouTubeWatchPage()) {
          youtubeBridge.start();
        }
        sendResponse({ ok: true, snapshot: youtubeBridge.getSnapshot() });
        return false;
      }

      if (message.type === 'BATTLE_YT_CONTROL') {
        sendResponse(youtubeBridge.handleControl(message));
        return false;
      }

      if (message.type !== 'SAVE_CURRENT_SELECTION') {
        return false;
      }

      const selection = window.getSelection();
      const liveText =
        selection && !selection.isCollapsed && selection.rangeCount > 0
          ? cleanSelectedWord(selection.toString())
          : '';
      const fallbackText = cleanSelectedWord(message.selectionText || '');
      const word = liveText || fallbackText;

      if (!word || word.length > MAX_WORD_LENGTH || !/[a-zA-Z]/.test(word)) {
        ui.showToast(t().noSelection, 'warning');
        sendResponse({ handled: true, empty: true });
        return false;
      }

      const context = liveText ? extractContext(selection, word) : word;
      sendSavePayload(
        {
          word,
          context,
          sourceUrl: window.location.href,
        },
        { showToolbarSpinner: false }
      );
      sendResponse({ handled: true });
      return false;
    });
  }

  document.addEventListener(
    'mouseup',
    (event) => {
      if (ui.isHostEvent(event.target)) return;
      if (isEditableTarget(event.target)) {
        hideButton();
        ui.hideBattleChip();
        battleCandidate = null;
        return;
      }

      if (isBattleLive() && !isYouTubeWatchPage()) {
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
          scheduleSelectionCheck(10);
          return;
        }
        const hit = getWordAtPoint(event.clientX, event.clientY);
        if (hit) {
          const context = extractPhraseContextFromRange(hit.range, hit.word);
          const candidate = {
            word: hit.word,
            range: hit.range,
            rect: hit.rect,
            context,
          };
          if (event.altKey) {
            triggerBattleCapture(candidate);
          } else {
            battleCandidate = candidate;
            ui.showBattleChip(hit.rect, hit.word);
          }
          return;
        }
        battleCandidate = null;
        ui.hideBattleChip();
        return;
      }

      scheduleSelectionCheck(10);
    },
    { passive: true }
  );

  document.addEventListener(
    'mousedown',
    (event) => {
      if (ui.isHostEvent(event.target)) return;
      if (ui.isVisible() && !isSaving) {
        hideButton();
      }
      if (ui.isBattleChipVisible()) {
        ui.hideBattleChip();
        battleCandidate = null;
      }
      if (ui.isRecallVisible()) {
        ui.hideRecallPopover();
      }
    },
    { passive: true }
  );

  window.addEventListener(
    'scroll',
    (event) => {
      if (ui.isBattleChipVisible()) {
        ui.hideBattleChip();
        battleCandidate = null;
      }
      if (!ui.isVisible() || isSaving) return;

      const target = event.target;
      if (
        target === document ||
        target === window ||
        target === document.documentElement ||
        target === document.body
      ) {
        const dx = Math.abs(window.scrollX - (toolbarScrollAnchor?.x ?? window.scrollX));
        const dy = Math.abs(window.scrollY - (toolbarScrollAnchor?.y ?? window.scrollY));
        if (dx > SCROLL_HIDE_THRESHOLD_PX || dy > SCROLL_HIDE_THRESHOLD_PX) {
          hideButton();
        }
        return;
      }

      if (target instanceof Element) {
        if (!toolbarScrollAnchor || toolbarScrollAnchor.target !== target) {
          toolbarScrollAnchor = {
            ...(toolbarScrollAnchor || { x: window.scrollX, y: window.scrollY }),
            target,
            targetTop: target.scrollTop,
            targetLeft: target.scrollLeft,
          };
          return;
        }
        const dx = Math.abs(target.scrollLeft - toolbarScrollAnchor.targetLeft);
        const dy = Math.abs(target.scrollTop - toolbarScrollAnchor.targetTop);
        if (dx > SCROLL_HIDE_THRESHOLD_PX || dy > SCROLL_HIDE_THRESHOLD_PX) {
          hideButton();
        }
      }
    },
    { capture: true, passive: true }
  );

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (ui.isVisible() && !isSaving) hideButton();
      if (ui.isBattleChipVisible()) {
        ui.hideBattleChip();
        battleCandidate = null;
      }
      if (ui.isRecallVisible()) ui.hideRecallPopover();
    }
  });

  function cancelPageBattleWork(reason) {
    articleScanner.cancel();
    youtubeBridge.cancel();
    ui.hideBattleChip();
    battleCandidate = null;
    if (battleActive) {
      safeSendMessage({ type: 'BATTLE_CANCEL_TAB_WORK', reason });
    }
  }

  window.addEventListener('pagehide', () => cancelPageBattleWork('pagehide'));
  window.addEventListener('beforeunload', () => cancelPageBattleWork('beforeunload'));
  window.addEventListener('popstate', () => {
    cancelPageBattleWork('popstate');
    if (isBattleLive() && !isYouTubeWatchPage()) {
      articleScanner.start({ force: true });
    }
  });
  window.addEventListener('hashchange', () => {
    if (isBattleLive() && !isYouTubeWatchPage()) {
      articleScanner.cancel();
      articleScanner.start({ force: true });
    }
  });

  document.addEventListener(
    'keyup',
    (event) => {
      if (ui.isHostEvent(event.target)) return;
      if (isEditableTarget(event.target)) return;
      const isSelectionKey =
        event.shiftKey &&
        (event.key === 'ArrowLeft' ||
          event.key === 'ArrowRight' ||
          event.key === 'ArrowUp' ||
          event.key === 'ArrowDown' ||
          event.key === 'Home' ||
          event.key === 'End');
      if (isSelectionKey || event.key === 'Shift') {
        scheduleSelectionCheck(30);
      }
    },
    { passive: true }
  );
})();
