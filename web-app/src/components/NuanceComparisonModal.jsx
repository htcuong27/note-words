import { useEffect, useState } from 'react';
import {
  BookOpen,
  Loader2,
  Sparkles,
  Volume2,
  X,
  HelpCircle,
} from 'lucide-react';
import { compareNuance, fetchFreeDictionaryNuance } from '../utils/aiClient';
import { getTranslations } from '../utils/i18n';
import { isSpeechSupported, speakWord } from '../utils/speech';
import PartOfSpeechBadge from './PartOfSpeechBadge';
import PhoneticBadge from './PhoneticBadge';

function normalizeComparisonEntries(raw, words) {
  const byWord = new Map(
    words.map((w) => [String(w.word || '').trim().toLowerCase(), w])
  );

  const rawItems = Array.isArray(raw?.comparisons)
    ? raw.comparisons
    : Array.isArray(raw?.items)
      ? raw.items
      : Array.isArray(raw?.words)
        ? raw.words
        : Array.isArray(raw)
          ? raw
          : [];

  if (rawItems.length === 0) return [];

  return rawItems.map((entry) => {
    const key = String(entry?.word || '').trim().toLowerCase();
    const base = byWord.get(key) || {};
    const collocations = Array.isArray(entry?.collocations)
      ? entry.collocations
      : [];
    return {
      id: base.id || entry.word,
      word: entry.word || base.word || '',
      phonetic: entry.phonetic || base.phonetic || '',
      partOfSpeech: entry.partOfSpeech || base.partOfSpeech || '',
      meaning: entry.meaning || base.meaning || '',
      formality: entry.formality || entry.register || '—',
      context: entry.context || entry.whenToUse || entry.definition || '—',
      difference: entry.difference || entry.coreNuance || entry.keyDifference || '—',
      collocations,
      example: entry.example || base.context || '',
    };
  });
}

