import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  Cloud,
  Database,
  FolderOpen,
  KeyRound,
  Keyboard,
  Loader2,
  LogOut,
  RefreshCw,
  ScanText,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import GoogleSignInButton from './GoogleSignInButton';
import { api } from '../utils/tauriApi';
import { getT } from '../utils/i18n';

export default function SettingsView({
  appState,
  uiLang,
  syncing,
  onStateUpdated,
  onSyncNow,
  onSignOut,
  onToast,
}) {
  const t = getT(uiLang).settings;
  const scannerT = getT(uiLang).scanner;
  const reviewT = getT(uiLang).review;
  const toasts = getT(uiLang).toasts;

  const config = appState?.config || {};
  const auth = appState?.authSession || null;
  const stats = appState?.stats || {};

  const [gasUrl, setGasUrl] = useState(config.gasUrl || '');
  const [gasUrlError, setGasUrlError] = useState('');
  const [lang, setLang] = useState(config.lang || 'English');
  const [localUiLang, setLocalUiLang] = useState(config.uiLang || 'vi');
  const [spellingMode, setSpellingMode] = useState(config.spellingMode || 'fill');
  const [googleClientId, setGoogleClientId] = useState(
    config.googleClientId || import.meta.env.VITE_GOOGLE_CLIENT_ID || ''
  );
  const [rawToken, setRawToken] = useState('');

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [oauthLoading, setOauthLoading] = useState(false);
  const [tokenLoading, setTokenLoading] = useState(false);
  const [scannerStatus, setScannerStatus] = useState(null);
  const [scannerUpdating, setScannerUpdating] = useState(false);

  const loadScannerStatus = () => {
    api
      .getScannerStatus()
      .then((status) => setScannerStatus(status))
      .catch(() => {});
  };

  useEffect(() => {
    loadScannerStatus();
  }, []);

  const handleToggleScanner = async () => {
    const nextEnabled = !(scannerStatus?.enabled ?? config.scannerEnabled ?? true);
    setScannerUpdating(true);
    try {
      const updated = await api.setScannerEnabled(nextEnabled);
      setScannerStatus(updated);
      const nextState = await api.getAppState();
      onStateUpdated(nextState);
    } catch (err) {
      onToast?.(String(err), 'error');
    } finally {
      setScannerUpdating(false);
    }
  };

  const handleRequestAccessibility = async () => {
    try {
      await api.requestAccessibilityPermission();
      setTimeout(loadScannerStatus, 800);
    } catch {
      // Ignore
    }
  };

  useEffect(() => {
    setGasUrl(config.gasUrl || '');
    setLang(config.lang || 'English');
    setLocalUiLang(config.uiLang || 'vi');
    setSpellingMode(config.spellingMode || 'fill');
    if (config.googleClientId) {
      setGoogleClientId(config.googleClientId);
    }
  }, [config.gasUrl, config.lang, config.uiLang, config.spellingMode, config.googleClientId]);

  const validateOptionalGasUrl = (raw) => {
    const trimmed = raw.trim();
    if (!trimmed) return true;
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === 'https:';
    } catch {
      return false;
    }
  };

  const handleSave = async (e) => {
    e?.preventDefault();
    if (!validateOptionalGasUrl(gasUrl)) {
      setGasUrlError(t.invalidGasUrl);
      return;
    }
    setGasUrlError('');
    setSaving(true);
    try {
      const next = await api.saveConfig({
        ...config,
        gasUrl: gasUrl.trim(),
        lang: lang.trim() || 'English',
        uiLang: localUiLang,
        spellingMode,
        googleClientId: googleClientId.trim(),
      });
      onStateUpdated(next);
      if (gasUrl.trim() && auth) {
        api.syncProfileToCloud(import.meta.env.VITE_PROFILE_API_URL || '').catch(() => {});
      }
      onToast?.(t.savedToast);
    } catch (err) {
      onToast?.(String(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleTestConnection = async () => {
    setTesting(true);
    try {
      await api.saveConfig({
        ...config,
        gasUrl: gasUrl.trim(),
        lang,
        uiLang: localUiLang,
        spellingMode,
        googleClientId: googleClientId.trim(),
      });
      const sess = await api.testGasConnection(gasUrl.trim());
      const next = await api.getAppState();
      onStateUpdated(next);
      onToast?.(toasts.testOk(sess?.email));
    } catch (err) {
      onToast?.(String(err), 'error');
    } finally {
      setTesting(false);
    }
  };

  const handleGoogleOAuth = async () => {
    setOauthLoading(true);
    try {
      const redirectPort = Number(import.meta.env.VITE_GOOGLE_REDIRECT_PORT) || undefined;
      const profileApiUrl = import.meta.env.VITE_PROFILE_API_URL || undefined;
      const next = await api.signInWithGoogleOAuth(
        googleClientId.trim(),
        gasUrl.trim(),
        { redirectPort, profileApiUrl }
      );
      onStateUpdated(next);
      onToast?.(toasts.signedInOk(next?.authSession?.email));
      if (next?.stats?.isCloudConnected) {
        onSyncNow?.();
      }
    } catch (err) {
      onToast?.(String(err), 'error');
    } finally {
      setOauthLoading(false);
    }
  };

  const handleTokenSignIn = async () => {
    if (!rawToken.trim()) return;
    setTokenLoading(true);
    try {
      const sess = await api.signInWithToken(
        rawToken.trim(),
        gasUrl.trim(),
        import.meta.env.VITE_PROFILE_API_URL || undefined
      );
      setRawToken('');
      const next = await api.getAppState();
      onStateUpdated(next);
      onToast?.(toasts.signedInOk(sess?.email));
      if (next?.stats?.isCloudConnected) {
        onSyncNow?.();
      }
    } catch (err) {
      onToast?.(String(err), 'error');
    } finally {
      setTokenLoading(false);
    }
  };

  const handleSignOut = async () => {
    if (onSignOut) {
      await onSignOut();
      return;
    }
    const next = await api.signOut(false);
    onStateUpdated(next);
  };

  const lastSyncedLabel = config.lastSyncedAt
    ? new Date(config.lastSyncedAt * 1000).toLocaleString(
        uiLang === 'en' ? 'en-US' : 'vi-VN'
      )
    : t.neverSynced;

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-5 pb-8">
      <div>
        <h1 className="nw-headword text-2xl font-bold text-stone-900">{t.title}</h1>
        <p className="mt-1 text-sm text-stone-600">{t.subtitle}</p>
      </div>

      {/* General & Study Settings */}
      <form
        onSubmit={handleSave}
        className="rounded-2xl border border-stone-200 bg-white p-5 shadow-xs"
      >
        <h2 className="text-sm font-bold text-stone-900">{t.generalTitle}</h2>

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="min-w-0">
            <label
              htmlFor="settings-ui-lang"
              className="mb-1 block text-xs font-semibold text-stone-700"
            >
              {t.uiLangLabel}
            </label>
            <select
              id="settings-ui-lang"
              value={localUiLang}
              onChange={(e) => setLocalUiLang(e.target.value)}
              className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs font-medium text-stone-900 focus:border-blue-700 focus:outline-none"
            >
              <option value="vi">Tiếng Việt</option>
              <option value="en">English</option>
            </select>
          </div>

          <div className="min-w-0">
            <label
              htmlFor="settings-sheet-lang"
              className="mb-1 block text-xs font-semibold text-stone-700"
            >
              {t.sheetLangLabel}
            </label>
            <input
              id="settings-sheet-lang"
              type="text"
              maxLength={60}
              value={lang}
              onChange={(e) => setLang(e.target.value)}
              className="nw-selectable w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs font-medium text-stone-900 focus:border-blue-700 focus:outline-none"
            />
          </div>

          <div className="min-w-0">
            <label
              htmlFor="settings-spelling-mode"
              className="mb-1 block text-xs font-semibold text-stone-700"
            >
              {t.spellingModeLabel}
            </label>
            <select
              id="settings-spelling-mode"
              value={spellingMode}
              onChange={(e) => setSpellingMode(e.target.value)}
              className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs font-medium text-stone-900 focus:border-blue-700 focus:outline-none"
            >
              <option value="off">{reviewT.spellingOff}</option>
              <option value="fill">{reviewT.spellingFill}</option>
              <option value="full">{reviewT.spellingFull}</option>
            </select>
          </div>
        </div>

        {/* GAS URL */}
        <div className="mt-5 border-t border-stone-100 pt-5">
          <div className="flex items-center gap-2">
            <Cloud className="h-4 w-4 text-blue-700" aria-hidden="true" />
            <h2 className="text-sm font-bold text-stone-900">{t.cloudTitle}</h2>
          </div>
          <p className="mt-1 text-xs text-stone-600">{t.cloudDesc}</p>

          <div className="mt-3">
            <label
              htmlFor="settings-gas-url"
              className="mb-1 block text-xs font-semibold text-stone-700"
            >
              {t.gasUrlLabel}
            </label>
            <input
              id="settings-gas-url"
              type="url"
              value={gasUrl}
              aria-invalid={gasUrlError ? 'true' : 'false'}
              aria-describedby={gasUrlError ? 'settings-gas-url-error' : undefined}
              onChange={(e) => {
                setGasUrl(e.target.value);
                if (gasUrlError) setGasUrlError('');
              }}
              placeholder={t.gasUrlPlaceholder}
              className="nw-selectable w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2 font-mono text-xs text-stone-900 placeholder:text-stone-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/15 focus:outline-none"
            />
            {gasUrlError && (
              <p
                id="settings-gas-url-error"
                role="alert"
                className="mt-1.5 text-xs font-medium text-rose-700"
              >
                {gasUrlError}
              </p>
            )}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5" />
              )}
              <span>{t.saveGeneral}</span>
            </button>

            {gasUrl.trim() && auth && (
              <>
                <button
                  type="button"
                  onClick={handleTestConnection}
                  disabled={testing}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3.5 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50 disabled:opacity-60"
                >
                  {testing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-700" />
                  )}
                  <span>{t.testBtn}</span>
                </button>

                <button
                  type="button"
                  onClick={onSyncNow}
                  disabled={syncing}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-semibold text-blue-800 hover:bg-blue-100 disabled:opacity-60"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
                  <span>{t.syncNowBtn}</span>
                </button>
              </>
            )}
          </div>
        </div>
      </form>

      {/* Google Authentication */}
      <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-xs">
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-blue-700" />
          <h2 className="text-sm font-bold text-stone-900">{t.authTitle}</h2>
        </div>

        {auth ? (
          <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3">
            <div className="flex min-w-0 items-center gap-3">
              {auth.picture ? (
                <img
                  src={auth.picture}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="h-9 w-9 shrink-0 rounded-full object-cover ring-1 ring-emerald-200"
                />
              ) : (
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-blue-700 text-sm font-bold text-white uppercase">
                  {(auth.email || auth.name || 'G').charAt(0)}
                </span>
              )}
              <div className="min-w-0">
                <p className="text-xs font-medium text-emerald-800">{t.signedInAs}</p>
                <p className="nw-selectable truncate text-sm font-bold text-stone-900">
                  {auth.email || auth.name || 'Google Account'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-rose-50 hover:text-rose-700"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>{t.signOut}</span>
            </button>
          </div>
        ) : (
          <div className="mt-3 space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <GoogleSignInButton
                uiLang={uiLang}
                loading={oauthLoading}
                disabled={!googleClientId.trim()}
                onClick={handleGoogleOAuth}
              />
            </div>

            <details
              open={!googleClientId.trim()}
              className="group rounded-xl border border-stone-200 bg-[var(--nw-bg)] px-3.5 py-2.5"
            >
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-semibold text-stone-700">
                <span>{t.advancedAuthToggle}</span>
                <ChevronDown
                  className="h-4 w-4 shrink-0 text-stone-500 transition-transform group-open:rotate-180"
                  aria-hidden="true"
                />
              </summary>

              <div className="mt-3 space-y-3">
                <div>
                  <label
                    htmlFor="settings-oauth-client-id"
                    className="mb-1 block text-xs font-semibold text-stone-700"
                  >
                    {t.oauthClientIdLabel}
                  </label>
                  <input
                    id="settings-oauth-client-id"
                    type="text"
                    value={googleClientId}
                    onChange={(e) => setGoogleClientId(e.target.value)}
                    placeholder={t.oauthClientIdPlaceholder}
                    className="nw-selectable w-full rounded-xl border border-stone-300 bg-white px-3 py-2 font-mono text-xs text-stone-900 focus:border-blue-700 focus:outline-none"
                  />
                  <p className="mt-1.5 text-[11px] text-stone-500">
                    {t.redirectUriHint}{' '}
                    <code className="nw-selectable rounded bg-stone-200/70 px-1.5 py-0.5 font-mono text-[11px] text-stone-800">
                      http://127.0.0.1:{Number(import.meta.env.VITE_GOOGLE_REDIRECT_PORT) || 43821}/callback
                    </code>
                  </p>
                </div>

                <div className="flex items-center gap-3 text-[11px] font-medium text-stone-400">
                  <div className="h-px flex-1 bg-stone-200" />
                  <span>{t.orTokenDivider}</span>
                  <div className="h-px flex-1 bg-stone-200" />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <label htmlFor="settings-raw-token" className="sr-only">
                    {t.orTokenDivider}
                  </label>
                  <input
                    id="settings-raw-token"
                    type="password"
                    value={rawToken}
                    onChange={(e) => setRawToken(e.target.value)}
                    placeholder={t.tokenPlaceholder}
                    className="nw-selectable min-w-[220px] flex-1 rounded-xl border border-stone-300 bg-white px-3 py-2 font-mono text-xs text-stone-900 focus:border-blue-700 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={tokenLoading || !rawToken.trim()}
                    onClick={handleTokenSignIn}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-4 py-2 text-xs font-semibold text-stone-800 hover:bg-stone-50 disabled:opacity-50"
                  >
                    {tokenLoading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>{t.connectTokenBtn}</span>
                  </button>
                </div>
              </div>
            </details>
          </div>
        )}
      </div>

      {/* Cross-App Word Scanner (macOS, excludes browsers) */}
      <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-xs">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <ScanText className="h-4 w-4 text-blue-700" aria-hidden="true" />
              <h2 className="text-sm font-bold text-stone-900">{scannerT.title}</h2>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-stone-600">{scannerT.desc}</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={Boolean(scannerStatus?.enabled ?? config.scannerEnabled ?? true)}
            aria-label={scannerT.toggleLabel}
            disabled={scannerUpdating}
            onClick={handleToggleScanner}
            className={`relative mt-0.5 inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-60 ${
              (scannerStatus?.enabled ?? config.scannerEnabled ?? true)
                ? 'bg-blue-700'
                : 'bg-stone-300'
            }`}
          >
            <span
              className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow-xs transition-transform ${
                (scannerStatus?.enabled ?? config.scannerEnabled ?? true)
                  ? 'translate-x-5.5'
                  : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        {/* macOS Accessibility Permission Status */}
        <div
          className={`mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs ${
            scannerStatus?.accessibilityGranted
              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900'
              : 'border-amber-200 bg-amber-50/80 text-amber-950'
          }`}
        >
          <div className="flex items-center gap-2 font-semibold">
            {scannerStatus?.accessibilityGranted ? (
              <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
            ) : (
              <ShieldAlert className="h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
            )}
            <span>
              {scannerStatus?.accessibilityGranted
                ? scannerT.permissionGranted
                : scannerT.permissionMissing}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {!scannerStatus?.accessibilityGranted && (
              <button
                type="button"
                onClick={handleRequestAccessibility}
                className="cursor-pointer rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-stone-800"
              >
                {scannerT.grantPermissionBtn}
              </button>
            )}
            <button
              type="button"
              onClick={loadScannerStatus}
              className="cursor-pointer rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
            >
              {scannerT.recheckBtn}
            </button>
          </div>
        </div>

        <p className="mt-3 text-xs text-stone-600">{scannerT.hotkeyTip}</p>

        {Array.isArray(scannerStatus?.excludedBrowsers) &&
          scannerStatus.excludedBrowsers.length > 0 && (
            <div className="mt-3 border-t border-stone-100 pt-3">
              <p className="text-[11px] font-semibold text-stone-500">
                {scannerT.excludedLabel}
              </p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {scannerStatus.excludedBrowsers.map((browser) => (
                  <span
                    key={browser}
                    className="rounded-md border border-stone-200 bg-[var(--nw-bg)] px-2 py-0.5 text-[11px] font-medium text-stone-600"
                  >
                    {browser}
                  </span>
                ))}
              </div>
            </div>
          )}
      </div>

      {/* Rust Engine & SQLite Stats */}
      <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-blue-700" />
            <h2 className="text-sm font-bold text-stone-900">{t.engineTitle}</h2>
          </div>
          <button
            type="button"
            onClick={() => api.revealDataFolder().catch(() => {})}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-stone-200 bg-[var(--nw-bg)] px-2.5 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
          >
            <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t.openDataFolder}</span>
          </button>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            [t.totalWords, stats.totalWords ?? 0],
            [t.dueWords, stats.dueWords ?? 0],
            [t.cachedIpa, stats.cachedPhonetics ?? 0],
            [t.pendingOps, stats.pendingOps ?? 0],
          ].map(([label, val]) => (
            <div
              key={label}
              className="rounded-xl border border-stone-100 bg-[var(--nw-bg)] px-3 py-2.5"
            >
              <p className="text-[11px] font-medium text-stone-500">{label}</p>
              <p className="mt-0.5 text-xl font-bold text-stone-900 nw-tabular">{val}</p>
            </div>
          ))}
        </div>

        <p className="mt-3 text-xs text-stone-500">
          <span className="font-semibold text-stone-700">{t.lastSynced}:</span>{' '}
          {lastSyncedLabel}
        </p>
      </div>

      {/* Keyboard Shortcuts Reference */}
      <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-xs">
        <div className="flex items-center gap-2">
          <Keyboard className="h-4 w-4 text-blue-700" />
          <h2 className="text-sm font-bold text-stone-900">{t.shortcutsTitle}</h2>
        </div>
        <div className="mt-3 divide-y divide-stone-100 text-xs">
          {t.shortcuts.map(([keys, desc]) => (
            <div key={keys} className="flex items-center justify-between gap-4 py-2">
              <span className="text-stone-700">{desc}</span>
              <kbd className="shrink-0 rounded-md border border-stone-200 bg-stone-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-stone-800">
                {keys}
              </kbd>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
