import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AlertCircle,
  ArrowUpDown,
  CheckCircle2,
  GitCompareArrows,
  List,
  Loader2,
  Palette,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Undo2,
} from 'lucide-react';
import AddWordModal from '../components/AddWordModal';
import ImportExportModal from '../components/ImportExportModal';
import NuanceComparisonModal from '../components/NuanceComparisonModal';
import NuanceQuizPractice from '../components/NuanceQuizPractice';
import SynonymClustersView from '../components/SynonymClustersView';
import WordTable from '../components/WordTable';
import {
  addWord,
  backfillPartOfSpeech,
  batchAddWords,
  cleanWordText,
  deleteWord,
  editWord,
  getStats,
  getWords,
  getWordsCacheMeta,
  normalizeWordKey,
} from '../utils/api';
import { subscribeExtensionReviewUpdated } from '../utils/extensionBridge';
import { parsePartOfSpeech } from '../utils/partOfSpeech';
import { getTodayDateString, isWordDue } from '../utils/sm2';
import { formatCacheAge, getTranslations } from '../utils/i18n';
import {
  ROLE_ORDER,
  ROLE_STYLES,
  getShowSentenceStructure,
  setShowSentenceStructure,
} from '../utils/sentenceStructure';

export default function VocabularyListPage({
  apiUrl,
  currentLang,
  uiLang = 'vi',
  onOpenSettings,
}) {
  const [words, setWords] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState('all'); // 'all' | 'due' | 'overdue' | 'new' | 'learning' | 'mastered' | 'leech'
  const [viewMode, setViewMode] = useState('table'); // 'table' | 'synonyms'
  const [leechWordIds, setLeechWordIds] = useState(() => new Set());
  const [nuanceWords, setNuanceWords] = useState(null);
  const [quizState, setQuizState] = useState(null); // null | { words, aiQuestions }
  const [posFilter, setPosFilter] = useState('all'); // 'all' | 'n' | 'v' | 'adj' | 'adv' | 'other'
  const [sortBy, setSortBy] = useState('newest'); // 'newest' | 'dueSoon' | 'az'
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [lastSyncedAt, setLastSyncedAt] = useState(null);
  const [pendingDelete, setPendingDelete] = useState(null);
  const [backfillState, setBackfillState] = useState(null); // null | { running, done, total, updated, notice }
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [importExportOpen, setImportExportOpen] = useState(false);
  const [addedNotice, setAddedNotice] = useState('');
  const [showStructure, setShowStructure] = useState(() =>
    getShowSentenceStructure()
  );
  const deleteTimerRef = useRef(null);
  const pendingDeleteRef = useRef(null);
  const addedNoticeTimerRef = useRef(null);

  const translations = getTranslations(uiLang);
  const t = translations.list;
  const importExportT = translations.importExport;
  const structT = translations.sentenceStructure;
  const loadErrRef = useRef(t.loadErr);
  loadErrRef.current = t.loadErr;
  const wordsRef = useRef(words);
  wordsRef.current = words;
  const deferredSearchQuery = useDeferredValue(searchQuery);

  const loadAllWords = useCallback(
    async ({ forceRefresh = false } = {}) => {
      if (!apiUrl) {
        setWords([]);
        setError('');
        setLastSyncedAt(null);
        return;
      }

      setLoading(true);
      setError('');
      try {
        const data = await getWords({
          lang: currentLang,
          dueOnly: false,
          forceRefresh,
          onRevalidated: (freshData) => {
            setWords(freshData);
            const meta = getWordsCacheMeta({ lang: currentLang });
            setLastSyncedAt(meta?.updatedAt || Date.now());
          },
        });
        setWords(data);
        const meta = getWordsCacheMeta({ lang: currentLang });
        setLastSyncedAt(meta?.updatedAt || Date.now());
      } catch (err) {
        setError(err.message || loadErrRef.current);
      } finally {
        setLoading(false);
      }
    },
    [apiUrl, currentLang]
  );

  useEffect(() => {
    loadAllWords();
  }, [loadAllWords]);

  // Fetch leech IDs quietly from server stats
  useEffect(() => {
    if (!apiUrl) {
      setLeechWordIds(new Set());
      return;
    }
    let cancelled = false;
    getStats({ lang: currentLang, days: 90 })
      .then((res) => {
        if (cancelled) return;
        const list = Array.isArray(res?.leeches) ? res.leeches : [];
        setLeechWordIds(new Set(list.map((entry) => entry.wordId).filter(Boolean)));
      })
      .catch(() => {
        if (!cancelled) setLeechWordIds(new Set());
      });
    return () => {
      cancelled = true;
    };
  }, [apiUrl, currentLang]);

  // Sync live updates when user rates a word in the Chrome Extension popup
  useEffect(() => {
    if (!apiUrl) return;
    return subscribeExtensionReviewUpdated(({ id, patch }) => {
      if (!id || !patch) return;
      setWords((prev) =>
        prev.map((item) => (item.id === id ? { ...item, ...patch } : item))
      );
    });
  }, [apiUrl]);

  const filterCounts = useMemo(() => {
    const today = getTodayDateString();
    let due = 0;
    let overdue = 0;
    let newWords = 0;
    let learning = 0;
    let mastered = 0;
    let leech = 0;
    for (const w of words) {
      if (isWordDue(w)) due += 1;
      if (leechWordIds.has(w.id)) leech += 1;
      const nextDate = String(w.nextReviewDate || '').slice(0, 10);
      if (nextDate && nextDate < today) overdue += 1;
      const rep = Number(w.repetition) || 0;
      const interval = Number(w.interval) || 0;
      if (rep === 0) newWords += 1;
      else if (interval >= 21) mastered += 1;
      else learning += 1;
    }
    return { due, overdue, newWords, learning, mastered, leech };
  }, [words, leechWordIds]);
  const dueCount = filterCounts.due;

  const isEnglishSheet = useMemo(() => {
    const l = String(currentLang || '').trim().toLowerCase();
    return l === 'english' || l === 'en';
  }, [currentLang]);

  const missingPosCount = useMemo(
    () =>
      isEnglishSheet
        ? words.filter((w) => !String(w.partOfSpeech || '').trim()).length
        : 0,
    [words, isEnglishSheet]
  );

  const filteredWords = useMemo(() => {
    const q = deferredSearchQuery.trim().toLowerCase();
    const today = getTodayDateString();
    const CORE_POS = new Set(['n', 'v', 'adj', 'adv']);

    const list = words.filter((item) => {
      if (filterMode === 'due' && !isWordDue(item)) {
        return false;
      }
      if (filterMode === 'overdue') {
        const nextDate = String(item.nextReviewDate || '').slice(0, 10);
        if (!nextDate || nextDate >= today) return false;
      }
      if (filterMode === 'new' && (Number(item.repetition) || 0) !== 0) {
        return false;
      }
      if (filterMode === 'learning') {
        const rep = Number(item.repetition) || 0;
        const interval = Number(item.interval) || 0;
        if (rep === 0 || interval >= 21) return false;
      }
      if (filterMode === 'mastered') {
        const rep = Number(item.repetition) || 0;
        const interval = Number(item.interval) || 0;
        if (rep === 0 || interval < 21) return false;
      }
      if (filterMode === 'leech' && !leechWordIds.has(item.id)) {
        return false;
      }

      if (posFilter !== 'all') {
        const tags = parsePartOfSpeech(item.partOfSpeech);
        if (posFilter === 'other') {
          if (tags.length > 0 && tags.some((tag) => CORE_POS.has(tag))) {
            return false;
          }
        } else if (!tags.includes(posFilter)) {
          return false;
        }
      }

      if (!q) return true;
      return (
        String(item.word || '').toLowerCase().includes(q) ||
        String(item.phonetic || '').toLowerCase().includes(q) ||
        String(item.partOfSpeech || '').toLowerCase().includes(q) ||
        String(item.meaning || '').toLowerCase().includes(q) ||
        String(item.context || '').toLowerCase().includes(q)
      );
    });

    if (sortBy === 'az') {
      return [...list].sort((a, b) =>
        String(a.word || '').localeCompare(String(b.word || ''), undefined, {
          sensitivity: 'base',
        })
      );
    }
    if (sortBy === 'dueSoon') {
      return [...list].sort((a, b) => {
        const da = String(a.nextReviewDate || '0000-00-00').slice(0, 10);
        const db = String(b.nextReviewDate || '0000-00-00').slice(0, 10);
        return da.localeCompare(db);
      });
    }
    // 'newest': sort by createdAt desc if present, preserving relative order otherwise
    return [...list].sort((a, b) => {
      const ca = String(a.createdAt || '');
      const cb = String(b.createdAt || '');
      if (ca === cb) return 0;
      return cb.localeCompare(ca);
    });
  }, [words, deferredSearchQuery, filterMode, posFilter, sortBy, leechWordIds]);

  const handleBackfillPos = useCallback(async () => {
    if (!apiUrl || !isEnglishSheet || backfillState?.running) return;
    setActionError('');
    const totalMissing = wordsRef.current.filter(
      (w) => !String(w.partOfSpeech || '').trim()
    ).length;
    if (totalMissing === 0) return;

    let checkedTotal = 0;
    let updatedTotal = 0;
    const skipIds = [];
    setBackfillState({
      running: true,
      done: 0,
      total: totalMissing,
      updated: 0,
      notice: '',
    });

    try {
      while (true) {
        const res = await backfillPartOfSpeech({
          lang: currentLang,
          limit: 20,
          skipIds,
        });

        const batchUpdated = Array.isArray(res.updatedItems)
          ? res.updatedItems
          : [];
        if (batchUpdated.length > 0) {
          const posById = new Map(
            batchUpdated.map((entry) => [entry.id, entry.partOfSpeech])
          );
          setWords((prev) =>
            prev.map((item) =>
              posById.has(item.id)
                ? { ...item, partOfSpeech: posById.get(item.id) }
                : item
            )
          );
        }

        if (Array.isArray(res.skippedIds)) {
          skipIds.push(...res.skippedIds);
        }

        checkedTotal += Number(res.checkedCount) || 0;
        updatedTotal += Number(res.updatedCount) || 0;

        setBackfillState({
          running: (Number(res.remainingCount) || 0) > 0 && (Number(res.checkedCount) || 0) > 0,
          done: Math.min(totalMissing, checkedTotal),
          total: totalMissing,
          updated: updatedTotal,
          notice: '',
        });

        if (!res.remainingCount || !res.checkedCount) {
          break;
        }
      }

      setBackfillState({
        running: false,
        done: checkedTotal,
        total: totalMissing,
        updated: updatedTotal,
        notice: t.backfillPosDone(updatedTotal, checkedTotal),
      });
    } catch (err) {
      setBackfillState(null);
      setActionError(t.backfillPosErr(err.message));
    }
  }, [apiUrl, isEnglishSheet, backfillState?.running, currentLang, t]);

  const handleSaveEdit = useCallback(
    async ({ id, word, phonetic, partOfSpeech, meaning, context }) => {
      setActionError('');
      const cleanedWord = cleanWordText(word);
      const targetKey = normalizeWordKey(cleanedWord);
      const hasDuplicate = wordsRef.current.some(
        (item) => item.id !== id && normalizeWordKey(item.word) === targetKey
      );
      if (hasDuplicate) {
        const msg = t.duplicateErr(cleanedWord);
        setActionError(msg);
        throw new Error(msg);
      }

      try {
        const updated = await editWord({
          id,
          word: cleanedWord,
          phonetic,
          partOfSpeech,
          meaning,
          context,
          lang: currentLang,
        });
        setWords((prev) =>
          prev.map((item) => (item.id === id ? { ...item, ...updated } : item))
        );
      } catch (err) {
        setActionError(t.editErr(err.message));
        throw err;
      }
    },
    [currentLang, t]
  );

  const commitDelete = useCallback(
    async (entry) => {
      if (!entry) return;
      try {
        await deleteWord({ id: entry.item.id, lang: entry.lang });
      } catch (err) {
        setWords((prev) => {
          if (prev.some((w) => w.id === entry.item.id)) return prev;
          const next = [...prev];
          next.splice(Math.min(entry.index, next.length), 0, entry.item);
          return next;
        });
        setActionError(t.deleteErr(err.message));
      }
    },
    [t]
  );

  const flushPendingDelete = useCallback(() => {
    if (deleteTimerRef.current !== null) {
      clearTimeout(deleteTimerRef.current);
      deleteTimerRef.current = null;
    }
    const entry = pendingDeleteRef.current;
    if (entry) {
      pendingDeleteRef.current = null;
      setPendingDelete(null);
      commitDelete(entry);
    }
  }, [commitDelete]);

  // Keyboard shortcut: press N to open Quick Add Word modal
  useEffect(() => {
    if (!apiUrl) return;
    const onKeyDown = (e) => {
      if (addModalOpen || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key.toLowerCase() !== 'n') return;
      const tag = e.target?.tagName?.toLowerCase();
      if (
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        e.target?.isContentEditable
      ) {
        return;
      }
      e.preventDefault();
      setAddModalOpen(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [apiUrl, addModalOpen]);

  // Warn before closing tab if a 5.5s delete undo window is still pending
  useEffect(() => {
    if (!pendingDelete) return;
    const handleBeforeUnload = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [pendingDelete]);

  useEffect(() => {
    const flushDeleteForExit = () => {
      if (deleteTimerRef.current !== null) {
        clearTimeout(deleteTimerRef.current);
        deleteTimerRef.current = null;
      }
      const entry = pendingDeleteRef.current;
      if (entry) {
        pendingDeleteRef.current = null;
        deleteWord({ id: entry.item.id, lang: entry.lang, keepalive: true }).catch(() => {});
      }
    };

    window.addEventListener('pagehide', flushDeleteForExit);
    return () => {
      window.removeEventListener('pagehide', flushDeleteForExit);
      if (addedNoticeTimerRef.current !== null) {
        clearTimeout(addedNoticeTimerRef.current);
        addedNoticeTimerRef.current = null;
      }
      flushDeleteForExit();
    };
  }, []);

  const handleImportWords = useCallback(
    async (items, onProgress) => {
      setActionError('');
      const { addedWords, failedCount } = await batchAddWords({
        items,
        lang: currentLang,
        onProgress,
      });
      if (addedWords.length > 0) {
        setWords((prev) => {
          const existingKeys = new Set(prev.map((w) => normalizeWordKey(w.word)));
          const existingIds = new Set(prev.map((w) => w.id));
          const fresh = addedWords.filter(
            (w) => !existingIds.has(w.id) && !existingKeys.has(normalizeWordKey(w.word))
          );
          return [...fresh, ...prev];
        });
      }
      setAddedNotice(importExportT.importDoneNotice(addedWords.length, failedCount));
      if (addedNoticeTimerRef.current !== null) {
        clearTimeout(addedNoticeTimerRef.current);
      }
      addedNoticeTimerRef.current = setTimeout(() => {
        addedNoticeTimerRef.current = null;
        setAddedNotice('');
      }, 5000);
    },
    [currentLang, importExportT]
  );

  const handleAddWord = useCallback(
    async ({ word, meaning, context, partOfSpeech, phonetic }) => {
      setActionError('');
      try {
        const saved = await addWord({
          word,
          meaning,
          context,
          partOfSpeech,
          phonetic,
          lang: currentLang,
        });
        if (saved) {
          const savedKey = normalizeWordKey(saved.word);
          setWords((prev) =>
            prev.some(
              (item) =>
                item.id === saved.id || normalizeWordKey(item.word) === savedKey
            )
              ? prev
              : [saved, ...prev]
          );
          setAddedNotice(t.addSuccessNotice(saved.word || word));
          if (addedNoticeTimerRef.current !== null) {
            clearTimeout(addedNoticeTimerRef.current);
          }
          addedNoticeTimerRef.current = setTimeout(() => {
            addedNoticeTimerRef.current = null;
            setAddedNotice('');
          }, 4000);
        }
      } catch (err) {
        throw new Error(t.addErr(err.message));
      }
    },
    [currentLang, t]
  );

  const handleUndoDelete = useCallback(() => {
    if (deleteTimerRef.current !== null) {
      clearTimeout(deleteTimerRef.current);
      deleteTimerRef.current = null;
    }
    const entry = pendingDeleteRef.current;
    if (!entry) return;
    pendingDeleteRef.current = null;
    setPendingDelete(null);
    setWords((prev) => {
      if (prev.some((w) => w.id === entry.item.id)) return prev;
      const next = [...prev];
      next.splice(Math.min(entry.index, next.length), 0, entry.item);
      return next;
    });
  }, []);

  const handleDelete = useCallback(
    async (id) => {
      setActionError('');
      flushPendingDelete();
      const idx = wordsRef.current.findIndex((item) => item.id === id);
      if (idx === -1) return;
      const targetItem = wordsRef.current[idx];
      const entry = { item: targetItem, index: idx, lang: currentLang };

      setWords((prev) => prev.filter((item) => item.id !== id));
      pendingDeleteRef.current = entry;
      setPendingDelete(entry);
      deleteTimerRef.current = setTimeout(() => {
        deleteTimerRef.current = null;
        if (pendingDeleteRef.current === entry) {
          pendingDeleteRef.current = null;
          setPendingDelete(null);
          commitDelete(entry);
        }
      }, 5500);
    },
    [commitDelete, currentLang, flushPendingDelete]
  );

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="nw-headword text-xl font-bold text-stone-900 sm:text-2xl">
            {t.title}
          </h1>
          <p className="nw-tabular text-sm text-stone-600">
            {t.sheetPrefix}{' '}
            <span className="font-semibold text-blue-800">{currentLang}</span> ·{' '}
            {t.summary(words.length, dueCount)}
            {lastSyncedAt ? ` · ${formatCacheAge(lastSyncedAt, uiLang)}` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {apiUrl && isEnglishSheet && (
            <div
              role="group"
              className="inline-flex rounded-xl border border-stone-200 bg-white p-0.5 shadow-2xs"
            >
              <button
                type="button"
                onClick={() => setViewMode('table')}
                aria-pressed={viewMode === 'table'}
                className={`inline-flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                  viewMode === 'table'
                    ? 'bg-blue-700 text-white'
                    : 'text-stone-700 hover:text-stone-900'
                }`}
              >
                <List className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t.viewTable}</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('synonyms')}
                aria-pressed={viewMode === 'synonyms'}
                className={`inline-flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                  viewMode === 'synonyms'
                    ? 'bg-blue-700 text-white'
                    : 'text-stone-700 hover:text-stone-900'
                }`}
              >
                <GitCompareArrows className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t.viewSynonyms}</span>
              </button>
            </div>
          )}

          {apiUrl && (
            <>
              <button
                type="button"
                onClick={() => setAddModalOpen(true)}
                title={t.addWordShortcutTitle}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-3 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t.addWordBtn}</span>
                <kbd className="hidden rounded bg-blue-600/90 px-1 py-0.5 font-mono text-[10px] text-blue-50 sm:inline">
                  N
                </kbd>
              </button>

              <button
                type="button"
                onClick={() => setImportExportOpen(true)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-medium text-stone-700 shadow-2xs transition-colors hover:border-stone-300 hover:bg-stone-50 hover:text-stone-900 focus-visible:outline-2 focus-visible:outline-blue-700"
              >
                <ArrowUpDown className="h-3.5 w-3.5 text-blue-700" aria-hidden="true" />
                <span>{t.importExportBtn}</span>
              </button>
            </>
          )}

          {isEnglishSheet && apiUrl && (missingPosCount > 0 || backfillState?.running) && (
            <button
              type="button"
              onClick={handleBackfillPos}
              disabled={loading || backfillState?.running}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50/80 px-3 py-2 text-xs font-semibold text-blue-800 shadow-2xs transition-colors hover:bg-blue-100/80 focus-visible:outline-2 focus-visible:outline-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {backfillState?.running ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  <span>{t.backfillPosRunning(backfillState.done, backfillState.total)}</span>
                </>
              ) : (
                <>
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t.backfillPosBtn(missingPosCount)}</span>
                </>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              flushPendingDelete();
              loadAllWords({ forceRefresh: true });
            }}
            disabled={loading || !apiUrl || backfillState?.running}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-medium text-stone-700 shadow-2xs transition-colors hover:border-stone-300 hover:bg-stone-50 hover:text-stone-900 focus-visible:outline-2 focus-visible:outline-blue-700 disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-blue-700' : ''}`}
              aria-hidden="true"
            />
            {t.refresh}
          </button>
        </div>
      </div>

      {addedNotice && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/80 px-3.5 py-2.5 text-xs font-medium text-emerald-900"
        >
          <span className="inline-flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
            {addedNotice}
          </span>
          <button
            type="button"
            onClick={() => setAddedNotice('')}
            className="cursor-pointer rounded px-1.5 py-0.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
          >
            ×
          </button>
        </div>
      )}

      {backfillState?.notice && !backfillState.running && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/80 px-3.5 py-2.5 text-xs font-medium text-emerald-900"
        >
          <span className="inline-flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
            {backfillState.notice}
          </span>
          <button
            type="button"
            onClick={() => setBackfillState(null)}
            className="cursor-pointer rounded px-1.5 py-0.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
          >
            ×
          </button>
        </div>
      )}

      {pendingDelete && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center justify-between gap-3 rounded-xl border border-stone-200 bg-white px-3.5 py-2.5 text-xs font-medium text-stone-800 shadow-2xs"
        >
          <span>{t.deletedUndoNotice(pendingDelete.item.word)}</span>
          <button
            type="button"
            onClick={handleUndoDelete}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-stone-300 bg-[#FAF8F4] px-2.5 py-1 text-xs font-semibold text-blue-800 transition-colors hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-blue-700"
          >
            <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t.undoBtn}</span>
          </button>
        </div>
      )}

      {/* Search, Sort & Filters */}
      {apiUrl && (
        <div className="space-y-2.5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative flex-1 sm:max-w-md">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-stone-500"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t.searchPlaceholder}
                aria-label={t.searchAria}
                className="w-full rounded-xl border border-stone-200 bg-white py-2.5 pr-3 pl-9 text-sm text-stone-900 shadow-2xs placeholder:text-stone-500 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 self-start">
              {isEnglishSheet && (
                <>
                  <select
                    value={posFilter}
                    onChange={(e) => setPosFilter(e.target.value)}
                    aria-label={t.posFilterAria}
                    className="nw-select nw-select-sm shadow-2xs"
                  >
                    <option value="all">{t.posAll}</option>
                    <option value="n">{t.posNoun}</option>
                    <option value="v">{t.posVerb}</option>
                    <option value="adj">{t.posAdj}</option>
                    <option value="adv">{t.posAdv}</option>
                    <option value="other">{t.posOther}</option>
                  </select>

                  <button
                    type="button"
                    onClick={() =>
                      setShowStructure((prev) => setShowSentenceStructure(!prev))
                    }
                    aria-pressed={showStructure}
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold shadow-2xs transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 ${
                      showStructure
                        ? 'border-blue-200 bg-blue-50 text-blue-800'
                        : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-50 hover:text-stone-900'
                    }`}
                  >
                    <Palette className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t.structureToggleLabel}</span>
                  </button>
                </>
              )}

              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value)}
                aria-label={t.sortAria}
                className="nw-select nw-select-sm shadow-2xs"
              >
                <option value="newest">{t.sortNewest}</option>
                <option value="dueSoon">{t.sortDueSoon}</option>
                <option value="az">{t.sortAZ}</option>
              </select>
            </div>
          </div>

          <div
            role="group"
            aria-label={t.filterGroupAria}
            className="flex flex-wrap items-center gap-1.5"
          >
            {[
              { value: 'all', label: t.filterAll(words.length) },
              { value: 'due', label: t.filterDue(filterCounts.due) },
              { value: 'overdue', label: t.filterOverdue(filterCounts.overdue) },
              { value: 'new', label: t.filterNew(filterCounts.newWords) },
              { value: 'learning', label: t.filterLearning(filterCounts.learning) },
              { value: 'mastered', label: t.filterMastered(filterCounts.mastered) },
              ...(filterCounts.leech > 0 || filterMode === 'leech'
                ? [{ value: 'leech', label: t.filterLeech(filterCounts.leech) }]
                : []),
            ].map((opt) => {
              const active = filterMode === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setFilterMode(opt.value)}
                  aria-pressed={active}
                  className={`cursor-pointer rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 ${
                    active
                      ? 'border-blue-700 bg-blue-700 text-white shadow-2xs'
                      : 'border-stone-200 bg-white text-stone-700 hover:border-stone-300 hover:bg-stone-50 hover:text-stone-900'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {apiUrl && isEnglishSheet && showStructure && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-stone-200/90 bg-white px-3.5 py-2 text-xs font-medium text-stone-700 shadow-2xs">
          {ROLE_ORDER.map((role) => {
            const style = ROLE_STYLES[role];
            return (
              <span
                key={role}
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 ring-1 ring-inset ${style.legendClass}`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${style.dotClass}`}
                  aria-hidden="true"
                />
                <span>{structT[role]}</span>
              </span>
            );
          })}
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800"
        >
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{actionError}</span>
        </div>
      )}

      {!apiUrl ? (
        <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-10 text-center">
          <p className="text-sm font-medium text-stone-700">{t.noApiPrompt}</p>
          <button
            type="button"
            onClick={onOpenSettings}
            className="mt-4 inline-flex cursor-pointer items-center rounded-xl bg-blue-700 px-4 py-2 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
          >
            {t.openSettings}
          </button>
        </div>
      ) : loading ? (
        <div
          role="status"
          aria-live="polite"
          className="flex min-h-[240px] flex-col items-center justify-center rounded-2xl border border-stone-200 bg-white p-8 text-stone-600"
        >
          <Loader2 className="h-7 w-7 animate-spin text-blue-700" aria-hidden="true" />
          <p className="mt-3 text-sm font-medium">{t.loadingAll}</p>
        </div>
      ) : error ? (
        <div
          role="alert"
          className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-center"
        >
          <AlertCircle className="mx-auto h-8 w-8 text-rose-500" aria-hidden="true" />
          <p className="mt-2 text-sm font-semibold text-rose-900">{error}</p>
          <button
            type="button"
            onClick={() => loadAllWords({ forceRefresh: true })}
            className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            {t.retry}
          </button>
        </div>
      ) : viewMode === 'synonyms' && isEnglishSheet ? (
        <SynonymClustersView
          words={words}
          lang={currentLang}
          uiLang={uiLang}
          onQuickAddWord={handleAddWord}
          onOpenNuance={(clusterWords) => setNuanceWords(clusterWords)}
          onOpenQuiz={(clusterWords) =>
            setQuizState({ words: clusterWords, aiQuestions: [] })
          }
          onPracticeCluster={(clusterWords) => {
            try {
              sessionStorage.setItem(
                'NOTE_WORD_CLUSTER_FILTER',
                JSON.stringify(clusterWords.map((w) => w.id).filter(Boolean))
              );
            } catch {
              // ignore storage error
            }
            window.location.hash = '#/review?filter=cluster';
          }}
        />
      ) : (
        <WordTable
          words={filteredWords}
          onSaveEdit={handleSaveEdit}
          onDelete={handleDelete}
          lang={currentLang}
          uiLang={uiLang}
          showStructure={isEnglishSheet && showStructure}
          leechWordIds={leechWordIds}
          resetScrollKey={`${filterMode}:${posFilter}:${sortBy}:${deferredSearchQuery}:${currentLang}`}
        />
      )}

      <NuanceComparisonModal
        open={Boolean(nuanceWords)}
        words={nuanceWords || []}
        lang={currentLang}
        uiLang={uiLang}
        onClose={() => setNuanceWords(null)}
        onStartQuiz={(qWords, aiQuestions) => {
          setNuanceWords(null);
          setQuizState({ words: qWords, aiQuestions });
        }}
      />

      {quizState && (
        <NuanceQuizPractice
          words={quizState.words}
          aiQuestions={quizState.aiQuestions}
          uiLang={uiLang}
          onClose={() => setQuizState(null)}
        />
      )}

      <AddWordModal
        open={addModalOpen}
        onClose={() => setAddModalOpen(false)}
        onSubmit={handleAddWord}
        existingWords={words}
        t={t}
      />

      <ImportExportModal
        open={importExportOpen}
        onClose={() => setImportExportOpen(false)}
        allWords={words}
        filteredWords={filteredWords}
        lang={currentLang}
        onImportWords={handleImportWords}
        t={importExportT}
        closeAria={t.addCloseAria}
      />
    </div>
  );
}
