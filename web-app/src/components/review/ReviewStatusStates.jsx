import { useEffect, useRef } from 'react';
import gsap from 'gsap';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  RotateCcw,
  Undo2,
} from 'lucide-react';

export function ReviewNotices({
  requeuedWord,
  syncError,
  undoWord,
  onUndoRating,
  t,
}) {
  return (
    <AnimatePresence initial={false}>
      {undoWord && onUndoRating && (
        <motion.div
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
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-stone-300 bg-[#FAF8F4] px-2.5 py-1 text-xs font-semibold text-blue-800 transition-colors hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-blue-700"
          >
            <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t.undoBtn}</span>
          </button>
        </motion.div>
      )}

      {requeuedWord && (
        <motion.div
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
        </motion.div>
      )}

      {syncError && (
        <motion.div
          key="sync-error-notice"
          role="alert"
          initial={{ opacity: 0, y: -6, scale: 0.99 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -6, scale: 0.99 }}
          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
          className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{syncError}</span>
        </motion.div>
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
  t,
  onReviewAll,
  onCheckAgain,
}) {
  const containerRef = useRef(null);

  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;

    const mm = gsap.matchMedia();
    mm.add(
      { reduceMotion: '(prefers-reduced-motion: reduce)' },
      (context) => {
        const { reduceMotion } = context.conditions;
        if (reduceMotion) return;

        const tl = gsap.timeline();
        tl.from('.nw-done-icon', {
          scale: 0.5,
          rotation: -18,
          autoAlpha: 0,
          duration: 0.45,
          ease: 'back.out(1.7)',
          clearProps: 'transform,opacity,visibility',
        }).from(
          '.nw-done-item',
          {
            y: 12,
            autoAlpha: 0,
            duration: 0.32,
            stagger: 0.08,
            ease: 'power2.out',
            clearProps: 'transform,opacity,visibility',
          },
          '-=0.2'
        );
      },
      containerRef
    );

    return () => mm.revert();
  }, [totalInitial, dueOnly]);

  return (
    <div
      ref={containerRef}
      className="rounded-2xl border border-stone-200 bg-white p-10 text-center shadow-xs"
    >
      <CheckCircle2
        className="nw-done-icon mx-auto h-12 w-12 text-emerald-700"
        aria-hidden="true"
      />
      <h2 className="nw-done-item nw-headword mt-3 text-xl font-bold text-stone-900">
        {totalInitial > 0
          ? t.doneSession
          : dueOnly
            ? t.emptyDue
            : t.emptySheet}
      </h2>
      <p className="nw-done-item mt-1.5 text-sm text-stone-600">
        {dueOnly ? t.dueHint : t.emptyHint}
      </p>
      <div className="nw-done-item mt-5 flex flex-wrap justify-center gap-2.5">
        {dueOnly && (
          <motion.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.98 }}
            onClick={onReviewAll}
            className="inline-flex cursor-pointer items-center rounded-xl bg-blue-700 px-4 py-2 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
          >
            {t.reviewAllCta}
          </motion.button>
        )}
        <motion.button
          type="button"
          whileHover={{ y: -1 }}
          whileTap={{ scale: 0.98 }}
          onClick={onCheckAgain}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-4 py-2 text-sm font-medium text-stone-700 hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          {t.checkAgain}
        </motion.button>
      </div>
    </div>
  );
}
