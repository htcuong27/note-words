import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { m } from 'motion/react';
import { CheckCircle2, PenLine } from 'lucide-react';
import ClozePassagePractice from '../components/ClozePassagePractice';
import Flashcard from '../components/Flashcard';
import MiniDrillModal from '../components/MiniDrillModal';
import NuanceComparisonModal from '../components/NuanceComparisonModal';
import QuickEditWordModal from '../components/QuickEditWordModal';
import ReviewControls from '../components/ReviewControls';
import SentenceProductionPractice from '../components/SentenceProductionPractice';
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
  editWord,
  enqueueReviewOutbox,
  flushReviewOutbox,
  getCachedDueWords,
  getPendingReviewOutbox,
  getStats,
  getWords,
  getWordsCacheMeta,
  isRetryableSyncError,
  patchCachedWord,
  removeReviewOutboxItem,
  updateReview,
  updateReviewsBatch,
} from '../utils/api';
import { isD1SyncActive } from '../utils/d1Sync';
import {
  notifyExtensionReviewUpdated,
  subscribeExtensionReviewUpdated,
} from '../utils/extensionBridge';
import { RATING, calculateSM2, isWordDue } from '../utils/sm2';
import { getTranslations } from '../utils/i18n';
import { fetchPhonetic } from '../utils/phonetics';
import { speakWord, stopSpeaking } from '../utils/speech';
import { selectPassageWords } from '../utils/clozePassage';
import {
  SPELLING_MODES,
  STUDY_MODES,
  getFillableIndices,
  getRecallFirst,
  getSpellingMode,
  getStudyMode,
  pickRandomBlankIndices,
  setRecallFirst as saveRecallFirst,
  setSpellingMode as saveSpellingMode,
  setStudyMode as saveStudyMode,
} from '../utils/wordFill';

function parseHashFilter() {
  const hash = String(window.location.hash || '');
  const qIdx = hash.indexOf('?');
  if (qIdx === -1) return '';
  const params = new URLSearchParams(hash.slice(qIdx + 1));
  return params.get('filter') || '';
}

