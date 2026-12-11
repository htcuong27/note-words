import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { CheckCircle2 } from 'lucide-react';
import Flashcard from '../components/Flashcard';
import ReviewControls from '../components/ReviewControls';
import WordFillPractice from '../components/WordFillPractice';
import ReviewToolbar from '../components/review/ReviewToolbar';
import ReviewProgress from '../components/review/ReviewProgress';
import {
  ReviewDoneState,
  ReviewErrorState,
  ReviewLoadingState,
  ReviewNoApiState,
  ReviewNotices,
} from '../components/review/ReviewStatusStates';
import { useReviewShortcuts } from '../hooks/useReviewShortcuts';
import {
  getCachedDueWords,
  getWords,
  getWordsCacheMeta,
  patchCachedWord,
  updateReview,
} from '../utils/api';
import { notifyExtensionReviewUpdated } from '../utils/extensionBridge';
import { RATING, calculateSM2 } from '../utils/sm2';
import { getTranslations } from '../utils/i18n';
import { fetchPhonetic } from '../utils/phonetics';
import { speakWord, stopSpeaking } from '../utils/speech';
import {
  SPELLING_MODES,
  getFillableIndices,
  getSpellingMode,
  pickRandomBlankIndices,
  setSpellingMode as saveSpellingMode,
} from '../utils/wordFill';

