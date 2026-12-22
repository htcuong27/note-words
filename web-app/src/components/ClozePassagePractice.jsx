import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  Check,
  CheckCircle2,
  Eye,
  Lightbulb,
  Loader2,
  RefreshCw,
  Sparkles,
  Volume2,
} from 'lucide-react';
import { generatePassage, getAiConfig } from '../utils/aiClient';
import {
  buildZeroCostPassage,
  computePassageWordRating,
  matchWordInflectionRegex,
  splitPassageSegmentsIntoParagraphs,
  validateAiPassage,
} from '../utils/clozePassage';
import { getTranslations } from '../utils/i18n';
import { REVIEW_OPTIONS, RATING } from '../utils/sm2';
import { isSpeechSupported, speakWord, speakWordAndWait, stopSpeaking } from '../utils/speech';
import { fetchSynonyms } from '../utils/synonyms';
import {
  canRevealLetterHint,
  getFillableIndices,
  getMinHiddenChars,
  getRemainingHiddenCount,
  pickNextHintIndex,
} from '../utils/wordFill';
import InlineUnderscoreBlank, {
  composeSlotAnswer,
  getSlotCharCells,
} from './wordFill/InlineUnderscoreBlank';
import PartOfSpeechBadge from './PartOfSpeechBadge';
import PhoneticBadge from './PhoneticBadge';

function checkSlotMatch(userInput, targetWord, surfaceForm) {
  const normalized = String(userInput || '').trim().toLowerCase();
  if (!normalized) return false;
  if (surfaceForm && normalized === String(surfaceForm).trim().toLowerCase()) {
    return true;
  }
  if (normalized === String(targetWord || '').trim().toLowerCase()) {
    return true;
  }
  const regex = matchWordInflectionRegex(targetWord);
  return Boolean(
    regex &&
      regex.test(normalized) &&
      normalized.length <= String(targetWord).length + 5
  );
}

/**
 * Re-align user's typed characters after a new hint index is revealed
 * so already-typed letters remain anchored to their original slots.
 */
function realignTypedAfterHint(targetWord, prevTyped, prevHintSet, nextHintIdx) {
  const fillable = getFillableIndices(targetWord);
  const prevTypedChars = Array.from(String(prevTyped || ''));
  const byCharIdx = new Map();
  let cursor = 0;
  for (const idx of fillable) {
    if (prevHintSet.has(idx)) continue;
    byCharIdx.set(idx, prevTypedChars[cursor++] || '');
  }
  const nextChars = [];
  for (const idx of fillable) {
    if (prevHintSet.has(idx) || idx === nextHintIdx) continue;
    const ch = byCharIdx.get(idx) || '';
    if (ch) nextChars.push(ch);
  }
  return nextChars.join('');
}

