import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Calendar,
  CheckCircle2,
  Flame,
  Loader2,
  RefreshCw,
  Target,
  TrendingUp,
} from 'lucide-react';
import { getStats, getWords } from '../utils/api';
import { getTranslations } from '../utils/i18n';
import { getPosInfo, parsePartOfSpeech } from '../utils/partOfSpeech';
import { formatDateYYYYMMDD, getTodayDateString, isWordDue } from '../utils/sm2';

const DAILY_GOAL_KEY = 'NOTE_WORD_DAILY_GOAL';
const DEFAULT_DAILY_GOAL = 20;

function readDailyGoal() {
  try {
    const val = Number(localStorage.getItem(DAILY_GOAL_KEY));
    return Number.isFinite(val) && val >= 5 && val <= 500
      ? Math.round(val)
      : DEFAULT_DAILY_GOAL;
  } catch {
    return DEFAULT_DAILY_GOAL;
  }
}

function addDays(baseDate, offsetDays) {
  return new Date(
    baseDate.getFullYear(),
    baseDate.getMonth(),
    baseDate.getDate() + offsetDays
  );
}

function buildLocalStats(words) {
  const now = new Date();
  const today = getTodayDateString(now);

  let dueWords = 0;
  let newWords = 0;
  let learningWords = 0;
  let masteredWords = 0;
  let reviewedToday = 0;
  let easeSum = 0;
  let easeCount = 0;

  const forecastMap = new Map();
  for (let i = 0; i < 14; i += 1) {
    forecastMap.set(formatDateYYYYMMDD(addDays(now, i)), 0);
  }

  const heatmapMap = new Map();
  for (let i = 89; i >= 0; i -= 1) {
    heatmapMap.set(formatDateYYYYMMDD(addDays(now, -i)), 0);
  }

  const posMap = new Map();

  for (const w of words) {
    if (isWordDue(w, now)) dueWords += 1;

    const rep = Number(w.repetition) || 0;
    const interval = Number(w.interval) || 0;
    if (rep === 0) newWords += 1;
    else if (interval >= 21) masteredWords += 1;
    else learningWords += 1;

    if (rep > 0) {
      const ef = Number(w.easeFactor) || 2.5;
      easeSum += ef;
      easeCount += 1;
    }

    const nextDate = String(w.nextReviewDate || '').slice(0, 10);
    if (!nextDate || nextDate <= today) {
      forecastMap.set(today, (forecastMap.get(today) || 0) + 1);
    } else if (forecastMap.has(nextDate)) {
      forecastMap.set(nextDate, (forecastMap.get(nextDate) || 0) + 1);
    }

    if (w.lastReviewedAt) {
      const parsed = new Date(w.lastReviewedAt);
      if (!Number.isNaN(parsed.getTime())) {
        const reviewedDay = formatDateYYYYMMDD(parsed);
        if (reviewedDay === today) reviewedToday += 1;
        if (heatmapMap.has(reviewedDay)) {
          heatmapMap.set(reviewedDay, (heatmapMap.get(reviewedDay) || 0) + 1);
        }
      }
    }

    const tags = parsePartOfSpeech(w.partOfSpeech);
    for (const tag of tags) {
      posMap.set(tag, (posMap.get(tag) || 0) + 1);
    }
  }

  // Estimate streak from heatmap days
  let streak = 0;
  for (let i = 0; i < 90; i += 1) {
    const key = formatDateYYYYMMDD(addDays(now, -i));
    const count = heatmapMap.get(key) || 0;
    if (count > 0) {
      streak += 1;
    } else if (i > 0) {
      break;
    }
  }

  let longestStreak = 0;
  let running = 0;
  for (const count of heatmapMap.values()) {
    if (count > 0) {
      running += 1;
      if (running > longestStreak) longestStreak = running;
    } else {
      running = 0;
    }
  }

  // Approximate retention from average ease factor when server logs are unavailable
  const avgEase = easeCount > 0 ? easeSum / easeCount : 2.5;
  const retentionRate =
    easeCount > 0
      ? Math.max(50, Math.min(99, Math.round(((avgEase - 1.3) / 1.4) * 35 + 62)))
      : null;

  return {
    totalWords: words.length,
    dueWords,
    newWords,
    learningWords,
    masteredWords,
    reviewedToday,
    streak,
    longestStreak,
    retentionRate,
    forecast: Array.from(forecastMap.entries()).map(([date, count]) => ({
      date,
      count,
    })),
    heatmap: Array.from(heatmapMap.entries()).map(([date, count]) => ({
      date,
      count,
    })),
    posBreakdown: Array.from(posMap.entries())
      .map(([pos, count]) => ({ pos, count }))
      .sort((a, b) => b.count - a.count),
  };
}

