import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Database,
  Loader2,
  Lock,
  PauseCircle,
  Swords,
  X,
} from 'lucide-react';
import { getSidePanelTranslations } from './i18n';
import {
  createUndoState,
  pushHistory,
  stepRedo,
  stepUndo,
} from './utils/undoStack';
import { mergeTranscriptChunk } from './utils/transcriptStream';
import BattleHeader from './components/BattleHeader';
import ArticleBattleView from './components/ArticleBattleView';
import VideoTranscriptView from './components/VideoTranscriptView';
import BattleForgeView from './components/BattleForgeView';

const BATTLE_PORT_NAME = 'notewords-battle-panel';

function getYouTubeVideoIdFromUrl(urlStr) {
  try {
    const u = new URL(urlStr || '');
    const host = u.hostname.toLowerCase();
    if (
      (host === 'www.youtube.com' || host === 'm.youtube.com' || host === 'youtube.com') &&
      u.pathname === '/watch'
    ) {
      return u.searchParams.get('v') || '';
    }
    return '';
  } catch {
    return '';
  }
}

function isYouTubeUrl(urlStr) {
  return Boolean(getYouTubeVideoIdFromUrl(urlStr));
}

function isRestrictedUrl(urlStr) {
  const s = String(urlStr || '').trim().toLowerCase();
  if (!s) return false;
  if (!s.startsWith('http://') && !s.startsWith('https://')) return true;
  if (s.includes('chromewebstore.google.com') || s.includes('chrome.google.com/webstore')) {
    return true;
  }
  return false;
}

function createEmptyYtState(loading = false) {
  return {
    loading,
    videoId: '',
    title: '',
    tracks: [],
    activeTrackKey: '',
    cues: [],
    isPartial: false,
    totalCount: 0,
    livePreview: null,
    error: '',
    currentTime: 0,
    paused: true,
    playbackRate: 1,
    loop: null,
  };
}

