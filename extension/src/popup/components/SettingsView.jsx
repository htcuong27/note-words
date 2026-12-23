import {
  AlertCircle,
  ArrowLeft,
  Ban,
  BookMarked,
  CheckCircle2,
  ChevronDown,
  Database,
  Globe,
  Highlighter,
  LogOut,
  Monitor,
  PauseCircle,
  PlayCircle,
  Save,
  X,
} from 'lucide-react';

const BUILTIN_STUDY_LANGS = [
  'English',
  'Japanese',
  'Korean',
  'Chinese',
  'French',
  'German',
  'Spanish',
];

export default function SettingsView({
  loaded,
  isConfigured,
  gasUrl,
  syncBackend = 'gas',
  authSession,
  gasInvalid,
  uiLang,
  sheetLang,
  availableLangs = [],
  statusMsg,
  errorMsg,
  currentHostname,
  disabledDomains,
  isCurrentSiteDisabled,
  isPaused,
  pausedMinutesLeft,
  webHighlightEnabled,
  webHighlightScope,
  t,
  onBack,
  onGasUrlChange,
  onGasInvalidChange,
  onChangeSyncBackend,
  onChangeUiLang,
  onChangeSheetLang,
  onTogglePause,
  onToggleCurrentSite,
  onRemoveDisabledDomain,
  onChangeWebHighlightEnabled,
  onChangeWebHighlightScope,
  onSignOut,
  onSubmit,
}) {
  const studyLangOptions = Array.from(
    new Set([
      ...BUILTIN_STUDY_LANGS,
      ...(Array.isArray(availableLangs) ? availableLangs : []),
      ...(sheetLang ? [sheetLang] : []),
    ])
  );
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold text-blue-800 transition-colors hover:bg-stone-200/60 focus-visible:outline-2 focus-visible:outline-blue-700"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t.backToWords}</span>
        </button>

        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
            isConfigured
              ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200'
              : 'bg-amber-100 text-amber-950'
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              isConfigured ? 'bg-emerald-600' : 'bg-amber-600'
            }`}
          />
          {isConfigured ? t.statusReady : t.statusMissing}
        </span>
      </div>

      <form
        onSubmit={onSubmit}
        noValidate
        className="space-y-3 rounded-2xl border border-stone-200/90 bg-white p-4 shadow-xs"
      >
        <div className="flex items-center gap-1.5">
          <Database className="h-3.5 w-3.5 text-blue-700" aria-hidden="true" />
          <h2 className="nw-headword text-xs font-bold text-stone-900">
            {t.sectionSyncTitle}
          </h2>
        </div>

        {/* Sync Backend Selector */}
        <div className="space-y-1">
          <label
            htmlFor="sync-backend-select"
            className="block text-xs font-semibold text-stone-800"
          >
            {t.syncBackendLabel}
          </label>
          <select
            id="sync-backend-select"
            value={syncBackend === 'd1' ? 'd1' : 'gas'}
            onChange={(e) => onChangeSyncBackend?.(e.target.value)}
            className="nw-select w-full"
          >
            <option value="gas">{t.syncBackendGas}</option>
            <option value="d1">{t.syncBackendD1}</option>
          </select>
          <p className="text-[11px] text-stone-500">
            {syncBackend === 'd1' ? t.syncBackendD1Hint : t.syncBackendGasHint}
          </p>
        </div>

        {/* GAS_WEB_APP_URL */}
        <div className="space-y-1 border-t border-stone-100 pt-3">
          <label
            htmlFor="gas-url"
            className="block text-xs font-semibold text-stone-800"
          >
            {t.gasLabel}
          </label>
          <p id="gas-url-hint" className="text-[11px] text-stone-600">
            {syncBackend === 'd1' ? t.gasHintOptional : t.gasHint}
          </p>
          <input
            id="gas-url"
            type="url"
            required={syncBackend !== 'd1'}
            disabled={!loaded}
            value={gasUrl}
            onChange={(e) => {
              onGasUrlChange(e.target.value);
              if (gasInvalid) {
                onGasInvalidChange(false);
              }
            }}
            aria-invalid={gasInvalid ? 'true' : 'false'}
            aria-describedby="gas-url-hint"
            placeholder="https://script.google.com/macros/s/.../exec"
            className={`w-full rounded-xl border bg-white px-3 py-2 text-xs text-stone-900 placeholder:text-stone-500 focus:ring-2 focus:outline-none disabled:opacity-60 ${
              gasInvalid
                ? 'border-rose-500 focus:border-rose-600 focus:ring-rose-500/20'
                : 'border-stone-300 focus:border-blue-700 focus:ring-blue-700/20'
            }`}
          />

          {Array.isArray(t.setupGuideSteps) && t.setupGuideSteps.length > 0 && (
            <details className="group pt-1 text-[11px] text-stone-700">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-lg border border-stone-200 bg-[#FAF8F4] px-2.5 py-1.5 font-semibold text-stone-800 focus-visible:outline-2 focus-visible:outline-blue-700">
                <span>{t.setupGuideToggle}</span>
                <ChevronDown
                  className="h-3.5 w-3.5 shrink-0 text-stone-600 transition-transform group-open:rotate-180"
                  aria-hidden="true"
                />
              </summary>
              <ol className="mt-2 list-decimal space-y-1 pl-4 leading-relaxed text-stone-700">
                {t.setupGuideSteps.map((step, idx) => (
                  <li key={idx}>{step}</li>
                ))}
              </ol>
            </details>
          )}
        </div>

        {/* Study Language (Sheet Tab) Selector */}
        <div className="space-y-1 border-t border-stone-100 pt-3">
          <label
            htmlFor="sheet-lang-select"
            className="flex items-center gap-1 text-xs font-semibold text-stone-800"
          >
            <BookMarked className="h-3.5 w-3.5 text-blue-700" aria-hidden="true" />
            <span>{t.sheetLangLabel}</span>
          </label>
          <select
            id="sheet-lang-select"
            value={sheetLang}
            onChange={(e) => onChangeSheetLang(e.target.value)}
            className="nw-select w-full"
          >
            {studyLangOptions.map((lang) => (
              <option key={lang} value={lang}>
                {lang}
              </option>
            ))}
          </select>
        </div>

        <p className="rounded-lg bg-[#FAF8F4] px-2.5 py-1.5 text-[11px] leading-snug text-stone-600 ring-1 ring-stone-200/70">
          {t.sectionSyncNote}
        </p>

        {/* Save Button */}
        <button
          type="submit"
          disabled={!loaded}
          className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-blue-700 px-3 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-60"
        >
          <Save className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t.saveBtn}</span>
        </button>

        {statusMsg && (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] font-medium text-emerald-900"
          >
            <CheckCircle2
              className="h-3.5 w-3.5 shrink-0 text-emerald-700"
              aria-hidden="true"
            />
            <span>{statusMsg}</span>
          </div>
        )}

        {errorMsg && (
          <div
            role="alert"
            className="flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] font-medium text-rose-800"
          >
            <AlertCircle
              className="h-3.5 w-3.5 shrink-0"
              aria-hidden="true"
            />
            <span>{errorMsg}</span>
          </div>
        )}
      </form>

      {/* 2. Display & Language */}
      <div className="space-y-2.5 rounded-2xl border border-stone-200/90 bg-white p-4 shadow-xs">
        <div className="flex items-center gap-1.5">
          <Globe className="h-3.5 w-3.5 text-blue-700" aria-hidden="true" />
          <h2 className="nw-headword text-xs font-bold text-stone-900">
            {t.sectionDisplayTitle}
          </h2>
        </div>

        <div className="space-y-1">
          <label
            htmlFor="ui-lang-select"
            className="block text-xs font-semibold text-stone-800"
          >
            {t.uiLangLabel}
          </label>
          <select
            id="ui-lang-select"
            value={uiLang}
            onChange={(e) => onChangeUiLang(e.target.value)}
            className="nw-select w-full"
          >
            <option value="vi">Tiếng Việt</option>
            <option value="en">English</option>
          </select>
        </div>
      </div>

      {/* 3. This device (Extension-only controls) */}
      <div className="space-y-3 rounded-2xl border border-stone-200/90 bg-white p-4 shadow-xs">
        <div className="flex items-center gap-1.5">
          <Monitor className="h-3.5 w-3.5 text-blue-700" aria-hidden="true" />
          <h2 className="nw-headword text-xs font-bold text-stone-900">
            {t.sectionDeviceTitle}
          </h2>
        </div>

        {/* Capture Controls: Pause 1h & Site Denylist */}
        <div className="space-y-2">
          <div className="text-[11px] font-semibold text-stone-700">
            {t.captureControlsTitle}
          </div>

          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={onTogglePause}
              className={`inline-flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 ${
                isPaused
                  ? 'border-amber-300 bg-amber-50 text-amber-950 hover:bg-amber-100/70'
                  : 'border-stone-200 bg-[#FAF8F4] text-stone-800 hover:border-stone-300 hover:bg-stone-100'
              }`}
            >
              <span className="flex items-center gap-1.5">
                {isPaused ? (
                  <PlayCircle className="h-3.5 w-3.5 text-amber-700" aria-hidden="true" />
                ) : (
                  <PauseCircle className="h-3.5 w-3.5 text-blue-700" aria-hidden="true" />
                )}
                <span>
                  {isPaused ? t.pausedRemaining(pausedMinutesLeft) : t.pause1h}
                </span>
              </span>
              {isPaused && (
                <span className="rounded-md bg-amber-700 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                  {t.resumeNow}
                </span>
              )}
            </button>

            {currentHostname && (
              <button
                type="button"
                onClick={onToggleCurrentSite}
                className={`inline-flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 ${
                  isCurrentSiteDisabled
                    ? 'border-rose-200 bg-rose-50 text-rose-900 hover:bg-rose-100/70'
                    : 'border-stone-200 bg-[#FAF8F4] text-stone-800 hover:border-stone-300 hover:bg-stone-100'
                }`}
              >
                <span className="flex min-w-0 items-center gap-1.5 truncate">
                  <Ban
                    className={`h-3.5 w-3.5 shrink-0 ${
                      isCurrentSiteDisabled ? 'text-rose-700' : 'text-stone-600'
                    }`}
                    aria-hidden="true"
                  />
                  <span className="truncate">
                    {isCurrentSiteDisabled
                      ? t.disabledOnSite(currentHostname)
                      : t.disableOnSite(currentHostname)}
                  </span>
                </span>
                {isCurrentSiteDisabled && (
                  <span className="shrink-0 rounded-md bg-white px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 ring-1 ring-rose-200">
                    {t.enableSite}
                  </span>
                )}
              </button>
            )}
          </div>

          {Array.isArray(disabledDomains) && disabledDomains.length > 0 && (
            <div className="space-y-1.5 pt-1">
              <p className="text-[11px] font-semibold text-stone-700">
                {t.disabledSitesLabel}
              </p>
              <ul className="flex flex-wrap gap-1.5">
                {disabledDomains.map((host) => (
                  <li
                    key={host}
                    className="inline-flex max-w-full items-center gap-1 rounded-full border border-stone-200 bg-[#FAF8F4] py-0.5 pr-1 pl-2 text-[11px] font-medium text-stone-700"
                  >
                    <span className="truncate">{host}</span>
                    <button
                      type="button"
                      onClick={() => onRemoveDisabledDomain(host)}
                      aria-label={t.removeSiteAria(host)}
                      className="inline-flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-full text-stone-500 hover:bg-stone-200 hover:text-stone-900"
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <p className="text-[11px] leading-relaxed text-stone-500">
            {t.shortcutHint}
          </p>
        </div>

        {/* Web Highlighter Settings (Opt-in) */}
        <div className="space-y-2 border-t border-stone-100 pt-3">
          <div className="flex items-center gap-1.5">
            <Highlighter className="h-3.5 w-3.5 text-blue-700" aria-hidden="true" />
            <div className="text-[11px] font-semibold text-stone-700">
              {t.webHighlightTitle}
            </div>
          </div>

          <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-stone-200 bg-[#FAF8F4] px-3 py-2 text-xs text-stone-800 hover:bg-stone-100/80">
            <input
              type="checkbox"
              checked={Boolean(webHighlightEnabled)}
              onChange={(e) => onChangeWebHighlightEnabled?.(e.target.checked)}
              className="mt-0.5 h-3.5 w-3.5 shrink-0 cursor-pointer accent-blue-700"
            />
            <span className="leading-snug font-medium">
              {t.webHighlightToggle}
            </span>
          </label>

          <div className="space-y-1">
            <label
              htmlFor="web-highlight-scope"
              className="block text-[11px] font-semibold text-stone-700"
            >
              {t.webHighlightScopeLabel}
            </label>
            <select
              id="web-highlight-scope"
              value={webHighlightScope || 'due_only'}
              onChange={(e) => onChangeWebHighlightScope?.(e.target.value)}
              disabled={!webHighlightEnabled}
              className="nw-select w-full disabled:opacity-50"
            >
              <option value="due_only">{t.webHighlightScopeDue}</option>
              <option value="all">{t.webHighlightScopeAll}</option>
            </select>
          </div>

          <p className="text-[11px] leading-relaxed text-stone-500">
            {t.webHighlightHint}
          </p>
        </div>
      </div>

      {/* Google Account Card */}
      {authSession?.email && (
        <div className="space-y-2.5 rounded-2xl border border-stone-200/90 bg-white p-4 shadow-xs">
          <div className="nw-headword text-xs font-bold text-stone-900">
            {t.accountLabel}
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              {authSession.picture ? (
                <img
                  src={authSession.picture}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="h-7 w-7 shrink-0 rounded-full object-cover"
                />
              ) : (
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-blue-700 text-xs font-bold text-white uppercase">
                  {authSession.email.charAt(0)}
                </span>
              )}
              <div className="min-w-0">
                {authSession.name && (
                  <p className="truncate text-xs font-semibold text-stone-900">
                    {authSession.name}
                  </p>
                )}
                <p className="truncate text-[11px] text-stone-600">
                  {authSession.email}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 focus-visible:outline-2 focus-visible:outline-rose-700"
            >
              <LogOut className="h-3 w-3" aria-hidden="true" />
              <span>{t.signOut}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
