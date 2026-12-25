import { useCallback, useEffect, useRef, useState } from 'react';
import { isSpeechSupported, speakWord, stopSpeaking } from '../utils/speech';
import { calculateSM2, formatIntervalLabel } from '../utils/sm2';
import { getPopupTranslations } from './i18n';
import { getGasUrlValidationMessage } from './gasUrl';
import {
  CACHE_TTL_MS,
  DEFAULT_SHEET_LANG,
  fetchAvailableLangs,
  fetchDueWordsData,
  flushPendingSaves,
  getTodayDateString,
  loadActiveTabHostname,
  loadAuthState,
  loadCachedDueWords,
  loadPendingSavesCount,
  loadSyncSettings,
  normalizeGasUrl,
  normalizeHostname,
  openWebAppTab,
  saveSyncSettings,
  saveUserProfileCloud,
  saveWordFromPopup,
  signInGoogleExtension,
  signOutGoogleExtension,
  submitReviewWord,
  updateBadgeCountOnly,
} from './storage';
import PopupHeader from './components/PopupHeader';
import DueWordsView from './components/DueWordsView';
import SettingsView from './components/SettingsView';

const PAUSE_DURATION_MS = 60 * 60 * 1000;
const UNDO_WINDOW_MS = 3500;

export default function Popup() {
  const [view, setView] = useState('words'); // 'words' | 'settings'
  const [uiLang, setUiLang] = useState('vi');
  const [gasUrl, setGasUrl] = useState('');
  const [syncBackend, setSyncBackend] = useState('gas');
  const [authSession, setAuthSession] = useState(null);
  const [signingIn, setSigningIn] = useState(false);
  const [sheetLang, setSheetLang] = useState(DEFAULT_SHEET_LANG);

  const [dueWords, setDueWords] = useState([]);
  const [loadingWords, setLoadingWords] = useState(false);
  const [wordsError, setWordsError] = useState('');
  const [lastUpdatedAt, setLastUpdatedAt] = useState(null);
  const [speakingId, setSpeakingId] = useState(null);
  const [showMeanings, setShowMeanings] = useState(true);
  const [revealedIds, setRevealedIds] = useState(() => new Set());

  const [disabledDomains, setDisabledDomains] = useState([]);
  const [pausedUntil, setPausedUntil] = useState(0);
  const [webHighlightEnabled, setWebHighlightEnabled] = useState(false);
  const [webHighlightScope, setWebHighlightScope] = useState('due_only');
  const [currentHostname, setCurrentHostname] = useState('');
  const [currentWindowId, setCurrentWindowId] = useState(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [undoEntry, setUndoEntry] = useState(null);
  const [availableLangs, setAvailableLangs] = useState([]);

  const [gasInvalid, setGasInvalid] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [loaded, setLoaded] = useState(false);

  const uiLangRef = useRef(uiLang);
  uiLangRef.current = uiLang;
  const sheetLangRef = useRef(sheetLang);
  sheetLangRef.current = sheetLang;
  const saveRedirectTimerRef = useRef(null);
  const undoEntryRef = useRef(null);
  const undoTimerRef = useRef(null);
  const inflightReviewPromisesRef = useRef(new Set());
  const pendingRatedIdsRef = useRef(new Set());

  const commitPendingReview = useCallback((entry) => {
    if (!entry) return Promise.resolve();
    const wordId = entry.item.id;
    pendingRatedIdsRef.current.add(wordId);
    const promise = Promise.resolve(
      submitReviewWord({
        lang: entry.sheetLang || sheetLangRef.current || DEFAULT_SHEET_LANG,
        id: wordId,
        word: entry.item.word,
        repetition: entry.sm2.repetition,
        interval: entry.sm2.interval,
        easeFactor: entry.sm2.easeFactor,
        nextReviewDate: entry.sm2.nextReviewDate,
        lastReviewedAt: entry.sm2.lastReviewedAt,
        quality: entry.quality,
      })
    ).finally(() => {
      inflightReviewPromisesRef.current.delete(promise);
      pendingRatedIdsRef.current.delete(wordId);
    });
    inflightReviewPromisesRef.current.add(promise);
    return promise;
  }, []);

  const flushUndoEntry = useCallback(() => {
    if (undoTimerRef.current !== null) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    const pending = undoEntryRef.current;
    if (pending) {
      undoEntryRef.current = null;
      setUndoEntry(null);
      return commitPendingReview(pending);
    }
    return Promise.resolve();
  }, [commitPendingReview]);

  const t = getPopupTranslations(uiLang);
  const speechAvailable = isSpeechSupported();

  useEffect(() => {
    document.documentElement.lang = uiLang;
  }, [uiLang]);

  useEffect(() => {
    const onPageHide = () => {
      flushUndoEntry();
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      flushUndoEntry();
      stopSpeaking();
      if (saveRedirectTimerRef.current !== null) {
        clearTimeout(saveRedirectTimerRef.current);
      }
    };
  }, [flushUndoEntry]);

  const fetchDueWords = useCallback(
    async (
      targetGasUrl,
      targetSheetLang = DEFAULT_SHEET_LANG,
      langKey,
      { force = false, backend } = {}
    ) => {
      const effectiveLang = langKey || uiLangRef.current || 'vi';
      const copy = getPopupTranslations(effectiveLang);
      const effectiveBackend = backend || syncBackend;
      const cleanUrl = normalizeGasUrl(targetGasUrl);

      if (effectiveBackend !== 'd1' && !cleanUrl) {
        setDueWords([]);
        setWordsError('');
        setLastUpdatedAt(null);
        return false;
      }

      setLoadingWords(true);
      setWordsError('');

      try {
        const result = await fetchDueWordsData({
          gasUrl: cleanUrl,
          sheetLang: targetSheetLang,
          copy,
          force,
        });
        setDueWords(result.words);
        setLastUpdatedAt(result.updatedAt);
        return true;
      } catch (err) {
        setWordsError(copy.fetchErr(err?.message || 'Network error'));
        return false;
      } finally {
        setLoadingWords(false);
      }
    },
    [syncBackend]
  );

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [stored, cached, session, hostname, pending] = await Promise.all([
          loadSyncSettings(),
          loadCachedDueWords(),
          loadAuthState(),
          loadActiveTabHostname(),
          loadPendingSavesCount(),
        ]);
        if (!active) return;

        const savedUiLang = stored.UI_LANG === 'en' ? 'en' : 'vi';
        const savedGas = normalizeGasUrl(stored.GAS_WEB_APP_URL);
        const savedSyncBackend = stored.SYNC_BACKEND === 'd1' ? 'd1' : 'gas';
        const savedSheet =
          String(stored.NOTE_WORD_LANG || DEFAULT_SHEET_LANG).trim() ||
          DEFAULT_SHEET_LANG;
        const savedDisabled = Array.isArray(stored.DISABLED_DOMAINS)
          ? stored.DISABLED_DOMAINS.map(normalizeHostname).filter(Boolean)
          : [];
        const savedPausedUntil = Number(stored.PAUSED_UNTIL) || 0;
        const savedHlEnabled = Boolean(stored.WEB_HIGHLIGHT_ENABLED);
        const savedHlScope =
          stored.WEB_HIGHLIGHT_SCOPE === 'all' ? 'all' : 'due_only';

        setUiLang(savedUiLang);
        setGasUrl(savedGas);
        setSyncBackend(savedSyncBackend);
        setAuthSession(session);
        setSheetLang(savedSheet);
        setDisabledDomains(savedDisabled);
        setPausedUntil(savedPausedUntil);
        setWebHighlightEnabled(savedHlEnabled);
        setWebHighlightScope(savedHlScope);
        setCurrentHostname(hostname);
        setPendingCount(pending);

        const canSync =
          (savedSyncBackend === 'd1' || Boolean(savedGas)) &&
          Boolean(session?.sessionToken || session?.idToken || session?.profileToken);

        if (canSync) {
          const email = String(session.email || '').trim().toLowerCase();
          const backendKey = savedSyncBackend === 'd1' ? 'd1' : savedGas;
          const expectedKey = `${backendKey}::${email}::${savedSheet}`;
          const todayStr = getTodayDateString();
          const hasMatchingCache =
            cached && cached.key === expectedKey && cached.date === todayStr;

          if (hasMatchingCache) {
            setDueWords(cached.words);
            setLastUpdatedAt(cached.updatedAt || null);
          }

          const isFresh =
            hasMatchingCache &&
            Date.now() - Number(cached.updatedAt || 0) < CACHE_TTL_MS;

          if (!isFresh) {
            fetchDueWords(savedGas, savedSheet, savedUiLang, {
              force: false,
              backend: savedSyncBackend,
            });
          }

          fetchAvailableLangs().then((langs) => {
            if (active && langs.length > 0) setAvailableLangs(langs);
          });
        }
      } catch (err) {
        if (active) {
          setErrorMsg(getPopupTranslations('vi').loadSettingsErr(err.message));
        }
      } finally {
        if (active) setLoaded(true);
      }
    })();

    return () => {
      active = false;
    };
  }, [fetchDueWords]);

  const handleSpeak = useCallback(
    (e, item) => {
      e.stopPropagation();
      speakWord(item.word, sheetLang, {
        onStart: () => setSpeakingId(item.id),
        onEnd: () => setSpeakingId((curr) => (curr === item.id ? null : curr)),
        onError: () =>
          setSpeakingId((curr) => (curr === item.id ? null : curr)),
      });
    },
    [sheetLang]
  );

  useEffect(() => {
    if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) return;

    const handleStorageChange = (changes, areaName) => {
      if (areaName === 'sync') {
        if (changes.UI_LANG) {
          setUiLang(changes.UI_LANG.newValue === 'en' ? 'en' : 'vi');
        }
        if (changes.NOTE_WORD_LANG) {
          const nextSheet =
            String(changes.NOTE_WORD_LANG.newValue || DEFAULT_SHEET_LANG).trim() ||
            DEFAULT_SHEET_LANG;
          setSheetLang(nextSheet);
        }
        if (changes.DISABLED_DOMAINS) {
          const next = Array.isArray(changes.DISABLED_DOMAINS.newValue)
            ? changes.DISABLED_DOMAINS.newValue
                .map(normalizeHostname)
                .filter(Boolean)
            : [];
          setDisabledDomains(next);
        }
        if (changes.PAUSED_UNTIL) {
          setPausedUntil(Number(changes.PAUSED_UNTIL.newValue) || 0);
        }
        if (changes.WEB_HIGHLIGHT_ENABLED) {
          setWebHighlightEnabled(Boolean(changes.WEB_HIGHLIGHT_ENABLED.newValue));
        }
        if (changes.WEB_HIGHLIGHT_SCOPE) {
          setWebHighlightScope(
            changes.WEB_HIGHLIGHT_SCOPE.newValue === 'all' ? 'all' : 'due_only'
          );
        }
        if (changes.SYNC_BACKEND) {
          setSyncBackend(changes.SYNC_BACKEND.newValue === 'd1' ? 'd1' : 'gas');
        }
        if (changes.GAS_WEB_APP_URL) {
          setGasUrl(normalizeGasUrl(changes.GAS_WEB_APP_URL.newValue));
        }
      }
      if (areaName === 'local') {
        if (changes.CACHED_DUE_WORDS) {
          const nextWords = Array.isArray(changes.CACHED_DUE_WORDS.newValue)
            ? changes.CACHED_DUE_WORDS.newValue
            : [];
          const undoId = undoEntryRef.current?.item?.id;
          const filtered = nextWords.filter(
            (w) =>
              w &&
              w.id !== undoId &&
              !pendingRatedIdsRef.current.has(w.id)
          );
          setDueWords(filtered);
          setLastUpdatedAt(
            Number(changes.CACHED_DUE_UPDATED_AT?.newValue) || Date.now()
          );
        }
        if (changes.AUTH_SESSION) {
          setAuthSession(changes.AUTH_SESSION.newValue || null);
        }
        if (changes.PENDING_WORD_SAVES || changes.PENDING_REVIEW_UPDATES) {
          loadPendingSavesCount().then((count) => setPendingCount(count));
        }
      }
    };

    chrome.storage.onChanged.addListener(handleStorageChange);
    return () => chrome.storage.onChanged.removeListener(handleStorageChange);
  }, []);

  const handleChangeUiLang = useCallback(
    async (nextLang) => {
      const normalized = nextLang === 'en' ? 'en' : 'vi';
      setUiLang(normalized);
      await saveSyncSettings({
        UI_LANG: normalized,
        UI_LANG_UPDATED_AT: Date.now(),
      });
      if (
        authSession?.sessionToken ||
        authSession?.idToken ||
        authSession?.profileToken
      ) {
        await saveUserProfileCloud({
          gasUrl: normalizeGasUrl(gasUrl),
          defaultLang: sheetLang,
          uiLang: normalized,
          syncBackend,
        });
      }
    },
    [authSession, gasUrl, sheetLang, syncBackend]
  );

  const handleQuickAddWord = useCallback(
    async ({ word, meaning, context }) => {
      return await saveWordFromPopup({
        lang: sheetLangRef.current || DEFAULT_SHEET_LANG,
        word,
        meaning,
        context,
        sourceUrl: '',
      });
    },
    []
  );

  const handleChangeSheetLang = useCallback((nextLang) => {
    const normalized = String(nextLang || DEFAULT_SHEET_LANG).trim() || DEFAULT_SHEET_LANG;
    setSheetLang(normalized);
    setStatusMsg('');
  }, []);

  const handleChangeSyncBackend = useCallback(
    async (nextBackend) => {
      const normalized = nextBackend === 'd1' ? 'd1' : 'gas';
      setSyncBackend(normalized);
      setGasInvalid(false);
      setErrorMsg('');
      setStatusMsg('');
      await saveSyncSettings({ SYNC_BACKEND: normalized });
      if (
        authSession?.sessionToken ||
        authSession?.idToken ||
        authSession?.profileToken
      ) {
        await saveUserProfileCloud({
          gasUrl: normalizeGasUrl(gasUrl),
          defaultLang: sheetLang,
          uiLang,
          syncBackend: normalized,
        });
      }
    },
    [authSession, gasUrl, sheetLang, uiLang]
  );

  const handleTogglePause = useCallback(async () => {
    const currentlyPaused = pausedUntil > Date.now();
    const nextPausedUntil = currentlyPaused ? 0 : Date.now() + PAUSE_DURATION_MS;
    setPausedUntil(nextPausedUntil);
    await saveSyncSettings({ PAUSED_UNTIL: nextPausedUntil });
  }, [pausedUntil]);

  const handleResumeCapture = useCallback(async () => {
    setPausedUntil(0);
    await saveSyncSettings({ PAUSED_UNTIL: 0 });
  }, []);

  const handleToggleCurrentSite = useCallback(async () => {
    if (!currentHostname) return;
    const exists = disabledDomains.includes(currentHostname);
    const next = exists
      ? disabledDomains.filter((d) => d !== currentHostname)
      : [...disabledDomains, currentHostname];
    setDisabledDomains(next);
    await saveSyncSettings({ DISABLED_DOMAINS: next });
  }, [currentHostname, disabledDomains]);

  const handleRemoveDisabledDomain = useCallback(
    async (host) => {
      const next = disabledDomains.filter((d) => d !== host);
      setDisabledDomains(next);
      await saveSyncSettings({ DISABLED_DOMAINS: next });
    },
    [disabledDomains]
  );

  const handleChangeWebHighlightEnabled = useCallback(async (enabled) => {
    const next = Boolean(enabled);
    setWebHighlightEnabled(next);
    await saveSyncSettings({ WEB_HIGHLIGHT_ENABLED: next });
  }, []);

  const handleChangeWebHighlightScope = useCallback(async (scope) => {
    const next = scope === 'all' ? 'all' : 'due_only';
    setWebHighlightScope(next);
    await saveSyncSettings({ WEB_HIGHLIGHT_SCOPE: next });
  }, []);

  const handleFlushPending = useCallback(async () => {
    setLoadingWords(true);
    try {
      await flushPendingSaves();
      const remaining = await loadPendingSavesCount();
      setPendingCount(remaining);
      if (gasUrl || syncBackend === 'd1') {
        await fetchDueWords(gasUrl, sheetLang, uiLang, {
          force: true,
          backend: syncBackend,
        });
      }
    } finally {
      setLoadingWords(false);
    }
  }, [fetchDueWords, gasUrl, sheetLang, syncBackend, uiLang]);

  const toggleWordReveal = useCallback((id) => {
    setRevealedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const handleRateWord = useCallback(
    (item, quality, { immediate = false } = {}) => {
      // Flush any previous pending undo review immediately
      if (undoTimerRef.current !== null) {
        clearTimeout(undoTimerRef.current);
        undoTimerRef.current = null;
      }
      if (undoEntryRef.current) {
        commitPendingReview(undoEntryRef.current);
        undoEntryRef.current = null;
        setUndoEntry(null);
      }

      const sm2 = calculateSM2(item, quality);
      const intervalLabel = formatIntervalLabel(sm2.interval, uiLangRef.current);

      let removedIndex = 0;
      setDueWords((prev) => {
        const idx = prev.findIndex((w) => w.id === item.id);
        removedIndex = idx >= 0 ? idx : 0;
        const next = prev.filter((w) => w.id !== item.id);
        updateBadgeCountOnly(next.length);
        return next;
      });

      const entry = {
        item,
        index: removedIndex,
        quality,
        sm2,
        intervalLabel,
        sheetLang: sheetLangRef.current,
      };

      // In Mini Drill mode (no Undo banner), commit immediately so closing popup or refreshing cannot lose it
      if (immediate) {
        return commitPendingReview(entry);
      }

      pendingRatedIdsRef.current.add(item.id);
      undoEntryRef.current = entry;
      setUndoEntry(entry);

      undoTimerRef.current = setTimeout(() => {
        undoTimerRef.current = null;
        const current = undoEntryRef.current;
        if (current === entry) {
          undoEntryRef.current = null;
          setUndoEntry(null);
          commitPendingReview(current);
        }
      }, UNDO_WINDOW_MS);
      return Promise.resolve();
    },
    [commitPendingReview]
  );

  const handleUndoReview = useCallback(() => {
    if (undoTimerRef.current !== null) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    const pending = undoEntryRef.current;
    if (!pending) return;
    undoEntryRef.current = null;
    pendingRatedIdsRef.current.delete(pending.item.id);
    setUndoEntry(null);

    setDueWords((prev) => {
      if (prev.some((w) => w.id === pending.item.id)) return prev;
      const next = [...prev];
      const insertAt = Math.max(0, Math.min(pending.index, next.length));
      next.splice(insertAt, 0, pending.item);
      updateBadgeCountOnly(next.length);
      return next;
    });
  }, []);

  const handleSignIn = useCallback(async () => {
    setErrorMsg('');
    setWordsError('');
    setSigningIn(true);
    const copy = getPopupTranslations(uiLangRef.current);
    try {
      const res = await signInGoogleExtension();
      if (!res?.ok) {
        const msg = res?.error || copy.signInFailed;
        setErrorMsg(msg);
        setWordsError(msg);
        return;
      }
      setAuthSession(res.session || null);
      const nextGasUrl = normalizeGasUrl(res.gasUrl || '');
      const nextBackend = res.syncBackend === 'd1' ? 'd1' : 'gas';
      setGasUrl(nextGasUrl);
      setSyncBackend(nextBackend);

      // Reuse the dueSync result already fetched by background AUTH_SIGN_IN to avoid double GAS fetch
      if (res.dueSync?.ok) {
        setDueWords(Array.isArray(res.dueSync.words) ? res.dueSync.words : []);
        setLastUpdatedAt(res.dueSync.updatedAt || Date.now());
      } else if (nextGasUrl || nextBackend === 'd1') {
        await fetchDueWords(nextGasUrl, sheetLang, uiLang, {
          force: true,
          backend: nextBackend,
        });
      }
    } catch (err) {
      const msg = err?.message || copy.signInFailed;
      setErrorMsg(msg);
      setWordsError(msg);
    } finally {
      setSigningIn(false);
    }
  }, [fetchDueWords, sheetLang, uiLang]);

  const handleSignOut = useCallback(async () => {
    await signOutGoogleExtension();
    setAuthSession(null);
    setGasUrl('');
    setDueWords([]);
    setLastUpdatedAt(null);
    setWordsError('');
    setView('words');
  }, []);

  const handleSaveSettings = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setStatusMsg('');

    const trimmedGas = normalizeGasUrl(gasUrl);
    if (syncBackend !== 'd1' || trimmedGas) {
      const validationMsg = getGasUrlValidationMessage(trimmedGas, t);
      if (validationMsg) {
        setGasInvalid(true);
        setErrorMsg(validationMsg);
        return;
      }
    }
    setGasInvalid(false);

    try {
      await saveSyncSettings({
        GAS_WEB_APP_URL: trimmedGas,
        NOTE_WORD_LANG: sheetLang,
        UI_LANG: uiLang,
        SYNC_BACKEND: syncBackend,
      });
      await saveUserProfileCloud({
        gasUrl: trimmedGas,
        defaultLang: sheetLang,
        uiLang,
        syncBackend,
      });
      setGasUrl(trimmedGas);
      setStatusMsg(t.savedSuccess);
      let fetchOk = true;
      if (
        authSession?.sessionToken ||
        authSession?.idToken ||
        authSession?.profileToken
      ) {
        // Coalesced by cacheKey with background storage.onChanged listener (no double fetch)
        fetchOk = await fetchDueWords(trimmedGas, sheetLang, uiLang, {
          force: true,
          backend: syncBackend,
        });
      }
      if (fetchOk) {
        if (saveRedirectTimerRef.current !== null) {
          clearTimeout(saveRedirectTimerRef.current);
        }
        saveRedirectTimerRef.current = setTimeout(() => {
          saveRedirectTimerRef.current = null;
          setStatusMsg('');
          setView('words');
        }, 900);
      }
    } catch (err) {
      setErrorMsg(t.saveSettingsErr(err.message));
    }
  };

  useEffect(() => {
    if (typeof chrome !== 'undefined' && chrome.windows?.getCurrent) {
      chrome.windows
        .getCurrent()
        .then((win) => {
          if (win?.id !== undefined) setCurrentWindowId(win.id);
        })
        .catch(() => {});
    }
  }, []);

  const canOpenSidePanel =
    typeof chrome !== 'undefined' && typeof chrome.sidePanel?.open === 'function';

  const handleOpenBattleMode = useCallback(() => {
    if (!canOpenSidePanel) return;
    const targetWindowId = currentWindowId;
    if (targetWindowId !== null) {
      chrome.sidePanel
        .open({ windowId: targetWindowId })
        .then(() => {
          window.close();
        })
        .catch(() => {});
      return;
    }
    chrome.windows
      .getCurrent()
      .then((win) => {
        if (win?.id !== undefined) {
          return chrome.sidePanel.open({ windowId: win.id }).then(() => {
            window.close();
          });
        }
        return undefined;
      })
      .catch(() => {});
  }, [canOpenSidePanel, currentWindowId]);

  const isConfigured = syncBackend === 'd1' || Boolean(gasUrl.trim());
  const isAuthenticated = Boolean(
    authSession?.sessionToken || authSession?.idToken || authSession?.profileToken
  );
  const isReady = isAuthenticated && isConfigured;
  const activeViewKey = !isReady || view === 'words' ? 'words' : 'settings';

  const nowMs = Date.now();
  const isPaused = pausedUntil > nowMs;
  const pausedMinutesLeft = isPaused
    ? Math.max(1, Math.ceil((pausedUntil - nowMs) / 60000))
    : 0;
  const isCurrentSiteDisabled = Boolean(
    currentHostname && disabledDomains.includes(currentHostname)
  );

  return (
    <div className="w-[380px] bg-[#FAF8F4] text-stone-900">
      <PopupHeader
        view={view}
        uiLang={uiLang}
        t={t}
        showSettingsButton={isReady}
        showBattleButton={canOpenSidePanel}
        onOpenBattleMode={handleOpenBattleMode}
        onChangeUiLang={handleChangeUiLang}
        onToggleSettings={() => {
          setErrorMsg('');
          setStatusMsg('');
          setView((prev) => (prev === 'settings' ? 'words' : 'settings'));
        }}
      />

      <div className="overflow-x-clip p-4">
        {activeViewKey === 'words' ? (
          <div key="words" className="nw-view-in-left">
            <DueWordsView
              loaded={loaded}
              isConfigured={isConfigured}
              isAuthenticated={isAuthenticated}
              authSession={authSession}
              signingIn={signingIn}
              gasUrl={gasUrl}
              gasInvalid={gasInvalid}
              errorMsg={errorMsg}
              dueWords={dueWords}
              loadingWords={loadingWords}
              wordsError={wordsError}
              lastUpdatedAt={lastUpdatedAt}
              showMeanings={showMeanings}
              revealedIds={revealedIds}
              speechAvailable={speechAvailable}
              speakingId={speakingId}
              sheetLang={sheetLang}
              uiLang={uiLang}
              pendingCount={pendingCount}
              isPaused={isPaused}
              pausedMinutesLeft={pausedMinutesLeft}
              currentHostname={currentHostname}
              isCurrentSiteDisabled={isCurrentSiteDisabled}
              undoEntry={undoEntry}
              t={t}
              onToggleShowMeanings={() => setShowMeanings((prev) => !prev)}
              onRefresh={async () => {
                await flushUndoEntry();
                if (inflightReviewPromisesRef.current.size > 0) {
                  await Promise.allSettled(
                    Array.from(inflightReviewPromisesRef.current)
                  );
                }
                await fetchDueWords(gasUrl, sheetLang, uiLang, { force: true });
              }}
              onFlushPending={handleFlushPending}
              onResumeCapture={handleResumeCapture}
              onEnableCurrentSite={handleToggleCurrentSite}
              onUndoReview={handleUndoReview}
              onRateWord={handleRateWord}
              onQuickAddWord={handleQuickAddWord}
              onOpenSettings={() => setView('settings')}
              onSignIn={handleSignIn}
              onSignOut={handleSignOut}
              onGasUrlChange={(val) => {
                setGasUrl(val);
                setErrorMsg('');
              }}
              onGasInvalidChange={setGasInvalid}
              onSubmitGasUrl={handleSaveSettings}
              onToggleReveal={toggleWordReveal}
              onSpeak={handleSpeak}
              onOpenWebApp={openWebAppTab}
            />
          </div>
        ) : (
          <div key="settings" className="nw-view-in-right">
            <SettingsView
              loaded={loaded}
              isConfigured={isConfigured}
              gasUrl={gasUrl}
              syncBackend={syncBackend}
              authSession={authSession}
              gasInvalid={gasInvalid}
              uiLang={uiLang}
              sheetLang={sheetLang}
              availableLangs={availableLangs}
              statusMsg={statusMsg}
              errorMsg={errorMsg}
              currentHostname={currentHostname}
              disabledDomains={disabledDomains}
              isCurrentSiteDisabled={isCurrentSiteDisabled}
              isPaused={isPaused}
              pausedMinutesLeft={pausedMinutesLeft}
              webHighlightEnabled={webHighlightEnabled}
              webHighlightScope={webHighlightScope}
              t={t}
              onBack={() => setView('words')}
              onGasUrlChange={(val) => {
                setGasUrl(val);
                setStatusMsg('');
              }}
              onGasInvalidChange={setGasInvalid}
              onChangeSyncBackend={handleChangeSyncBackend}
              onChangeUiLang={handleChangeUiLang}
              onChangeSheetLang={handleChangeSheetLang}
              onTogglePause={handleTogglePause}
              onToggleCurrentSite={handleToggleCurrentSite}
              onRemoveDisabledDomain={handleRemoveDisabledDomain}
              onChangeWebHighlightEnabled={handleChangeWebHighlightEnabled}
              onChangeWebHighlightScope={handleChangeWebHighlightScope}
              onSignOut={handleSignOut}
              onSubmit={handleSaveSettings}
            />
          </div>
        )}
      </div>
    </div>
  );
}
