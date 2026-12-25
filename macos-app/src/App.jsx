import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import TitlebarNav from './components/TitlebarNav';
import AuthGate from './components/AuthGate';
import ReviewView from './components/ReviewView';
import VocabularyView from './components/VocabularyView';
import StatsView from './components/StatsView';
import SettingsView from './components/SettingsView';
import QuickAddModal from './components/QuickAddModal';
import { api, subscribeTauriEvent } from './utils/tauriApi';
import { getT } from './utils/i18n';

const OFFLINE_MODE_KEY = 'NOTE_WORD_MACOS_OFFLINE_MODE';

function readOfflineMode() {
  try {
    return localStorage.getItem(OFFLINE_MODE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeOfflineMode(enabled) {
  try {
    if (enabled) {
      localStorage.setItem(OFFLINE_MODE_KEY, '1');
    } else {
      localStorage.removeItem(OFFLINE_MODE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

function getTodayDateString() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isWordDueOn(word, todayStr) {
  const date = String(word?.nextReviewDate || '').trim();
  if (!date) return true;
  return date.slice(0, 10) <= todayStr;
}

export default function App() {
  const [activeTab, setActiveTab] = useState('review');
  const [appState, setAppState] = useState(null);
  const [allWords, setAllWords] = useState([]);
  const [todayStr, setTodayStr] = useState(() => getTodayDateString());
  const dueWords = useMemo(
    () => allWords.filter((w) => isWordDueOn(w, todayStr)),
    [allWords, todayStr]
  );
  const loadId = useRef(0);
  const syncInFlight = useRef(false);
  const lastFocusReloadRef = useRef(0);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [quickAddInitial, setQuickAddInitial] = useState(null);
  const [clusterPracticeWords, setClusterPracticeWords] = useState(null);
  const [syncing, setSyncing] = useState(false);
  const [toast, setToast] = useState(null);

  const [offlineMode, setOfflineMode] = useState(() => readOfflineMode());
  const [signingIn, setSigningIn] = useState(false);
  const [connectingUrl, setConnectingUrl] = useState(false);
  const [authError, setAuthError] = useState('');

  const uiLang = appState?.config?.uiLang === 'en' ? 'en' : 'vi';
  const lang = appState?.config?.lang || 'English';
  const spellingMode = appState?.config?.spellingMode || 'fill';
  const sm2Speed = appState?.config?.sm2Speed || 'standard';
  const authSession = appState?.authSession || null;
  const isCloudConnected = Boolean(appState?.stats?.isCloudConnected);
  const googleClientId = (
    appState?.config?.googleClientId ||
    import.meta.env.VITE_GOOGLE_CLIENT_ID ||
    ''
  ).trim();

  const isAuthenticated = Boolean(
    authSession &&
      (authSession.sessionToken ||
        authSession.idToken ||
        authSession.accessToken)
  );
  const isReady =
    offlineMode ||
    (isAuthenticated &&
      (appState?.config?.syncBackend === 'd1' ||
        Boolean(appState?.config?.gasUrl)));

  const showToast = useCallback((message, tone = 'info') => {
    setToast({ message, tone, id: Date.now() });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const duration = toast.tone === 'error' ? 6500 : 3200;
    const timer = setTimeout(() => setToast(null), duration);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    document.documentElement.lang = uiLang;
  }, [uiLang]);

  const reloadLocalData = useCallback(async () => {
    const id = ++loadId.current;
    const state = await api.getAppState();
    const currentLang = state?.config?.lang || 'English';
    const all = await api.listWords({ lang: currentLang, dueOnly: false });
    if (id !== loadId.current) return state;
    setAppState(state);
    setTodayStr(getTodayDateString());
    setAllWords(all || []);
    return state;
  }, []);

  const handleSyncNow = useCallback(async (localOnly = false) => {
    if (syncInFlight.current) return false;
    syncInFlight.current = true;
    setSyncing(true);
    try {
      const res = localOnly === true ? null : await api.syncWithCloud();
      await reloadLocalData();
      if (res?.source === 'cloud') {
        const toasts = getT(uiLang).toasts;
        showToast(toasts.syncSuccess(res.words.length, res.pushedOps));
      } else {
        showToast(getT(uiLang).list.refreshed);
      }
      return true;
    } catch (err) {
      showToast(String(err), 'error');
      return false;
    } finally {
      syncInFlight.current = false;
      setSyncing(false);
    }
  }, [reloadLocalData, showToast, uiLang]);

  // Keep the native listener active across sign-in, language and tab changes.
  // Throttle window focus reloads (30s) since `notewords:words-changed` already handles mutations.
  useEffect(() => {
    const reload = () => reloadLocalData().catch((err) => showToast(String(err), 'error'));
    const reloadOnFocus = () => {
      const now = Date.now();
      if (now - lastFocusReloadRef.current < 30_000) return;
      lastFocusReloadRef.current = now;
      reload();
    };
    const unsubscribe = subscribeTauriEvent('notewords:words-changed', reload);
    window.addEventListener('focus', reloadOnFocus);
    return () => {
      unsubscribe();
      window.removeEventListener('focus', reloadOnFocus);
    };
  }, [reloadLocalData, showToast]);

  // Initial load (instant from local cache, then silent session renewal + background cloud sync)
  useEffect(() => {
    let active = true;
    reloadLocalData()
      .then(async (st) => {
        if (!active || !st?.stats?.isCloudConnected) return;
        await api.renewSessionIfNeeded().catch(() => null);
        if (!active || syncInFlight.current) return;
        syncInFlight.current = true;
        setSyncing(true);
        try {
          await api.syncWithCloud();
        } catch {
          if (active) {
            const langKey = st?.config?.uiLang === 'en' ? 'en' : 'vi';
            showToast(getT(langKey).toasts.startupSyncFailed, 'error');
          }
        } finally {
          syncInFlight.current = false;
          if (active) {
            setSyncing(false);
            await reloadLocalData().catch(() => {});
          }
        }
      })
      .catch((err) => {
        if (active) showToast(String(err), 'error');
      });
    return () => {
      active = false;
    };
  }, [reloadLocalData, showToast]);

  // Subscribe to native macOS Tray / Global Hotkey events
  useEffect(() => {
    const unlistenQuickAdd = subscribeTauriEvent('notewords:quick-add', (payload) => {
      if (!isReady) return;
      if (payload && typeof payload === 'object' && payload.word) {
        setQuickAddInitial({
          word: String(payload.word || ''),
          context: String(payload.context || ''),
        });
      } else {
        setQuickAddInitial(null);
      }
      setQuickAddOpen(true);
    });
    const unlistenSync = subscribeTauriEvent('notewords:sync-now', () => {
      if (isCloudConnected) handleSyncNow();
    });
    return () => {
      unlistenQuickAdd();
      unlistenSync();
    };
  }, [handleSyncNow, isCloudConnected, isReady]);

  // In-app macOS keyboard shortcuts (Cmd+N, Cmd+1/2/3, Cmd+,, Cmd+R)
  useEffect(() => {
    if (!isReady) return;
    const onKeyDown = (e) => {
      if (!e.metaKey) return;
      if (quickAddOpen) return;
      const key = e.key.toLowerCase();
      if (key === 'n') {
        e.preventDefault();
        setQuickAddOpen(true);
      } else if (key === '1') {
        e.preventDefault();
        setActiveTab('review');
      } else if (key === '2') {
        e.preventDefault();
        setActiveTab('list');
      } else if (key === '3') {
        e.preventDefault();
        setActiveTab('stats');
      } else if (key === '4' || e.key === ',') {
        e.preventDefault();
        setActiveTab('settings');
      } else if (key === 'r') {
        e.preventDefault();
        handleSyncNow(!isCloudConnected);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSyncNow, isCloudConnected, isReady, quickAddOpen]);

  const handleToggleUiLang = async (nextLang) => {
    if (!appState?.config) return;
    const next = await api.saveConfig({ ...appState.config, uiLang: nextLang });
    setAppState(next);
    if (next?.stats?.isCloudConnected) {
      api.syncProfileToCloud(import.meta.env.VITE_PROFILE_API_URL || '').catch(() => {});
    }
  };

  const handleChangeSpellingMode = async (nextMode) => {
    if (!appState?.config) return;
    const next = await api.saveConfig({ ...appState.config, spellingMode: nextMode });
    setAppState(next);
  };

  const handleQuickAddSubmit = async (input) => {
    const saved = await api.addWord({ ...input, lang });
    showToast(getT(uiLang).toasts.wordAdded(saved.word));
  };

  const handleGoogleSignIn = useCallback(
    async (overrideClientId) => {
      const clientId = String(overrideClientId || googleClientId || '').trim();
      setSigningIn(true);
      setAuthError('');
      try {
        const redirectPort = Number(import.meta.env.VITE_GOOGLE_REDIRECT_PORT) || undefined;
        const profileApiUrl = import.meta.env.VITE_PROFILE_API_URL || undefined;
        const next = await api.signInWithGoogleOAuth(
          clientId,
          appState?.config?.gasUrl || '',
          { redirectPort, profileApiUrl }
        );
        writeOfflineMode(false);
        setOfflineMode(false);
        setAppState(next);

        if (next?.stats?.isCloudConnected) {
          setActiveTab('review');
          showToast(getT(next?.config?.uiLang || uiLang).toasts.signedInOk(next?.authSession?.email));
          handleSyncNow();
        }
      } catch (err) {
        setAuthError(String(err) || getT(uiLang).auth.signInFailed);
      } finally {
        setSigningIn(false);
      }
    },
    [appState?.config?.gasUrl, googleClientId, handleSyncNow, showToast, uiLang]
  );

  const handleCompleteGasSetup = useCallback(
    async (rawUrl) => {
      setConnectingUrl(true);
      setAuthError('');
      try {
        const profileApiUrl = import.meta.env.VITE_PROFILE_API_URL || undefined;
        const next = await api.completeGasSetup(rawUrl, profileApiUrl);
        writeOfflineMode(false);
        setOfflineMode(false);
        setAppState(next);
        setActiveTab('review');
        showToast(getT(uiLang).toasts.testOk(next?.authSession?.email));
        handleSyncNow();
      } catch (err) {
        setAuthError(String(err));
      } finally {
        setConnectingUrl(false);
      }
    },
    [handleSyncNow, showToast, uiLang]
  );

  const handleSignOut = useCallback(async () => {
    const next = await api.signOut(false);
    writeOfflineMode(false);
    setOfflineMode(false);
    setAuthError('');
    setAppState(next);
    await reloadLocalData();
  }, [reloadLocalData]);

  const handleContinueOffline = useCallback(() => {
    writeOfflineMode(true);
    setOfflineMode(true);
    setAuthError('');
    setActiveTab('review');
  }, []);

  const handleSwitchToOffline = useCallback(() => {
    writeOfflineMode(true);
    setOfflineMode(true);
    setAuthError('');
  }, []);

  const handleOpenSignIn = useCallback(() => {
    writeOfflineMode(false);
    setOfflineMode(false);
    setAuthError('');
  }, []);

  return (
    <div className="fixed inset-0 flex flex-col overflow-hidden bg-[var(--nw-bg)] text-[var(--nw-ink)]">
      <TitlebarNav
        activeTab={activeTab}
        onNavigate={setActiveTab}
        uiLang={uiLang}
        onToggleUiLang={handleToggleUiLang}
        dueCount={dueWords.length}
        isCloudConnected={isCloudConnected}
        syncing={syncing}
        onSync={() => handleSyncNow()}
        onOpenQuickAdd={() => setQuickAddOpen(true)}
        authSession={authSession}
        onOpenAccount={() => setActiveTab('settings')}
        onOpenSignIn={handleOpenSignIn}
        showNavLinks={isReady}
      />

      <main
        className={`min-h-0 flex-1 overscroll-none px-6 py-6 ${
          isReady && activeTab === 'list'
            ? 'flex flex-col overflow-hidden'
            : 'overflow-y-auto scroll-pt-4'
        }`}
      >
        <div
          className={`mx-auto w-full max-w-5xl ${
            isReady && activeTab === 'list' ? 'flex min-h-0 flex-1 flex-col' : ''
          }`}
        >
          {appState === null ? (
            <div className="mx-auto mt-16 max-w-md space-y-3 rounded-2xl border border-stone-200 bg-white p-8 shadow-xs">
              <div className="h-6 w-40 rounded-lg bg-stone-100 motion-safe:animate-pulse" />
              <div className="h-4 w-full rounded-lg bg-stone-100 motion-safe:animate-pulse" />
              <div className="h-4 w-2/3 rounded-lg bg-stone-100 motion-safe:animate-pulse" />
            </div>
          ) : !isReady ? (
            <AuthGate
              authSession={authSession}
              googleClientId={googleClientId}
              uiLang={uiLang}
              signingIn={signingIn}
              connectingUrl={connectingUrl}
              authError={authError}
              onSignInGoogle={handleGoogleSignIn}
              onClearError={() => setAuthError('')}
              onSubmitGasUrl={handleCompleteGasSetup}
              onSignOut={handleSignOut}
              onContinueOffline={handleContinueOffline}
            />
          ) : (
            <>
              {activeTab === 'review' && (
                <ReviewView
                  allWords={allWords}
                  dueWords={dueWords}
                  lang={lang}
                  uiLang={uiLang}
                  spellingMode={spellingMode}
                  sm2Speed={sm2Speed}
                  shortcutsDisabled={quickAddOpen}
                  onChangeSpellingMode={handleChangeSpellingMode}
                  onReviewed={reloadLocalData}
                  onOpenQuickAdd={() => setQuickAddOpen(true)}
                  clusterPracticeWords={clusterPracticeWords}
                  onClearClusterPractice={() => setClusterPracticeWords(null)}
                />
              )}

              {activeTab === 'list' && (
                <VocabularyView
                  lang={lang}
                  uiLang={uiLang}
                  totalCount={allWords.length}
                  isCloudConnected={isCloudConnected}
                  allWords={allWords}
                  dueWords={dueWords}
                  syncing={syncing}
                  onRefresh={() => handleSyncNow(!isCloudConnected)}
                  onMutated={reloadLocalData}
                  onOpenQuickAdd={() => setQuickAddOpen(true)}
                  onQuickAddWord={handleQuickAddSubmit}
                  onPracticeCluster={(clusterWords) => {
                    setClusterPracticeWords(clusterWords);
                    setActiveTab('review');
                  }}
                  onToast={showToast}
                />
              )}

              {activeTab === 'stats' && (
                <StatsView lang={lang} uiLang={uiLang} onToast={showToast} />
              )}

              {activeTab === 'settings' && (
                <SettingsView
                  appState={appState}
                  uiLang={uiLang}
                  syncing={syncing}
                  onStateUpdated={(next) => {
                    setAppState(next);
                    reloadLocalData();
                  }}
                  onSyncNow={handleSyncNow}
                  onSignOut={handleSignOut}
                  onSwitchToOffline={handleSwitchToOffline}
                  onToast={showToast}
                />
              )}
            </>
          )}
        </div>
      </main>

      <QuickAddModal
        open={quickAddOpen}
        uiLang={uiLang}
        initialData={quickAddInitial}
        onClose={() => {
          setQuickAddOpen(false);
          setQuickAddInitial(null);
        }}
        onSubmit={handleQuickAddSubmit}
      />

      {toast && (
        <div
          role={toast.tone === 'error' ? 'alert' : 'status'}
          aria-live={toast.tone === 'error' ? 'assertive' : 'polite'}
          className="pointer-events-auto fixed right-5 bottom-5 z-50 max-w-md"
        >
          <div
            className={`flex items-start gap-2.5 rounded-xl border px-4 py-2.5 text-xs font-semibold shadow-lg ${
              toast.tone === 'error'
                ? 'border-rose-200 bg-rose-50 text-rose-800'
                : 'border-stone-200 bg-stone-900 text-white'
            }`}
          >
            <span className="nw-selectable min-w-0 flex-1 break-words leading-relaxed">
              {toast.message}
            </span>
            <button
              type="button"
              onClick={() => setToast(null)}
              aria-label={getT(uiLang).toasts.dismissAria}
              className={`-mr-1 -my-0.5 inline-flex min-h-6 min-w-6 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors ${
                toast.tone === 'error'
                  ? 'text-rose-700 hover:bg-rose-100'
                  : 'opacity-75 hover:opacity-100'
              }`}
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
