import { useEffect, useMemo, useRef, useState } from 'react';
import gsap from 'gsap';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Sparkles,
  Volume2,
} from 'lucide-react';
import MaskedContext from './wordFill/MaskedContext';
import WordBlankInputs from './wordFill/WordBlankInputs';
import WrongAnswerFeedback from './wordFill/WrongAnswerFeedback';
import PartOfSpeechBadge from './PartOfSpeechBadge';
import { getTranslations } from '../utils/i18n';
import { isSpeechSupported, speakWord, stopSpeaking } from '../utils/speech';
import {
  SPELLING_MODES,
  checkFillAnswer,
  checkFullWordAnswer,
  getFillableIndices,
} from '../utils/wordFill';

export default function WordFillPractice({
  card,
  lang = 'English',
  uiLang = 'vi',
  mode = SPELLING_MODES.FILL,
  wrongAttempts = 0,
  blankIndices = [],
  onWrongRequeue,
  onSuccess,
  onBackToCard,
}) {
  const isFullMode = mode === SPELLING_MODES.FULL;
  const [inputs, setInputs] = useState({});
  const [fullInput, setFullInput] = useState('');
  const [failedWrongIndices, setFailedWrongIndices] = useState(null);
  const [failedFullAnswer, setFailedFullAnswer] = useState(null);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const inputRefs = useRef({});
  const fullInputRef = useRef(null);
  const inputContainerRef = useRef(null);
  const continueBtnRef = useRef(null);
  const passedRef = useRef(false);
  const lastFocusedBlankIdxRef = useRef(null);

  const isFailed = isFullMode
    ? failedFullAnswer !== null
    : Array.isArray(failedWrongIndices);
  const wrongIndexSet = useMemo(
    () => new Set(failedWrongIndices || []),
    [failedWrongIndices]
  );

  const t = getTranslations(uiLang).fillPractice;
  const flashT = getTranslations(uiLang).flashcard;
  const controlsT = getTranslations(uiLang).controls;
  const speechAvailable = isSpeechSupported();

  const totalFillable = useMemo(
    () => getFillableIndices(card?.word).length,
    [card?.word]
  );
  const blankSet = useMemo(() => new Set(blankIndices), [blankIndices]);

  useEffect(() => {
    setInputs({});
    setFullInput('');
    setFailedWrongIndices(null);
    setFailedFullAnswer(null);
    if (isFullMode) {
      requestAnimationFrame(() => {
        fullInputRef.current?.focus();
      });
    } else if (blankIndices.length > 0) {
      const firstIdx = blankIndices[0];
      requestAnimationFrame(() => {
        inputRefs.current[firstIdx]?.focus();
      });
    }
  }, [card?.id, blankIndices, isFullMode]);

  useEffect(() => {
    if (!isFailed) return;
    const container = inputContainerRef.current;
    const mm = gsap.matchMedia();
    if (container) {
      mm.add(
        { reduceMotion: '(prefers-reduced-motion: reduce)' },
        (context) => {
          if (context.conditions.reduceMotion) return;
          gsap
            .timeline()
            .to(container, { x: -8, duration: 0.055, ease: 'power2.inOut' })
            .to(container, { x: 8, duration: 0.055, ease: 'power2.inOut' })
            .to(container, { x: -5, duration: 0.05, ease: 'power2.inOut' })
            .to(container, { x: 5, duration: 0.05, ease: 'power2.inOut' })
            .to(container, {
              x: 0,
              duration: 0.06,
              ease: 'power2.out',
              clearProps: 'x',
            });
        }
      );
    }

    requestAnimationFrame(() => {
      continueBtnRef.current?.focus();
    });
    const onKeyDown = (e) => {
      if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        onWrongRequeue?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      mm.revert();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isFailed, onWrongRequeue]);

  useEffect(() => {
    passedRef.current = false;
    setFailedWrongIndices(null);
    setFailedFullAnswer(null);
    return () => {
      setIsSpeaking(false);
      if (!passedRef.current) {
        stopSpeaking();
      }
    };
  }, [card?.id]);

  if (!card) return null;

  const allFilled = isFullMode
    ? fullInput.trim().length > 0
    : blankIndices.length > 0 &&
      blankIndices.every((idx) => String(inputs[idx] || '').trim().length > 0);

  const tryAutoAdvance = (nextInputs) => {
    const filledAll =
      blankIndices.length > 0 &&
      blankIndices.every((idx) => String(nextInputs[idx] || '').trim().length > 0);
    if (!filledAll) return false;

    const { isCorrect } = checkFillAnswer(card.word, blankIndices, nextInputs);
    if (!isCorrect) return false;

    setFailedWrongIndices(null);
    passedRef.current = true;
    onSuccess?.();
    return true;
  };

  const handleSpeak = () => {
    speakWord(card.word, lang, {
      onStart: () => setIsSpeaking(true),
      onEnd: () => setIsSpeaking(false),
      onError: () => setIsSpeaking(false),
    });
    if (isFailed) {
      continueBtnRef.current?.focus();
      return;
    }
    if (isFullMode) {
      fullInputRef.current?.focus();
      return;
    }
    const targetIdx =
      lastFocusedBlankIdxRef.current !== null &&
      blankSet.has(lastFocusedBlankIdxRef.current)
        ? lastFocusedBlankIdxRef.current
        : blankIndices.find((idx) => !String(inputs[idx] || '').trim()) ??
          blankIndices[0];
    if (targetIdx !== undefined) {
      inputRefs.current[targetIdx]?.focus();
    }
  };

  const focusBlankAtPos = (pos) => {
    if (pos < 0 || pos >= blankIndices.length) return;
    const targetIndex = blankIndices[pos];
    const el = inputRefs.current[targetIndex];
    if (el) {
      el.focus();
      el.select?.();
    }
  };

  const handleInputChange = (charIdx, blankPos, rawValue) => {
    const cleaned = Array.from(String(rawValue || '').replace(/\s+/g, ''));
    const nextChar = cleaned[cleaned.length - 1] || '';

    const nextInputs = {
      ...inputs,
      [charIdx]: nextChar,
    };
    setInputs(nextInputs);

    if (tryAutoAdvance(nextInputs)) {
      return;
    }

    if (nextChar && blankPos < blankIndices.length - 1) {
      focusBlankAtPos(blankPos + 1);
    }
  };

  const handleInputKeyDown = (e, charIdx, blankPos) => {
    if (e.key === 'Backspace') {
      const currentVal = String(inputs[charIdx] || '');
      if (!currentVal && blankPos > 0) {
        e.preventDefault();
        const prevIdx = blankIndices[blankPos - 1];
        setInputs((prev) => ({
          ...prev,
          [prevIdx]: '',
        }));
        focusBlankAtPos(blankPos - 1);
      }
      return;
    }

    if (e.key === 'ArrowLeft') {
      if (blankPos > 0) {
        e.preventDefault();
        focusBlankAtPos(blankPos - 1);
      }
      return;
    }

    if (e.key === 'ArrowRight') {
      if (blankPos < blankIndices.length - 1) {
        e.preventDefault();
        focusBlankAtPos(blankPos + 1);
      }
    }
  };

  const handlePaste = (e, blankPos) => {
    const pasted = e.clipboardData?.getData('text') || '';
    const pastedChars = Array.from(pasted.replace(/\s+/g, ''));
    if (pastedChars.length <= 1) return;

    e.preventDefault();
    const nextInputs = { ...inputs };
    let cursor = blankPos;
    for (const ch of pastedChars) {
      if (cursor >= blankIndices.length) break;
      nextInputs[blankIndices[cursor]] = ch;
      cursor += 1;
    }
    setInputs(nextInputs);

    if (tryAutoAdvance(nextInputs)) {
      return;
    }

    const targetPos = Math.min(
      blankIndices.length - 1,
      blankPos + pastedChars.length
    );
    requestAnimationFrame(() => focusBlankAtPos(targetPos));
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (isFailed) {
      onWrongRequeue?.();
      return;
    }
    if (!allFilled) return;

    if (isFullMode) {
      const { isCorrect, normalizedInput } = checkFullWordAnswer(
        card.word,
        fullInput
      );
      if (isCorrect) {
        setFailedFullAnswer(null);
        passedRef.current = true;
        onSuccess?.();
      } else {
        setFailedFullAnswer(normalizedInput);
      }
      return;
    }

    const { isCorrect, wrongIndices } = checkFillAnswer(
      card.word,
      blankIndices,
      inputs
    );
    if (isCorrect) {
      setFailedWrongIndices(null);
      passedRef.current = true;
      onSuccess?.();
    } else {
      setFailedWrongIndices(wrongIndices);
    }
  };

  return (
    <section className="rounded-2xl border border-blue-200 bg-white p-6 shadow-sm sm:p-8">
      {/* Header Badges */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium">
        <span className="inline-flex items-center gap-1 rounded-full bg-blue-600 px-2.5 py-1 font-semibold text-white">
          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          {isFullMode ? t.fullBadge : t.badge}
        </span>

        <div className="flex items-center gap-2">
          <span className="rounded-full bg-blue-50 px-2.5 py-1 font-semibold text-blue-700 ring-1 ring-inset ring-blue-200">
            {isFullMode
              ? t.fullModeTag
              : t.blanksCount(blankIndices.length, totalFillable)}
          </span>
          {wrongAttempts > 0 && (
            <span className="rounded-full bg-rose-50 px-2.5 py-1 font-semibold text-rose-700 ring-1 ring-inset ring-rose-200">
              {t.wrongCount(wrongAttempts)}
            </span>
          )}
        </div>
      </div>

      {/* Meaning + Speaker */}
      <div className="mt-6 text-center">
        <div className="inline-flex flex-wrap items-center justify-center gap-2">
          <PartOfSpeechBadge
            partOfSpeech={card.partOfSpeech}
            uiLang={uiLang}
            size="md"
          />
          <h2 className="text-xl font-bold text-stone-900 sm:text-2xl">
            {card.meaning || (
              <span className="italic text-stone-600">{flashT.noMeaning}</span>
            )}
          </h2>
          {speechAvailable && (
            <button
              type="button"
              onClick={handleSpeak}
              aria-label={flashT.pronounceAria(card.word)}
              title={t.pronounceTitle}
              className={`inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${
                isSpeaking
                  ? 'border-blue-600 bg-blue-700 text-white shadow-xs'
                  : 'border-stone-200 bg-[#FAF8F4] text-blue-700 hover:border-blue-200 hover:bg-blue-50 hover:text-blue-800'
              }`}
            >
              <Volume2 className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>

        {card.context && (
          <p className="mx-auto mt-3 max-w-xl rounded-xl bg-slate-50 px-4 py-2.5 text-sm leading-relaxed text-slate-600 ring-1 ring-slate-200/80">
            <MaskedContext context={card.context} word={card.word} />
          </p>
        )}

        <p className="mt-5 text-xs font-medium text-slate-500">
          {isFullMode ? t.fullInstruction : t.instruction}
        </p>
      </div>

      {/* Spelling Input Form */}
      <form onSubmit={handleSubmit} className="mt-4 space-y-5">
        <div ref={inputContainerRef}>
          {isFullMode ? (
            <div className="mx-auto max-w-md">
              <input
                ref={fullInputRef}
                type="text"
                value={fullInput}
                disabled={isFailed}
                onChange={(e) => setFullInput(e.target.value)}
                placeholder={t.fullInputPlaceholder}
                aria-label={t.fullInputAria}
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className={`w-full rounded-xl border-2 px-4 py-3 text-center font-mono text-xl font-bold tracking-wide transition-colors focus:outline-none sm:text-2xl ${
                  isFailed
                    ? 'border-rose-300 bg-rose-50/70 text-rose-800'
                    : 'border-stone-200 bg-[#FAF8F4] text-stone-900 placeholder:font-sans placeholder:text-base placeholder:font-normal placeholder:text-stone-400 focus:border-blue-600 focus:bg-white focus:ring-4 focus:ring-blue-500/15'
                }`}
              />
            </div>
          ) : (
            <WordBlankInputs
              word={card.word}
              blankIndices={blankIndices}
              blankSet={blankSet}
              inputs={inputs}
              isFailed={isFailed}
              wrongIndexSet={wrongIndexSet}
              inputRefs={inputRefs}
              lastFocusedBlankIdxRef={lastFocusedBlankIdxRef}
              inputAria={t.inputAria}
              onInputChange={handleInputChange}
              onInputKeyDown={handleInputKeyDown}
              onPaste={handlePaste}
            />
          )}
        </div>

        <AnimatePresence>
          {isFailed && (
            <motion.div
              key="wrong-feedback"
              initial={{ opacity: 0, y: 8, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            >
              <WrongAnswerFeedback
                card={card}
                lang={lang}
                uiLang={uiLang}
                t={t}
                userAnswer={isFullMode ? failedFullAnswer : ''}
              />
            </motion.div>
          )}
        </AnimatePresence>

        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {!isFailed ? (
            <>
              <button
                type="button"
                onClick={onBackToCard}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-4 py-2.5 text-sm font-medium text-stone-700 transition-colors hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-blue-700"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                {t.backToCardBtn}
              </button>

              <button
                type="submit"
                disabled={!allFilled}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Check className="h-4 w-4" aria-hidden="true" />
                {t.checkBtn}
              </button>
            </>
          ) : (
            <button
              ref={continueBtnRef}
              type="button"
              onClick={() => onWrongRequeue?.()}
              className="mx-auto inline-flex w-full max-w-sm items-center justify-center gap-2 rounded-xl bg-rose-600 px-6 py-3 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-rose-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-600"
            >
              <span>{t.continueNextBtn}</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
              <kbd className="rounded bg-rose-500/80 px-1.5 py-0.5 font-mono text-xs text-rose-50">
                Enter
              </kbd>
            </button>
          )}
        </div>

        {speechAvailable && (
          <p className="text-center text-xs text-stone-600">
            {controlsT.shortcutsLabel}{' '}
            <kbd className="font-mono text-stone-700">Alt + P</kbd>{' '}
            {controlsT.pronounceLabel}
          </p>
        )}
      </form>
    </section>
  );
}
