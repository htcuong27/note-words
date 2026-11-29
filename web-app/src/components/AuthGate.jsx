import { useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Link2,
  Loader2,
  Lock,
  LogOut,
} from 'lucide-react';
import GoogleSignInButton from './GoogleSignInButton';
import { hasAuthToken } from '../utils/auth';
import { getTranslations } from '../utils/i18n';

export default function AuthGate({
  authSession = null,
  googleClientId = '',
  uiLang = 'vi',
  signingIn = false,
  connectingUrl = false,
  authError = '',
  onCredential,
  onAuthError,
  onSubmitGasUrl,
  onSignOut,
}) {
  const [urlInput, setUrlInput] = useState('');
  const [urlInvalid, setUrlInvalid] = useState(false);
  const urlInputRef = useRef(null);

  const translations = getTranslations(uiLang);
  const t = translations.auth;
  const settingsT = translations.settings;

  const isSignedIn = hasAuthToken(authSession);

  const handleGasSubmit = (e) => {
    e.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) {
      setUrlInvalid(true);
      urlInputRef.current?.focus();
      return;
    }
    onSubmitGasUrl?.(trimmed);
  };

  return (
    <div className="mx-auto max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
      {/* 2-Step Onboarding Progress */}
      <div className="mb-6 flex items-center justify-center gap-2 text-xs font-semibold">
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 ${
            isSignedIn
              ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
              : 'bg-blue-600 text-white shadow-2xs'
          }`}
        >
          {isSignedIn ? (
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <span>1</span>
          )}
          <span>{t.stepSignIn}</span>
        </span>

        <span className="h-px w-5 bg-slate-200" aria-hidden="true" />

        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 ${
            isSignedIn
              ? 'bg-blue-600 text-white shadow-2xs'
              : 'bg-slate-100 text-slate-500'
          }`}
        >
          <span>2</span>
          <span>{t.stepGasUrl}</span>
        </span>
      </div>

      {!isSignedIn ? (
        <div className="text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-50 text-blue-600">
            <Lock className="h-6 w-6" aria-hidden="true" />
          </div>

          <h2 className="mt-4 text-lg font-bold tracking-tight text-slate-900">
            {t.gateTitle}
          </h2>
          <p className="mt-1.5 text-sm text-slate-500">{t.gateDesc}</p>

          {authError && (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-left text-xs font-medium text-rose-800"
            >
              <AlertCircle
                className="mt-0.5 h-4 w-4 shrink-0"
                aria-hidden="true"
              />
              <span>{authError}</span>
            </div>
          )}

          <div className="mt-6 flex flex-col items-center gap-3">
            {!googleClientId ? (
              <div
                role="alert"
                className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-left text-xs font-medium text-amber-900"
              >
                {t.missingEnvClientId}
              </div>
            ) : signingIn ? (
              <div className="inline-flex items-center gap-2 rounded-full border border-blue-200 bg-blue-50 px-4 py-2 text-sm font-medium text-blue-700">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>{t.verifying}</span>
              </div>
            ) : (
              <GoogleSignInButton
                clientId={googleClientId}
                uiLang={uiLang}
                onCredential={onCredential}
                onError={onAuthError}
                disabled={signingIn}
              />
            )}
          </div>
        </div>
      ) : (
        <div>
          <div className="text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-50 text-blue-600">
              <Link2 className="h-6 w-6" aria-hidden="true" />
            </div>

            <h2 className="mt-4 text-lg font-bold tracking-tight text-slate-900">
              {t.setupGasTitle}
            </h2>
            <p className="mt-1.5 text-sm text-slate-500">{t.setupGasDesc}</p>
          </div>

          {/* Signed-in account pill */}
          <div className="mt-4 flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
            <div className="flex min-w-0 items-center gap-2.5">
              {authSession.picture ? (
                <img
                  src={authSession.picture}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="h-7 w-7 shrink-0 rounded-full object-cover"
                />
              ) : (
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-blue-600 text-xs font-bold text-white uppercase">
                  {authSession.email.charAt(0)}
                </span>
              )}
              <span className="truncate text-xs font-medium text-slate-700">
                {authSession.email}
              </span>
            </div>
            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-600"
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
              <span>{authError}</span>
            </div>
          )}

          <form onSubmit={handleGasSubmit} className="mt-5 space-y-3">
            <div className="space-y-1.5">
              <label
                htmlFor="onboarding-gas-url"
                className="block text-sm font-semibold text-slate-800"
              >
                {settingsT.gasUrlLabel}
              </label>
              <input
                ref={urlInputRef}
                id="onboarding-gas-url"
                type="url"
                required
                disabled={connectingUrl}
                value={urlInput}
                onChange={(e) => {
                  setUrlInput(e.target.value);
                  if (urlInvalid) setUrlInvalid(e.target.matches(':user-invalid'));
                }}
                onBlur={(e) => setUrlInvalid(e.target.matches(':user-invalid'))}
                onInvalid={() => setUrlInvalid(true)}
                aria-invalid={urlInvalid ? 'true' : 'false'}
                placeholder="https://script.google.com/macros/s/.../exec"
                className="validated-input w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 focus:outline-none disabled:opacity-60"
              />
              {urlInvalid && (
                <p className="flex items-center gap-1.5 text-xs font-medium text-rose-600">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{settingsT.gasUrlErr}</span>
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={connectingUrl}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-60"
            >
              {connectingUrl ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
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
        </div>
      )}
    </div>
  );
}
