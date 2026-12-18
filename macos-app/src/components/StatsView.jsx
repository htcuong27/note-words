import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Flame,
  TrendingUp,
  Volume2,
} from 'lucide-react';
import { api } from '../utils/tauriApi';
import { getT } from '../utils/i18n';

function heatmapCellColor(count) {
  if (!count || count <= 0) return 'bg-stone-100 border-stone-200/70';
  if (count <= 3) return 'bg-blue-200 border-blue-300/70';
  if (count <= 8) return 'bg-blue-400 border-blue-500/70';
  if (count <= 15) return 'bg-blue-600 border-blue-700/70';
  return 'bg-blue-800 border-blue-900/70';
}

export default function StatsView({ lang, uiLang, onToast }) {
  const t = getT(uiLang).stats;
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getReviewAnalytics(lang, 90);
      setData(res);
    } catch (err) {
      onToast?.(String(err), 'error');
    } finally {
      setLoading(false);
    }
  }, [lang, onToast]);

  useEffect(() => {
    loadAnalytics();
  }, [loadAnalytics]);

  if (loading && !data) {
    return (
      <div className="mx-auto max-w-4xl space-y-4 pb-10">
        <div className="h-8 w-52 rounded-lg bg-stone-200/70 motion-safe:animate-pulse" />
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-24 rounded-2xl bg-white border border-stone-200 motion-safe:animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  const total = data?.totalWords || 0;
  const newCount = data?.newWords || 0;
  const learningCount = data?.learningWords || 0;
  const masteredCount = data?.masteredWords || 0;
  const pct = (n) => (total > 0 ? Math.round((n / total) * 100) : 0);

  const forecast = data?.forecast || [];
  const maxForecast = Math.max(1, ...forecast.map((d) => d.count || 0));
  const heatmap = data?.heatmap || [];
  const hardWords = data?.hardWords || [];

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-5 pb-10">
      <header>
        <h1 className="nw-headword text-2xl font-bold text-stone-900">{t.title}</h1>
        <p className="mt-1 text-sm text-stone-600">{t.subtitle}</p>
      </header>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-2xl border border-stone-200 bg-white p-4">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-stone-600">
            <Flame className="h-4 w-4 text-amber-600" aria-hidden="true" />
            <span>{t.streak}</span>
          </div>
          <p className="mt-2 text-2xl font-bold text-stone-900 nw-tabular">
            {data?.streak ?? 0}{' '}
            <span className="text-xs font-semibold text-stone-500">{t.daysUnit}</span>
          </p>
          <p className="mt-1 text-[11px] text-stone-500">
            {t.longestStreak(data?.longestStreak ?? 0)}
          </p>
        </div>

        <div className="rounded-2xl border border-stone-200 bg-white p-4">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-stone-600">
            <Activity className="h-4 w-4 text-blue-700" aria-hidden="true" />
            <span>{t.reviewedToday}</span>
          </div>
          <p className="mt-2 text-2xl font-bold text-stone-900 nw-tabular">
            {data?.reviewedToday ?? 0}
          </p>
          <p className="mt-1 text-[11px] text-stone-500">
            {t.totalReviews(data?.totalReviews ?? 0)}
          </p>
        </div>

        <div className="rounded-2xl border border-stone-200 bg-white p-4">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-stone-600">
            <TrendingUp className="h-4 w-4 text-emerald-700" aria-hidden="true" />
            <span>{t.retentionRate}</span>
          </div>
          <p className="mt-2 text-2xl font-bold text-stone-900 nw-tabular">
            {data?.retentionRate ?? 0}%
          </p>
          <p className="mt-1 text-[11px] text-stone-500">{t.retentionSub}</p>
        </div>

        <div className="rounded-2xl border border-stone-200 bg-white p-4">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-stone-600">
            <CheckCircle2 className="h-4 w-4 text-blue-700" aria-hidden="true" />
            <span>{t.dueWords}</span>
          </div>
          <p className="mt-2 text-2xl font-bold text-stone-900 nw-tabular">
            {data?.dueWords ?? 0}
          </p>
          <p className="mt-1 text-[11px] text-stone-500">{t.totalWordsSub(total)}</p>
        </div>
      </div>

      {/* Mastery Breakdown */}
      <section className="rounded-2xl border border-stone-200 bg-white p-5">
        <h2 className="text-sm font-bold text-stone-900">{t.masteryTitle}</h2>
        <div className="mt-3 flex h-3 w-full overflow-hidden rounded-full bg-stone-100">
          {masteredCount > 0 && (
            <div
              className="bg-emerald-600 transition-all"
              style={{ width: `${pct(masteredCount)}%` }}
            />
          )}
          {learningCount > 0 && (
            <div
              className="bg-blue-600 transition-all"
              style={{ width: `${pct(learningCount)}%` }}
            />
          )}
          {newCount > 0 && (
            <div
              className="bg-stone-300 transition-all"
              style={{ width: `${pct(newCount)}%` }}
            />
          )}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-5 text-xs">
          <span className="inline-flex items-center gap-1.5 text-stone-700">
            <span className="h-2.5 w-2.5 rounded-full bg-emerald-600" />
            <strong>{t.masteredLabel}:</strong> {masteredCount} ({pct(masteredCount)}%)
          </span>
          <span className="inline-flex items-center gap-1.5 text-stone-700">
            <span className="h-2.5 w-2.5 rounded-full bg-blue-600" />
            <strong>{t.learningLabel}:</strong> {learningCount} ({pct(learningCount)}%)
          </span>
          <span className="inline-flex items-center gap-1.5 text-stone-700">
            <span className="h-2.5 w-2.5 rounded-full bg-stone-300" />
            <strong>{t.newLabel}:</strong> {newCount} ({pct(newCount)}%)
          </span>
        </div>
      </section>

      {/* 90-Day Heatmap + 7-Day Forecast */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="rounded-2xl border border-stone-200 bg-white p-5">
          <div className="flex items-center gap-2">
            <Calendar className="h-4 w-4 text-blue-700" aria-hidden="true" />
            <h2 className="text-sm font-bold text-stone-900">{t.heatmapTitle}</h2>
          </div>
          <div className="mt-3 grid grid-cols-15 gap-1">
            {heatmap.map((day) => (
              <div
                key={day.date}
                title={t.heatmapTooltip(day.date, day.count)}
                className={`h-3.5 w-full rounded-[3px] border ${heatmapCellColor(day.count)}`}
              />
            ))}
          </div>
        </section>

        <section className="rounded-2xl border border-stone-200 bg-white p-5">
          <h2 className="text-sm font-bold text-stone-900">{t.forecastTitle}</h2>
          <div className="mt-4 flex h-32 items-end justify-between gap-2">
            {forecast.map((day) => {
              const heightPct = Math.max(6, Math.round((day.count / maxForecast) * 100));
              return (
                <div key={day.date} className="flex flex-1 flex-col items-center gap-1.5">
                  <span className="text-[11px] font-bold text-stone-700 nw-tabular">
                    {day.count}
                  </span>
                  <div className="flex h-20 w-full items-end justify-center">
                    <div
                      className="w-full max-w-[32px] rounded-t-lg bg-blue-600/85 transition-all"
                      style={{ height: `${day.count > 0 ? heightPct : 4}%` }}
                    />
                  </div>
                  <span className="font-mono text-[10px] text-stone-500">
                    {day.date.slice(5)}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      </div>

      {/* Hard Words List */}
      <section className="rounded-2xl border border-stone-200 bg-white p-5">
        <div className="flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 text-amber-600" aria-hidden="true" />
          <h2 className="text-sm font-bold text-stone-900">{t.hardWordsTitle}</h2>
        </div>

        {hardWords.length === 0 ? (
          <p className="mt-3 text-xs text-stone-500">{t.hardWordsEmpty}</p>
        ) : (
          <div className="mt-3 divide-y divide-stone-100">
            {hardWords.map((w) => (
              <div key={w.id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => api.speakWord(w.word, lang).catch(() => {})}
                    aria-label={w.word}
                    className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-stone-500 hover:bg-blue-50 hover:text-blue-700"
                  >
                    <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <div className="min-w-0">
                    <p className="nw-headword truncate text-sm font-bold text-stone-900">
                      {w.word}{' '}
                      {w.phonetic && (
                        <span className="font-mono text-xs font-normal text-stone-500">
                          {w.phonetic}
                        </span>
                      )}
                    </p>
                    <p className="truncate text-xs text-stone-600">{w.meaning || '—'}</p>
                  </div>
                </div>
                <span className="shrink-0 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-amber-900 nw-tabular">
                  {t.easeBadge(Number(w.easeFactor || 2.5).toFixed(2))}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
