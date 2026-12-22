import { m } from 'motion/react';
import { REVIEW_OPTIONS, previewNextIntervals } from '../utils/sm2';
import { getTranslations } from '../utils/i18n';

const BUTTON_STYLES = {
  again:
    'border-rose-200 bg-rose-50 text-rose-900 hover:bg-rose-100 hover:border-rose-300 focus-visible:outline-rose-700',
  hard:
    'border-amber-200 bg-amber-50 text-amber-950 hover:bg-amber-100 hover:border-amber-300 focus-visible:outline-amber-700',
  good:
    'border-blue-200 bg-blue-50 text-blue-950 hover:bg-blue-100 hover:border-blue-300 focus-visible:outline-blue-700',
  easy:
    'border-emerald-200 bg-emerald-50 text-emerald-950 hover:bg-emerald-100 hover:border-emerald-300 focus-visible:outline-emerald-700',
};

export default function ReviewControls({
  card,
  isFlipped,
  stage,
  onFlip,
  onStartPractice,
  onSkipToRate,
  onRate,
  suggestedQuality = null,
  uiLang = 'vi',
}) {
  const t = getTranslations(uiLang).controls;
  const activeStage = stage || (isFlipped ? 'rate' : 'front');

  if (activeStage === 'front') {
    return (
      <m.div
        key="controls-front"
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
        className="space-y-2.5"
      >
        <div className="flex justify-center">
          <m.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.98 }}
            onClick={onFlip}
            className="inline-flex w-full max-w-sm cursor-pointer items-center justify-center gap-2 rounded-xl bg-blue-700 px-6 py-3.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
          >
            <span>{t.showAnswer}</span>
            <kbd className="rounded bg-blue-600/90 px-1.5 py-0.5 font-mono text-xs text-blue-50">
              Space
            </kbd>
          </m.button>
        </div>
        <p className="text-center text-xs text-stone-600">
          {t.shortcutsLabel}{' '}
          <kbd className="font-mono font-medium text-stone-800">Space</kbd>{' '}
          {t.frontFlipHint} ·{' '}
          <kbd className="font-mono font-medium text-stone-800">P</kbd>{' '}
          {t.pronounceLabel}
        </p>
      </m.div>
    );
  }

  if (activeStage === 'back') {
    return (
      <m.div
        key="controls-back"
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
        className="space-y-2.5"
      >
        <div className="flex flex-wrap items-center justify-center gap-2.5">
          <m.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.98 }}
            onClick={onStartPractice}
            className="inline-flex min-w-[200px] flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl bg-blue-700 px-6 py-3.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 sm:max-w-xs"
          >
            <span>{t.startPractice}</span>
            <kbd className="rounded bg-blue-600/90 px-1.5 py-0.5 font-mono text-xs text-blue-50">
              Enter
            </kbd>
          </m.button>
          {onSkipToRate && (
            <m.button
              type="button"
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.98 }}
              onClick={onSkipToRate}
              className="inline-flex cursor-pointer items-center justify-center rounded-xl border border-stone-300 bg-white px-5 py-3.5 text-sm font-semibold text-stone-800 shadow-2xs transition-colors hover:border-stone-400 hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
            >
              {t.rateNow}
            </m.button>
          )}
        </div>
        <p className="text-center text-xs text-stone-600">
          {t.shortcutsLabel}{' '}
          <kbd className="font-mono font-medium text-stone-800">Space</kbd>{' '}
          {t.backFlipHint} ·{' '}
          <kbd className="font-mono font-medium text-stone-800">P</kbd>{' '}
          {t.pronounceLabel} ·{' '}
          <kbd className="font-mono font-medium text-stone-800">Enter</kbd>{' '}
          {t.startPractice}
        </p>
      </m.div>
    );
  }

  const previews = previewNextIntervals(card, uiLang);

  return (
    <m.div
      key="controls-rate"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
      className="space-y-2.5"
    >
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 sm:gap-3">
        {REVIEW_OPTIONS.map((opt, idx) => {
          const primaryLabel = uiLang === 'en' ? opt.label : opt.viLabel;
          const secondaryLabel = uiLang === 'en' ? opt.enSubLabel : opt.label;
          const isSuggested = suggestedQuality === opt.quality;
          return (
            <m.button
              key={opt.key}
              type="button"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{
                duration: 0.2,
                delay: idx * 0.035,
                ease: [0.22, 1, 0.36, 1],
              }}
              whileHover={{ y: -2 }}
              whileTap={{ scale: 0.97 }}
              onClick={() => onRate(opt.quality)}
              className={`group flex cursor-pointer flex-col items-center justify-center rounded-xl border px-3 py-3 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 ${BUTTON_STYLES[opt.key]} ${
                isSuggested ? 'ring-2 ring-amber-500/70 ring-offset-1' : ''
              }`}
            >
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-bold">{primaryLabel}</span>
                <kbd className="rounded bg-white/80 px-1.5 py-0.5 font-mono text-[11px] font-semibold dark:bg-black/30">
                  {opt.shortcut}
                </kbd>
              </div>
              <span className="nw-tabular mt-1 text-xs opacity-90">
                {secondaryLabel} · {previews[opt.quality]}
              </span>
            </m.button>
          );
        })}
      </div>
      <p className="text-center text-xs text-stone-600">
        {t.shortcutsLabel}{' '}
        <span className="font-mono text-stone-800">{t.rateShortcuts}</span> ·{' '}
        <kbd className="font-mono font-medium text-stone-800">P</kbd>{' '}
        {t.pronounceLabel}
      </p>
    </m.div>
  );
}
