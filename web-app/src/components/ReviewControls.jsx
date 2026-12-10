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
  uiLang = 'vi',
}) {
  const t = getTranslations(uiLang).controls;
  const activeStage = stage || (isFlipped ? 'rate' : 'front');

  if (activeStage === 'front') {
    return (
      <div className="space-y-2.5">
        <div className="flex justify-center">
          <button
            type="button"
            onClick={onFlip}
            className="inline-flex w-full max-w-sm cursor-pointer items-center justify-center gap-2 rounded-xl bg-blue-700 px-6 py-3.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
          >
            <span>{t.showAnswer}</span>
            <kbd className="rounded bg-blue-600/90 px-1.5 py-0.5 font-mono text-xs text-blue-50">
              Space
            </kbd>
          </button>
        </div>
        <p className="text-center text-xs text-stone-600">
          {t.shortcutsLabel}{' '}
          <kbd className="font-mono font-medium text-stone-800">Space</kbd>{' '}
          {t.frontFlipHint} ·{' '}
          <kbd className="font-mono font-medium text-stone-800">P</kbd>{' '}
          {t.pronounceLabel}
        </p>
      </div>
    );
  }

  if (activeStage === 'back') {
    return (
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={onStartPractice}
            className="inline-flex min-w-[200px] flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl bg-blue-700 px-6 py-3.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 sm:max-w-xs"
          >
            <span>{t.startPractice}</span>
            <kbd className="rounded bg-blue-600/90 px-1.5 py-0.5 font-mono text-xs text-blue-50">
              Enter
            </kbd>
          </button>
          {onSkipToRate && (
            <button
              type="button"
              onClick={onSkipToRate}
              className="inline-flex cursor-pointer items-center justify-center rounded-xl border border-stone-300 bg-white px-5 py-3.5 text-sm font-semibold text-stone-800 shadow-2xs transition-colors hover:border-stone-400 hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
            >
              {t.rateNow}
            </button>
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
      </div>
    );
  }

  const previews = previewNextIntervals(card, uiLang);

  return (
    <div className="space-y-2.5">
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 sm:gap-3">
        {REVIEW_OPTIONS.map((opt) => {
          const primaryLabel = uiLang === 'en' ? opt.label : opt.viLabel;
          const secondaryLabel = uiLang === 'en' ? opt.enSubLabel : opt.label;
          return (
            <button
              key={opt.key}
              type="button"
              onClick={() => onRate(opt.quality)}
              className={`group flex cursor-pointer flex-col items-center justify-center rounded-xl border px-3 py-3 transition-all active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 ${BUTTON_STYLES[opt.key]}`}
            >
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-bold">{primaryLabel}</span>
                <kbd className="rounded bg-white/80 px-1.5 py-0.5 font-mono text-[11px] font-semibold">
                  {opt.shortcut}
                </kbd>
              </div>
              <span className="nw-tabular mt-1 text-xs opacity-90">
                {secondaryLabel} · {previews[opt.quality]}
              </span>
            </button>
          );
        })}
      </div>
      <p className="text-center text-xs text-stone-600">
        {t.shortcutsLabel}{' '}
        <span className="font-mono text-stone-800">{t.rateShortcuts}</span> ·{' '}
        <kbd className="font-mono font-medium text-stone-800">P</kbd>{' '}
        {t.pronounceLabel}
      </p>
    </div>
  );
}