export default function ReviewPage({
  apiUrl,
  currentLang,
  uiLang = 'vi',
  userEmail = '',
  onOpenSettings,
}) {
  const [dueOnly, setDueOnly] = useState(true);
  const [spellingMode, setSpellingModeState] = useState(() => getSpellingMode());
  const spellingEnabled = spellingMode !== SPELLING_MODES.OFF;
  const [queue, setQueue] = useState([]);
  const [totalInitial, setTotalInitial] = useState(0);
  const [reviewedCount, setReviewedCount] = useState(0);
  const [stage, setStage] = useState('front'); // 'front' | 'back' | 'practice' | 'rate'
  const [wrongAttemptsById, setWrongAttemptsById] = useState({});
  const [blankIndices, setBlankIndices] = useState([]);
  const [practicePassed, setPracticePassed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [pendingSyncs, setPendingSyncs] = useState(0);
  const [syncError, setSyncError] = useState('');
  const [requeuedWord, setRequeuedWord] = useState('');
  const [lastSyncedAt, setLastSyncedAt] = useState(null);
  const [undoEntry, setUndoEntry] = useState(null);

  const undoTimerRef = useRef(null);
  const pendingUndoRef = useRef(null);

  const t = getTranslations(uiLang).review;
  const loadErrorRef = useRef(t.loadError);
  loadErrorRef.current = t.loadError;

  const resetCardPractice = useCallback(() => {
    setStage('front');
    setBlankIndices([]);
    setPracticePassed(false);
  }, []);

  const syncExtensionDueWords = useCallback(
    ({ forceRefresh = false } = {}) => {
      if (!apiUrl) return;
      const dueWords = getCachedDueWords({ lang: currentLang, url: apiUrl });
      notifyExtensionReviewUpdated({
        gasUrl: apiUrl,
        sheetLang: currentLang,
        userEmail,
        dueWords,
        forceRefresh: forceRefresh || dueWords === null,
      });
    },
    [apiUrl, currentLang, userEmail]
  );

  const loadCards = useCallback(
    async (targetDueOnly = dueOnly, { forceRefresh = false } = {}) => {
      if (!apiUrl) {
        setQueue([]);
        setTotalInitial(0);
        setReviewedCount(0);
        setError('');
        setLastSyncedAt(null);
        setWrongAttemptsById({});
        resetCardPractice();
        return;
      }

      setLoading(true);
      setError('');
      setWrongAttemptsById({});
      resetCardPractice();
      setRequeuedWord('');

      try {
        const words = await getWords({
          lang: currentLang,
          dueOnly: targetDueOnly,
          forceRefresh,
        });
        setQueue(words);
        setTotalInitial(words.length);
        setReviewedCount(0);
        const meta = getWordsCacheMeta({ lang: currentLang });
        setLastSyncedAt(meta?.updatedAt || Date.now());
        syncExtensionDueWords();
      } catch (err) {
        setError(err.message || loadErrorRef.current);
        setQueue([]);
      } finally {
        setLoading(false);
      }
    },
    [apiUrl, currentLang, dueOnly, resetCardPractice, syncExtensionDueWords]
  );

  useEffect(() => {
    loadCards(dueOnly);
  }, [loadCards, dueOnly]);

  // Notify extension when a review session finishes and all GAS syncs have settled
  const sessionCompletedNotifiedRef = useRef(false);
  useEffect(() => {
    if (reviewedCount === 0 || queue.length > 0) {
      sessionCompletedNotifiedRef.current = false;
      return;
    }
    if (!loading && pendingSyncs === 0 && !sessionCompletedNotifiedRef.current) {
      sessionCompletedNotifiedRef.current = true;
      syncExtensionDueWords();
    }
  }, [reviewedCount, queue.length, loading, pendingSyncs, syncExtensionDueWords]);

  // Warn before closing tab if review syncs are still in flight
  useEffect(() => {
    if (pendingSyncs <= 0) return;
    const handleBeforeUnload = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [pendingSyncs]);

  const currentCard = queue[0] || null;
  const nextCard = queue[1] || null;

  // Pre-warm IPA cache for the next card in the review queue
  useEffect(() => {
    if (nextCard?.word && !nextCard.phonetic) {
      fetchPhonetic(nextCard.word, currentLang);
    }
  }, [nextCard?.id, nextCard?.word, nextCard?.phonetic, currentLang]);
  const currentWrongAttempts = currentCard
    ? wrongAttemptsById[currentCard.id] || 0
    : 0;
  const isFlipped = stage === 'back' || stage === 'rate';

  const commitReviewSync = useCallback(
    (entry) => {
      if (!entry) return;
      setPendingSyncs((c) => c + 1);
      setSyncError('');
      updateReview({
        id: entry.card.id,
        repetition: entry.sm2Result.repetition,
        interval: entry.sm2Result.interval,
        easeFactor: entry.sm2Result.easeFactor,
        nextReviewDate: entry.sm2Result.nextReviewDate,
        lastReviewedAt: entry.sm2Result.lastReviewedAt,
        quality: entry.quality,
        lang: entry.lang,
      })
        .then(() => {
          syncExtensionDueWords();
        })
        .catch((err) => {
          setSyncError(t.syncError(entry.card.word, err.message));
        })
        .finally(() => {
          setPendingSyncs((c) => Math.max(0, c - 1));
        });
    },
    [syncExtensionDueWords, t]
  );

  const flushPendingUndo = useCallback(() => {
    if (undoTimerRef.current !== null) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    const entry = pendingUndoRef.current;
    if (entry) {
      pendingUndoRef.current = null;
      setUndoEntry(null);
      commitReviewSync(entry);
    }
  }, [commitReviewSync]);

  useEffect(() => {
    return () => {
      if (undoTimerRef.current !== null) {
        clearTimeout(undoTimerRef.current);
        undoTimerRef.current = null;
      }
      const entry = pendingUndoRef.current;
      if (entry) {
        pendingUndoRef.current = null;
        updateReview({
          id: entry.card.id,
          repetition: entry.sm2Result.repetition,
          interval: entry.sm2Result.interval,
          easeFactor: entry.sm2Result.easeFactor,
          nextReviewDate: entry.sm2Result.nextReviewDate,
          lastReviewedAt: entry.sm2Result.lastReviewedAt,
          quality: entry.quality,
          lang: entry.lang,
        }).catch(() => {});
      }
    };
  }, []);

  const handleFlip = useCallback(() => {
    if (!currentCard) return;
    setStage((prev) => {
      if (prev === 'practice') return prev;
      if (prev === 'front') {
        return practicePassed || !spellingEnabled ? 'rate' : 'back';
      }
      return 'front';
    });
  }, [currentCard, practicePassed, spellingEnabled]);

  const handleSkipToRate = useCallback(() => {
    if (!currentCard) return;
    setStage('rate');
  }, [currentCard]);

  const handleChangeSpellingMode = useCallback(
    (nextMode) => {
      const saved = saveSpellingMode(nextMode);
      setSpellingModeState(saved);
      if (saved === SPELLING_MODES.OFF) {
        if (stage === 'back' || stage === 'practice') {
          setStage('rate');
        }
        return;
      }
      if (
        saved === SPELLING_MODES.FILL &&
        stage === 'practice' &&
        currentCard &&
        blankIndices.length === 0
      ) {
        const cardWrongCount = wrongAttemptsById[currentCard.id] || 0;
        setBlankIndices(pickRandomBlankIndices(currentCard.word, cardWrongCount));
      }
    },
    [stage, currentCard, blankIndices.length, wrongAttemptsById]
  );

  const startPractice = useCallback(() => {
    if (!currentCard) return;
    if (spellingMode === SPELLING_MODES.OFF) {
      setStage('rate');
      return;
    }
    if (spellingMode === SPELLING_MODES.FULL) {
      if (!String(currentCard.word || '').trim()) {
        setPracticePassed(true);
        setStage('rate');
        return;
      }
      setStage('practice');
      return;
    }
    const fillable = getFillableIndices(currentCard.word);
    if (fillable.length === 0) {
      setPracticePassed(true);
      setStage('rate');
      return;
    }
    const cardWrongCount = wrongAttemptsById[currentCard.id] || 0;
    setBlankIndices((prev) =>
      prev.length > 0
        ? prev
        : pickRandomBlankIndices(currentCard.word, cardWrongCount)
    );
    setStage('practice');
  }, [currentCard, spellingMode, wrongAttemptsById]);

  const handleWrongRequeue = useCallback(() => {
    if (!currentCard) return;
    stopSpeaking();
    setWrongAttemptsById((prev) => ({
      ...prev,
      [currentCard.id]: (prev[currentCard.id] || 0) + 1,
    }));
    setQueue((prev) => {
      if (prev.length <= 1) return [...prev];
      const [first, ...rest] = prev;
      return [...rest, first];
    });
    setRequeuedWord(currentCard.word);
    resetCardPractice();
  }, [currentCard, resetCardPractice]);

  const handlePracticeSuccess = useCallback(() => {
    if (currentCard?.word) {
      speakWord(currentCard.word, currentLang);
    }
    setPracticePassed(true);
    setStage('rate');
  }, [currentCard, currentLang]);

  const handleBackToCard = useCallback(() => {
    setStage('back');
  }, []);

  const handleUndoRating = useCallback(() => {
    if (undoTimerRef.current !== null) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    const entry = pendingUndoRef.current;
    if (!entry) return;
    pendingUndoRef.current = null;
    setUndoEntry(null);

    patchCachedWord({
      id: entry.card.id,
      patch: {
        repetition: entry.card.repetition,
        interval: entry.card.interval,
        easeFactor: entry.card.easeFactor,
        nextReviewDate: entry.card.nextReviewDate,
        lastReviewedAt: entry.card.lastReviewedAt,
      },
      lang: entry.lang,
    });
    syncExtensionDueWords();

    setQueue(entry.previousQueue);
    setReviewedCount(entry.previousReviewedCount);
    setPracticePassed(entry.previousPracticePassed);
    setStage('rate');
    setRequeuedWord('');
  }, [syncExtensionDueWords]);

  const handleRate = useCallback(
    (quality) => {
      if (!currentCard) return;

      flushPendingUndo();

      const sm2Result = calculateSM2(currentCard, quality);
      const sm2Patch = {
        repetition: sm2Result.repetition,
        interval: sm2Result.interval,
        easeFactor: sm2Result.easeFactor,
        nextReviewDate: sm2Result.nextReviewDate,
        lastReviewedAt: sm2Result.lastReviewedAt,
      };
      const updatedCard = {
        ...currentCard,
        ...sm2Patch,
      };

      const entry = {
        card: currentCard,
        sm2Result,
        quality,
        lang: currentLang,
        previousQueue: queue,
        previousReviewedCount: reviewedCount,
        previousPracticePassed: practicePassed,
      };

      stopSpeaking();
      patchCachedWord({
        id: currentCard.id,
        patch: sm2Patch,
        lang: currentLang,
      });
      syncExtensionDueWords();

      resetCardPractice();
      setReviewedCount((prev) => prev + 1);

      if (quality === RATING.AGAIN) {
        setQueue((prev) => {
          const rest = prev.slice(1);
          return [...rest, updatedCard];
        });
        setRequeuedWord(currentCard.word);
      } else {
        setQueue((prev) => prev.slice(1));
        setRequeuedWord('');
      }

      pendingUndoRef.current = entry;
      setUndoEntry(entry);
      undoTimerRef.current = setTimeout(() => {
        undoTimerRef.current = null;
        const latest = pendingUndoRef.current;
        if (latest === entry) {
          pendingUndoRef.current = null;
          setUndoEntry(null);
          commitReviewSync(entry);
        }
      }, 5000);
    },
    [
      commitReviewSync,
      currentCard,
      currentLang,
      flushPendingUndo,
      practicePassed,
      queue,
      resetCardPractice,
      reviewedCount,
      syncExtensionDueWords,
    ]
  );

  useReviewShortcuts({
    currentCard,
    currentLang,
    loading,
    stage,
    onFlip: handleFlip,
    onStartPractice: startPractice,
    onRate: handleRate,
  });

  const completedUnique = Math.max(0, totalInitial - queue.length);
  const progressPercent =
    totalInitial > 0
      ? Math.min(100, Math.round((completedUnique / totalInitial) * 100))
      : 0;

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <ReviewToolbar
        t={t}
        currentLang={currentLang}
        uiLang={uiLang}
        dueOnly={dueOnly}
        spellingMode={spellingMode}
        lastSyncedAt={lastSyncedAt}
        loading={loading}
        apiUrl={apiUrl}
        onChangeDueOnly={(val) => {
          flushPendingUndo();
          setDueOnly(val);
        }}
        onChangeSpellingMode={handleChangeSpellingMode}
        onReload={() => {
          flushPendingUndo();
          loadCards(dueOnly, { forceRefresh: true });
        }}
      />

      {apiUrl && !loading && totalInitial > 0 && (
        <ReviewProgress
          t={t}
          remainingCount={queue.length}
          reviewedCount={reviewedCount}
          pendingSyncs={pendingSyncs}
          progressPercent={progressPercent}
        />
      )}

      <ReviewNotices
        requeuedWord={requeuedWord}
        syncError={syncError}
        undoWord={undoEntry?.card?.word || ''}
        onUndoRating={handleUndoRating}
        t={t}
      />

      {!apiUrl ? (
        <ReviewNoApiState t={t} onOpenSettings={onOpenSettings} />
      ) : loading ? (
        <ReviewLoadingState t={t} />
      ) : error ? (
        <ReviewErrorState
          error={error}
          t={t}
          onRetry={() => loadCards(dueOnly, { forceRefresh: true })}
        />
      ) : currentCard ? (
        <AnimatePresence mode="wait">
          <motion.div
            key={`${currentCard.id}:${stage === 'practice' ? 'practice' : 'card'}`}
            initial={{ opacity: 0, y: 12, scale: 0.99 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.99 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className="space-y-5"
          >
            {stage === 'practice' ? (
              <WordFillPractice
                card={currentCard}
                lang={currentLang}
                uiLang={uiLang}
                mode={spellingMode}
                wrongAttempts={currentWrongAttempts}
                blankIndices={blankIndices}
                onWrongRequeue={handleWrongRequeue}
                onSuccess={handlePracticeSuccess}
                onBackToCard={handleBackToCard}
              />
            ) : (
              <>
                <Flashcard
                  card={currentCard}
                  isFlipped={isFlipped}
                  onFlip={handleFlip}
                  lang={currentLang}
                  uiLang={uiLang}
                />
                {stage === 'rate' && practicePassed && (
                  <motion.div
                    role="status"
                    initial={{ opacity: 0, y: 6, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                    className="flex items-center justify-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-800"
                  >
                    <CheckCircle2
                      className="h-4 w-4 shrink-0 text-emerald-600"
                      aria-hidden="true"
                    />
                    <span>
                      {currentWrongAttempts > 0
                        ? t.practicePassedWithRetries(currentWrongAttempts)
                        : t.practicePassed}
                    </span>
                  </motion.div>
                )}
                <ReviewControls
                  card={currentCard}
                  isFlipped={isFlipped}
                  stage={stage}
                  onFlip={handleFlip}
                  onStartPractice={startPractice}
                  onSkipToRate={handleSkipToRate}
                  onRate={handleRate}
                  uiLang={uiLang}
                />
              </>
            )}
          </motion.div>
        </AnimatePresence>
      ) : (
        <ReviewDoneState
          totalInitial={totalInitial}
          dueOnly={dueOnly}
          t={t}
          onReviewAll={() => setDueOnly(false)}
          onCheckAgain={() => loadCards(dueOnly, { forceRefresh: true })}
        />
      )}
    </div>
  );
}
