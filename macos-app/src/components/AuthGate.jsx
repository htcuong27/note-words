import { useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  HardDrive,
  Loader2,
  LogOut,
} from 'lucide-react';
import GoogleSignInButton from './GoogleSignInButton';
import { getGasUrlValidationMessage } from '../utils/gasUrl';
import { getT } from '../utils/i18n';

export default function AuthGate({
  authSession = null,
  googleClientId = '',
  uiLang = 'vi',
  signingIn = false,
  connectingUrl = false,
  authError = '',
  onSignInGoogle,
  onClearError,
  onSubmitGasUrl,
  onSignOut,
  onContinueOffline,
}) {
  const [urlInput, setUrlInput] = useState('');
  const [urlError, setUrlError] = useState('');
  const [manualClientId, setManualClientId] = useState('');
  const urlInputRef = useRef(null);

  const translations = getT(uiLang);
  const t = translations.auth;
  const settingsT = translations.settings;

  const isSignedIn = Boolean(
    authSession &&
      (authSession.sessionToken ||
        authSession.idToken ||
        authSession.accessToken)
  );

  const effectiveClientId = (googleClientId || manualClientId).trim();

  const handleGasSubmit = (e) => {
    e.preventDefault();
    const trimmed = urlInput.trim();
    const validationMsg = getGasUrlValidationMessage(trimmed, settingsT);
    if (validationMsg) {
      setUrlError(validationMsg);
      urlInputRef.current?.focus();
      return;
    }
    setUrlError('');
    onSubmitGasUrl?.(trimmed);
  };

  return (
    <div className="flex min-h-[calc(100vh-8rem)] items-center justify-center py-4">
      <div className="w-full max-w-md rounded-2xl border border-stone-200/90 bg-white p-6 shadow-sm sm:p-8">
        {/* 2-Step Onboarding Progress */}
        <ol
          aria-label={t.stepsAria}
          className="mb-6 flex items-center justify-center gap-2 text-xs font-semibold"
        >
          <li
            aria-current={!isSignedIn ? 'step' : undefined}
            className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1 ${
              isSignedIn
                ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200'
                : 'bg-blue-700 text-white shadow-2xs'
            }`}
          >
            {isSignedIn ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <span className="nw-tabular">1</span>
            )}
            <span>{t.stepSignIn}</span>
          </li>

          <li className="h-px w-5 shrink-0 bg-stone-300" aria-hidden="true" />

          <li
            aria-current={isSignedIn ? 'step' : undefined}
            className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1 ${
              isSignedIn
                ? 'bg-blue-700 text-white shadow-2xs'
                : 'border border-stone-200 bg-stone-100 text-stone-700'
            }`}
          >
            <span className="nw-tabular">2</span>
            <span>{t.stepGasUrl}</span>
          </li>
        </ol>

        {!isSignedIn ? (
          <div>
            <div className="text-center">
              <h1 className="nw-headword text-balance text-2xl font-bold text-stone-900">
                {t.gateTitle}
              </h1>
              <p className="mt-2 text-sm leading-relaxed text-stone-600">
                {t.gateDesc}
              </p>
            </div>

            {Array.isArray(t.valueHighlights) && t.valueHighlights.length > 0 && (
              <ul className="mt-5 space-y-2 border-y border-stone-200/80 py-3.5 text-left text-xs text-stone-700">
                {t.valueHighlights.map((item, idx) => (
                  <li key={idx} className="flex items-start gap-2 leading-relaxed">
                    <Check
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-700"
                      aria-hidden="true"
                    />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            )}

            {authError && (
              <div
                role="alert"
                className="mt-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-left text-xs font-medium text-rose-800"
              >
                <AlertCircle
                  className="mt-0.5 h-4 w-4 shrink-0"
                  aria-hidden="true"
                />
                <span className="break-words">{authError}</span>
              </div>
            )}

            <div className="mt-6 flex flex-col items-center gap-3">
              {!googleClientId && (
                <div className="w-full space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-left text-xs text-amber-950">
                  <p className="font-medium">{t.missingEnvClientId}</p>
                  <input
                    type="text"
                    aria-label={settingsT.oauthClientIdLabel}
                    value={manualClientId}
                    onChange={(e) => setManualClientId(e.target.value)}
                    placeholder={settingsT.oauthClientIdPlaceholder}
                    className="nw-selectable w-full rounded-lg border border-amber-300 bg-white px-3 py-1.5 font-mono text-xs text-stone-900 placeholder:text-stone-500 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none"
                  />
                </div>
              )}

              <GoogleSignInButton
                uiLang={uiLang}
                loading={signingIn}
                disabled={!effectiveClientId}
                onClick={() => onSignInGoogle?.(effectiveClientId)}
              />

              {onContinueOffline && (
                <button
                  type="button"
                  disabled={signingIn}
                  onClick={onContinueOffline}
                  className="mt-1 inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-stone-500 transition-colors hover:bg-stone-100 hover:text-stone-800 focus-visible:outline-2 focus-visible:outline-blue-700 disabled:opacity-50"
                >
                  <HardDrive className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t.continueOffline}</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          <div>
            <div className="text-center">
              <h1 className="nw-headword text-balance text-2xl font-bold text-stone-900">
                {t.setupGasTitle}
              </h1>
              <p className="mt-2 text-sm leading-relaxed text-stone-600">
                {t.setupGasDesc}
              </p>
            </div>

            {/* Signed-in account pill */}
            <div className="mt-5 flex items-center justify-between gap-2 rounded-xl border border-stone-200 bg-[var(--nw-surface-muted)] px-3 py-2">
              <div className="flex min-w-0 items-center gap-2.5">
                {authSession.picture ? (
                  <img
                    src={authSession.picture}
                    alt=""
                    referrerPolicy="no-referrer"
                    className="h-7 w-7 shrink-0 rounded-full object-cover"
                  />
                ) : (
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-blue-700 text-xs font-bold text-white uppercase">
                    {(authSession.email || 'G').charAt(0)}
                  </span>
                )}
                <span className="nw-selectable truncate text-xs font-medium text-stone-800">
                  {authSession.email || authSession.name || 'Google Account'}
                </span>
              </div>
              <button
                type="button"
                onClick={onSignOut}
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-semibold text-stone-600 transition-colors hover:bg-rose-50 hover:text-rose-700 focus-visible:outline-2 focus-visible:outline-blue-700"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t.signOut}</span>
              </button>
            </div>

            {authError && (
              <div
                role="alert"
                className="mt-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800"
              >
                <AlertCircle
                  className="mt-0.5 h-4 w-4 shrink-0"
                  aria-hidden="true"
                />
                <span className="break-words">{authError}</span>
              </div>
            )}

            <form onSubmit={handleGasSubmit} noValidate className="mt-5 space-y-3.5">
              <div className="space-y-1.5">
                <label
                  htmlFor="onboarding-gas-url"
                  className="block text-sm font-semibold text-stone-800"
                >
                  {settingsT.gasUrlLabel}
                </label>
                <p id="onboarding-gas-hint" className="text-xs text-stone-600">
                  {settingsT.formatPrefix}{' '}
                  <code className="nw-selectable rounded bg-stone-100 px-1 py-0.5 font-mono text-[11px] text-stone-800">
                    https://script.google.com/macros/s/.../exec
                  </code>
                </p>
                <input
                  ref={urlInputRef}
                  id="onboarding-gas-url"
                  type="url"
                  required
                  disabled={connectingUrl}
                  value={urlInput}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setUrlInput(nextVal);
                    if (authError) onClearError?.();
                    if (urlError) {
                      setUrlError(getGasUrlValidationMessage(nextVal, settingsT));
                    }
                  }}
                  aria-invalid={urlError ? 'true' : 'false'}
                  aria-describedby={
                    urlError
                      ? 'onboarding-gas-hint onboarding-gas-error'
                      : 'onboarding-gas-hint'
                  }
                  placeholder="https://script.google.com/macros/s/.../exec"
                  className="nw-selectable w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2.5 text-sm text-stone-900 placeholder:text-stone-500 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none disabled:opacity-60"
                />
                {urlError && (
                  <p
                    id="onboarding-gas-error"
                    role="alert"
                    className="flex items-start gap-1.5 text-xs font-medium text-rose-700"
                  >
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{urlError}</span>
                  </p>
                )}
              </div>

              <button
                type="submit"
                disabled={connectingUrl}
                className="inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-60"
              >
                {connectingUrl ? (
                  <>
                    <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />
                    <span>{t.connectingGas}</span>
                  </>
                ) : (
                  <>
                    <span>{t.continueBtn}</span>
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </>
                )}
              </button>
            </form>

            {/* Collapsible 3-Step Setup Guide */}
            {Array.isArray(t.setupGuideSteps) && t.setupGuideSteps.length > 0 && (
              <details className="group mt-5 rounded-xl border border-stone-200 bg-[var(--nw-surface-muted)] px-3.5 py-2.5 text-xs text-stone-700">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-semibold text-stone-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700">
                  <span>{t.setupGuideToggle}</span>
                  <ChevronDown
                    className="h-4 w-4 shrink-0 text-stone-600 transition-transform group-open:rotate-180"
                    aria-hidden="true"
                  />
                </summary>
                <ol className="mt-2.5 list-decimal space-y-1.5 pl-4 leading-relaxed text-stone-700">
                  {t.setupGuideSteps.map((step, idx) => (
                    <li key={idx}>{step}</li>
                  ))}
                </ol>
              </details>
            )}

            {onContinueOffline && (
              <div className="mt-4 text-center">
                <button
                  type="button"
                  disabled={connectingUrl}
                  onClick={onContinueOffline}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-stone-500 transition-colors hover:bg-stone-100 hover:text-stone-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-50"
                >
                  <HardDrive className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t.continueOffline}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
