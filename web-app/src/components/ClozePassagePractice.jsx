import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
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
  remainingCount = 0,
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
  const [savingAction, setSavingAction] = useState(null); // 'next' | 'done' | null
  const [synonymCache, setSynonymCache] = useState({}); // { [word]: string[] }
  const [showIpaForSlot, setShowIpaForSlot] = useState({});
  const [checkErrorSlotNums, setCheckErrorSlotNums] = useState([]);

  const slotInputRefs = useRef({});
  const paraRefs = useRef({});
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
        slotInputRefs.current[0]?.focus?.({ preventScroll: true });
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

  const wordBankEntries = useMemo(() => {
    if (!slots.length) return [];
    return slots
      .map((s, idx) => ({
        slotIndex: idx,
        text: s.surfaceForm || s.word,
      }))
      .sort((a, b) => a.text.localeCompare(b.text));
  }, [slots]);

  const completedSlotsCount = useMemo(() => {
    return slots.reduce((count, slot, idx) => {
      if (solvedBySlot[idx] || gaveUpBySlot[idx]) return count + 1;
      const targetStr = getSlotTarget(slot);
      const hintSet = new Set(hintedBySlot[idx] || []);
      const state = getSlotCharCells(targetStr, typedBySlot[idx] || '', hintSet);
      return state.isComplete ? count + 1 : count;
    }, 0);
  }, [slots, solvedBySlot, gaveUpBySlot, getSlotTarget, hintedBySlot, typedBySlot]);

  const activeParaIdx = useMemo(() => {
    return paragraphs.findIndex((para) =>
      para.some((s) => s.type === 'blank' && s.slotIndex === activeSlotIdx)
    );
  }, [paragraphs, activeSlotIdx]);

  const scrollParagraphForSlot = useCallback(
    (slotIdx) => {
      const pIdx = paragraphs.findIndex((para) =>
        para.some((s) => s.type === 'blank' && s.slotIndex === slotIdx)
      );
      if (pIdx === -1) return;
      const el = paraRefs.current[pIdx];
      if (!el?.scrollIntoView) return;
      const reduced =
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({
        block: 'center',
        behavior: reduced ? 'auto' : 'smooth',
      });
    },
    [paragraphs]
  );

  const focusSlot = useCallback(
    (nextIdx, { scroll = false } = {}) => {
      if (nextIdx < 0 || nextIdx >= slots.length) return;
      setActiveSlotIdx(nextIdx);
      const isNarrow =
        typeof window !== 'undefined' &&
        window.matchMedia?.('(max-width: 639px)').matches;
      const shouldScroll = scroll || isNarrow;

      const targetInput = slotInputRefs.current[nextIdx];
      if (targetInput && !targetInput.disabled) {
        targetInput.focus({ preventScroll: shouldScroll });
      } else {
        requestAnimationFrame(() => {
          const el = slotInputRefs.current[nextIdx];
          if (el && !el.disabled) {
            el.focus({ preventScroll: shouldScroll });
          }
        });
      }

      if (shouldScroll) {
        requestAnimationFrame(() => scrollParagraphForSlot(nextIdx));
      }
    },
    [slots.length, scrollParagraphForSlot]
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
        focusSlot(nextIdx, { scroll: true });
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

      // Refocus synchronously so iOS Safari keeps the virtual keyboard open
      const inputEl = slotInputRefs.current[slotIndex];
      if (inputEl && !inputEl.disabled) {
        inputEl.focus({ preventScroll: true });
      }
      requestAnimationFrame(() => {
        const el = slotInputRefs.current[slotIndex];
        if (el && !el.disabled) el.focus({ preventScroll: true });
      });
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
      focusSlot(nextIdx, { scroll: true });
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
      focusSlot(firstBadIdx, { scroll: true });
      return;
    }

    setRatingsByWordId(nextRatings);
    setShowSummary(true);
  };

  const handleSlotKeyDown = (e, slotIndex) => {
    if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      if (e.nativeEvent?.isComposing || e.keyCode === 229) {
        return;
      }
      const nextIdx = findNextUnsolvedSlot(slotIndex);
      if (nextIdx !== -1 && nextIdx !== slotIndex) {
        focusSlot(nextIdx, { scroll: true });
      } else {
        handleCheckAll();
      }
    }
  };

  const handleSaveAndContinue = async (stayInPassage = false) => {
    if (saving) return;
    setSaving(true);
    setSavingAction(stayInPassage ? 'next' : 'done');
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
      await onSaveResults?.(results, { stayInPassage });
    } finally {
      setSaving(false);
      setSavingAction(null);
    }
  };

  const handleSpeakActive = (rate) => {
    if (!activeSlot?.word) return;
    speakWord(activeSlot.word, lang, { rate });
    if (!solvedBySlot[activeSlotIdx] && !gaveUpBySlot[activeSlotIdx]) {
      slotInputRefs.current[activeSlotIdx]?.focus?.({ preventScroll: true });
    }
  };

  const renderActiveSlotPanel = ({ isMobile }) => {
    if (!activeSlot) return null;
    const isSolved = Boolean(solvedBySlot[activeSlotIdx]);
    const isGaveUp = Boolean(gaveUpBySlot[activeSlotIdx]);
    const slotLocked = isSolved || isGaveUp;
    const hasSynonyms =
      Array.isArray(synonymCache[activeSlot.word]) &&
      synonymCache[activeSlot.word].length > 0;
    const showTier2 = !activeCanHint || Boolean(showIpaForSlot[activeSlotIdx]);

    return (
      <div className={isMobile ? 'space-y-2.5 border-t border-stone-200/80 pt-3 dark:border-stone-700/80' : 'space-y-3'}>
        {/* Row 1: Meaning & Audio */}
        <div className="flex items-start justify-between gap-2.5">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="nw-tabular inline-flex h-5 items-center rounded-md bg-blue-700 px-1.5 text-[11px] font-bold text-white">
                ({activeSlotIdx + 1})
              </span>
              <PartOfSpeechBadge
                partOfSpeech={activeSlot.partOfSpeech}
                uiLang={uiLang}
                size="sm"
              />
              <span className="nw-tabular rounded-full bg-stone-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-stone-600 dark:bg-stone-800 dark:text-stone-300">
                {activeFillable.length} {uiLang === 'en' ? 'letters' : 'ký tự'}
              </span>
            </div>
            <p className="text-[15px] font-bold leading-snug text-stone-900 sm:text-base dark:text-stone-100">
              {activeSlot.meaning || '—'}
            </p>
          </div>

          {speechAvailable && (
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                aria-label={t.speakWordAria(activeSlot.word)}
                title="TTS (Alt+P)"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleSpeakActive(0.95)}
                className="inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-full border border-stone-200 bg-[#FAF8F4] text-blue-700 transition-colors hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 sm:h-9 sm:w-9 dark:border-stone-700 dark:bg-stone-800 dark:text-blue-400"
              >
                <Volume2 className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={t.speakSlowAria}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleSpeakActive(0.7)}
                className="nw-tabular inline-flex h-10 cursor-pointer items-center rounded-full border border-stone-200 bg-[#FAF8F4] px-2.5 font-mono text-[11px] font-bold text-stone-700 transition-colors hover:bg-blue-50 hover:text-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 sm:h-9 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300"
              >
                0.7×
              </button>
            </div>
          )}
        </div>

        {/* Row 2: Live status + Tier 2 clues */}
        <div
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl bg-[#FAF8F4] px-3 py-2 text-xs dark:bg-stone-800/80"
        >
          {isSolved ? (
            <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              {t.slotSolved}
            </span>
          ) : isGaveUp ? (
            <span className="inline-flex items-center gap-1.5 font-semibold text-rose-700 dark:text-rose-300">
              <Eye className="h-4 w-4 shrink-0" aria-hidden="true" />
              {t.wordGaveUp}
            </span>
          ) : activeCellState.wrongCount > 0 ? (
            <span className="inline-flex items-center gap-1.5 font-semibold text-rose-700 dark:text-rose-300">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              {t.wrongCharsWarning(activeCellState.wrongCount)}
            </span>
          ) : !isMobile ? (
            <span className="font-medium text-stone-600 dark:text-stone-300">
              {t.inlineTypingHint}
            </span>
          ) : (
            <span className="font-medium text-stone-600 dark:text-stone-300">
              {activeCanHint
                ? t.hintRemaining(activeHintsLeft, activeMinHidden)
                : t.hintLocked(activeMinHidden)}
            </span>
          )}

          {!isMobile && (
            <span className="font-medium text-stone-600 dark:text-stone-400">
              {activeCanHint
                ? t.hintRemaining(activeHintsLeft, activeMinHidden)
                : t.hintLocked(activeMinHidden)}
            </span>
          )}
        </div>

        {showTier2 && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-stone-700 dark:text-stone-300">
            <PhoneticBadge
              word={activeSlot.word}
              phonetic={activeSlot.phonetic}
              lang={lang}
              uiLang={uiLang}
              size="sm"
            />
            {hasSynonyms && (
              <span className="rounded-full border border-stone-200 bg-stone-50 px-2.5 py-0.5 font-medium dark:border-stone-700 dark:bg-stone-800">
                {t.tier2Synonym}: {synonymCache[activeSlot.word].join(', ')}
              </span>
            )}
          </div>
        )}

        {/* Row 3: Actions */}
        <div className="flex items-center justify-between gap-2 pt-0.5">
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              disabled={!activeCanHint || slotLocked}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handleHintSlot(activeSlotIdx)}
              className="inline-flex min-h-[42px] cursor-pointer items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 text-xs font-semibold text-amber-900 transition-colors hover:bg-amber-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-700 disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-[38px] dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
            >
              <Lightbulb className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{isMobile ? t.hintBtnShort : t.hintBtn}</span>
              {isMobile ? (
                activeCanHint && (
                  <span className="nw-tabular rounded-md bg-white/80 px-1.5 py-0.5 text-[10px] font-bold text-amber-900 dark:bg-stone-800 dark:text-amber-200">
                    {activeHintsLeft}
                  </span>
                )
              ) : (
                <kbd className="rounded bg-white/80 px-1 py-0.5 font-mono text-[10px] dark:bg-stone-800">
                  Alt+H
                </kbd>
              )}
            </button>

            {!activeCanHint && !showIpaForSlot[activeSlotIdx] && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() =>
                  setShowIpaForSlot((prev) => ({
                    ...prev,
                    [activeSlotIdx]: true,
                  }))
                }
                className="inline-flex min-h-[42px] cursor-pointer items-center gap-1 rounded-xl border border-stone-200 bg-white px-3 text-xs font-semibold text-stone-700 transition-colors hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 sm:min-h-[38px] dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
              >
                IPA
              </button>
            )}

            <button
              type="button"
              disabled={slotLocked}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handleGiveUpSlot(activeSlotIdx)}
              className="inline-flex min-h-[42px] cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 text-xs font-medium text-stone-700 transition-colors hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-[38px] dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300"
            >
              <Eye className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{isMobile ? t.giveUpSlotShort : t.giveUpSlot}</span>
            </button>
          </div>

          {isMobile ? (
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                disabled={slots.length <= 1}
                aria-label={t.prevSlotAria}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() =>
                  focusSlot((activeSlotIdx - 1 + slots.length) % slots.length, {
                    scroll: true,
                  })
                }
                className="inline-flex h-[42px] w-[42px] cursor-pointer items-center justify-center rounded-xl border border-stone-200 bg-white text-stone-700 transition-colors hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:cursor-not-allowed disabled:opacity-40 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                disabled={slots.length <= 1}
                aria-label={t.nextSlotAria}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() =>
                  focusSlot((activeSlotIdx + 1) % slots.length, {
                    scroll: true,
                  })
                }
                className="inline-flex h-[42px] w-[42px] cursor-pointer items-center justify-center rounded-xl border border-stone-200 bg-white text-stone-700 transition-colors hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:cursor-not-allowed disabled:opacity-40 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleCheckAll}
              className="inline-flex min-h-[38px] shrink-0 cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-5 text-xs font-semibold text-white transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
            >
              <Check className="h-4 w-4" aria-hidden="true" />
              {t.checkBtn}
            </button>
          )}
        </div>
      </div>
    );
  };

  if (loading) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="space-y-4"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="h-6 w-32 animate-pulse rounded-lg bg-stone-200/80 motion-reduce:animate-none dark:bg-stone-800" />
          <div className="flex gap-2">
            <div className="h-9 w-20 animate-pulse rounded-xl bg-stone-200/80 motion-reduce:animate-none dark:bg-stone-800" />
            <div className="h-9 w-20 animate-pulse rounded-xl bg-stone-200/80 motion-reduce:animate-none dark:bg-stone-800" />
          </div>
        </div>
        <div className="overflow-hidden rounded-2xl border border-stone-200 bg-white dark:border-stone-700 dark:bg-stone-900">
          <div className="flex items-center justify-between gap-2 border-b border-stone-200/80 bg-[#FAF8F4]/80 px-4 py-3 dark:border-stone-800 dark:bg-stone-950/40">
            <div className="flex gap-1.5">
              {[0, 1, 2, 3, 4].map((i) => (
                <div
                  key={i}
                  className="h-8 w-8 animate-pulse rounded-lg bg-stone-200/80 motion-reduce:animate-none dark:bg-stone-800"
                />
              ))}
            </div>
            <div className="h-8 w-20 animate-pulse rounded-xl bg-stone-200/80 motion-reduce:animate-none dark:bg-stone-800" />
          </div>
          <div className="divide-y divide-stone-100 dark:divide-stone-800/80">
            {[0, 1, 2].map((i) => (
              <div key={i} className="space-y-2.5 px-4 py-4 sm:px-6">
                <div className="h-4 w-full animate-pulse rounded bg-stone-200/70 motion-reduce:animate-none dark:bg-stone-800" />
                <div className="flex items-center gap-2">
                  <div className="h-4 w-2/5 animate-pulse rounded bg-stone-200/70 motion-reduce:animate-none dark:bg-stone-800" />
                  <div className="h-6 w-20 animate-pulse rounded-lg bg-stone-200/90 motion-reduce:animate-none dark:bg-stone-700" />
                  <div className="h-4 w-1/4 animate-pulse rounded bg-stone-200/70 motion-reduce:animate-none dark:bg-stone-800" />
                </div>
              </div>
            ))}
          </div>
        </div>
        <p className="text-center text-xs font-medium text-stone-500 dark:text-stone-400">
          {t.loading}
        </p>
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
            className="mt-4 inline-flex min-h-[42px] cursor-pointer items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 dark:border-stone-600 dark:bg-stone-800 dark:text-stone-200 dark:hover:bg-stone-700"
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
      {/* Compact single-row header — zero-cost fallback is silent; only show AI badge when AI generated it */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="nw-headword text-lg font-bold text-balance text-stone-900 sm:text-xl dark:text-stone-100">
            <span className="sm:hidden">{t.titleCompact}</span>
            <span className="hidden sm:inline">{t.title}</span>
          </h2>
          {isAi && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-800 ring-1 ring-inset ring-blue-200 dark:bg-blue-950/60 dark:text-blue-200 dark:ring-blue-800">
              <Sparkles className="h-3 w-3" aria-hidden="true" />
              <span className="sm:hidden">{t.aiBadgeShort}</span>
              <span className="hidden sm:inline">{t.aiBadge}</span>
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            aria-label={t.regenerateBtn}
            onClick={() => {
              passageSeedRef.current += 1;
              loadPassage(true);
            }}
            className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-2.5 text-xs font-semibold text-stone-700 transition-colors hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 sm:min-h-[34px] sm:px-3 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200 dark:hover:bg-stone-700"
          >
            <RefreshCw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="sm:hidden">{t.regenerateCompactBtn}</span>
            <span className="hidden sm:inline">{t.regenerateBtn}</span>
          </button>
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-2.5 text-xs font-semibold text-stone-700 transition-colors hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 sm:min-h-[34px] sm:px-3 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200 dark:hover:bg-stone-700"
            >
              <ArrowLeft className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {t.backBtn}
            </button>
          )}
        </div>
      </div>

      {/* Flattened Reading Sheet */}
      <section className="overflow-hidden rounded-2xl border border-stone-200 bg-white dark:border-stone-700 dark:bg-stone-900">
        {/* Top strip: blank stepper pills + Word Bank toggle */}
        {!showSummary && (
          <div className="flex items-center justify-between gap-2 border-b border-stone-200/80 bg-[#FAF8F4]/80 px-3 py-2 sm:px-6 sm:py-2.5 dark:border-stone-800 dark:bg-stone-950/40">
            <nav
              aria-label={t.slotNavAria}
              className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-0.5 sm:flex-wrap"
            >
              {slots.map((slot, idx) => {
                const isActive = activeSlotIdx === idx;
                const isSolved = Boolean(solvedBySlot[idx]);
                const isGaveUp = Boolean(gaveUpBySlot[idx]);
                const hasFailed = checkErrorSlotNums.includes(idx + 1);

                const pillStyle = isActive
                  ? 'bg-blue-700 text-white'
                  : isSolved
                    ? 'border border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-700/70 dark:bg-emerald-950/50 dark:text-emerald-200'
                    : isGaveUp || hasFailed
                      ? 'border border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-700/70 dark:bg-rose-950/50 dark:text-rose-200'
                      : 'border border-stone-200 bg-white text-stone-700 hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200';

                return (
                  <button
                    key={`step-${slot.wordId ?? idx}`}
                    type="button"
                    aria-current={isActive ? 'step' : undefined}
                    aria-label={t.slotLabel(idx + 1)}
                    onClick={() => focusSlot(idx, { scroll: true })}
                    className={`nw-tabular inline-flex min-h-[36px] min-w-[36px] shrink-0 cursor-pointer items-center justify-center gap-0.5 rounded-lg px-2 text-xs font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 sm:min-h-[32px] sm:min-w-[32px] ${pillStyle}`}
                  >
                    <span>{idx + 1}</span>
                    {isSolved && !isActive && (
                      <Check className="h-3 w-3 shrink-0" aria-hidden="true" />
                    )}
                  </button>
                );
              })}
            </nav>

            <button
              type="button"
              aria-pressed={showWordBank}
              onClick={() => setShowWordBank((prev) => !prev)}
              className={`inline-flex min-h-[36px] shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border px-2.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-700 sm:min-h-[32px] ${
                showWordBank
                  ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200'
                  : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="sm:hidden">{t.wordBankShort}</span>
              <span className="hidden sm:inline">{t.wordBankToggle}</span>
            </button>
          </div>
        )}

        {/* Collapsible Word Bank */}
        {showWordBank && !showSummary && (
          <div className="border-b border-amber-200/80 bg-amber-50/70 px-3.5 py-2.5 sm:px-6 dark:border-amber-800/70 dark:bg-amber-950/30">
            <div className="flex flex-wrap gap-1.5">
              {wordBankEntries.map((entry) => {
                const isDone =
                  Boolean(solvedBySlot[entry.slotIndex]) ||
                  Boolean(gaveUpBySlot[entry.slotIndex]);
                return (
                  <span
                    key={`${entry.text}-${entry.slotIndex}`}
                    className={`rounded-full border border-amber-200 bg-white px-2.5 py-0.5 font-mono text-xs font-semibold text-stone-800 transition-opacity dark:border-amber-700 dark:bg-stone-800 dark:text-stone-100 ${
                      isDone ? 'line-through opacity-50' : ''
                    }`}
                  >
                    {entry.text}
                  </span>
                );
              })}
            </div>
            <p className="mt-1.5 text-[11px] font-medium text-amber-900 dark:text-amber-300">
              {t.wordBankNote}
            </p>
          </div>
        )}

        {/* Paragraphs */}
        <div className="divide-y divide-stone-100 dark:divide-stone-800/80">
          {paragraphs.map((para, pIdx) => {
            const paraSlotIndices = para
              .filter((s) => s.type === 'blank')
              .map((s) => s.slotIndex);
            const isActivePara =
              !showSummary && paraSlotIndices.includes(activeSlotIdx);

            return (
              <div
                key={`para-${pIdx}`}
                ref={(el) => {
                  paraRefs.current[pIdx] = el;
                }}
                className={`px-3.5 py-3.5 transition-colors sm:px-6 sm:py-4 ${
                  isActivePara
                    ? 'bg-blue-50/35 dark:bg-blue-950/20'
                    : 'bg-transparent'
                }`}
              >
                <p
                  className={`nw-headword text-[17px] leading-[2.25] text-pretty sm:text-[19px] sm:leading-[2.3] ${
                    isActivePara || showSummary
                      ? 'text-stone-950 dark:text-stone-50'
                      : 'text-stone-800 dark:text-stone-200'
                  }`}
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

                      if (speechAvailable) {
                        return (
                          <button
                            key={`slot-${idx}`}
                            type="button"
                            aria-label={t.speakWordAria(targetStr)}
                            onClick={() => speakWord(targetStr, lang, { rate: 0.95 })}
                            className={`mx-1 inline-flex cursor-pointer items-baseline gap-1 rounded-lg px-2 py-0.5 font-sans text-base font-bold ring-1 ring-inset transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${colorClass}`}
                          >
                            <span>{targetStr}</span>
                            <sup className="nw-tabular text-[10px] opacity-70">{idx + 1}</sup>
                          </button>
                        );
                      }

                      return (
                        <span
                          key={`slot-${idx}`}
                          className={`mx-1 inline-flex items-baseline gap-1 rounded-lg px-2 py-0.5 font-sans text-base font-bold ring-1 ring-inset ${colorClass}`}
                        >
                          <span>{targetStr}</span>
                          <sup className="nw-tabular text-[10px] opacity-70">{idx + 1}</sup>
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
                        enterKeyHint={findNextUnsolvedSlot(idx) === -1 ? 'done' : 'next'}
                        onSelect={() => setActiveSlotIdx(idx)}
                        onFocus={() => setActiveSlotIdx(idx)}
                        onChange={(val) => handleSlotChange(idx, val)}
                        onKeyDown={(e) => handleSlotKeyDown(e, idx)}
                      />
                    );
                  })}
                </p>

                {/* Inline Mobile Active Slot Cue Panel right under the active sentence */}
                {isActivePara && activeSlot && (
                  <div className="mt-3 sm:hidden">
                    {renderActiveSlotPanel({ isMobile: true })}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Fallback Mobile Cue Panel if activeSlotIdx is not found in any paragraph */}
        {!showSummary && activeSlot && activeParaIdx === -1 && (
          <div className="px-3.5 pb-3.5 sm:hidden">
            {renderActiveSlotPanel({ isMobile: true })}
          </div>
        )}

        {/* Translation on summary */}
        {showSummary && passage.translation && (
          <div className="border-t border-stone-200/80 bg-[#FAF8F4]/70 p-3.5 sm:p-5 dark:border-stone-800 dark:bg-stone-950/40">
            <p className="text-xs font-semibold tracking-wide text-stone-500 uppercase dark:text-stone-400">
              {t.translationTitle}
            </p>
            <p className="mt-1.5 text-sm leading-relaxed text-pretty text-stone-700 dark:text-stone-200">
              {passage.translation}
            </p>
          </div>
        )}
      </section>

      {/* Error banner when Check Passage found wrong/incomplete blanks */}
      {!showSummary && checkErrorSlotNums.length > 0 && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200"
        >
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t.checkErrorBanner(checkErrorSlotNums.join(', '))}</span>
        </div>
      )}

      {/* Mobile Primary Check CTA */}
      {!showSummary && (
        <button
          type="button"
          onClick={handleCheckAll}
          className="nw-tabular inline-flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-blue-700 px-5 text-sm font-semibold text-white transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 sm:hidden"
        >
          <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            {completedSlotsCount < slots.length
              ? t.checkBtnWithProgress(completedSlotsCount, slots.length)
              : t.checkBtn}
          </span>
        </button>
      )}

      {/* Desktop Inspector below reading sheet (keeps desktop paragraph flow steady on Tab) */}
      {!showSummary && activeSlot && (
        <section className="hidden space-y-2.5 rounded-2xl border border-blue-200 bg-white p-5 sm:block dark:border-blue-800 dark:bg-stone-900">
          {renderActiveSlotPanel({ isMobile: false })}
          <p className="pt-1 text-[11px] font-medium text-stone-500 dark:text-stone-400">
            {t.instruction}
          </p>
        </section>
      )}

      {/* Summary Ratings */}
      {showSummary && (
        <section className="space-y-4 rounded-2xl border border-stone-200 bg-white p-4 sm:p-5 dark:border-stone-700 dark:bg-stone-900">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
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
                  className="flex flex-col gap-2.5 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="nw-headword text-base font-bold text-stone-900 dark:text-stone-100">
                        {slot.word}
                      </span>
                      {speechAvailable && (
                        <button
                          type="button"
                          aria-label={t.speakWordAria(slot.word)}
                          onClick={() => speakWord(slot.word, lang, { rate: 0.95 })}
                          className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border border-stone-200 bg-[#FAF8F4] text-blue-700 transition-colors hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 sm:h-7 sm:w-7 dark:border-stone-700 dark:bg-stone-800 dark:text-blue-400"
                        >
                          <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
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
                      <p className="mt-0.5 text-xs text-stone-600 dark:text-stone-400">
                        {slot.meaning}
                      </p>
                    )}
                  </div>

                  <div className="grid w-full grid-cols-4 gap-1.5 sm:flex sm:w-auto sm:shrink-0 sm:items-center sm:gap-1">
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
                          className={`min-h-[40px] cursor-pointer rounded-lg border px-2 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 sm:min-h-[32px] sm:px-2.5 ${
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

          <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:items-center sm:justify-end">
            {remainingCount > 0 ? (
              <>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleSaveAndContinue(false)}
                  className="inline-flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-stone-200 bg-white px-4 py-2.5 text-sm font-semibold text-stone-700 transition-colors hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-50 sm:w-auto dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200 dark:hover:bg-stone-700"
                >
                  {saving && savingAction === 'done' && (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  )}
                  <span>{saving && savingAction === 'done' ? t.saving : t.saveAndDone}</span>
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleSaveAndContinue(true)}
                  className="inline-flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-blue-700 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-50 sm:w-auto"
                >
                  {saving && savingAction === 'next' && (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  )}
                  <span>
                    {saving && savingAction === 'next' ? t.saving : t.saveAndNextPassage}
                  </span>
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={saving}
                onClick={() => handleSaveAndContinue(false)}
                className="inline-flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-blue-700 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-50 sm:w-auto"
              >
                {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                <span>{saving ? t.saving : t.saveAndContinue}</span>
              </button>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
