import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  Link2,
  Loader2,
  Lock,
  LogIn,
  LogOut,
  RefreshCw,
  Settings,
} from 'lucide-react';
import { formatCacheTime } from '../i18n';
import VirtualDueWordList from './VirtualDueWordList';

export default function DueWordsView({
  loaded,
  isConfigured,
  isAuthenticated,
  authSession,
  signingIn,
  gasUrl,
  gasInvalid,
  errorMsg,
  dueWords,
  loadingWords,
  wordsError,
  lastUpdatedAt,
  showMeanings,
  revealedIds,
  speechAvailable,
  speakingId,
  sheetLang,
  t,
  onToggleShowMeanings,
  onRefresh,
  onOpenSettings,
  onSignIn,
  onSignOut,
  onGasUrlChange,
  onGasInvalidChange,
  onSubmitGasUrl,
  onToggleReveal,
  onSpeak,
  onOpenWebApp,
}) {
  return (
    <div className="space-y-3.5">
      {/* Section Title + Due Count Badge + Quick Controls */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-100 text-blue-700">
            <BookOpen className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <div className="flex items-center gap-1.5">
              <h2 className="text-sm font-bold text-slate-900">
                {t.wordsHeading}
              </h2>
              <span
                aria-label={t.dueCountAria(dueWords.length)}
                className={`nw-count-badge inline-flex min-w-6 items-center justify-center rounded-full px-2 py-0.5 text-xs font-bold ${
                  dueWords.length > 0
                    ? 'bg-blue-600 text-white shadow-2xs'
                    : 'bg-slate-200 text-slate-700'
                }`}
              >
                {dueWords.length}
              </span>
            </div>
            {lastUpdatedAt && (
              <p className="text-[10px] text-slate-400">
                {formatCacheTime(lastUpdatedAt, t)}
              </p>
            )}
          </div>
        </div>

        {isConfigured && isAuthenticated && (
          <div className="flex items-center gap-1">
            {dueWords.length > 0 && (
              <button
                type="button"
                onClick={onToggleShowMeanings}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-600 transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-blue-600"
              >
                {showMeanings ? (
                  <EyeOff
                    className="h-3.5 w-3.5 text-blue-600"
                    aria-hidden="true"
                  />
                ) : (
                  <Eye
                    className="h-3.5 w-3.5 text-blue-600"
                    aria-hidden="true"
                  />
                )}
                <span>{showMeanings ? t.hideMeaning : t.showMeaning}</span>
              </button>
            )}

            <button
              type="button"
              disabled={loadingWords}
              onClick={onRefresh}
              aria-label={t.refreshAria}
              title={t.refreshAria}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loadingWords ? 'animate-spin text-blue-600' : ''}`}
                aria-hidden="true"
              />
            </button>
          </div>
        )}
      </div>

      {/* Body States */}
      {!loaded ? (
        <div className="flex min-h-[180px] items-center justify-center rounded-2xl border border-slate-200 bg-white p-6">
          <Loader2
            className="h-6 w-6 animate-spin text-blue-600"
            aria-hidden="true"
          />
        </div>
      ) : !isAuthenticated ? (
        <div className="rounded-2xl border border-blue-200 bg-gradient-to-b from-blue-50/80 to-white p-5 text-center shadow-2xs">
          <div className="mb-3 flex items-center justify-center gap-1.5 text-[11px] font-semibold">
            <span className="rounded-full bg-blue-600 px-2.5 py-0.5 text-white">
              1. {t.stepSignIn}
            </span>
            <span className="h-px w-3 bg-slate-200" aria-hidden="true" />
            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-slate-500">
              2. {t.stepGasUrl}
            </span>
          </div>
          <span className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-blue-100 text-blue-700">
            <Lock className="h-5 w-5" aria-hidden="true" />
          </span>
          <h3 className="mt-3 text-sm font-bold text-slate-900">
            {t.signInRequiredTitle}
          </h3>
          <p className="mt-1 text-xs leading-relaxed text-slate-600">
            {t.signInRequiredDesc}
          </p>
          {wordsError && (
            <p className="mt-2 rounded-lg bg-rose-50 px-2.5 py-1.5 text-[11px] font-medium text-rose-700">
              {wordsError}
            </p>
          )}
          <button
            type="button"
            disabled={signingIn}
            onClick={onSignIn}
            className="mt-4 inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-blue-700 disabled:opacity-60"
          >
            {signingIn ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{signingIn ? t.signingIn : t.signInGoogle}</span>
          </button>
        </div>
      ) : !isConfigured ? (
        <div className="rounded-2xl border border-blue-200 bg-gradient-to-b from-blue-50/80 to-white p-4 shadow-2xs">
          <div className="mb-3 flex items-center justify-center gap-1.5 text-[11px] font-semibold">
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-emerald-700 ring-1 ring-emerald-200">
              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
              {t.stepSignIn}
            </span>
            <span className="h-px w-3 bg-slate-200" aria-hidden="true" />
            <span className="rounded-full bg-blue-600 px-2.5 py-0.5 text-white">
              2. {t.stepGasUrl}
            </span>
          </div>

          <div className="text-center">
            <span className="mx-auto flex h-9 w-9 items-center justify-center rounded-full bg-blue-100 text-blue-700">
              <Link2 className="h-4 w-4" aria-hidden="true" />
            </span>
            <h3 className="mt-2 text-sm font-bold text-slate-900">
              {t.unconfiguredTitle}
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              {t.unconfiguredDesc}
            </p>
          </div>

          {authSession?.email && (
            <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
              <span className="truncate text-[11px] font-medium text-slate-600">
                {authSession.email}
              </span>
              <button
                type="button"
                onClick={onSignOut}
                className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold text-rose-600 hover:underline"
              >
                <LogOut className="h-3 w-3" aria-hidden="true" />
                <span>{t.signOut}</span>
              </button>
            </div>
          )}

          <form onSubmit={onSubmitGasUrl} className="mt-3 space-y-2.5">
            <input
              type="url"
              required
              value={gasUrl}
              onChange={(e) => {
                onGasUrlChange(e.target.value);
                if (gasInvalid) {
                  onGasInvalidChange(e.target.matches(':user-invalid'));
                }
              }}
              onBlur={(e) =>
                onGasInvalidChange(e.target.matches(':user-invalid'))
              }
              onInvalid={() => onGasInvalidChange(true)}
              placeholder="https://script.google.com/macros/s/.../exec"
              className="validated-input w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 focus:outline-none"
            />
            {errorMsg && (
              <p className="text-[11px] font-medium text-rose-600">{errorMsg}</p>
            )}
            <button
              type="submit"
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-blue-700"
            >
              <span>{t.continueBtn}</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </form>
        </div>
      ) : loadingWords && dueWords.length === 0 ? (
        <div className="flex min-h-[190px] flex-col items-center justify-center rounded-2xl border border-slate-200 bg-white p-6 text-slate-500">
          <Loader2
            className="h-6 w-6 animate-spin text-blue-600"
            aria-hidden="true"
          />
          <p className="mt-2.5 text-xs font-medium">{t.loadingWords}</p>
        </div>
      ) : wordsError && dueWords.length === 0 ? (
        <div
          role="alert"
          className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-center"
        >
          <AlertCircle
            className="mx-auto h-6 w-6 text-rose-600"
            aria-hidden="true"
          />
          <p className="mt-2 text-xs font-medium text-rose-900">{wordsError}</p>
          <div className="mt-3 flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={onRefresh}
              className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              <span>{t.retry}</span>
            </button>
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Settings className="h-3 w-3" aria-hidden="true" />
              <span>{t.settingsTitle}</span>
            </button>
          </div>
        </div>
      ) : dueWords.length === 0 ? (
        <div className="rounded-2xl border border-blue-100 bg-white p-6 text-center shadow-2xs">
          <CheckCircle2
            className="mx-auto h-9 w-9 text-blue-600"
            aria-hidden="true"
          />
          <h3 className="mt-2.5 text-sm font-bold text-slate-900">
            {t.allCaughtUpTitle}
          </h3>
          <p className="mt-1 text-xs leading-relaxed text-slate-500">
            {t.allCaughtUpDesc}
          </p>
        </div>
      ) : (
        <VirtualDueWordList
          words={dueWords}
          showMeanings={showMeanings}
          revealedIds={revealedIds}
          speechAvailable={speechAvailable}
          speakingId={speakingId}
          sheetLang={sheetLang}
          t={t}
          onToggleReveal={onToggleReveal}
          onSpeak={onSpeak}
        />
      )}

      {/* Launch Web App CTA */}
      <button
        type="button"
        onClick={onOpenWebApp}
        className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
      >
        <span>
          {dueWords.length > 0
            ? t.openWebAppWithCount(dueWords.length)
            : t.openWebApp}
        </span>
        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
