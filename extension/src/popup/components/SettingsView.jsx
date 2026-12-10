import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  Globe,
  LogOut,
  Save,
} from 'lucide-react';

export default function SettingsView({
  loaded,
  isConfigured,
  gasUrl,
  authSession,
  gasInvalid,
  uiLang,
  statusMsg,
  errorMsg,
  t,
  onBack,
  onGasUrlChange,
  onGasInvalidChange,
  onChangeUiLang,
  onSignOut,
  onSubmit,
}) {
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
        className="space-y-3.5 rounded-2xl border border-stone-200/90 bg-white p-4 shadow-xs"
      >
        <h1 className="nw-headword text-base font-bold text-stone-900">
          {t.settingsTitle}
        </h1>

        {/* GAS_WEB_APP_URL */}
        <div className="space-y-1">
          <label
            htmlFor="gas-url"
            className="block text-xs font-semibold text-stone-800"
          >
            {t.gasLabel}
          </label>
          <p id="gas-url-hint" className="text-[11px] text-stone-600">
            {t.gasHint}
          </p>
          <input
            id="gas-url"
            type="url"
            required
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

        {/* Display Language Selector */}
        <div className="space-y-1 border-t border-stone-100 pt-3">
          <label
            htmlFor="ui-lang-select"
            className="flex items-center gap-1 text-xs font-semibold text-stone-800"
          >
            <Globe className="h-3.5 w-3.5 text-blue-700" aria-hidden="true" />
            <span>{t.uiLangLabel}</span>
          </label>
          <select
            id="ui-lang-select"
            value={uiLang}
            onChange={(e) => onChangeUiLang(e.target.value)}
            className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs font-medium text-stone-900 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none"
          >
            <option value="vi">Tiếng Việt</option>
            <option value="en">English</option>
          </select>
        </div>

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
