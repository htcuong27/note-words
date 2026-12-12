import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  Keyboard,
  Plus,
  RotateCcw,
  Sparkles,
  Volume2,
  XCircle,
} from 'lucide-react';
import PhoneticBadge from './PhoneticBadge';
import { api } from '../utils/tauriApi';
import { getT } from '../utils/i18n';

function HighlightedContext({ context, word }) {
  const parts = useMemo(() => {
    if (!context) return [];
    if (!word) return [context];
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return context.split(new RegExp(`(${escaped})`, 'gi'));
  }, [context, word]);

  if (!context) return null;
  if (!word) {
    return (
      <p className="nw-selectable break-words text-sm leading-relaxed text-stone-600">
        {context}
      </p>
    );
  }
  return (
    <p className="nw-selectable break-words text-sm leading-relaxed text-stone-600">
      {parts.map((part, idx) =>
        part.toLowerCase() === word.toLowerCase() ? (
          <mark
            key={idx}
            className="rounded bg-amber-100 px-1 py-0.5 font-semibold text-stone-900"
          >
            {part}
          </mark>
        ) : (
          <span key={idx}>{part}</span>
        )
      )}
    </p>
  );
}

export default function ReviewView({
  allWords,
  dueWords,
  lang,
  uiLang,
  spellingMode,
  onChangeSpellingMode,
  onReviewed,
  onOpenQuickAdd,
}) {
  const t = getT(uiLang).review;
  const [filterMode, setFilterMode] = useState('due'); // 'due' | 'all'
  const [queue, setQueue] = useState([]);
  const [completedCount, setCompletedCount] = useState(0);
  const [stage, setStage] = useState('front'); // 'front' | 'back' | 'practice' | 'rate'
  const [previews, setPreviews] = useState(null);
  const [wrongAttemptsById, setWrongAttemptsById] = useState({});

  // Practice state
  const [blankIndices, setBlankIndices] = useState([]);
  const [fillInputs, setFillInputs] = useState({});
  const [fullInput, setFullInput] = useState('');
  const [practiceStatus, setPracticeStatus] = useState('typing'); // 'typing' | 'wrong' | 'correct'
  const [wrongBlankSet, setWrongBlankSet] = useState(new Set());
  const blankInputRefs = useRef({});
  const fullInputRef = useRef(null);
  const ratingInFlightRef = useRef(false);

  const sourceList = useMemo(
    () => (filterMode === 'due' ? dueWords : allWords),
    [filterMode, dueWords, allWords]
  );

  const previousList = useRef(null);
  useEffect(() => {
    const previous = previousList.current;
    previousList.current = { filterMode, lang, sourceList };
    if (!previous || previous.filterMode !== filterMode || previous.lang !== lang) {
      setQueue(sourceList);
      setCompletedCount(0);
      setStage('front');
      setWrongAttemptsById({});
      return;
    }

    // Keep the active card and retry order without reintroducing completed cards.
    const previousIds = new Set(previous.sourceList.map((word) => word.id));
    const latest = new Map(sourceList.map((word) => [word.id, word]));
    const added = sourceList.filter((word) => !previousIds.has(word.id));
    setQueue((current) => [
      ...current.map((word) => latest.get(word.id)).filter(Boolean),
      ...added,
    ]);
  }, [filterMode, lang, sourceList]);

  const currentCard = queue[0] || null;
  const totalInSession = completedCount + queue.length;

  useEffect(() => {
    setStage('front');
    setPracticeStatus('typing');
  }, [currentCard?.id]);

  // Fetch Rust SM-2 interval previews for current card
  useEffect(() => {
    if (!currentCard) {
      setPreviews(null);
      return;
    }
    let cancelled = false;
    api
      .previewIntervals(currentCard, uiLang)
      .then((res) => {
        if (!cancelled) setPreviews(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [currentCard, uiLang]);

  const speakCurrent = useCallback(() => {
    if (!currentCard?.word) return;
    api.speakWord(currentCard.word, lang).catch(() => {});
  }, [currentCard, lang]);

  const startPracticeStage = useCallback(async () => {
    if (!currentCard) return;
    if (spellingMode === 'off') {
      setStage('rate');
      return;
    }

    setPracticeStatus('typing');
    setWrongBlankSet(new Set());
    setFullInput('');
    setFillInputs({});

    if (spellingMode === 'fill') {
      const attempts = wrongAttemptsById[currentCard.id] || 0;
      const blanks = await api.pickBlanks(currentCard.word, attempts, null);
      setBlankIndices(blanks);
      setStage('practice');
      setTimeout(() => {
        const firstIdx = blanks[0];
        if (firstIdx !== undefined) {
          blankInputRefs.current[firstIdx]?.focus();
        }
      }, 30);
    } else {
      setBlankIndices([]);
      setStage('practice');
      setTimeout(() => fullInputRef.current?.focus(), 30);
    }
  }, [currentCard, spellingMode, wrongAttemptsById]);

  const handleSubmitPractice = useCallback(async () => {
    if (!currentCard || practiceStatus !== 'typing') return;

    if (spellingMode === 'full') {
      const ok = await api.checkFullWord(currentCard.word, fullInput);
      if (ok) {
        setPracticeStatus('correct');
        speakCurrent();
        setStage('rate');
      } else {
        setPracticeStatus('wrong');
        setWrongAttemptsById((prev) => ({
          ...prev,
          [currentCard.id]: (prev[currentCard.id] || 0) + 1,
        }));
      }
      return;
    }

    // Fill mode
    const res = await api.checkFill(currentCard.word, blankIndices, fillInputs);
    if (res.isCorrect) {
      setPracticeStatus('correct');
      speakCurrent();
      setStage('rate');
    } else {
      setWrongBlankSet(new Set(res.wrongIndices));
      setPracticeStatus('wrong');
      setWrongAttemptsById((prev) => ({
        ...prev,
        [currentCard.id]: (prev[currentCard.id] || 0) + 1,
      }));
    }
  }, [currentCard, practiceStatus, spellingMode, fullInput, blankIndices, fillInputs, speakCurrent]);

  const handleContinueAfterWrong = useCallback(() => {
    if (!currentCard) return;
    setQueue((prev) => {
      if (prev.length <= 1) return prev;
      const [first, ...rest] = prev;
      return [...rest, first];
    });
    setStage('front');
    setPracticeStatus('typing');
  }, [currentCard]);

  const handleRate = useCallback(
    async (quality) => {
      if (!currentCard || ratingInFlightRef.current) return;
      ratingInFlightRef.current = true;
      const cardId = currentCard.id;

      // Optimistic queue update
      if (quality === 1) {
        setQueue((prev) => {
          if (prev.length <= 1) return prev;
          const [first, ...rest] = prev;
          return [...rest, first];
        });
      } else {
        setQueue((prev) => prev.slice(1));
        setCompletedCount((c) => c + 1);
      }
      setStage('front');
      setPracticeStatus('typing');

      try {
        await api.reviewWord(cardId, quality, lang);
        onReviewed?.();
      } catch {
        // Already queued offline in Rust SQLite
      } finally {
        ratingInFlightRef.current = false;
      }
    },
    [currentCard, lang, onReviewed]
  );

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e) => {
      if (!currentCard) return;
      const tag = e.target?.tagName?.toLowerCase();
      const inInput = tag === 'input' || tag === 'textarea' || e.target?.isContentEditable;

      if (e.altKey && (e.key === 'p' || e.key === 'P')) {
        e.preventDefault();
        speakCurrent();
        return;
      }

      if (inInput) {
        if (e.key === 'Enter' && stage === 'practice' && practiceStatus === 'typing') {
          e.preventDefault();
          handleSubmitPractice();
        }
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === 'p' || e.key === 'P') {
        e.preventDefault();
        speakCurrent();
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        if (stage === 'front') {
          setStage(spellingMode === 'off' ? 'rate' : 'back');
        } else if (stage === 'back' || stage === 'rate') {
          setStage('front');
        }
        return;
      }

      if (e.key === 'Enter') {
        e.preventDefault();
        if (stage === 'front') {
          setStage(spellingMode === 'off' ? 'rate' : 'back');
        } else if (stage === 'back') {
          startPracticeStage();
        } else if (stage === 'practice' && practiceStatus === 'wrong') {
          handleContinueAfterWrong();
        }
        return;
      }

      if (stage === 'rate') {
        if (e.key === '1') handleRate(1);
        else if (e.key === '2') handleRate(3);
        else if (e.key === '3') handleRate(4);
        else if (e.key === '4') handleRate(5);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    currentCard,
    stage,
    spellingMode,
    practiceStatus,
    speakCurrent,
    startPracticeStage,
    handleSubmitPractice,
    handleContinueAfterWrong,
    handleRate,
  ]);

  const handleBlankInputChange = (idx, value) => {
    const ch = Array.from(value).slice(-1)[0] || '';
    const next = { ...fillInputs, [idx]: ch };
    setFillInputs(next);
    if (ch) {
      const pos = blankIndices.indexOf(idx);
      if (pos >= 0 && pos < blankIndices.length - 1) {
        const nextIdx = blankIndices[pos + 1];
        blankInputRefs.current[nextIdx]?.focus();
      }
    }
  };

  const handleBlankKeyDown = (idx, e) => {
    if (e.key === 'Backspace' && !fillInputs[idx]) {
      const pos = blankIndices.indexOf(idx);
      if (pos > 0) {
        const prevIdx = blankIndices[pos - 1];
        blankInputRefs.current[prevIdx]?.focus();
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      handleSubmitPractice();
    }
  };

  const ratingButtons = [
    {
      key: 'again',
      quality: 1,
      shortcut: '1',
      interval: previews?.again || '1d',
      cls: 'border-rose-200 bg-rose-50/70 text-rose-800 hover:bg-rose-100',
    },
    {
      key: 'hard',
      quality: 3,
      shortcut: '2',
      interval: previews?.hard || '1d',
      cls: 'border-amber-200 bg-amber-50/70 text-amber-900 hover:bg-amber-100',
    },
    {
      key: 'good',
      quality: 4,
      shortcut: '3',
      interval: previews?.good || '2d',
      cls: 'border-blue-200 bg-blue-50/70 text-blue-800 hover:bg-blue-100',
    },
    {
      key: 'easy',
      quality: 5,
      shortcut: '4',
      interval: previews?.easy || '4d',
      cls: 'border-emerald-200 bg-emerald-50/70 text-emerald-800 hover:bg-emerald-100',
    },
  ];

  const progressPct =
    totalInSession > 0 ? Math.round((completedCount / totalInSession) * 100) : 0;

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-5">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-stone-200 bg-white p-0.5 text-xs font-semibold shadow-2xs">
          <button
            type="button"
            onClick={() => setFilterMode('due')}
            className={`cursor-pointer rounded-lg px-3 py-1.5 transition-colors ${
              filterMode === 'due'
                ? 'bg-blue-700 text-white'
                : 'text-stone-600 hover:text-stone-900'
            }`}
          >
            {t.dueTab} ({dueWords.length})
          </button>
          <button
            type="button"
            onClick={() => setFilterMode('all')}
            className={`cursor-pointer rounded-lg px-3 py-1.5 transition-colors ${
              filterMode === 'all'
                ? 'bg-blue-700 text-white'
                : 'text-stone-600 hover:text-stone-900'
            }`}
          >
            {t.allTab} ({allWords.length})
          </button>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <span className="font-medium text-stone-500">{t.spellingLabel}</span>
          <div className="inline-flex rounded-xl border border-stone-200 bg-white p-0.5 font-semibold shadow-2xs">
            {[
              ['off', t.spellingOff],
              ['fill', t.spellingFill],
              ['full', t.spellingFull],
            ].map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                onClick={() => onChangeSpellingMode(mode)}
                className={`cursor-pointer rounded-lg px-2.5 py-1 transition-colors ${
                  spellingMode === mode
                    ? 'bg-stone-900 text-white'
                    : 'text-stone-600 hover:text-stone-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Progress Bar */}
      {totalInSession > 0 && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs font-medium text-stone-600 nw-tabular">
            <span>
              {currentCard
                ? t.cardCounter(Math.min(completedCount + 1, totalInSession), totalInSession)
                : t.cardCounter(totalInSession, totalInSession)}
            </span>
            <span>{t.remaining(queue.length)}</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-stone-200">
            <div
              className="h-full rounded-full bg-blue-700 transition-all duration-300"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>
      )}

      {/* Empty / Completed States */}
      {!currentCard ? (
        <div className="flex min-h-[340px] flex-col items-center justify-center rounded-2xl border border-stone-200 bg-white p-8 text-center shadow-xs">
          <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700">
            <CheckCircle2 className="h-6 w-6" />
          </div>
          {completedCount > 0 ? (
            <>
              <h2 className="nw-headword text-2xl font-bold text-stone-900">
                {t.sessionDoneTitle}
              </h2>
              <p className="mt-2 max-w-md text-sm text-stone-600">
                {t.sessionDoneDesc(completedCount)}
              </p>
              <div className="mt-6 flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setQueue(sourceList);
                    setCompletedCount(0);
                    setStage('front');
                  }}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>{t.restartBtn}</span>
                </button>
                {filterMode === 'due' && allWords.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setFilterMode('all')}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
                  >
                    <span>{t.reviewAllBtn}</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </>
          ) : filterMode === 'due' && allWords.length > 0 ? (
            <>
              <h2 className="nw-headword text-2xl font-bold text-stone-900">
                {t.emptyDueTitle}
              </h2>
              <p className="mt-2 max-w-md text-sm text-stone-600">{t.emptyDueDesc}</p>
              <div className="mt-6 flex items-center gap-3">
                <button
                  type="button"
                  onClick={onOpenQuickAdd}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{t.addFirstBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setFilterMode('all')}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
                >
                  <span>{t.reviewAllBtn}</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </>
          ) : (
            <>
              <h2 className="nw-headword text-2xl font-bold text-stone-900">
                {t.emptyAllTitle}
              </h2>
              <p className="mt-2 max-w-md text-sm text-stone-600">{t.emptyAllDesc}</p>
              <button
                type="button"
                onClick={onOpenQuickAdd}
                className="mt-6 inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-4 py-2.5 text-xs font-semibold text-white shadow-xs hover:bg-blue-800"
              >
                <Plus className="h-4 w-4" />
                <span>{t.addFirstBtn}</span>
              </button>
            </>
          )}
        </div>
      ) : stage === 'practice' ? (
        /* Stage 3: Spelling Practice */
        <div className="rounded-2xl border border-stone-200 bg-white p-7 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-800">
              <Keyboard className="h-3.5 w-3.5" />
              <span>
                {spellingMode === 'fill' ? t.spellingFill : t.spellingFull}
              </span>
            </span>
            <button
              type="button"
              onClick={speakCurrent}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-100"
            >
              <Volume2 className="h-3.5 w-3.5" />
              <span>{t.pronounce} (⌥P)</span>
            </button>
          </div>

          <p className="nw-selectable mt-5 text-center text-lg font-semibold text-stone-900">
            {currentCard.meaning || '—'}
          </p>

          {currentCard.context && (
            <p className="mt-2 text-center text-xs text-stone-500">
              {currentCard.context.replace(
                new RegExp(currentCard.word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'),
                '_____'
              )}
            </p>
          )}

          {spellingMode === 'fill' ? (
            <div className="mt-6 flex flex-wrap items-center justify-center gap-1.5">
              {Array.from(currentCard.word).map((ch, idx) => {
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
                const isWrong = practiceStatus === 'wrong' && wrongBlankSet.has(idx);
                return (
                  <input
                    key={idx}
                    ref={(el) => {
                      blankInputRefs.current[idx] = el;
                    }}
                    type="text"
                    maxLength={2}
                    disabled={practiceStatus !== 'typing'}
                    value={fillInputs[idx] || ''}
                    aria-label={t.blankCharAria(blankPos + 1, blankIndices.length)}
                    aria-invalid={isWrong ? 'true' : 'false'}
                    onChange={(e) => handleBlankInputChange(idx, e.target.value)}
                    onKeyDown={(e) => handleBlankKeyDown(idx, e)}
                    className={`nw-selectable h-11 w-10 rounded-xl border-2 text-center font-mono text-xl font-bold uppercase transition-colors focus:outline-none ${
                      isWrong
                        ? 'border-rose-500 bg-rose-50 text-rose-800'
                        : 'border-blue-300 bg-blue-50/40 text-stone-900 focus:border-blue-700 focus:bg-white'
                    }`}
                  />
                );
              })}
            </div>
          ) : (
            <div className="mx-auto mt-6 max-w-md">
              <input
                ref={fullInputRef}
                type="text"
                disabled={practiceStatus !== 'typing'}
                value={fullInput}
                onChange={(e) => setFullInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleSubmitPractice();
                  }
                }}
                placeholder={t.typeFullPlaceholder}
                className="nw-selectable w-full rounded-xl border-2 border-blue-300 bg-white px-4 py-3 text-center font-mono text-lg font-semibold text-stone-900 focus:border-blue-700 focus:outline-none"
              />
            </div>
          )}

          {practiceStatus === 'wrong' ? (
            <div className="mt-6 rounded-xl border border-rose-200 bg-rose-50/80 p-4 text-center">
              <div className="flex items-center justify-center gap-1.5 text-xs font-semibold text-rose-800">
                <XCircle className="h-4 w-4" />
                <span>{t.wrongMsg}</span>
              </div>
              <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                <span className="nw-headword text-2xl font-bold text-stone-900">
                  {currentCard.word}
                </span>
                <PhoneticBadge
                  word={currentCard.word}
                  phonetic={currentCard.phonetic}
                  lang={lang}
                  uiLang={uiLang}
                />
              </div>
              <button
                type="button"
                onClick={handleContinueAfterWrong}
                className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-stone-900 px-4 py-2 text-xs font-semibold text-white hover:bg-stone-800"
              >
                <span>{t.continueNext}</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <div className="mt-7 flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => setStage('rate')}
                className="cursor-pointer rounded-xl border border-stone-200 bg-white px-4 py-2 text-xs font-semibold text-stone-600 hover:bg-stone-50"
              >
                {t.skipPractice}
              </button>
              <button
                type="button"
                onClick={handleSubmitPractice}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-blue-800"
              >
                <span>{t.checkAnswer}</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      ) : (
        /* Stage 1 / 2 / 4: 3D Flashcard */
        <div className="space-y-5">
          <div className="flashcard-scene">
            <div
              className={`flashcard-inner min-h-[290px] ${
                stage !== 'front' ? 'is-flipped' : ''
              }`}
            >
              {/* Front Face */}
              <div
                role="button"
                tabIndex={0}
                aria-label={t.flipCardAria}
                onClick={() => setStage(spellingMode === 'off' ? 'rate' : 'back')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.code === 'Space') {
                    e.preventDefault();
                    setStage(spellingMode === 'off' ? 'rate' : 'back');
                  }
                }}
                className="flashcard-face flex min-h-[290px] cursor-pointer flex-col items-center justify-center rounded-2xl border border-stone-200 bg-white p-8 text-center shadow-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
              >
                <div className="flex max-w-full flex-wrap items-center justify-center gap-2">
                  <h1 className="nw-headword nw-selectable break-words text-4xl font-bold text-stone-900">
                    {currentCard.word}
                  </h1>
                  {currentCard.partOfSpeech && (
                    <span className="rounded-md border border-stone-200 bg-stone-100 px-2 py-0.5 text-xs font-semibold text-stone-600">
                      {currentCard.partOfSpeech}
                    </span>
                  )}
                </div>

                <div
                  className="mt-3 flex flex-wrap items-center justify-center gap-2.5"
                  onClick={(e) => e.stopPropagation()}
                >
                  <PhoneticBadge
                    word={currentCard.word}
                    phonetic={currentCard.phonetic}
                    lang={lang}
                    uiLang={uiLang}
                  />
                  <button
                    type="button"
                    onClick={speakCurrent}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-stone-200 bg-[var(--nw-bg)] px-2.5 py-1 text-xs font-semibold text-stone-700 transition-colors hover:border-blue-300 hover:bg-blue-50 hover:text-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
                  >
                    <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t.pronounce}</span>
                  </button>
                </div>

                {currentCard.context && (
                  <div className="mt-6 max-w-xl rounded-xl border border-stone-100 bg-[var(--nw-bg)] px-4 py-3">
                    <HighlightedContext
                      context={currentCard.context}
                      word={currentCard.word}
                    />
                  </div>
                )}
              </div>

              {/* Back Face */}
              <div className="flashcard-face flashcard-face-back absolute inset-0 flex min-h-[290px] flex-col items-center justify-center rounded-2xl border border-stone-200 bg-white p-8 text-center shadow-xs">
                <div className="flex items-center gap-2">
                  <span className="nw-headword text-2xl font-bold text-stone-900">
                    {currentCard.word}
                  </span>
                  <button
                    type="button"
                    onClick={speakCurrent}
                    className="cursor-pointer rounded-full p-1.5 text-stone-500 hover:bg-stone-100 hover:text-blue-700"
                  >
                    <Volume2 className="h-4 w-4" />
                  </button>
                </div>

                <div className="mt-1.5">
                  <PhoneticBadge
                    word={currentCard.word}
                    phonetic={currentCard.phonetic}
                    lang={lang}
                    uiLang={uiLang}
                    compact
                  />
                </div>

                <div className="my-4 h-px w-16 bg-stone-200" />

                <p className="nw-selectable text-2xl font-semibold text-blue-800">
                  {currentCard.meaning || '—'}
                </p>

                {currentCard.context && (
                  <div className="mt-5 max-w-xl rounded-xl border border-stone-100 bg-[var(--nw-bg)] px-4 py-3">
                    <HighlightedContext
                      context={currentCard.context}
                      word={currentCard.word}
                    />
                  </div>
                )}

                {currentCard.sourceUrl === 'macos' ? (
                  <span className="mt-3 inline-block text-xs text-stone-500">macos</span>
                ) : currentCard.sourceUrl && (
                  <button
                    type="button"
                    aria-label={t.openSourceAria}
                    onClick={() => api.openExternalUrl(currentCard.sourceUrl).catch(() => {})}
                    className="mt-3 inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-stone-500 transition-colors hover:bg-stone-100 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
                  >
                    <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span className="max-w-xs truncate">{currentCard.sourceUrl}</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Stage Controls */}
          {stage === 'front' && (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={() => setStage(spellingMode === 'off' ? 'rate' : 'back')}
                className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-blue-700 px-6 py-2.5 text-sm font-semibold text-white shadow-xs transition-all hover:bg-blue-800 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
              >
                <span>{t.showAnswer}</span>
                <kbd className="rounded bg-blue-600 px-1.5 py-0.5 font-mono text-[10px]">
                  Space
                </kbd>
              </button>
            </div>
          )}

          {stage === 'back' && (
            <div className="flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => setStage('rate')}
                className="cursor-pointer rounded-xl border border-stone-200 bg-white px-4 py-2.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
              >
                {t.skipPractice}
              </button>
              <button
                type="button"
                onClick={startPracticeStage}
                className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-blue-700 px-5 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-blue-800"
              >
                <Sparkles className="h-4 w-4" />
                <span>{t.startPractice}</span>
                <kbd className="rounded bg-blue-600 px-1.5 py-0.5 font-mono text-[10px]">
                  ↵
                </kbd>
              </button>
            </div>
          )}

          {stage === 'rate' && (
            <div className="space-y-3">
              {practiceStatus === 'correct' && (
                <p className="text-center text-xs font-semibold text-emerald-700">
                  {t.correctMsg}
                </p>
              )}
              <div className="grid grid-cols-4 gap-2.5">
                {ratingButtons.map((btn) => {
                  const copy = t.ratings[btn.key];
                  return (
                    <button
                      key={btn.key}
                      type="button"
                      onClick={() => handleRate(btn.quality)}
                      className={`flex cursor-pointer flex-col items-center rounded-xl border px-3 py-3 transition-all active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${btn.cls}`}
                    >
                      <div className="flex items-center gap-1.5">
                        <kbd className="rounded bg-white/80 px-1.5 py-0.5 font-mono text-[10px] font-bold">
                          {btn.shortcut}
                        </kbd>
                        <span className="text-sm font-bold">{copy.label}</span>
                      </div>
                      <span className="mt-1 text-[11px] font-semibold opacity-80 nw-tabular">
                        {btn.interval}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Keyboard shortcut bar */}
      <p className="text-center text-[11px] font-medium text-stone-500">
        {t.shortcutsHint}
      </p>
    </div>
  );
}
