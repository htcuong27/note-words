import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { LazyMotion, MotionConfig, domAnimation, m } from 'motion/react';
import { Loader2 } from 'lucide-react';
import Navbar from './components/Navbar';
import ReviewPage from './pages/ReviewPage';

const AuthGate = lazy(() => import('./components/AuthGate'));
const loadVocabularyListPage = () => import('./pages/VocabularyListPage');
const loadStatsPage = () => import('./pages/StatsPage');
const loadSettingsPage = () => import('./pages/SettingsPage');
const VocabularyListPage = lazy(loadVocabularyListPage);
const StatsPage = lazy(loadStatsPage);
const SettingsPage = lazy(loadSettingsPage);

const TAB_ORDER = ['review', 'list', 'stats', 'settings'];

function getTabFromHash() {
  if (typeof window === 'undefined') return 'review';
  const cleaned = window.location.hash.replace(/^#\/?/, '').trim().toLowerCase();
  return TAB_ORDER.includes(cleaned) ? cleaned : 'review';
}

const TAB_TRANSITION = {
  duration: 0.16,
  ease: [0.22, 1, 0.36, 1],
};
import {
  STORAGE_KEYS,
  clearWordsCache,
  getApiUrl,
  getCurrentLang,
  getUiLang,
  getUiLangUpdatedAt,
  hasStoredUiLang,
  patchCachedWord,
  setApiUrl,
  setCurrentLang,
  setUiLang,
  verifyAuthSession,
} from './utils/api';
import {
  AUTH_STORAGE_KEYS,
  clearAuthSession,
  getAuthSession,
  getGoogleClientId,
  hasAuthToken,
  parseJwtPayload,
  saveAuthSessionFromIdToken,
  saveRefreshedSession,
  shouldRenewSession,
  subscribeAuthChange,
  updateSessionProfileToken,
} from './utils/auth';
import { fetchUserProfile, saveUserProfile } from './utils/profileApi';
import {
  D1_STORAGE_KEYS,
  getSyncBackend,
  setSyncBackend,
} from './utils/d1Sync';
import {
  notifyExtensionUiLang,
  requestExtensionUiLang,
  subscribeExtensionReviewUpdated,
  subscribeExtensionUiLang,
} from './utils/extensionBridge';
import { getTranslations } from './utils/i18n';
import {
  applyTheme,
  getTheme,
  setTheme,
  subscribeSystemTheme,
} from './utils/theme';

export default function App() {
  const [[activePage, tabDirection], setPageState] = useState(() => [
    getTabFromHash(),
    1,
  ]);
  const [apiUrl, setApiUrlState] = useState(() => getApiUrl());

  const handleNavigate = useCallback((nextPage) => {
    const validPage = TAB_ORDER.includes(nextPage) ? nextPage : 'review';
    if (typeof window !== 'undefined') {
      const targetHash = `#/${validPage}`;
      if (window.location.hash !== targetHash) {
        window.location.hash = targetHash;
      }
    }
    setPageState(([prevPage]) => {
      if (prevPage === validPage) return [prevPage, 0];
      const prevIdx = TAB_ORDER.indexOf(prevPage);
      const nextIdx = TAB_ORDER.indexOf(validPage);
      return [validPage, nextIdx >= prevIdx ? 1 : -1];
    });
  }, []);

  // Sync tab state with browser Back/Forward hash navigation
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!window.location.hash) {
      window.history.replaceState(null, '', `#/${getTabFromHash()}`);
    }
    const handleHashChange = () => {
      const nextPage = getTabFromHash();
      setPageState(([prevPage]) => {
        if (prevPage === nextPage) return [prevPage, 0];
        const prevIdx = TAB_ORDER.indexOf(prevPage);
        const nextIdx = TAB_ORDER.indexOf(nextPage);
        return [nextPage, nextIdx >= prevIdx ? 1 : -1];
      });
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const handlePrefetchTab = useCallback((tabId) => {
    if (tabId === 'list') loadVocabularyListPage();
    if (tabId === 'stats') loadStatsPage();
    if (tabId === 'settings') loadSettingsPage();
  }, []);
  const googleClientId = getGoogleClientId();
  const [authSession, setAuthSessionState] = useState(() => getAuthSession());
  const [signingIn, setSigningIn] = useState(false);
  const [connectingUrl, setConnectingUrl] = useState(false);
  const [authError, setAuthError] = useState('');
  const [currentLang, setCurrentLangState] = useState(() => getCurrentLang());
  const [uiLang, setUiLangState] = useState(() => getUiLang());
  const [syncBackend, setSyncBackendState] = useState(() => getSyncBackend());
  const [theme, setThemeState] = useState(() => getTheme());
  const profilePullKeyRef = useRef('');

  useEffect(() => {
    applyTheme(theme);
    if (theme !== 'system') return undefined;
    return subscribeSystemTheme(() => applyTheme('system'));
  }, [theme]);

  const handleChangeTheme = useCallback((nextTheme) => {
    const saved = setTheme(nextTheme);
    setThemeState(saved);
  }, []);

  useEffect(() => {
    document.documentElement.lang = uiLang;
  }, [uiLang]);

  // Subscribe to auth state changes (same tab + cross-tab storage sync)
  useEffect(() => {
    const unsubscribeAuth = subscribeAuthChange((nextSession) => {
      setAuthSessionState(nextSession);
    });

    const handleAuthStorage = (event) => {
      if (event.key === null || event.key === AUTH_STORAGE_KEYS.AUTH_SESSION) {
        const nextSession = getAuthSession();
        setAuthSessionState(nextSession);
        setApiUrlState(nextSession ? getApiUrl(nextSession.email) : '');
      }
      if (
        event.key === STORAGE_KEYS.GAS_URL ||
        event.key === STORAGE_KEYS.GAS_URLS_BY_EMAIL
      ) {
        setApiUrlState(getApiUrl());
      }
      if (event.key === D1_STORAGE_KEYS.SYNC_BACKEND) {
        setSyncBackendState(getSyncBackend());
      }
    };
    window.addEventListener('storage', handleAuthStorage);

    return () => {
      unsubscribeAuth();
      window.removeEventListener('storage', handleAuthStorage);
    };
  }, []);

  // Bidirectional UI language sync with Chrome Extension and other Web App tabs
  useEffect(() => {
    const unsubscribeExt = subscribeExtensionUiLang({
      onState: ({ uiLang: extLang, updatedAt: extUpdatedAt, hasStoredValue }) => {
        const webHasStored = hasStoredUiLang();
        const webLang = getUiLang();
        const webUpdatedAt = getUiLangUpdatedAt();

        if (hasStoredValue && !webHasStored) {
          const saved = setUiLang(extLang, extUpdatedAt || Date.now());
          setUiLangState(saved);
        } else if (!hasStoredValue && webHasStored) {
          notifyExtensionUiLang(webLang, webUpdatedAt || Date.now());
        } else if (hasStoredValue && webHasStored && extLang !== webLang) {
          if (extUpdatedAt >= webUpdatedAt) {
            const saved = setUiLang(extLang, extUpdatedAt || Date.now());
            setUiLangState(saved);
          } else {
            notifyExtensionUiLang(webLang, webUpdatedAt);
          }
        }
      },
      onChanged: ({ uiLang: extLang, updatedAt: extUpdatedAt }) => {
        const saved = setUiLang(extLang, extUpdatedAt);
        setUiLangState(saved);
      },
    });

    requestExtensionUiLang();

    const handleStorage = (event) => {
      if (event.key === STORAGE_KEYS.UI_LANG && event.newValue) {
        setUiLangState(event.newValue === 'en' ? 'en' : 'vi');
      }
    };
    window.addEventListener('storage', handleStorage);

    return () => {
      unsubscribeExt();
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  const handleChangeUiLang = (nextLang) => {
    const updatedAt = Date.now();
    const saved = setUiLang(nextLang, updatedAt);
    setUiLangState(saved);
    notifyExtensionUiLang(saved, updatedAt);

    if (
      (apiUrl || syncBackend === 'd1') &&
      (authSession?.profileToken || authSession?.idToken)
    ) {
      saveUserProfile({
        gasUrl: apiUrl || '',
        defaultLang: currentLang,
        uiLang: saved,
        syncBackend,
        idToken: authSession.idToken,
        profileToken: authSession.profileToken,
      })
        .then((synced) => {
          if (synced?.profileToken) {
            updateSessionProfileToken(synced.profileToken, synced.profileExp);
          }
        })
        .catch(() => {});
    }
  };

  const applyCloudProfile = useCallback((cloudProfile, emailHint = '') => {
    if (!cloudProfile) {
      return {
        savedUrl: '',
        effectiveLang: null,
        effectiveUiLang: null,
        effectiveBackend: null,
      };
    }

    let savedUrl = '';
    if (cloudProfile.gasUrl) {
      savedUrl = setApiUrl(cloudProfile.gasUrl, emailHint);
      setApiUrlState(savedUrl);
    }

    let effectiveBackend = null;
    if (
      cloudProfile.syncBackend === 'gas' ||
      cloudProfile.syncBackend === 'd1'
    ) {
      effectiveBackend = setSyncBackend(cloudProfile.syncBackend);
      setSyncBackendState(effectiveBackend);
    }

    let effectiveLang = null;
    if (cloudProfile.defaultLang) {
      effectiveLang = setCurrentLang(cloudProfile.defaultLang);
      setCurrentLangState(effectiveLang);
    }

    let effectiveUiLang = null;
    if (cloudProfile.uiLang === 'vi' || cloudProfile.uiLang === 'en') {
      const now = Date.now();
      effectiveUiLang = setUiLang(cloudProfile.uiLang, now);
      setUiLangState(effectiveUiLang);
      notifyExtensionUiLang(effectiveUiLang, now);
    }

    return { savedUrl, effectiveLang, effectiveUiLang, effectiveBackend };
  }, []);

  const handleGoogleCredential = useCallback(
    async (idToken) => {
      setSigningIn(true);
      setAuthError('');
      try {
        const claims = parseJwtPayload(idToken) || {};
        const decodedEmail = String(claims.email || '').trim().toLowerCase();

        // Fetch per-user GAS URL & preferences from Cloudflare D1 registry (if configured)
        const cloudRes = await fetchUserProfile({ idToken });
        const cloudProfile = cloudRes?.profile || null;
        const resolvedEmail = cloudRes?.email || decodedEmail;
        const localUrl = getApiUrl(resolvedEmail);
        const resolvedUrl = cloudProfile?.gasUrl || localUrl;

        let authResult = null;
        if (resolvedUrl) {
          authResult = await verifyAuthSession({ url: resolvedUrl, idToken });
        }

        const saved = saveAuthSessionFromIdToken(idToken, authResult, cloudRes);
        if (cloudRes) {
          profilePullKeyRef.current = saved?.email || resolvedEmail || 'authenticated';
        }
        setAuthSessionState(saved);

        const applied = applyCloudProfile(
          cloudProfile,
          saved?.email || resolvedEmail
        );

        if (resolvedUrl) {
          const savedUrl = setApiUrl(resolvedUrl, saved?.email || resolvedEmail);
          setApiUrlState(savedUrl);

          // Backfill cloud registry if user already had a local GAS URL but no D1 record yet
          if (!cloudProfile?.gasUrl && cloudRes?.profileToken) {
            saveUserProfile({
              gasUrl: savedUrl,
              defaultLang: applied.effectiveLang || currentLang,
              uiLang: applied.effectiveUiLang || uiLang,
              syncBackend: applied.effectiveBackend || getSyncBackend(),
              profileToken: cloudRes.profileToken,
            }).then((synced) => {
              if (synced?.profileToken) {
                updateSessionProfileToken(synced.profileToken, synced.profileExp);
              }
            });
          }
        } else {
          setApiUrlState('');
        }
      } catch (err) {
        clearAuthSession();
        setApiUrlState('');
        setAuthError(
          err?.message || getTranslations(uiLang).auth.signInFailed
        );
      } finally {
        setSigningIn(false);
      }
    },
    [applyCloudProfile, currentLang, uiLang]
  );

  const handleCompleteGasSetup = useCallback(
    async (rawUrl) => {
      const trimmedUrl = String(rawUrl || '').trim();
      if (!trimmedUrl || !hasAuthToken(authSession)) return;
      setConnectingUrl(true);
      setAuthError('');
      try {
        const authResult = await verifyAuthSession({
          url: trimmedUrl,
          idToken: authSession.idToken,
          sessionToken: authSession.sessionToken,
        });
        const savedSession = saveAuthSessionFromIdToken(
          authSession.idToken,
          authResult
        );
        setAuthSessionState(savedSession);
        const savedUrl = setApiUrl(trimmedUrl, savedSession?.email);
        setApiUrlState(savedUrl);

        // Persist user's GAS URL to Cloudflare D1 registry (non-fatal if D1 not configured)
        const synced = await saveUserProfile({
          gasUrl: savedUrl,
          defaultLang: currentLang,
          uiLang,
          syncBackend,
          idToken: authSession.idToken,
          profileToken: authSession.profileToken,
        });
        if (synced?.profileToken) {
          updateSessionProfileToken(synced.profileToken, synced.profileExp);
        }

        handleNavigate('review');
      } catch (err) {
        setAuthError(
          err?.message || getTranslations(uiLang).settings.testFail
        );
      } finally {
        setConnectingUrl(false);
      }
    },
    [authSession, currentLang, syncBackend, uiLang]
  );

  const handleSignOut = useCallback(() => {
    clearWordsCache();
    clearAuthSession();
    setApiUrlState('');
    setAuthError('');
  }, []);

  const handleSaveSettings = ({
    url,
    lang,
    uiLanguage,
    syncBackend: nextBackend,
  }) => {
    const savedUrl = setApiUrl(url, authSession?.email);
    const savedLang = setCurrentLang(lang);
    setApiUrlState(savedUrl);
    setCurrentLangState(savedLang);
    const nextUiLang = uiLanguage || uiLang;
    if (uiLanguage) {
      handleChangeUiLang(uiLanguage);
    }
    const resolvedBackend =
      nextBackend === 'd1' || nextBackend === 'gas'
        ? setSyncBackend(nextBackend)
        : getSyncBackend();
    setSyncBackendState(resolvedBackend);

    if (
      (savedUrl || resolvedBackend === 'd1') &&
      (authSession?.profileToken || authSession?.idToken)
    ) {
      saveUserProfile({
        gasUrl: savedUrl,
        defaultLang: savedLang,
        uiLang: nextUiLang,
        syncBackend: resolvedBackend,
        idToken: authSession.idToken,
        profileToken: authSession.profileToken,
      }).then((synced) => {
        if (synced?.profileToken) {
          updateSessionProfileToken(synced.profileToken, synced.profileExp);
        }
      });
    }
  };

  const isAuthenticated = hasAuthToken(authSession);
  const isReady = isAuthenticated && (syncBackend === 'd1' || Boolean(apiUrl));
  const renewAttemptedRef = useRef('');

  // Pull /api/profile on startup/mount when authenticated to sync syncBackend, gasUrl, defaultLang & uiLang
  useEffect(() => {
    const hasProfileAuth = Boolean(
      authSession?.profileToken || authSession?.idToken
    );
    if (!hasProfileAuth) {
      profilePullKeyRef.current = '';
      return undefined;
    }
    const pullKey = authSession?.email || 'authenticated';
    if (profilePullKeyRef.current === pullKey) return undefined;

    let active = true;
    fetchUserProfile({
      profileToken: authSession.profileToken,
      idToken: authSession.idToken,
    })
      .then((cloudRes) => {
        if (!active || !cloudRes) return;
        profilePullKeyRef.current = pullKey;
        if (cloudRes.profileToken) {
          updateSessionProfileToken(cloudRes.profileToken, cloudRes.profileExp);
        }
        applyCloudProfile(cloudRes.profile, cloudRes.email || authSession.email);
      })
      .catch(() => {
        // Non-fatal: keep local storage preferences when offline
      });

    return () => {
      active = false;
    };
  }, [
    applyCloudProfile,
    authSession?.email,
    authSession?.idToken,
    authSession?.profileToken,
  ]);

  // Silently upgrade legacy 1-hour idToken sessions or slide-renew expiring 30-day sessions
  useEffect(() => {
    if (!isReady || !apiUrl || !shouldRenewSession(authSession)) return;
    const attemptKey = `${apiUrl}::${authSession.sessionToken || authSession.idToken}`;
    if (renewAttemptedRef.current === attemptKey) return;
    renewAttemptedRef.current = attemptKey;

    verifyAuthSession({
      url: apiUrl,
      idToken: authSession.idToken,
      sessionToken: authSession.sessionToken,
    })
      .then((authResult) => {
        if (authResult?.sessionToken) {
          saveRefreshedSession(authResult, authSession);
        }
      })
      .catch(() => {
        // Non-fatal: UNAUTHORIZED is already handled by parseGasResponse
      });
  }, [isReady, apiUrl, authSession]);

  // Keep local words cache in sync when Chrome Extension pushes EXT_REVIEW_UPDATED
  useEffect(() => {
    if (!apiUrl) return;
    return subscribeExtensionReviewUpdated(({ id, patch, sheetLang }) => {
      if (!id || !patch) return;
      patchCachedWord({
        id,
        patch,
        lang: sheetLang || currentLang,
        url: apiUrl,
      });
    });
  }, [apiUrl, currentLang]);

  return (
    <LazyMotion features={domAnimation} strict>
      <MotionConfig reducedMotion="user">
        <div data-ui-lang={uiLang} className="fixed inset-0 flex flex-col overflow-hidden bg-[#FAF8F4] text-stone-900">
          <Navbar
            activePage={activePage}
            onNavigate={handleNavigate}
            onPrefetchTab={handlePrefetchTab}
            uiLang={uiLang}
            onChangeUiLang={handleChangeUiLang}
            theme={theme}
            onChangeTheme={handleChangeTheme}
            authSession={authSession}
            onSignOut={handleSignOut}
            showNavLinks={isReady}
          />

          <div className="min-h-0 flex-1 overflow-x-clip overflow-y-auto overscroll-y-none scroll-pt-6">
          <main className="mx-auto max-w-5xl px-4 py-6 sm:px-6 sm:py-8">
            {!isReady ? (
              <m.div
                key="auth-gate"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              >
                <Suspense
                  fallback={
                    <div
                      role="status"
                      aria-live="polite"
                      className="flex min-h-[240px] flex-col items-center justify-center gap-3 rounded-2xl border border-stone-200 bg-white text-stone-600"
                    >
                      <Loader2
                        className="h-7 w-7 animate-spin text-blue-700"
                        aria-hidden="true"
                      />
                      <span className="sr-only">
                        {getTranslations(uiLang).app.loadingView}
                      </span>
                    </div>
                  }
                >
                  <AuthGate
                    authSession={authSession}
                    googleClientId={googleClientId}
                    uiLang={uiLang}
                    signingIn={signingIn}
                    connectingUrl={connectingUrl}
                    authError={authError}
                    onCredential={handleGoogleCredential}
                    onAuthError={setAuthError}
                    onSubmitGasUrl={handleCompleteGasSetup}
                    onSignOut={handleSignOut}
                  />
                </Suspense>
              </m.div>
            ) : (
              <div>
                {/* Keep ReviewPage mounted so in-progress review session state survives tab switches */}
                <div className={activePage === 'review' ? '' : 'hidden'}>
                  <ReviewPage
                    apiUrl={apiUrl}
                    syncBackend={syncBackend}
                    currentLang={currentLang}
                    uiLang={uiLang}
                    userEmail={authSession?.email || ''}
                    isActive={activePage === 'review'}
                    onOpenSettings={() => handleNavigate('settings')}
                  />
                </div>

                {activePage !== 'review' && (
                  <m.div
                    key={activePage}
                    initial={{ opacity: 0, x: tabDirection >= 0 ? 16 : -16 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={TAB_TRANSITION}
                  >
                    <Suspense
                      fallback={
                        <div
                          role="status"
                          aria-live="polite"
                          className="flex min-h-[240px] flex-col items-center justify-center gap-3 rounded-2xl border border-stone-200 bg-white text-stone-600"
                        >
                          <Loader2
                            className="h-7 w-7 animate-spin text-blue-700"
                            aria-hidden="true"
                          />
                          <span className="sr-only">
                            {getTranslations(uiLang).app.loadingView}
                          </span>
                        </div>
                      }
                    >
                      {activePage === 'list' && (
                        <VocabularyListPage
                          apiUrl={apiUrl}
                          currentLang={currentLang}
                          uiLang={uiLang}
                          onOpenSettings={() => handleNavigate('settings')}
                        />
                      )}

                      {activePage === 'stats' && (
                        <StatsPage
                          apiUrl={apiUrl}
                          currentLang={currentLang}
                          uiLang={uiLang}
                          onOpenSettings={() => handleNavigate('settings')}
                        />
                      )}

                      {activePage === 'settings' && (
                        <SettingsPage
                          apiUrl={apiUrl}
                          authSession={authSession}
                          currentLang={currentLang}
                          uiLang={uiLang}
                          syncBackend={syncBackend}
                          onChangeSyncBackend={setSyncBackendState}
                          theme={theme}
                          onChangeTheme={handleChangeTheme}
                          onChangeUiLang={handleChangeUiLang}
                          onSaveSettings={handleSaveSettings}
                          onSignOut={handleSignOut}
                        />
                      )}
                    </Suspense>
                  </m.div>
                )}
              </div>
            )}
          </main>
          </div>
        </div>
      </MotionConfig>
    </LazyMotion>
  );
}
