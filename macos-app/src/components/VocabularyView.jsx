import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownUp,
  Check,
  Download,
  Loader2,
  Pencil,
  RefreshCw,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import PhoneticBadge, {
  getCachedPhoneticIpa,
  primePhoneticCache,
} from './PhoneticBadge';
import SynonymClustersView from './SynonymClustersView';
import { api } from '../utils/tauriApi';
import { getT } from '../utils/i18n';

const PAGE_SIZE = 80;

function getTodayDateString() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isDueToday(nextReviewDate, todayStr) {
  if (!nextReviewDate) return true;
  return String(nextReviewDate).slice(0, 10) <= todayStr;
}

const WordRow = memo(function WordRow({
  w,
  todayStr,
  lang,
  uiLang,
  t,
  isLeech = false,
  isConfirmingDelete,
  onSpeak,
  onStartEdit,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
}) {
  const due = isDueToday(w.nextReviewDate, todayStr);
  return (
    <tr className="transition-colors hover:bg-[var(--nw-bg)]/80">
      <td className="px-4 py-3 align-top">
        <div className="flex items-start gap-1.5">
          <button
            type="button"
            onClick={() => onSpeak(w.word)}
            aria-label={t.pronounceAria(w.word)}
            className="flex min-h-7 min-w-7 shrink-0 cursor-pointer items-center justify-center rounded-md p-1.5 text-stone-500 hover:bg-blue-50 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-700"
            title={t.pronounceAria(w.word)}
          >
            <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="nw-headword nw-selectable break-words font-bold text-stone-900">
                {w.word}
              </span>
              {w.partOfSpeech && (
                <span className="rounded bg-stone-100 px-1.5 py-0.5 text-[10px] font-semibold text-stone-600">
                  {w.partOfSpeech}
                </span>
              )}
              {isLeech && (
                <span className="rounded-full bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 ring-1 ring-rose-200">
                  {t.leechFilter}
                </span>
              )}
            </div>
            <div className="mt-0.5">
              <PhoneticBadge
                word={w.word}
                phonetic={w.phonetic}
                lang={lang}
                uiLang={uiLang}
                compact
              />
            </div>
          </div>
        </div>
      </td>

      <td className="nw-selectable break-words px-4 py-3 align-top text-sm font-medium text-stone-800">
        {w.meaning || '—'}
      </td>

      <td className="nw-selectable break-words px-4 py-3 align-top text-xs leading-relaxed text-stone-600">
        {w.context || t.noContext}
      </td>

      <td className="px-4 py-3 align-top text-xs nw-tabular">
        <span
          className={`inline-flex rounded-full px-2 py-0.5 font-semibold ${
            due
              ? 'bg-amber-50 text-amber-800 ring-1 ring-amber-200'
              : 'bg-stone-100 text-stone-600'
          }`}
        >
          {w.nextReviewDate || t.dueBadge}
        </span>
      </td>

      <td className="px-4 py-3 text-right align-top">
        {isConfirmingDelete ? (
          <div className="inline-flex items-center gap-1">
            <button
              type="button"
              onClick={() => onConfirmDelete(w.id)}
              className="cursor-pointer rounded-lg bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-rose-700 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-rose-600"
            >
              {t.delete}
            </button>
            <button
              type="button"
              onClick={onCancelDelete}
              className="cursor-pointer rounded-lg border border-stone-200 bg-white px-2 py-1 text-[11px] font-semibold text-stone-600 hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-700"
            >
              {t.cancel}
            </button>
          </div>
        ) : (
          <div className="inline-flex items-center gap-1">
            <button
              type="button"
              onClick={() => onStartEdit(w)}
              aria-label={`${t.edit} ${w.word}`}
              className="flex min-h-7 min-w-7 cursor-pointer items-center justify-center rounded-lg p-1.5 text-stone-500 hover:bg-stone-100 hover:text-stone-900 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-700"
              title={t.edit}
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => onRequestDelete(w.id)}
              aria-label={`${t.delete} ${w.word}`}
              className="flex min-h-7 min-w-7 cursor-pointer items-center justify-center rounded-lg p-1.5 text-stone-500 hover:bg-rose-50 hover:text-rose-700 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-700"
              title={t.delete}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}
      </td>
    </tr>
  );
});

