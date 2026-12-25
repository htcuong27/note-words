import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  Lightbulb,
  Loader2,
  Lock,
  RotateCcw,
  SkipForward,
  Timer,
  Volume2,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import PhoneticBadge from './PhoneticBadge';
import { api } from '../utils/tauriApi';
import { getT } from '../utils/i18n';
import {
  canRevealLetterHint,
  getAvailableHintsLeft,
  getFillableIndices,
  getMinHiddenChars,
  isFillableChar,
  pickNextHintIndex,
} from '../utils/wordFillHints';

const DRILL_SIZE = 5;
const INITIAL_SECONDS = 45;
const BONUS_SECONDS = 8;

function getRemainingPool(dueWords, allWords, excludeIds) {
  const base =
    dueWords && dueWords.length > 0 ? dueWords : allWords || [];
  return base.filter((w) => w && !excludeIds.has(w.id));
}

function shuffleSlice(pool, size = DRILL_SIZE) {
  const copy = [...pool];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, size);
}

function pickDrillWords(dueWords, allWords) {
  const pool = dueWords && dueWords.length > 0 ? [...dueWords] : [...(allWords || [])];
  if (pool.length < DRILL_SIZE && allWords && allWords.length > pool.length) {
    const usedIds = new Set(pool.map((w) => w.id));
    const extras = allWords.filter((w) => !usedIds.has(w.id));
    pool.push(...extras);
  }
  return shuffleSlice(pool, DRILL_SIZE);
}

function speakWithSafeWait(word, lang, isCancelled) {
  const delayMs = Math.min(1250, Math.max(650, String(word || '').length * 75 + 320));
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    const timer = setTimeout(finish, delayMs);
    api
      .speakWord(word, lang)
      .catch(() => {})
      .finally(() => {
        if (isCancelled?.()) {
          clearTimeout(timer);
          finish();
        }
      });
  });
}

function suggestRating({ solved, hintsUsed }) {
  if (!solved) return 1; // Again
  if (hintsUsed >= 2) return 3; // Hard
  if (hintsUsed === 1) return 4; // Good
  return 5; // Easy
}

