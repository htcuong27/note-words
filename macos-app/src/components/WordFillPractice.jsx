import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Eye,
  Keyboard,
  Lightbulb,
  Lock,
  Volume2,
  XCircle,
} from 'lucide-react';
import PhoneticBadge from './PhoneticBadge';
import { api } from '../utils/tauriApi';
import { getT } from '../utils/i18n';
import {
  buildHintMask,
  canRevealLetterHint,
  getAvailableHintsLeft,
  getFillableIndices,
  getMinHiddenChars,
  pickNextHintIndex,
} from '../utils/wordFillHints';

export default function WordFillPractice({
  card,
  lang,
  uiLang,
  spellingMode,
  wrongAttempts = 0,
  recallFirst = false,
  onSuccess,
  onWrongRequeue,
  onSkipToRate,
  onRevealCard,
}) {
  const t = getT(uiLang).review;
  const [blankIndices, setBlankIndices] = useState([]);
  const [fillInputs, setFillInputs] = useState({});
  const [fullInput, setFullInput] = useState('');
  const [hintedIndices, setHintedIndices] = useState(() => new Set());
  const [hintsUsed, setHintsUsed] = useState(0);
  const [showTier2Ipa, setShowTier2Ipa] = useState(false);
  const [status, setStatus] = useState('typing'); // 'typing' | 'wrong' | 'correct'
  const [wrongBlankSet, setWrongBlankSet] = useState(() => new Set());
  const blankInputRefs = useRef({});
  const fullInputRef = useRef(null);
  const focusTimerRef = useRef(null);
  const advanceTimerRef = useRef(null);
  const submittingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (advanceTimerRef.current) clearTimeout(advanceTimerRef.current);
    };
  }, []);

  const fillableIndices = useMemo(() => getFillableIndices(card?.word || ''), [card?.word]);
  const minHidden = useMemo(
    () => getMinHiddenChars(fillableIndices.length),
    [fillableIndices.length]
  );

  // Build revealed set: for FULL mode only hinted indices are revealed;
  // for FILL mode all non-blank fillable chars + hinted indices are revealed.
  const revealedSet = useMemo(() => {
    const set = new Set();
    if (spellingMode === 'fill') {
      const blankSet = new Set(blankIndices);
      for (const idx of fillableIndices) {
        if (!blankSet.has(idx)) set.add(idx);
      }
    }
    for (const idx of hintedIndices) {
      set.add(idx);
    }
    return set;
  }, [spellingMode, blankIndices, fillableIndices, hintedIndices]);

  const hintAllowed = useMemo(
    () => canRevealLetterHint(card?.word || '', revealedSet),
    [card?.word, revealedSet]
  );
  const hintsLeft = useMemo(
    () => getAvailableHintsLeft(card?.word || '', revealedSet),
    [card?.word, revealedSet]
  );
  const fullHintMask = useMemo(
    () => (spellingMode === 'full' && hintedIndices.size > 0 ? buildHintMask(card?.word || '', revealedSet) : ''),
    [spellingMode, hintedIndices.size, card?.word, revealedSet]
  );

  // Reset & pick blanks whenever card or spellingMode changes
  useEffect(() => {
    if (!card?.word) return;
    let cancelled = false;
    setStatus('typing');
    setWrongBlankSet(new Set());
    setFullInput('');
    setFillInputs({});
    setHintedIndices(new Set());
    setHintsUsed(0);
    setShowTier2Ipa(false);
    submittingRef.current = false;
    if (advanceTimerRef.current) {
      clearTimeout(advanceTimerRef.current);
      advanceTimerRef.current = null;
    }

    if (spellingMode === 'fill') {
      api
        .pickBlanks(card.word, wrongAttempts, null)
        .then((blanks) => {
          if (cancelled) return;
          setBlankIndices(blanks || []);
          if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
          focusTimerRef.current = setTimeout(() => {
            const firstIdx = (blanks || [])[0];
            if (firstIdx !== undefined) {
              blankInputRefs.current[firstIdx]?.focus();
            }
          }, 30);
        })
        .catch(() => {});
    } else {
      setBlankIndices([]);
      if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
      focusTimerRef.current = setTimeout(() => fullInputRef.current?.focus(), 30);
    }

    return () => {
      cancelled = true;
      if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
    };
  }, [card?.id, card?.word, spellingMode, wrongAttempts]);

  const speakCurrent = useCallback(
    (rate = null) => {
      if (!card?.word) return;
      api.speakWord(card.word, lang, rate).catch(() => {});
    },
    [card?.word, lang]
  );

  const handleHint = useCallback(() => {
    if (!card?.word || status !== 'typing') return;
    const candidates = spellingMode === 'fill' ? blankIndices : fillableIndices;
    const nextIdx = pickNextHintIndex(card.word, candidates, revealedSet);
    if (nextIdx === -1) return;

    const chars = Array.from(card.word);
    const ch = chars[nextIdx] || '';
    setHintedIndices((prev) => {
      const next = new Set(prev);
      next.add(nextIdx);
      return next;
    });
    setHintsUsed((n) => n + 1);

    if (spellingMode === 'fill') {
      setFillInputs((prev) => ({ ...prev, [nextIdx]: ch }));
      const pos = blankIndices.indexOf(nextIdx);
      const nextFocus = blankIndices[pos + 1];
      if (nextFocus !== undefined) {
        setTimeout(() => blankInputRefs.current[nextFocus]?.focus(), 10);
      }
    } else {
      fullInputRef.current?.focus();
    }
  }, [card?.word, status, spellingMode, blankIndices, fillableIndices, revealedSet]);

  const speakAndAdvance = useCallback(
    async (wordText, payload) => {
      const delayMs = Math.min(1200, Math.max(650, String(wordText || '').length * 75 + 320));
      api.speakWord(wordText, lang).catch(() => {});
      await new Promise((resolve) => {
        if (advanceTimerRef.current) clearTimeout(advanceTimerRef.current);
        advanceTimerRef.current = setTimeout(() => {
          advanceTimerRef.current = null;
          resolve();
        }, delayMs);
      });
      if (mountedRef.current) {
        onSuccess?.(payload);
      }
    },
    [lang, onSuccess]
  );

  const handleSubmit = useCallback(async () => {
    if (!card?.word || status !== 'typing' || submittingRef.current) return;
    submittingRef.current = true;
    try {
      if (spellingMode === 'full') {
        const ok = await api.checkFullWord(card.word, fullInput);
        if (ok) {
          setStatus('correct');
          await speakAndAdvance(card.word, { hintsUsed, gaveUp: false });
        } else {
          setStatus('wrong');
        }
        return;
      }

      const res = await api.checkFill(card.word, blankIndices, fillInputs);
      if (res.isCorrect) {
        setStatus('correct');
        await speakAndAdvance(card.word, { hintsUsed, gaveUp: false });
      } else {
        setWrongBlankSet(new Set(res.wrongIndices));
        setStatus('wrong');
      }
    } finally {
      submittingRef.current = false;
    }
  }, [
    card?.word,
    status,
    spellingMode,
    fullInput,
    blankIndices,
    fillInputs,
    hintsUsed,
    speakAndAdvance,
  ]);

  // Local keyboard shortcuts: Alt+H for hint, Enter to submit/continue
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.altKey && (e.key === 'h' || e.key === 'H')) {
        e.preventDefault();
        handleHint();
        return;
      }
      if (e.altKey && (e.key === 'p' || e.key === 'P')) {
        e.preventDefault();
        speakCurrent(0.7);
        return;
      }
      if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (status === 'typing') {
          const tag = e.target?.tagName?.toLowerCase();
          if (tag === 'input') {
            e.preventDefault();
            handleSubmit();
          }
        } else if (status === 'wrong') {
          e.preventDefault();
          onWrongRequeue?.({ hintsUsed, gaveUp: true });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleHint, handleSubmit, speakCurrent, status, onWrongRequeue, hintsUsed]);

  const handleBlankInputChange = (idx, value) => {
    const ch = Array.from(value).slice(-1)[0] || '';
    setFillInputs((prev) => ({ ...prev, [idx]: ch }));
    if (ch) {
      const pos = blankIndices.indexOf(idx);
      if (pos >= 0 && pos < blankIndices.length - 1) {
        blankInputRefs.current[blankIndices[pos + 1]]?.focus();
      }
    }
  };

  const handleBlankKeyDown = (idx, e) => {
    if (e.key === 'Backspace' && !fillInputs[idx]) {
      const pos = blankIndices.indexOf(idx);
      if (pos > 0) {
        blankInputRefs.current[blankIndices[pos - 1]]?.focus();
      }
    }
  };

  if (!card) return null;

  const maskedContext = card.context
    ? card.context.replace(
        new RegExp(card.word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'),
        '_____'
      )
    : '';

  return (
    <div className="rounded-2xl border border-stone-200 bg-white p-7 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-800">
            <Keyboard className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{spellingMode === 'fill' ? t.spellingFill : t.spellingFull}</span>
          </span>
          {card.partOfSpeech && (
            <span className="rounded-md border border-stone-200 bg-stone-100 px-2 py-0.5 text-[11px] font-semibold text-stone-600">
              {card.partOfSpeech}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => speakCurrent()}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-100"
          >
            <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t.pronounce}</span>
          </button>

          {status === 'typing' && (
            <button
              type="button"
              onClick={handleHint}
              disabled={!hintAllowed}
              title="Alt+H"
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                hintAllowed
                  ? 'cursor-pointer border-amber-200 bg-amber-50/70 text-amber-900 hover:bg-amber-100'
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
                <span className="nw-tabular opacity-75">({t.hintRemaining(hintsLeft)})</span>
              )}
            </button>
          )}
        </div>
      </div>

      <p className="nw-selectable mt-5 text-center text-lg font-semibold text-stone-900">
        {card.meaning || '—'}
      </p>

      {maskedContext && (
        <p className="mt-2 text-center text-xs leading-relaxed text-stone-500">
          {maskedContext}
        </p>
      )}

      {spellingMode === 'fill' ? (
        <div className="mt-6 flex flex-wrap items-center justify-center gap-1.5">
          {Array.from(card.word).map((ch, idx) => {
            const isBlank = blankIndices.includes(idx);
            if (!isBlank) {
              return (
                <span
                  key={idx}
                  className={`inline-flex h-11 min-w-5 items-center justify-center font-mono text-2xl font-bold ${
                    ch === ' ' ? 'w-4' : 'text-stone-900'
                  }`}
                >
                  {ch}
                </span>
              );
            }
            const blankPos = blankIndices.indexOf(idx);
            const isHinted = hintedIndices.has(idx);
            const isWrong = status === 'wrong' && wrongBlankSet.has(idx);
            return (
              <input
                key={idx}
                ref={(el) => {
                  blankInputRefs.current[idx] = el;
                }}
                type="text"
                maxLength={2}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                disabled={status !== 'typing'}
                value={fillInputs[idx] || ''}
                aria-label={t.blankCharAria(blankPos + 1, blankIndices.length)}
                aria-invalid={isWrong ? 'true' : 'false'}
                onChange={(e) => handleBlankInputChange(idx, e.target.value)}
                onKeyDown={(e) => handleBlankKeyDown(idx, e)}
                className={`nw-selectable h-11 w-10 rounded-xl border-2 text-center font-mono text-xl font-bold transition-colors focus:outline-none ${
                  isWrong
                    ? 'border-rose-500 bg-rose-50 text-rose-800'
                    : isHinted
                      ? 'border-amber-300 bg-amber-50/70 text-amber-900 focus:border-amber-500'
                      : 'border-blue-300 bg-blue-50/40 text-stone-900 focus:border-blue-700 focus:bg-white'
                }`}
              />
            );
          })}
        </div>
      ) : (
        <div className="mx-auto mt-6 max-w-md space-y-2">
          {fullHintMask && (
            <p className="text-center font-mono text-base font-bold tracking-widest text-amber-800">
              {fullHintMask}
            </p>
          )}
          <input
            ref={fullInputRef}
            type="text"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            disabled={status !== 'typing'}
            value={fullInput}
            aria-label={t.fullInputAria}
            onChange={(e) => setFullInput(e.target.value)}
            placeholder={t.typeFullPlaceholder}
            className="nw-selectable w-full rounded-xl border-2 border-blue-300 bg-white px-4 py-3 text-center font-mono text-lg font-semibold text-stone-900 focus:border-blue-700 focus:outline-none"
          />
        </div>
      )}

      {/* Tier 2 Non-Letter Hints when Leave-2-Hidden lock is reached */}
      {status === 'typing' && !hintAllowed && (
        <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-center">
          <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-900">
            <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t.hintLocked(minHidden)}</span>
          </p>
          <div className="mt-2.5 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => speakCurrent(0.7)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-amber-200 bg-white px-2.5 py-1 text-xs font-semibold text-stone-800 hover:bg-amber-50"
            >
              <Volume2 className="h-3.5 w-3.5 text-blue-700" aria-hidden="true" />
              <span>{t.slowPronounce}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowTier2Ipa((v) => !v)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-amber-200 bg-white px-2.5 py-1 text-xs font-semibold text-stone-800 hover:bg-amber-50"
            >
              <Eye className="h-3.5 w-3.5 text-blue-700" aria-hidden="true" />
              <span>{t.showIpa}</span>
            </button>
          </div>
          {showTier2Ipa && (
            <div className="mt-2 flex justify-center">
              <PhoneticBadge
                word={card.word}
                phonetic={card.phonetic}
                lang={lang}
                uiLang={uiLang}
                compact
              />
            </div>
          )}
        </div>
      )}

      {status === 'wrong' ? (
        <div
          role="status"
          aria-live="polite"
          className="mt-6 rounded-xl border border-rose-200 bg-rose-50/80 p-4 text-center"
        >
          <div className="flex items-center justify-center gap-1.5 text-xs font-semibold text-rose-800">
            <XCircle className="h-4 w-4" aria-hidden="true" />
            <span>{t.wrongMsg}</span>
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
            <span className="nw-headword text-2xl font-bold text-stone-900">
              {card.word}
            </span>
            <PhoneticBadge
              word={card.word}
              phonetic={card.phonetic}
              lang={lang}
              uiLang={uiLang}
            />
          </div>
          <button
            type="button"
            onClick={() => onWrongRequeue?.({ hintsUsed, gaveUp: true })}
            className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-stone-900 px-4 py-2 text-xs font-semibold text-white hover:bg-stone-800"
          >
            <span>{t.continueNext}</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      ) : (
        <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
          {recallFirst && onRevealCard ? (
            <button
              type="button"
              onClick={onRevealCard}
              className="cursor-pointer rounded-xl border border-stone-200 bg-white px-4 py-2 text-xs font-semibold text-stone-600 hover:bg-stone-50"
            >
              {t.revealToRemember}
            </button>
          ) : (
            <button
              type="button"
              onClick={onSkipToRate}
              className="cursor-pointer rounded-xl border border-stone-200 bg-white px-4 py-2 text-xs font-semibold text-stone-600 hover:bg-stone-50"
            >
              {t.skipPractice}
            </button>
          )}
          <button
            type="button"
            onClick={handleSubmit}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-blue-800"
          >
            <span>{t.checkAnswer}</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
