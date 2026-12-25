import {
  BarChart3,
  BookOpen,
  Cloud,
  HardDrive,
  List,
  LogIn,
  Plus,
  RefreshCw,
  Settings,
} from 'lucide-react';
import { getT } from '../utils/i18n';

export default function TitlebarNav({
  activeTab,
  onNavigate,
  uiLang,
  onToggleUiLang,
  dueCount,
  isCloudConnected,
  syncing,
  onSync,
  onOpenQuickAdd,
  authSession = null,
  onOpenAccount,
  onOpenSignIn,
  showNavLinks = true,
}) {
  const translations = getT(uiLang);
  const t = translations.nav;
  const authCopy = translations.auth;

  const tabs = [
    { id: 'review', label: t.review, icon: BookOpen, badge: dueCount > 0 ? dueCount : null },
    { id: 'list', label: t.list, icon: List },
    { id: 'stats', label: t.stats, icon: BarChart3 },
    { id: 'settings', label: t.settings, icon: Settings },
  ];

  return (
    <header
      data-tauri-drag-region
      className="relative z-30 flex h-13 shrink-0 overscroll-none items-center justify-between gap-3 border-b border-stone-200/90 bg-[var(--nw-bg)]/92 pr-4 pl-20 backdrop-blur-md"
    >
      {/* Left: Brand + Mode pill */}
      <div data-tauri-drag-region className="flex min-w-0 items-center gap-2.5">
        <img
          src="/logo.png"
          alt="NoteWords"
          width="24"
          height="24"
          className="h-6 w-6 shrink-0 rounded-md shadow-2xs"
          draggable={false}
        />
        <span className="nw-headword truncate text-base font-bold tracking-tight text-stone-900">
          NoteWords
        </span>
        {showNavLinks && (
          <span
            title={isCloudConnected ? t.cloudMode : t.localMode}
            className={`hidden shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium lg:inline-flex ${
              isCloudConnected
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-stone-200 bg-stone-100 text-stone-600'
            }`}
          >
            {isCloudConnected ? (
              <Cloud className="h-3 w-3" aria-hidden="true" />
            ) : (
              <HardDrive className="h-3 w-3" aria-hidden="true" />
            )}
            <span>{isCloudConnected ? 'Sheets' : t.localPill}</span>
          </span>
        )}
      </div>

      {/* Center: macOS segmented navigation */}
      {showNavLinks ? (
        <nav
          aria-label={t.navAria}
          className="flex shrink-0 items-center gap-1 rounded-xl border border-stone-200/90 bg-stone-100/80 p-0.5"
        >
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => onNavigate(tab.id)}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-700 ${
                  active
                    ? 'bg-white text-stone-900 shadow-2xs ring-1 ring-stone-200/80'
                    : 'text-stone-600 hover:text-stone-900'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{tab.label}</span>
                {tab.badge !== null && (
                  <span className="rounded-full bg-blue-700 px-1.5 py-0.5 text-[10px] leading-none font-bold text-white nw-tabular">
                    {tab.badge > 99 ? '99+' : tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      ) : (
        <div data-tauri-drag-region className="flex-1" />
      )}

      {/* Right: Quick Add, Sync, VI/EN, Account */}
      <div className="flex items-center gap-2">
        {showNavLinks && (
          <button
            type="button"
            onClick={onOpenQuickAdd}
            title="⌘N"
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-blue-700 px-2.5 py-1.5 text-xs font-semibold text-white shadow-2xs transition-colors hover:bg-blue-800 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">{t.quickAdd}</span>
          </button>
        )}

        {showNavLinks && isCloudConnected && (
          <button
            type="button"
            onClick={onSync}
            disabled={syncing}
            title="⌘R"
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-700 transition-colors hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-60"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${syncing ? 'motion-safe:animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span className="hidden md:inline">
              {syncing ? t.syncing : t.sync}
            </span>
          </button>
        )}

        <div className="inline-flex items-center rounded-lg border border-stone-200 bg-white p-0.5 text-[11px] font-semibold">
          <button
            type="button"
            aria-pressed={uiLang === 'vi'}
            onClick={() => onToggleUiLang('vi')}
            className={`cursor-pointer rounded-md px-2 py-1 transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-700 ${
              uiLang === 'vi'
                ? 'bg-stone-900 text-white'
                : 'text-stone-600 hover:text-stone-900'
            }`}
          >
            VI
          </button>
          <button
            type="button"
            aria-pressed={uiLang === 'en'}
            onClick={() => onToggleUiLang('en')}
            className={`cursor-pointer rounded-md px-2 py-1 transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-700 ${
              uiLang === 'en'
                ? 'bg-stone-900 text-white'
                : 'text-stone-600 hover:text-stone-900'
            }`}
          >
            EN
          </button>
        </div>

        {showNavLinks && authSession?.email ? (
          <button
            type="button"
            onClick={onOpenAccount}
            title={`${authCopy.signedInAs(authSession.email)} — ${t.accountSettingsAria}`}
            aria-label={`${t.accountSettingsAria} (${authSession.email})`}
            className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-2 py-1 transition-colors hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
          >
            {authSession.picture ? (
              <img
                src={authSession.picture}
                alt=""
                width="20"
                height="20"
                referrerPolicy="no-referrer"
                className="h-5 w-5 rounded-full object-cover"
              />
            ) : (
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-blue-700 text-[10px] font-bold text-white uppercase">
                {authSession.email.charAt(0)}
              </span>
            )}
            <span className="hidden max-w-[120px] truncate text-[11px] font-medium text-stone-700 xl:inline">
              {authSession.email}
            </span>
          </button>
        ) : (
          showNavLinks &&
          onOpenSignIn && (
            <button
              type="button"
              onClick={onOpenSignIn}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-700 transition-colors hover:border-blue-300 hover:bg-blue-50/60 hover:text-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
            >
              <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">{t.signIn}</span>
            </button>
          )
        )}
      </div>
    </header>
  );
}
