import { Settings, Swords } from 'lucide-react';

export default function PopupHeader({
  view,
  uiLang,
  t,
  showSettingsButton = true,
  showBattleButton = false,
  onOpenBattleMode,
  onChangeUiLang,
  onToggleSettings,
}) {
  return (
    <header className="sticky top-0 z-20 border-b border-stone-200/90 bg-[#FAF8F4]/98 px-4 py-3">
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
            {[
              { code: 'vi', label: 'VI' },
              { code: 'en', label: 'EN' },
            ].map((langOpt) => {
              const active = uiLang === langOpt.code;
              return (
                <button
                  key={langOpt.code}
                  type="button"
                  onClick={() => onChangeUiLang(langOpt.code)}
                  aria-pressed={active}
                  className={`cursor-pointer rounded-lg px-2 py-1 text-[11px] font-bold transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 ${
                    active
                      ? 'nw-active-pill bg-blue-700 text-white shadow-2xs'
                      : 'text-stone-700 hover:bg-stone-200/70'
                  }`}
                >
                  {langOpt.label}
                </button>
              );
            })}
          </div>

          {showBattleButton && typeof onOpenBattleMode === 'function' && (
            <button
              type="button"
              onClick={onOpenBattleMode}
              aria-label={t.battleModeTooltip}
              title={t.battleModeTooltip}
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border border-amber-300/90 bg-amber-50 text-amber-800 transition-all hover:border-amber-400 hover:bg-amber-100 active:scale-95 focus-visible:outline-2 focus-visible:outline-blue-700"
            >
              <Swords className="h-4 w-4" aria-hidden="true" />
            </button>
          )}

          {showSettingsButton && (
            <button
              type="button"
              onClick={onToggleSettings}
              aria-label={
                view === 'settings' ? t.backToWords : t.openSettingsAria
              }
              title={view === 'settings' ? t.backToWords : t.openSettingsAria}
              className={`inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border transition-all active:scale-95 focus-visible:outline-2 focus-visible:outline-blue-700 ${
                view === 'settings'
                  ? 'border-blue-700 bg-blue-700 text-white shadow-2xs'
                  : 'border-stone-200 bg-white text-stone-700 hover:border-stone-300 hover:bg-stone-50 hover:text-stone-900'
              }`}
            >
              <Settings
                className={`h-4 w-4 transition-transform duration-200 ${
                  view === 'settings' ? 'rotate-90' : 'rotate-0'
                }`}
                aria-hidden="true"
              />
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
