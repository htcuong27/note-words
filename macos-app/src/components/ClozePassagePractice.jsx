import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  Lightbulb,
  Loader2,
  Lock,
  RefreshCw,
  Volume2,
  XCircle,
} from 'lucide-react';
import { api } from '../utils/tauriApi';
import { getT } from '../utils/i18n';
import {
  buildHintMask,
  canRevealLetterHint,
  getAvailableHintsLeft,
  getFillableIndices,
  getMinHiddenChars,
  isFillableChar,
  pickNextHintIndex,
} from '../utils/wordFillHints';

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildZeroCostPassage(words) {
  const sentences = words.map((w, idx) => {
    const token = `{{${idx}}}`;
    const rawContext = String(w.context || '').trim();
    if (rawContext) {
      const escaped = escapeRegex(w.word.trim());
      const pattern = new RegExp(`\\b${escaped}(?:s|es|ed|ing|d|er|est|ly)?\\b`, 'i');
      if (pattern.test(rawContext)) {
        const replaced = rawContext.replace(pattern, token);
        return { text: replaced, surfaceForm: rawContext.match(pattern)?.[0] || w.word };
      }
      return { text: `${rawContext} (${token})`, surfaceForm: w.word };
    }
    const pos = w.partOfSpeech ? ` (${w.partOfSpeech})` : '';
    return {
      text: `In this situation, ${token}${pos} means "${w.meaning || '…'}".`,
      surfaceForm: w.word,
    };
  });
  return sentences.map((s) => s.text).join(' ');
}

function computeSuggestedRating({ wrongAttempts, hintsUsed, gaveUp, usedWordBank }) {
  if (gaveUp) return 1; // Again
  if (usedWordBank || wrongAttempts > 0 || hintsUsed >= 2) return 3; // Hard
  if (hintsUsed === 1) return 4; // Good
  return 5; // Easy
}

function splitPassageParts(template) {
  const regex = /\{\{(\d+)\}\}/g;
  const parts = [];
  let lastIndex = 0;
  let match;
  while ((match = regex.exec(template)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ type: 'text', value: template.slice(lastIndex, match.index) });
    }
    parts.push({ type: 'slot', index: Number(match[1]) });
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < template.length) {
    parts.push({ type: 'text', value: template.slice(lastIndex) });
  }
  return parts;
}

