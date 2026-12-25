import {
  BarChart3,
  BookOpen,
  Layers,
  LogOut,
  Monitor,
  Moon,
  Settings,
  Sun,
} from 'lucide-react';
import { m } from 'motion/react';
import { getTranslations } from '../utils/i18n';
import { THEMES } from '../utils/theme';

const THEME_CYCLE = [THEMES.LIGHT, THEMES.DARK, THEMES.SYSTEM];

export default function Navbar({
  activePage,
  onNavigate,
  onPrefetchTab,
  uiLang,
  onChangeUiLang,
  theme = THEMES.SYSTEM,
  onChangeTheme,
  authSession,
  onSignOut,
  showNavLinks = true,
}) {
  const translations = getTranslations(uiLang);
  const t = translations.nav;
  const themeT = translations.theme;
  const authCopy = translations.auth;

  const navItems = [
    { id: 'review', label: t.review, icon: Layers },
    { id: 'list', label: t.list, icon: BookOpen },
    { id: 'stats', label: t.stats, icon: BarChart3 },
    { id: 'settings', label: t.settings, icon: Settings },
  ];

  const handleCycleTheme = () => {
    const idx = THEME_CYCLE.indexOf(theme);
    const next = THEME_CYCLE[(idx + 1) % THEME_CYCLE.length];
    onChangeTheme?.(next);
  };

  const ThemeIcon =
    theme === THEMES.DARK ? Moon : theme === THEMES.LIGHT ? Sun : Monitor;
  const currentThemeLabel = themeT[theme] || theme;

  return (
    <header className="relative z-30 shrink-0 overscroll-none border-b border-stone-200/90 bg-[#FAF8F4]/92 backdrop-blur-md dark:bg-[#141210]/92">
      <div className="mx-auto flex max-w-5xl items-center justify-between gap-2 px-3 py-2 sm:flex-wrap sm:gap-3 sm:px-6 sm:py-3">
        <button
          type="button"
          onClick={() => onNavigate('review')}
          className="flex shrink-0 cursor-pointer items-center gap-2 rounded-xl text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 sm:gap-2.5"
        >
          <img
            src="/logo.png"
            alt="NoteWords"
            className="h-8 w-8 shrink-0 rounded-xl shadow-xs sm:h-9 sm:w-9"
          />
          <div className="hidden xs:block sm:block">
            <span className="nw-headword block text-sm font-bold text-stone-900 sm:text-base">
              NoteWords
            </span>
            <span className="hidden text-xs text-stone-600 sm:block">
              {t.brandSub}
            </span>
          </div>
        </button>

        <nav
          aria-label={t.mainNavAria}
          className="flex min-w-0 items-center gap-1 sm:flex-wrap sm:gap-2"
        >
          {showNavLinks && (
            <ul className="flex items-center gap-0.5 sm:gap-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const isCurrent = activePage === item.id;
                return (
                  <li key={item.id}>
                    <m.button
                      type="button"
                      whileTap={{ scale: 0.97 }}
                      aria-current={isCurrent ? 'page' : undefined}
                      title={item.label}
                      onClick={() => onNavigate(item.id)}
                      onMouseEnter={() => onPrefetchTab?.(item.id)}
                      onFocus={() => onPrefetchTab?.(item.id)}
                      className={`relative inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-2.5 py-2 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 sm:px-3 sm:text-sm ${
                        isCurrent
                          ? 'bg-white font-semibold text-blue-800 shadow-2xs ring-1 ring-inset ring-stone-200'
                          : 'font-medium text-stone-700 hover:bg-stone-200/60 hover:text-stone-900 dark:hover:bg-stone-800'
                      }`}
                    >
                      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span className="hidden md:inline">{item.label}</span>
                    </m.button>
                  </li>
                );
              })}
            </ul>
          )}

          {/* Theme Switcher (Light / Dark / System) */}
          {onChangeTheme && (
            <button
              type="button"
              onClick={handleCycleTheme}
              title={t.themeBtnAria(currentThemeLabel)}
              aria-label={t.themeBtnAria(currentThemeLabel)}
              className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-stone-200 bg-white text-stone-700 transition-colors hover:bg-stone-100 hover:text-stone-900 focus-visible:outline-2 focus-visible:outline-blue-700"
            >
              <ThemeIcon className="h-4 w-4" aria-hidden="true" />
            </button>
          )}

          {/* VI / EN Display Language Switcher */}
          <div
            role="group"
            aria-label={t.langGroupAria}
            className="inline-flex shrink-0 items-center rounded-xl border border-stone-200 bg-stone-100/90 p-0.5"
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
                  className={`cursor-pointer rounded-lg px-2 py-1 text-[11px] font-bold transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 sm:px-2.5 sm:text-xs ${
                    active
                      ? 'nw-lang-active bg-blue-700 text-white shadow-2xs'
                      : 'text-stone-700 hover:bg-stone-200/70 dark:hover:bg-stone-700'
                  }`}
                >
                  {langOpt.label}
                </button>
              );
            })}
          </div>

          {authSession?.email && (
            <div className="flex shrink-0 items-center gap-1 rounded-xl border border-stone-200 bg-white px-1.5 py-1 sm:gap-1.5 sm:px-2">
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
                className="hidden max-w-[120px] truncate text-xs font-medium text-stone-700 lg:inline"
              >
                {authSession.email}
              </span>
              <button
                type="button"
                onClick={onSignOut}
                title={authCopy.signOut}
                aria-label={authCopy.signOut}
                className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-stone-600 transition-colors hover:bg-rose-50 hover:text-rose-700 focus-visible:outline-2 focus-visible:outline-blue-700"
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
