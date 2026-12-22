import { AnimatePresence, m } from 'motion/react';
import {
  AlertCircle,
  CheckCircle2,
  CloudOff,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Undo2,
} from 'lucide-react';

export function ReviewNotices({
  requeuedWord,
  syncError,
  outboxCount = 0,
  retryingOutbox = false,
  onRetrySync,
  undoWord,
  onUndoRating,
  t,
}) {
  return (
    <AnimatePresence initial={false}>
      {undoWord && onUndoRating && (
        <m.div
          key="undo-notice"
          role="status"
          aria-live="polite"
          initial={{ opacity: 0, y: -6, scale: 0.99 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -6, scale: 0.99 }}
          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
          className="flex items-center justify-between gap-3 rounded-xl border border-stone-200 bg-white px-3.5 py-2.5 text-xs font-medium text-stone-800 shadow-2xs"
        >
          <span>{t.ratedUndoNotice(undoWord)}</span>
          <button
            type="button"
            onClick={onUndoRating}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-stone-300 bg-[#FAF8F4] px-2.5 py-1 text-xs font-semibold text-blue-800 transition-colors hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-blue-700"
          >
            <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t.undoBtn}</span>
            <kbd className="rounded bg-stone-200/80 px-1 py-0.5 font-mono text-[10px] text-stone-700">
              {t.undoShortcutHint || 'Z'}
            </kbd>
          </button>
        </m.div>
      )}

      {requeuedWord && (
        <m.div
          key="requeue-notice"
          role="status"
          aria-live="polite"
          initial={{ opacity: 0, y: -6, scale: 0.99 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -6, scale: 0.99 }}
          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
          className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-950"
        >
          <RotateCcw
            className="h-4 w-4 shrink-0 text-amber-700"
            aria-hidden="true"
          />
          <span>{t.requeuedNotice(requeuedWord)}</span>
        </m.div>
      )}

      {(syncError || outboxCount > 0) && (
        <m.div
          key="sync-error-notice"
          role={syncError ? 'alert' : 'status'}
          aria-live="polite"
          initial={{ opacity: 0, y: -6, scale: 0.99 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -6, scale: 0.99 }}
          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
          className={`flex flex-wrap items-center justify-between gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs ${
            syncError
              ? 'border-rose-200 bg-rose-50 text-rose-800'
              : 'border-amber-200 bg-amber-50 text-amber-950'
          }`}
        >
          <span className="flex min-w-0 flex-1 items-start gap-2">
            {syncError ? (
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <CloudOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
            )}
            <span>
              {syncError || t.outboxPendingNotice(outboxCount)}
            </span>
          </span>
          {onRetrySync && outboxCount > 0 && (
            <button
              type="button"
              disabled={retryingOutbox}
              onClick={onRetrySync}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-current/25 bg-white/90 px-2.5 py-1 text-xs font-semibold text-stone-800 transition-colors hover:bg-white focus-visible:outline-2 focus-visible:outline-blue-700 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${retryingOutbox ? 'animate-spin text-blue-700' : ''}`}
                aria-hidden="true"
              />
              <span>{retryingOutbox ? t.retryingSync : t.retrySyncBtn}</span>
            </button>
          )}
        </m.div>
      )}
    </AnimatePresence>
  );
}

export function ReviewNoApiState({ t, onOpenSettings }) {
  return (
    <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-10 text-center">
      <p className="text-sm font-medium text-stone-700">{t.noApiPrompt}</p>
      <button
        type="button"
        onClick={onOpenSettings}
        className="mt-4 inline-flex cursor-pointer items-center rounded-xl bg-blue-700 px-4 py-2 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
      >
        {t.openSettings}
      </button>
    </div>
  );
}

export function ReviewLoadingState({ t }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-[300px] flex-col items-center justify-center rounded-2xl border border-stone-200 bg-white p-8 text-stone-600"
    >
      <Loader2
        className="h-7 w-7 animate-spin text-blue-700"
        aria-hidden="true"
      />
      <p className="mt-3 text-sm font-medium">{t.loadingCards}</p>
    </div>
  );
}

export function ReviewErrorState({ error, t, onRetry }) {
  return (
    <div
      role="alert"
      className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-center"
    >
      <AlertCircle
        className="mx-auto h-8 w-8 text-rose-600"
        aria-hidden="true"
      />
      <p className="mt-2 text-sm font-semibold text-rose-900">{error}</p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-700"
      >
        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
        {t.retry}
      </button>
    </div>
  );
}

export function ReviewDoneState({
  totalInitial,
  dueOnly,
  weakCount = 0,
  onStartWrapUp,
  t,
  onReviewAll,
  onCheckAgain,
}) {
  return (
    <div className="rounded-2xl border border-stone-200 bg-white p-10 text-center shadow-xs">
      <m.div
        initial={{ opacity: 0, scale: 0.6, rotate: -14 }}
        animate={{ opacity: 1, scale: 1, rotate: 0 }}
        transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
      >
        <CheckCircle2
          className="mx-auto h-12 w-12 text-emerald-700"
          aria-hidden="true"
        />
      </m.div>
      <m.h2
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.28, delay: 0.08, ease: [0.22, 1, 0.36, 1] }}
        className="nw-headword mt-3 text-xl font-bold text-stone-900"
      >
        {totalInitial > 0
          ? t.doneSession
          : dueOnly
            ? t.emptyDue
            : t.emptySheet}
      </m.h2>
      <m.p
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.28, delay: 0.14, ease: [0.22, 1, 0.36, 1] }}
        className="mt-1.5 text-sm text-stone-600"
      >
        {dueOnly ? t.dueHint : t.emptyHint}
      </m.p>
      <m.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.28, delay: 0.2, ease: [0.22, 1, 0.36, 1] }}
        className="mt-5 flex flex-col items-center gap-3"
      >
        {weakCount >= 2 && onStartWrapUp && (
          <div className="w-full max-w-md rounded-2xl border border-amber-200 bg-amber-50/75 p-4 text-left">
            <div className="flex items-start gap-2.5">
              <Sparkles
                className="mt-0.5 h-5 w-5 shrink-0 text-amber-700"
                aria-hidden="true"
              />
              <div className="space-y-1">
                <p className="text-sm font-bold text-stone-900">
                  {t.wrapUpTitle(weakCount)}
                </p>
                <p className="text-xs leading-relaxed text-stone-600">
                  {t.wrapUpDesc}
                </p>
                <button
                  type="button"
                  onClick={onStartWrapUp}
                  className="mt-2 inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white shadow-2xs hover:bg-amber-700"
                >
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t.wrapUpBtn}</span>
                </button>
              </div>
            </div>
          </div>
        )}
        <div className="flex flex-wrap justify-center gap-2.5">
          {dueOnly && (
            <m.button
              type="button"
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.98 }}
              onClick={onReviewAll}
              className="inline-flex cursor-pointer items-center rounded-xl bg-blue-700 px-4 py-2 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
            >
              {t.reviewAllCta}
            </m.button>
          )}
          <m.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.98 }}
            onClick={onCheckAgain}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-4 py-2 text-sm font-medium text-stone-700 hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            {t.checkAgain}
          </m.button>
        </div>
      </m.div>
    </div>
  );
}
