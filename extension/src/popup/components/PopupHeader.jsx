import { Settings } from 'lucide-react';
import { LayoutGroup, m } from 'motion/react';

export default function PopupHeader({
  view,
  uiLang,
  t,
  showSettingsButton = true,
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
          <LayoutGroup id="nw-ext-lang-switch">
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
                    className={`relative cursor-pointer rounded-lg px-2 py-1 text-[11px] font-bold transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 ${
                      active
                        ? 'nw-active-pill text-white'
                        : 'text-stone-700 hover:bg-stone-200/70'
                    }`}
                  >
                    {active && (
                      <m.span
                        layoutId="nw-ext-lang-pill"
                        transition={{
                          type: 'spring',
                          stiffness: 480,
                          damping: 34,
                          mass: 0.75,
                        }}
                        className="absolute inset-0 rounded-lg bg-blue-700 shadow-2xs"
                        aria-hidden="true"
                      />
                    )}
                    <span className="relative z-10">{langOpt.label}</span>
                  </button>
                );
              })}
            </div>
          </LayoutGroup>

          {showSettingsButton && (
            <m.button
              type="button"
              whileTap={{ scale: 0.94 }}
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
              <m.span
                animate={{ rotate: view === 'settings' ? 90 : 0 }}
                transition={{ type: 'spring', stiffness: 360, damping: 26 }}
                className="inline-flex"
              >
                <Settings className="h-4 w-4" aria-hidden="true" />
              </m.span>
            </m.button>
          )}
        </div>
      </div>
    </header>
  );
}
