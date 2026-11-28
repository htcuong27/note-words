import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import Navbar from './components/Navbar';
import AuthGate from './components/AuthGate';
import ReviewPage from './pages/ReviewPage';

const VocabularyListPage = lazy(() => import('./pages/VocabularyListPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
import {
  STORAGE_KEYS,
  clearWordsCache,
  getApiUrl,
  getCurrentLang,
  getUiLang,
  getUiLangUpdatedAt,
  hasStoredUiLang,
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
  saveAuthSessionFromIdToken,
  subscribeAuthChange,
} from './utils/auth';
import {
  notifyExtensionUiLang,
  requestExtensionUiLang,
  subscribeExtensionUiLang,
} from './utils/extensionBridge';
import { getTranslations } from './utils/i18n';

export default function App() {
  const [activePage, setActivePage] = useState('review');
  const [apiUrl, setApiUrlState] = useState(() => getApiUrl());
  const googleClientId = getGoogleClientId();
  const [authSession, setAuthSessionState] = useState(() => getAuthSession());
  const [signingIn, setSigningIn] = useState(false);
  const [connectingUrl, setConnectingUrl] = useState(false);
  const [authError, setAuthError] = useState('');
  const [currentLang, setCurrentLangState] = useState(() => getCurrentLang());
  const [uiLang, setUiLangState] = useState(() => getUiLang());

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
        setAuthSessionState(getAuthSession());
      }
      if (event.key === STORAGE_KEYS.GAS_URL) {
        setApiUrlState(getApiUrl());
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
  };

  const handleGoogleCredential = useCallback(
    async (idToken) => {
      setSigningIn(true);
      setAuthError('');
      try {
        let serverUser = null;
        if (apiUrl) {
          serverUser = await verifyAuthSession({ url: apiUrl, idToken });
        }
        const saved = saveAuthSessionFromIdToken(idToken, serverUser);
        setAuthSessionState(saved);
      } catch (err) {
        clearAuthSession();
        setAuthError(
          err?.message || getTranslations(uiLang).auth.signInFailed
        );
      } finally {
        setSigningIn(false);
      }
    },
    [apiUrl, uiLang]
  );

  const handleCompleteGasSetup = useCallback(
    async (rawUrl) => {
      const trimmedUrl = String(rawUrl || '').trim();
      if (!trimmedUrl || !authSession?.idToken) return;
      setConnectingUrl(true);
      setAuthError('');
      try {
        const serverUser = await verifyAuthSession({
          url: trimmedUrl,
          idToken: authSession.idToken,
        });
        const savedSession = saveAuthSessionFromIdToken(
          authSession.idToken,
          serverUser
        );
        setAuthSessionState(savedSession);
        const savedUrl = setApiUrl(trimmedUrl);
        setApiUrlState(savedUrl);
        setActivePage('review');
      } catch (err) {
        setAuthError(
          err?.message || getTranslations(uiLang).settings.testFail
        );
      } finally {
        setConnectingUrl(false);
      }
    },
    [authSession, uiLang]
  );

  const handleSignOut = useCallback(() => {
    clearWordsCache();
    clearAuthSession();
    setAuthError('');
  }, []);

  const handleSaveSettings = ({ url, lang, uiLanguage }) => {
    const savedUrl = setApiUrl(url);
    const savedLang = setCurrentLang(lang);
    setApiUrlState(savedUrl);
    setCurrentLangState(savedLang);
    if (uiLanguage) {
      handleChangeUiLang(uiLanguage);
    }
  };

  const isAuthenticated = Boolean(authSession?.idToken);
  const isReady = isAuthenticated && Boolean(apiUrl);

  return (
    <div data-ui-lang={uiLang} className="min-h-dvh bg-slate-50 text-slate-900">
      <Navbar
        activePage={activePage}
        onNavigate={setActivePage}
        uiLang={uiLang}
        onChangeUiLang={handleChangeUiLang}
        authSession={authSession}
        onSignOut={handleSignOut}
        showNavLinks={isReady}
      />

      <main className="mx-auto max-w-5xl px-4 py-6 sm:px-6 sm:py-8">
        {!isReady ? (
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
        ) : (
          <>
            {activePage === 'review' && (
              <ReviewPage
                apiUrl={apiUrl}
                currentLang={currentLang}
                uiLang={uiLang}
                userEmail={authSession?.email || ''}
                onOpenSettings={() => setActivePage('settings')}
              />
            )}

            <Suspense
              fallback={
                <div className="flex min-h-[240px] items-center justify-center rounded-2xl border border-slate-200 bg-white">
                  <Loader2
                    className="h-7 w-7 animate-spin text-blue-600"
                    aria-hidden="true"
                  />
                </div>
              }
            >
              {activePage === 'list' && (
                <VocabularyListPage
                  apiUrl={apiUrl}
                  currentLang={currentLang}
                  uiLang={uiLang}
                  onOpenSettings={() => setActivePage('settings')}
                />
              )}

              {activePage === 'settings' && (
                <SettingsPage
                  apiUrl={apiUrl}
                  authSession={authSession}
                  currentLang={currentLang}
                  uiLang={uiLang}
                  onChangeUiLang={handleChangeUiLang}
                  onSaveSettings={handleSaveSettings}
                  onSignOut={handleSignOut}
                />
              )}
            </Suspense>
          </>
        )}
      </main>
    </div>
  );
}