export default function ClozePassagePractice({
  words = [],
  lang = 'English',
  uiLang = 'vi',
  onSaveResults,
  onBack,
}) {
  const t = getTranslations(uiLang).passage;
  const speechAvailable = isSpeechSupported();

  const [loading, setLoading] = useState(true);
  const [passage, setPassage] = useState(null);
  const [isAi, setIsAi] = useState(false);
  const [activeSlotIdx, setActiveSlotIdx] = useState(0);
  const [typedBySlot, setTypedBySlot] = useState({}); // { [slotIndex]: string } editable chars only
  const [hintedBySlot, setHintedBySlot] = useState({}); // { [slotIndex]: number[] }
  const [wrongBySlot, setWrongBySlot] = useState({}); // { [slotIndex]: number }
  const [solvedBySlot, setSolvedBySlot] = useState({}); // { [slotIndex]: boolean }
  const [gaveUpBySlot, setGaveUpBySlot] = useState({}); // { [slotIndex]: boolean }
  const [showWordBank, setShowWordBank] = useState(false);
  const [showSummary, setShowSummary] = useState(false);
  const [ratingsByWordId, setRatingsByWordId] = useState({});
  const [saving, setSaving] = useState(false);
  const [synonymCache, setSynonymCache] = useState({}); // { [word]: string[] }
  const [showIpaForSlot, setShowIpaForSlot] = useState({});
  const [checkErrorSlotNums, setCheckErrorSlotNums] = useState([]);

  const slotInputRefs = useRef({});
  const passageSeedRef = useRef(0);
  const pronouncedSlotsRef = useRef(new Set());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopSpeaking();
    };
  }, []);

  const slots = useMemo(() => passage?.slots || [], [passage]);
  const paragraphs = useMemo(
    () => splitPassageSegmentsIntoParagraphs(passage?.segments || []),
    [passage]
  );
  const activeSlot = slots[activeSlotIdx] || null;

  const getSlotTarget = useCallback(
    (slot) => slot?.surfaceForm || slot?.word || '',
    []
  );

  const loadPassage = useCallback(
    async (forceRegenerate = false) => {
      if (!Array.isArray(words) || words.length === 0) {
        setPassage(null);
        setLoading(false);
        return;
      }

      setLoading(true);
      setTypedBySlot({});
      setHintedBySlot({});
      setWrongBySlot({});
      setSolvedBySlot({});
      setGaveUpBySlot({});
      setShowSummary(false);
      setRatingsByWordId({});
      setShowIpaForSlot({});
      setCheckErrorSlotNums([]);
      setActiveSlotIdx(0);
      pronouncedSlotsRef.current = new Set();

      const aiCfg = getAiConfig();
      const targetPayload = words.map((w) => ({
        id: w.id,
        word: w.word,
        meaning: w.meaning || '',
        partOfSpeech: w.partOfSpeech || '',
        context: w.context || '',
      }));

      let built = null;
      let usedAi = false;

      if (aiCfg?.mode !== 'off') {
        try {
          const res = await generatePassage({
            words: targetPayload,
            level: aiCfg?.cefrLevel || 'B2',
            topic: forceRegenerate
              ? `${aiCfg?.topic || ''} ${passageSeedRef.current}`
              : aiCfg?.topic,
            uiLang,
          });
          if (res && res.ok !== false) {
            const candidate = res.data || res;
            const validation = validateAiPassage(candidate, words);
            if (validation?.valid && validation.passage) {
              built = validation.passage;
              usedAi = true;
            }
          }
        } catch {
          // Fallback to zero-cost stitched passage
        }
      }

      if (!built) {
        built = buildZeroCostPassage(words);
        usedAi = false;
      }

      if (!mountedRef.current) return;
      setPassage(built);
      setIsAi(usedAi);
      setLoading(false);

      requestAnimationFrame(() => {
        slotInputRefs.current[0]?.focus();
      });
    },
    [words, uiLang]
  );

  useEffect(() => {
    loadPassage(false);
  }, [loadPassage]);

  // Fetch synonym hint lazily for active slot
  useEffect(() => {
    const w = activeSlot?.word;
    if (!w || synonymCache[w] !== undefined) return;
    let cancelled = false;
    fetchSynonyms(w)
      .then((res) => {
        if (cancelled) return;
        const list = Array.isArray(res?.synonyms) ? res.synonyms.slice(0, 3) : [];
        setSynonymCache((prev) => ({ ...prev, [w]: list }));
      })
      .catch(() => {
        if (!cancelled) setSynonymCache((prev) => ({ ...prev, [w]: [] }));
      });
    return () => {
      cancelled = true;
    };
  }, [activeSlot?.word, synonymCache]);

  const wordBank = useMemo(() => {
    if (!slots.length) return [];
    return slots
      .map((s) => s.surfaceForm || s.word)
      .sort((a, b) => a.localeCompare(b));
  }, [slots]);

  const focusSlot = useCallback(
    (nextIdx) => {
      if (nextIdx < 0 || nextIdx >= slots.length) return;
      setActiveSlotIdx(nextIdx);
      requestAnimationFrame(() => {
        slotInputRefs.current[nextIdx]?.focus();
      });
    },
    [slots.length]
  );

  const findNextUnsolvedSlot = useCallback(
    (fromIdx, nextSolvedMap = solvedBySlot, nextGaveUpMap = gaveUpBySlot) => {
      for (let i = fromIdx + 1; i < slots.length; i += 1) {
        if (!nextSolvedMap[i] && !nextGaveUpMap[i]) return i;
      }
      for (let i = 0; i < fromIdx; i += 1) {
        if (!nextSolvedMap[i] && !nextGaveUpMap[i]) return i;
      }
      return -1;
    },
    [slots.length, solvedBySlot, gaveUpBySlot]
  );

  const completeSolvedSlot = useCallback(
    async (slotIndex, nextSolvedMap) => {
      const slot = slots[slotIndex];
      if (!slot || pronouncedSlotsRef.current.has(slotIndex)) return;
      pronouncedSlotsRef.current.add(slotIndex);

      const spokenText = slot.surfaceForm || slot.word || '';
      await speakWordAndWait(spokenText, lang, {
        rate: 0.95,
        timeoutMs: 1800,
        postDelayMs: 180,
      });

      if (!mountedRef.current || showSummary) return;
      const nextIdx = findNextUnsolvedSlot(slotIndex, nextSolvedMap);
      if (nextIdx !== -1) {
        focusSlot(nextIdx);
      }
    },
    [slots, lang, showSummary, findNextUnsolvedSlot, focusSlot]
  );

  const handleSlotChange = useCallback(
    (slotIndex, nextTyped) => {
      const slot = slots[slotIndex];
      if (!slot || showSummary || gaveUpBySlot[slotIndex] || solvedBySlot[slotIndex]) {
        return;
      }

      setTypedBySlot((prev) => ({ ...prev, [slotIndex]: nextTyped }));
      setCheckErrorSlotNums((prev) => prev.filter((n) => n !== slotIndex + 1));

      const targetStr = getSlotTarget(slot);
      const hintSet = new Set(hintedBySlot[slotIndex] || []);
      const cellState = getSlotCharCells(targetStr, nextTyped, hintSet);
      const fullAnswer = composeSlotAnswer(targetStr, nextTyped, hintSet);

      if (
        cellState.isAllCorrect ||
        (cellState.isComplete && checkSlotMatch(fullAnswer, slot.word, slot.surfaceForm))
      ) {
        const nextSolvedMap = { ...solvedBySlot, [slotIndex]: true };
        setSolvedBySlot(nextSolvedMap);
        completeSolvedSlot(slotIndex, nextSolvedMap);
      }
    },
    [
      slots,
      showSummary,
      gaveUpBySlot,
      solvedBySlot,
      getSlotTarget,
      hintedBySlot,
      completeSolvedSlot,
    ]
  );

  const activeWord = getSlotTarget(activeSlot);
  const activeFillable = useMemo(() => getFillableIndices(activeWord), [activeWord]);
  const activeHintSet = useMemo(
    () => new Set(hintedBySlot[activeSlotIdx] || []),
    [hintedBySlot, activeSlotIdx]
  );
  const activeMinHidden = getMinHiddenChars(activeFillable.length);
  const activeRemainingHidden = getRemainingHiddenCount(activeWord, activeHintSet);
  const activeCanHint = canRevealLetterHint(activeWord, activeHintSet);
  const activeHintsLeft = Math.max(0, activeRemainingHidden - activeMinHidden);

  const activeCellState = useMemo(
    () => getSlotCharCells(activeWord, typedBySlot[activeSlotIdx] || '', activeHintSet),
    [activeWord, typedBySlot, activeSlotIdx, activeHintSet]
  );

  const handleHintSlot = useCallback(
    (slotIndex) => {
      const slot = slots[slotIndex];
      if (!slot || showSummary || gaveUpBySlot[slotIndex] || solvedBySlot[slotIndex]) return;
      const targetStr = getSlotTarget(slot);
      const fillable = getFillableIndices(targetStr);
      const currentSet = new Set(hintedBySlot[slotIndex] || []);
      const nextIdx = pickNextHintIndex(targetStr, fillable, currentSet);
      if (nextIdx === -1) return;

      const nextTyped = realignTypedAfterHint(
        targetStr,
        typedBySlot[slotIndex] || '',
        currentSet,
        nextIdx
      );

      setHintedBySlot((prev) => ({
        ...prev,
        [slotIndex]: [...(prev[slotIndex] || []), nextIdx],
      }));
      setTypedBySlot((prev) => ({ ...prev, [slotIndex]: nextTyped }));
      requestAnimationFrame(() => slotInputRefs.current[slotIndex]?.focus());
    },
    [slots, showSummary, gaveUpBySlot, solvedBySlot, getSlotTarget, hintedBySlot, typedBySlot]
  );

  // Alt+H reveals a letter hint, Alt+P pronounces active slot word
  useEffect(() => {
    if (showSummary || loading || !slots.length) return;
    const onKeyDown = (e) => {
      if ((e.code === 'KeyH' || e.key.toLowerCase() === 'h') && e.altKey && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        handleHintSlot(activeSlotIdx);
      } else if ((e.code === 'KeyP' || e.key.toLowerCase() === 'p') && e.altKey && !e.metaKey && !e.ctrlKey) {
        const w = slots[activeSlotIdx]?.word;
        if (w) {
          e.preventDefault();
          speakWord(w, lang, { rate: 0.9 });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showSummary, loading, slots, activeSlotIdx, handleHintSlot, lang]);

  const handleGiveUpSlot = (slotIndex) => {
    const slot = slots[slotIndex];
    if (!slot) return;
    setGaveUpBySlot((prev) => ({ ...prev, [slotIndex]: true }));
    setCheckErrorSlotNums((prev) => prev.filter((n) => n !== slotIndex + 1));
    const targetStr = getSlotTarget(slot);
    if (targetStr) {
      speakWord(targetStr, lang, { rate: 0.95 });
    }
    const nextIdx = findNextUnsolvedSlot(slotIndex, solvedBySlot, {
      ...gaveUpBySlot,
      [slotIndex]: true,
    });
    if (nextIdx !== -1) {
      focusSlot(nextIdx);
    }
  };

  const handleCheckAll = () => {
    const nextWrong = { ...wrongBySlot };
    const nextSolved = { ...solvedBySlot };
    const nextRatings = {};
    const badSlotNums = [];
    let firstBadIdx = -1;

    slots.forEach((slot, idx) => {
      const targetStr = getSlotTarget(slot);
      const hintSet = new Set(hintedBySlot[idx] || []);
      const typedVal = typedBySlot[idx] || '';
      const fullAnswer = composeSlotAnswer(targetStr, typedVal, hintSet);
      const cellState = getSlotCharCells(targetStr, typedVal, hintSet);
      const gaveUp = Boolean(gaveUpBySlot[idx]);
      const ok =
        gaveUp ||
        Boolean(solvedBySlot[idx]) ||
        cellState.isAllCorrect ||
        (cellState.isComplete && checkSlotMatch(fullAnswer, slot.word, slot.surfaceForm));

      if (ok && !gaveUp) {
        nextSolved[idx] = true;
      } else if (!ok) {
        nextWrong[idx] = (nextWrong[idx] || 0) + 1;
        badSlotNums.push(idx + 1);
        if (firstBadIdx === -1) firstBadIdx = idx;
      }

      const hintsUsed = (hintedBySlot[idx] || []).length;
      const wrongAttempts = nextWrong[idx] || 0;
      let suggested = computePassageWordRating({
        wrongAttempts,
        hintsUsed,
        gaveUp,
      });

      if (showWordBank && suggested > RATING.HARD) {
        suggested = RATING.HARD;
      }

      const wordKey = slot.wordId || slot.id || slot.word;
      nextRatings[wordKey] = suggested;
    });

    setWrongBySlot(nextWrong);
    setSolvedBySlot(nextSolved);
    setCheckErrorSlotNums(badSlotNums);

    if (badSlotNums.length > 0) {
      focusSlot(firstBadIdx);
      return;
    }

    setRatingsByWordId(nextRatings);
    setShowSummary(true);
  };

  const handleSlotKeyDown = (e, slotIndex) => {
    if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      const nextIdx = findNextUnsolvedSlot(slotIndex);
      if (nextIdx !== -1 && nextIdx !== slotIndex) {
        focusSlot(nextIdx);
      } else {
        handleCheckAll();
      }
    }
  };

  const handleSaveAndContinue = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const results = slots.map((slot, idx) => {
        const wordKey = slot.wordId || slot.id || slot.word;
        return {
          wordId: slot.wordId || slot.id,
          word: slot.word,
          quality: ratingsByWordId[wordKey] || RATING.GOOD,
          hintsUsed: (hintedBySlot[idx] || []).length,
          wrongAttempts: wrongBySlot[idx] || 0,
          gaveUp: Boolean(gaveUpBySlot[idx]),
        };
      });
      await onSaveResults?.(results);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div
        role="status"
        className="flex min-h-[300px] flex-col items-center justify-center rounded-2xl border border-stone-200 bg-white p-8 text-stone-600 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-300"
      >
        <Loader2 className="h-7 w-7 animate-spin text-blue-700 dark:text-blue-400" aria-hidden="true" />
        <p className="mt-3 text-sm font-medium">{t.loading}</p>
      </div>
    );
  }

  if (!passage || slots.length === 0) {
    return (
      <div className="rounded-2xl border border-stone-200 bg-white p-8 text-center dark:border-stone-700 dark:bg-stone-900">
        <p className="text-sm text-stone-600 dark:text-stone-300">{t.emptyWords}</p>
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50 dark:border-stone-600 dark:bg-stone-800 dark:text-stone-200 dark:hover:bg-stone-700"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            {t.backBtn}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="nw-headword text-xl font-bold text-stone-900 dark:text-stone-100">
            {t.title}
          </h2>
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${
              isAi
                ? 'bg-blue-50 text-blue-800 ring-blue-200 dark:bg-blue-950/60 dark:text-blue-200 dark:ring-blue-800'
                : 'bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-200 dark:ring-stone-700'
            }`}
          >
            {isAi ? (
              <Sparkles className="h-3 w-3" aria-hidden="true" />
            ) : (
              <BookOpen className="h-3 w-3" aria-hidden="true" />
            )}
            {isAi ? t.aiBadge : t.zeroCostBadge}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              passageSeedRef.current += 1;
              loadPassage(true);
            }}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200 dark:hover:bg-stone-700"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            {t.regenerateBtn}
          </button>
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200 dark:hover:bg-stone-700"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              {t.backBtn}
            </button>
          )}
        </div>
      </div>

      {/* Reading Passage Card */}
      <section className="rounded-2xl border border-stone-200 bg-[#FAF8F4] p-6 shadow-xs sm:p-8 dark:border-stone-700 dark:bg-stone-900">
        {!showSummary && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-xs text-stone-600 dark:text-stone-400">
            <span>{t.instruction}</span>
            <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-stone-700 dark:text-stone-300">
              <input
                type="checkbox"
                checked={showWordBank}
                onChange={(e) => setShowWordBank(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-stone-300 text-blue-700"
              />
              <span>{t.wordBankToggle}</span>
            </label>
          </div>
        )}

        {showWordBank && !showSummary && (
          <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 dark:border-amber-800 dark:bg-amber-950/30">
            <div className="flex flex-wrap gap-1.5">
              {wordBank.map((wb, i) => (
                <span
                  key={`${wb}-${i}`}
                  className="rounded-full border border-amber-200 bg-white px-2.5 py-0.5 font-mono text-xs font-semibold text-stone-800 dark:border-amber-700 dark:bg-stone-800 dark:text-stone-100"
                >
                  {wb}
                </span>
              ))}
            </div>
            <p className="mt-1.5 text-[11px] font-medium text-amber-900 dark:text-amber-300">
              {t.wordBankNote}
            </p>
          </div>
        )}

        {/* Paragraphs with inline underscore blank slots */}
        <div className="nw-headword space-y-4 text-lg leading-[2.3] text-stone-900 sm:text-xl dark:text-stone-100">
          {paragraphs.map((para, pIdx) => (
            <p
              key={`para-${pIdx}`}
              className="rounded-xl border border-stone-200/70 bg-white/60 px-4 py-3 dark:border-stone-800 dark:bg-stone-950/40"
            >
              {para.map((seg, i) => {
                if (seg.type !== 'blank') {
                  return <span key={`txt-${pIdx}-${i}`}>{seg.value}</span>;
                }
                const idx = seg.slotIndex;
                const slot = slots[idx];
                if (!slot) return null;

                const isActive = !showSummary && activeSlotIdx === idx;
                const gaveUp = Boolean(gaveUpBySlot[idx]);
                const isSolved = Boolean(solvedBySlot[idx]);
                const hintsCount = (hintedBySlot[idx] || []).length;
                const wrongCount = wrongBySlot[idx] || 0;
                const targetStr = getSlotTarget(slot);
                const hintSet = new Set(hintedBySlot[idx] || []);

                if (showSummary) {
                  const colorClass = gaveUp
                    ? 'bg-rose-50 text-rose-800 ring-rose-300 dark:bg-rose-950/50 dark:text-rose-200 dark:ring-rose-800'
                    : wrongCount > 0 || hintsCount > 0
                      ? 'bg-amber-50 text-amber-900 ring-amber-300 dark:bg-amber-950/50 dark:text-amber-200 dark:ring-amber-800'
                      : 'bg-emerald-50 text-emerald-900 ring-emerald-300 dark:bg-emerald-950/50 dark:text-emerald-200 dark:ring-emerald-800';
                  return (
                    <span
                      key={`slot-${idx}`}
                      className={`mx-1 inline-flex items-baseline gap-1 rounded-lg px-2 py-0.5 font-sans text-base font-bold ring-1 ring-inset ${colorClass}`}
                    >
                      <span>{targetStr}</span>
                      <sup className="text-[10px] opacity-70">{idx + 1}</sup>
                    </span>
                  );
                }

                return (
                  <InlineUnderscoreBlank
                    key={`slot-${idx}`}
                    ref={(el) => {
                      slotInputRefs.current[idx] = el;
                    }}
                    targetWord={targetStr}
                    typedValue={gaveUp ? '' : typedBySlot[idx] || ''}
                    revealedSet={
                      gaveUp
                        ? new Set(getFillableIndices(targetStr))
                        : hintSet
                    }
                    isActive={isActive}
                    isSolved={isSolved}
                    isGaveUp={gaveUp}
                    hasFailedCheck={checkErrorSlotNums.includes(idx + 1)}
                    slotNumber={idx + 1}
                    size="inline"
                    ariaLabel={t.slotLabel(idx + 1)}
                    onFocus={() => setActiveSlotIdx(idx)}
                    onChange={(val) => handleSlotChange(idx, val)}
                    onKeyDown={(e) => handleSlotKeyDown(e, idx)}
                  />
                );
              })}
            </p>
          ))}
        </div>

        {/* Exact error banner when Check Passage found wrong/incomplete blanks */}
        {!showSummary && checkErrorSlotNums.length > 0 && (
          <div
            role="alert"
            className="mt-4 flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200"
          >
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t.checkErrorBanner(checkErrorSlotNums.join(', '))}</span>
          </div>
        )}

        {/* Translation on summary */}
        {showSummary && passage.translation && (
          <div className="mt-5 rounded-xl border border-stone-200 bg-white p-4 dark:border-stone-700 dark:bg-stone-800">
            <p className="text-xs font-semibold tracking-wide text-stone-500 uppercase dark:text-stone-400">
              {t.translationTitle}
            </p>
            <p className="mt-1.5 text-sm leading-relaxed text-stone-700 dark:text-stone-200">
              {passage.translation}
            </p>
          </div>
        )}
      </section>

      {/* Active Slot Inspector */}
      {!showSummary && activeSlot && (
        <section className="space-y-3 rounded-2xl border border-blue-200 bg-white p-5 shadow-xs dark:border-blue-800 dark:bg-stone-900">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-blue-700 px-2.5 py-0.5 text-xs font-bold text-white">
                {t.slotLabel(activeSlotIdx + 1)}
              </span>
              <PartOfSpeechBadge
                partOfSpeech={activeSlot.partOfSpeech}
                uiLang={uiLang}
                size="sm"
              />
              <span className="text-sm font-bold text-stone-900 dark:text-stone-100">
                {activeSlot.meaning || '—'}
              </span>
              <span className="rounded-full bg-stone-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-stone-600 dark:bg-stone-800 dark:text-stone-300">
                {activeFillable.length} {uiLang === 'en' ? 'letters' : 'ký tự'}
              </span>
            </div>

            {speechAvailable && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => speakWord(activeSlot.word, lang, { rate: 0.95 })}
                  className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-stone-200 bg-[#FAF8F4] text-blue-700 hover:bg-blue-50 dark:border-stone-700 dark:bg-stone-800 dark:text-blue-400"
                  title="TTS (Alt+P)"
                >
                  <Volume2 className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => speakWord(activeSlot.word, lang, { rate: 0.7 })}
                  className="inline-flex h-7 cursor-pointer items-center rounded-full border border-stone-200 bg-[#FAF8F4] px-2 font-mono text-[11px] font-bold text-stone-700 hover:bg-blue-50 hover:text-blue-800 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300"
                >
                  0.7×
                </button>
              </div>
            )}
          </div>

          {/* Live per-character feedback / hint status */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#FAF8F4] px-3.5 py-2.5 text-xs dark:bg-stone-800">
            {solvedBySlot[activeSlotIdx] ? (
              <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                {t.slotSolved}
              </span>
            ) : activeCellState.wrongCount > 0 ? (
              <span className="inline-flex items-center gap-1.5 font-semibold text-rose-700 dark:text-rose-300">
                <AlertCircle className="h-4 w-4" aria-hidden="true" />
                {t.wrongCharsWarning(activeCellState.wrongCount)}
              </span>
            ) : (
              <span className="font-medium text-stone-600 dark:text-stone-300">
                {t.inlineTypingHint}
              </span>
            )}
            <span className="font-medium text-stone-600 dark:text-stone-400">
              {activeCanHint
                ? t.hintRemaining(activeHintsLeft, activeMinHidden)
                : t.hintLocked(activeMinHidden)}
            </span>
          </div>

          {/* Tier 2 non-letter clues when locked or toggled */}
          {(!activeCanHint || showIpaForSlot[activeSlotIdx]) && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-stone-700 dark:text-stone-300">
              <PhoneticBadge
                word={activeSlot.word}
                phonetic={activeSlot.phonetic}
                lang={lang}
                uiLang={uiLang}
                size="sm"
              />
              {Array.isArray(synonymCache[activeSlot.word]) &&
                synonymCache[activeSlot.word].length > 0 && (
                  <span className="rounded-full border border-stone-200 bg-stone-50 px-2.5 py-0.5 font-medium dark:border-stone-700 dark:bg-stone-800">
                    {t.tier2Synonym}: {synonymCache[activeSlot.word].join(', ')}
                  </span>
                )}
            </div>
          )}

          {/* Inspector Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={
                  !activeCanHint ||
                  Boolean(gaveUpBySlot[activeSlotIdx]) ||
                  Boolean(solvedBySlot[activeSlotIdx])
                }
                onClick={() => handleHintSlot(activeSlotIdx)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
              >
                <Lightbulb className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t.hintBtn}</span>
                <kbd className="rounded bg-white/80 px-1 py-0.5 font-mono text-[10px] dark:bg-stone-800">
                  Alt+H
                </kbd>
              </button>

              {!activeCanHint && (
                <button
                  type="button"
                  onClick={() =>
                    setShowIpaForSlot((prev) => ({
                      ...prev,
                      [activeSlotIdx]: true,
                    }))
                  }
                  className="inline-flex cursor-pointer items-center gap-1 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
                >
                  IPA
                </button>
              )}

              <button
                type="button"
                disabled={
                  Boolean(gaveUpBySlot[activeSlotIdx]) ||
                  Boolean(solvedBySlot[activeSlotIdx])
                }
                onClick={() => handleGiveUpSlot(activeSlotIdx)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-medium text-stone-600 hover:bg-stone-50 disabled:opacity-50 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300"
              >
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                {t.giveUpSlot}
              </button>
            </div>

            <button
              type="button"
              onClick={handleCheckAll}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-blue-800"
            >
              <Check className="h-4 w-4" aria-hidden="true" />
              {t.checkBtn}
            </button>
          </div>
        </section>
      )}

      {/* Summary Ratings */}
      {showSummary && (
        <section className="space-y-4 rounded-2xl border border-stone-200 bg-white p-5 shadow-xs dark:border-stone-700 dark:bg-stone-900">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            <h3 className="text-base font-bold text-stone-900 dark:text-stone-100">
              {t.ratingSectionTitle}
            </h3>
          </div>

          <ul className="divide-y divide-stone-100 dark:divide-stone-800">
            {slots.map((slot, idx) => {
              const wordKey = slot.wordId || slot.id || slot.word;
              const selectedQ = ratingsByWordId[wordKey] || RATING.GOOD;
              const hintsCount = (hintedBySlot[idx] || []).length;
              const wrongCount = wrongBySlot[idx] || 0;
              const gaveUp = Boolean(gaveUpBySlot[idx]);

              return (
                <li
                  key={`${wordKey}-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="nw-headword text-base font-bold text-stone-900 dark:text-stone-100">
                        {slot.word}
                      </span>
                      {slot.surfaceForm && slot.surfaceForm !== slot.word && (
                        <span className="text-xs text-stone-500 dark:text-stone-400">
                          ({t.surfaceNote(slot.surfaceForm)})
                        </span>
                      )}
                      {gaveUp ? (
                        <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                          {t.wordGaveUp}
                        </span>
                      ) : wrongCount === 0 && hintsCount === 0 ? (
                        <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                          {t.correctTag}
                        </span>
                      ) : (
                        <>
                          {hintsCount > 0 && (
                            <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                              {t.wordHintUsed(hintsCount)}
                            </span>
                          )}
                          {wrongCount > 0 && (
                            <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                              {t.wordWrongCount(wrongCount)}
                            </span>
                          )}
                        </>
                      )}
                    </div>
                    {slot.meaning && (
                      <p className="text-xs text-stone-600 dark:text-stone-400">{slot.meaning}</p>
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
                            setRatingsByWordId((prev) => ({
                              ...prev,
                              [wordKey]: opt.quality,
                            }))
                          }
                          className={`cursor-pointer rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${
                            active
                              ? opt.key === 'again'
                                ? 'border-rose-300 bg-rose-100 text-rose-900 dark:border-rose-700 dark:bg-rose-950 dark:text-rose-200'
                                : opt.key === 'hard'
                                  ? 'border-amber-300 bg-amber-100 text-amber-950 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200'
                                  : opt.key === 'good'
                                    ? 'border-blue-300 bg-blue-100 text-blue-950 dark:border-blue-700 dark:bg-blue-950 dark:text-blue-200'
                                    : 'border-emerald-300 bg-emerald-100 text-emerald-950 dark:border-emerald-700 dark:bg-emerald-950 dark:text-emerald-200'
                              : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300'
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

          <div className="flex justify-end pt-2">
            <button
              type="button"
              disabled={saving}
              onClick={handleSaveAndContinue}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-5 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-blue-800 disabled:opacity-50"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              <span>{saving ? t.saving : t.saveAndContinue}</span>
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