export default function VocabularyView({
  lang,
  uiLang,
  totalCount,
  isCloudConnected,
  allWords,
  dueWords,
  syncing,
  onRefresh,
  onMutated,
  onOpenQuickAdd,
  onQuickAddWord,
  onPracticeCluster,
  onToast,
}) {
  const t = getT(uiLang).list;
  const ieT = getT(uiLang).importExport;
  const toasts = getT(uiLang).toasts;

  const [viewMode, setViewMode] = useState('table'); // 'table' | 'synonyms'
  const [leechIds, setLeechIds] = useState(() => new Set());
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [filterMode, setFilterMode] = useState('all'); // 'all' | 'due' | 'leech'
  const [results, setResults] = useState([]);
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);

  useEffect(() => {
    let cancelled = false;
    api
      .getLeeches(lang)
      .then((list) => {
        if (!cancelled) {
          setLeechIds(new Set((list || []).map((l) => l.wordId)));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [lang, allWords]);

  const source = useMemo(() => {
    if (filterMode === 'due') return dueWords;
    if (filterMode === 'leech') return allWords.filter((w) => leechIds.has(w.id));
    return allWords;
  }, [filterMode, dueWords, allWords, leechIds]);
  const words = useMemo(() => {
    if (!debouncedSearch.trim()) return source;
    if (filterMode === 'leech') {
      return results.filter((w) => leechIds.has(w.id));
    }
    return results;
  }, [debouncedSearch, source, filterMode, results, leechIds]);
  const visibleWords = useMemo(() => words.slice(0, visibleLimit), [words, visibleLimit]);
  const todayStr = useMemo(() => getTodayDateString(), [allWords, dueWords]);
  const [loading, setLoading] = useState(false);
  const searchInputRef = useRef(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 120);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    setVisibleLimit(PAGE_SIZE);
  }, [debouncedSearch, filterMode, lang]);

  // Inline edit state
  const [editingId, setEditingId] = useState(null);
  const [editDraft, setEditDraft] = useState({});
  const [savingEdit, setSavingEdit] = useState(false);

  // Confirm delete state
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [backfilling, setBackfilling] = useState(false);

  // Batch phonetic analysis & Import/Export modal state
  const [, setPhoneticBatchTick] = useState(0);
  const [ioModalOpen, setIoModalOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef(null);

  useEffect(() => {
    const uncached = [];
    for (const w of visibleWords) {
      const ipa = String(w?.phonetic || '').trim();
      if (ipa && !getCachedPhoneticIpa(ipa)) {
        uncached.push(ipa);
      }
    }
    if (uncached.length === 0) return;
    let cancelled = false;
    api
      .analyzePhoneticsBatch(uncached)
      .then((batch) => {
        if (!cancelled && batch) {
          primePhoneticCache(batch);
          setPhoneticBatchTick((n) => n + 1);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [visibleWords]);

  const handleExport = async (format) => {
    try {
      const content = await api.exportWordsData(format, lang);
      const ext = format === 'anki' ? 'tsv' : format;
      const mime =
        format === 'json'
          ? 'application/json;charset=utf-8'
          : format === 'csv'
            ? 'text/csv;charset=utf-8'
            : 'text/tab-separated-values;charset=utf-8';
      const blob = new Blob([content], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `notewords-${lang.toLowerCase()}-${getTodayDateString()}.${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onToast?.(ieT.exportSuccess(ext));
    } catch (err) {
      onToast?.(String(err), 'error');
    }
  };

  const handleImportFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const ext = file.name.split('.').pop()?.toLowerCase() || 'csv';
    const format = ext === 'json' ? 'json' : ext === 'tsv' ? 'anki' : 'csv';
    setImporting(true);
    try {
      const text = await file.text();
      const res = await api.importWordsData(format, text, lang);
      onToast?.(ieT.importSuccess(res.importedCount, res.skippedCount));
      setIoModalOpen(false);
      onMutated?.();
    } catch (err) {
      onToast?.(String(err), 'error');
    } finally {
      setImporting(false);
    }
  };

  const handleCancelDelete = useCallback(() => {
    setConfirmDeleteId(null);
  }, []);

  // Desktop shortcuts: Cmd+F focuses search, Escape cancels edit/delete/search
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }
      if (e.key === 'Escape') {
        if (editingId !== null) {
          e.preventDefault();
          setEditingId(null);
        } else if (confirmDeleteId !== null) {
          e.preventDefault();
          setConfirmDeleteId(null);
        } else if (document.activeElement === searchInputRef.current && search) {
          e.preventDefault();
          setSearch('');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editingId, confirmDeleteId, search]);

  useEffect(() => {
    if (!debouncedSearch.trim()) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    api
      .listWords({
        lang,
        dueOnly: filterMode === 'due',
        search: debouncedSearch,
      })
      .then((res) => {
        if (!cancelled) setResults(res || []);
      })
      .catch((err) => { if (!cancelled) onToast(String(err), 'error'); })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [lang, filterMode, debouncedSearch, source, onToast]);

  const handleSpeak = useCallback(
    (wordText) => {
      api.speakWord(wordText, lang).catch(() => {});
    },
    [lang]
  );

  const startEdit = useCallback((w) => {
    setConfirmDeleteId(null);
    setEditingId(w.id);
    setEditDraft({
      word: w.word || '',
      meaning: w.meaning || '',
      phonetic: w.phonetic || '',
      partOfSpeech: w.partOfSpeech || '',
      context: w.context || '',
      sourceUrl: w.sourceUrl || '',
    });
  }, []);

  const handleSaveEdit = async (id) => {
    if (!editDraft.word?.trim()) return;
    setSavingEdit(true);
    try {
      await api.editWord({
        id,
        lang,
        word: editDraft.word.trim(),
        meaning: editDraft.meaning,
        phonetic: editDraft.phonetic,
        partOfSpeech: editDraft.partOfSpeech,
        context: editDraft.context,
        sourceUrl: editDraft.sourceUrl,
      });
      setEditingId(null);
      onToast?.(toasts.wordUpdated);
      onMutated?.();
    } catch (err) {
      onToast?.(String(err), 'error');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDelete = async (id) => {
    try {
      await api.deleteWord(id, lang);
      setConfirmDeleteId(null);
      onToast?.(toasts.wordDeleted);
      onMutated?.();
    } catch (err) {
      onToast?.(String(err), 'error');
    }
  };

  const handleBackfillPos = async () => {
    setBackfilling(true);
    try {
      const res = await api.backfillPos(20);
      onToast?.(toasts.backfillDone(res.updatedCount, res.remainingCount));
      onMutated?.();
    } catch (err) {
      onToast?.(String(err), 'error');
    } finally {
      setBackfilling(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      {/* View Switcher: List | Synonym Clusters */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-xl border border-stone-200 bg-white p-0.5 text-xs font-semibold shadow-2xs">
          <button
            type="button"
            aria-pressed={viewMode === 'table'}
            onClick={() => setViewMode('table')}
            className={`cursor-pointer rounded-lg px-3 py-1.5 transition-colors ${
              viewMode === 'table'
                ? 'bg-blue-700 text-white'
                : 'text-stone-600 hover:text-stone-900'
            }`}
          >
            {t.viewList} ({totalCount})
          </button>
          <button
            type="button"
            aria-pressed={viewMode === 'synonyms'}
            onClick={() => setViewMode('synonyms')}
            className={`cursor-pointer rounded-lg px-3 py-1.5 transition-colors ${
              viewMode === 'synonyms'
                ? 'bg-blue-700 text-white'
                : 'text-stone-600 hover:text-stone-900'
            }`}
          >
            {t.viewSynonyms}
          </button>
        </div>
      </div>

      {viewMode === 'synonyms' ? (
        <SynonymClustersView
          words={allWords}
          lang={lang}
          uiLang={uiLang}
          onQuickAddWord={onQuickAddWord}
          onPracticeCluster={onPracticeCluster}
          onToast={onToast}
        />
      ) : (
      <>
      {/* Search + Filter Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative min-w-[260px] flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-stone-500"
            aria-hidden="true"
          />
          <input
            ref={searchInputRef}
            type="text"
            value={search}
            aria-label={t.searchAria}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t.searchPlaceholder}
            className="nw-selectable w-full rounded-xl border border-stone-200 bg-white py-2 pr-9 pl-10 text-sm text-stone-900 shadow-2xs placeholder:text-stone-500 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/15 focus:outline-none"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label={t.clearSearchAria}
              className="absolute top-1/2 right-1.5 flex min-h-7 min-w-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md p-1.5 text-stone-500 hover:bg-stone-100 hover:text-stone-700 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-700"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-stone-200 bg-white p-0.5 text-xs font-semibold shadow-2xs">
            <button
              type="button"
              aria-pressed={filterMode === 'all'}
              onClick={() => setFilterMode('all')}
              className={`cursor-pointer rounded-lg px-3 py-1.5 transition-colors ${
                filterMode === 'all'
                  ? 'bg-stone-900 text-white'
                  : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              {t.allFilter}
            </button>
            <button
              type="button"
              aria-pressed={filterMode === 'due'}
              onClick={() => setFilterMode('due')}
              className={`cursor-pointer rounded-lg px-3 py-1.5 transition-colors ${
                filterMode === 'due'
                  ? 'bg-stone-900 text-white'
                  : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              {t.dueFilter}
            </button>
            <button
              type="button"
              aria-pressed={filterMode === 'leech'}
              onClick={() => setFilterMode('leech')}
              className={`cursor-pointer rounded-lg px-3 py-1.5 transition-colors ${
                filterMode === 'leech'
                  ? 'bg-rose-700 text-white'
                  : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              {t.leechBadge(leechIds.size)}
            </button>
          </div>

          <button
            type="button"
            onClick={() => onRefresh()}
            disabled={syncing || loading}
            aria-busy={syncing || loading}
            title={t.refresh + ' (⌘R)'}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-semibold text-stone-700 shadow-2xs hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-blue-700 disabled:opacity-60"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${syncing || loading ? 'motion-safe:animate-spin' : ''}`}
              aria-hidden="true"
            />
            {t.refresh}
          </button>

          <button
            type="button"
            onClick={() => setIoModalOpen(true)}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-semibold text-stone-700 shadow-2xs hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-blue-700"
          >
            <ArrowDownUp className="h-3.5 w-3.5 text-stone-600" aria-hidden="true" />
            <span>{ieT.btnLabel}</span>
          </button>

          {isCloudConnected && (
            <button
              type="button"
              onClick={handleBackfillPos}
              disabled={backfilling}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-semibold text-stone-700 shadow-2xs hover:bg-stone-50 disabled:opacity-60"
            >
              {backfilling ? (
                <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="h-3.5 w-3.5 text-blue-700" aria-hidden="true" />
              )}
              <span>{backfilling ? t.backfilling : t.backfillPos}</span>
            </button>
          )}
        </div>
      </div>

      {/* Count summary */}
      <div className="flex items-center justify-between text-xs font-medium text-stone-500 nw-tabular">
        <span>{t.countLabel(words.length, totalCount)}</span>
      </div>

      {ioModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/40 p-4 backdrop-blur-xs"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setIoModalOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-5 shadow-xl"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="nw-headword text-base font-bold text-stone-900">{ieT.title}</h2>
              <button
                type="button"
                onClick={() => setIoModalOpen(false)}
                aria-label={ieT.closeAria}
                className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100 hover:text-stone-900"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              <div className="rounded-xl border border-stone-200 bg-[var(--nw-bg)] p-3.5">
                <p className="text-xs font-bold text-stone-800">{ieT.exportTitle}</p>
                <p className="mt-1 text-[11px] text-stone-600">{ieT.exportDesc}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => handleExport('json')}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                  >
                    <Download className="h-3.5 w-3.5 text-blue-700" aria-hidden="true" />
                    <span>{ieT.exportJson}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExport('csv')}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                  >
                    <Download className="h-3.5 w-3.5 text-blue-700" aria-hidden="true" />
                    <span>{ieT.exportCsv}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExport('anki')}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                  >
                    <Download className="h-3.5 w-3.5 text-blue-700" aria-hidden="true" />
                    <span>{ieT.exportAnki}</span>
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-stone-200 bg-[var(--nw-bg)] p-3.5">
                <p className="text-xs font-bold text-stone-800">{ieT.importTitle}</p>
                <p className="mt-1 text-[11px] text-stone-600">{ieT.importDesc}</p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,.csv,.tsv,text/csv,text/tab-separated-values,application/json"
                  onChange={handleImportFile}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={importing}
                  onClick={() => fileInputRef.current?.click()}
                  className="mt-3 inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  {importing ? (
                    <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>{importing ? ieT.importing : ieT.selectFileBtn}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Table */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-xs">
        <div className="min-h-0 flex-1 overflow-auto overscroll-none">
          <table className="w-full border-collapse text-left text-sm">
            <thead className="sticky top-0 z-10 border-b border-stone-200 bg-[var(--nw-table-head)] text-xs font-semibold text-stone-600">
              <tr>
                <th scope="col" className="w-[24%] px-4 py-3">{t.colWord}</th>
                <th scope="col" className="w-[22%] px-4 py-3">{t.colMeaning}</th>
                <th scope="col" className="w-[30%] px-4 py-3">{t.colContext}</th>
                <th scope="col" className="w-[12%] px-4 py-3">{t.colNextReview}</th>
                <th scope="col" className="min-w-[116px] w-28 px-4 py-3 text-right">{t.colActions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {loading && words.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-12 text-center text-stone-500">
                    <Loader2 className="mx-auto h-5 w-5 motion-safe:animate-spin text-blue-700" />
                  </td>
                </tr>
              ) : words.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-12 text-center">
                    <p className="text-sm text-stone-600">
                      {totalCount === 0 ? t.emptyNotebook : t.emptySearch}
                    </p>
                    <div className="mt-4 flex justify-center">
                      {totalCount === 0 ? (
                        <button
                          type="button"
                          onClick={onOpenQuickAdd}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-4 py-2 text-xs font-semibold text-white shadow-2xs hover:bg-blue-800"
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{t.addBtn}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setSearch('');
                            setFilterMode('all');
                          }}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                        >
                          <span>{t.clearFilters}</span>
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ) : (
                visibleWords.map((w) => {
                  const isEditing = editingId === w.id;

                  if (isEditing) {
                    const onEditKeyDown = (e) => {
                      if (e.metaKey && e.key === 'Enter') {
                        e.preventDefault();
                        handleSaveEdit(w.id);
                      }
                    };
                    return (
                      <tr key={w.id} className="bg-blue-50/30">
                        <td className="px-3 py-2.5 align-top">
                          <input
                            type="text"
                            aria-label={t.editWordAria}
                            value={editDraft.word}
                            onKeyDown={onEditKeyDown}
                            onChange={(e) =>
                              setEditDraft((d) => ({ ...d, word: e.target.value }))
                            }
                            className="nw-selectable mb-1.5 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-900 focus:border-blue-700 focus:outline-none"
                          />
                          <div className="flex gap-1.5">
                            <input
                              type="text"
                              aria-label={t.editPhoneticAria}
                              value={editDraft.phonetic}
                              onKeyDown={onEditKeyDown}
                              onChange={(e) =>
                                setEditDraft((d) => ({ ...d, phonetic: e.target.value }))
                              }
                              placeholder="/IPA/"
                              className="nw-selectable w-2/3 rounded-lg border border-stone-300 bg-white px-2 py-1 font-mono text-[11px] placeholder:text-stone-500 focus:border-blue-700 focus:outline-none"
                            />
                            <input
                              type="text"
                              aria-label={t.editPosAria}
                              value={editDraft.partOfSpeech}
                              onKeyDown={onEditKeyDown}
                              onChange={(e) =>
                                setEditDraft((d) => ({
                                  ...d,
                                  partOfSpeech: e.target.value,
                                }))
                              }
                              placeholder="adj"
                              className="nw-selectable w-1/3 rounded-lg border border-stone-300 bg-white px-2 py-1 text-[11px] placeholder:text-stone-500 focus:border-blue-700 focus:outline-none"
                            />
                          </div>
                        </td>
                        <td className="px-3 py-2.5 align-top">
                          <textarea
                            rows={2}
                            aria-label={t.editMeaningAria}
                            value={editDraft.meaning}
                            onKeyDown={onEditKeyDown}
                            onChange={(e) =>
                              setEditDraft((d) => ({ ...d, meaning: e.target.value }))
                            }
                            className="nw-selectable w-full resize-none rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-900 focus:border-blue-700 focus:outline-none"
                          />
                        </td>
                        <td className="px-3 py-2.5 align-top">
                          <textarea
                            rows={2}
                            aria-label={t.editContextAria}
                            value={editDraft.context}
                            onKeyDown={onEditKeyDown}
                            onChange={(e) =>
                              setEditDraft((d) => ({ ...d, context: e.target.value }))
                            }
                            className="nw-selectable w-full resize-none rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-900 focus:border-blue-700 focus:outline-none"
                          />
                        </td>
                        <td className="px-3 py-2.5 align-top text-xs text-stone-500 nw-tabular">
                          {w.nextReviewDate || '—'}
                        </td>
                        <td className="px-3 py-2.5 text-right align-top">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={savingEdit || !editDraft.word?.trim()}
                              onClick={() => handleSaveEdit(w.id)}
                              aria-label={t.save}
                              className="flex min-h-7 min-w-7 cursor-pointer items-center justify-center rounded-lg bg-blue-700 p-1.5 text-white hover:bg-blue-800 disabled:opacity-60"
                              title={`${t.save} (⌘↵)`}
                            >
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              aria-label={t.cancel}
                              className="flex min-h-7 min-w-7 cursor-pointer items-center justify-center rounded-lg border border-stone-200 bg-white p-1.5 text-stone-600 hover:bg-stone-100"
                              title={`${t.cancel} (Esc)`}
                            >
                              <X className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  }

                  return (
                    <WordRow
                      key={w.id}
                      w={w}
                      todayStr={todayStr}
                      lang={lang}
                      uiLang={uiLang}
                      t={t}
                      isLeech={leechIds.has(w.id)}
                      isConfirmingDelete={confirmDeleteId === w.id}
                      onSpeak={handleSpeak}
                      onStartEdit={startEdit}
                      onRequestDelete={setConfirmDeleteId}
                      onConfirmDelete={handleDelete}
                      onCancelDelete={handleCancelDelete}
                    />
                  );
                })
              )}
            </tbody>
          </table>

          {words.length > visibleWords.length && (
            <div className="border-t border-stone-100 px-4 py-3 text-center">
              <button
                type="button"
                onClick={() => setVisibleLimit((n) => n + PAGE_SIZE)}
                className="cursor-pointer rounded-xl border border-stone-200 bg-white px-4 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
              >
                {t.showMore(words.length - visibleWords.length)}
              </button>
            </div>
          )}
        </div>
      </div>
      </>
      )}
    </div>
  );
}
