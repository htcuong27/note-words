import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Lightbulb,
  Timer,
  Volume2,
  X,
  Zap,
} from 'lucide-react';
import { previewNextIntervals, RATING } from '../../utils/sm2';
import { speakWord, stopSpeaking } from '../../utils/speech';

const MAX_DRILL_WORDS = 5;
const DRILL_SECONDS = 30;
const BONUS_SECONDS_PER_CORRECT = 8;
const BONUS_BADGE_MS = 1800;
const ADVANCE_DELAY_MS = 900;
const TTS_FALLBACK_MAX_MS = 2200;
const MIN_HIDDEN_HINT_CHARS = 2;

function isFillableChar(ch) {
  return /[\p{L}\p{N}]/u.test(String(ch || ''));
}

function getFillableIndices(word) {
  const indices = [];
  const str = String(word || '');
  for (let i = 0; i < str.length; i += 1) {
    if (isFillableChar(str[i])) {
      indices.push(i);
    }
  }
  return indices;
}

function getMinHiddenChars(totalFillable) {
  if (totalFillable >= 4) return MIN_HIDDEN_HINT_CHARS;
  if (totalFillable >= 2) return 1;
  return 0;
}

function charsMatch(actual, expected) {
  return String(actual || '').toLowerCase() === String(expected || '').toLowerCase();
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function maskContextSentence(context, word) {
  const cleanCtx = String(context || '').trim();
  const cleanWord = String(word || '').trim();
  if (!cleanCtx || !cleanWord || cleanCtx.toLowerCase() === cleanWord.toLowerCase()) {
    return null;
  }
  const stem = cleanWord.length >= 5 ? cleanWord.slice(0, -1) : cleanWord;
  const pattern = new RegExp(`\\b${escapeRegExp(stem)}[a-zA-Z]*\\b`, 'i');
  if (!pattern.test(cleanCtx)) return null;
  return cleanCtx.replace(pattern, '_____');
}

export default function MiniDrillModal({
  dueWords,
  sheetLang,
  uiLang,
  speechAvailable,
  t,
  onRateWord,
  onClose,
}) {
  const [roundSeed, setRoundSeed] = useState(0);
  const drillWords = useMemo(() => {
    const prioritized = [...dueWords].sort((a, b) => {
      const aLeech = a.isLeech || Number(a.totalLapses ?? a.lapses ?? 0) >= 3 ? 1 : 0;
      const bLeech = b.isLeech || Number(b.totalLapses ?? b.lapses ?? 0) >= 3 ? 1 : 0;
      if (aLeech !== bLeech) return bLeech - aLeech;
      return 0;
    });
    return prioritized.slice(0, MAX_DRILL_WORDS);
    // Freeze deck during an active round; re-pick only when roundSeed increments
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roundSeed]);

  const [index, setIndex] = useState(0);
  const [userChars, setUserChars] = useState({});
  const [hintedIndices, setHintedIndices] = useState(() => new Set());
  const [hintsUsed, setHintsUsed] = useState(0);
  const [wrongAttempts, setWrongAttempts] = useState(0);
  const [status, setStatus] = useState('answering'); // 'answering' | 'rating' | 'advancing' | 'done'
  const [feedback, setFeedback] = useState('');
  const [gaveUp, setGaveUp] = useState(false);
  const [correctCount, setCorrectCount] = useState(0);
  const [secondsLeft, setSecondsLeft] = useState(DRILL_SECONDS);
  const [bonusBadge, setBonusBadge] = useState(null);

  const slotRefs = useRef({});
  const bonusTimerRef = useRef(null);
  const bonusIdRef = useRef(0);
  const advanceTimerRef = useRef(null);
  const advanceFallbackRef = useRef(null);
  const hasSpokenCurrentRef = useRef(false);
  const ttsActiveRef = useRef(false);
  const ttsEndCallbackRef = useRef(null);
  const unmountedRef = useRef(false);

  const clearAdvanceTimers = useCallback(() => {
    if (advanceTimerRef.current !== null) {
      clearTimeout(advanceTimerRef.current);
      advanceTimerRef.current = null;
    }
    if (advanceFallbackRef.current !== null) {
      clearTimeout(advanceFallbackRef.current);
      advanceFallbackRef.current = null;
    }
    ttsEndCallbackRef.current = null;
  }, []);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      if (bonusTimerRef.current !== null) {
        clearTimeout(bonusTimerRef.current);
        bonusTimerRef.current = null;
      }
      clearAdvanceTimers();
      stopSpeaking();
    };
  }, [clearAdvanceTimers]);

  // Countdown runs only while actively answering (paused during rating, advancing, or done)
  useEffect(() => {
    if (status !== 'answering') return undefined;
    const id = setInterval(() => {
      setSecondsLeft((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(id);
  }, [status]);

  const currentItem = drillWords[index] || null;
  const targetWord = String(currentItem?.word || '');
  const fillable = useMemo(
    () => (currentItem ? getFillableIndices(currentItem.word) : []),
    [currentItem]
  );
  const editableIndices = useMemo(
    () => fillable.filter((i) => !hintedIndices.has(i)),
    [fillable, hintedIndices]
  );
  const minHidden = getMinHiddenChars(fillable.length);
  const remainingHidden = editableIndices.length;
  const canHintMore = remainingHidden > minHidden;

  // Focus first editable empty slot when entering answering mode or changing word
  useEffect(() => {
    if (status !== 'answering') return;
    const firstEmpty = editableIndices.find((i) => !userChars[i]);
    const targetIdx = firstEmpty !== undefined ? firstEmpty : editableIndices[0];
    if (targetIdx !== undefined && slotRefs.current[targetIdx]) {
      slotRefs.current[targetIdx].focus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, status]);

  const suggestedQuality = useMemo(() => {
    if (gaveUp) return RATING.AGAIN;
    if (wrongAttempts > 0 || hintsUsed >= 2) return RATING.HARD;
    if (hintsUsed === 1) return RATING.GOOD;
    return RATING.EASY;
  }, [gaveUp, wrongAttempts, hintsUsed]);

  const intervals = useMemo(
    () => (currentItem ? previewNextIntervals(currentItem, uiLang) : {}),
    [currentItem, uiLang]
  );

  const maskedContext = useMemo(
    () => (currentItem ? maskContextSentence(currentItem.context, currentItem.word) : null),
    [currentItem]
  );

  const hasAnyInput = useMemo(
    () => editableIndices.some((i) => Boolean(userChars[i])),
    [editableIndices, userChars]
  );

  const hasWrongChar = useMemo(
    () =>
      editableIndices.some(
        (i) => Boolean(userChars[i]) && !charsMatch(userChars[i], targetWord[i])
      ),
    [editableIndices, userChars, targetWord]
  );

  const speakCurrentWord = useCallback(
    (word, onFinished) => {
      if (!speechAvailable || !word) {
        onFinished?.();
        return;
      }
      hasSpokenCurrentRef.current = true;
      ttsActiveRef.current = true;
      const done = () => {
        ttsActiveRef.current = false;
        const cb = ttsEndCallbackRef.current;
        ttsEndCallbackRef.current = null;
        cb?.();
        onFinished?.();
      };
      const started = speakWord(word, sheetLang, {
        onEnd: done,
        onError: done,
      });
      if (!started) {
        done();
      }
    },
    [sheetLang, speechAvailable]
  );

  const triggerBonusTime = useCallback(() => {
    setSecondsLeft((prev) => prev + BONUS_SECONDS_PER_CORRECT);
    bonusIdRef.current += 1;
    setBonusBadge({ id: bonusIdRef.current, seconds: BONUS_SECONDS_PER_CORRECT });
    if (bonusTimerRef.current !== null) {
      clearTimeout(bonusTimerRef.current);
    }
    bonusTimerRef.current = setTimeout(() => {
      if (!unmountedRef.current) {
        setBonusBadge(null);
      }
      bonusTimerRef.current = null;
    }, BONUS_BADGE_MS);
  }, []);

  const completeWordCorrect = useCallback(() => {
    if (!currentItem || status !== 'answering') return;
    triggerBonusTime();
    setFeedback(t.miniDrillCorrect);
    setGaveUp(false);
    setCorrectCount((prev) => prev + 1);
    setStatus('rating');
    speakCurrentWord(currentItem.word);
  }, [currentItem, status, triggerBonusTime, t.miniDrillCorrect, speakCurrentWord]);

  const advanceToNext = useCallback(() => {
    if (unmountedRef.current) return;
    clearAdvanceTimers();
    if (index + 1 >= drillWords.length) {
      setStatus('done');
    } else {
      hasSpokenCurrentRef.current = false;
      ttsActiveRef.current = false;
      slotRefs.current = {};
      setIndex((prev) => prev + 1);
      setUserChars({});
      setHintedIndices(new Set());
      setHintsUsed(0);
      setWrongAttempts(0);
      setGaveUp(false);
      setFeedback('');
      setStatus('answering');
    }
  }, [clearAdvanceTimers, index, drillWords.length]);

  const focusSlot = (charIdx) => {
    const el = slotRefs.current[charIdx];
    if (el && typeof el.focus === 'function') {
      el.focus();
    }
  };

  const applyCharAtSlot = (charIdx, rawChar, currentMap = userChars) => {
    const ch = String(rawChar || '').slice(-1);
    if (!ch || !isFillableChar(ch)) return;

    const nextMap = { ...currentMap, [charIdx]: ch };
    setUserChars(nextMap);
    if (feedback) setFeedback('');

    const isCorrectChar = charsMatch(ch, targetWord[charIdx]);
    if (!isCorrectChar) {
      setWrongAttempts((prev) => prev + 1);
    }

    // Check if all editable slots are filled and match target word
    const allFilled = editableIndices.every((idx) => Boolean(nextMap[idx]));
    const allCorrect =
      allFilled && editableIndices.every((idx) => charsMatch(nextMap[idx], targetWord[idx]));

    if (allCorrect) {
      completeWordCorrect();
      return;
    }

    // Advance focus to next editable slot
    const pos = editableIndices.indexOf(charIdx);
    if (pos !== -1 && pos + 1 < editableIndices.length) {
      focusSlot(editableIndices[pos + 1]);
    }
  };

  const handleSlotChange = (charIdx, e) => {
    if (status !== 'answering') return;
    const raw = e.target.value;
    if (!raw) {
      setUserChars((prev) => {
        const next = { ...prev };
        delete next[charIdx];
        return next;
      });
      if (feedback) setFeedback('');
      return;
    }
    applyCharAtSlot(charIdx, raw);
  };

  const handleSlotKeyDown = (charIdx, e) => {
    if (status !== 'answering') return;

    if (e.altKey && (e.key === 'h' || e.key === 'H')) {
      e.preventDefault();
      handleHint();
      return;
    }

    const pos = editableIndices.indexOf(charIdx);

    if (e.key === 'Backspace') {
      e.preventDefault();
      if (userChars[charIdx]) {
        setUserChars((prev) => {
          const next = { ...prev };
          delete next[charIdx];
          return next;
        });
        if (feedback) setFeedback('');
      } else if (pos > 0) {
        const prevIdx = editableIndices[pos - 1];
        setUserChars((prev) => {
          const next = { ...prev };
          delete next[prevIdx];
          return next;
        });
        if (feedback) setFeedback('');
        focusSlot(prevIdx);
      }
      return;
    }

    if (e.key === 'Delete') {
      e.preventDefault();
      if (userChars[charIdx]) {
        setUserChars((prev) => {
          const next = { ...prev };
          delete next[charIdx];
          return next;
        });
        if (feedback) setFeedback('');
      }
      return;
    }

    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (pos > 0) focusSlot(editableIndices[pos - 1]);
      return;
    }

    if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (pos !== -1 && pos + 1 < editableIndices.length) {
        focusSlot(editableIndices[pos + 1]);
      }
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      handleCheck(e);
      return;
    }

    // Directly replace existing letter when typing a single fillable character
    if (
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      e.key.length === 1 &&
      isFillableChar(e.key)
    ) {
      e.preventDefault();
      applyCharAtSlot(charIdx, e.key);
    }
  };

  const handleSlotPaste = (charIdx, e) => {
    if (status !== 'answering') return;
    const text = e.clipboardData?.getData('text') || '';
    const chars = [...text].filter(isFillableChar);
    if (chars.length === 0) return;
    e.preventDefault();

    const startPos = editableIndices.indexOf(charIdx);
    if (startPos === -1) return;

    const nextMap = { ...userChars };
    let lastPos = startPos;
    let sawWrong = false;
    for (let k = 0; k < chars.length && startPos + k < editableIndices.length; k += 1) {
      const idx = editableIndices[startPos + k];
      nextMap[idx] = chars[k];
      if (!charsMatch(chars[k], targetWord[idx])) {
        sawWrong = true;
      }
      lastPos = startPos + k;
    }

    setUserChars(nextMap);
    if (feedback) setFeedback('');
    if (sawWrong) setWrongAttempts((prev) => prev + 1);

    const allFilled = editableIndices.every((idx) => Boolean(nextMap[idx]));
    const allCorrect =
      allFilled && editableIndices.every((idx) => charsMatch(nextMap[idx], targetWord[idx]));

    if (allCorrect) {
      completeWordCorrect();
      return;
    }

    const focusPos = Math.min(lastPos + 1, editableIndices.length - 1);
    focusSlot(editableIndices[focusPos]);
  };

  const handleHint = () => {
    if (!currentItem || !canHintMore || status !== 'answering') return;
    const nextIdx =
      editableIndices.find((i) => !userChars[i]) ??
      editableIndices.find((i) => !charsMatch(userChars[i], targetWord[i])) ??
      editableIndices[0];
    if (nextIdx === undefined) return;

    const nextHinted = new Set(hintedIndices);
    nextHinted.add(nextIdx);
    setHintedIndices(nextHinted);
    setHintsUsed((prev) => prev + 1);
    setUserChars((prev) => {
      if (!(nextIdx in prev)) return prev;
      const next = { ...prev };
      delete next[nextIdx];
      return next;
    });

    const remainingAfter = fillable.filter((i) => !nextHinted.has(i));
    const nextFocus = remainingAfter.find((i) => !userChars[i]) ?? remainingAfter[0];
    if (nextFocus !== undefined) {
      setTimeout(() => focusSlot(nextFocus), 0);
    }
  };

  const handleCheck = (e) => {
    e?.preventDefault?.();
    if (!currentItem || status !== 'answering' || !hasAnyInput) return;

    const allFilled = editableIndices.every((i) => Boolean(userChars[i]));
    const allCorrect =
      allFilled && editableIndices.every((i) => charsMatch(userChars[i], targetWord[i]));

    if (allCorrect) {
      completeWordCorrect();
    } else {
      setWrongAttempts((prev) => prev + 1);
      setFeedback(t.miniDrillWrong);
      const firstIssue =
        editableIndices.find(
          (i) => Boolean(userChars[i]) && !charsMatch(userChars[i], targetWord[i])
        ) ?? editableIndices.find((i) => !userChars[i]);
      if (firstIssue !== undefined) {
        focusSlot(firstIssue);
      }
    }
  };

  const handleGiveUp = () => {
    if (!currentItem || status !== 'answering') return;
    setGaveUp(true);
    setFeedback('');
    setStatus('rating');
    speakCurrentWord(currentItem.word);
  };

  const handleRate = (quality) => {
    if (!currentItem || status !== 'rating') return;
    if (typeof onRateWord === 'function') {
      onRateWord(currentItem, quality);
    }

    setStatus('advancing');
    clearAdvanceTimers();

    let settled = false;
    let minDelayDone = false;
    let audioDone = false;

    const tryAdvance = () => {
      if (settled || unmountedRef.current) return;
      if (minDelayDone && audioDone) {
        settled = true;
        advanceToNext();
      }
    };

    advanceTimerRef.current = setTimeout(() => {
      advanceTimerRef.current = null;
      minDelayDone = true;
      tryAdvance();
    }, ADVANCE_DELAY_MS);

    advanceFallbackRef.current = setTimeout(() => {
      advanceFallbackRef.current = null;
      if (!settled) {
        settled = true;
        advanceToNext();
      }
    }, TTS_FALLBACK_MAX_MS);

    if (!speechAvailable) {
      audioDone = true;
      return;
    }

    if (hasSpokenCurrentRef.current) {
      if (ttsActiveRef.current) {
        ttsEndCallbackRef.current = () => {
          audioDone = true;
          tryAdvance();
        };
      } else {
        audioDone = true;
      }
      return;
    }

    speakCurrentWord(currentItem.word, () => {
      audioDone = true;
      tryAdvance();
    });
  };

  const handleContinueNextRound = useCallback(() => {
    if (dueWords.length === 0) {
      onClose?.();
      return;
    }
    clearAdvanceTimers();
    if (bonusTimerRef.current !== null) {
      clearTimeout(bonusTimerRef.current);
      bonusTimerRef.current = null;
    }
    hasSpokenCurrentRef.current = false;
    ttsActiveRef.current = false;
    slotRefs.current = {};
    setIndex(0);
    setUserChars({});
    setHintedIndices(new Set());
    setHintsUsed(0);
    setWrongAttempts(0);
    setGaveUp(false);
    setFeedback('');
    setCorrectCount(0);
    setSecondsLeft(DRILL_SECONDS);
    setBonusBadge(null);
    setStatus('answering');
    setRoundSeed((s) => s + 1);
  }, [dueWords.length, clearAdvanceTimers, onClose]);

  if (drillWords.length === 0 && status !== 'done') return null;

  const progressPct = Math.max(0, Math.min(100, (secondsLeft / DRILL_SECONDS) * 100));
  const wordChars = [...targetWord];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t.miniDrillTitle}
      className="nw-reveal-in space-y-3 rounded-2xl border border-blue-200 bg-white p-3.5 shadow-sm"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-700">
            <Zap className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <div>
            <h2 className="nw-headword text-xs font-bold text-stone-900">
              {t.miniDrillTitle}
              {status !== 'done' && (
                <span className="ml-1.5 font-mono text-[11px] font-semibold text-blue-700">
                  {index + 1}/{drillWords.length}
                </span>
              )}
            </h2>
            <p className="text-[10px] text-stone-500">{t.miniDrillSubtitle}</p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {status !== 'done' && (
            <div className="relative flex items-center gap-1">
              {bonusBadge && (
                <span
                  key={bonusBadge.id}
                  aria-live="polite"
                  className="nw-reveal-in inline-flex items-center rounded-full bg-emerald-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-800"
                >
                  {t.miniDrillBonusTime(bonusBadge.seconds)}
                </span>
              )}
              <span
                className={`nw-tabular inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 font-mono text-[10px] font-bold ${
                  secondsLeft <= 5
                    ? 'bg-rose-50 text-rose-700'
                    : 'bg-stone-100 text-stone-700'
                }`}
              >
                <Timer className="h-3 w-3" aria-hidden="true" />
                {secondsLeft}s
              </span>
            </div>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label={t.miniDrillClose}
            className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100 hover:text-stone-900"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Timer bar */}
      {status !== 'done' && (
        <div className="h-1 w-full overflow-hidden rounded-full bg-stone-100">
          <div
            className={`h-full transition-all duration-500 ${
              secondsLeft <= 5 ? 'bg-rose-500' : 'bg-blue-600'
            }`}
            style={{ width: `${progressPct}%` }}
          />
        </div>
      )}

      {status === 'done' ? (
        <div className="space-y-3 py-3 text-center">
          <CheckCircle2
            className="mx-auto h-9 w-9 text-emerald-700"
            aria-hidden="true"
          />
          <div>
            <h3 className="nw-headword text-sm font-bold text-stone-900">
              {t.miniDrillDoneTitle}
            </h3>
            <p className="mt-1 text-xs text-stone-600">
              {t.miniDrillDoneScore(correctCount, drillWords.length)}
            </p>
            <p className="mt-1 text-[11px] font-medium text-emerald-700">
              {t.miniDrillAutoSavedHint}
            </p>
          </div>
          <div className="flex items-center justify-center gap-2">
            {dueWords.length > 0 ? (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  className="inline-flex cursor-pointer items-center justify-center rounded-xl border border-stone-200 bg-white px-3.5 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                >
                  {t.miniDrillClose}
                </button>
                <button
                  type="button"
                  onClick={handleContinueNextRound}
                  className="inline-flex cursor-pointer items-center justify-center rounded-xl bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
                >
                  {t.miniDrillContinueBtn(Math.min(MAX_DRILL_WORDS, dueWords.length))}
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={onClose}
                className="inline-flex cursor-pointer items-center justify-center rounded-xl bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
              >
                {t.miniDrillClose}
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-2.5">
          {/* Prompt card */}
          <div className="space-y-1 rounded-xl border border-stone-200 bg-[#FAF8F4] p-3">
            <div className="flex items-start justify-between gap-2">
              <p className="text-xs font-bold text-blue-900">
                {currentItem.meaning || t.noMeaning}
              </p>
              {speechAvailable && (
                <button
                  type="button"
                  onClick={() => speakCurrentWord(currentItem.word)}
                  aria-label={t.pronounceAria(currentItem.word)}
                  title={t.pronounceAria(currentItem.word)}
                  className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full border border-stone-200 bg-white text-blue-700 hover:bg-blue-50"
                >
                  <Volume2 className="h-3 w-3" aria-hidden="true" />
                </button>
              )}
            </div>
            {currentItem.partOfSpeech && (
              <span className="inline-block rounded bg-blue-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-blue-800">
                {currentItem.partOfSpeech}
              </span>
            )}
            {maskedContext && (
              <p className="text-[11px] leading-relaxed text-stone-600 italic">
                “{maskedContext}”
              </p>
            )}
          </div>

          {status === 'answering' ? (
            <form onSubmit={handleCheck} className="space-y-2.5">
              {/* Interactive character-by-character underscore slots */}
              <div
                aria-label={t.miniDrillSlotsAria}
                className="flex flex-wrap items-center justify-center gap-1 rounded-xl border border-dashed border-stone-300 bg-stone-50 px-2 py-2.5"
              >
                {wordChars.map((ch, i) => {
                  if (!isFillableChar(ch)) {
                    if (ch === ' ') {
                      return (
                        <span
                          key={`sep-${i}`}
                          aria-hidden="true"
                          className="inline-block w-2.5 shrink-0"
                        />
                      );
                    }
                    return (
                      <span
                        key={`sep-${i}`}
                        className="inline-flex h-8 items-center justify-center px-0.5 font-mono text-sm font-bold text-stone-500"
                      >
                        {ch}
                      </span>
                    );
                  }

                  if (hintedIndices.has(i)) {
                    return (
                      <span
                        key={`hint-${i}`}
                        title={t.miniDrillHint}
                        className="inline-flex h-8 w-6 shrink-0 items-center justify-center rounded-md border border-amber-300 bg-amber-50 font-mono text-sm font-bold text-amber-900 select-none"
                      >
                        {ch}
                      </span>
                    );
                  }

                  const typed = userChars[i] || '';
                  const isWrong = Boolean(typed) && !charsMatch(typed, ch);
                  const isRight = Boolean(typed) && charsMatch(typed, ch);
                  const editableOrder = editableIndices.indexOf(i) + 1;

                  return (
                    <input
                      key={`slot-${i}`}
                      ref={(el) => {
                        if (el) {
                          slotRefs.current[i] = el;
                        } else {
                          delete slotRefs.current[i];
                        }
                      }}
                      type="text"
                      inputMode="text"
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      maxLength={2}
                      value={typed}
                      placeholder="_"
                      aria-label={t.miniDrillSlotAria(editableOrder, editableIndices.length)}
                      aria-invalid={isWrong ? 'true' : undefined}
                      onFocus={(e) => e.target.select()}
                      onChange={(e) => handleSlotChange(i, e)}
                      onKeyDown={(e) => handleSlotKeyDown(i, e)}
                      onPaste={(e) => handleSlotPaste(i, e)}
                      className={`h-8 w-6 shrink-0 rounded-md border text-center font-mono text-sm font-bold transition-colors focus:ring-2 focus:outline-none ${
                        isWrong
                          ? 'border-rose-500 bg-rose-50 text-rose-700 ring-1 ring-rose-300 focus:border-rose-600 focus:ring-rose-500/25'
                          : isRight
                            ? 'border-emerald-400 bg-emerald-50 text-emerald-800 focus:border-emerald-600 focus:ring-emerald-500/20'
                            : 'border-stone-300 bg-white text-stone-900 placeholder:text-stone-400 focus:border-blue-700 focus:ring-blue-700/20'
                      }`}
                    />
                  );
                })}
              </div>

              {(feedback || hasWrongChar) && (
                <p className="text-[11px] font-medium text-rose-700">
                  {hasWrongChar ? t.miniDrillWrongChar : feedback}
                </p>
              )}
              {!canHintMore && minHidden > 0 && (
                <p className="text-[10px] font-medium text-amber-800">
                  {t.miniDrillHintLocked(minHidden)}
                </p>
              )}

              <div className="flex items-center justify-between gap-1.5">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={!canHintMore}
                    onClick={handleHint}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-stone-200 bg-[#FAF8F4] px-2 py-1.5 text-[11px] font-semibold text-stone-700 hover:bg-stone-100 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Lightbulb className="h-3 w-3 text-amber-600" aria-hidden="true" />
                    <span>{t.miniDrillHint}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleGiveUp}
                    className="cursor-pointer rounded-lg border border-stone-200 bg-white px-2 py-1.5 text-[11px] font-medium text-stone-600 hover:bg-stone-50"
                  >
                    {t.miniDrillGiveUp}
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={!hasAnyInput}
                  className="cursor-pointer rounded-lg bg-blue-700 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                >
                  {t.miniDrillCheck}
                </button>
              </div>
            </form>
          ) : (
            <div className="space-y-2">
              {/* Revealed full word */}
              <div className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-stone-200 bg-stone-50 px-2.5 py-2 text-center font-mono text-sm font-bold tracking-widest text-stone-900">
                <span>{targetWord}</span>
                {status === 'advancing' && speechAvailable && (
                  <Volume2
                    className="h-3.5 w-3.5 animate-pulse text-blue-700"
                    aria-hidden="true"
                  />
                )}
              </div>

              {feedback && (
                <p className="text-center text-xs font-semibold text-emerald-700">
                  {feedback}
                </p>
              )}
              <p className="text-center text-[11px] text-stone-600">
                {status === 'advancing'
                  ? t.miniDrillAdvancing
                  : t.miniDrillRatePrompt}
              </p>
              <div className="grid grid-cols-4 gap-1.5">
                {[
                  {
                    q: RATING.AGAIN,
                    label: t.rateAgain,
                    cls: 'hover:border-rose-300 hover:bg-rose-50 hover:text-rose-800',
                    ring: 'border-rose-400 bg-rose-50 text-rose-800',
                  },
                  {
                    q: RATING.HARD,
                    label: t.rateHard,
                    cls: 'hover:border-amber-300 hover:bg-amber-50 hover:text-amber-900',
                    ring: 'border-amber-400 bg-amber-50 text-amber-900',
                  },
                  {
                    q: RATING.GOOD,
                    label: t.rateGood,
                    cls: 'hover:border-blue-300 hover:bg-blue-50 hover:text-blue-800',
                    ring: 'border-blue-400 bg-blue-50 text-blue-800',
                  },
                  {
                    q: RATING.EASY,
                    label: t.rateEasy,
                    cls: 'hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-800',
                    ring: 'border-emerald-400 bg-emerald-50 text-emerald-800',
                  },
                ].map((opt) => {
                  const isSuggested = opt.q === suggestedQuality;
                  return (
                    <button
                      key={opt.q}
                      type="button"
                      disabled={status === 'advancing'}
                      onClick={() => handleRate(opt.q)}
                      className={`flex cursor-pointer flex-col items-center rounded-xl border px-1 py-1.5 text-[11px] font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                        isSuggested
                          ? opt.ring
                          : `border-stone-200 bg-[#FAF8F4] text-stone-800 ${opt.cls}`
                      }`}
                    >
                      <span>{opt.label}</span>
                      <span className="text-[9px] font-normal text-stone-500">
                        {intervals[opt.q] || ''}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
