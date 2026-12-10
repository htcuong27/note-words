import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AlertCircle, Loader2, RefreshCw, Search, Undo2 } from 'lucide-react';
import WordTable from '../components/WordTable';
import {
  cleanWordText,
  deleteWord,
  editWord,
  getWords,
  getWordsCacheMeta,
  normalizeWordKey,
} from '../utils/api';
import { isWordDue } from '../utils/sm2';
import { formatCacheAge, getTranslations } from '../utils/i18n';

export default function VocabularyListPage({
  apiUrl,
  currentLang,
  uiLang = 'vi',
  onOpenSettings,
}) {
  const [words, setWords] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState('all'); // 'all' | 'due'
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [lastSyncedAt, setLastSyncedAt] = useState(null);
  const [pendingDelete, setPendingDelete] = useState(null);
  const deleteTimerRef = useRef(null);
  const pendingDeleteRef = useRef(null);

  const t = getTranslations(uiLang).list;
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

  const dueCount = useMemo(
    () => words.filter((w) => isWordDue(w)).length,
    [words]
  );

  const filteredWords = useMemo(() => {
    const q = deferredSearchQuery.trim().toLowerCase();
    return words.filter((item) => {
      if (filterMode === 'due' && !isWordDue(item)) {
        return false;
      }
      if (!q) return true;
      return (
        String(item.word || '').toLowerCase().includes(q) ||
        String(item.phonetic || '').toLowerCase().includes(q) ||
        String(item.meaning || '').toLowerCase().includes(q) ||
        String(item.context || '').toLowerCase().includes(q)
      );
    });
  }, [words, deferredSearchQuery, filterMode]);

  const handleSaveEdit = useCallback(
    async ({ id, word, phonetic, meaning, context }) => {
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

  useEffect(() => {
    return () => {
      if (deleteTimerRef.current !== null) {
        clearTimeout(deleteTimerRef.current);
        deleteTimerRef.current = null;
      }
      const entry = pendingDeleteRef.current;
      if (entry) {
        pendingDeleteRef.current = null;
        deleteWord({ id: entry.item.id, lang: entry.lang }).catch(() => {});
      }
    };
  }, []);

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

        <button
          type="button"
          onClick={() => {
            flushPendingDelete();
            loadAllWords({ forceRefresh: true });
          }}
          disabled={loading || !apiUrl}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-medium text-stone-700 shadow-2xs transition-colors hover:border-stone-300 hover:bg-stone-50 hover:text-stone-900 focus-visible:outline-2 focus-visible:outline-blue-700 disabled:opacity-50"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-blue-700' : ''}`}
            aria-hidden="true"
          />
          {t.refresh}
        </button>
      </div>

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

      {/* Search & Filter */}
      {apiUrl && (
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

          <div
            role="group"
            aria-label={t.filterGroupAria}
            className="inline-flex self-start rounded-xl border border-stone-200 bg-white p-0.5 shadow-2xs"
          >
            <button
              type="button"
              onClick={() => setFilterMode('all')}
              aria-pressed={filterMode === 'all'}
              className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 ${
                filterMode === 'all'
                  ? 'bg-blue-700 text-white shadow-2xs'
                  : 'text-stone-700 hover:text-stone-900'
              }`}
            >
              {t.filterAll(words.length)}
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('due')}
              aria-pressed={filterMode === 'due'}
              className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 ${
                filterMode === 'due'
                  ? 'bg-blue-700 text-white shadow-2xs'
                  : 'text-stone-700 hover:text-stone-900'
              }`}
            >
              {t.filterDue(dueCount)}
            </button>
          </div>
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
      ) : (
        <WordTable
          words={filteredWords}
          onSaveEdit={handleSaveEdit}
          onDelete={handleDelete}
          lang={currentLang}
          uiLang={uiLang}
        />
      )}
    </div>
  );
}
