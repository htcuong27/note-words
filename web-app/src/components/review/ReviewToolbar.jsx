import { Keyboard, RefreshCw } from 'lucide-react';
import { LayoutGroup, m } from 'motion/react';
import { formatCacheAge } from '../../utils/i18n';
import { SPELLING_MODES } from '../../utils/wordFill';

const PILL_SPRING = {
  type: 'spring',
  stiffness: 460,
  damping: 34,
  mass: 0.75,
};

export default function ReviewToolbar({
  t,
  currentLang,
  uiLang,
  dueOnly,
  spellingMode = SPELLING_MODES.FILL,
  lastSyncedAt,
  loading,
  apiUrl,
  onChangeDueOnly,
  onChangeSpellingMode,
  onReload,
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="nw-headword text-xl font-bold text-stone-900 sm:text-2xl">
          {t.title}
        </h1>
        <p className="text-sm text-stone-600">
          {t.sheetPrefix}{' '}
          <span className="font-semibold text-blue-800">{currentLang}</span> ·{' '}
          {dueOnly ? t.modeDue : t.modeAll}
          {lastSyncedAt ? ` · ${formatCacheAge(lastSyncedAt, uiLang)}` : ''}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <LayoutGroup id="nw-review-due-filter">
          <div
            role="group"
            aria-label={t.filterGroupAria}
            className="inline-flex rounded-xl border border-stone-200 bg-white p-0.5 shadow-2xs"
          >
            {[
              { value: true, label: t.dueBtn },
              { value: false, label: t.allBtn },
            ].map((opt) => {
              const active = dueOnly === opt.value;
              return (
                <button
                  key={String(opt.value)}
                  type="button"
                  onClick={() => onChangeDueOnly(opt.value)}
                  aria-pressed={active}
                  className={`relative cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 ${
                    active ? 'text-white' : 'text-stone-700 hover:text-stone-900'
                  }`}
                >
                  {active && (
                    <m.span
                      layoutId="nw-review-filter-pill"
                      transition={PILL_SPRING}
                      className="absolute inset-0 rounded-lg bg-blue-700 shadow-2xs"
                      aria-hidden="true"
                    />
                  )}
                  <span className="relative z-10">{opt.label}</span>
                </button>
              );
            })}
          </div>
        </LayoutGroup>

        {onChangeSpellingMode && (
          <LayoutGroup id="nw-review-spelling-mode">
            <div
              role="group"
              aria-label={t.spellingModeGroupAria}
              className="inline-flex items-center rounded-xl border border-stone-200 bg-white p-0.5 shadow-2xs"
            >
              <span
                className="inline-flex items-center px-2 text-stone-500"
                title={t.spellingDrillLabel}
              >
                <Keyboard className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              </span>
              {[
                {
                  value: SPELLING_MODES.OFF,
                  label: t.spellingModeOff,
                  title: t.spellingModeOffTitle,
                },
                {
                  value: SPELLING_MODES.FILL,
                  label: t.spellingModeFill,
                  title: t.spellingModeFillTitle,
                },
                {
                  value: SPELLING_MODES.FULL,
                  label: t.spellingModeFull,
                  title: t.spellingModeFullTitle,
                },
              ].map((opt) => {
                const active = spellingMode === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => onChangeSpellingMode(opt.value)}
                    aria-pressed={active}
                    title={opt.title}
                    className={`relative cursor-pointer rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 ${
                      active
                        ? 'text-white'
                        : 'text-stone-700 hover:text-stone-900'
                    }`}
                  >
                    {active && (
                      <m.span
                        layoutId="nw-spelling-mode-pill"
                        transition={PILL_SPRING}
                        className={`absolute inset-0 rounded-lg shadow-2xs ${
                          opt.value === SPELLING_MODES.OFF
                            ? 'bg-stone-700'
                            : 'bg-amber-500'
                        }`}
                        aria-hidden="true"
                      />
                    )}
                    <span className="relative z-10">{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </LayoutGroup>
        )}

        <button
          type="button"
          onClick={onReload}
          disabled={loading || !apiUrl}
          aria-label={t.reloadAria}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-stone-700 shadow-2xs transition-colors hover:border-stone-300 hover:bg-stone-50 hover:text-stone-900 focus-visible:outline-2 focus-visible:outline-blue-700 disabled:opacity-50"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-blue-700' : ''}`}
            aria-hidden="true"
          />
          {t.reloadBtn}
        </button>
      </div>
    </div>
  );
}
