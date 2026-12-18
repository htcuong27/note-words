import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Globe,
  Loader2,
  LogOut,
  PlugZap,
  Save,
  UserCheck,
} from 'lucide-react';
import { SUPPORTED_LANGUAGES, getWords } from '../utils/api';
import { getGasUrlValidationMessage } from '../utils/gasUrl';
import { UI_LANGUAGES, getTranslations } from '../utils/i18n';
import { THEMES } from '../utils/theme';

export default function SettingsPage({
  apiUrl,
  authSession = null,
  currentLang,
  uiLang = 'vi',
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
  const urlInputRef = useRef(null);
  const savedNoticeTimerRef = useRef(null);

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
    const validationMsg = getGasUrlValidationMessage(trimmedUrl, t);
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
    });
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

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <div>
        <h1 className="nw-headword text-xl font-bold text-stone-900 sm:text-2xl">
          {t.title}
        </h1>
        <p className="text-sm text-stone-600">{t.subtitle}</p>
      </div>

      <form
        onSubmit={handleSubmit}
        noValidate
        className="space-y-5 rounded-2xl border border-stone-200 bg-white p-6 shadow-xs"
      >
        {/* Display Language (VI / EN) */}
        <div className="space-y-1.5 border-b border-stone-100 pb-5">
          <label
            htmlFor="ui-lang-select"
            className="flex items-center gap-1.5 text-sm font-semibold text-stone-800"
          >
            <Globe className="h-4 w-4 text-blue-700" aria-hidden="true" />
            <span>{t.uiLangLabel}</span>
          </label>
          <p id="ui-lang-hint" className="text-xs text-stone-600">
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

        {/* Appearance (Light / Dark / System) */}
        {onChangeTheme && (
          <div className="space-y-1.5 border-b border-stone-100 pb-5">
            <label
              htmlFor="theme-select"
              className="block text-sm font-semibold text-stone-800"
            >
              {themeT.label}
            </label>
            <p id="theme-hint" className="text-xs text-stone-600">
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

        {/* GAS Web App URL Field */}
        <div className="space-y-1.5">
          <label
            htmlFor="gas-url-input"
            className="block text-sm font-semibold text-stone-800"
          >
            {t.gasUrlLabel}
          </label>
          <p id="gas-url-hint" className="text-xs text-stone-600">
            {t.formatPrefix}{' '}
            <code className="rounded bg-stone-100 px-1 py-0.5 font-mono text-[11px] text-stone-800">
              https://script.google.com/macros/s/.../exec
            </code>
          </p>
          <input
            ref={urlInputRef}
            id="gas-url-input"
            name="gasUrl"
            type="url"
            required
            value={urlInput}
            onChange={(e) => {
              const nextVal = e.target.value;
              setUrlInput(nextVal);
              setSavedNotice(false);
              if (urlError) {
                setUrlError(getGasUrlValidationMessage(nextVal, t));
              }
            }}
            aria-invalid={urlError ? 'true' : 'false'}
            aria-describedby={
              urlError ? 'gas-url-hint gas-url-error' : 'gas-url-hint'
            }
            placeholder="https://script.google.com/macros/s/.../exec"
            className={`w-full rounded-xl border bg-white px-3.5 py-2.5 text-sm text-stone-900 placeholder:text-stone-500 focus:ring-2 focus:outline-none ${
              urlError
                ? 'border-rose-500 focus:border-rose-600 focus:ring-rose-500/20'
                : 'border-stone-300 focus:border-blue-700 focus:ring-blue-700/20'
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
            <details className="group mt-2 rounded-xl border border-stone-200 bg-[#FAF8F4] px-3.5 py-2 text-xs text-stone-700">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-semibold text-stone-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700">
                <span>{authT.setupGuideToggle}</span>
                <ChevronDown
                  className="h-4 w-4 shrink-0 text-stone-600 transition-transform group-open:rotate-180"
                  aria-hidden="true"
                />
              </summary>
              <ol className="mt-2 list-decimal space-y-1 pl-4 leading-relaxed text-stone-700">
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
            className="block text-sm font-semibold text-stone-800"
          >
            {t.sheetLangLabel}
          </label>
          <p id="lang-hint" className="text-xs text-stone-600">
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
        <div className="flex flex-wrap items-center gap-2.5 pt-2">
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
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-4 py-2.5 text-sm font-semibold text-stone-800 shadow-2xs transition-colors hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-50"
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
            className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-900"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
            <span>{t.savedNotice}</span>
          </div>
        )}

        {testResult && (
          <div
            role={testResult.ok ? 'status' : 'alert'}
            className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-medium ${
              testResult.ok
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-rose-200 bg-rose-50 text-rose-800'
            }`}
          >
            {testResult.ok ? (
              <CheckCircle2
                className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700"
                aria-hidden="true"
              />
            ) : (
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <span>{testResult.message}</span>
          </div>
        )}
      </form>

      {/* Google Account Status Card */}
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
