import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Database,
  Globe,
  Loader2,
  LogOut,
  PlugZap,
  Save,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import { SUPPORTED_LANGUAGES, getWords } from '../utils/api';
import { getAiConfig, setAiConfig, testAiConnection } from '../utils/aiClient';
import {
  clearD1Cursor,
  getMirrorStatus,
  getSyncBackend,
  migrateGasWordsToD1,
  setSyncBackend,
  triggerGasMirror,
} from '../utils/d1Sync';
import { updateSessionProfileToken } from '../utils/auth';
import { saveUserProfile } from '../utils/profileApi';
import { getGasUrlValidationMessage } from '../utils/gasUrl';
import { UI_LANGUAGES, getTranslations } from '../utils/i18n';
import { SM2_MODES, getSm2Mode, setSm2Mode } from '../utils/sm2';
import { THEMES } from '../utils/theme';

export default function SettingsPage({
  apiUrl,
  authSession = null,
  currentLang,
  uiLang = 'vi',
  syncBackend: syncBackendProp,
  onChangeSyncBackend,
  theme = THEMES.SYSTEM,
  onChangeTheme,
  onChangeUiLang,
  onSaveSettings,
  onSignOut,
}) {
  const [urlInput, setUrlInput] = useState(apiUrl || '');
  const [langInput, setLangInput] = useState(currentLang || 'English');
  const [urlError, setUrlError] = useState('');
  const [savedNotice, setSavedNotice] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const [sm2Mode, setSm2ModeState] = useState(() => getSm2Mode());
  const [aiConfig, setAiConfigState] = useState(() => getAiConfig());
  const [aiTesting, setAiTesting] = useState(false);
  const [aiTestResult, setAiTestResult] = useState(null);
  const [aiSavedNotice, setAiSavedNotice] = useState(false);
  const [syncBackend, setSyncBackendState] = useState(() =>
    syncBackendProp === 'd1' || syncBackendProp === 'gas'
      ? syncBackendProp
      : getSyncBackend()
  );

  useEffect(() => {
    if (syncBackendProp === 'd1' || syncBackendProp === 'gas') {
      setSyncBackendState(syncBackendProp);
    }
  }, [syncBackendProp]);
  const [migrating, setMigrating] = useState(false);
  const [migrateStatus, setMigrateStatus] = useState(null);
  const [mirrorInfo, setMirrorInfo] = useState(null);
  const [mirrorEnabled, setMirrorEnabled] = useState(true);
  const [mirrorSecretInput, setMirrorSecretInput] = useState('');
  const [mirrorSaving, setMirrorSaving] = useState(false);
  const [mirrorSyncing, setMirrorSyncing] = useState(false);
  const [mirrorNotice, setMirrorNotice] = useState(null);
  const urlInputRef = useRef(null);
  const savedNoticeTimerRef = useRef(null);

  useEffect(() => {
    let active = true;
    if (!authSession?.profileToken && !authSession?.idToken) return () => {};
    getMirrorStatus()
      .then((res) => {
        if (!active || !res?.mirror) return;
        setMirrorInfo(res.mirror);
        setMirrorEnabled(Boolean(res.mirror.enabled));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [authSession?.profileToken, authSession?.idToken]);

  useEffect(() => {
    return () => {
      if (savedNoticeTimerRef.current !== null) {
        clearTimeout(savedNoticeTimerRef.current);
      }
    };
  }, []);

  const translations = getTranslations(uiLang);
  const t = translations.settings;
  const themeT = translations.theme;
  const authT = translations.auth;

  const handleSubmit = (e) => {
    e.preventDefault();
    const trimmedUrl = urlInput.trim();
    const validationMsg =
      !trimmedUrl && syncBackend === 'd1'
        ? ''
        : getGasUrlValidationMessage(trimmedUrl, t);
    if (validationMsg) {
      setUrlError(validationMsg);
      urlInputRef.current?.focus();
      return;
    }
    setUrlError('');

    onSaveSettings({
      url: trimmedUrl,
      lang: langInput,
      uiLanguage: uiLang,
      syncBackend,
    });
    setSm2Mode(sm2Mode);
    setSavedNotice(true);
    if (savedNoticeTimerRef.current !== null) {
      clearTimeout(savedNoticeTimerRef.current);
    }
    savedNoticeTimerRef.current = setTimeout(() => {
      savedNoticeTimerRef.current = null;
      setSavedNotice(false);
    }, 3500);
  };

  const handleTestConnection = async () => {
    const trimmedUrl = urlInput.trim();
    const validationMsg = getGasUrlValidationMessage(trimmedUrl, t);
    if (validationMsg) {
      setUrlError(validationMsg);
      setTestResult({
        ok: false,
        message: validationMsg,
      });
      urlInputRef.current?.focus();
      return;
    }
    setUrlError('');
    if (!authSession?.sessionToken && !authSession?.idToken) {
      setTestResult({
        ok: false,
        message: t.signInBeforeTest,
      });
      return;
    }

    setTesting(true);
    setTestResult(null);
    try {
      const dueWords = await getWords({
        url: trimmedUrl,
        lang: langInput,
        dueOnly: true,
        forceRefresh: true,
      });
      setTestResult({
        ok: true,
        message: t.testOk(langInput, dueWords.length),
      });
    } catch (err) {
      setTestResult({
        ok: false,
        message: err.message || t.testFail,
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSaveAiConfig = (patch) => {
    const next = { ...aiConfig, ...patch };
    setAiConfigState(next);
    setAiConfig(next);
    setAiSavedNotice(true);
    setAiTestResult(null);
  };

  const handleChangeSyncBackend = async (nextBackend) => {
    const saved = setSyncBackend(nextBackend);
    setSyncBackendState(saved);
    onChangeSyncBackend?.(saved);
    setMigrateStatus(null);
    if (authSession?.profileToken || authSession?.idToken) {
      const synced = await saveUserProfile({
        gasUrl: urlInput.trim() || apiUrl || '',
        defaultLang: langInput,
        uiLang,
        syncBackend: saved,
        idToken: authSession.idToken,
        profileToken: authSession.profileToken,
      }).catch(() => null);
      if (synced?.profileToken) {
        updateSessionProfileToken(synced.profileToken, synced.profileExp);
      }
    }
  };

  const handleSaveMirrorConfig = async () => {
    if (!authSession) {
      setMirrorNotice({ ok: false, message: t.signInBeforeTest });
      return;
    }
    setMirrorSaving(true);
    setMirrorNotice(null);
    try {
      const payload = {
        gasUrl: urlInput.trim() || apiUrl || '',
        defaultLang: langInput,
        uiLang,
        syncBackend,
        gasMirrorEnabled: mirrorEnabled,
        idToken: authSession.idToken,
        profileToken: authSession.profileToken,
      };
      if (mirrorSecretInput.trim()) {
        payload.gasMirrorSecret = mirrorSecretInput.trim();
      }
      const res = await saveUserProfile(payload);
      if (!res?.profile) {
        throw new Error('Failed to save mirror settings.');
      }
      if (res.profileToken) {
        updateSessionProfileToken(res.profileToken, res.profileExp);
      }
      setMirrorInfo((prev) => ({
        ...(prev || {}),
        configured: Boolean(res.profile.gasUrl),
        enabled: Boolean(res.profile.gasMirrorEnabled),
        hasMirrorSecret: Boolean(res.profile.hasGasMirrorSecret),
        lastGasSyncAt: Number(res.profile.lastGasSyncAt) || 0,
        status: String(res.profile.lastGasSyncStatus || ''),
        error: String(res.profile.lastGasSyncError || ''),
      }));
      setMirrorSecretInput('');
      setMirrorNotice({ ok: true, message: t.mirrorSavedOk });
    } catch (err) {
      setMirrorNotice({
        ok: false,
        message: t.mirrorSyncFail(err?.message || 'Error'),
      });
    } finally {
      setMirrorSaving(false);
    }
  };

  const handleTriggerMirrorNow = async () => {
    if (!authSession) {
      setMirrorNotice({ ok: false, message: t.signInBeforeTest });
      return;
    }
    setMirrorSyncing(true);
    setMirrorNotice(null);
    try {
      const res = await triggerGasMirror({
        mirrorSecret: mirrorSecretInput.trim() || undefined,
        sessionToken: authSession.sessionToken || undefined,
        idToken: authSession.idToken || undefined,
      });
      setMirrorInfo((prev) => ({
        ...(prev || {}),
        lastGasSyncAt: Number(res.lastGasSyncAt) || Date.now(),
        status: 'ok',
        error: '',
      }));
      setMirrorNotice({
        ok: true,
        message: t.mirrorSyncDone(res.syncedCount || 0, res.deletedCount || 0),
      });
    } catch (err) {
      setMirrorNotice({
        ok: false,
        message: t.mirrorSyncFail(err?.message || 'Error'),
      });
    } finally {
      setMirrorSyncing(false);
    }
  };

  const handleMigrateToD1 = async () => {
    const targetUrl = (urlInput || apiUrl || '').trim();
    if (!targetUrl) {
      setMigrateStatus({ ok: false, message: t.syncMigrateNoUrl });
      return;
    }
    if (!authSession?.profileToken && !authSession?.idToken && !authSession?.sessionToken) {
      setMigrateStatus({ ok: false, message: t.signInBeforeTest });
      return;
    }
    setMigrating(true);
    setMigrateStatus(null);
    try {
      const sheetWords = await getWords({
        url: targetUrl,
        lang: langInput,
        dueOnly: false,
        forceRefresh: true,
      });
      const res = await migrateGasWordsToD1({
        words: sheetWords,
        lang: langInput,
      });
      clearD1Cursor(langInput);
      setMigrateStatus({
        ok: res.failedCount === 0,
        message: t.syncMigrateDone(res.addedWords.length, res.total, res.failedCount),
      });
    } catch (err) {
      setMigrateStatus({
        ok: false,
        message: t.syncMigrateFail(err?.message || ''),
      });
    } finally {
      setMigrating(false);
    }
  };

  const handleTestAi = async () => {
    setAiTesting(true);
    setAiTestResult(null);
    try {
      const res = await testAiConnection(aiConfig);
      if (res && res.ok !== false) {
        setAiTestResult({ ok: true, message: t.aiTestOk });
      } else {
        setAiTestResult({
          ok: false,
          message: t.aiTestFail(res?.error || res?.code || ''),
        });
      }
    } catch (err) {
      setAiTestResult({ ok: false, message: t.aiTestFail(err?.message) });
    } finally {
      setAiTesting(false);
    }
  };

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <div>
        <h1 className="nw-headword text-xl font-bold text-stone-900 sm:text-2xl">
          {t.title}
        </h1>
        <p className="text-sm text-stone-600">{t.subtitle}</p>
      </div>

      {/* 1. Sync & Backend */}
      <section className="space-y-5 rounded-2xl border border-stone-200 bg-white p-6 shadow-xs dark:border-stone-700 dark:bg-stone-900">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
            <h2 className="nw-headword text-sm font-bold text-stone-900 dark:text-stone-100">
              {t.sectionSyncTitle}
            </h2>
          </div>
          <p className="text-xs text-stone-600 dark:text-stone-400">
            {t.sectionSyncHint}
          </p>
        </div>

        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          {/* Sync Backend Selector */}
          <div className="space-y-1.5">
            <label
              htmlFor="sync-backend-select"
              className="block text-sm font-semibold text-stone-800 dark:text-stone-200"
            >
              {t.syncBackendLabel}
            </label>
            <p className="text-xs text-stone-600 dark:text-stone-400">
              {t.syncBackendHint}
            </p>
            <select
              id="sync-backend-select"
              value={syncBackend}
              onChange={(e) => handleChangeSyncBackend(e.target.value)}
              className="nw-select w-full"
            >
              <option value="gas">{t.syncBackendGas}</option>
              <option value="d1">{t.syncBackendD1}</option>
            </select>
          </div>

          {/* GAS Web App URL Field */}
          <div className="space-y-1.5">
            <label
              htmlFor="gas-url-input"
              className="block text-sm font-semibold text-stone-800 dark:text-stone-200"
            >
              {t.gasUrlLabel}
            </label>
            <p id="gas-url-hint" className="text-xs text-stone-600 dark:text-stone-400">
              {syncBackend === 'd1' ? `${t.gasUrlOptionalHint} ` : ''}
              {t.formatPrefix}{' '}
              <code className="rounded bg-stone-100 px-1 py-0.5 font-mono text-[11px] text-stone-800 dark:bg-stone-800 dark:text-stone-200">
                https://script.google.com/macros/s/.../exec
              </code>
            </p>
            <input
              ref={urlInputRef}
              id="gas-url-input"
              name="gasUrl"
              type="url"
              required={syncBackend !== 'd1'}
              value={urlInput}
              onChange={(e) => {
                const nextVal = e.target.value;
                setUrlInput(nextVal);
                setSavedNotice(false);
                if (urlError) {
                  setUrlError(
                    !nextVal.trim() && syncBackend === 'd1'
                      ? ''
                      : getGasUrlValidationMessage(nextVal, t)
                  );
                }
              }}
              aria-invalid={urlError ? 'true' : 'false'}
              aria-describedby={
                urlError ? 'gas-url-hint gas-url-error' : 'gas-url-hint'
              }
              placeholder="https://script.google.com/macros/s/.../exec"
              className={`w-full rounded-xl border bg-white px-3.5 py-2.5 text-sm text-stone-900 placeholder:text-stone-500 focus:ring-2 focus:outline-none dark:bg-stone-800 dark:text-stone-100 ${
                urlError
                  ? 'border-rose-500 focus:border-rose-600 focus:ring-rose-500/20'
                  : 'border-stone-300 focus:border-blue-700 focus:ring-blue-700/20 dark:border-stone-600'
              }`}
            />
            {urlError && (
              <p
                id="gas-url-error"
                role="alert"
                className="flex items-start gap-1.5 text-xs font-medium text-rose-700"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{urlError}</span>
              </p>
            )}
            {Array.isArray(authT.setupGuideSteps) && authT.setupGuideSteps.length > 0 && (
              <details className="group mt-2 rounded-xl border border-stone-200 bg-[#FAF8F4] px-3.5 py-2 text-xs text-stone-700 dark:border-stone-700 dark:bg-stone-800/60 dark:text-stone-300">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-semibold text-stone-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:text-stone-200">
                  <span>{authT.setupGuideToggle}</span>
                  <ChevronDown
                    className="h-4 w-4 shrink-0 text-stone-600 transition-transform group-open:rotate-180 dark:text-stone-400"
                    aria-hidden="true"
                  />
                </summary>
                <ol className="mt-2 list-decimal space-y-1 pl-4 leading-relaxed text-stone-700 dark:text-stone-300">
                  {authT.setupGuideSteps.map((step, idx) => (
                    <li key={idx}>{step}</li>
                  ))}
                </ol>
              </details>
            )}
          </div>

          {/* Vocabulary Sheet Tab Selector */}
          <div className="space-y-1.5">
            <label
              htmlFor="lang-select"
              className="block text-sm font-semibold text-stone-800 dark:text-stone-200"
            >
              {t.sheetLangLabel}
            </label>
            <p id="lang-hint" className="text-xs text-stone-600 dark:text-stone-400">
              {t.sheetLangHint}
            </p>
            <select
              id="lang-select"
              value={langInput}
              onChange={(e) => {
                setLangInput(e.target.value);
                setSavedNotice(false);
              }}
              aria-describedby="lang-hint"
              className="nw-select w-full"
            >
              {SUPPORTED_LANGUAGES.map((lang) => (
                <option key={lang.value} value={lang.value}>
                  {uiLang === 'en' ? lang.labelEn : lang.labelVi}
                </option>
              ))}
            </select>
          </div>

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <button
              type="submit"
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
            >
              <Save className="h-4 w-4" aria-hidden="true" />
              {t.saveBtn}
            </button>

            <button
              type="button"
              disabled={testing}
              onClick={handleTestConnection}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-4 py-2.5 text-sm font-semibold text-stone-800 shadow-2xs transition-colors hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-50 dark:border-stone-600 dark:bg-stone-800 dark:text-stone-200"
            >
              {testing ? (
                <Loader2 className="h-4 w-4 animate-spin text-blue-700" aria-hidden="true" />
              ) : (
                <PlugZap className="h-4 w-4 text-blue-700" aria-hidden="true" />
              )}
              {t.testBtn}
            </button>
          </div>

          {/* Feedback */}
          {savedNotice && (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
              <span>{t.savedNotice}</span>
            </div>
          )}

          {testResult && (
            <div
              role={testResult.ok ? 'status' : 'alert'}
              className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-medium ${
                testResult.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200'
                  : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200'
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2
                  className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400"
                  aria-hidden="true"
                />
              ) : (
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              )}
              <span>{testResult.message}</span>
            </div>
          )}
        </form>

        {/* D1 Migration & Sheets Cron Mirror */}
        <div className="space-y-4 border-t border-stone-200 pt-4 dark:border-stone-700">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={migrating || !(urlInput || apiUrl)}
              onClick={handleMigrateToD1}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-4 py-2 text-xs font-semibold text-blue-800 hover:bg-blue-100 disabled:opacity-50 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-200"
            >
              {migrating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Database className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{migrating ? t.syncMigrating : t.syncMigrateBtn}</span>
            </button>
          </div>

          {migrateStatus && (
            <div
              role={migrateStatus.ok ? 'status' : 'alert'}
              className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-medium ${
                migrateStatus.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200'
                  : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200'
              }`}
            >
              {migrateStatus.ok ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
              ) : (
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              )}
              <span>{migrateStatus.message}</span>
            </div>
          )}

          {/* D1 -> Google Sheets Cron Mirror (every 6h) */}
          <div className="space-y-3 border-t border-stone-200 pt-4 dark:border-stone-700">
            <div>
              <h3 className="text-xs font-bold text-stone-900 dark:text-stone-100">
                {t.mirrorTitle}
              </h3>
              <p className="mt-1 text-xs text-stone-600 dark:text-stone-400">
                {t.mirrorHint}
              </p>
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-stone-800 dark:text-stone-200">
              <input
                type="checkbox"
                checked={mirrorEnabled}
                onChange={(e) => setMirrorEnabled(e.target.checked)}
                className="h-4 w-4 rounded border-stone-300 text-blue-600 focus:ring-blue-500"
              />
              <span>{t.mirrorEnabledLabel}</span>
            </label>

            <div className="space-y-1">
              <label
                htmlFor="mirror-secret-input"
                className="block text-xs font-semibold text-stone-700 dark:text-stone-300"
              >
                {t.mirrorSecretLabel}
              </label>
              <input
                id="mirror-secret-input"
                type="password"
                value={mirrorSecretInput}
                onChange={(e) => setMirrorSecretInput(e.target.value)}
                placeholder={t.mirrorSecretPlaceholder}
                autoComplete="off"
                className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs text-stone-900 placeholder:text-stone-400 focus:border-blue-600 focus:outline-none dark:border-stone-600 dark:bg-stone-800 dark:text-stone-100"
              />
              {mirrorInfo?.hasMirrorSecret && (
                <p className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                  ✓ {t.mirrorSecretConfigured}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={mirrorSaving || !authSession}
                onClick={handleSaveMirrorConfig}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-300 bg-stone-50 px-3.5 py-2 text-xs font-semibold text-stone-800 hover:bg-stone-100 disabled:opacity-50 dark:border-stone-600 dark:bg-stone-800 dark:text-stone-200"
              >
                {mirrorSaving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Save className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{mirrorSaving ? t.mirrorSaving : t.mirrorSaveBtn}</span>
              </button>

              <button
                type="button"
                disabled={mirrorSyncing || !authSession || !(urlInput || apiUrl)}
                onClick={handleTriggerMirrorNow}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200"
              >
                {mirrorSyncing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Database className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{mirrorSyncing ? t.mirrorSyncing : t.mirrorSyncNowBtn}</span>
              </button>
            </div>

            {mirrorInfo && (
              <p className="text-[11px] text-stone-500 dark:text-stone-400">
                {mirrorInfo.lastGasSyncAt > 0
                  ? t.mirrorLastSync(new Date(mirrorInfo.lastGasSyncAt).toLocaleString())
                  : t.mirrorNeverSynced}
                {mirrorInfo.status === 'error' && mirrorInfo.error ? ` — ${mirrorInfo.error}` : ''}
              </p>
            )}

            {mirrorNotice && (
              <div
                role={mirrorNotice.ok ? 'status' : 'alert'}
                className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-medium ${
                  mirrorNotice.ok
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200'
                    : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200'
                }`}
              >
                {mirrorNotice.ok ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                ) : (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                )}
                <span>{mirrorNotice.message}</span>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* 2. Display & Language */}
      <section className="space-y-4 rounded-2xl border border-stone-200 bg-white p-6 shadow-xs dark:border-stone-700 dark:bg-stone-900">
        <div className="flex items-center gap-2">
          <Globe className="h-4 w-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
          <h2 className="nw-headword text-sm font-bold text-stone-900 dark:text-stone-100">
            {t.sectionDisplayTitle}
          </h2>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="ui-lang-select"
            className="block text-sm font-semibold text-stone-800 dark:text-stone-200"
          >
            {t.uiLangLabel}
          </label>
          <p id="ui-lang-hint" className="text-xs text-stone-600 dark:text-stone-400">
            {t.uiLangHint}
          </p>
          <select
            id="ui-lang-select"
            value={uiLang}
            onChange={(e) => onChangeUiLang?.(e.target.value)}
            aria-describedby="ui-lang-hint"
            className="nw-select w-full"
          >
            {UI_LANGUAGES.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </div>

        {onChangeTheme && (
          <div className="space-y-1.5 border-t border-stone-100 pt-4 dark:border-stone-800">
            <label
              htmlFor="theme-select"
              className="block text-sm font-semibold text-stone-800 dark:text-stone-200"
            >
              {themeT.label}
            </label>
            <p id="theme-hint" className="text-xs text-stone-600 dark:text-stone-400">
              {themeT.hint}
            </p>
            <select
              id="theme-select"
              value={theme}
              onChange={(e) => onChangeTheme(e.target.value)}
              aria-describedby="theme-hint"
              className="nw-select w-full"
            >
              <option value={THEMES.SYSTEM}>{themeT.system}</option>
              <option value={THEMES.LIGHT}>{themeT.light}</option>
              <option value={THEMES.DARK}>{themeT.dark}</option>
            </select>
          </div>
        )}
      </section>

      {/* 3. Study & SRS */}
      <section className="space-y-4 rounded-2xl border border-stone-200 bg-white p-6 shadow-xs dark:border-stone-700 dark:bg-stone-900">
        <h2 className="nw-headword text-sm font-bold text-stone-900 dark:text-stone-100">
          {t.sectionStudyTitle}
        </h2>
        <div className="space-y-1.5">
          <label
            htmlFor="sm2-mode-select"
            className="block text-sm font-semibold text-stone-800 dark:text-stone-200"
          >
            {t.sm2ModeLabel}
          </label>
          <p id="sm2-mode-hint" className="text-xs text-stone-600 dark:text-stone-400">
            {t.sm2ModeHint}
          </p>
          <select
            id="sm2-mode-select"
            value={sm2Mode}
            onChange={(e) => {
              const next = setSm2Mode(e.target.value);
              setSm2ModeState(next);
              setSavedNotice(false);
            }}
            aria-describedby="sm2-mode-hint"
            className="nw-select w-full"
          >
            <option value={SM2_MODES.STANDARD}>{t.sm2Standard}</option>
            <option value={SM2_MODES.GENTLE}>{t.sm2Gentle}</option>
          </select>
        </div>
      </section>

      {/* 4. AI Assistant Card */}
      <section className="space-y-4 rounded-2xl border border-stone-200 bg-white p-6 shadow-xs">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-blue-700" aria-hidden="true" />
            <h2 className="nw-headword text-sm font-bold text-stone-900">
              {t.aiTitle}
            </h2>
          </div>
          <p className="text-xs text-stone-600">{t.aiSubtitle}</p>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="ai-mode-select"
            className="block text-sm font-semibold text-stone-800"
          >
            {t.aiModeLabel}
          </label>
          <select
            id="ai-mode-select"
            value={aiConfig.mode || 'auto'}
            onChange={(e) => handleSaveAiConfig({ mode: e.target.value })}
            className="nw-select w-full"
          >
            <option value="auto">{t.aiModeAuto}</option>
            <option value="byok">{t.aiModeByok}</option>
            <option value="off">{t.aiModeOff}</option>
          </select>
        </div>

        {(aiConfig.mode === 'byok' || aiConfig.mode === 'auto') && (
          <div className="space-y-1.5">
            <label
              htmlFor="ai-key-input"
              className="block text-sm font-semibold text-stone-800"
            >
              {t.aiKeyLabel}
            </label>
            <input
              id="ai-key-input"
              type="password"
              value={aiConfig.geminiApiKey || ''}
              onChange={(e) =>
                handleSaveAiConfig({ geminiApiKey: e.target.value })
              }
              placeholder={t.aiKeyPlaceholder}
              autoComplete="off"
              className="w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2.5 font-mono text-sm text-stone-900 placeholder:text-stone-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none"
            />
            <p className="text-xs text-stone-500">{t.aiKeyHint}</p>
          </div>
        )}

        <div className="space-y-1.5">
          <label
            htmlFor="ai-level-select"
            className="block text-sm font-semibold text-stone-800"
          >
            {t.aiLevelLabel}
          </label>
          <select
            id="ai-level-select"
            value={aiConfig.cefrLevel || 'B2'}
            onChange={(e) => handleSaveAiConfig({ cefrLevel: e.target.value })}
            className="nw-select w-full"
          >
            <option value="B1">B1 (Intermediate)</option>
            <option value="B2">B2 (Upper-Intermediate)</option>
            <option value="C1">C1 (Advanced)</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={aiTesting || aiConfig.mode === 'off'}
            onClick={handleTestAi}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-4 py-2 text-xs font-semibold text-stone-800 hover:bg-stone-50 disabled:opacity-50"
          >
            {aiTesting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" aria-hidden="true" />
            ) : (
              <PlugZap className="h-3.5 w-3.5 text-blue-700" aria-hidden="true" />
            )}
            <span>{aiTesting ? t.aiTesting : t.aiTestBtn}</span>
          </button>
          {aiSavedNotice && (
            <span className="text-xs font-medium text-emerald-700">
              {t.aiSavedNotice}
            </span>
          )}
        </div>

        {aiTestResult && (
          <div
            role={aiTestResult.ok ? 'status' : 'alert'}
            className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-medium ${
              aiTestResult.ok
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-rose-200 bg-rose-50 text-rose-800'
            }`}
          >
            {aiTestResult.ok ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
            ) : (
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <span>{aiTestResult.message}</span>
          </div>
        )}
      </section>

      {/* 5. Google Account Status Card */}
      {authSession?.email && (
        <section className="space-y-4 rounded-2xl border border-stone-200 bg-white p-6 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <UserCheck className="h-4 w-4 text-blue-700" aria-hidden="true" />
              <h2 className="nw-headword text-sm font-bold text-stone-900">
                {t.accountTitle}
              </h2>
            </div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-800 ring-1 ring-emerald-200">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" />
              {t.accountSignedIn}
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-stone-200 bg-[#FAF8F4] px-3.5 py-3">
            <div className="flex items-center gap-3">
              {authSession.picture ? (
                <img
                  src={authSession.picture}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="h-9 w-9 rounded-full object-cover"
                />
              ) : (
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-blue-700 text-sm font-bold text-white uppercase">
                  {authSession.email.charAt(0)}
                </span>
              )}
              <div className="min-w-0">
                {authSession.name && (
                  <p className="truncate text-sm font-semibold text-stone-900">
                    {authSession.name}
                  </p>
                )}
                <p className="truncate text-xs text-stone-600">
                  {authSession.email}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-rose-200 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 transition-colors hover:bg-rose-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-700"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t.signOutBtn}</span>
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
