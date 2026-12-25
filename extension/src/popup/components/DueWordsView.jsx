import { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  CloudOff,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  LogIn,
  LogOut,
  PauseCircle,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  X,
  Zap,
} from 'lucide-react';
import { formatCacheTime } from '../i18n';
import VirtualDueWordList from './VirtualDueWordList';
import MiniDrillModal from './MiniDrillModal';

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
  uiLang,
  pendingCount,
  isPaused,
  pausedMinutesLeft,
  currentHostname,
  isCurrentSiteDisabled,
  undoEntry,
  t,
  onToggleShowMeanings,
  onRefresh,
  onFlushPending,
  onResumeCapture,
  onEnableCurrentSite,
  onUndoReview,
  onRateWord,
  onQuickAddWord,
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
  const isReady = isAuthenticated && isConfigured;
  const activeSignInError = wordsError || errorMsg;

  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState('all'); // 'all' | 'new' | 'review'
  const [showMiniDrill, setShowMiniDrill] = useState(false);
  const [showQuickAdd, setShowQuickAdd] = useState(false);
  const [quickWord, setQuickWord] = useState('');
  const [quickMeaning, setQuickMeaning] = useState('');
  const [quickContext, setQuickContext] = useState('');
  const [quickSaving, setQuickSaving] = useState(false);
  const [quickFeedback, setQuickFeedback] = useState(null); // { type: 'success'|'warning'|'error', text: string }

  const filteredWords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return dueWords.filter((item) => {
      const rep = Number(item.repetition) || 0;
      if (filterMode === 'new' && rep !== 0) return false;
      if (filterMode === 'review' && rep === 0) return false;
      if (!q) return true;
      return (
        String(item.word || '').toLowerCase().includes(q) ||
        String(item.meaning || '').toLowerCase().includes(q) ||
        String(item.context || '').toLowerCase().includes(q)
      );
    });
  }, [dueWords, searchQuery, filterMode]);

  const handleQuickAddSubmit = async (e) => {
    e.preventDefault();
    const cleanedWord = quickWord.trim();
    if (!cleanedWord || quickSaving || !onQuickAddWord) return;

    setQuickSaving(true);
    setQuickFeedback(null);
    try {
      const res = await onQuickAddWord({
        word: cleanedWord,
        meaning: quickMeaning.trim(),
        context: quickContext.trim(),
      });
      if (res?.ok) {
        if (res.queued) {
          setQuickFeedback({ type: 'warning', text: t.quickAddQueued(cleanedWord) });
        } else if (res.duplicate) {
          setQuickFeedback({ type: 'warning', text: t.quickAddDuplicate(cleanedWord) });
        } else {
          setQuickFeedback({ type: 'success', text: t.quickAddSaved(cleanedWord) });
        }
        setQuickWord('');
        setQuickMeaning('');
        setQuickContext('');
      } else if (res?.duplicate) {
        setQuickFeedback({ type: 'warning', text: t.quickAddDuplicate(cleanedWord) });
      } else {
        setQuickFeedback({
          type: 'error',
          text: res?.error || 'Failed to save word.',
        });
      }
    } finally {
      setQuickSaving(false);
    }
  };

  return (
    <div className="space-y-3.5">
      {/* Section Title + Due Count Badge + Quick Controls (only when ready) */}
      {isReady && (
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-amber-200/80 bg-amber-50 text-amber-900">
              <BookOpen className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h1 className="nw-headword truncate text-base leading-tight font-bold text-stone-900">
                  {t.wordsHeading}
                </h1>
                <span
                  aria-label={t.dueCountAria(dueWords.length)}
                  className={`nw-count-badge nw-tabular inline-flex shrink-0 min-w-5 items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] leading-none font-bold ${
                    dueWords.length > 0
                      ? 'bg-blue-700 text-white shadow-2xs'
                      : 'bg-stone-200 text-stone-800'
                  }`}
                >
                  {dueWords.length}
                </span>
              </div>
              {lastUpdatedAt && (
                <p className="mt-0.5 truncate text-[11px] leading-tight text-stone-600">
                  {formatCacheTime(lastUpdatedAt, t)}
                </p>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {dueWords.length > 0 && (
              <button
                type="button"
                onClick={onToggleShowMeanings}
                className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg border border-stone-200 bg-white px-2 text-[11px] font-semibold text-stone-700 transition-colors hover:border-stone-300 hover:bg-stone-50 hover:text-stone-900 focus-visible:outline-2 focus-visible:outline-blue-700"
              >
                {showMeanings ? (
                  <EyeOff
                    className="h-3.5 w-3.5 shrink-0 text-blue-700"
                    aria-hidden="true"
                  />
                ) : (
                  <Eye
                    className="h-3.5 w-3.5 shrink-0 text-blue-700"
                    aria-hidden="true"
                  />
                )}
                <span>{showMeanings ? t.hideMeaning : t.showMeaning}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setShowQuickAdd((prev) => !prev);
                setQuickFeedback(null);
              }}
              aria-expanded={showQuickAdd}
              aria-label={t.quickAddAria}
              title={t.quickAddAria}
              className={`inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 ${
                showQuickAdd
                  ? 'border-blue-700 bg-blue-700 text-white'
                  : 'border-stone-200 bg-white text-blue-700 hover:border-blue-200 hover:bg-blue-50'
              }`}
            >
              <Plus
                className={`h-3.5 w-3.5 transition-transform duration-150 ${
                  showQuickAdd ? 'rotate-45' : 'rotate-0'
                }`}
                aria-hidden="true"
              />
            </button>

            <button
              type="button"
              disabled={loadingWords}
              onClick={onRefresh}
              aria-label={t.refreshAria}
              title={t.refreshAria}
              className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-stone-200 bg-white text-stone-700 transition-colors hover:border-stone-300 hover:bg-stone-50 hover:text-stone-900 focus-visible:outline-2 focus-visible:outline-blue-700 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loadingWords ? 'animate-spin text-blue-700' : ''}`}
                aria-hidden="true"
              />
            </button>
          </div>
        </div>
      )}

      {/* Collapsible Quick Add Word Form */}
      {isReady && showQuickAdd && (
        <form
          onSubmit={handleQuickAddSubmit}
          className="nw-reveal-in space-y-2 rounded-xl border border-blue-200/80 bg-white p-3 shadow-2xs"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-stone-900">
              {t.quickAddTitle}
            </span>
            <button
              type="button"
              onClick={() => setShowQuickAdd(false)}
              className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded text-stone-500 hover:bg-stone-100 hover:text-stone-800"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
          <input
            type="text"
            required
            value={quickWord}
            onChange={(e) => setQuickWord(e.target.value)}
            placeholder={t.quickAddWordPlaceholder}
            className="w-full rounded-lg border border-stone-300 bg-[#FAF8F4] px-2.5 py-1.5 text-xs text-stone-900 placeholder:text-stone-500 focus:border-blue-700 focus:bg-white focus:ring-2 focus:ring-blue-700/20 focus:outline-none"
          />
          <input
            type="text"
            value={quickMeaning}
            onChange={(e) => setQuickMeaning(e.target.value)}
            placeholder={t.quickAddMeaningPlaceholder}
            className="w-full rounded-lg border border-stone-200 bg-[#FAF8F4] px-2.5 py-1.5 text-xs text-stone-900 placeholder:text-stone-500 focus:border-blue-700 focus:bg-white focus:ring-2 focus:ring-blue-700/20 focus:outline-none"
          />
          <input
            type="text"
            value={quickContext}
            onChange={(e) => setQuickContext(e.target.value)}
            placeholder={t.quickAddContextPlaceholder}
            className="w-full rounded-lg border border-stone-200 bg-[#FAF8F4] px-2.5 py-1.5 text-xs text-stone-900 placeholder:text-stone-500 focus:border-blue-700 focus:bg-white focus:ring-2 focus:ring-blue-700/20 focus:outline-none"
          />
          <div className="flex items-center justify-between gap-2 pt-0.5">
            {quickFeedback ? (
              <p
                role="status"
                className={`truncate text-[11px] font-medium ${
                  quickFeedback.type === 'success'
                    ? 'text-emerald-700'
                    : quickFeedback.type === 'warning'
                      ? 'text-amber-800'
                      : 'text-rose-700'
                }`}
              >
                {quickFeedback.text}
              </p>
            ) : (
              <span />
            )}
            <button
              type="submit"
              disabled={quickSaving || !quickWord.trim()}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-blue-700 px-3 py-1.5 text-[11px] font-semibold text-white transition-colors hover:bg-blue-800 disabled:opacity-50"
            >
              {quickSaving && (
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              )}
              <span>{quickSaving ? t.quickAddSaving : t.quickAddSubmit}</span>
            </button>
          </div>
        </form>
      )}

      {/* Quick 5-word Mini Cloze Drill trigger */}
      {isReady && dueWords.length > 0 && !showMiniDrill && (
        <button
          type="button"
          onClick={() => setShowMiniDrill(true)}
          className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50/70 px-3 py-2 text-xs font-semibold text-blue-800 transition-colors hover:bg-blue-100/70 focus-visible:outline-2 focus-visible:outline-blue-700"
        >
          <Zap className="h-3.5 w-3.5 text-blue-700" aria-hidden="true" />
          <span>{t.miniDrillBtn}</span>
        </button>
      )}

      {/* Mini Cloze Drill Modal (inline) */}
      {isReady && showMiniDrill && (
        <MiniDrillModal
          dueWords={dueWords}
          sheetLang={sheetLang}
          uiLang={uiLang}
          speechAvailable={speechAvailable}
          t={t}
          onRateWord={(item, quality) => onRateWord(item, quality, { immediate: true })}
          onClose={() => setShowMiniDrill(false)}
        />
      )}

      {/* Search & Filter Bar */}
      {isReady && dueWords.length > 0 && !showMiniDrill && (
        <div className="space-y-1.5">
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-stone-400"
              aria-hidden="true"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t.searchPlaceholder}
              className="w-full rounded-xl border border-stone-200 bg-white py-1.5 pr-7 pl-8 text-xs text-stone-900 placeholder:text-stone-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/15 focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label={t.clearSearchAria}
                className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer rounded p-0.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
          </div>
          <div className="flex items-center gap-1">
            {[
              { id: 'all', label: t.filterAll },
              { id: 'new', label: t.filterNew },
              { id: 'review', label: t.filterReview },
            ].map((tab) => {
              const active = filterMode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilterMode(tab.id)}
                  aria-pressed={active}
                  className={`cursor-pointer rounded-lg px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                    active
                      ? 'bg-blue-700 text-white'
                      : 'border border-stone-200 bg-white text-stone-700 hover:bg-stone-50'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Status Banners: Offline Queue / Capture Paused or Site Disabled */}
      {isReady && pendingCount > 0 && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-medium text-amber-950"
        >
          <span className="flex min-w-0 items-center gap-1.5 truncate">
            <CloudOff className="h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
            <span className="truncate">{t.pendingSyncMsg(pendingCount)}</span>
          </span>
          <button
            type="button"
            disabled={loadingWords}
            onClick={onFlushPending}
            className="shrink-0 cursor-pointer rounded-md bg-amber-700 px-2 py-0.5 text-[10px] font-semibold text-white transition-colors hover:bg-amber-800 disabled:opacity-50"
          >
            {t.syncNow}
          </button>
        </div>
      )}

      {isReady && (isPaused || (currentHostname && isCurrentSiteDisabled)) && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-stone-200 bg-stone-100/90 px-3 py-2 text-[11px] font-medium text-stone-800">
          <span className="flex min-w-0 items-center gap-1.5 truncate">
            <PauseCircle className="h-3.5 w-3.5 shrink-0 text-stone-600" aria-hidden="true" />
            <span className="truncate">
              {isPaused
                ? t.pausedRemaining(pausedMinutesLeft)
                : t.disabledOnSite(currentHostname)}
            </span>
          </span>
          <button
            type="button"
            onClick={isPaused ? onResumeCapture : onEnableCurrentSite}
            className="shrink-0 cursor-pointer rounded-md border border-stone-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-blue-700 transition-colors hover:bg-blue-50"
          >
            {isPaused ? t.resumeNow : t.enableSite}
          </button>
        </div>
      )}

      {/* Body States */}
      {!loaded ? (
        <div
          role="status"
          aria-live="polite"
          className="flex min-h-[180px] items-center justify-center rounded-2xl border border-stone-200 bg-white p-6"
        >
          <Loader2
            className="h-6 w-6 animate-spin text-blue-700"
            aria-hidden="true"
          />
          <span className="sr-only">{t.loadingWords}</span>
        </div>
      ) : !isAuthenticated ? (
        <div className="rounded-2xl border border-stone-200/90 bg-white p-5 text-center shadow-xs">
          <ol className="mb-4 flex items-center justify-center gap-1.5 text-xs font-semibold">
            <li className="whitespace-nowrap rounded-full bg-blue-700 px-2.5 py-0.5 text-white">
              1 {t.stepSignIn}
            </li>
            <li className="h-px w-3 bg-stone-300" aria-hidden="true" />
            <li className="whitespace-nowrap rounded-full border border-stone-200 bg-stone-100 px-2.5 py-0.5 text-stone-700">
              2 {t.stepGasUrl}
            </li>
          </ol>
          <h1 className="nw-headword text-balance text-lg font-bold text-stone-900">
            {t.signInRequiredTitle}
          </h1>
          <p className="mt-1.5 text-xs leading-relaxed text-stone-600">
            {t.signInRequiredDesc}
          </p>
          {activeSignInError && (
            <p
              role="alert"
              className="mt-2.5 rounded-xl border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-800"
            >
              {activeSignInError}
            </p>
          )}
          <button
            type="button"
            disabled={signingIn}
            onClick={onSignIn}
            className="mt-4 inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-blue-700 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-60"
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
        <div className="rounded-2xl border border-stone-200/90 bg-white p-4 shadow-xs">
          <ol className="mb-3.5 flex items-center justify-center gap-1.5 text-xs font-semibold">
            <li className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-emerald-50 px-2.5 py-0.5 text-emerald-800 ring-1 ring-emerald-200">
              <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{t.stepSignIn}</span>
            </li>
            <li className="h-px w-3 bg-stone-300" aria-hidden="true" />
            <li className="whitespace-nowrap rounded-full bg-blue-700 px-2.5 py-0.5 text-white">
              2 {t.stepGasUrl}
            </li>
          </ol>

          <div className="text-center">
            <h1 className="nw-headword text-balance text-lg font-bold text-stone-900">
              {t.unconfiguredTitle}
            </h1>
            <p className="mt-1 text-xs leading-relaxed text-stone-600">
              {t.unconfiguredDesc}
            </p>
          </div>

          {authSession?.email && (
            <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-stone-200 bg-[#FAF8F4] px-2.5 py-1.5">
              <span className="truncate text-xs font-medium text-stone-700">
                {authSession.email}
              </span>
              <button
                type="button"
                onClick={onSignOut}
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-xs font-semibold text-rose-700 hover:underline focus-visible:outline-2 focus-visible:outline-blue-700"
              >
                <LogOut className="h-3 w-3" aria-hidden="true" />
                <span>{t.signOut}</span>
              </button>
            </div>
          )}

          <form onSubmit={onSubmitGasUrl} noValidate className="mt-3 space-y-2.5">
            <div className="space-y-1">
              <label
                htmlFor="ext-onboarding-gas-url"
                className="block text-xs font-semibold text-stone-800"
              >
                {t.gasLabel}
              </label>
              <input
                id="ext-onboarding-gas-url"
                type="url"
                required
                value={gasUrl}
                onChange={(e) => {
                  onGasUrlChange(e.target.value);
                  if (gasInvalid) onGasInvalidChange(false);
                }}
                aria-invalid={gasInvalid || Boolean(errorMsg) ? 'true' : 'false'}
                aria-describedby={errorMsg ? 'ext-onboarding-gas-err' : undefined}
                placeholder="https://script.google.com/macros/s/.../exec"
                className={`w-full rounded-xl border bg-white px-3 py-2 text-xs text-stone-900 placeholder:text-stone-500 focus:ring-2 focus:outline-none ${
                  gasInvalid || errorMsg
                    ? 'border-rose-500 focus:border-rose-600 focus:ring-rose-500/20'
                    : 'border-stone-300 focus:border-blue-700 focus:ring-blue-700/20'
                }`}
              />
              {errorMsg && (
                <p
                  id="ext-onboarding-gas-err"
                  role="alert"
                  className="flex items-start gap-1 text-xs font-medium text-rose-700"
                >
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{errorMsg}</span>
                </p>
              )}
            </div>
            <button
              type="submit"
              className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-blue-700 px-4 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
            >
              <span>{t.continueBtn}</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </form>

          {Array.isArray(t.setupGuideSteps) && t.setupGuideSteps.length > 0 && (
            <details className="group mt-3 rounded-xl border border-stone-200 bg-[#FAF8F4] px-3 py-2 text-[11px] text-stone-700">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-semibold text-stone-800 focus-visible:outline-2 focus-visible:outline-blue-700">
                <span>{t.setupGuideToggle}</span>
                <ChevronDown
                  className="h-3.5 w-3.5 shrink-0 text-stone-600 transition-transform group-open:rotate-180"
                  aria-hidden="true"
                />
              </summary>
              <ol className="mt-2 list-decimal space-y-1 pl-4 leading-relaxed text-stone-700">
                {t.setupGuideSteps.map((step, idx) => (
                  <li key={idx}>{step}</li>
                ))}
              </ol>
            </details>
          )}
        </div>
      ) : loadingWords && dueWords.length === 0 ? (
        <div
          role="status"
          aria-live="polite"
          className="flex min-h-[190px] flex-col items-center justify-center rounded-2xl border border-stone-200 bg-white p-6 text-stone-600"
        >
          <Loader2
            className="h-6 w-6 animate-spin text-blue-700"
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
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 focus-visible:outline-2 focus-visible:outline-rose-700"
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              <span>{t.retry}</span>
            </button>
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-blue-700"
            >
              <Settings className="h-3 w-3" aria-hidden="true" />
              <span>{t.settingsTitle}</span>
            </button>
          </div>
        </div>
      ) : dueWords.length === 0 ? (
        <div className="rounded-2xl border border-stone-200 bg-white p-6 text-center shadow-2xs">
          <CheckCircle2
            className="nw-caught-icon mx-auto h-9 w-9 text-emerald-700"
            aria-hidden="true"
          />
          <h2 className="nw-headword mt-2.5 text-base font-bold text-stone-900">
            {t.allCaughtUpTitle}
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-stone-600">
            {t.allCaughtUpDesc}
          </p>
        </div>
      ) : filteredWords.length === 0 ? (
        <div className="rounded-2xl border border-stone-200 bg-white p-5 text-center shadow-2xs">
          <p className="text-xs font-medium text-stone-600">{t.noFilterMatch}</p>
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              setFilterMode('all');
            }}
            className="mt-2 inline-flex cursor-pointer items-center rounded-lg border border-stone-300 bg-[#FAF8F4] px-2.5 py-1 text-[11px] font-semibold text-stone-800 hover:bg-stone-100"
          >
            {t.resetFilter}
          </button>
        </div>
      ) : !showMiniDrill ? (
        <VirtualDueWordList
          words={filteredWords}
          showMeanings={showMeanings}
          revealedIds={revealedIds}
          speechAvailable={speechAvailable}
          speakingId={speakingId}
          sheetLang={sheetLang}
          uiLang={uiLang}
          t={t}
          onToggleReveal={onToggleReveal}
          onSpeak={onSpeak}
          onRate={onRateWord}
        />
      ) : null}

      {/* Undo Review Toast (3.5s window) */}
      {undoEntry && (
        <div
          role="status"
          aria-live="polite"
          className="nw-reveal-in flex items-center justify-between gap-2 rounded-xl border border-stone-800 bg-stone-900 px-3 py-2 text-[11px] font-medium text-stone-100 shadow-sm"
        >
          <span className="truncate">
            {t.reviewedToast(undoEntry.item.word, undoEntry.intervalLabel)}
          </span>
          <button
            type="button"
            onClick={onUndoReview}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md bg-blue-600 px-2 py-0.5 text-[11px] font-semibold text-white transition-colors hover:bg-blue-500 focus-visible:outline-2 focus-visible:outline-white"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            <span>{t.undo}</span>
          </button>
        </div>
      )}

      {/* Launch Web App CTA */}
      <button
        type="button"
        onClick={onOpenWebApp}
        className={`inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl px-3.5 py-2.5 text-xs font-semibold transition-all hover:-translate-y-0.5 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${
          isAuthenticated && isConfigured
            ? 'bg-blue-700 text-white shadow-xs hover:bg-blue-800'
            : 'border border-stone-300 bg-white text-stone-800 shadow-2xs hover:bg-stone-50'
        }`}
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
