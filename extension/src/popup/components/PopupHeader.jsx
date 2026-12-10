import { Settings } from 'lucide-react';

export default function PopupHeader({
  view,
  uiLang,
  t,
  showSettingsButton = true,
  onChangeUiLang,
  onToggleSettings,
}) {
  return (
    <header className="sticky top-0 z-20 border-b border-stone-200/90 bg-[#FAF8F4]/95 px-4 py-3 backdrop-blur-md">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <img
            src="/icons/icon48.png"
            alt="NoteWords"
            className="h-8 w-8 shrink-0 rounded-xl shadow-xs"
          />
          <div className="min-w-0">
            <span className="nw-headword block truncate text-base font-bold text-stone-900">
              NoteWords
            </span>
            <p className="truncate text-xs text-stone-600">{t.subtitle}</p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <div
            role="group"
            aria-label={t.langGroupAria}
            className="inline-flex rounded-xl border border-stone-200 bg-stone-100/90 p-0.5"
          >
            <button
              type="button"
              onClick={() => onChangeUiLang('vi')}
              aria-pressed={uiLang === 'vi'}
              className={`cursor-pointer rounded-lg px-2 py-1 text-[11px] font-bold transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 ${
                uiLang === 'vi'
                  ? 'nw-active-pill bg-blue-700 text-white shadow-2xs'
                  : 'text-stone-700 hover:bg-stone-200/70'
              }`}
            >
              VI
            </button>
            <button
              type="button"
              onClick={() => onChangeUiLang('en')}
              aria-pressed={uiLang === 'en'}
              className={`cursor-pointer rounded-lg px-2 py-1 text-[11px] font-bold transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 ${
                uiLang === 'en'
                  ? 'nw-active-pill bg-blue-700 text-white shadow-2xs'
                  : 'text-stone-700 hover:bg-stone-200/70'
              }`}
            >
              EN
            </button>
          </div>

          {showSettingsButton && (
            <button
              type="button"
              onClick={onToggleSettings}
              aria-label={
                view === 'settings' ? t.backToWords : t.openSettingsAria
              }
              title={view === 'settings' ? t.backToWords : t.openSettingsAria}
              className={`inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 ${
                view === 'settings'
                  ? 'border-blue-700 bg-blue-700 text-white shadow-2xs'
                  : 'border-stone-200 bg-white text-stone-700 hover:border-stone-300 hover:bg-stone-50 hover:text-stone-900'
              }`}
            >
              <Settings className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