function normalizeServerHeatmap(serverHeatmap) {
  const now = new Date();
  const byDate = new Map();
  if (Array.isArray(serverHeatmap)) {
    for (const item of serverHeatmap) {
      if (item?.date) byDate.set(String(item.date).slice(0, 10), Number(item.count) || 0);
    }
  } else if (serverHeatmap && typeof serverHeatmap === 'object') {
    for (const [k, v] of Object.entries(serverHeatmap)) {
      byDate.set(String(k).slice(0, 10), Number(v) || 0);
    }
  }
  const list = [];
  for (let i = 89; i >= 0; i -= 1) {
    const key = formatDateYYYYMMDD(addDays(now, -i));
    list.push({ date: key, count: byDate.get(key) || 0 });
  }
  return list;
}

function getHeatColor(count) {
  if (count <= 0) return 'bg-stone-100 dark:bg-stone-800';
  if (count <= 3) return 'bg-emerald-200 dark:bg-emerald-900/80';
  if (count <= 8) return 'bg-emerald-400 dark:bg-emerald-700';
  if (count <= 15) return 'bg-emerald-600 dark:bg-emerald-500';
  return 'bg-emerald-800 dark:bg-emerald-400';
}

export default function StatsPage({
  apiUrl,
  currentLang,
  uiLang = 'vi',
  onOpenSettings,
}) {
  const [words, setWords] = useState([]);
  const [serverStats, setServerStats] = useState(null);
  const [loading, setLoading] = useState(false);
  const [dailyGoal, setDailyGoal] = useState(() => readDailyGoal());

  const t = getTranslations(uiLang).stats;

  const loadAnalytics = useCallback(
    async ({ forceRefresh = false } = {}) => {
      if (!apiUrl) {
        setWords([]);
        setServerStats(null);
        return;
      }
      setLoading(true);
      try {
        const [wordList, remoteStats] = await Promise.all([
          getWords({ lang: currentLang, dueOnly: false, forceRefresh }),
          getStats({ lang: currentLang, days: 90 }),
        ]);
        setWords(wordList);
        setServerStats(remoteStats);
      } catch {
        // Non-fatal
      } finally {
        setLoading(false);
      }
    },
    [apiUrl, currentLang]
  );

  useEffect(() => {
    loadAnalytics();
  }, [loadAnalytics]);

  const localStats = useMemo(() => buildLocalStats(words), [words]);

  const merged = useMemo(() => {
    if (!serverStats) {
      return { ...localStats, isServerSynced: false };
    }
    const forecast = Array.isArray(serverStats.forecast) && serverStats.forecast.length > 0
      ? serverStats.forecast.slice(0, 14)
      : localStats.forecast;
    const heatmap = serverStats.heatmap
      ? normalizeServerHeatmap(serverStats.heatmap)
      : localStats.heatmap;
    const posBreakdown = Array.isArray(serverStats.posBreakdown)
      ? serverStats.posBreakdown
      : serverStats.posBreakdown && typeof serverStats.posBreakdown === 'object'
        ? Object.entries(serverStats.posBreakdown)
            .map(([pos, count]) => ({ pos, count: Number(count) || 0 }))
            .sort((a, b) => b.count - a.count)
        : localStats.posBreakdown;

    return {
      totalWords: serverStats.totalWords ?? localStats.totalWords,
      dueWords: serverStats.dueWords ?? localStats.dueWords,
      newWords: serverStats.newWords ?? localStats.newWords,
      learningWords: serverStats.learningWords ?? localStats.learningWords,
      masteredWords: serverStats.masteredWords ?? localStats.masteredWords,
      reviewedToday: serverStats.reviewedToday ?? localStats.reviewedToday,
      streak: serverStats.streak ?? localStats.streak,
      longestStreak: serverStats.longestStreak ?? localStats.longestStreak,
      retentionRate:
        serverStats.retentionRate !== undefined && serverStats.retentionRate !== null
          ? Math.round(Number(serverStats.retentionRate))
          : localStats.retentionRate,
      forecast,
      heatmap,
      posBreakdown,
      leeches: Array.isArray(serverStats.leeches) ? serverStats.leeches : [],
      isServerSynced: true,
    };
  }, [localStats, serverStats]);

  const leechItems = useMemo(() => {
    const byId = new Map(words.map((w) => [w.id, w]));
    return (merged.leeches || [])
      .slice(0, 10)
      .map((entry) => ({
        ...entry,
        wordObj: byId.get(entry.wordId) || null,
      }))
      .filter((entry) => entry.wordObj);
  }, [merged.leeches, words]);

  const handleGoalChange = (raw) => {
    const val = Math.max(5, Math.min(500, Number(raw) || DEFAULT_DAILY_GOAL));
    setDailyGoal(val);
    try {
      localStorage.setItem(DAILY_GOAL_KEY, String(val));
    } catch {
      // Ignore storage errors
    }
  };

  if (!apiUrl) {
    return (
      <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-10 text-center">
        <p className="text-sm font-medium text-stone-700">{t.noApiPrompt}</p>
        <button
          type="button"
          onClick={onOpenSettings}
          className="mt-4 inline-flex cursor-pointer items-center rounded-xl bg-blue-700 px-4 py-2 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-blue-800"
        >
          {t.openSettings}
        </button>
      </div>
    );
  }

  const totalSafe = Math.max(1, merged.totalWords);
  const newPct = Math.round((merged.newWords / totalSafe) * 100);
  const learningPct = Math.round((merged.learningWords / totalSafe) * 100);
  const masteredPct = Math.max(0, 100 - newPct - learningPct);
  const goalPct = Math.min(100, Math.round((merged.reviewedToday / Math.max(1, dailyGoal)) * 100));
  const maxForecast = Math.max(1, ...merged.forecast.map((d) => Number(d.count) || 0));
  const todayStr = getTodayDateString();

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="nw-headword text-xl font-bold text-stone-900 sm:text-2xl">
            {t.title}
          </h1>
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-stone-600">
            <span>
              {t.sheetPrefix}{' '}
              <span className="font-semibold text-blue-800">{currentLang}</span>
            </span>
            <span>·</span>
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium ring-1 ring-inset ${
                merged.isServerSynced
                  ? 'bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800'
                  : 'bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700'
              }`}
            >
              {merged.isServerSynced ? t.serverSyncedBadge : t.localEstimateBadge}
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={() => loadAnalytics({ forceRefresh: true })}
          disabled={loading}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-medium text-stone-700 shadow-2xs transition-colors hover:bg-stone-50 disabled:opacity-50"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-blue-700' : ''}`}
            aria-hidden="true"
          />
          {t.refresh}
        </button>
      </div>

      {loading && words.length === 0 ? (
        <div
          role="status"
          className="flex min-h-[220px] flex-col items-center justify-center rounded-2xl border border-stone-200 bg-white p-8 text-stone-600"
        >
          <Loader2 className="h-7 w-7 animate-spin text-blue-700" aria-hidden="true" />
          <p className="mt-3 text-sm font-medium">{t.loading}</p>
        </div>
      ) : (
        <>
          {/* KPI Grid */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-2xl border border-stone-200 bg-white p-4 shadow-2xs">
              <div className="flex items-center gap-1.5 text-xs font-medium text-stone-600">
                <BookOpen className="h-3.5 w-3.5 text-blue-700" aria-hidden="true" />
                <span>{t.totalWords}</span>
              </div>
              <p className="nw-tabular mt-1.5 text-2xl font-bold text-stone-900">
                {merged.totalWords}
              </p>
              <p className="nw-tabular mt-0.5 text-xs text-amber-700 dark:text-amber-400">
                {merged.dueWords} {t.dueToday.toLowerCase()}
              </p>
            </div>

            <div className="rounded-2xl border border-stone-200 bg-white p-4 shadow-2xs">
              <div className="flex items-center justify-between gap-1 text-xs font-medium text-stone-600">
                <span className="inline-flex items-center gap-1.5">
                  <Target className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                  <span>{t.reviewedToday}</span>
                </span>
              </div>
              <p className="nw-tabular mt-1.5 text-2xl font-bold text-stone-900">
                {merged.reviewedToday}{' '}
                <span className="text-sm font-medium text-stone-500">
                  / {dailyGoal}
                </span>
              </p>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-stone-200 dark:bg-stone-800">
                <div
                  className="h-full rounded-full bg-emerald-600 transition-all"
                  style={{ width: `${goalPct}%` }}
                />
              </div>
            </div>

            <div className="rounded-2xl border border-stone-200 bg-white p-4 shadow-2xs">
              <div className="flex items-center gap-1.5 text-xs font-medium text-stone-600">
                <Flame className="h-3.5 w-3.5 text-amber-600" aria-hidden="true" />
                <span>{t.streakLabel}</span>
              </div>
              <p className="nw-tabular mt-1.5 text-2xl font-bold text-stone-900">
                {merged.streak}{' '}
                <span className="text-sm font-medium text-stone-500">
                  {t.daysUnit}
                </span>
              </p>
              <p className="nw-tabular mt-0.5 text-xs text-stone-500">
                {t.longestStreak(merged.longestStreak)}
              </p>
            </div>

            <div className="rounded-2xl border border-stone-200 bg-white p-4 shadow-2xs">
              <div className="flex items-center gap-1.5 text-xs font-medium text-stone-600">
                <TrendingUp className="h-3.5 w-3.5 text-indigo-700" aria-hidden="true" />
                <span>{t.retentionLabel}</span>
              </div>
              <p className="nw-tabular mt-1.5 text-2xl font-bold text-stone-900">
                {merged.retentionRate !== null ? `${merged.retentionRate}%` : '—'}
              </p>
              <div className="mt-1 flex items-center gap-1.5 text-xs text-stone-500">
                <label htmlFor="daily-goal-input">{t.dailyGoalLabel}:</label>
                <input
                  id="daily-goal-input"
                  type="number"
                  min={5}
                  max={500}
                  step={5}
                  value={dailyGoal}
                  onChange={(e) => handleGoalChange(e.target.value)}
                  className="nw-tabular w-14 rounded border border-stone-300 bg-white px-1.5 py-0.5 text-xs font-semibold text-stone-800 focus:border-blue-700 focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Mastery Breakdown */}
          <section className="rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-blue-700" aria-hidden="true" />
              <h2 className="text-sm font-bold text-stone-900">{t.masteryTitle}</h2>
            </div>

            <div className="mt-3 flex h-3.5 w-full overflow-hidden rounded-full bg-stone-100 dark:bg-stone-800">
              {merged.totalWords > 0 && (
                <>
                  <div
                    className="bg-stone-400 transition-all"
                    style={{ width: `${newPct}%` }}
                    title={`${t.masteryNew}: ${merged.newWords}`}
                  />
                  <div
                    className="bg-amber-500 transition-all"
                    style={{ width: `${learningPct}%` }}
                    title={`${t.masteryLearning}: ${merged.learningWords}`}
                  />
                  <div
                    className="bg-emerald-600 transition-all"
                    style={{ width: `${masteredPct}%` }}
                    title={`${t.masteryMastered}: ${merged.masteredWords}`}
                  />
                </>
              )}
            </div>

            <div className="nw-tabular mt-3 flex flex-wrap items-center gap-4 text-xs text-stone-700">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-stone-400" />
                {t.masteryNew}: <strong>{merged.newWords}</strong> ({newPct}%)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-amber-500" />
                {t.masteryLearning}: <strong>{merged.learningWords}</strong> ({learningPct}%)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-emerald-600" />
                {t.masteryMastered}: <strong>{merged.masteredWords}</strong> ({masteredPct}%)
              </span>
            </div>
          </section>

          {/* 14-day Forecast & POS Breakdown */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <section className="rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs lg:col-span-2">
              <div className="flex items-center gap-2">
                <BarChart3 className="h-4 w-4 text-blue-700" aria-hidden="true" />
                <h2 className="text-sm font-bold text-stone-900">{t.forecastTitle}</h2>
              </div>

              <div className="mt-4 flex h-36 items-end gap-1.5 sm:gap-2">
                {merged.forecast.map((day) => {
                  const count = Number(day.count) || 0;
                  const heightPct = Math.max(4, Math.round((count / maxForecast) * 100));
                  const isToday = day.date === todayStr;
                  const shortDate = String(day.date || '').slice(5);
                  return (
                    <div
                      key={day.date}
                      className="flex flex-1 flex-col items-center gap-1"
                      title={`${day.date}: ${count}`}
                    >
                      <span className="nw-tabular text-[10px] font-semibold text-stone-600">
                        {count > 0 ? count : ''}
                      </span>
                      <div className="flex h-24 w-full items-end">
                        <div
                          className={`w-full rounded-t-md transition-all ${
                            isToday
                              ? 'bg-blue-700'
                              : count > 0
                                ? 'bg-blue-400/80 dark:bg-blue-500/80'
                                : 'bg-stone-200/70 dark:bg-stone-800'
                          }`}
                          style={{ height: `${count > 0 ? heightPct : 6}%` }}
                        />
                      </div>
                      <span className="nw-tabular text-[10px] text-stone-500">
                        {isToday ? t.forecastToday : shortDate}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs">
              <h2 className="text-sm font-bold text-stone-900">{t.posTitle}</h2>
              {merged.posBreakdown.length === 0 ? (
                <p className="mt-4 text-xs text-stone-500">{t.posEmpty}</p>
              ) : (
                <ul className="mt-3 space-y-2">
                  {merged.posBreakdown.slice(0, 7).map(({ pos, count }) => {
                    const info = getPosInfo(pos, uiLang);
                    const pct = Math.round((count / totalSafe) * 100);
                    return (
                      <li key={pos} className="space-y-1 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-stone-800">
                            {info.label}
                          </span>
                          <span className="nw-tabular text-stone-600">
                            {count} ({pct}%)
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-stone-100 dark:bg-stone-800">
                          <div
                            className="h-full rounded-full bg-blue-600"
                            style={{ width: `${Math.max(3, pct)}%` }}
                          />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>

          {/* 90-Day Heatmap */}
          <section className="rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Calendar className="h-4 w-4 text-emerald-700" aria-hidden="true" />
                <h2 className="text-sm font-bold text-stone-900">{t.heatmapTitle}</h2>
              </div>
              <div className="flex items-center gap-1 text-[11px] text-stone-500">
                <span>{t.heatmapLess}</span>
                {[0, 2, 5, 10, 20].map((sample) => (
                  <span
                    key={sample}
                    className={`h-3 w-3 rounded-[3px] ${getHeatColor(sample)}`}
                    aria-hidden="true"
                  />
                ))}
                <span>{t.heatmapMore}</span>
              </div>
            </div>

            <div className="mt-3 grid grid-cols-15 gap-1 sm:grid-cols-18">
              {merged.heatmap.map((day) => (
                <div
                  key={day.date}
                  title={t.heatmapDayTitle(day.date, day.count)}
                  className={`aspect-square w-full rounded-[3px] ${getHeatColor(day.count)}`}
                />
              ))}
            </div>
          </section>

          {/* Leech Radar */}
          <section className="rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 text-rose-600" aria-hidden="true" />
                  <h2 className="text-sm font-bold text-stone-900">{t.leechTitle}</h2>
                </div>
                <p className="mt-0.5 text-xs text-stone-600">{t.leechSubtitle}</p>
              </div>
              {leechItems.length > 0 && (
                <a
                  href="#/review?filter=leech"
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white shadow-2xs hover:bg-rose-700"
                >
                  {t.leechRescueBtn}
                </a>
              )}
            </div>

            {leechItems.length === 0 ? (
              <p className="mt-4 text-xs text-stone-600">{t.leechEmpty}</p>
            ) : (
              <ul className="mt-4 divide-y divide-stone-100">
                {leechItems.map((entry) => (
                  <li
                    key={entry.wordId}
                    className="flex flex-wrap items-center justify-between gap-2 py-2.5"
                  >
                    <div className="min-w-0">
                      <span className="nw-headword text-sm font-bold text-stone-900">
                        {entry.wordObj.word}
                      </span>
                      {entry.wordObj.meaning && (
                        <span className="ml-2 text-xs text-stone-600">
                          {entry.wordObj.meaning}
                        </span>
                      )}
                    </div>
                    <div className="nw-tabular flex flex-wrap items-center gap-2 text-xs">
                      <span className="rounded-full bg-rose-50 px-2 py-0.5 font-semibold text-rose-700">
                        {t.leechRetention(Math.round(Number(entry.retentionRate) || 0))}
                      </span>
                      <span className="text-stone-600">
                        {t.leechLapses(entry.totalLapses, entry.totalReviews)}
                      </span>
                      {entry.recentLapses14d > 0 && (
                        <span className="rounded-full bg-amber-50 px-2 py-0.5 font-semibold text-amber-800">
                          {t.leechRecentLapses(entry.recentLapses14d)}
                        </span>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