export default function ClozePassagePractice({
  words,
  lang,
  uiLang,
  remainingCount = 0,
  onSaved,
  onBack,
  onPickAnotherSet,
}) {
  const t = getT(uiLang).review;
  const [activeSlot, setActiveSlot] = useState(0);
  const [inputs, setInputs] = useState({});
  const [hintedBySlot, setHintedBySlot] = useState({});
  const [wrongAttemptsBySlot, setWrongAttemptsBySlot] = useState({});
  const [wordBankEnabled, setWordBankEnabled] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [ratingsBySlot, setRatingsBySlot] = useState({});
  const [saving, setSaving] = useState(false);
  const [savingAction, setSavingAction] = useState(null); // 'continue' | 'done' | null
  const [saveError, setSaveError] = useState('');
  const [resultsBySlot, setResultsBySlot] = useState({});
  const [solvedSlots, setSolvedSlots] = useState(() => new Set());
  const inputRefs = useRef({});
  const solvedPronouncedRef = useRef(new Set());
  const advanceTimerRef = useRef(null);

  const template = useMemo(() => buildZeroCostPassage(words), [words]);
  const parts = useMemo(() => splitPassageParts(template), [template]);

  const shuffledWordBank = useMemo(() => {
    const arr = words.map((w, idx) => ({ idx, word: w.word }));
    for (let i = arr.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }, [words]);

  useEffect(() => {
    setActiveSlot(0);
    setInputs({});
    setHintedBySlot({});
    setWrongAttemptsBySlot({});
    setSubmitted(false);
    setRatingsBySlot({});
    setResultsBySlot({});
    setSolvedSlots(new Set());
    solvedPronouncedRef.current = new Set();
    if (advanceTimerRef.current) {
      clearTimeout(advanceTimerRef.current);
      advanceTimerRef.current = null;
    }
  }, [words]);

  useEffect(() => {
    return () => {
      if (advanceTimerRef.current) clearTimeout(advanceTimerRef.current);
    };
  }, []);

  const activeWord = words[activeSlot] || null;
  const activeHintSet = useMemo(
    () => hintedBySlot[activeSlot] || new Set(),
    [hintedBySlot, activeSlot]
  );
  const activeHintAllowed = activeWord
    ? canRevealLetterHint(activeWord.word, activeHintSet)
    : false;
  const activeHintsLeft = activeWord
    ? getAvailableHintsLeft(activeWord.word, activeHintSet)
    : 0;
  const activeMinHidden = activeWord
    ? getMinHiddenChars(getFillableIndices(activeWord.word).length)
    : 2;

  const handleHintActive = useCallback(() => {
    if (!activeWord || submitted) return;
    const fillable = getFillableIndices(activeWord.word);
    const nextIdx = pickNextHintIndex(activeWord.word, fillable, activeHintSet);
    if (nextIdx === -1) return;
    setHintedBySlot((prev) => {
      const next = new Set(prev[activeSlot] || []);
      next.add(nextIdx);
      return { ...prev, [activeSlot]: next };
    });
  }, [activeWord, activeSlot, activeHintSet, submitted]);

  const handleSpeak = useCallback(
    (wordText, rate = null) => {
      if (!wordText) return;
      api.speakWord(wordText, lang, rate).catch(() => {});
    },
    [lang]
  );

  const handleBlankChange = useCallback(
    (idx, rawValue) => {
      const w = words[idx];
      if (!w) return;
      const value = rawValue.slice(0, w.word.length);
      setInputs((prev) => ({ ...prev, [idx]: value }));

      const actual = value.trim().toLowerCase();
      const expected = String(w.word || '').trim().toLowerCase();
      if (actual.length > 0 && actual === expected && !solvedPronouncedRef.current.has(idx)) {
        solvedPronouncedRef.current.add(idx);
        setSolvedSlots((prev) => {
          const next = new Set(prev);
          next.add(idx);
          return next;
        });
        handleSpeak(w.word);
        const nextIdx = words.findIndex(
          (candidate, cIdx) => cIdx > idx && !solvedPronouncedRef.current.has(cIdx) && candidate
        );
        const fallbackIdx =
          nextIdx !== -1
            ? nextIdx
            : words.findIndex((_, cIdx) => cIdx !== idx && !solvedPronouncedRef.current.has(cIdx));
        if (fallbackIdx !== -1) {
          if (advanceTimerRef.current) clearTimeout(advanceTimerRef.current);
          const delayMs = Math.min(1150, Math.max(650, expected.length * 70 + 300));
          advanceTimerRef.current = setTimeout(() => {
            setActiveSlot(fallbackIdx);
            inputRefs.current[fallbackIdx]?.focus();
          }, delayMs);
        }
      }
    },
    [words, handleSpeak]
  );

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.altKey && (e.key === 'h' || e.key === 'H')) {
        e.preventDefault();
        handleHintActive();
      } else if (e.altKey && (e.key === 'p' || e.key === 'P')) {
        e.preventDefault();
        if (activeWord) handleSpeak(activeWord.word, 0.7);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleHintActive, handleSpeak, activeWord]);

  const handleCheck = () => {
    const nextResults = {};
    const nextRatings = {};
    words.forEach((w, idx) => {
      const actual = String(inputs[idx] || '').trim().toLowerCase();
      const expected = String(w.word || '').trim().toLowerCase();
      const isCorrect = actual.length > 0 && actual === expected;
      const hintsUsed = (hintedBySlot[idx] || new Set()).size;
      const wrongAttempts = wrongAttemptsBySlot[idx] || (isCorrect ? 0 : 1);
      nextResults[idx] = { isCorrect, hintsUsed };
      nextRatings[idx] = computeSuggestedRating({
        wrongAttempts: isCorrect ? 0 : wrongAttempts,
        hintsUsed,
        gaveUp: !isCorrect,
        usedWordBank: wordBankEnabled,
      });
    });
    setResultsBySlot(nextResults);
    setRatingsBySlot(nextRatings);
    setSubmitted(true);
  };

  const handleSaveResults = async (action = 'done') => {
    setSaving(true);
    setSavingAction(action);
    setSaveError('');
    try {
      const items = words.map((w, idx) => ({
        id: w.id,
        quality: ratingsBySlot[idx] || 3,
      }));
      await api.reviewWordsBatch(items, lang);
      onSaved?.(
        action,
        words.map((w) => w.id)
      );
    } catch (err) {
      setSaveError(String(err || 'Failed to save review results.'));
    } finally {
      setSaving(false);
      setSavingAction(null);
    }
  };

  if (!words.length) {
    return (
      <div className="rounded-2xl border border-stone-200 bg-white p-8 text-center shadow-xs">
        <p className="text-sm text-stone-600">{t.passageNeedWords}</p>
        <button
          type="button"
          onClick={onBack}
          className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t.passageBackToFlashcards}</span>
        </button>
      </div>
    );
  }

  const ratingOptions = [
    { q: 1, label: t.ratings.again.label, cls: 'border-rose-200 bg-rose-50 text-rose-800' },
    { q: 3, label: t.ratings.hard.label, cls: 'border-amber-200 bg-amber-50 text-amber-900' },
    { q: 4, label: t.ratings.good.label, cls: 'border-blue-200 bg-blue-50 text-blue-800' },
    { q: 5, label: t.ratings.easy.label, cls: 'border-emerald-200 bg-emerald-50 text-emerald-800' },
  ];

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-stone-200 bg-white p-6 shadow-xs">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-blue-700" aria-hidden="true" />
            <h2 className="nw-headword text-lg font-bold text-stone-900">
              {t.passageTitle}
            </h2>
            <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800">
              {t.passageZeroCostBadge}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {!submitted && (
              <button
                type="button"
                aria-pressed={wordBankEnabled}
                onClick={() => setWordBankEnabled((v) => !v)}
                className={`cursor-pointer rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${
                  wordBankEnabled
                    ? 'border-amber-300 bg-amber-50 text-amber-900'
                    : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50'
                }`}
              >
                {t.passageWordBankToggle}
              </button>
            )}
            <button
              type="button"
              onClick={onBack}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-xs font-semibold text-stone-600 hover:bg-stone-50"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t.passageBackToFlashcards}</span>
            </button>
          </div>
        </div>

        {/* Optional Word Bank */}
        {!submitted && wordBankEnabled && (
          <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/60 px-3.5 py-2.5">
            <div className="flex flex-wrap gap-1.5">
              {shuffledWordBank.map((item) => (
                <button
                  key={item.idx}
                  type="button"
                  onClick={() =>
                    setInputs((prev) => ({ ...prev, [activeSlot]: item.word }))
                  }
                  className="cursor-pointer rounded-lg border border-amber-200 bg-white px-2.5 py-1 font-mono text-xs font-semibold text-stone-800 hover:bg-amber-100"
                >
                  {item.word}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-[11px] font-medium text-amber-900">
              {t.passageWordBankNote}
            </p>
          </div>
        )}

        {/* Passage body */}
        <p className="nw-selectable mt-5 text-[16px] leading-[2.4] text-stone-800">
          {parts.map((part, pIdx) => {
            if (part.type === 'text') {
              return <span key={pIdx}>{part.value}</span>;
            }
            const idx = part.index;
            const w = words[idx];
            if (!w) return null;
            const isActive = idx === activeSlot;
            const res = resultsBySlot[idx];

            if (submitted) {
              const tone = res?.isCorrect
                ? res.hintsUsed > 0
                  ? 'border-amber-300 bg-amber-50 text-amber-900'
                  : 'border-emerald-300 bg-emerald-50 text-emerald-900'
                : 'border-rose-300 bg-rose-50 text-rose-800';
              return (
                <span
                  key={pIdx}
                  className={`mx-1 inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 font-mono text-sm font-bold ${tone}`}
                >
                  {res?.isCorrect ? (
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>{w.word}</span>
                </span>
              );
            }

            const typedChars = Array.from(inputs[idx] || '');
            const expectedChars = Array.from(w.word || '');
            const slotHints = hintedBySlot[idx] || new Set();
            const isSolved = solvedSlots.has(idx);

            return (
              <span key={pIdx} className="mx-1 inline-flex items-baseline gap-1 align-baseline">
                <sup className="text-[10px] font-bold text-stone-400">({idx + 1})</sup>
                <span
                  className={`relative inline-flex items-center gap-[3px] rounded-lg border-b-2 px-2 py-0.5 font-mono text-sm font-bold transition-colors ${
                    isSolved
                      ? 'border-emerald-400 bg-emerald-50 text-emerald-800'
                      : isActive
                        ? 'border-blue-700 bg-blue-50/70 text-stone-900'
                        : 'border-stone-300 bg-stone-50 text-stone-800'
                  }`}
                >
                  {expectedChars.map((ch, cIdx) => {
                    if (!isFillableChar(ch)) {
                      return (
                        <span key={cIdx} className="inline-block min-w-[0.45rem] text-center text-stone-400">
                          {ch === ' ' ? '\u00A0' : ch}
                        </span>
                      );
                    }
                    const typed = typedChars[cIdx] || '';
                    const isHinted = slotHints.has(cIdx);
                    const hasTyped = typed.length > 0;
                    const isWrongChar =
                      hasTyped && typed.toLowerCase() !== ch.toLowerCase();
                    const displayChar = hasTyped ? typed : isHinted ? ch : '_';
                    const charTone = isSolved
                      ? 'text-emerald-800'
                      : isWrongChar
                        ? 'text-rose-600'
                        : hasTyped
                          ? 'text-stone-900'
                          : isHinted
                            ? 'text-amber-700'
                            : isActive
                              ? 'text-blue-400'
                              : 'text-stone-400';
                    return (
                      <span
                        key={cIdx}
                        aria-hidden="true"
                        className={`inline-block min-w-[0.65rem] text-center ${charTone}`}
                      >
                        {displayChar}
                      </span>
                    );
                  })}
                  <input
                    ref={(el) => {
                      inputRefs.current[idx] = el;
                    }}
                    type="text"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    value={inputs[idx] || ''}
                    onFocus={() => setActiveSlot(idx)}
                    onChange={(e) => handleBlankChange(idx, e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && idx < words.length - 1) {
                        e.preventDefault();
                        setActiveSlot(idx + 1);
                        inputRefs.current[idx + 1]?.focus();
                      }
                    }}
                    aria-label={t.passageHintPrompt(idx)}
                    className="absolute inset-0 h-full w-full cursor-text bg-transparent font-mono text-sm opacity-0 focus:outline-none"
                  />
                </span>
              </span>
            );
          })}
        </p>

        {/* Active blank inspector */}
        {!submitted && activeWord && (
          <div className="mt-6 rounded-xl border border-stone-200 bg-[var(--nw-bg)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="text-[11px] font-bold uppercase tracking-wide text-stone-500">
                  {t.passageHintPrompt(activeSlot)}
                </span>
                <p className="mt-0.5 text-sm font-semibold text-stone-900">
                  {activeWord.meaning || '—'}
                  {activeWord.partOfSpeech && (
                    <span className="ml-2 rounded bg-stone-200/80 px-1.5 py-0.5 text-[10px] font-semibold text-stone-700">
                      {activeWord.partOfSpeech}
                    </span>
                  )}
                </p>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleSpeak(activeWord.word)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                >
                  <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t.pronounce}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleSpeak(activeWord.word, 0.7)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                >
                  <span>0.7×</span>
                </button>
                <button
                  type="button"
                  onClick={handleHintActive}
                  disabled={!activeHintAllowed}
                  title="Alt+H"
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${
                    activeHintAllowed
                      ? 'cursor-pointer border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100'
                      : 'cursor-not-allowed border-stone-200 bg-stone-100 text-stone-400'
                  }`}
                >
                  {activeHintAllowed ? (
                    <Lightbulb className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>
                    {activeHintAllowed
                      ? `${t.hintBtn} (${activeHintsLeft})`
                      : t.hintLocked(activeMinHidden)}
                  </span>
                </button>
              </div>
            </div>

            {activeHintSet.size > 0 && (
              <p className="mt-2 font-mono text-sm font-bold tracking-widest text-amber-900">
                {buildHintMask(activeWord.word, activeHintSet)}
              </p>
            )}
          </div>
        )}

        {/* Submit or Summary */}
        {!submitted ? (
          <div className="mt-6 flex items-center justify-end gap-2">
            {onPickAnotherSet && (
              <button
                type="button"
                onClick={onPickAnotherSet}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3.5 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t.passageNewSetBtn}</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleCheck}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-blue-800"
            >
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              <span>{t.passageCheckBtn}</span>
            </button>
          </div>
        ) : (
          <div className="mt-6 space-y-3 border-t border-stone-200 pt-5">
            <h3 className="text-sm font-bold text-stone-900">{t.passageSummaryTitle}</h3>
            <div className="space-y-2">
              {words.map((w, idx) => {
                const res = resultsBySlot[idx];
                const selectedQ = ratingsBySlot[idx] || 3;
                return (
                  <div
                    key={w.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-stone-200 bg-[var(--nw-bg)] px-3.5 py-2.5"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="nw-headword text-sm font-bold text-stone-900">
                          {w.word}
                        </span>
                        <span
                          className={`text-xs font-semibold ${
                            res?.isCorrect ? 'text-emerald-700' : 'text-rose-700'
                          }`}
                        >
                          {res?.isCorrect ? '✓' : `✗ (${inputs[idx] || '—'})`}
                        </span>
                      </div>
                      <p className="text-xs text-stone-600">{w.meaning || '—'}</p>
                    </div>

                    <div className="flex items-center gap-1">
                      {ratingOptions.map((opt) => (
                        <button
                          key={opt.q}
                          type="button"
                          onClick={() =>
                            setRatingsBySlot((prev) => ({ ...prev, [idx]: opt.q }))
                          }
                          className={`cursor-pointer rounded-lg border px-2 py-1 text-[11px] font-semibold transition-all ${
                            selectedQ === opt.q
                              ? `${opt.cls} ring-2 ring-blue-700/30`
                              : 'border-stone-200 bg-white text-stone-500 hover:bg-stone-50'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>

            {saveError && (
              <p role="alert" className="text-right text-xs font-medium text-rose-700">
                {saveError}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
              {remainingCount > 0 ? (
                <>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleSaveResults('done')}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50 disabled:opacity-60"
                  >
                    {saving && savingAction === 'done' && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    )}
                    <span>
                      {saving && savingAction === 'done' ? t.passageSavingBtn : t.passageSaveDoneBtn}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleSaveResults('continue')}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-blue-800 disabled:opacity-60"
                  >
                    {saving && savingAction === 'continue' && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    )}
                    <span>
                      {saving && savingAction === 'continue'
                        ? t.passageSavingBtn
                        : t.passageSaveNextBtn}
                    </span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleSaveResults('done')}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-blue-800 disabled:opacity-60"
                >
                  {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                  <span>{saving ? t.passageSavingBtn : t.passageSaveContinueBtn}</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
