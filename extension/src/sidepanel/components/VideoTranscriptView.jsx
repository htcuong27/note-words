import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Gauge,
  MapPin,
  RefreshCw,
  Repeat,
  RotateCcw,
  Subtitles,
  Zap,
} from 'lucide-react';
import { formatTimestamp } from '../i18n';
import { computeTranscriptRenderWindow } from '../utils/transcriptStream';
import LootCard from './LootCard';

const REACTION_WINDOW_SEC = 2.5;

function splitCueTokens(text) {
  return String(text || '').split(/(\s+)/);
}

function cleanClickedToken(raw) {
  return String(raw || '')
    .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '')
    .trim();
}

export default function VideoTranscriptView({
  ytState,
  loot,
  lootWordSet,
  sheetLang,
  t,
  onControl,
  onCaptureFromCue,
  onSaveToDb,
  onDeleteItem,
  onExpandPhrase,
  onQuickSaveRelated,
  onJumpToVideoTime,
}) {
  const [subTab, setSubTab] = useState('transcript'); // 'transcript' | 'loot'
  const [extraBefore, setExtraBefore] = useState(0);
  const [extraAfter, setExtraAfter] = useState(0);
  const activeCueRef = useRef(null);

  const cues = Array.isArray(ytState?.cues) ? ytState.cues : [];
  const tracks = Array.isArray(ytState?.tracks) ? ytState.tracks : [];
  const currentTime = Number(ytState?.currentTime) || 0;
  const isVideoPaused = Boolean(ytState?.paused);
  const loop = ytState?.loop || null;
  const isPartial = Boolean(ytState?.isPartial);
  const totalCount = Math.max(cues.length, Number(ytState?.totalCount) || 0);
  const livePreview = ytState?.livePreview || null;

  // Reset expanded window whenever video changes
  useEffect(() => {
    setExtraBefore(0);
    setExtraAfter(0);
  }, [ytState?.videoId]);

  const capturedWordSet = useMemo(() => {
    const set = new Set();
    for (const item of loot || []) {
      const k = String(item?.word || '').trim().toLowerCase();
      if (k) set.add(k);
    }
    return set;
  }, [loot]);

  const activeCueIndex = useMemo(() => {
    if (!cues.length) return -1;
    let found = -1;
    for (let i = 0; i < cues.length; i += 1) {
      if (cues[i].startSec <= currentTime + 0.15) {
        found = i;
      } else {
        break;
      }
    }
    return found;
  }, [cues, currentTime]);

  const renderWindow = useMemo(
    () =>
      computeTranscriptRenderWindow(cues.length, activeCueIndex, {
        before: 55,
        after: 75,
        extraBefore,
        extraAfter,
      }),
    [cues.length, activeCueIndex, extraBefore, extraAfter]
  );

  const visibleCues = useMemo(
    () => cues.slice(renderWindow.startIdx, renderWindow.endIdx),
    [cues, renderWindow.startIdx, renderWindow.endIdx]
  );

  // Auto-scroll ONLY while playing; strictly LOCK scroll when user pauses so words never jump away
  useEffect(() => {
    if (subTab !== 'transcript' || isVideoPaused || activeCueIndex < 0) return;
    if (activeCueRef.current) {
      activeCueRef.current.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    }
  }, [activeCueIndex, isVideoPaused, subTab]);

  const isInReactionWindow = (cue) => {
    if (!isVideoPaused) return false;
    const windowStart = Math.max(0, currentTime - REACTION_WINDOW_SEC);
    return cue.endSec >= windowStart && cue.startSec <= currentTime + 0.2;
  };

  const handleCueMouseUp = (cue) => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return;
    const phrase = sel.toString().replace(/\s+/g, ' ').trim();
    if (phrase && phrase.length >= 2 && phrase.length <= 80 && /[a-zA-Z]/.test(phrase)) {
      sel.removeAllRanges();
      onCaptureFromCue({
        word: phrase,
        context: cue.text,
        timestampSec: cue.startSec,
        videoId: ytState?.videoId || '',
        pageTitle: ytState?.title || '',
      });
    }
  };

  const renderClickableCueText = (text, cueStartSec) =>
    splitCueTokens(text).map((part, tokIdx) => {
      if (/^\s+$/.test(part)) return part;
      const cleaned = cleanClickedToken(part);
      if (!cleaned || cleaned.length < 2 || !/[a-zA-Z]/.test(cleaned)) {
        return <span key={tokIdx}>{part}</span>;
      }
      const captured = capturedWordSet.has(cleaned.toLowerCase());
      return (
        <button
          key={tokIdx}
          type="button"
          onClick={() => {
            if (window.getSelection()?.toString()?.trim()) return;
            onCaptureFromCue({
              word: cleaned,
              context: text,
              timestampSec: cueStartSec,
              videoId: ytState?.videoId || '',
              pageTitle: ytState?.title || '',
            });
          }}
          className={`inline cursor-pointer rounded px-0.5 transition-colors hover:bg-blue-100 hover:text-blue-900 ${
            captured
              ? 'bg-emerald-50 font-semibold text-emerald-800 underline decoration-emerald-400 underline-offset-2'
              : ''
          }`}
        >
          {part}
          {captured && (
            <Check
              className="ml-0.5 inline h-2.5 w-2.5 text-emerald-600"
              aria-hidden="true"
            />
          )}
        </button>
      );
    });

  return (
    <div className="flex flex-col gap-2">
      {/* Sub-tabs: Transcript | Loot (N) */}
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex rounded-xl border border-stone-200 bg-stone-100/90 p-0.5">
          <button
            type="button"
            onClick={() => setSubTab('transcript')}
            className={`cursor-pointer rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors ${
              subTab === 'transcript'
                ? 'bg-white text-stone-900 shadow-2xs'
                : 'text-stone-600 hover:text-stone-900'
            }`}
          >
            {t.tabTranscript}
          </button>
          <button
            type="button"
            onClick={() => setSubTab('loot')}
            className={`cursor-pointer rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors ${
              subTab === 'loot'
                ? 'bg-white text-stone-900 shadow-2xs'
                : 'text-stone-600 hover:text-stone-900'
            }`}
          >
            {t.tabLoot(loot.length)}
          </button>
        </div>

        {tracks.length > 0 && subTab === 'transcript' && (
          <select
            aria-label={t.videoTrackLabel}
            value={ytState?.activeTrackKey || ''}
            onChange={(e) =>
              onControl({ action: 'switch_track', trackKey: e.target.value })
            }
            className="nw-select max-w-[140px] py-1 text-[11px]"
          >
            {tracks.map((tr) => (
              <option key={tr.key} value={tr.key}>
                {tr.label}
              </option>
            ))}
          </select>
        )}
      </div>

      {subTab === 'loot' ? (
        loot.length === 0 ? (
          <div className="rounded-xl border border-dashed border-stone-300 bg-white/70 px-3 py-8 text-center text-xs text-stone-600">
            {t.videoEmptyLoot}
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            {loot.map((item) => (
              <LootCard
                key={item.captureId}
                item={item}
                sheetLang={sheetLang}
                lootWordSet={lootWordSet}
                t={t}
                onSaveToDb={onSaveToDb}
                onDeleteItem={onDeleteItem}
                onExpandPhrase={onExpandPhrase}
                onQuickSaveRelated={onQuickSaveRelated}
                onJumpToVideoTime={onJumpToVideoTime}
              />
            ))}
          </div>
        )
      ) : cues.length === 0 && livePreview?.text ? (
        <div className="flex flex-col gap-2">
          <div className="nw-loot-in rounded-xl border border-blue-300 bg-blue-50/80 px-3 py-2.5">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-blue-700 px-2 py-0.5 text-[10px] font-bold text-white">
                <Zap className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
                {t.videoLivePreviewLabel}
              </span>
              <span className="nw-tabular font-mono text-[10px] font-bold text-blue-800">
                {formatTimestamp(livePreview.startSec)}
              </span>
            </div>
            <p className="text-[13px] leading-relaxed text-stone-900">
              {renderClickableCueText(livePreview.text, livePreview.startSec)}
            </p>
          </div>
          {ytState?.loading && (
            <div className="flex items-center justify-center gap-2 py-2 text-[11px] text-stone-500">
              <div className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-stone-300 border-t-blue-700" />
              <span>{t.videoLoadingCaptions}</span>
            </div>
          )}
        </div>
      ) : ytState?.loading && cues.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-10 text-center text-xs text-stone-500">
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-stone-300 border-t-blue-700" />
          <span>{t.videoLoadingCaptions}</span>
        </div>
      ) : cues.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-stone-300 bg-white/70 px-4 py-8 text-center">
          <Subtitles className="h-6 w-6 text-stone-400" aria-hidden="true" />
          <h3 className="text-xs font-bold text-stone-800">
            {ytState?.error === 'FETCH_FAILED'
              ? t.videoFetchError
              : t.videoNoCaptionsTitle}
          </h3>
          <p className="text-[11px] text-stone-500">{t.videoNoCaptionsDesc}</p>
          <button
            type="button"
            onClick={() => onControl({ action: 'reload_captions' })}
            className="mt-1 inline-flex cursor-pointer items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-stone-700 hover:bg-stone-50"
          >
            <RefreshCw className="h-3 w-3" aria-hidden="true" />
            {t.videoReload}
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          {/* Paused Reaction Anchor Banner */}
          {isVideoPaused && (
            <div className="sticky top-[82px] z-10 flex items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50/98 px-2.5 py-1.5 shadow-2xs backdrop-blur-xs">
              <div className="flex items-center gap-1.5 text-[11px] font-bold text-amber-900">
                <MapPin className="h-3.5 w-3.5 text-amber-600" aria-hidden="true" />
                <span className="nw-tabular">
                  {t.videoPausedAt(formatTimestamp(currentTime))}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onControl({ action: 'rewind', seconds: 3 })}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-amber-300 bg-white px-2 py-0.5 text-[10px] font-bold text-amber-900 hover:bg-amber-100"
              >
                <RotateCcw className="h-2.5 w-2.5" aria-hidden="true" />
                {t.videoRewind3s}
              </button>
            </div>
          )}

          {!isVideoPaused && (
            <p className="rounded-lg bg-stone-100/80 px-2.5 py-1 text-[10px] text-stone-600">
              {t.videoHint}
            </p>
          )}

          {renderWindow.hasEarlier && (
            <button
              type="button"
              onClick={() => setExtraBefore((prev) => prev + 80)}
              className="flex w-full cursor-pointer items-center justify-center gap-1 rounded-lg border border-stone-200 bg-white py-1.5 text-[11px] font-semibold text-stone-600 hover:bg-stone-50 hover:text-stone-900"
            >
              <ChevronUp className="h-3 w-3" aria-hidden="true" />
              {t.videoShowEarlier(renderWindow.startIdx)}
            </button>
          )}

          <div className="flex flex-col gap-1.5 pb-4">
            {visibleCues.map((cue, localIdx) => {
              const idx = renderWindow.startIdx + localIdx;
              const isActive = idx === activeCueIndex;
              const inReaction = isInReactionWindow(cue);
              const isLoopingThisCue =
                Boolean(loop) &&
                Math.abs(loop.startSec - cue.startSec) < 0.25;

              return (
                <div
                  key={cue.id}
                  ref={isActive ? activeCueRef : null}
                  onMouseUp={() => handleCueMouseUp(cue)}
                  className={`rounded-xl border px-2.5 py-2 transition-colors ${
                    inReaction
                      ? 'border-amber-400 bg-amber-50/90 shadow-2xs'
                      : isActive
                        ? 'border-blue-300 bg-blue-50/75'
                        : 'border-stone-200/80 bg-white hover:border-stone-300'
                  }`}
                >
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          onControl({ action: 'seek', time: cue.startSec, play: true })
                        }
                        className="nw-tabular cursor-pointer font-mono text-[10px] font-bold text-stone-500 hover:text-blue-700"
                      >
                        {formatTimestamp(cue.startSec)}
                      </button>
                      {inReaction && (
                        <span className="rounded-full bg-amber-200/80 px-1.5 py-0.5 text-[9px] font-bold text-amber-900">
                          {t.videoReactionZone}
                        </span>
                      )}
                    </div>

                    {(inReaction || isActive) && (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            onControl({
                              action: 'slow_replay',
                              startSec: Math.max(0, cue.startSec - 0.15),
                              endSec: cue.endSec + 0.2,
                              rate: 0.75,
                            })
                          }
                          className="inline-flex cursor-pointer items-center gap-0.5 rounded-md border border-stone-200 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-stone-700 hover:border-blue-300 hover:text-blue-700"
                        >
                          <Gauge className="h-2.5 w-2.5" aria-hidden="true" />
                          {t.videoSlowReplay}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onControl({
                              action: 'set_loop',
                              enabled: !isLoopingThisCue,
                              startSec: cue.startSec,
                              endSec: cue.endSec,
                            })
                          }
                          className={`inline-flex cursor-pointer items-center gap-0.5 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${
                            isLoopingThisCue
                              ? 'border-blue-600 bg-blue-700 text-white'
                              : 'border-stone-200 bg-white text-stone-700 hover:border-blue-300 hover:text-blue-700'
                          }`}
                        >
                          <Repeat className="h-2.5 w-2.5" aria-hidden="true" />
                          {isLoopingThisCue ? t.videoLoopActive : t.videoLoop}
                        </button>
                      </div>
                    )}
                  </div>

                  <p className="text-[13px] leading-relaxed text-stone-800">
                    {renderClickableCueText(cue.text, cue.startSec)}
                  </p>
                </div>
              );
            })}

            {renderWindow.hasLater && (
              <button
                type="button"
                onClick={() => setExtraAfter((prev) => prev + 80)}
                className="flex w-full cursor-pointer items-center justify-center gap-1 rounded-lg border border-stone-200 bg-white py-1.5 text-[11px] font-semibold text-stone-600 hover:bg-stone-50 hover:text-stone-900"
              >
                <ChevronDown className="h-3 w-3" aria-hidden="true" />
                {t.videoShowLater(cues.length - renderWindow.endIdx)}
              </button>
            )}

            {isPartial && (
              <div className="flex items-center justify-center gap-2 rounded-full border border-blue-200 bg-blue-50/90 px-3 py-1 text-[11px] font-medium text-blue-800">
                <div className="h-3 w-3 animate-spin rounded-full border-2 border-blue-300 border-t-blue-700" />
                <span className="nw-tabular">
                  {t.videoStreamingMore(cues.length, totalCount)}
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