export default function MiniDrillModal({
  dueWords = [],
  allWords = [],
  lang,
  uiLang,
  onClose,
  onSaved,
}) {
  const t = getT(uiLang).review;
  const [drillWords, setDrillWords] = useState(() => pickDrillWords(dueWords, allWords));
  const [currentIdx, setCurrentIdx] = useState(0);
  const [phase, setPhase] = useState('playing'); // 'playing' | 'summary'
  const [timeLeft, setTimeLeft] = useState(INITIAL_SECONDS);
  const [bonusEarned, setBonusEarned] = useState(0);
  const [bonusFlash, setBonusFlash] = useState(null); // number | null
  const [timedOut, setTimedOut] = useState(false);

  const [slots, setSlots] = useState({}); // { [charIdx]: string }
  const [hintedIndices, setHintedIndices] = useState(() => new Set());
  const [wordStatus, setWordStatus] = useState('typing'); // 'typing' | 'correct'
  const [showTier2Ipa, setShowTier2Ipa] = useState(false);
  const [results, setResults] = useState({}); // { [wordIdx]: { solved, hintsUsed, skipped } }
  const [ratingsByIdx, setRatingsByIdx] = useState({});
  const [saving, setSaving] = useState(false);
  const [savingAction, setSavingAction] = useState(null); // 'next' | 'close' | null
  const [sessionReviewedIds, setSessionReviewedIds] = useState(() => new Set());

  const slotRefs = useRef({});
  const bonusTimerRef = useRef(null);
  const advancingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (bonusTimerRef.current) clearTimeout(bonusTimerRef.current);
    };
  }, []);

  const currentWord = drillWords[currentIdx] || null;
  const wordChars = useMemo(
    () => Array.from(String(currentWord?.word || '')),
    [currentWord?.word]
  );
  const fillableIndices = useMemo(
    () => getFillableIndices(currentWord?.word || ''),
    [currentWord?.word]
  );
  const minHidden = useMemo(
    () => getMinHiddenChars(fillableIndices.length),
    [fillableIndices.length]
  );

  const hintAllowed = useMemo(
    () => (currentWord ? canRevealLetterHint(currentWord.word, hintedIndices) : false),
    [currentWord, hintedIndices]
  );
  const hintsLeft = useMemo(
    () => (currentWord ? getAvailableHintsLeft(currentWord.word, hintedIndices) : 0),
    [currentWord, hintedIndices]
  );

  // Reset per-word state when moving to a new word
  useEffect(() => {
    advancingRef.current = false;
    setSlots({});
    setHintedIndices(new Set());
    setWordStatus('typing');
    setShowTier2Ipa(false);
    slotRefs.current = {};

    if (phase === 'playing' && currentWord) {
      const firstFillable = getFillableIndices(currentWord.word)[0];
      if (firstFillable !== undefined) {
        const id = setTimeout(() => slotRefs.current[firstFillable]?.focus(), 30);
        return () => clearTimeout(id);
      }
    }
    return undefined;
  }, [currentIdx, currentWord?.id, phase]);

  // Countdown timer
  useEffect(() => {
    if (phase !== 'playing' || !currentWord || wordStatus !== 'typing') return undefined;
    const id = setInterval(() => {
      setTimeLeft((prev) => {
        if (prev <= 1) {
          clearInterval(id);
          setTimedOut(true);
          setPhase('summary');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [phase, currentWord, wordStatus]);

  // Populate suggested SM-2 ratings when entering summary
  useEffect(() => {
    if (phase !== 'summary') return;
    setRatingsByIdx((prev) => {
      const next = { ...prev };
      drillWords.forEach((w, idx) => {
        if (next[idx] === undefined) {
          const r = results[idx] || { solved: false, hintsUsed: 0 };
          next[idx] = suggestRating(r);
        }
      });
      return next;
    });
  }, [phase, drillWords, results]);

  const speakCurrent = useCallback(
    (rate = null) => {
      if (!currentWord?.word) return;
      api.speakWord(currentWord.word, lang, rate).catch(() => {});
    },
    [currentWord?.word, lang]
  );

  const flashBonus = useCallback((seconds) => {
    setBonusEarned((b) => b + seconds);
    setBonusFlash(seconds);
    if (bonusTimerRef.current) clearTimeout(bonusTimerRef.current);
    bonusTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setBonusFlash(null);
    }, 1200);
  }, []);

  const advanceToNext = useCallback(
    (nextResults) => {
      if (!mountedRef.current) return;
      if (currentIdx + 1 >= drillWords.length) {
        if (nextResults) setResults(nextResults);
        setPhase('summary');
      } else {
        if (nextResults) setResults(nextResults);
        setCurrentIdx((i) => i + 1);
      }
    },
    [currentIdx, drillWords.length]
  );

  const checkComplete = useCallback(
    async (nextSlots, nextHinted) => {
      if (!currentWord || advancingRef.current || wordStatus !== 'typing') return;
      const chars = Array.from(currentWord.word);
      const fillable = getFillableIndices(currentWord.word);
      if (fillable.length === 0) return;

      const allMatch = fillable.every((idx) => {
        const expected = (chars[idx] || '').toLowerCase();
        const actual = (nextHinted.has(idx) ? chars[idx] : nextSlots[idx] || '').toLowerCase();
        return actual.length === 1 && actual === expected;
      });

      if (!allMatch) return;

      advancingRef.current = true;
      setWordStatus('correct');
      setTimeLeft((prev) => prev + BONUS_SECONDS);
      flashBonus(BONUS_SECONDS);

      const nextResults = {
        ...results,
        [currentIdx]: {
          solved: true,
          hintsUsed: nextHinted.size,
          skipped: false,
        },
      };
      setResults(nextResults);

      await speakWithSafeWait(currentWord.word, lang, () => !mountedRef.current);
      if (mountedRef.current) {
        advanceToNext(nextResults);
      }
    },
    [currentWord, wordStatus, flashBonus, results, currentIdx, lang, advanceToNext]
  );

  const handleHint = useCallback(() => {
    if (!currentWord || phase !== 'playing' || wordStatus !== 'typing') return;
    const nextIdx = pickNextHintIndex(currentWord.word, fillableIndices, hintedIndices);
    if (nextIdx === -1) return;

    const ch = wordChars[nextIdx] || '';
    const nextHinted = new Set(hintedIndices);
    nextHinted.add(nextIdx);
    const nextSlots = { ...slots, [nextIdx]: ch };
    setHintedIndices(nextHinted);
    setSlots(nextSlots);

    const editableNext = fillableIndices.find((i) => i > nextIdx && !nextHinted.has(i));
    if (editableNext !== undefined) {
      setTimeout(() => slotRefs.current[editableNext]?.focus(), 10);
    }
    checkComplete(nextSlots, nextHinted);
  }, [currentWord, phase, wordStatus, fillableIndices, hintedIndices, wordChars, slots, checkComplete]);

  const handleSkip = useCallback(() => {
    if (!currentWord || advancingRef.current || wordStatus !== 'typing') return;
    advancingRef.current = true;
    const nextResults = {
      ...results,
      [currentIdx]: {
        solved: false,
        hintsUsed: hintedIndices.size,
        skipped: true,
      },
    };
    advanceToNext(nextResults);
  }, [currentWord, wordStatus, results, currentIdx, hintedIndices.size, advanceToNext]);

  const handleSlotChange = (charIdx, rawValue) => {
    if (wordStatus !== 'typing' || hintedIndices.has(charIdx)) return;
    const ch = Array.from(rawValue).slice(-1)[0] || '';
    const nextSlots = { ...slots, [charIdx]: ch };
    setSlots(nextSlots);

    if (ch) {
      const nextEditable = fillableIndices.find(
        (i) => i > charIdx && !hintedIndices.has(i) && !nextSlots[i]
      ) ?? fillableIndices.find((i) => i > charIdx && !hintedIndices.has(i));
      if (nextEditable !== undefined) {
        slotRefs.current[nextEditable]?.focus();
      }
      checkComplete(nextSlots, hintedIndices);
    }
  };

  const handleSlotKeyDown = (charIdx, e) => {
    if (e.key === 'Backspace') {
      if (slots[charIdx]) {
        e.preventDefault();
        setSlots((prev) => ({ ...prev, [charIdx]: '' }));
      } else {
        const prevEditable = [...fillableIndices]
          .reverse()
          .find((i) => i < charIdx && !hintedIndices.has(i));
        if (prevEditable !== undefined) {
          e.preventDefault();
          setSlots((prev) => ({ ...prev, [prevEditable]: '' }));
          slotRefs.current[prevEditable]?.focus();
        }
      }
    } else if (e.key === 'ArrowLeft') {
      const prevEditable = [...fillableIndices]
        .reverse()
        .find((i) => i < charIdx && !hintedIndices.has(i));
      if (prevEditable !== undefined) {
        e.preventDefault();
        slotRefs.current[prevEditable]?.focus();
      }
    } else if (e.key === 'ArrowRight') {
      const nextEditable = fillableIndices.find((i) => i > charIdx && !hintedIndices.has(i));
      if (nextEditable !== undefined) {
        e.preventDefault();
        slotRefs.current[nextEditable]?.focus();
      }
    }
  };

  // Global modal shortcuts
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose?.();
        return;
      }
      if (phase === 'playing' && e.altKey && (e.key === 'h' || e.key === 'H')) {
        e.preventDefault();
        handleHint();
        return;
      }
      if (phase === 'playing' && e.altKey && (e.key === 'p' || e.key === 'P')) {
        e.preventDefault();
        speakCurrent(0.7);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, phase, handleHint, speakCurrent]);

  const remainingPool = useMemo(() => {
    const excludeAll = new Set(sessionReviewedIds);
    for (const w of drillWords) {
      if (w?.id) excludeAll.add(w.id);
    }
    return getRemainingPool(dueWords, allWords, excludeAll);
  }, [dueWords, allWords, drillWords, sessionReviewedIds]);
  const nextBatchSize = Math.min(DRILL_SIZE, remainingPool.length);

  const [saveError, setSaveError] = useState('');

  const handleSave = async ({ continueNext = false } = {}) => {
    if (saving) return;
    setSaving(true);
    setSavingAction(continueNext ? 'next' : 'close');
    setSaveError('');
    try {
      const items = drillWords.map((w, idx) => ({
        id: w.id,
        quality: ratingsByIdx[idx] || 3,
      }));
      await api.reviewWordsBatch(items, lang);
      onSaved?.();
      if (continueNext && remainingPool.length > 0) {
        const nextReviewed = new Set(sessionReviewedIds);
        for (const w of drillWords) {
          if (w?.id) nextReviewed.add(w.id);
        }
        setSessionReviewedIds(nextReviewed);
        setDrillWords(shuffleSlice(remainingPool, DRILL_SIZE));
        setCurrentIdx(0);
        setPhase('playing');
        setTimeLeft(INITIAL_SECONDS);
        setBonusEarned(0);
        setBonusFlash(null);
        setTimedOut(false);
        setResults({});
        setRatingsByIdx({});
        setWordStatus('typing');
      } else {
        onClose?.();
      }
    } catch (err) {
      setSaveError(String(err || 'Failed to save review results.'));
    } finally {
      setSaving(false);
      setSavingAction(null);
    }
  };

  const solvedCount = drillWords.reduce(
    (acc, _, idx) => acc + (results[idx]?.solved ? 1 : 0),
    0
  );

  const ratingOptions = [
    { q: 1, label: t.ratings.again.label, cls: 'border-rose-200 bg-rose-50 text-rose-800' },
    { q: 3, label: t.ratings.hard.label, cls: 'border-amber-200 bg-amber-50 text-amber-900' },
    { q: 4, label: t.ratings.good.label, cls: 'border-blue-200 bg-blue-50 text-blue-800' },
    { q: 5, label: t.ratings.easy.label, cls: 'border-emerald-200 bg-emerald-50 text-emerald-800' },
  ];

  const timerTone =
    timeLeft <= 10
      ? 'border-rose-300 bg-rose-50 text-rose-800'
      : timeLeft <= 20
        ? 'border-amber-300 bg-amber-50 text-amber-900'
        : 'border-stone-200 bg-[var(--nw-bg)] text-stone-900';

  const maskedContext = currentWord?.context
    ? currentWord.context.replace(
        new RegExp(currentWord.word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'),
        '_____'
      )
    : '';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/40 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={t.quickDrillTitle}
    >
      <div className="relative w-full max-w-2xl overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-stone-200 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-blue-50 text-blue-700">
              <Zap className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h2 className="nw-headword text-base font-bold leading-tight text-stone-900">
                {t.quickDrillTitle}
              </h2>
              <p className="text-[11px] text-stone-500">{t.quickDrillSubtitle}</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {phase === 'playing' && drillWords.length > 0 && (
              <div className="relative flex items-center gap-1.5">
                <span
                  className={`nw-tabular inline-flex items-center gap-1.5 rounded-xl border px-3 py-1 text-xs font-bold transition-colors ${timerTone}`}
                  aria-label={`${t.quickDrillTimerLabel}: ${timeLeft}s`}
                >
                  <Timer className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{timeLeft}s</span>
                </span>
                {bonusFlash && (
                  <span
                    role="status"
                    className="nw-tabular inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-800 motion-safe:animate-bounce"
                  >
                    {t.quickDrillBonus(bonusFlash)}
                  </span>
                )}
              </div>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label={t.quickDrillCloseAria}
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100 hover:text-stone-900"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-6">
          {drillWords.length === 0 ? (
            <div className="py-10 text-center">
              <p className="text-sm text-stone-600">{t.quickDrillNeedWords}</p>
              <button
                type="button"
                onClick={onClose}
                className="mt-4 cursor-pointer rounded-xl border border-stone-200 bg-white px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
              >
                {t.quickDrillClose}
              </button>
            </div>
          ) : phase === 'playing' && currentWord ? (
            <div className="space-y-5">
              {/* Progress */}
              <div className="flex items-center justify-between text-xs font-medium text-stone-500 nw-tabular">
                <span>
                  {currentIdx + 1} / {drillWords.length}
                </span>
                {bonusEarned > 0 && (
                  <span className="font-semibold text-emerald-700">
                    {t.quickDrillBonusEarned(bonusEarned)}
                  </span>
                )}
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-stone-200">
                <div
                  className="h-full rounded-full bg-blue-700 transition-all duration-300"
                  style={{
                    width: `${Math.round(((currentIdx + (wordStatus === 'correct' ? 1 : 0)) / drillWords.length) * 100)}%`,
                  }}
                />
              </div>

              {/* Prompt */}
              <div className="rounded-xl border border-stone-200 bg-[var(--nw-bg)] px-5 py-4 text-center">
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <p className="nw-selectable text-xl font-bold text-stone-900">
                    {currentWord.meaning || '—'}
                  </p>
                  {currentWord.partOfSpeech && (
                    <span className="rounded-md border border-stone-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-stone-600">
                      {currentWord.partOfSpeech}
                    </span>
                  )}
                </div>
                {maskedContext && (
                  <p className="mt-2 text-xs leading-relaxed text-stone-600">
                    {maskedContext}
                  </p>
                )}
              </div>

              {/* Inline character-by-character underscore slots */}
              <div className="flex flex-wrap items-center justify-center gap-1.5 py-2">
                {wordChars.map((ch, idx) => {
                  if (!isFillableChar(ch)) {
                    return (
                      <span
                        key={idx}
                        className={`inline-flex h-11 items-center justify-center font-mono text-2xl font-bold text-stone-500 ${
                          ch === ' ' ? 'w-5' : 'w-4'
                        }`}
                      >
                        {ch}
                      </span>
                    );
                  }

                  const isHinted = hintedIndices.has(idx);
                  const typed = isHinted ? ch : slots[idx] || '';
                  const isFilled = typed.length > 0;
                  const isWrong =
                    !isHinted && isFilled && typed.toLowerCase() !== ch.toLowerCase();
                  const isSolved = wordStatus === 'correct';

                  const slotTone = isSolved
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                    : isWrong
                      ? 'border-rose-500 bg-rose-50 text-rose-800'
                      : isHinted
                        ? 'border-amber-300 bg-amber-50 text-amber-900'
                        : isFilled
                          ? 'border-blue-300 bg-blue-50/70 text-stone-900'
                          : 'border-stone-300 bg-white text-stone-400 focus-within:border-blue-700';

                  return (
                    <span
                      key={idx}
                      className={`relative inline-flex h-11 w-9 items-center justify-center rounded-lg border-b-2 font-mono text-xl font-bold transition-colors ${slotTone}`}
                    >
                      <span aria-hidden="true">{isFilled ? typed : '_'}</span>
                      <input
                        ref={(el) => {
                          slotRefs.current[idx] = el;
                        }}
                        type="text"
                        maxLength={2}
                        autoComplete="off"
                        autoCorrect="off"
                        autoCapitalize="off"
                        spellCheck={false}
                        disabled={isHinted || wordStatus !== 'typing'}
                        value={typed}
                        aria-label={t.blankCharAria(
                          fillableIndices.indexOf(idx) + 1,
                          fillableIndices.length
                        )}
                        aria-invalid={isWrong ? 'true' : 'false'}
                        onChange={(e) => handleSlotChange(idx, e.target.value)}
                        onKeyDown={(e) => handleSlotKeyDown(idx, e)}
                        className="absolute inset-0 h-full w-full cursor-text bg-transparent text-center font-mono text-xl font-bold opacity-0 focus:outline-none disabled:cursor-default"
                      />
                    </span>
                  );
                })}
              </div>

              {/* Word correct feedback */}
              {wordStatus === 'correct' && (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex items-center justify-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 py-2 text-xs font-semibold text-emerald-800"
                >
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {currentWord.word} · {t.quickDrillBonus(BONUS_SECONDS)}
                  </span>
                </div>
              )}

              {/* Tier 2 non-letter hint fallback when Leave-2-Hidden is reached */}
              {wordStatus === 'typing' && !hintAllowed && (
                <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-2.5 text-center">
                  <p className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber-900">
                    <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t.hintLocked(minHidden)}</span>
                  </p>
                  <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => speakCurrent(0.7)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-amber-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-stone-800 hover:bg-amber-50"
                    >
                      <Volume2 className="h-3.5 w-3.5 text-blue-700" aria-hidden="true" />
                      <span>{t.slowPronounce}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowTier2Ipa((v) => !v)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-amber-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-stone-800 hover:bg-amber-50"
                    >
                      <Eye className="h-3.5 w-3.5 text-blue-700" aria-hidden="true" />
                      <span>{t.showIpa}</span>
                    </button>
                  </div>
                  {showTier2Ipa && (
                    <div className="mt-2 flex justify-center">
                      <PhoneticBadge
                        word={currentWord.word}
                        phonetic={currentWord.phonetic}
                        lang={lang}
                        uiLang={uiLang}
                        compact
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Actions */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => speakCurrent()}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                  >
                    <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t.pronounce}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleHint}
                    disabled={!hintAllowed || wordStatus !== 'typing'}
                    title="Alt+H"
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                      hintAllowed && wordStatus === 'typing'
                        ? 'cursor-pointer border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100'
                        : 'cursor-not-allowed border-stone-200 bg-stone-100 text-stone-400'
                    }`}
                  >
                    {hintAllowed ? (
                      <Lightbulb className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>{t.hintBtn}</span>
                    {hintAllowed && (
                      <span className="nw-tabular opacity-75">({hintsLeft})</span>
                    )}
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleSkip}
                  disabled={wordStatus !== 'typing'}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-600 hover:bg-stone-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t.quickDrillSkip}</span>
                </button>
              </div>

              <p className="text-center text-[11px] font-medium text-stone-500">
                {t.quickDrillHintShortcut}
              </p>
            </div>
          ) : (
            /* Summary phase */
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-stone-200 bg-[var(--nw-bg)] px-4 py-3">
                <div>
                  <h3 className="nw-headword text-lg font-bold text-stone-900">
                    {timedOut ? t.quickDrillSummaryTimeout : t.quickDrillSummaryTitle}
                  </h3>
                  <p className="text-xs font-medium text-stone-600 nw-tabular">
                    {t.quickDrillScore(solvedCount, drillWords.length)}
                    {bonusEarned > 0 ? ` · ${t.quickDrillBonusEarned(bonusEarned)}` : ''}
                    {` · ${t.quickDrillTimeLeft(timeLeft)}`}
                  </p>
                </div>
                {remainingPool.length > 0 && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleSave({ continueNext: true })}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 disabled:opacity-60"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t.quickDrillPlayAgain}</span>
                  </button>
                )}
              </div>

              <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                {drillWords.map((w, idx) => {
                  const res = results[idx];
                  const selectedQ = ratingsByIdx[idx] || 3;
                  const statusLabel = res?.solved
                    ? res.hintsUsed > 0
                      ? t.quickDrillStatusHint
                      : t.quickDrillStatusCorrect
                    : res?.skipped
                      ? t.quickDrillStatusSkipped
                      : t.quickDrillStatusTimeout;
                  const statusCls = res?.solved
                    ? res.hintsUsed > 0
                      ? 'text-amber-800'
                      : 'text-emerald-700'
                    : 'text-rose-700';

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
                          <button
                            type="button"
                            onClick={() => api.speakWord(w.word, lang).catch(() => {})}
                            aria-label={t.pronounce}
                            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-stone-500 hover:bg-stone-200 hover:text-blue-700"
                          >
                            <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <span className={`inline-flex items-center gap-1 text-[11px] font-semibold ${statusCls}`}>
                            {res?.solved ? (
                              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                            ) : (
                              <XCircle className="h-3 w-3" aria-hidden="true" />
                            )}
                            <span>{statusLabel}</span>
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
                              setRatingsByIdx((prev) => ({ ...prev, [idx]: opt.q }))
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

              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-stone-200 pt-4">
                <button
                  type="button"
                  disabled={saving}
                  onClick={onClose}
                  className="cursor-pointer rounded-xl border border-stone-200 bg-white px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50 disabled:opacity-60"
                >
                  {t.quickDrillClose}
                </button>
                {remainingPool.length > 0 ? (
                  <>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleSave({ continueNext: false })}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-4 py-2 text-xs font-semibold text-blue-800 hover:bg-blue-100 disabled:opacity-60"
                    >
                      {saving && savingAction === 'close' && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      )}
                      <span>
                        {saving && savingAction === 'close'
                          ? t.quickDrillSaving
                          : t.quickDrillSaveCloseBtn}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleSave({ continueNext: true })}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-blue-800 disabled:opacity-60"
                    >
                      {saving && savingAction === 'next' && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      )}
                      <span>
                        {saving && savingAction === 'next'
                          ? t.quickDrillSaving
                          : t.quickDrillSaveNextBtn(nextBatchSize)}
                      </span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleSave({ continueNext: false })}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-blue-800 disabled:opacity-60"
                  >
                    {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                    <span>{saving ? t.quickDrillSaving : t.quickDrillSaveBtn}</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
