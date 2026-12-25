import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Search,
  Volume2,
  X,
} from 'lucide-react';
import PhoneticBadge from './PhoneticBadge';
import { api } from '../utils/tauriApi';
import { getT } from '../utils/i18n';

const VI_STOP_WORDS = new Set(['của', 'và', 'là', 'một', 'những', 'các', 'có', 'được', 'cho', 'trong', 'sự', 'việc']);

function normalizeVietnamesePhrases(meaning) {
  if (!meaning) return [];
  return String(meaning)
    .toLowerCase()
    .split(/[,;/|()]+/)
    .map((part) => part.replace(/[.!?:"'`]/g, '').replace(/\s+/g, ' ').trim())
    .filter((p) => p.length >= 3 && !VI_STOP_WORDS.has(p));
}

function buildSynonymClusters(words, synonymsMap) {
  if (!words.length) return [];

  const n = words.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const wordIndexByLower = new Map();
  const synSets = words.map((w, idx) => {
    const lower = String(w.word || '').trim().toLowerCase();
    if (lower) wordIndexByLower.set(lower, idx);
    const entry = synonymsMap[lower];
    return new Set([...(entry?.synonyms || []), ...(entry?.related || [])].map((s) => s.toLowerCase()));
  });

  // Signal 1: Direct Datamuse synonym link or >=2 shared synonym bridges
  for (let i = 0; i < n; i += 1) {
    const wi = String(words[i].word || '').trim().toLowerCase();
    for (const syn of synSets[i]) {
      const targetIdx = wordIndexByLower.get(syn);
      if (targetIdx !== undefined && targetIdx !== i) {
        union(i, targetIdx);
      }
    }
    if (wi && synSets[i].size > 0) {
      for (let j = i + 1; j < n; j += 1) {
        if (find(i) === find(j) || synSets[j].size === 0) continue;
        let shared = 0;
        for (const s of synSets[i]) {
          if (synSets[j].has(s)) {
            shared += 1;
            if (shared >= 2) break;
          }
        }
        if (shared >= 2) union(i, j);
      }
    }
  }

  // Signal 2: Shared Vietnamese meaning phrase + same POS (if both have POS)
  const phraseBuckets = new Map();
  words.forEach((w, idx) => {
    const phrases = normalizeVietnamesePhrases(w.meaning);
    const pos = String(w.partOfSpeech || '').trim().toLowerCase();
    for (const p of phrases) {
      const key = `${pos}::${p}`;
      if (!phraseBuckets.has(key)) phraseBuckets.set(key, []);
      phraseBuckets.get(key).push(idx);
    }
  });
  for (const bucket of phraseBuckets.values()) {
    if (bucket.length >= 2 && bucket.length <= 8) {
      for (let k = 1; k < bucket.length; k += 1) {
        union(bucket[0], bucket[k]);
      }
    }
  }

  // Group into clusters (keep clusters with >= 2 words, OR >= 1 word with Datamuse suggestions)
  const groups = new Map();
  for (let i = 0; i < n; i += 1) {
    const root = find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(words[i]);
  }

  const clusters = [];
  for (const [root, memberWords] of groups.entries()) {
    const memberLowerSet = new Set(memberWords.map((w) => w.word.toLowerCase()));
    const suggestionCounts = new Map();
    for (const mw of memberWords) {
      const entry = synonymsMap[mw.word.toLowerCase()];
      for (const s of entry?.synonyms || []) {
        const lower = s.toLowerCase();
        if (!memberLowerSet.has(lower) && !wordIndexByLower.has(lower)) {
          suggestionCounts.set(lower, (suggestionCounts.get(lower) || 0) + 1);
        }
      }
    }
    const suggestions = Array.from(suggestionCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([word]) => word);

    if (memberWords.length < 2 && suggestions.length === 0) continue;

    // Derive label from most frequent Vietnamese phrase or lead word
    const labelCounts = new Map();
    for (const mw of memberWords) {
      for (const p of normalizeVietnamesePhrases(mw.meaning)) {
        labelCounts.set(p, (labelCounts.get(p) || 0) + 1);
      }
    }
    const topLabel = Array.from(labelCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0];
    const pos = memberWords.find((w) => w.partOfSpeech)?.partOfSpeech || '';
    const title = topLabel
      ? topLabel.charAt(0).toUpperCase() + topLabel.slice(1)
      : memberWords.map((w) => w.word).slice(0, 3).join(' · ');

    clusters.push({
      id: `cluster-${root}`,
      title,
      pos,
      words: memberWords,
      suggestions,
    });
  }

  return clusters.sort((a, b) => b.words.length - a.words.length || a.title.localeCompare(b.title));
}

export default function SynonymClustersView({
  words,
  lang,
  uiLang,
  onQuickAddWord,
  onPracticeCluster,
  onToast,
}) {
  const t = getT(uiLang).synonyms;
  const [synonymsMap, setSynonymsMap] = useState({});
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [addedWords, setAddedWords] = useState(() => new Set());
  const [addingWord, setAddingWord] = useState('');

  const loadSynonyms = useCallback(async () => {
    const uniqueWords = Array.from(
      new Set(words.map((w) => String(w.word || '').trim().toLowerCase()).filter(Boolean))
    );
    if (!uniqueWords.length) {
      setSynonymsMap({});
      return;
    }
    setLoading(true);
    try {
      const batch = uniqueWords.slice(0, 120);
      const res = await api.getWordSynonymsBatch(batch);
      setSynonymsMap(res || {});
    } catch (err) {
      onToast?.(String(err), 'error');
    } finally {
      setLoading(false);
    }
  }, [words, onToast]);

  useEffect(() => {
    loadSynonyms();
  }, [loadSynonyms]);

  const clusters = useMemo(
    () => buildSynonymClusters(words, synonymsMap),
    [words, synonymsMap]
  );

  const filteredClusters = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return clusters;
    return clusters.filter((c) => {
      if (c.title.toLowerCase().includes(q)) return true;
      if (c.words.some((w) => w.word.toLowerCase().includes(q) || (w.meaning || '').toLowerCase().includes(q))) {
        return true;
      }
      return c.suggestions.some((s) => s.toLowerCase().includes(q));
    });
  }, [clusters, search]);

  const handleQuickAdd = async (suggestedWord) => {
    if (!onQuickAddWord) return;
    setAddingWord(suggestedWord);
    try {
      await onQuickAddWord({ word: suggestedWord });
      setAddedWords((prev) => {
        const next = new Set(prev);
        next.add(suggestedWord.toLowerCase());
        return next;
      });
    } catch (err) {
      onToast?.(String(err), 'error');
    } finally {
      setAddingWord('');
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative min-w-[240px] flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-stone-500"
            aria-hidden="true"
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t.searchPlaceholder}
            className="nw-selectable w-full rounded-xl border border-stone-200 bg-white py-2 pr-9 pl-10 text-sm text-stone-900 shadow-2xs placeholder:text-stone-500 focus:border-blue-700 focus:outline-none"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer rounded p-1 text-stone-500 hover:bg-stone-100"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 text-xs">
          <span className="font-semibold text-stone-500 nw-tabular">
            {t.clusterCount(filteredClusters.length)}
          </span>
          <button
            type="button"
            disabled={loading}
            onClick={loadSynonyms}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-semibold text-stone-700 shadow-2xs hover:bg-stone-50 disabled:opacity-60"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>{t.refreshBtn}</span>
          </button>
        </div>
      </div>

      {loading && clusters.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-2xl border border-stone-200 bg-white p-12 text-center shadow-xs">
          <Loader2 className="h-6 w-6 animate-spin text-blue-700" aria-hidden="true" />
          <p className="text-xs font-medium text-stone-600">{t.loading}</p>
        </div>
      ) : filteredClusters.length === 0 ? (
        <div className="flex flex-1 items-center justify-center rounded-2xl border border-stone-200 bg-white p-12 text-center shadow-xs">
          <p className="text-sm text-stone-600">{t.empty}</p>
        </div>
      ) : (
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-none pr-1">
          {filteredClusters.map((cluster) => (
            <section
              key={cluster.id}
              className="rounded-2xl border border-stone-200 bg-white p-4 shadow-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="nw-headword text-base font-bold text-stone-900">
                    {cluster.title}
                  </h3>
                  {cluster.pos && (
                    <span className="rounded bg-stone-100 px-1.5 py-0.5 text-[10px] font-semibold text-stone-600">
                      {cluster.pos}
                    </span>
                  )}
                  <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-semibold text-blue-800 nw-tabular">
                    {t.wordsCount(cluster.words.length)}
                  </span>
                </div>

                {onPracticeCluster && (
                  <button
                    type="button"
                    onClick={() => onPracticeCluster(cluster.words)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-blue-700 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-blue-800"
                  >
                    <Play className="h-3 w-3" aria-hidden="true" />
                    <span>{t.practiceCluster}</span>
                  </button>
                )}
              </div>

              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {cluster.words.map((w) => (
                  <div
                    key={w.id}
                    className="flex items-start justify-between gap-2 rounded-xl border border-stone-100 bg-[var(--nw-bg)] px-3 py-2"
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
                          compact
                        />
                      </div>
                      <p className="mt-0.5 truncate text-xs text-stone-600">
                        {w.meaning || '—'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => api.speakWord(w.word, lang).catch(() => {})}
                      className="shrink-0 cursor-pointer rounded-md p-1.5 text-stone-500 hover:bg-blue-50 hover:text-blue-700"
                    >
                      <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>

              {cluster.suggestions.length > 0 && (
                <div className="mt-3 border-t border-stone-100 pt-2.5">
                  <p className="mb-1.5 text-[11px] font-semibold text-stone-500">
                    {t.suggested}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {cluster.suggestions.map((sug) => {
                      const isAdded = addedWords.has(sug.toLowerCase());
                      const isAdding = addingWord === sug;
                      return (
                        <button
                          key={sug}
                          type="button"
                          disabled={isAdded || isAdding}
                          onClick={() => handleQuickAdd(sug)}
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                            isAdded
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                              : 'cursor-pointer border-stone-200 bg-white text-stone-700 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-800'
                          }`}
                        >
                          {isAdded ? (
                            <Check className="h-3 w-3" aria-hidden="true" />
                          ) : isAdding ? (
                            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                          ) : (
                            <Plus className="h-3 w-3" aria-hidden="true" />
                          )}
                          <span>{sug}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