export default function SidePanel() {
  const [uiLang, setUiLang] = useState('vi');
  const [sheetLang, setSheetLang] = useState('English');
  const [isConfigured, setIsConfigured] = useState(true);
  const [paused, setPaused] = useState(false);

  const [activeTabId, setActiveTabId] = useState(null);
  const [activeUrl, setActiveUrl] = useState('');
  const [activeTitle, setActiveTitle] = useState('');
  const [activeFavIconUrl, setActiveFavIconUrl] = useState('');
  const [activeRestricted, setActiveRestricted] = useState(false);
  const [mode, setMode] = useState('article'); // 'article' | 'video'

  const [view, setView] = useState('arena'); // 'arena' | 'forge'
  const [loot, setLoot] = useState([]);
  const [history, setHistory] = useState(createUndoState);
  const [toast, setToast] = useState(null); // { id, message, variant: 'success' | 'warning' | 'error' | 'info' }
  const [savingAll, setSavingAll] = useState(false);

  const [ytState, setYtState] = useState(() => createEmptyYtState(false));
  const [pageIndexStats, setPageIndexStats] = useState(null);
  const [rescanning, setRescanning] = useState(false);
  const [tabDisconnected, setTabDisconnected] = useState(false);

  const activeTabIdRef = useRef(activeTabId);
  activeTabIdRef.current = activeTabId;
  const activeUrlRef = useRef(activeUrl);
  activeUrlRef.current = activeUrl;
  const activeVideoIdRef = useRef('');
  const myWindowIdRef = useRef(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const toastTimerRef = useRef(null);
  const rescanTimerRef = useRef(null);
  const pendingRescanToastRef = useRef(false);
  const tRef = useRef(null);

  const t = getSidePanelTranslations(uiLang);
  tRef.current = t;

  const flashToast = useCallback((message, variant = 'info') => {
    const id = Date.now() + Math.random();
    setToast({ id, message: String(message || ''), variant });
    if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
    const duration = variant === 'error' || variant === 'warning' ? 4800 : 2800;
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, duration);
  }, []);

  const lootWordSet = useMemo(() => {
    const set = new Set();
    for (const item of loot) {
      const k = String(item?.word || '').trim().toLowerCase();
      if (k) set.add(k);
    }
    return set;
  }, [loot]);

  const unsavedItems = useMemo(
    () =>
      loot.filter(
        (x) => x && (x.status === 'draft' || x.status === 'error') && !x.duplicate
      ),
    [loot]
  );

  const requestYtSnapshot = useCallback(async (tabId, { startNow = false } = {}) => {
    if (tabId === null || tabId === undefined) return;
    setYtState((prev) => ({ ...prev, loading: prev.cues.length === 0 }));
    try {
      const res = await chrome.tabs.sendMessage(tabId, {
        type: startNow ? 'BATTLE_YT_START_NOW' : 'BATTLE_YT_GET_SNAPSHOT',
      });
      if (res?.ok && res.snapshot && tabId === activeTabIdRef.current) {
        if (res.snapshot.videoId) activeVideoIdRef.current = res.snapshot.videoId;
        setYtState((prev) => ({
          ...prev,
          ...res.snapshot,
          cues:
            Array.isArray(res.snapshot.cues) && res.snapshot.cues.length > 0
              ? mergeTranscriptChunk(prev.videoId === res.snapshot.videoId ? prev.cues : [], res.snapshot.cues)
              : prev.videoId === res.snapshot.videoId
                ? prev.cues
                : [],
          loading: Boolean(res.snapshot.loading) && (!res.snapshot.cues || res.snapshot.cues.length === 0),
        }));
      } else if (tabId === activeTabIdRef.current) {
        setYtState((prev) => ({ ...prev, loading: false }));
      }
    } catch {
      if (tabId === activeTabIdRef.current) {
        setYtState((prev) => ({ ...prev, loading: false }));
      }
    }
  }, []);

  const applyActiveTabSnapshot = useCallback(
    (tabInfo, { forceYtSync = false } = {}) => {
      if (!tabInfo) return;
      const nextTabId = tabInfo.tabId ?? tabInfo.id ?? null;
      const nextUrl = String(tabInfo.url || '');
      const nextTitle = String(tabInfo.title || '');
      const nextFav = String(tabInfo.favIconUrl || '');
      const nextRestricted = isRestrictedUrl(nextUrl);
      const nextVideoId = getYouTubeVideoIdFromUrl(nextUrl);
      const nextMode = nextVideoId ? 'video' : 'article';

      const tabChanged = nextTabId !== null && nextTabId !== activeTabIdRef.current;
      const videoChanged =
        nextMode === 'video' && nextVideoId && nextVideoId !== activeVideoIdRef.current;

      if (nextTabId !== null) {
        activeTabIdRef.current = nextTabId;
        setActiveTabId(nextTabId);
      }
      if (nextUrl) setActiveUrl(nextUrl);
      setActiveTitle((prev) => (nextTitle || (tabChanged ? '' : prev)));
      setActiveFavIconUrl((prev) => (nextFav || (tabChanged ? '' : prev)));
      setActiveRestricted(nextRestricted);
      setMode(nextMode);

      if (tabChanged || videoChanged) {
        activeVideoIdRef.current = nextVideoId;
        setYtState(createEmptyYtState(nextMode === 'video' && !pausedRef.current));
        setPageIndexStats(null);
        setRescanning(false);
        setTabDisconnected(false);
        pendingRescanToastRef.current = false;
        if (rescanTimerRef.current !== null) {
          clearTimeout(rescanTimerRef.current);
          rescanTimerRef.current = null;
        }
      }

      if (nextTabId !== null && !nextRestricted && !pausedRef.current) {
        if (nextMode === 'video' && (tabChanged || videoChanged || forceYtSync)) {
          requestYtSnapshot(nextTabId, { startNow: true });
        } else if (tabChanged) {
          chrome.tabs
            .sendMessage(nextTabId, {
              type: 'BATTLE_STATE_SYNC',
              active: true,
              paused: false,
            })
            .catch(() => {});
        }
      }
    },
    [requestYtSnapshot]
  );

  const refreshActiveTabInfo = useCallback(async () => {
    if (!chrome.tabs?.query) return;
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab) return;
      if (tab.windowId !== undefined) {
        myWindowIdRef.current = tab.windowId;
      }
      applyActiveTabSnapshot(tab, { forceYtSync: true });
    } catch {
      // Ignore query errors
    }
  }, [applyActiveTabSnapshot]);

  // Initial settings & auth readiness check
  useEffect(() => {
    document.documentElement.lang = uiLang;
  }, [uiLang]);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const [sync, local, battleState] = await Promise.all([
          chrome.storage.sync.get([
            'UI_LANG',
            'NOTE_WORD_LANG',
            'GAS_WEB_APP_URL',
            'SYNC_BACKEND',
          ]),
          chrome.storage.local.get(['AUTH_SESSION']),
          chrome.runtime.sendMessage({ type: 'BATTLE_GET_STATE' }).catch(() => null),
        ]);
        if (!mounted) return;
        setUiLang(sync.UI_LANG === 'en' ? 'en' : 'vi');
        setSheetLang(String(sync.NOTE_WORD_LANG || 'English').trim() || 'English');
        const session = local.AUTH_SESSION;
        const hasToken = Boolean(
          session?.sessionToken || session?.idToken || session?.profileToken
        );
        const hasBackend =
          sync.SYNC_BACKEND === 'd1' || Boolean(String(sync.GAS_WEB_APP_URL || '').trim());
        setIsConfigured(hasToken && hasBackend);
        if (battleState?.ok) {
          setPaused(Boolean(battleState.paused));
        }
      } catch {
        // Ignore storage errors
      }
    })();

    const onStorageChange = (changes, areaName) => {
      if (areaName === 'sync') {
        if (changes.UI_LANG) setUiLang(changes.UI_LANG.newValue === 'en' ? 'en' : 'vi');
        if (changes.NOTE_WORD_LANG) {
          setSheetLang(String(changes.NOTE_WORD_LANG.newValue || 'English').trim() || 'English');
        }
      }
    };
    chrome.storage?.onChanged?.addListener(onStorageChange);

    return () => {
      mounted = false;
      chrome.storage?.onChanged?.removeListener(onStorageChange);
      if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
      if (rescanTimerRef.current !== null) clearTimeout(rescanTimerRef.current);
    };
  }, []);

  // Direct chrome.tabs fast-path (window-scoped) + live Port to Background Service Worker
  useEffect(() => {
    if (chrome.windows?.getCurrent) {
      chrome.windows
        .getCurrent()
        .then((win) => {
          if (win?.id !== undefined) myWindowIdRef.current = win.id;
        })
        .catch(() => {});
    }
    refreshActiveTabInfo();

    const onDirectTabActivated = (activeInfo) => {
      if (
        myWindowIdRef.current !== null &&
        activeInfo.windowId !== undefined &&
        activeInfo.windowId !== myWindowIdRef.current
      ) {
        return;
      }
      chrome.tabs
        .get(activeInfo.tabId)
        .then((tab) => {
          if (tab) applyActiveTabSnapshot(tab, { forceYtSync: true });
        })
        .catch(() => {});
    };

    const onDirectTabUpdated = (tabId, changeInfo, tab) => {
      if (
        myWindowIdRef.current !== null &&
        tab?.windowId !== undefined &&
        tab.windowId !== myWindowIdRef.current
      ) {
        return;
      }
      if (tabId !== activeTabIdRef.current) return;
      if (
        changeInfo.url !== undefined ||
        changeInfo.title !== undefined ||
        changeInfo.favIconUrl !== undefined ||
        changeInfo.status === 'complete'
      ) {
        applyActiveTabSnapshot(tab, {
          forceYtSync: changeInfo.status === 'complete',
        });
      }
    };

    chrome.tabs?.onActivated?.addListener(onDirectTabActivated);
    chrome.tabs?.onUpdated?.addListener(onDirectTabUpdated);

    if (!chrome.runtime?.connect) {
      return () => {
        chrome.tabs?.onActivated?.removeListener(onDirectTabActivated);
        chrome.tabs?.onUpdated?.removeListener(onDirectTabUpdated);
      };
    }

    const port = chrome.runtime.connect({ name: BATTLE_PORT_NAME });

    const onPortMessage = (msg) => {
      if (!msg?.type) return;

      if (msg.type === 'BATTLE_PAUSED_CHANGED') {
        setPaused(Boolean(msg.paused));
        return;
      }

      if (msg.type === 'BATTLE_PAGE_INDEXED') {
        if (msg.tabId === activeTabIdRef.current) {
          const pCount = Number(msg.paragraphCount) || 0;
          const tCount = Number(msg.tokenCount) || 0;
          setPageIndexStats({
            tabId: msg.tabId,
            paragraphCount: pCount,
            tokenCount: tCount,
            scannedAt: Number(msg.scannedAt) || Date.now(),
          });
          setTabDisconnected(false);
          setRescanning(false);
          if (rescanTimerRef.current !== null) {
            clearTimeout(rescanTimerRef.current);
            rescanTimerRef.current = null;
          }
          if (pendingRescanToastRef.current) {
            pendingRescanToastRef.current = false;
            const copy = tRef.current;
            flashToast(
              pCount > 0 ? copy.rescanDoneToast(pCount, tCount) : copy.rescanEmptyToast
            );
          }
        }
        return;
      }

      if (msg.type === 'BATTLE_ACTIVE_TAB_CHANGED' || msg.type === 'BATTLE_TAB_CHANGED') {
        if (
          myWindowIdRef.current !== null &&
          msg.windowId !== null &&
          msg.windowId !== undefined &&
          msg.windowId !== myWindowIdRef.current
        ) {
          return;
        }
        const isCurrent =
          msg.type === 'BATTLE_ACTIVE_TAB_CHANGED' ||
          msg.tabId === activeTabIdRef.current;
        if (!isCurrent) return;

        applyActiveTabSnapshot(msg, {
          forceYtSync:
            msg.status === 'complete' || msg.type === 'BATTLE_ACTIVE_TAB_CHANGED',
        });
        return;
      }

      if (msg.type === 'BATTLE_TAB_RESET') {
        if (msg.tabId === null || msg.tabId === activeTabIdRef.current) {
          if (msg.reason === 'navigated') {
            setYtState((prev) =>
              prev.videoId && getYouTubeVideoIdFromUrl(activeUrlRef.current) === prev.videoId
                ? prev
                : createEmptyYtState(false)
            );
          }
        }
        return;
      }

      if (msg.type === 'BATTLE_WORD_CAPTURED' && msg.item) {
        setLoot((prev) => {
          if (prev.some((x) => x.captureId === msg.item.captureId)) return prev;
          return [msg.item, ...prev];
        });
        setHistory((prev) =>
          pushHistory(prev, {
            type: 'capture',
            captureId: msg.item.captureId,
            item: msg.item,
          })
        );
        return;
      }

      if (msg.type === 'BATTLE_WORD_ENRICHED' && msg.captureId && msg.patch) {
        setLoot((prev) =>
          prev.map((x) => (x.captureId === msg.captureId ? { ...x, ...msg.patch } : x))
        );
        setHistory((prev) => ({
          undoStack: prev.undoStack.map((a) =>
            a.type === 'capture' && a.captureId === msg.captureId
              ? { ...a, item: { ...a.item, ...msg.patch } }
              : a
          ),
          redoStack: prev.redoStack.map((a) =>
            a.type === 'capture' && a.captureId === msg.captureId
              ? { ...a, item: { ...a.item, ...msg.patch } }
              : a
          ),
        }));
        return;
      }

      if (msg.type === 'BATTLE_YT_LIVE_PREVIEW') {
        if (msg.tabId === null || msg.tabId === activeTabIdRef.current) {
          setMode('video');
          setYtState((prev) =>
            prev.cues.length > 0
              ? prev
              : {
                  ...prev,
                  videoId: msg.videoId || prev.videoId,
                  livePreview: {
                    text: String(msg.text || ''),
                    startSec: Number(msg.startSec) || 0,
                  },
                }
          );
        }
        return;
      }

      if (msg.type === 'BATTLE_YT_TRANSCRIPT_CHUNK') {
        if (msg.tabId === null || msg.tabId === activeTabIdRef.current) {
          setMode('video');
          if (msg.videoId) activeVideoIdRef.current = msg.videoId;
          setYtState((prev) => {
            const incoming = Array.isArray(msg.cues) ? msg.cues : [];
            const baseCues =
              msg.isFirstChunk || prev.videoId !== msg.videoId ? [] : prev.cues;
            const merged = mergeTranscriptChunk(baseCues, incoming);
            return {
              ...prev,
              loading: false,
              videoId: msg.videoId || prev.videoId,
              title: msg.title || prev.title,
              tracks: Array.isArray(msg.tracks) ? msg.tracks : prev.tracks,
              activeTrackKey: msg.activeTrackKey || prev.activeTrackKey,
              cues: merged,
              isPartial: Boolean(msg.isPartial),
              totalCount: Number(msg.totalCount) || merged.length,
              livePreview: null,
              error: '',
            };
          });
        }
        return;
      }

      if (msg.type === 'BATTLE_YT_TRANSCRIPT') {
        if (msg.tabId === null || msg.tabId === activeTabIdRef.current) {
          setMode('video');
          if (msg.videoId) activeVideoIdRef.current = msg.videoId;
          setYtState((prev) => ({
            ...prev,
            loading: false,
            videoId: msg.videoId || '',
            title: msg.title || prev.title,
            tracks: Array.isArray(msg.tracks) ? msg.tracks : [],
            activeTrackKey: msg.activeTrackKey || '',
            cues: Array.isArray(msg.cues) ? msg.cues : [],
            isPartial: Boolean(msg.isPartial),
            totalCount: Number(msg.totalCount) || (Array.isArray(msg.cues) ? msg.cues.length : 0),
            livePreview: null,
            error: msg.error || '',
          }));
        }
        return;
      }

      if (msg.type === 'BATTLE_YT_TIME') {
        if (msg.tabId === null || msg.tabId === activeTabIdRef.current) {
          setYtState((prev) => ({
            ...prev,
            currentTime: Number(msg.currentTime) || 0,
            paused: Boolean(msg.paused),
            playbackRate: Number(msg.playbackRate) || 1,
            duration: Number(msg.duration) || prev.duration,
            loop: msg.loop || null,
          }));
        }
      }
    };

    port.onMessage.addListener(onPortMessage);
    return () => {
      chrome.tabs?.onActivated?.removeListener(onDirectTabActivated);
      chrome.tabs?.onUpdated?.removeListener(onDirectTabUpdated);
      port.onMessage.removeListener(onPortMessage);
      try {
        port.disconnect();
      } catch {
        // Ignore disconnect error
      }
    };
  }, [applyActiveTabSnapshot, refreshActiveTabInfo]);

  const handleTogglePause = useCallback(async () => {
    const nextPaused = !paused;
    setPaused(nextPaused);
    try {
      await chrome.runtime.sendMessage({
        type: 'BATTLE_SET_PAUSED',
        paused: nextPaused,
        tabId: activeTabId,
      });
      if (!nextPaused && mode === 'video' && activeTabId !== null) {
        requestYtSnapshot(activeTabId);
      }
    } catch {
      // Ignore error
    }
  }, [activeTabId, mode, paused, requestYtSnapshot]);

  const handleUndo = useCallback(async () => {
    const { nextState, action } = stepUndo(history);
    if (!action) return;
    setHistory(nextState);

    if (action.type === 'capture') {
      const target = loot.find((x) => x.captureId === action.captureId) || action.item;
      setLoot((prev) => prev.filter((x) => x.captureId !== action.captureId));
      flashToast(t.toastUndone(target.word));

      if (activeTabId !== null) {
        chrome.tabs
          .sendMessage(activeTabId, {
            type: 'BATTLE_UNMARK_WORD',
            word: target.word,
          })
          .catch(() => {});
      }

      if (target.status === 'saved' && !target.duplicate && target.id) {
        chrome.runtime
          .sendMessage({
            type: 'DELETE_WORD',
            payload: { id: target.id, word: target.word, lang: sheetLang },
          })
          .catch(() => {});
      }
      return;
    }

    if (action.type === 'expand') {
      setLoot((prev) =>
        prev.map((x) => (x.captureId === action.captureId ? action.prevItem : x))
      );
      flashToast(t.toastUndone(action.nextItem.word), 'info');
      if (action.nextItem.status === 'saved' && !action.nextItem.duplicate && action.nextItem.id) {
        chrome.runtime
          .sendMessage({
            type: 'DELETE_WORD',
            payload: { id: action.nextItem.id, word: action.nextItem.word, lang: sheetLang },
          })
          .catch(() => {});
      }
      if (action.prevItem.status === 'saved' && !action.prevItem.duplicate) {
        chrome.runtime
          .sendMessage({
            type: 'BATTLE_SAVE_LOOT_WORD',
            payload: {
              word: action.prevItem.word,
              meaning: action.prevItem.meaning || '',
              context: action.prevItem.context || '',
              sourceUrl: action.prevItem.sourceUrl || '',
              phonetic: action.prevItem.phonetic || '',
              partOfSpeech: action.prevItem.partOfSpeech || '',
            },
          })
          .catch(() => {});
      }
      return;
    }

    if (action.type === 'delete') {
      const restored = action.item;
      setLoot((prev) => [restored, ...prev.filter((x) => x.captureId !== restored.captureId)]);
      flashToast(t.toastRedone(restored.word), 'info');
      if (restored.status === 'saved' && !restored.duplicate) {
        const res = await chrome.runtime
          .sendMessage({
            type: 'BATTLE_SAVE_LOOT_WORD',
            payload: {
              word: restored.word,
              meaning: restored.meaning || '',
              context: restored.context || '',
              sourceUrl: restored.sourceUrl || '',
              phonetic: restored.phonetic || '',
              partOfSpeech: restored.partOfSpeech || '',
            },
          })
          .catch((e) => ({ ok: false, error: e?.message }));
        if (!res?.ok) {
          flashToast(t.notifySaveFailed(restored.word, res?.error), 'error');
        } else if (res.data?.id) {
          setLoot((prev) =>
            prev.map((x) =>
              x.captureId === restored.captureId ? { ...x, id: res.data.id } : x
            )
          );
        }
      }
    }
  }, [activeTabId, flashToast, history, loot, sheetLang, t]);

  const handleRedo = useCallback(async () => {
    const { nextState, action } = stepRedo(history);
    if (!action) return;
    setHistory(nextState);

    if (action.type === 'capture') {
      const restored = { ...action.item };
      setLoot((prev) => [restored, ...prev.filter((x) => x.captureId !== action.captureId)]);
      flashToast(t.toastRedone(restored.word), 'info');

      if (restored.status === 'saved' && !restored.duplicate) {
        try {
          const res = await chrome.runtime.sendMessage({
            type: 'BATTLE_SAVE_LOOT_WORD',
            payload: {
              word: restored.word,
              meaning: restored.meaning || '',
              context: restored.context || '',
              sourceUrl: restored.sourceUrl || '',
              phonetic: restored.phonetic || '',
              partOfSpeech: restored.partOfSpeech || '',
            },
          });
          setLoot((prev) =>
            prev.map((x) =>
              x.captureId === action.captureId
                ? {
                    ...x,
                    id: res?.data?.id || x.id || '',
                    duplicate: Boolean(res?.duplicate),
                    queued: Boolean(res?.queued),
                    error: res?.ok ? '' : res?.error || '',
                    status: res?.ok
                      ? res.duplicate
                        ? 'duplicate'
                        : 'saved'
                      : 'error',
                  }
                : x
            )
          );
        } catch (err) {
          flashToast(t.notifySaveFailed(restored.word, err?.message), 'error');
        }
      }
      return;
    }

    if (action.type === 'delete') {
      const target = action.item;
      setLoot((prev) => prev.filter((x) => x.captureId !== target.captureId));
      flashToast(t.notifyDeleted(target.word), 'info');
      if (target.status === 'saved' && target.id && !target.duplicate) {
        chrome.runtime
          .sendMessage({
            type: 'DELETE_WORD',
            payload: { id: target.id, word: target.word, lang: sheetLang },
          })
          .catch(() => {});
      }
      return;
    }

    if (action.type === 'expand') {
      setLoot((prev) =>
        prev.map((x) => (x.captureId === action.captureId ? action.nextItem : x))
      );
      flashToast(t.toastRedone(action.nextItem.word), 'info');
      chrome.runtime
        .sendMessage({
          type: 'BATTLE_EXPAND_PHRASE',
          payload: {
            phrase: action.nextItem.word,
            saveToDb: action.nextItem.status === 'saved',
            oldId: action.prevItem.id || '',
            oldWord: action.prevItem.word || '',
            oldDuplicate: Boolean(action.prevItem.duplicate),
            context: action.prevItem.context || '',
            sourceUrl: action.prevItem.sourceUrl || '',
          },
        })
        .catch(() => {});
    }
  }, [flashToast, history, sheetLang, t]);

  const handleSaveItemToDb = useCallback(
    async (item) => {
      if (!item?.word) return { ok: false };
      setLoot((prev) =>
        prev.map((x) =>
          x.captureId === item.captureId ? { ...x, status: 'saving', error: '' } : x
        )
      );

      try {
        const res = await chrome.runtime.sendMessage({
          type: 'BATTLE_SAVE_LOOT_WORD',
          payload: {
            word: item.word,
            meaning: item.meaning || '',
            context: item.context || item.word,
            sourceUrl: item.sourceUrl || activeUrl,
            phonetic: item.phonetic || '',
            partOfSpeech: item.partOfSpeech || '',
          },
        });

        if (!res?.ok) {
          const reason = res?.error || 'Unknown error';
          setLoot((prev) =>
            prev.map((x) =>
              x.captureId === item.captureId
                ? { ...x, status: 'error', error: reason }
                : x
            )
          );
          flashToast(t.notifySaveFailed(item.word, reason), 'error');
          return { ok: false, error: reason };
        }

        if (res.duplicate) {
          setLoot((prev) =>
            prev.map((x) =>
              x.captureId === item.captureId
                ? {
                    ...x,
                    id: res.data?.id || x.id || '',
                    meaning: res.data?.meaning || x.meaning || '',
                    phonetic: res.data?.phonetic || x.phonetic || '',
                    partOfSpeech: res.data?.partOfSpeech || x.partOfSpeech || '',
                    duplicate: true,
                    inDb: true,
                    queued: false,
                    error: '',
                    status: 'duplicate',
                  }
                : x
            )
          );
          flashToast(t.notifyDuplicate(item.word), 'warning');
          return { ok: true, duplicate: true };
        }

        setLoot((prev) =>
          prev.map((x) =>
            x.captureId === item.captureId
              ? {
                  ...x,
                  id: res.data?.id || x.id || '',
                  meaning: res.data?.meaning || x.meaning || '',
                  phonetic: res.data?.phonetic || x.phonetic || '',
                  partOfSpeech: res.data?.partOfSpeech || x.partOfSpeech || '',
                  duplicate: false,
                  inDb: true,
                  queued: Boolean(res.queued),
                  error: '',
                  status: 'saved',
                }
              : x
          )
        );
        flashToast(
          res.queued ? t.notifyQueued(item.word) : t.notifySaved(item.word),
          res.queued ? 'warning' : 'success'
        );
        return { ok: true, duplicate: false };
      } catch (err) {
        const reason = err?.message || 'Connection error';
        setLoot((prev) =>
          prev.map((x) =>
            x.captureId === item.captureId
              ? { ...x, status: 'error', error: reason }
              : x
          )
        );
        flashToast(t.notifySaveFailed(item.word, reason), 'error');
        return { ok: false, error: reason };
      }
    },
    [activeUrl, flashToast, t]
  );

  const handleSaveAllToDb = useCallback(async () => {
    if (savingAll || unsavedItems.length === 0) return;
    setSavingAll(true);
    let saved = 0;
    let duplicates = 0;
    let failed = 0;
    let firstError = '';

    try {
      for (const item of unsavedItems) {
        const res = await handleSaveItemToDb(item);
        if (res?.ok) {
          if (res.duplicate) duplicates += 1;
          else saved += 1;
        } else {
          failed += 1;
          if (!firstError && res?.error) firstError = res.error;
        }
      }
      flashToast(
        t.notifyBatchSummary({ saved, duplicates, failed, firstError }),
        failed > 0 ? 'error' : duplicates > 0 && saved === 0 ? 'warning' : 'success'
      );
    } finally {
      setSavingAll(false);
    }
  }, [flashToast, handleSaveItemToDb, savingAll, t, unsavedItems]);

  const handleDeleteItem = useCallback(
    async (item) => {
      if (!item) return;
      setLoot((prev) => prev.filter((x) => x.captureId !== item.captureId));
      setHistory((prev) =>
        pushHistory(prev, {
          type: 'delete',
          captureId: item.captureId,
          item,
        })
      );

      if (activeTabId !== null) {
        chrome.tabs
          .sendMessage(activeTabId, {
            type: 'BATTLE_UNMARK_WORD',
            word: item.word,
          })
          .catch(() => {});
      }

      if (item.status === 'saved' && item.id && !item.duplicate) {
        try {
          const res = await chrome.runtime.sendMessage({
            type: 'DELETE_WORD',
            payload: { id: item.id, word: item.word, lang: sheetLang },
          });
          if (!res?.ok) {
            flashToast(t.notifyDeleteFailed(item.word, res?.error), 'error');
            return;
          }
          flashToast(t.notifyDeletedFromDb(item.word), 'success');
          return;
        } catch (err) {
          flashToast(t.notifyDeleteFailed(item.word, err?.message), 'error');
          return;
        }
      }

      flashToast(t.notifyDeleted(item.word), 'info');
    },
    [activeTabId, flashToast, sheetLang, t]
  );

  const handleExpandPhrase = useCallback(
    async (item, phrase) => {
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'BATTLE_EXPAND_PHRASE',
          payload: {
            phrase,
            saveToDb: item.status === 'saved',
            oldId: item.id || '',
            oldWord: item.word || '',
            oldDuplicate: Boolean(item.duplicate),
            context: item.context || '',
            sourceUrl: item.sourceUrl || '',
          },
        });
        if (!res?.ok) {
          flashToast(t.notifyExpandFailed(phrase, res?.error), 'error');
          return;
        }

        const upgraded = {
          ...item,
          id: res.data?.id || item.id || '',
          word: res.data?.word || phrase,
          meaning: res.data?.meaning || item.meaning || '',
          phonetic: res.data?.phonetic || '',
          partOfSpeech: res.data?.partOfSpeech || '',
          duplicate: Boolean(res.duplicate),
          inDb: Boolean(res.inDb),
          queued: Boolean(res.queued),
          error: '',
          phraseSuggestion: null,
          status: res.status || (res.duplicate ? 'duplicate' : 'draft'),
        };

        setLoot((prev) => prev.map((x) => (x.captureId === item.captureId ? upgraded : x)));
        setHistory((prev) =>
          pushHistory(prev, {
            type: 'expand',
            captureId: item.captureId,
            prevItem: item,
            nextItem: upgraded,
          })
        );
        flashToast(
          res.duplicate
            ? t.notifyDuplicate(upgraded.word)
            : t.toastExpanded(upgraded.word),
          res.duplicate ? 'warning' : 'success'
        );
      } catch (err) {
        flashToast(t.notifyExpandFailed(phrase, err?.message), 'error');
      }
    },
    [flashToast, t]
  );

  const handleQuickSaveRelated = useCallback(
    async ({ word, context, sourceUrl, sourceType, inNotebook, savedMeaning }) => {
      const clean = String(word || '').trim();
      if (!clean) return;
      const lower = clean.toLowerCase();

      if (inNotebook) {
        flashToast(
          savedMeaning
            ? `${t.notifyDuplicate(clean)} (${savedMeaning})`
            : t.notifyDuplicate(clean),
          'warning'
        );
        return;
      }

      if (lootWordSet.has(lower)) {
        flashToast(t.notifyAlreadyInLoot(clean), 'warning');
        return;
      }

      const captureId = `cap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const optimisticItem = {
        captureId,
        word: clean,
        context: context || clean,
        sourceUrl: sourceUrl || activeUrl,
        sourceType: sourceType || mode,
        pageTitle: activeTitle,
        capturedAt: Date.now(),
        status: 'loading',
      };

      // Optimistically insert card right away so click ALWAYS gives immediate feedback
      setLoot((prev) => {
        if (prev.some((x) => x.captureId === captureId)) return prev;
        return [optimisticItem, ...prev];
      });
      setHistory((prev) =>
        pushHistory(prev, { type: 'capture', captureId, item: optimisticItem })
      );

      try {
        const res = await chrome.runtime.sendMessage({
          type: 'BATTLE_CAPTURE_WORD',
          payload: {
            captureId,
            word: clean,
            context: context || clean,
            sourceUrl: sourceUrl || activeUrl,
            sourceType: sourceType || mode,
            tabId: activeTabId,
            pageTitle: activeTitle,
            autoSave: false,
          },
        });
        if (!res?.ok) {
          const reason = res?.error || 'Unknown error';
          setLoot((prev) =>
            prev.map((x) =>
              x.captureId === captureId ? { ...x, status: 'error', error: reason } : x
            )
          );
          flashToast(t.notifyCaptureFailed(clean, reason), 'error');
          return;
        }
        if (res.data) {
          setLoot((prev) =>
            prev.map((x) =>
              x.captureId === captureId ? { ...x, ...res.data } : x
            )
          );
          if (res.duplicate) {
            flashToast(t.notifyDuplicate(clean), 'warning');
          }
        }
      } catch (err) {
        const reason = err?.message || 'Connection error';
        setLoot((prev) =>
          prev.map((x) =>
            x.captureId === captureId ? { ...x, status: 'error', error: reason } : x
          )
        );
        flashToast(t.notifyCaptureFailed(clean, reason), 'error');
      }
    },
    [activeTabId, activeTitle, activeUrl, flashToast, lootWordSet, mode, t]
  );

  const handleCaptureFromCue = useCallback(
    async ({ word, context, timestampSec, videoId, pageTitle }) => {
      const clean = String(word || '').trim();
      if (!clean) return;
      const captureId = `cap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'BATTLE_CAPTURE_WORD',
          payload: {
            captureId,
            word: clean,
            context,
            sourceUrl: activeUrl,
            sourceType: 'video',
            timestampSec,
            videoId,
            pageTitle: pageTitle || activeTitle,
            tabId: activeTabId,
            autoSave: false,
          },
        });
        if (!res?.ok) {
          flashToast(t.notifyCaptureFailed(clean, res?.error), 'error');
        } else if (res.duplicate) {
          flashToast(t.notifyDuplicate(clean), 'warning');
        }
      } catch (err) {
        flashToast(t.notifyCaptureFailed(clean, err?.message), 'error');
      }
    },
    [activeTabId, activeTitle, activeUrl, flashToast, t]
  );

  const handleScrollToEcho = useCallback(
    async (echo) => {
      if (activeTabId === null || !echo) return;
      const label = echo.surfaceForm || echo.term || '';
      try {
        const res = await chrome.tabs.sendMessage(activeTabId, {
          type: 'BATTLE_SCROLL_TO_TERM',
          paragraphIdx: echo.paragraphIdx,
          term: label,
        });
        if (!res?.ok) {
          flashToast(t.notifyEchoScrollFailed(label), 'warning');
        }
      } catch {
        flashToast(t.notifyEchoScrollFailed(label), 'warning');
      }
    },
    [activeTabId, flashToast, t]
  );

  const handleYtControl = useCallback(
    (msg) => {
      if (activeTabId === null) return;
      if (msg.action === 'switch_track' || msg.action === 'reload_captions') {
        setYtState((prev) => ({ ...prev, loading: true, error: '' }));
      }
      chrome.tabs
        .sendMessage(activeTabId, {
          type: 'BATTLE_YT_CONTROL',
          ...msg,
        })
        .catch(() => {});
    },
    [activeTabId]
  );

  const handleJumpToVideoTime = useCallback(
    (sec) => {
      handleYtControl({ action: 'seek', time: sec, play: true });
    },
    [handleYtControl]
  );

  const handleRescanPage = useCallback(async () => {
    if (activeTabId === null) return;
    if (pausedRef.current) {
      flashToast(tRef.current.rescanPausedToast);
      return;
    }
    if (activeRestricted) {
      flashToast(tRef.current.tabRestrictedDesc);
      return;
    }

    setRescanning(true);
    pendingRescanToastRef.current = true;
    if (rescanTimerRef.current !== null) clearTimeout(rescanTimerRef.current);
    rescanTimerRef.current = setTimeout(() => {
      rescanTimerRef.current = null;
      setRescanning(false);
      if (pendingRescanToastRef.current) {
        pendingRescanToastRef.current = false;
        flashToast(tRef.current.rescanEmptyToast);
      }
    }, 4000);

    try {
      const res = await chrome.tabs.sendMessage(activeTabId, {
        type: 'BATTLE_RESCAN_PAGE',
        forceActivate: true,
        paused: false,
      });
      setTabDisconnected(false);
      if (res && res.ok === false && res.reason === 'PAUSED') {
        if (rescanTimerRef.current !== null) {
          clearTimeout(rescanTimerRef.current);
          rescanTimerRef.current = null;
        }
        setRescanning(false);
        pendingRescanToastRef.current = false;
        flashToast(tRef.current.rescanPausedToast);
      }
    } catch {
      if (rescanTimerRef.current !== null) {
        clearTimeout(rescanTimerRef.current);
        rescanTimerRef.current = null;
      }
      setRescanning(false);
      pendingRescanToastRef.current = false;
      setTabDisconnected(true);
    }
  }, [activeRestricted, activeTabId, flashToast]);

  const handleReloadActiveTab = useCallback(() => {
    if (activeTabId === null || !chrome.tabs?.reload) return;
    setTabDisconnected(false);
    chrome.tabs.reload(activeTabId).catch(() => {});
  }, [activeTabId]);

  const handleClearLoot = useCallback(() => {
    setLoot([]);
    setHistory(createUndoState());
    setView('arena');
  }, []);

  return (
    <div className="flex min-h-screen flex-col bg-[#FAF8F4] text-stone-900">
      <BattleHeader
        mode={mode}
        paused={paused}
        undoCount={history.undoStack.length}
        redoCount={history.redoStack.length}
        activeTab={{
          tabId: activeTabId,
          url: activeUrl,
          title: activeTitle,
          favIconUrl: activeFavIconUrl,
          restricted: activeRestricted,
        }}
        t={t}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onTogglePause={handleTogglePause}
      />

      {activeRestricted && (
        <div className="mx-3 mt-2 flex items-start gap-2 rounded-xl border border-stone-200 bg-stone-100 px-3 py-2 text-[11px] text-stone-700">
          <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-stone-500" aria-hidden="true" />
          <span>{t.tabRestrictedDesc}</span>
        </div>
      )}

      {tabDisconnected && !activeRestricted && (
        <div className="mx-3 mt-2 flex items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
          <div className="min-w-0">
            <p className="font-bold">{t.tabNeedsReloadTitle}</p>
            <p className="text-[10px] text-amber-900/85">{t.tabNeedsReloadDesc}</p>
          </div>
          <button
            type="button"
            onClick={handleReloadActiveTab}
            className="shrink-0 cursor-pointer rounded-lg bg-amber-900 px-2.5 py-1 text-[10px] font-bold text-amber-50 hover:bg-amber-950"
          >
            {t.reloadTabBtn}
          </button>
        </div>
      )}

      {!isConfigured && (
        <div className="mx-3 mt-2 flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{t.unconfiguredNotice}</span>
        </div>
      )}

      {paused && (
        <div className="mx-3 mt-2 flex items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-100/80 px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <PauseCircle className="h-4 w-4 shrink-0 text-amber-800" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-[11px] font-bold text-amber-950">{t.pausedBannerTitle}</p>
              <p className="truncate text-[10px] text-amber-900/90">{t.pausedBannerDesc}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleTogglePause}
            className="shrink-0 cursor-pointer rounded-lg bg-amber-900 px-2.5 py-1 text-[10px] font-bold text-amber-50 hover:bg-amber-950"
          >
            {t.resumeBtn}
          </button>
        </div>
      )}

      <main className="flex-1 overflow-y-auto px-3 py-3 pb-16">
        {view === 'forge' ? (
          <BattleForgeView
            loot={loot}
            topic={mode === 'video' ? ytState.title || activeTitle : activeTitle}
            tabId={activeTabId}
            sheetLang={sheetLang}
            uiLang={uiLang}
            t={t}
            onBack={() => setView('arena')}
            onClearLoot={handleClearLoot}
            onJumpToVideoTime={handleJumpToVideoTime}
          />
        ) : mode === 'video' ? (
          <VideoTranscriptView
            ytState={ytState}
            loot={loot}
            lootWordSet={lootWordSet}
            sheetLang={sheetLang}
            t={t}
            onControl={handleYtControl}
            onCaptureFromCue={handleCaptureFromCue}
            onSaveToDb={handleSaveItemToDb}
            onDeleteItem={handleDeleteItem}
            onExpandPhrase={handleExpandPhrase}
            onQuickSaveRelated={handleQuickSaveRelated}
            onJumpToVideoTime={handleJumpToVideoTime}
          />
        ) : (
          <ArticleBattleView
            loot={loot}
            lootWordSet={lootWordSet}
            sheetLang={sheetLang}
            pageIndexStats={pageIndexStats}
            rescanning={rescanning}
            t={t}
            onRescan={handleRescanPage}
            onSaveToDb={handleSaveItemToDb}
            onDeleteItem={handleDeleteItem}
            onExpandPhrase={handleExpandPhrase}
            onQuickSaveRelated={handleQuickSaveRelated}
            onScrollToEcho={handleScrollToEcho}
          />
        )}
      </main>

      {toast && (
        <div
          key={toast.id}
          role={toast.variant === 'error' ? 'alert' : 'status'}
          aria-live={toast.variant === 'error' ? 'assertive' : 'polite'}
          className={`fixed bottom-14 left-3 right-3 z-30 flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-[11px] font-semibold shadow-lg ${
            toast.variant === 'error'
              ? 'bg-rose-800 text-rose-50'
              : toast.variant === 'warning'
                ? 'bg-amber-800 text-amber-50'
                : toast.variant === 'success'
                  ? 'bg-emerald-800 text-emerald-50'
                  : 'bg-stone-900 text-stone-50'
          }`}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            {toast.variant === 'success' ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : (toast.variant === 'error' || toast.variant === 'warning') ? (
              <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : null}
            <span className="break-words">{toast.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label={t.dismissToastAria}
            className="shrink-0 cursor-pointer rounded p-0.5 opacity-80 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Quiet bottom loot bar — practice sleeps until user clicks Forge */}
      {view === 'arena' && (
        <footer className="sticky bottom-0 z-20 flex items-center justify-between gap-2 border-t border-stone-200/90 bg-[#FAF8F4]/98 px-3 py-2 backdrop-blur-xs">
          <div className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-stone-700">
            <Swords className="h-3.5 w-3.5 shrink-0 text-blue-700" aria-hidden="true" />
            <span className="nw-tabular truncate">{t.lootCount(loot.length)}</span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {unsavedItems.length > 0 && (
              <button
                type="button"
                onClick={handleSaveAllToDb}
                disabled={savingAll}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-[11px] font-bold text-blue-800 transition-colors hover:bg-blue-100 disabled:cursor-wait disabled:opacity-60"
              >
                {savingAll ? (
                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                ) : (
                  <Database className="h-3 w-3" aria-hidden="true" />
                )}
                <span>{savingAll ? t.savingAllBtn : t.saveAllBtn(unsavedItems.length)}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setView('forge')}
              disabled={loot.length === 0}
              className="cursor-pointer rounded-lg bg-blue-700 px-3 py-1.5 text-[11px] font-bold text-white shadow-2xs transition-colors hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {t.forgeBtn}
            </button>
          </div>
        </footer>
      )}
    </div>
  );
}
