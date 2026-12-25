import { useState } from 'react';
import {
  BookOpen,
  Globe,
  Lock,
  Pause,
  Play,
  Redo2,
  Undo2,
  Video,
} from 'lucide-react';
import { MAX_UNDO_DEPTH } from '../utils/undoStack';

function getDisplayHost(urlStr) {
  try {
    const u = new URL(urlStr || '');
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

export default function BattleHeader({
  mode,
  paused,
  undoCount,
  redoCount,
  activeTab,
  t,
  onUndo,
  onRedo,
  onTogglePause,
}) {
  const [faviconFailedUrl, setFaviconFailedUrl] = useState('');
  const isVideo = mode === 'video';
  const host = getDisplayHost(activeTab?.url);
  const restricted = Boolean(activeTab?.restricted);
  const favIconUrl = String(activeTab?.favIconUrl || '').trim();
  const showFavicon = Boolean(favIconUrl && faviconFailedUrl !== favIconUrl && !restricted);
  const tabTitle = String(activeTab?.title || '').trim() || host || t.tabUntitled;

  const statusDotClass = restricted
    ? 'bg-stone-400'
    : paused
      ? 'bg-amber-500'
      : 'bg-emerald-500';
  const statusTitle = restricted
    ? t.tabRestrictedLabel
    : paused
      ? t.tabPausedStatus
      : t.tabLiveStatus;

  return (
    <header className="sticky top-0 z-20 border-b border-stone-200/90 bg-[#FAF8F4]/98 px-3 pt-2.5 pb-2 backdrop-blur-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <img
            src="/icons/icon48.png"
            alt="NoteWords"
            className="h-7 w-7 shrink-0 rounded-lg shadow-xs"
          />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="nw-headword truncate text-sm font-bold text-stone-900">
                {t.title}
              </span>
              <span
                className={`inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                  isVideo
                    ? 'bg-rose-50 text-rose-700 ring-1 ring-rose-200'
                    : 'bg-blue-50 text-blue-700 ring-1 ring-blue-200'
                }`}
              >
                {isVideo ? (
                  <Video className="h-2.5 w-2.5" aria-hidden="true" />
                ) : (
                  <BookOpen className="h-2.5 w-2.5" aria-hidden="true" />
                )}
                {isVideo ? t.modeVideo : t.modeArticle}
              </span>
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onUndo}
            disabled={undoCount === 0}
            title={t.undoTooltip(undoCount, MAX_UNDO_DEPTH)}
            aria-label={t.undoTooltip(undoCount, MAX_UNDO_DEPTH)}
            className="relative inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-stone-200 bg-white text-stone-700 transition-colors hover:bg-stone-100 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-blue-700"
          >
            <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
            {undoCount > 0 && (
              <span className="nw-tabular absolute -right-1 -top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-blue-700 px-0.5 text-[9px] font-bold text-white">
                {undoCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={onRedo}
            disabled={redoCount === 0}
            title={t.redoTooltip(redoCount, MAX_UNDO_DEPTH)}
            aria-label={t.redoTooltip(redoCount, MAX_UNDO_DEPTH)}
            className="relative inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-stone-200 bg-white text-stone-700 transition-colors hover:bg-stone-100 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-blue-700"
          >
            <Redo2 className="h-3.5 w-3.5" aria-hidden="true" />
            {redoCount > 0 && (
              <span className="nw-tabular absolute -right-1 -top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-stone-700 px-0.5 text-[9px] font-bold text-white">
                {redoCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={onTogglePause}
            aria-pressed={paused}
            title={paused ? t.resumeBtn : t.pauseBtn}
            className={`ml-0.5 inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border px-2 text-[11px] font-bold transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 ${
              paused
                ? 'border-amber-400 bg-amber-100 text-amber-900 hover:bg-amber-200/80'
                : 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
            }`}
          >
            {paused ? (
              <Play className="h-3 w-3 fill-current" aria-hidden="true" />
            ) : (
              <Pause className="h-3 w-3 fill-current" aria-hidden="true" />
            )}
            <span>{paused ? t.resumeBtn : t.pauseBtn}</span>
          </button>
        </div>
      </div>

      {/* Active Tab Context Strip */}
      <div
        title={`${statusTitle} · ${tabTitle}`}
        className="mt-2 flex items-center gap-1.5 rounded-lg border border-stone-200/80 bg-white/90 px-2 py-1 text-[11px]"
      >
        <span
          className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass}`}
          aria-label={statusTitle}
        />
        {showFavicon ? (
          <img
            src={favIconUrl}
            alt=""
            onError={() => setFaviconFailedUrl(favIconUrl)}
            className="h-3.5 w-3.5 shrink-0 rounded-xs object-contain"
          />
        ) : restricted ? (
          <Lock className="h-3 w-3 shrink-0 text-stone-400" aria-hidden="true" />
        ) : isVideo ? (
          <Video className="h-3 w-3 shrink-0 text-rose-500" aria-hidden="true" />
        ) : (
          <Globe className="h-3 w-3 shrink-0 text-stone-400" aria-hidden="true" />
        )}
        {host ? (
          <span className="shrink-0 font-semibold text-stone-700">{host}</span>
        ) : restricted ? (
          <span className="shrink-0 font-semibold text-stone-500">
            {t.tabRestrictedLabel}
          </span>
        ) : null}
        <span className="text-stone-300" aria-hidden="true">
          ·
        </span>
        <span className="min-w-0 flex-1 truncate text-stone-600">{tabTitle}</span>
      </div>
    </header>
  );
}
