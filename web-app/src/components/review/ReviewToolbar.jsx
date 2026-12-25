import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  ChevronDown,
  EyeOff,
  RefreshCw,
  SlidersHorizontal,
  X,
  Zap,
} from 'lucide-react';
import { formatCacheAge } from '../../utils/i18n';
import { SPELLING_MODES, STUDY_MODES } from '../../utils/wordFill';

export default function ReviewToolbar({
  t,
  currentLang,
  uiLang,
  dueOnly,
  studyMode = STUDY_MODES.STANDARD,
  spellingMode = SPELLING_MODES.FILL,
  recallFirst = false,
  lastSyncedAt,
  loading,
  apiUrl,
  canQuickDrill = false,
  onOpenQuickDrill,
  onChangeDueOnly,
  onChangeStudyMode,
  onChangeSpellingMode,
  onChangeRecallFirst,
  onReload,
  onOptionsOpenChange,
}) {
  const [optionsOpen, setOptionsOpen] = useState(false);
  const containerRef = useRef(null);
  const triggerRef = useRef(null);
  const panelRef = useRef(null);
  const panelId = useId();
  const panelTitleId = useId();

  const hasOptionsControls = Boolean(
    onChangeStudyMode || onChangeSpellingMode || onChangeRecallFirst
  );
  const spellingEnabled = spellingMode !== SPELLING_MODES.OFF;

  const closeOptions = useCallback(({ restoreFocus = false } = {}) => {
    setOptionsOpen(false);
    if (restoreFocus) {
      requestAnimationFrame(() => {
        triggerRef.current?.focus();
      });
    }
  }, []);

  useEffect(() => {
    onOptionsOpenChange?.(optionsOpen);
    return undefined;
  }, [optionsOpen, onOptionsOpenChange]);

  useEffect(() => {
    return () => {
      onOptionsOpenChange?.(false);
    };
  }, [onOptionsOpenChange]);

  useEffect(() => {
    if (!optionsOpen) return undefined;

    const rafId = requestAnimationFrame(() => {
      panelRef.current?.focus({ preventScroll: true });
    });

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeOptions({ restoreFocus: true });
      }
    };

    const handlePointerDown = (event) => {
      if (!containerRef.current?.contains(event.target)) {
        closeOptions({ restoreFocus: false });
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown);

    let previousOverflow = '';
    const isMobile =
      typeof window !== 'undefined' &&
      window.matchMedia('(max-width: 639px)').matches;
    if (isMobile) {
      previousOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }

    return () => {
      cancelAnimationFrame(rafId);
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown);
      if (isMobile) {
        document.body.style.overflow = previousOverflow;
      }
    };
  }, [optionsOpen, closeOptions]);

  const studyModeOptions = [
    {
      value: STUDY_MODES.STANDARD,
      label: t.studyModeStandard,
      shortDesc: t.studyModeStandardShort,
      title: t.studyModeStandardTitle,
    },
    {
      value: STUDY_MODES.REVERSE,
      label: t.studyModeReverse,
      shortDesc: t.studyModeReverseShort,
      title: t.studyModeReverseTitle,
    },
    {
      value: STUDY_MODES.LISTENING,
      label: t.studyModeListening,
      shortDesc: t.studyModeListeningShort,
      title: t.studyModeListeningTitle,
    },
    {
      value: STUDY_MODES.PASSAGE,
      label: t.studyModePassage,
      shortDesc: t.studyModePassageShort,
      title: t.studyModePassageTitle,
    },
  ];

  const spellingModeOptions = [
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
  ];

  const activeStudyLabel =
    studyModeOptions.find((opt) => opt.value === studyMode)?.label ||
    t.studyModeStandard;
  const activeSpellingLabel =
    spellingModeOptions.find((opt) => opt.value === spellingMode)?.label ||
    t.spellingModeOff;
  const recallActive = spellingEnabled && recallFirst;

  return (
    <div className="space-y-3">
      {/* Row 1: Title + primary session actions */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="nw-headword text-xl font-bold text-stone-900 sm:text-2xl">
            {t.title}
          </h1>
          <p className="mt-0.5 truncate text-xs text-stone-600 sm:text-sm">
            <span className="font-semibold text-blue-800">{currentLang}</span>
            {' · '}
            {dueOnly ? t.modeDue : t.modeAll}
            {lastSyncedAt ? ` · ${formatCacheAge(lastSyncedAt, uiLang)}` : ''}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {onOpenQuickDrill && (
            <button
              type="button"
              onClick={onOpenQuickDrill}
              disabled={!canQuickDrill || loading}
              title={t.quickDrillTitle}
              className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 text-xs font-semibold text-amber-950 transition-colors hover:bg-amber-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-700 disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-[34px] dark:border-amber-700/80 dark:bg-amber-950/50 dark:text-amber-200 dark:hover:bg-amber-900/60"
            >
              <Zap
                className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400"
                aria-hidden="true"
              />
              <span className="sm:hidden">{t.quickDrillCompactBtn}</span>
              <span className="hidden sm:inline">{t.quickDrillBtn}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onReload}
            disabled={loading || !apiUrl}
            aria-label={t.reloadAria}
            title={t.reloadBtn}
            className="inline-flex min-h-[38px] min-w-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-stone-200 bg-white px-2.5 text-xs font-medium text-stone-700 transition-colors hover:border-stone-300 hover:bg-stone-50 hover:text-stone-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-[34px] sm:w-auto sm:px-3"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 shrink-0 ${loading ? 'animate-spin text-blue-700 motion-reduce:animate-none' : ''}`}
              aria-hidden="true"
            />
            <span className="hidden sm:inline">{t.reloadBtn}</span>
          </button>
        </div>
      </div>

      {/* Row 2: Due/All scope + consolidated Study Options capsule */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="group"
          aria-label={t.filterGroupAria}
          className="inline-flex shrink-0 rounded-xl border border-stone-200 bg-white p-0.5"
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
                className={`min-h-[34px] cursor-pointer whitespace-nowrap rounded-lg px-3 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-700 sm:min-h-[30px] ${
                  active
                    ? 'bg-blue-700 text-white dark:bg-blue-600'
                    : 'text-stone-700 hover:text-stone-900'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {hasOptionsControls && (
          <div ref={containerRef} className="relative">
            <button
              ref={triggerRef}
              type="button"
              onClick={() => setOptionsOpen((prev) => !prev)}
              aria-expanded={optionsOpen}
              aria-haspopup="dialog"
              aria-controls={panelId}
              aria-label={t.optionsBtnLabel}
              className={`inline-flex min-h-[38px] cursor-pointer items-center gap-2 rounded-xl border px-3 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 sm:min-h-[34px] ${
                optionsOpen
                  ? 'border-blue-600 bg-blue-50 text-blue-900 dark:border-blue-400/70 dark:bg-blue-950/40 dark:text-blue-200'
                  : 'border-stone-200 bg-white text-stone-800 hover:border-stone-300 hover:bg-stone-50 dark:border-stone-700 dark:bg-[#1C1916] dark:text-stone-100 dark:hover:bg-[#27231F]'
              }`}
            >
              <SlidersHorizontal
                className="h-3.5 w-3.5 shrink-0 text-blue-700 dark:text-blue-400"
                aria-hidden="true"
              />
              <span className="flex items-center gap-1.5 whitespace-nowrap">
                {onChangeStudyMode && <span>{activeStudyLabel}</span>}
                {onChangeStudyMode && onChangeSpellingMode && (
                  <span className="text-stone-400 dark:text-stone-500" aria-hidden="true">
                    ·
                  </span>
                )}
                {onChangeSpellingMode && (
                  <span
                    className={
                      spellingEnabled
                        ? 'text-stone-700 dark:text-stone-200'
                        : 'text-stone-500 dark:text-stone-400'
                    }
                  >
                    {activeSpellingLabel}
                  </span>
                )}
                {recallActive && (
                  <span
                    className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-blue-100 text-blue-800 dark:bg-blue-900/50 dark:text-blue-200"
                    title={t.recallFirstLabel}
                    aria-label={t.recallFirstLabel}
                  >
                    <EyeOff className="h-3 w-3" aria-hidden="true" />
                  </span>
                )}
              </span>
              <ChevronDown
                className={`h-3.5 w-3.5 shrink-0 text-stone-500 transition-transform duration-150 motion-reduce:transition-none dark:text-stone-400 ${
                  optionsOpen ? 'rotate-180' : ''
                }`}
                aria-hidden="true"
              />
            </button>

            {optionsOpen && (
              <>
                {/* Mobile bottom-sheet backdrop */}
                <div
                  className="fixed inset-0 z-40 bg-stone-900/45 sm:hidden dark:bg-black/70"
                  aria-hidden="true"
                  onClick={() => closeOptions({ restoreFocus: true })}
                />

                {/* Responsive Panel: Bottom Sheet on < sm, anchored Popover on sm+ */}
                <div
                  ref={panelRef}
                  id={panelId}
                  role="dialog"
                  aria-modal="false"
                  aria-labelledby={panelTitleId}
                  tabIndex={-1}
                  className="fixed inset-x-0 bottom-0 z-50 max-h-[85dvh] overflow-y-auto rounded-t-3xl border-t border-stone-200 bg-white px-4 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl focus:outline-none sm:absolute sm:inset-x-auto sm:top-full sm:right-0 sm:bottom-auto sm:mt-2 sm:max-h-none sm:w-[360px] sm:overflow-visible sm:rounded-2xl sm:border sm:p-4 sm:shadow-xl dark:border-stone-700 dark:bg-[#1C1916]"
                >
                  {/* Mobile grab handle */}
                  <div
                    className="mx-auto mb-3 h-1 w-10 rounded-full bg-stone-300 sm:hidden dark:bg-stone-600"
                    aria-hidden="true"
                  />

                  {/* Panel header */}
                  <div className="mb-4 flex items-center justify-between gap-2">
                    <h2
                      id={panelTitleId}
                      className="text-sm font-bold text-stone-900 dark:text-stone-100"
                    >
                      {t.optionsPanelTitle}
                    </h2>
                    <button
                      type="button"
                      onClick={() => closeOptions({ restoreFocus: true })}
                      aria-label={t.optionsCloseAria}
                      className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-stone-500 transition-colors hover:bg-stone-100 hover:text-stone-900 focus-visible:outline-2 focus-visible:outline-blue-700 dark:text-stone-400 dark:hover:bg-[#27231F] dark:hover:text-stone-100"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>

                  <div className="space-y-4">
                    {/* Study Mode 2x2 grid */}
                    {onChangeStudyMode && (
                      <div className="space-y-2">
                        <span className="block text-xs font-semibold text-stone-600 dark:text-stone-300">
                          {t.studyModeSectionLabel}
                        </span>
                        <div
                          role="group"
                          aria-label={t.studyModeGroupAria}
                          className="grid grid-cols-2 gap-2"
                        >
                          {studyModeOptions.map((opt) => {
                            const active = studyMode === opt.value;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                onClick={() => onChangeStudyMode(opt.value)}
                                aria-pressed={active}
                                title={opt.title}
                                className={`flex min-h-[50px] cursor-pointer flex-col items-start justify-center rounded-xl border px-3 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-700 ${
                                  active
                                    ? 'border-blue-600 bg-blue-50 text-blue-900 dark:border-blue-400/70 dark:bg-blue-950/40 dark:text-blue-100'
                                    : 'border-stone-200 bg-white text-stone-800 hover:border-stone-300 hover:bg-stone-50 dark:border-stone-700 dark:bg-[#24201C] dark:text-stone-200 dark:hover:bg-[#2E2924]'
                                }`}
                              >
                                <span className="text-xs font-semibold">
                                  {opt.label}
                                </span>
                                <span
                                  className={`mt-0.5 text-[11px] ${
                                    active
                                      ? 'text-blue-800/90 dark:text-blue-200/90'
                                      : 'text-stone-500 dark:text-stone-400'
                                  }`}
                                >
                                  {opt.shortDesc}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Spelling Mode segmented row */}
                    {onChangeSpellingMode && (
                      <div className="space-y-2 border-t border-stone-200/80 pt-3.5 dark:border-stone-700/80">
                        <span className="block text-xs font-semibold text-stone-600 dark:text-stone-300">
                          {t.spellingSectionLabel}
                        </span>
                        <div
                          role="group"
                          aria-label={t.spellingModeGroupAria}
                          className="grid grid-cols-3 gap-1 rounded-xl border border-stone-200 bg-stone-100 p-1 dark:border-stone-700 dark:bg-[#27231F]"
                        >
                          {spellingModeOptions.map((opt) => {
                            const active = spellingMode === opt.value;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                onClick={() => onChangeSpellingMode(opt.value)}
                                aria-pressed={active}
                                title={opt.title}
                                className={`min-h-[38px] cursor-pointer rounded-lg px-2 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-700 sm:min-h-[34px] ${
                                  active
                                    ? 'bg-blue-700 text-white dark:bg-blue-600'
                                    : 'text-stone-700 hover:bg-stone-200/70 hover:text-stone-900 dark:text-stone-300 dark:hover:bg-[#322D27] dark:hover:text-stone-100'
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Recall-First switch row */}
                    {onChangeRecallFirst && (
                      <div className="border-t border-stone-200/80 pt-3.5 dark:border-stone-700/80">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={recallActive}
                          disabled={!spellingEnabled}
                          onClick={() => onChangeRecallFirst(!recallFirst)}
                          title={t.recallFirstTitle}
                          className="flex min-h-[44px] w-full cursor-pointer items-center justify-between gap-3 rounded-xl px-1 text-left transition-opacity disabled:cursor-not-allowed disabled:opacity-55 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
                        >
                          <div className="min-w-0">
                            <span className="flex items-center gap-1.5 text-xs font-semibold text-stone-900 dark:text-stone-100">
                              <EyeOff
                                className="h-3.5 w-3.5 shrink-0 text-stone-500 dark:text-stone-400"
                                aria-hidden="true"
                              />
                              {t.recallFirstLabel}
                            </span>
                            <span className="mt-0.5 block text-[11px] leading-snug text-stone-600 dark:text-stone-400">
                              {spellingEnabled
                                ? t.recallFirstSectionDesc
                                : t.recallFirstNeedsSpellingHint}
                            </span>
                          </div>
                          <span
                            aria-hidden="true"
                            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-150 motion-reduce:transition-none ${
                              recallActive
                                ? 'bg-blue-700 dark:bg-blue-500'
                                : 'bg-stone-300 dark:bg-stone-600'
                            }`}
                          >
                            <span
                              className={`inline-block h-4.5 w-4.5 rounded-full bg-white shadow-xs transition-transform duration-150 motion-reduce:transition-none ${
                                recallActive ? 'translate-x-5.5' : 'translate-x-0.5'
                              }`}
                            />
                          </span>
                        </button>
                      </div>
                    )}

                    {/* Mobile Done button */}
                    <button
                      type="button"
                      onClick={() => closeOptions({ restoreFocus: true })}
                      className="mt-1 flex min-h-[44px] w-full cursor-pointer items-center justify-center rounded-xl bg-blue-700 text-sm font-semibold text-white transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 sm:hidden dark:bg-blue-600 dark:hover:bg-blue-500"
                    >
                      {t.optionsDoneBtn}
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
