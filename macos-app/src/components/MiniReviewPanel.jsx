import { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  ExternalLink,
  RotateCcw,
  Volume2,
  X,
} from 'lucide-react';
import { api, subscribeTauriEvent } from '../utils/tauriApi';
import { getT } from '../utils/i18n';

const MINI_BATCH_SIZE = 5;

const RATING_CONFIG = [
  { key: 'again', quality: 1, shortcut: '1', cls: 'border-rose-200 bg-rose-50 text-rose-800 hover:bg-rose-100' },
  { key: 'hard', quality: 3, shortcut: '2', cls: 'border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100' },
  { key: 'good', quality: 4, shortcut: '3', cls: 'border-blue-200 bg-blue-50 text-blue-900 hover:bg-blue-100' },
  { key: 'easy', quality: 5, shortcut: '4', cls: 'border-emerald-200 bg-emerald-50 text-emerald-900 hover:bg-emerald-100' },
];

export default function MiniReviewPanel() {
  const [uiLang, setUiLang] = useState('vi');
  const [lang, setLang] = useState('English');
  const [queue, setQueue] = useState([]);
  const [totalDue, setTotalDue] = useState(0);
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [reviewedCount, setReviewedCount] = useState(0);
  const [intervals, setIntervals] = useState(null);
  const [loading, setLoading] = useState(true);
  const [ratingBusy, setRatingBusy] = useState(false);

  const t = getT(uiLang).miniReview;
  const reviewT = getT(uiLang).review;

  const loadDueBatch = useCallback(async () => {
    setLoading(true);
    try {
      const state = await api.getAppState();
      const nextUi = state?.config?.uiLang === 'en' ? 'en' : 'vi';
      const nextLang = state?.config?.lang || 'English';
      setUiLang(nextUi);
      setLang(nextLang);
      const due = await api.listWords({ lang: nextLang, dueOnly: true });
      const list = Array.isArray(due) ? due : [];
      setTotalDue(list.length);
      setQueue(list.slice(0, MINI_BATCH_SIZE));
      setIndex(0);
      setFlipped(false);
      setReviewedCount(0);
    } catch {
      setQueue([]);
      setTotalDue(0);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDueBatch();
  }, [loadDueBatch]);

  useEffect(() => {
    document.documentElement.lang = uiLang;
  }, [uiLang]);

  useEffect(() => {
    return subscribeTauriEvent('notewords:mini-review-open', () => {
      loadDueBatch();
    });
  }, [loadDueBatch]);

  const currentCard = queue[index] || null;
  const sessionDone = !loading && queue.length > 0 && index >= queue.length;
  const remainingAfterSession = Math.max(0, totalDue - reviewedCount);

  useEffect(() => {
    if (!currentCard) {
      setIntervals(null);
      return;
    }
    let active = true;
    api
      .previewIntervals(currentCard, uiLang)
      .then((res) => {
        if (active) setIntervals(res);
      })
      .catch(() => {
        if (active) setIntervals(null);
      });
    return () => {
      active = false;
    };
  }, [currentCard, uiLang]);

  const handleClose = useCallback(() => {
    api.hideWindow('mini-review').catch(() => {});
  }, []);

  const handleSpeak = useCallback(() => {
    if (!currentCard?.word) return;
    api.speakWord(currentCard.word, lang).catch(() => {});
  }, [currentCard, lang]);

  const handleRate = useCallback(
    async (quality) => {
      if (!currentCard || ratingBusy) return;
      setRatingBusy(true);
      try {
        await api.reviewWord(currentCard.id, quality, lang);
        setReviewedCount((c) => c + 1);
        setIndex((i) => i + 1);
        setFlipped(false);
      } catch {
        // Ignore transient errors
      } finally {
        setRatingBusy(false);
      }
    },
    [currentCard, lang, ratingBusy]
  );

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleClose();
        return;
      }
      if (!currentCard) return;
      if (e.key === ' ' || e.key === 'Enter') {
        if (!flipped) {
          e.preventDefault();
          setFlipped(true);
        }
      } else if (e.key.toLowerCase() === 'p') {
        e.preventDefault();
        handleSpeak();
      } else if (flipped && ['1', '2', '3', '4'].includes(e.key)) {
        e.preventDefault();
        const cfg = RATING_CONFIG[Number(e.key) - 1];
        if (cfg) handleRate(cfg.quality);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentCard, flipped, handleClose, handleRate, handleSpeak]);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden rounded-2xl border border-stone-200/90 bg-[var(--nw-bg)] text-[var(--nw-ink)] select-none">
      {/* Draggable header */}
      <div
        data-tauri-drag-region
        className="flex items-center justify-between gap-2 border-b border-stone-200/80 bg-white/95 px-4 py-2.5"
      >
        <div data-tauri-drag-region className="flex items-center gap-2">
          <BookOpen className="h-4 w-4 text-blue-700" aria-hidden="true" />
          <span className="text-xs font-bold text-stone-900">{t.title}</span>
          <span className="rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 text-[10px] font-semibold text-blue-800">
            {t.dueBadge(Math.max(0, totalDue - reviewedCount))}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => api.openMainWindow().catch(() => {})}
            title={t.openFullApp}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold text-stone-600 hover:bg-stone-100 hover:text-stone-900"
          >
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
            <span>{t.openFullApp}</span>
          </button>
          <button
            type="button"
            onClick={handleClose}
            aria-label={t.closeAria}
            className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-stone-500 hover:bg-stone-100 hover:text-stone-900"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Main body */}
      <div className="flex flex-1 flex-col justify-between p-4">
        {loading ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2">
            <div className="h-6 w-36 rounded-lg bg-stone-200/70 motion-safe:animate-pulse" />
            <div className="h-4 w-52 rounded-lg bg-stone-200/60 motion-safe:animate-pulse" />
          </div>
        ) : queue.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center text-center">
            <CheckCircle2 className="h-10 w-10 text-emerald-600" aria-hidden="true" />
            <h2 className="mt-3 text-sm font-bold text-stone-900">{t.emptyTitle}</h2>
            <p className="mt-1 text-xs text-stone-600">{t.emptyDesc}</p>
            <button
              type="button"
              onClick={() => api.openMainWindow().catch(() => {})}
              className="mt-4 cursor-pointer rounded-xl bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
            >
              {t.openFullApp}
            </button>
          </div>
        ) : sessionDone ? (
          <div className="flex flex-1 flex-col items-center justify-center text-center">
            <CheckCircle2 className="h-10 w-10 text-emerald-600" aria-hidden="true" />
            <h2 className="mt-3 text-sm font-bold text-stone-900">{t.doneTitle}</h2>
            <p className="mt-1 text-xs text-stone-600">{t.doneDesc(reviewedCount)}</p>
            <div className="mt-4 flex items-center gap-2">
              {remainingAfterSession > 0 && (
                <button
                  type="button"
                  onClick={loadDueBatch}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-800"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t.continueMore(remainingAfterSession)}</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleClose}
                className="cursor-pointer rounded-xl border border-stone-200 bg-white px-3.5 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
              >
                {t.closeAria}
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between text-[11px] font-semibold text-stone-500">
              <span>{t.progress(index + 1, queue.length)}</span>
              {currentCard.partOfSpeech && (
                <span className="rounded bg-stone-200/70 px-1.5 py-0.5 text-[10px] font-semibold text-stone-700">
                  {currentCard.partOfSpeech}
                </span>
              )}
            </div>

            <div className="my-2 flex flex-1 flex-col justify-center rounded-2xl border border-stone-200 bg-white p-5 shadow-xs">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="nw-headword nw-selectable break-words text-2xl font-bold text-stone-900">
                    {currentCard.word}
                  </h2>
                  {currentCard.phonetic && (
                    <p className="mt-0.5 font-mono text-xs text-blue-700">
                      {currentCard.phonetic}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={handleSpeak}
                  aria-label={t.pronounceAria}
                  className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-stone-200 bg-stone-50 text-stone-700 hover:bg-blue-50 hover:text-blue-700"
                >
                  <Volume2 className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              {currentCard.context && (
                <p className="nw-selectable mt-3 rounded-xl bg-stone-50 px-3 py-2 text-xs leading-relaxed text-stone-600 italic">
                  “{currentCard.context}”
                </p>
              )}

              {flipped && (
                <div className="mt-4 border-t border-stone-100 pt-3">
                  <p className="nw-selectable text-base font-semibold text-stone-900">
                    {currentCard.meaning || '—'}
                  </p>
                </div>
              )}
            </div>

            {!flipped ? (
              <button
                type="button"
                onClick={() => setFlipped(true)}
                className="w-full cursor-pointer rounded-xl bg-blue-700 py-2.5 text-xs font-semibold text-white shadow-xs hover:bg-blue-800"
              >
                {t.flipBtn}
              </button>
            ) : (
              <div className="grid grid-cols-4 gap-1.5">
                {RATING_CONFIG.map(({ key, quality, shortcut, cls }) => {
                  const meta = reviewT.ratings[key];
                  const nextInterval = intervals?.[key] || '';
                  return (
                    <button
                      key={key}
                      type="button"
                      disabled={ratingBusy}
                      onClick={() => handleRate(quality)}
                      className={`flex cursor-pointer flex-col items-center rounded-xl border px-1.5 py-2 text-center transition-colors disabled:opacity-50 ${cls}`}
                    >
                      <span className="text-xs font-bold">{meta.label}</span>
                      <span className="mt-0.5 text-[10px] font-medium opacity-80">
                        {nextInterval || shortcut}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            <p className="mt-2 text-center text-[10px] font-medium text-stone-500">
              {t.shortcutsHint}
            </p>
          </>
        )}
      </div>
    </div>
  );
}
