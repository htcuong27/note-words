import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, m } from 'motion/react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Lightbulb,
  Loader2,
  SkipForward,
  Volume2,
  X,
  Zap,
} from 'lucide-react';
import { computePassageWordRating } from '../utils/clozePassage';
import { getTranslations } from '../utils/i18n';
import { RATING, REVIEW_OPTIONS } from '../utils/sm2';
import { isSpeechSupported, speakWord, speakWordAndWait, stopSpeaking } from '../utils/speech';
import {
  canRevealLetterHint,
  getFillableIndices,
  getMinHiddenChars,
  getRemainingHiddenCount,
  pickNextHintIndex,
} from '../utils/wordFill';
import InlineUnderscoreBlank, {
  getSlotCharCells,
} from './wordFill/InlineUnderscoreBlank';
import MaskedContext from './wordFill/MaskedContext';
import PartOfSpeechBadge from './PartOfSpeechBadge';
import PhoneticBadge from './PhoneticBadge';

const BONUS_SECONDS = 10;

function pickDrillWords(words = [], count = 5) {
  if (!Array.isArray(words) || words.length === 0) return [];
  const valid = words.filter((w) => w && String(w.word || '').trim());
  const seen = new Set();
  const unique = [];
  for (const w of valid) {
    const key = String(w.id ?? w.word).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(w);
  }
  const pool = [...unique];
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, Math.max(1, Math.min(5, count)));
}

