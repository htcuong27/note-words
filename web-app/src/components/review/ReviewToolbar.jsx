import { Keyboard, RefreshCw } from 'lucide-react';
import { formatCacheAge } from '../../utils/i18n';

export default function ReviewToolbar({
  t,
  currentLang,
  uiLang,
  dueOnly,
  spellingDrill = true,
  lastSyncedAt,
  loading,
  apiUrl,
  onChangeDueOnly,
  onToggleSpellingDrill,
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
        <div
          role="group"
          aria-label={t.filterGroupAria}
          className="inline-flex rounded-xl border border-stone-200 bg-white p-0.5 shadow-2xs"
        >
          <button
            type="button"
            onClick={() => onChangeDueOnly(true)}
            aria-pressed={dueOnly}
            className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 ${
              dueOnly
                ? 'bg-blue-700 text-white shadow-2xs'
                : 'text-stone-700 hover:text-stone-900'
            }`}
          >
            {t.dueBtn}
          </button>
          <button
            type="button"
            onClick={() => onChangeDueOnly(false)}
            aria-pressed={!dueOnly}
            className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 ${
              !dueOnly
                ? 'bg-blue-700 text-white shadow-2xs'
                : 'text-stone-700 hover:text-stone-900'
            }`}
          >
            {t.allBtn}
          </button>
        </div>

        {onToggleSpellingDrill && (
          <button
            type="button"
            onClick={onToggleSpellingDrill}
            aria-pressed={spellingDrill}
            title={
              spellingDrill ? t.spellingDrillOnTitle : t.spellingDrillOffTitle
            }
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold shadow-2xs transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 ${
              spellingDrill
                ? 'border-amber-300 bg-amber-50 text-amber-950 hover:bg-amber-100/80'
                : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-50'
            }`}
          >
            <Keyboard className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{t.spellingDrillLabel}</span>
          </button>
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
