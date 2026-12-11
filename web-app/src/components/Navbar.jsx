import { BookOpen, Layers, LogOut, Settings } from 'lucide-react';
import { LayoutGroup, m } from 'motion/react';
import { getTranslations } from '../utils/i18n';

export default function Navbar({
  activePage,
  onNavigate,
  onPrefetchTab,
  uiLang,
  onChangeUiLang,
  authSession,
  onSignOut,
  showNavLinks = true,
}) {
  const translations = getTranslations(uiLang);
  const t = translations.nav;
  const authCopy = translations.auth;

  const navItems = [
    { id: 'review', label: t.review, icon: Layers },
    { id: 'list', label: t.list, icon: BookOpen },
    { id: 'settings', label: t.settings, icon: Settings },
  ];

  return (
    <header className="sticky top-0 z-30 border-b border-stone-200/90 bg-[#FAF8F4]/98">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <button
          type="button"
          onClick={() => onNavigate('review')}
          className="flex cursor-pointer items-center gap-2.5 rounded-xl text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
        >
          <img
            src="/logo.png"
            alt="NoteWords"
            className="h-9 w-9 shrink-0 rounded-xl shadow-xs"
          />
          <div>
            <span className="nw-headword block text-base font-bold text-stone-900">
              NoteWords
            </span>
            <span className="block text-xs text-stone-600">{t.brandSub}</span>
          </div>
        </button>

        <nav
          aria-label={t.mainNavAria}
          className="flex flex-wrap items-center gap-1.5 sm:gap-2.5"
        >
          {showNavLinks && (
            <LayoutGroup id="nw-main-nav">
              <ul className="flex items-center gap-1 sm:gap-1.5">
                {navItems.map((item) => {
                  const Icon = item.icon;
                  const isCurrent = activePage === item.id;
                  return (
                    <li key={item.id}>
                      <m.button
                        type="button"
                        whileTap={{ scale: 0.97 }}
                        aria-current={isCurrent ? 'page' : undefined}
                        onClick={() => onNavigate(item.id)}
                        onMouseEnter={() => onPrefetchTab?.(item.id)}
                        onFocus={() => onPrefetchTab?.(item.id)}
                        className={`relative inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-3 py-2 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${
                          isCurrent
                            ? 'font-semibold text-blue-800'
                            : 'font-medium text-stone-700 hover:bg-stone-200/60 hover:text-stone-900'
                        }`}
                      >
                        {isCurrent && (
                          <m.span
                            layoutId="nw-nav-active-pill"
                            transition={{
                              type: 'spring',
                              stiffness: 480,
                              damping: 36,
                              mass: 0.7,
                            }}
                            className="absolute inset-0 rounded-xl bg-white shadow-2xs ring-1 ring-inset ring-stone-200"
                            aria-hidden="true"
                          />
                        )}
                        <Icon className="relative z-10 h-4 w-4 shrink-0" aria-hidden="true" />
                        <span className="relative z-10">{item.label}</span>
                      </m.button>
                    </li>
                  );
                })}
              </ul>
            </LayoutGroup>
          )}

          {/* VI / EN Display Language Switcher */}
          <div
            role="group"
            aria-label={t.langGroupAria}
            className="inline-flex items-center rounded-xl border border-stone-200 bg-stone-100/90 p-0.5"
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
                  className={`relative cursor-pointer rounded-lg px-2.5 py-1 text-xs font-bold transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 ${
                    active
                      ? 'nw-lang-active text-white'
                      : 'text-stone-700 hover:bg-stone-200/70'
                  }`}
                >
                  {active && (
                    <m.span
                      layoutId="nw-lang-active-pill"
                      transition={{
                        type: 'spring',
                        stiffness: 520,
                        damping: 36,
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

          {authSession?.email && (
            <div className="flex items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-2 py-1">
              {authSession.picture ? (
                <img
                  src={authSession.picture}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="h-6 w-6 rounded-full object-cover"
                />
              ) : (
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-blue-700 text-[11px] font-bold text-white uppercase">
                  {authSession.email.charAt(0)}
                </span>
              )}
              <span
                title={authCopy.signedInAs(authSession.email)}
                className="hidden max-w-[140px] truncate text-xs font-medium text-stone-700 sm:inline"
              >
                {authSession.email}
              </span>
              <button
                type="button"
                onClick={onSignOut}
                title={authCopy.signOut}
                aria-label={authCopy.signOut}
                className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-stone-600 transition-colors hover:bg-rose-50 hover:text-rose-700 focus-visible:outline-2 focus-visible:outline-blue-700 sm:h-7 sm:w-7"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
        </nav>
      </div>
    </header>
  );
}