export default function MiniDrillModal({
  open = false,
  words = [],
  lang = 'English',
  uiLang = 'vi',
  onSaveResults,
  onClose,
}) {
  const t = getTranslations(uiLang).quickDrill;
  const speechAvailable = isSpeechSupported();

  const [drillWords, setDrillWords] = useState([]);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [typedValue, setTypedValue] = useState('');
  const [hintIndices, setHintIndices] = useState([]);
  const [secondsLeft, setSecondsLeft] = useState(45);
  const [bonusEarned, setBonusEarned] = useState(0);
  const [bonusFlash, setBonusFlash] = useState(false);
  const [status, setStatus] = useState('playing'); // 'playing' | 'solved' | 'summary'
  const [results, setResults] = useState([]);
  const [ratingsById, setRatingsById] = useState({});
  const [saving, setSaving] = useState(false);
  const [savingAction, setSavingAction] = useState(null); // 'next' | 'close' | null
  const [sessionReviewedIds, setSessionReviewedIds] = useState(() => new Set());
  const [showTier2Ipa, setShowTier2Ipa] = useState(false);
  const [timedOut, setTimedOut] = useState(false);

  const inputRef = useRef(null);
  const bonusTimerRef = useRef(null);
  const mountedRef = useRef(true);
  const advancingRef = useRef(false);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (bonusTimerRef.current) clearTimeout(bonusTimerRef.current);
      stopSpeaking();
    };
  }, []);

  const startRound = useCallback((pool) => {
    const picked = pickDrillWords(pool, 5);
    setDrillWords(picked);
    setCurrentIdx(0);
    setTypedValue('');
    setHintIndices([]);
    setSecondsLeft(Math.max(30, picked.length * 10));
    setBonusEarned(0);
    setBonusFlash(false);
    setStatus('playing');
    setResults([]);
    setRatingsById({});
    setSaving(false);
    setSavingAction(null);
    setShowTier2Ipa(false);
    setTimedOut(false);
    advancingRef.current = false;

    requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
  }, []);

  // Initialize fresh drill session only when transitioning from closed -> open
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setSessionReviewedIds(new Set());
      startRound(words);
    }
    wasOpenRef.current = open;
  }, [open, words, startRound]);

  const remainingWords = useMemo(() => {
    const currentIds = new Set(drillWords.map((w) => w.id));
    return (Array.isArray(words) ? words : []).filter(
      (w) => w && !sessionReviewedIds.has(w.id) && !currentIds.has(w.id)
    );
  }, [words, drillWords, sessionReviewedIds]);
  const nextBatchSize = Math.min(5, remainingWords.length);

  const currentWordObj = drillWords[currentIdx] || null;
  const targetWord = currentWordObj?.word || '';

  const fillableIndices = useMemo(
    () => getFillableIndices(targetWord),
    [targetWord]
  );
  const hintSet = useMemo(() => new Set(hintIndices), [hintIndices]);
  const minHiddenChars = getMinHiddenChars(fillableIndices.length);
  const remainingHidden = getRemainingHiddenCount(targetWord, hintSet);
  const canHint = canRevealLetterHint(targetWord, hintSet);
  const hintsLeft = Math.max(0, remainingHidden - minHiddenChars);

  const cellState = useMemo(
    () => getSlotCharCells(targetWord, typedValue, hintSet),
    [targetWord, typedValue, hintSet]
  );

  const finishDrill = useCallback(
    (finalResults, wasTimedOut = false) => {
      const merged = [...finalResults];
      const recordedIds = new Set(merged.map((r) => r.wordId));
      for (const w of drillWords) {
        if (!recordedIds.has(w.id)) {
          merged.push({
            wordId: w.id,
            word: w.word,
            meaning: w.meaning || '',
            hintsUsed: 0,
            gaveUp: true,
            timedOut: wasTimedOut,
            correct: false,
          });
        }
      }

      const initialRatings = {};
      for (const r of merged) {
        initialRatings[r.wordId] = computePassageWordRating({
          wrongAttempts: r.wrongAttempts || 0,
          hintsUsed: r.hintsUsed || 0,
          gaveUp: r.gaveUp,
        });
      }

      setResults(merged);
      setRatingsById(initialRatings);
      setTimedOut(wasTimedOut);
      setStatus('summary');
    },
    [drillWords]
  );

  // Countdown timer (paused while pronouncing solved word or in summary)
  useEffect(() => {
    if (!open || status !== 'playing' || drillWords.length === 0) return;
    const interval = setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          clearInterval(interval);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [open, status, drillWords.length]);

  // Handle timeout cleanly
  useEffect(() => {
    if (open && status === 'playing' && drillWords.length > 0 && secondsLeft === 0) {
      finishDrill(results, true);
    }
  }, [open, status, drillWords.length, secondsLeft, results, finishDrill]);

  const advanceAfterWord = useCallback(
    (entry) => {
      const nextResults = [...results, entry];
      setResults(nextResults);

      if (currentIdx + 1 >= drillWords.length) {
        finishDrill(nextResults, false);
        return;
      }

      setCurrentIdx((prev) => prev + 1);
      setTypedValue('');
      setHintIndices([]);
      setShowTier2Ipa(false);
      setStatus('playing');
      advancingRef.current = false;
      requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    },
    [results, currentIdx, drillWords.length, finishDrill]
  );

  const handleWordSolved = useCallback(async () => {
    if (!currentWordObj || advancingRef.current) return;
    advancingRef.current = true;
    setStatus('solved');

    // Automatically add bonus time with brief visual "+Xs" feedback
    setSecondsLeft((prev) => prev + BONUS_SECONDS);
    setBonusEarned((prev) => prev + BONUS_SECONDS);
    setBonusFlash(true);
    if (bonusTimerRef.current) clearTimeout(bonusTimerRef.current);
    bonusTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setBonusFlash(false);
    }, 1250);

    // Pronounce completed word BEFORE advancing to next word
    await speakWordAndWait(currentWordObj.word, lang, {
      rate: 0.95,
      timeoutMs: 1800,
      postDelayMs: 180,
    });

    if (!mountedRef.current) return;
    advanceAfterWord({
      wordId: currentWordObj.id,
      word: currentWordObj.word,
      meaning: currentWordObj.meaning || '',
      hintsUsed: hintIndices.length,
      wrongAttempts: 0,
      gaveUp: false,
      timedOut: false,
      correct: true,
    });
  }, [currentWordObj, lang, hintIndices.length, advanceAfterWord]);

  const handleTypedChange = (nextVal) => {
    if (status !== 'playing' || !currentWordObj) return;
    setTypedValue(nextVal);
    const nextState = getSlotCharCells(targetWord, nextVal, hintSet);
    if (nextState.isAllCorrect) {
      handleWordSolved();
    }
  };

  const handleHint = useCallback(() => {
    if (status !== 'playing' || !currentWordObj || !canHint) return;
    const nextIdx = pickNextHintIndex(targetWord, fillableIndices, hintSet);
    if (nextIdx === -1) return;

    // Re-align already-typed letters so they don't shift when a hint locks into place
    const prevChars = Array.from(typedValue);
    const byIdx = new Map();
    let cursor = 0;
    for (const idx of fillableIndices) {
      if (hintSet.has(idx)) continue;
      byIdx.set(idx, prevChars[cursor++] || '');
    }
    const nextTypedChars = [];
    for (const idx of fillableIndices) {
      if (hintSet.has(idx) || idx === nextIdx) continue;
      const ch = byIdx.get(idx) || '';
      if (ch) nextTypedChars.push(ch);
    }
    const nextTyped = nextTypedChars.join('');

    setHintIndices((prev) => [...prev, nextIdx]);
    setTypedValue(nextTyped);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [status, currentWordObj, canHint, targetWord, fillableIndices, hintSet, typedValue]);

  const handleSkip = useCallback(() => {
    if (status !== 'playing' || !currentWordObj || advancingRef.current) return;
    advancingRef.current = true;
    advanceAfterWord({
      wordId: currentWordObj.id,
      word: currentWordObj.word,
      meaning: currentWordObj.meaning || '',
      hintsUsed: hintIndices.length,
      wrongAttempts: 0,
      gaveUp: true,
      timedOut: false,
      correct: false,
    });
  }, [status, currentWordObj, hintIndices.length, advanceAfterWord]);

  // Keyboard shortcuts inside modal
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        stopSpeaking();
        onClose?.();
        return;
      }
      if (status !== 'playing') return;
      if ((e.code === 'KeyH' || e.key.toLowerCase() === 'h') && e.altKey && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        handleHint();
      } else if ((e.code === 'KeyP' || e.key.toLowerCase() === 'p') && e.altKey && !e.metaKey && !e.ctrlKey) {
        if (targetWord) {
          e.preventDefault();
          speakWord(targetWord, lang, { rate: 0.9 });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, status, handleHint, targetWord, lang, onClose]);

  const handleSave = async ({ continueNext = false } = {}) => {
    if (saving) return;
    setSaving(true);
    setSavingAction(continueNext ? 'next' : 'close');
    try {
      const payload = results.map((r) => ({
        wordId: r.wordId,
        word: r.word,
        quality: ratingsById[r.wordId] || RATING.GOOD,
        hintsUsed: r.hintsUsed || 0,
        wrongAttempts: r.wrongAttempts || 0,
        gaveUp: Boolean(r.gaveUp),
      }));
      await onSaveResults?.(payload);
      if (continueNext && remainingWords.length > 0) {
        const nextReviewed = new Set(sessionReviewedIds);
        for (const r of payload) {
          if (r.wordId) nextReviewed.add(r.wordId);
        }
        setSessionReviewedIds(nextReviewed);
        startRound(remainingWords);
      } else {
        onClose?.();
      }
    } finally {
      setSaving(false);
      setSavingAction(null);
    }
  };

  if (!open) return null;

  const correctCount = results.filter((r) => r.correct).length;
  const isLowTime = secondsLeft <= 10;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/55 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={t.title}
    >
      <div className="relative w-full max-w-xl rounded-2xl border border-stone-200 bg-[#FAF8F4] shadow-2xl dark:border-stone-700 dark:bg-stone-900">
        {/* Top bar */}
        <div className="flex items-center justify-between gap-3 border-b border-stone-200 px-5 py-3.5 dark:border-stone-700">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-amber-500/15 text-amber-700 dark:bg-amber-400/20 dark:text-amber-300">
              <Zap className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <h2 className="nw-headword text-base font-bold text-stone-900 dark:text-stone-100">
                {t.title}
              </h2>
              {status !== 'summary' && drillWords.length > 0 && (
                <p className="text-[11px] font-medium text-stone-500 dark:text-stone-400">
                  {t.progress(currentIdx + 1, drillWords.length)}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            {status !== 'summary' && (
              <div className="relative flex items-center gap-1.5">
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-mono text-xs font-bold ring-1 ring-inset transition-colors ${
                    isLowTime
                      ? 'bg-rose-50 text-rose-700 ring-rose-300 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-700'
                      : 'bg-white text-stone-800 ring-stone-200 dark:bg-stone-800 dark:text-stone-100 dark:ring-stone-700'
                  }`}
                >
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                  {secondsLeft}s
                </span>

                <AnimatePresence>
                  {bonusFlash && (
                    <m.span
                      key="bonus-pop"
                      initial={{ opacity: 0, y: 6, scale: 0.85 }}
                      animate={{ opacity: 1, y: -2, scale: 1 }}
                      exit={{ opacity: 0, y: -12 }}
                      transition={{ duration: 0.25 }}
                      className="rounded-full bg-emerald-600 px-2 py-0.5 font-mono text-[11px] font-bold text-white shadow-sm"
                    >
                      +{BONUS_SECONDS}s
                    </m.span>
                  )}
                </AnimatePresence>
              </div>
            )}

            <button
              type="button"
              onClick={() => {
                stopSpeaking();
                onClose?.();
              }}
              aria-label={t.closeAria}
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-stone-500 hover:bg-stone-200/70 hover:text-stone-800 dark:text-stone-400 dark:hover:bg-stone-800 dark:hover:text-stone-100"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Body */}
        {drillWords.length === 0 ? (
          <div className="p-8 text-center text-sm text-stone-600 dark:text-stone-300">
            {t.emptyWords}
          </div>
        ) : status !== 'summary' && currentWordObj ? (
          <div className="space-y-5 p-6">
            {/* Meaning & TTS */}
            <div className="space-y-2.5 text-center">
              <div className="inline-flex flex-wrap items-center justify-center gap-2">
                <PartOfSpeechBadge
                  partOfSpeech={currentWordObj.partOfSpeech}
                  uiLang={uiLang}
                  size="sm"
                />
                <h3 className="text-xl font-bold text-stone-900 dark:text-stone-100">
                  {currentWordObj.meaning || '—'}
                </h3>
                {speechAvailable && (
                  <button
                    type="button"
                    onClick={() => speakWord(currentWordObj.word, lang, { rate: 0.7 })}
                    className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border border-stone-200 bg-white px-2 font-mono text-[11px] font-bold text-blue-700 hover:bg-blue-50 dark:border-stone-700 dark:bg-stone-800 dark:text-blue-400"
                    title="0.7× TTS"
                  >
                    <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                    0.7×
                  </button>
                )}
              </div>

              {currentWordObj.context && (
                <p className="mx-auto max-w-md rounded-xl bg-white/80 px-3.5 py-2 text-sm leading-relaxed text-stone-600 ring-1 ring-stone-200/80 dark:bg-stone-800/70 dark:text-stone-300 dark:ring-stone-700">
                  <MaskedContext context={currentWordObj.context} word={currentWordObj.word} />
                </p>
              )}

              <p className="text-xs font-medium text-stone-500 dark:text-stone-400">
                {t.instruction(fillableIndices.length)}
              </p>
            </div>

            {/* Inline char-by-char underscore slots */}
            <div className="flex justify-center">
              <InlineUnderscoreBlank
                ref={inputRef}
                targetWord={targetWord}
                typedValue={typedValue}
                revealedSet={hintSet}
                isActive={status === 'playing'}
                isSolved={status === 'solved'}
                size="lg"
                ariaLabel={t.inputAria(currentWordObj.meaning || targetWord)}
                onChange={handleTypedChange}
              />
            </div>

            {/* Live feedback strip */}
            <div className="min-h-[28px] text-center text-xs font-semibold">
              {status === 'solved' ? (
                <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  {t.solvedFeedback(BONUS_SECONDS)}
                </span>
              ) : cellState.wrongCount > 0 ? (
                <span className="inline-flex items-center gap-1.5 text-rose-700 dark:text-rose-300">
                  <AlertCircle className="h-4 w-4" aria-hidden="true" />
                  {t.wrongCharsWarning(cellState.wrongCount)}
                </span>
              ) : (
                <span className="font-medium text-stone-500 dark:text-stone-400">
                  {canHint
                    ? t.hintRemaining(hintsLeft, minHiddenChars)
                    : t.hintLocked(minHiddenChars)}
                </span>
              )}
            </div>

            {/* Tier 2 clues when hints locked */}
            {!canHint && status === 'playing' && (
              <div className="flex flex-wrap items-center justify-center gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs dark:border-amber-800 dark:bg-amber-950/30">
                {!showTier2Ipa ? (
                  <button
                    type="button"
                    onClick={() => setShowTier2Ipa(true)}
                    className="cursor-pointer rounded-full border border-stone-200 bg-white px-2.5 py-0.5 font-semibold text-stone-700 hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
                  >
                    IPA
                  </button>
                ) : (
                  <PhoneticBadge
                    word={currentWordObj.word}
                    phonetic={currentWordObj.phonetic}
                    lang={lang}
                    uiLang={uiLang}
                    size="sm"
                  />
                )}
              </div>
            )}

            {/* Controls */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-stone-200 pt-4 dark:border-stone-700">
              <button
                type="button"
                disabled={!canHint || status !== 'playing'}
                onClick={handleHint}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
              >
                <Lightbulb className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t.hintBtn}</span>
                <kbd className="rounded bg-white/80 px-1 py-0.5 font-mono text-[10px] dark:bg-stone-800">
                  Alt+H
                </kbd>
              </button>

              <button
                type="button"
                disabled={status !== 'playing'}
                onClick={handleSkip}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3.5 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50 disabled:opacity-50 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
              >
                <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
                {t.skipBtn}
              </button>
            </div>
          </div>
        ) : (
          /* Summary View */
          <div className="space-y-4 p-6">
            <div className="grid grid-cols-3 gap-2.5 text-center">
              <div className="rounded-xl border border-stone-200 bg-white p-3 dark:border-stone-700 dark:bg-stone-800">
                <p className="text-[11px] font-medium text-stone-500 dark:text-stone-400">
                  {t.scoreLabel}
                </p>
                <p className="mt-0.5 font-mono text-lg font-bold text-stone-900 dark:text-stone-100">
                  {correctCount}/{drillWords.length}
                </p>
              </div>
              <div className="rounded-xl border border-stone-200 bg-white p-3 dark:border-stone-700 dark:bg-stone-800">
                <p className="text-[11px] font-medium text-stone-500 dark:text-stone-400">
                  {t.bonusLabel}
                </p>
                <p className="mt-0.5 font-mono text-lg font-bold text-emerald-700 dark:text-emerald-400">
                  +{bonusEarned}s
                </p>
              </div>
              <div className="rounded-xl border border-stone-200 bg-white p-3 dark:border-stone-700 dark:bg-stone-800">
                <p className="text-[11px] font-medium text-stone-500 dark:text-stone-400">
                  {t.timeLeftLabel}
                </p>
                <p
                  className={`mt-0.5 font-mono text-lg font-bold ${
                    timedOut
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-blue-700 dark:text-blue-400'
                  }`}
                >
                  {timedOut ? t.timeUpShort : `${secondsLeft}s`}
                </p>
              </div>
            </div>

            <ul className="max-h-64 divide-y divide-stone-100 overflow-y-auto rounded-xl border border-stone-200 bg-white px-4 dark:divide-stone-800 dark:border-stone-700 dark:bg-stone-800/80">
              {results.map((r) => {
                const selectedQ = ratingsById[r.wordId] || RATING.GOOD;
                return (
                  <li
                    key={r.wordId}
                    className="flex flex-wrap items-center justify-between gap-2 py-2.5"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="nw-headword text-sm font-bold text-stone-900 dark:text-stone-100">
                          {r.word}
                        </span>
                        {r.correct ? (
                          <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                            {t.correctTag}
                          </span>
                        ) : (
                          <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                            {r.timedOut ? t.timeUpShort : t.skippedTag}
                          </span>
                        )}
                        {r.hintsUsed > 0 && (
                          <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                            {t.hintsTag(r.hintsUsed)}
                          </span>
                        )}
                      </div>
                      {r.meaning && (
                        <p className="text-[11px] text-stone-500 dark:text-stone-400">
                          {r.meaning}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-1">
                      {REVIEW_OPTIONS.map((opt) => {
                        const active = selectedQ === opt.quality;
                        return (
                          <button
                            key={opt.key}
                            type="button"
                            onClick={() =>
                              setRatingsById((prev) => ({
                                ...prev,
                                [r.wordId]: opt.quality,
                              }))
                            }
                            className={`cursor-pointer rounded-md border px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                              active
                                ? opt.key === 'again'
                                  ? 'border-rose-300 bg-rose-100 text-rose-900 dark:border-rose-700 dark:bg-rose-950 dark:text-rose-200'
                                  : opt.key === 'hard'
                                    ? 'border-amber-300 bg-amber-100 text-amber-950 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200'
                                    : opt.key === 'good'
                                      ? 'border-blue-300 bg-blue-100 text-blue-950 dark:border-blue-700 dark:bg-blue-950 dark:text-blue-200'
                                      : 'border-emerald-300 bg-emerald-100 text-emerald-950 dark:border-emerald-700 dark:bg-emerald-950 dark:text-emerald-200'
                                : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50 dark:border-stone-600 dark:bg-stone-900 dark:text-stone-300'
                            }`}
                          >
                            {uiLang === 'en' ? opt.label : opt.viLabel}
                          </button>
                        );
                      })}
                    </div>
                  </li>
                );
              })}
            </ul>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={saving}
                onClick={onClose}
                className="cursor-pointer rounded-xl border border-stone-200 bg-white px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50 disabled:opacity-50 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
              >
                {t.closeBtn}
              </button>
              {remainingWords.length > 0 ? (
                <>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleSave({ continueNext: false })}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-4 py-2 text-xs font-semibold text-blue-800 hover:bg-blue-100 disabled:opacity-50 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-200"
                  >
                    {saving && savingAction === 'close' && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    )}
                    <span>
                      {saving && savingAction === 'close' ? t.saving : t.saveAndCloseBtn}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleSave({ continueNext: true })}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-blue-800 disabled:opacity-50"
                  >
                    {saving && savingAction === 'next' && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    )}
                    <span>
                      {saving && savingAction === 'next'
                        ? t.saving
                        : t.saveAndNextBtn(nextBatchSize)}
                    </span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleSave({ continueNext: false })}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-blue-800 disabled:opacity-50"
                >
                  {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                  <span>{saving ? t.saving : t.saveBtn}</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