export default function NuanceComparisonModal({
  open,
  words = [],
  lang = 'English',
  uiLang = 'vi',
  onClose,
  onStartQuiz,
}) {
  const [loading, setLoading] = useState(false);
  const [source, setSource] = useState('free'); // 'ai' | 'free'
  const [entries, setEntries] = useState([]);
  const [questions, setQuestions] = useState([]);
  const [error, setError] = useState('');

  const t = getTranslations(uiLang).nuance;
  const speechAvailable = isSpeechSupported();

  useEffect(() => {
    if (!open || words.length === 0) return;

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, words.length, onClose]);

  useEffect(() => {
    if (!open || words.length === 0) return;
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError('');
      setEntries([]);
      setQuestions([]);

      const payloadWords = words.slice(0, 6).map((w) => ({
        id: w.id,
        word: w.word,
        meaning: w.meaning || '',
        partOfSpeech: w.partOfSpeech || '',
        context: w.context || '',
        phonetic: w.phonetic || '',
      }));

      try {
        const aiRes = await compareNuance({ words: payloadWords, uiLang });
        if (!cancelled && aiRes && aiRes.ok !== false) {
          const data = aiRes.data || aiRes;
          const normalized = normalizeComparisonEntries(data, payloadWords);
          if (normalized.length > 0) {
            setSource('ai');
            setEntries(normalized);
            setQuestions(
              Array.isArray(data?.nuanceQuestions)
                ? data.nuanceQuestions
                : Array.isArray(data?.questions)
                  ? data.questions
                  : []
            );
            setLoading(false);
            return;
          }
        }
      } catch {
        // Fallback to zero-cost Free Dictionary API below
      }

      try {
        const freeRes = await fetchFreeDictionaryNuance(payloadWords);
        if (!cancelled) {
          const normalized = normalizeComparisonEntries(freeRes, payloadWords);
          setSource('free');
          setEntries(
            normalized.length > 0
              ? normalized
              : payloadWords.map((w) => ({
                  id: w.id || w.word,
                  word: w.word,
                  phonetic: w.phonetic,
                  partOfSpeech: w.partOfSpeech,
                  meaning: w.meaning,
                  formality: '—',
                  context: w.meaning || '—',
                  difference: '—',
                  collocations: [],
                  example: w.context || '',
                }))
          );
        }
      } catch (err) {
        if (!cancelled) {
          setError(err?.message || t.emptyData);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [open, words, uiLang, t.emptyData]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t.modalTitle}
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/45 p-3 backdrop-blur-[2px] sm:p-6"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 px-5 py-4">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="nw-headword text-lg font-bold text-stone-900 sm:text-xl">
              {t.modalTitle}
            </h2>
            {!loading && entries.length > 0 && (
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${
                  source === 'ai'
                    ? 'bg-blue-50 text-blue-800 ring-blue-200'
                    : 'bg-stone-100 text-stone-700 ring-stone-200'
                }`}
              >
                {source === 'ai' ? (
                  <Sparkles className="h-3 w-3" aria-hidden="true" />
                ) : (
                  <BookOpen className="h-3 w-3" aria-hidden="true" />
                )}
                {source === 'ai' ? t.aiBadge : t.freeBadge}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.closeAria}
            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-stone-200 bg-white text-stone-600 transition-colors hover:bg-stone-100 hover:text-stone-900 focus-visible:outline-2 focus-visible:outline-blue-700"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-auto p-5">
          {loading ? (
            <div className="flex min-h-[200px] flex-col items-center justify-center gap-2 text-stone-600">
              <Loader2 className="h-6 w-6 animate-spin text-blue-700" aria-hidden="true" />
              <p className="text-sm font-medium">{t.loading}</p>
            </div>
          ) : error && entries.length === 0 ? (
            <p className="py-8 text-center text-sm text-rose-700">{error}</p>
          ) : entries.length === 0 ? (
            <p className="py-8 text-center text-sm text-stone-600">{t.emptyData}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-stone-200 bg-[#F6F2EA] text-xs font-semibold tracking-wide text-stone-700 uppercase">
                    <th className="px-3 py-2.5">{t.colWord}</th>
                    <th className="px-3 py-2.5">{t.colFormality}</th>
                    <th className="px-3 py-2.5">{t.colContext}</th>
                    <th className="px-3 py-2.5">{t.colDifference}</th>
                    <th className="px-3 py-2.5">{t.colCollocations}</th>
                    <th className="px-3 py-2.5">{t.colExample}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {entries.map((entry) => (
                    <tr key={entry.id || entry.word} className="align-top">
                      <td className="px-3 py-3">
                        <div className="flex items-center gap-1.5">
                          <span className="nw-headword text-base font-bold text-stone-900">
                            {entry.word}
                          </span>
                          {speechAvailable && (
                            <button
                              type="button"
                              onClick={() => speakWord(entry.word, lang)}
                              aria-label={entry.word}
                              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-blue-700 hover:bg-blue-50"
                            >
                              <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                          <PartOfSpeechBadge
                            partOfSpeech={entry.partOfSpeech}
                            uiLang={uiLang}
                            size="sm"
                          />
                          <PhoneticBadge
                            word={entry.word}
                            phonetic={entry.phonetic}
                            lang={lang}
                            uiLang={uiLang}
                            size="sm"
                          />
                        </div>
                        {entry.meaning && (
                          <p className="mt-1 text-xs font-medium text-stone-600">
                            {entry.meaning}
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-3 text-xs font-medium text-stone-700">
                        {entry.formality}
                      </td>
                      <td className="px-3 py-3 text-xs leading-relaxed text-stone-700">
                        {entry.context}
                      </td>
                      <td className="px-3 py-3 text-xs leading-relaxed text-stone-800">
                        {entry.difference}
                      </td>
                      <td className="px-3 py-3">
                        {entry.collocations.length > 0 ? (
                          <div className="flex flex-wrap gap-1">
                            {entry.collocations.map((col, i) => (
                              <span
                                key={`${col}-${i}`}
                                className="rounded-full border border-stone-200 bg-[#FAF8F4] px-2 py-0.5 text-[11px] font-medium text-stone-700"
                              >
                                {col}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="text-xs text-stone-500">—</span>
                        )}
                      </td>
                      <td className="px-3 py-3 text-xs leading-relaxed text-stone-700 italic">
                        {entry.example ? `“${entry.example}”` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-stone-200 bg-[#FAF8F4] px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex cursor-pointer items-center rounded-xl border border-stone-300 bg-white px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
          >
            {t.quizClose}
          </button>
          {onStartQuiz && (
            <button
              type="button"
              onClick={() => onStartQuiz(words, questions)}
              disabled={loading}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-blue-800 disabled:opacity-50"
            >
              <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t.startQuizBtn}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