export default function ReviewPage({
  apiUrl,
  syncBackend = 'gas',
  currentLang,
  uiLang = 'vi',
  userEmail = '',
  isActive = true,
  onOpenSettings,
}) {
  const hasBackend = Boolean(apiUrl) || syncBackend === 'd1' || isD1SyncActive();
  const [dueOnly, setDueOnly] = useState(true);
  const [studyMode, setStudyModeState] = useState(() => getStudyMode());
  const [spellingMode, setSpellingModeState] = useState(() => getSpellingMode());
  const [recallFirst, setRecallFirstState] = useState(() => getRecallFirst());
  const [specialFilter, setSpecialFilter] = useState(() => parseHashFilter()); // '' | 'leech' | 'cluster'
  const [leechIds, setLeechIds] = useState([]);
  const [sessionWeakWords, setSessionWeakWords] = useState([]);
  const [wrapUpWords, setWrapUpWords] = useState(null);
  const [sentenceProdCard, setSentenceProdCard] = useState(null);
  const [nuanceCard, setNuanceCard] = useState(null);
  const [practiceHintsMeta, setPracticeHintsMeta] = useState({ hintsUsed: 0, gaveUp: false });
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
  const [outboxCount, setOutboxCount] = useState(0);
  const [retryingOutbox, setRetryingOutbox] = useState(false);
  const [requeuedWord, setRequeuedWord] = useState('');
  const [lastSyncedAt, setLastSyncedAt] = useState(null);
  const [undoEntry, setUndoEntry] = useState(null);
  const [quickEditOpen, setQuickEditOpen] = useState(false);
  const [quickDrillOpen, setQuickDrillOpen] = useState(false);
  const [toolbarOptionsOpen, setToolbarOptionsOpen] = useState(false);

  const undoTimerRef = useRef(null);
  const pendingUndoRef = useRef(null);
  const retryTimerRef = useRef(null);
  const reviewedCountRef = useRef(reviewedCount);
  reviewedCountRef.current = reviewedCount;

  const translations = getTranslations(uiLang);
  const t = translations.review;
  const listT = translations.list;
  const loadErrorRef = useRef(t.loadError);
  loadErrorRef.current = t.loadError;

  const resetCardPractice = useCallback(() => {
    setStage('front');
    setBlankIndices([]);
    setPracticePassed(false);
    setPracticeHintsMeta({ hintsUsed: 0, gaveUp: false });
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      const f = parseHashFilter();
      setSpecialFilter(f);
      if (f) {
        setWrapUpWords(null);
        setSentenceProdCard(null);
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const syncExtensionDueWords = useCallback(
    ({ forceRefresh = false } = {}) => {
      if (!hasBackend) return;
      const dueWords = getCachedDueWords({ lang: currentLang, url: apiUrl });
      notifyExtensionReviewUpdated({
        gasUrl: apiUrl,
        sheetLang: currentLang,
        userEmail,
        dueWords,
        forceRefresh: forceRefresh || dueWords === null,
      });
    },
    [hasBackend, apiUrl, currentLang, userEmail]
  );

  const flushOutboxNow = useCallback(async () => {
    if (!hasBackend) {
      setOutboxCount(0);
      return;
    }
    const queued = getPendingReviewOutbox({ lang: currentLang });
    setOutboxCount(queued.length);
    if (queued.length === 0) return;

    setRetryingOutbox(true);
    try {
      const result = await flushReviewOutbox({
        lang: currentLang,
        onItemSynced: () => {
          syncExtensionDueWords();
        },
      });
      setOutboxCount(result.remaining);
      if (result.remaining === 0) {
        setSyncError('');
      } else if (result.lastError) {
        setSyncError(result.lastError.message || '');
      }
    } finally {
      setRetryingOutbox(false);
    }
  }, [hasBackend, currentLang, syncExtensionDueWords]);

  const loadCards = useCallback(
    async (targetDueOnly = dueOnly, { forceRefresh = false } = {}) => {
      if (!hasBackend) {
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
        // Flush any queued offline/unsettled reviews BEFORE pulling fresh cards from cloud
        if (
          (typeof navigator === 'undefined' || navigator.onLine !== false) &&
          getPendingReviewOutbox({ lang: currentLang }).length > 0
        ) {
          await flushOutboxNow();
        }

        const shouldFetchAll = !targetDueOnly || Boolean(specialFilter);
        const [words, remoteStats] = await Promise.all([
          getWords({
            lang: currentLang,
            dueOnly: shouldFetchAll ? false : true,
            forceRefresh,
            onRevalidated: (freshWords) => {
              const meta = getWordsCacheMeta({ lang: currentLang });
              setLastSyncedAt(meta?.updatedAt || Date.now());
              // Only replace the active queue if user has not started answering cards yet
              if (reviewedCountRef.current === 0 && !specialFilter) {
                setQueue(freshWords);
                setTotalInitial(freshWords.length);
              }
              syncExtensionDueWords();
            },
          }),
          getStats({ lang: currentLang, days: 90 }).catch(() => null),
        ]);

        const fetchedLeechIds = Array.isArray(remoteStats?.leeches)
          ? remoteStats.leeches.map((entry) => entry.wordId).filter(Boolean)
          : [];
        setLeechIds(fetchedLeechIds);

        let finalQueue = words;
        if (specialFilter === 'leech') {
          const idSet = new Set(fetchedLeechIds);
          finalQueue = words.filter((w) => idSet.has(w.id));
        } else if (specialFilter === 'cluster') {
          try {
            const raw = sessionStorage.getItem('NOTE_WORD_CLUSTER_FILTER');
            const parsed = raw ? JSON.parse(raw) : [];
            const idSet = new Set(Array.isArray(parsed) ? parsed : []);
            finalQueue = words.filter((w) => idSet.has(w.id));
          } catch {
            finalQueue = words;
          }
        }

        setQueue(finalQueue);
        setTotalInitial(finalQueue.length);
        setReviewedCount(0);
        setSessionWeakWords([]);
        setWrapUpWords(null);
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
    [hasBackend, currentLang, dueOnly, specialFilter, resetCardPractice, syncExtensionDueWords, flushOutboxNow]
  );

  useEffect(() => {
    loadCards(dueOnly);
  }, [loadCards, dueOnly]);

  // Keep queue in sync if user rates a card in the Chrome Extension popup
  useEffect(() => {
    if (!hasBackend) return;
    return subscribeExtensionReviewUpdated(({ id, patch }) => {
      if (!id || !patch) return;
      setQueue((prev) => {
        if (!prev.some((card) => card.id === id)) return prev;
        if (dueOnly && !isWordDue(patch)) {
          return prev.filter((card) => card.id !== id);
        }
        return prev.map((card) =>
          card.id === id ? { ...card, ...patch } : card
        );
      });
    });
  }, [hasBackend, dueOnly]);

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

  // Warn before closing tab if review syncs or a 5s undo window are still pending
  useEffect(() => {
    const hasPending = pendingSyncs > 0 || Boolean(undoEntry);
    if (!hasPending) return;
    const handleBeforeUnload = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [pendingSyncs, undoEntry]);

  // Auto-flush pending offline reviews when coming back online
  useEffect(() => {
    if (!hasBackend) {
      setOutboxCount(0);
      return;
    }
    setOutboxCount(getPendingReviewOutbox({ lang: currentLang }).length);

    const handleOnline = () => {
      flushOutboxNow();
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [hasBackend, currentLang, flushOutboxNow]);

  const currentCard = queue[0] || null;
  const nextCard = queue[1] || null;

  // Pre-warm IPA cache for the next card in the review queue
  useEffect(() => {
    if (nextCard?.word && !nextCard.phonetic) {
      fetchPhonetic(nextCard.word, currentLang);
    }
  }, [nextCard?.id, nextCard?.word, nextCard?.phonetic, currentLang]);

  // Auto-pronounce current word when arriving at a card in Listening / Dictation mode
  useEffect(() => {
    if (
      isActive &&
      studyMode === STUDY_MODES.LISTENING &&
      stage === 'front' &&
      currentCard?.word
    ) {
      speakWord(currentCard.word, currentLang);
    }
  }, [isActive, studyMode, stage, currentCard?.id, currentCard?.word, currentLang]);
  const currentWrongAttempts = currentCard
    ? wrongAttemptsById[currentCard.id] || 0
    : 0;
  const isFlipped = stage === 'back' || stage === 'rate';

  const commitReviewSync = useCallback(
    (entry) => {
      if (!entry) return Promise.resolve();
      const outboxPayload = {
        id: entry.card.id,
        word: entry.card.word,
        repetition: entry.sm2Result.repetition,
        interval: entry.sm2Result.interval,
        easeFactor: entry.sm2Result.easeFactor,
        nextReviewDate: entry.sm2Result.nextReviewDate,
        lastReviewedAt: entry.sm2Result.lastReviewedAt,
        quality: entry.quality,
        lang: entry.lang,
      };
      // Persist to local outbox before sending so tab close or offline drop never loses progress,
      // without surfacing the offline banner unless the request actually fails.
      enqueueReviewOutbox(outboxPayload);

      setPendingSyncs((c) => c + 1);
      setSyncError('');
      return updateReview({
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
          const remaining = removeReviewOutboxItem({
            id: entry.card.id,
            lang: entry.lang,
          });
          setOutboxCount((prev) => (prev > 0 ? remaining.length : 0));
          syncExtensionDueWords();
        })
        .catch((err) => {
          if (err?.code !== 'UNAUTHORIZED' && !isRetryableSyncError(err)) {
            removeReviewOutboxItem({
              id: entry.card.id,
              lang: entry.lang,
            });
          }
          setOutboxCount(
            getPendingReviewOutbox({ lang: entry.lang }).length
          );
          setSyncError(t.syncError(entry.card.word, err.message));
          if (err?.code === 'LOCK_TIMEOUT') {
            if (retryTimerRef.current !== null) {
              clearTimeout(retryTimerRef.current);
            }
            retryTimerRef.current = setTimeout(() => {
              retryTimerRef.current = null;
              flushOutboxNow();
            }, 1500);
          }
        })
        .finally(() => {
          setPendingSyncs((c) => Math.max(0, c - 1));
        });
    },
    [flushOutboxNow, syncExtensionDueWords, t]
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
      return commitReviewSync(entry);
    }
    return Promise.resolve();
  }, [commitReviewSync]);

  // Persist & keepalive-flush any pending undo entry on pagehide or unmount
  useEffect(() => {
    const flushForExit = () => {
      if (undoTimerRef.current !== null) {
        clearTimeout(undoTimerRef.current);
        undoTimerRef.current = null;
      }
      const entry = pendingUndoRef.current;
      if (!entry) return;
      pendingUndoRef.current = null;
      enqueueReviewOutbox({
        id: entry.card.id,
        word: entry.card.word,
        repetition: entry.sm2Result.repetition,
        interval: entry.sm2Result.interval,
        easeFactor: entry.sm2Result.easeFactor,
        nextReviewDate: entry.sm2Result.nextReviewDate,
        lastReviewedAt: entry.sm2Result.lastReviewedAt,
        quality: entry.quality,
        lang: entry.lang,
      });
      updateReview({
        id: entry.card.id,
        repetition: entry.sm2Result.repetition,
        interval: entry.sm2Result.interval,
        easeFactor: entry.sm2Result.easeFactor,
        nextReviewDate: entry.sm2Result.nextReviewDate,
        lastReviewedAt: entry.sm2Result.lastReviewedAt,
        quality: entry.quality,
        lang: entry.lang,
        keepalive: true,
      })
        .then(() => {
          removeReviewOutboxItem({
            id: entry.card.id,
            lang: entry.lang,
          });
        })
        .catch(() => {});
    };

    window.addEventListener('pagehide', flushForExit);
    return () => {
      window.removeEventListener('pagehide', flushForExit);
      if (retryTimerRef.current !== null) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      flushForExit();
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

  const handleChangeStudyMode = useCallback((nextMode) => {
    const saved = saveStudyMode(nextMode);
    setStudyModeState(saved);
    setWrapUpWords(null);
    setSentenceProdCard(null);
  }, []);

  const handleChangeRecallFirst = useCallback((enabled) => {
    const saved = saveRecallFirst(enabled);
    setRecallFirstState(saved);
  }, []);

  const handleSavePassageResults = useCallback(
    async (results, { stayInPassage = false, keepMode = false } = {}) => {
      if (!Array.isArray(results) || results.length === 0) {
        setWrapUpWords(null);
        return;
      }
      const byId = new Map(queue.map((c) => [c.id, c]));
      if (Array.isArray(wrapUpWords)) {
        for (const w of wrapUpWords) byId.set(w.id, w);
      }

      const batchItems = [];
      const touchedIds = new Set();
      for (const r of results) {
        const card = byId.get(r.wordId);
        if (!card) continue;
        const quality = r.quality || RATING.GOOD;
        const sm2Result = calculateSM2(card, quality);
        const sm2Patch = {
          repetition: sm2Result.repetition,
          interval: sm2Result.interval,
          easeFactor: sm2Result.easeFactor,
          nextReviewDate: sm2Result.nextReviewDate,
          lastReviewedAt: sm2Result.lastReviewedAt,
        };
        const item = {
          id: card.id,
          word: card.word,
          repetition: sm2Result.repetition,
          interval: sm2Result.interval,
          easeFactor: sm2Result.easeFactor,
          nextReviewDate: sm2Result.nextReviewDate,
          lastReviewedAt: sm2Result.lastReviewedAt,
          quality,
          lang: currentLang,
        };
        enqueueReviewOutbox(item);
        patchCachedWord({ id: card.id, patch: sm2Patch, lang: currentLang });
        batchItems.push(item);
        touchedIds.add(card.id);
      }

      if (batchItems.length > 0) {
        setPendingSyncs((c) => c + 1);
        setSyncError('');
        try {
          const { syncedIds, failedItems } = await updateReviewsBatch({
            reviews: batchItems,
            lang: currentLang,
          });
          for (const id of syncedIds) {
            removeReviewOutboxItem({ id, lang: currentLang });
          }
          let firstRetryableErr = null;
          for (const failed of failedItems) {
            const err = failed.error;
            if (err?.code !== 'UNAUTHORIZED' && !isRetryableSyncError(err)) {
              removeReviewOutboxItem({ id: failed.item.id, lang: currentLang });
            } else if (!firstRetryableErr) {
              firstRetryableErr = failed;
            }
          }
          setOutboxCount(getPendingReviewOutbox({ lang: currentLang }).length);
          if (firstRetryableErr) {
            setSyncError(
              t.syncError(
                firstRetryableErr.item.word || '',
                firstRetryableErr.error?.message || ''
              )
            );
          }
        } finally {
          setPendingSyncs((c) => Math.max(0, c - 1));
        }
      }

      const remainingAfterCount = queue.filter((c) => !touchedIds.has(c.id)).length;
      syncExtensionDueWords();
      if (wrapUpWords) {
        setWrapUpWords(null);
        setSessionWeakWords([]);
      } else {
        setQueue((prev) => prev.filter((c) => !touchedIds.has(c.id)));
        setReviewedCount((prev) => prev + touchedIds.size);
        if (!keepMode && !(stayInPassage && remainingAfterCount > 0)) {
          setStudyModeState(saveStudyMode(STUDY_MODES.STANDARD));
        }
      }
    },
    [queue, wrapUpWords, currentLang, syncExtensionDueWords, t]
  );

  const handleQuickEditSave = useCallback(
    async ({ id, word, meaning, context, partOfSpeech, phonetic }) => {
      const updated = await editWord({
        id,
        word,
        meaning,
        context,
        partOfSpeech,
        phonetic,
        lang: currentLang,
      });
      setQueue((prev) =>
        prev.map((card) => (card.id === id ? { ...card, ...updated } : card))
      );
      syncExtensionDueWords();
    },
    [currentLang, syncExtensionDueWords]
  );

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

  const handlePracticeSuccess = useCallback(
    (meta = { hintsUsed: 0, gaveUp: false }) => {
      if (currentCard?.word && !meta?.spoken) {
        speakWord(currentCard.word, currentLang);
      }
      setPracticeHintsMeta(meta || { hintsUsed: 0, gaveUp: false });
      setPracticePassed(true);
      setStage('rate');
    },
    [currentCard, currentLang]
  );

  // Recall-First: auto-enter practice stage on arriving at a new card
  useEffect(() => {
    if (
      !recallFirst ||
      !spellingEnabled ||
      studyMode === STUDY_MODES.PASSAGE ||
      stage !== 'front' ||
      !currentCard ||
      practicePassed ||
      wrapUpWords ||
      sentenceProdCard
    ) {
      return;
    }
    startPractice();
  }, [
    recallFirst,
    spellingEnabled,
    studyMode,
    stage,
    currentCard,
    practicePassed,
    wrapUpWords,
    sentenceProdCard,
    startPractice,
  ]);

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

      if (quality === RATING.AGAIN || quality === RATING.HARD) {
        setSessionWeakWords((prev) =>
          prev.some((w) => w.id === currentCard.id)
            ? prev
            : [...prev, updatedCard]
        );
      }

      if (quality === RATING.AGAIN) {
        setQueue((prev) => {
          const rest = prev.slice(1);
          const insertAt = Math.min(rest.length, 3);
          return [...rest.slice(0, insertAt), updatedCard, ...rest.slice(insertAt)];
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
    studyMode,
    isActive,
    disabled: quickEditOpen || quickDrillOpen || toolbarOptionsOpen,
    canUndo: Boolean(undoEntry),
    onFlip: handleFlip,
    onStartPractice: startPractice,
    onRate: handleRate,
    onUndo: handleUndoRating,
    onQuickEdit: () => setQuickEditOpen(true),
  });

  const passageWords = useMemo(
    () =>
      studyMode === STUDY_MODES.PASSAGE
        ? selectPassageWords(queue, {
            count: 5,
            prioritizeLeeches: true,
            leechIds,
          })
        : [],
    [studyMode, queue, leechIds]
  );

  const completedUnique = Math.max(0, totalInitial - queue.length);
  const progressPercent =
    totalInitial > 0
      ? Math.min(100, Math.round((completedUnique / totalInitial) * 100))
      : 0;

  return (
    <div className="mx-auto max-w-2xl space-y-4 sm:space-y-5">
      <ReviewToolbar
        t={t}
        currentLang={currentLang}
        uiLang={uiLang}
        dueOnly={dueOnly}
        studyMode={studyMode}
        spellingMode={spellingMode}
        recallFirst={recallFirst}
        lastSyncedAt={lastSyncedAt}
        loading={loading}
        apiUrl={hasBackend ? apiUrl || 'd1' : ''}
        canQuickDrill={queue.length > 0}
        onOptionsOpenChange={setToolbarOptionsOpen}
        onOpenQuickDrill={() => {
          flushPendingUndo();
          setQuickDrillOpen(true);
        }}
        onChangeDueOnly={(val) => {
          flushPendingUndo();
          setDueOnly(val);
        }}
        onChangeStudyMode={handleChangeStudyMode}
        onChangeSpellingMode={handleChangeSpellingMode}
        onChangeRecallFirst={handleChangeRecallFirst}
        onReload={async () => {
          await flushPendingUndo();
          loadCards(dueOnly, { forceRefresh: true });
        }}
      />

      {specialFilter && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-950">
          <span>
            {specialFilter === 'leech'
              ? t.leechFilterBanner(queue.length)
              : t.clusterFilterBanner(queue.length)}
          </span>
          <button
            type="button"
            onClick={() => {
              setSpecialFilter('');
              window.location.hash = '#/review';
            }}
            className="cursor-pointer rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-xs font-semibold text-stone-800 hover:bg-stone-50"
          >
            {t.exitSpecialFilterBtn}
          </button>
        </div>
      )}

      {hasBackend && !loading && totalInitial > 0 && (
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
        outboxCount={outboxCount}
        retryingOutbox={retryingOutbox}
        onRetrySync={flushOutboxNow}
        undoWord={undoEntry?.card?.word || ''}
        onUndoRating={handleUndoRating}
        t={t}
      />

      {!hasBackend ? (
        <ReviewNoApiState t={t} onOpenSettings={onOpenSettings} />
      ) : loading ? (
        <ReviewLoadingState t={t} />
      ) : error ? (
        <ReviewErrorState
          error={error}
          t={t}
          onRetry={() => loadCards(dueOnly, { forceRefresh: true })}
        />
      ) : wrapUpWords ? (
        <ClozePassagePractice
          words={wrapUpWords}
          lang={currentLang}
          uiLang={uiLang}
          remainingCount={0}
          onSaveResults={handleSavePassageResults}
          onBack={() => setWrapUpWords(null)}
        />
      ) : sentenceProdCard ? (
        <SentenceProductionPractice
          targetWords={[sentenceProdCard]}
          lang={currentLang}
          uiLang={uiLang}
          onSaved={(updated) => {
            if (!updated?.id) return;
            setQueue((prev) =>
              prev.map((c) => (c.id === updated.id ? { ...c, ...updated } : c))
            );
          }}
          onBack={() => setSentenceProdCard(null)}
        />
      ) : studyMode === STUDY_MODES.PASSAGE && passageWords.length > 0 ? (
        <ClozePassagePractice
          words={passageWords}
          lang={currentLang}
          uiLang={uiLang}
          remainingCount={Math.max(0, queue.length - passageWords.length)}
          onSaveResults={handleSavePassageResults}
          onBack={() => handleChangeStudyMode(STUDY_MODES.STANDARD)}
        />
      ) : currentCard ? (
        <m.div
          key={`${currentCard.id}:${stage === 'practice' ? 'practice' : 'card'}`}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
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
                studyMode={studyMode}
                onQuickEdit={() => setQuickEditOpen(true)}
                onCompareNuance={(c) => setNuanceCard(c)}
              />
              {stage === 'rate' && practicePassed && (
                <m.div
                  role="status"
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                  className="flex flex-wrap items-center justify-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-800"
                >
                  <CheckCircle2
                    className="h-4 w-4 shrink-0 text-emerald-600"
                    aria-hidden="true"
                  />
                  <span>
                    {practiceHintsMeta.hintsUsed > 0
                      ? t.suggestedHardNotice
                      : currentWrongAttempts > 0
                        ? t.practicePassedWithRetries(currentWrongAttempts)
                        : t.practicePassed}
                  </span>
                </m.div>
              )}
              <ReviewControls
                card={currentCard}
                isFlipped={isFlipped}
                stage={stage}
                onFlip={handleFlip}
                onStartPractice={startPractice}
                onSkipToRate={handleSkipToRate}
                onRate={handleRate}
                suggestedQuality={
                  stage === 'rate' && practiceHintsMeta.hintsUsed > 0
                    ? RATING.HARD
                    : null
                }
                uiLang={uiLang}
              />
              {isFlipped && (
                <div className="flex justify-center">
                  <button
                    type="button"
                    onClick={() => setSentenceProdCard(currentCard)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                  >
                    <PenLine className="h-3.5 w-3.5 text-blue-700" aria-hidden="true" />
                    <span>{t.sentenceProdBtn}</span>
                  </button>
                </div>
              )}
            </>
          )}
        </m.div>
      ) : (
        <ReviewDoneState
          totalInitial={totalInitial}
          dueOnly={dueOnly}
          weakCount={sessionWeakWords.length}
          onStartWrapUp={() => setWrapUpWords(sessionWeakWords.slice(0, 6))}
          t={t}
          onReviewAll={() => setDueOnly(false)}
          onCheckAgain={() => loadCards(dueOnly, { forceRefresh: true })}
        />
      )}

      <NuanceComparisonModal
        open={Boolean(nuanceCard)}
        words={nuanceCard ? [nuanceCard] : []}
        lang={currentLang}
        uiLang={uiLang}
        onClose={() => setNuanceCard(null)}
      />

      <QuickEditWordModal
        card={currentCard}
        open={quickEditOpen}
        onClose={() => setQuickEditOpen(false)}
        onSave={handleQuickEditSave}
        t={t}
        listT={listT}
      />

      <MiniDrillModal
        open={quickDrillOpen}
        words={queue}
        lang={currentLang}
        uiLang={uiLang}
        onSaveResults={(payload) => handleSavePassageResults(payload, { keepMode: true })}
        onClose={() => setQuickDrillOpen(false)}
      />
    </div>
  );
}
