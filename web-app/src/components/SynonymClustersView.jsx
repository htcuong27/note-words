import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  GitCompareArrows,
  HelpCircle,
  Loader2,
  Play,
  Plus,
  Search,
  Volume2,
} from 'lucide-react';
import { getTranslations } from '../utils/i18n';
import { isSpeechSupported, speakWord } from '../utils/speech';
import { buildSynonymClusters, fetchSynonyms } from '../utils/synonyms';
import PartOfSpeechBadge from './PartOfSpeechBadge';
import PhoneticBadge from './PhoneticBadge';

export default function SynonymClustersView({
  words = [],
  lang = 'English',
  uiLang = 'vi',
  onQuickAddWord,
  onOpenNuance,
  onOpenQuiz,
  onPracticeCluster,
}) {
  const t = getTranslations(uiLang).synonyms;
  const speechAvailable = isSpeechSupported();

  const [synonymsMap, setSynonymsMap] = useState({});
  const [progress, setProgress] = useState({ done: 0, total: 0, running: false });
  const [filterQuery, setFilterQuery] = useState('');
  const [addingWord, setAddingWord] = useState(null);
  const [addedWords, setAddedWords] = useState(() => new Set());

  useEffect(() => {
    if (!Array.isArray(words) || words.length === 0) return;
    let cancelled = false;

    const uniqueWords = Array.from(
      new Set(
        words
          .map((w) => String(w.word || '').trim().toLowerCase())
          .filter(Boolean)
      )
    ).slice(0, 120);

    setProgress({ done: 0, total: uniqueWords.length, running: true });

    async function runBatch() {
      const concurrency = 4;
      let cursor = 0;
      let done = 0;
      const localMap = {};

      async function worker() {
        while (!cancelled && cursor < uniqueWords.length) {
          const target = uniqueWords[cursor];
          cursor += 1;
          try {
            const entry = await fetchSynonyms(target);
            if (!cancelled && entry) {
              localMap[target] = entry;
            }
          } catch {
            // Skip failed word
          } finally {
            done += 1;
            if (!cancelled && (done % 4 === 0 || done === uniqueWords.length)) {
              setSynonymsMap((prev) => ({ ...prev, ...localMap }));
              setProgress({
                done,
                total: uniqueWords.length,
                running: done < uniqueWords.length,
              });
            }
          }
        }
      }

      await Promise.all(
        Array.from({ length: Math.min(concurrency, uniqueWords.length) }, () => worker())
      );
      if (!cancelled) {
        setProgress((prev) => ({ ...prev, running: false }));
      }
    }

    runBatch();
    return () => {
      cancelled = true;
    };
  }, [words]);

  const clusters = useMemo(
    () => buildSynonymClusters(words, synonymsMap),
    [words, synonymsMap]
  );

  const filteredClusters = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return clusters;
    return clusters.filter((c) => {
      if (String(c.label || '').toLowerCase().includes(q)) return true;
      if ((c.words || []).some((w) =>
        String(w.word || '').toLowerCase().includes(q) ||
        String(w.meaning || '').toLowerCase().includes(q)
      )) {
        return true;
      }
      return (c.suggestedWords || []).some((s) =>
        String(s).toLowerCase().includes(q)
      );
    });
  }, [clusters, filterQuery]);

  const handleAddSuggested = async (suggestedWord) => {
    if (!onQuickAddWord || addingWord || addedWords.has(suggestedWord)) return;
    setAddingWord(suggestedWord);
    try {
      await onQuickAddWord({ word: suggestedWord });
      setAddedWords((prev) => {
        const next = new Set(prev);
        next.add(suggestedWord);
        return next;
      });
    } finally {
      setAddingWord(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 sm:max-w-sm">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-stone-500"
            aria-hidden="true"
          />
          <input
            type="search"
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            placeholder={t.searchPlaceholder}
            className="w-full rounded-xl border border-stone-200 bg-white py-2 pr-3 pl-9 text-sm text-stone-900 placeholder:text-stone-500 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs text-stone-600">
          {progress.running && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-2.5 py-1 font-medium text-blue-800">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              {t.loading(progress.done, progress.total)}
            </span>
          )}
          <span className="nw-tabular font-semibold text-stone-700">
            {t.clustersFound(filteredClusters.length)}
          </span>
        </div>
      </div>

      <p className="text-xs text-stone-500">{t.progressHint}</p>

      {filteredClusters.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-10 text-center text-sm text-stone-600">
          {progress.running ? t.loading(progress.done, progress.total) : t.empty}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {filteredClusters.map((cluster) => (
            <article
              key={cluster.id}
              className="flex flex-col justify-between rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs"
            >
              <div>
                {/* Cluster Header */}
                <div className="flex flex-wrap items-start justify-between gap-2 border-b border-stone-100 pb-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="nw-headword text-lg font-bold text-stone-900">
                      {cluster.label || t.clusterTitleFallback}
                    </h3>
                    {cluster.partOfSpeech && (
                      <PartOfSpeechBadge
                        partOfSpeech={cluster.partOfSpeech}
                        uiLang={uiLang}
                        size="sm"
                      />
                    )}
                  </div>
                  <span className="nw-tabular rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] font-semibold text-stone-700">
                    {t.ownedCount(cluster.words?.length || 0)}
                  </span>
                </div>

                {/* Owned words */}
                <ul className="mt-3 space-y-2">
                  {(cluster.words || []).map((w) => (
                    <li
                      key={w.id || w.word}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-stone-100 bg-[#FAF8F4] px-3 py-2"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="nw-headword text-sm font-bold text-stone-900">
                            {w.word}
                          </span>
                          <PhoneticBadge
                            word={w.word}
                            phonetic={w.phonetic}
                            lang={lang}
                            uiLang={uiLang}
                            size="sm"
                          />
                          {speechAvailable && (
                            <button
                              type="button"
                              onClick={() => speakWord(w.word, lang)}
                              aria-label={w.word}
                              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-blue-700 hover:bg-blue-50"
                            >
                              <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                        {w.meaning && (
                          <p className="mt-0.5 text-xs text-stone-600">
                            {w.meaning}
                          </p>
                        )}
                      </div>
                      <span className="nw-tabular text-[11px] text-stone-500">
                        {w.interval ?? 0}d
                      </span>
                    </li>
                  ))}
                </ul>

                {/* Suggested expansions */}
                {Array.isArray(cluster.suggestedWords) &&
                  cluster.suggestedWords.length > 0 && (
                    <div className="mt-3.5">
                      <p className="mb-1.5 text-[11px] font-semibold tracking-wide text-stone-500 uppercase">
                        {t.suggestedTitle}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {cluster.suggestedWords.slice(0, 6).map((sw) => {
                          const isAdded = addedWords.has(sw);
                          const isAdding = addingWord === sw;
                          return (
                            <button
                              key={sw}
                              type="button"
                              disabled={isAdded || isAdding || !onQuickAddWord}
                              onClick={() => handleAddSuggested(sw)}
                              className={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                                isAdded
                                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                  : 'border-stone-200 bg-white text-stone-700 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-800'
                              } disabled:cursor-default`}
                            >
                              {isAdded ? (
                                <Check className="h-3 w-3" aria-hidden="true" />
                              ) : isAdding ? (
                                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                              ) : (
                                <Plus className="h-3 w-3" aria-hidden="true" />
                              )}
                              <span>{sw}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
              </div>

              {/* Action buttons */}
              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-stone-100 pt-3">
                {onOpenNuance && (
                  <button
                    type="button"
                    onClick={() => onOpenNuance(cluster.words)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                  >
                    <GitCompareArrows className="h-3.5 w-3.5 text-blue-700" aria-hidden="true" />
                    {t.compareBtn}
                  </button>
                )}
                {onOpenQuiz && cluster.words?.length >= 2 && (
                  <button
                    type="button"
                    onClick={() => onOpenQuiz(cluster.words)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                  >
                    <HelpCircle className="h-3.5 w-3.5 text-indigo-700" aria-hidden="true" />
                    {t.quizBtn}
                  </button>
                )}
                {onPracticeCluster && (
                  <button
                    type="button"
                    onClick={() => onPracticeCluster(cluster.words)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800"
                  >
                    <Play className="h-3 w-3" aria-hidden="true" />
                    {t.practiceBtn}
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
