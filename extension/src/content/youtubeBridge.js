/**
 * YouTube-First Live Transcript & Player Sync Bridge (MV3 Content Script module)
 *
 * - Extracts caption tracks safely via inline ytInitialPlayerResponse (videoId verified)
 *   or same-origin watch HTML fetch with balanced-brace JSON extraction (ZERO eval).
 * - Fetches captions in json3 format (with XML DOMParser fallback).
 * - Aborts immediately on SPA navigation (yt-navigate-finish), pagehide, or pause/close.
 * - Throttles timeupdate (~200ms) while playing; emits instant updates on pause/play/seeked.
 * - Supports seek, rewind (-3s), temporary slow_replay (0.75x auto-restore), A-B loop,
 *   toggle_play, and caption track switching.
 */

export function getYouTubeVideoId(urlStr = window.location.href) {
  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase();
    if (host !== 'www.youtube.com' && host !== 'm.youtube.com' && host !== 'youtube.com') {
      return '';
    }
    if (u.pathname === '/watch') {
      const v = u.searchParams.get('v') || '';
      return /^[A-Za-z0-9_-]{6,20}$/.test(v) ? v : '';
    }
    return '';
  } catch {
    return '';
  }
}

export function isYouTubeWatchPage() {
  return Boolean(getYouTubeVideoId());
}

/**
 * Balanced-brace JSON object extractor starting after a marker like `ytInitialPlayerResponse =`.
 * Zero eval() / Function() usage — strictly JSON.parse().
 */
function extractJsonObjectAfterMarker(source, markerRegex) {
  const match = markerRegex.exec(source);
  if (!match) return null;
  const startIdx = source.indexOf('{', match.index + match[0].length - 1);
  if (startIdx < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startIdx; i < source.length; i += 1) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        const jsonText = source.slice(startIdx, i + 1);
        try {
          return JSON.parse(jsonText);
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function getInlinePlayerResponse(videoId) {
  try {
    const scripts = document.scripts || [];
    for (let i = 0; i < scripts.length; i += 1) {
      const text = scripts[i].textContent || '';
      if (!text.includes('ytInitialPlayerResponse') || !text.includes('captionTracks')) {
        continue;
      }
      const parsed = extractJsonObjectAfterMarker(
        text,
        /ytInitialPlayerResponse\s*=\s*\{/
      );
      if (parsed?.videoDetails?.videoId === videoId) {
        return parsed;
      }
    }
  } catch {
    // Ignore parse errors and fall back to watch fetch
  }
  return null;
}

function normalizeTracks(rawTracks) {
  if (!Array.isArray(rawTracks)) return [];
  const seen = new Set();
  const out = [];
  for (const tr of rawTracks) {
    const baseUrl = String(tr?.baseUrl || '').trim();
    const languageCode = String(tr?.languageCode || '').trim();
    if (!baseUrl || !languageCode) continue;
    const isAuto = tr?.kind === 'asr';
    const key = `${languageCode}${isAuto ? ':asr' : ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const label =
      tr?.name?.simpleText ||
      (Array.isArray(tr?.name?.runs) ? tr.name.runs.map((r) => r?.text || '').join('') : '') ||
      languageCode;
    out.push({
      key,
      languageCode,
      label: isAuto ? `${label} (auto)` : label,
      isAuto,
      baseUrl,
    });
  }
  return out;
}

function pickBestTrack(tracks, preferredKey = '') {
  if (!tracks.length) return null;
  if (preferredKey) {
    const exact = tracks.find((t) => t.key === preferredKey);
    if (exact) return exact;
  }
  return (
    tracks.find((t) => t.languageCode === 'en' && !t.isAuto) ||
    tracks.find((t) => t.languageCode.startsWith('en') && !t.isAuto) ||
    tracks.find((t) => t.languageCode === 'en' && t.isAuto) ||
    tracks.find((t) => t.languageCode.startsWith('en')) ||
    tracks[0]
  );
}

function decodeHtmlEntities(str) {
  const txt = String(str || '');
  if (!txt.includes('&')) return txt;
  try {
    const doc = new DOMParser().parseFromString(txt, 'text/html');
    return doc.documentElement.textContent || txt;
  } catch {
    return txt;
  }
}

function parseJson3Cues(json) {
  const events = Array.isArray(json?.events) ? json.events : [];
  const cues = [];
  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (!Array.isArray(ev?.segs) || ev.segs.length === 0) continue;
    const rawText = ev.segs
      .map((seg) => String(seg?.utf8 || ''))
      .join('')
      .replace(/\r?\n/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!rawText) continue;
    const startSec = Math.max(0, (Number(ev.tStartMs) || 0) / 1000);
    const durSec = Math.max(0.4, (Number(ev.dDurationMs) || 2500) / 1000);
    cues.push({
      id: `${i}-${Math.round(startSec * 100)}`,
      startSec: Number(startSec.toFixed(2)),
      endSec: Number((startSec + durSec).toFixed(2)),
      text: rawText,
    });
  }
  // Clamp overlapping endSec to next cue startSec for clean highlighting
  for (let i = 0; i < cues.length - 1; i += 1) {
    if (cues[i].endSec > cues[i + 1].startSec + 0.15) {
      cues[i].endSec = Math.max(cues[i].startSec + 0.35, cues[i + 1].startSec);
    }
  }
  return cues;
}

function parseXmlCues(xmlText) {
  try {
    const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
    const nodes = doc.querySelectorAll('text, p');
    const cues = [];
    nodes.forEach((node, i) => {
      const startAttr = node.getAttribute('start');
      const tAttr = node.getAttribute('t');
      const startSec =
        startAttr !== null
          ? Number(startAttr) || 0
          : tAttr !== null
            ? (Number(tAttr) || 0) / 1000
            : 0;
      const durAttr = node.getAttribute('dur');
      const dAttr = node.getAttribute('d');
      const durSec =
        durAttr !== null
          ? Number(durAttr) || 2.5
          : dAttr !== null
            ? (Number(dAttr) || 2500) / 1000
            : 2.5;
      const text = decodeHtmlEntities(node.textContent || '')
        .replace(/\r?\n/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!text) return;
      cues.push({
        id: `${i}-${Math.round(startSec * 100)}`,
        startSec: Number(startSec.toFixed(2)),
        endSec: Number((startSec + Math.max(0.4, durSec)).toFixed(2)),
        text,
      });
    });
    return cues;
  } catch {
    return [];
  }
}

function splitPriorityFirstChunks(
  cues,
  currentTime = 0,
  { prioritySize = 35, chunkSize = 120 } = {}
) {
  if (!Array.isArray(cues) || cues.length === 0) {
    return { priorityChunk: [], remainingChunks: [] };
  }
  if (cues.length <= prioritySize) {
    return { priorityChunk: cues, remainingChunks: [] };
  }

  const time = Math.max(0, Number(currentTime) || 0);
  const winStart = Math.max(0, time - 15);
  const winEnd = time + 90;

  let startIdx = cues.findIndex((c) => c.endSec >= winStart);
  if (startIdx < 0) startIdx = 0;

  let endIdx = cues.findIndex((c) => c.startSec > winEnd);
  if (endIdx < 0) endIdx = cues.length;

  if (endIdx - startIdx < prioritySize) {
    const missing = prioritySize - (endIdx - startIdx);
    const addAfter = Math.min(cues.length - endIdx, missing);
    endIdx += addAfter;
    const stillMissing = missing - addAfter;
    if (stillMissing > 0) {
      startIdx = Math.max(0, startIdx - stillMissing);
    }
  }

  const priorityChunk = cues.slice(startIdx, endIdx);
  const remaining = [];
  // Push cues right after the priority window first (matches forward watching), then earlier cues
  for (let i = endIdx; i < cues.length; i += chunkSize) {
    remaining.push(cues.slice(i, i + chunkSize));
  }
  for (let end = startIdx; end > 0; end -= chunkSize) {
    const start = Math.max(0, end - chunkSize);
    remaining.push(cues.slice(start, end));
  }

  return { priorityChunk, remainingChunks: remaining };
}

function readVisibleYouTubeCaptionText() {
  try {
    const segments = document.querySelectorAll('.ytp-caption-segment');
    if (!segments || segments.length === 0) return '';
    const parts = [];
    segments.forEach((el) => {
      const txt = String(el.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt) parts.push(txt);
    });
    return parts.join(' ').trim();
  } catch {
    return '';
  }
}

const FETCH_TIMEOUT_MS = 5000;
const MAIN_WORLD_TIMEOUT_MS = 250;
const SESSION_CACHE_PREFIX = 'NW_YT_CAP_V1::';
const SESSION_CACHE_ORDER_KEY = 'NW_YT_CAP_ORDER_V1';
const SESSION_CACHE_MAX = 8;

const BRIDGE_SOURCE = 'notewords-yt-bridge';
const MAIN_SOURCE = 'notewords-yt-main';

function readSessionCaptionCache(videoId, preferredTrackKey = '') {
  try {
    const raw = sessionStorage.getItem(`${SESSION_CACHE_PREFIX}${videoId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.videoId !== videoId || !Array.isArray(parsed.cues) || parsed.cues.length === 0) {
      return null;
    }
    if (preferredTrackKey && parsed.activeTrackKey !== preferredTrackKey) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeSessionCaptionCache(videoId, entry) {
  if (!videoId || !entry || !Array.isArray(entry.cues) || entry.cues.length === 0) return;
  try {
    sessionStorage.setItem(`${SESSION_CACHE_PREFIX}${videoId}`, JSON.stringify(entry));
    let order = [];
    try {
      const rawOrder = sessionStorage.getItem(SESSION_CACHE_ORDER_KEY);
      if (rawOrder) order = JSON.parse(rawOrder);
      if (!Array.isArray(order)) order = [];
    } catch {
      order = [];
    }
    order = [videoId, ...order.filter((id) => id !== videoId)];
    while (order.length > SESSION_CACHE_MAX) {
      const evicted = order.pop();
      if (evicted) sessionStorage.removeItem(`${SESSION_CACHE_PREFIX}${evicted}`);
    }
    sessionStorage.setItem(SESSION_CACHE_ORDER_KEY, JSON.stringify(order));
  } catch {
    // Ignore storage quota errors
  }
}

async function fetchWithCombinedTimeout(url, options = {}, parentSignal, timeoutMs = FETCH_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onParentAbort = () => ctrl.abort();
  if (parentSignal) {
    if (parentSignal.aborted) {
      clearTimeout(timer);
      const err = new Error('Aborted');
      err.name = 'AbortError';
      throw err;
    }
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
    if (parentSignal) {
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  }
}

function requestMainWorldPlayerData(videoId, timeoutMs = MAIN_WORLD_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const reqId = `yt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      window.removeEventListener('message', onMsg);
      resolve(result);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    const onMsg = (event) => {
      if (event.source !== window) return;
      const d = event.data;
      if (!d || d.source !== MAIN_SOURCE || d.type !== 'PLAYER_DATA' || d.reqId !== reqId) {
        return;
      }
      finish(d);
    };
    window.addEventListener('message', onMsg);
    window.postMessage(
      {
        source: BRIDGE_SOURCE,
        type: 'REQUEST_PLAYER_DATA',
        reqId,
        videoId,
      },
      '*'
    );
  });
}

function findMatchingLiveTimedtextUrl(liveUrls, selectedTrack, videoId) {
  if (!Array.isArray(liveUrls) || liveUrls.length === 0) return '';
  const lang = selectedTrack?.languageCode || '';
  const wantsAsr = Boolean(selectedTrack?.isAuto);
  for (let i = 0; i < liveUrls.length; i += 1) {
    const urlStr = String(liveUrls[i] || '');
    if (!urlStr.includes('/api/timedtext')) continue;
    if (videoId && !urlStr.includes(`v=${videoId}`)) continue;
    try {
      const u = new URL(urlStr);
      const uLang = u.searchParams.get('lang') || '';
      const uKind = u.searchParams.get('kind') || '';
      if (lang && uLang && uLang !== lang) continue;
      if (uKind === 'asr' && !wantsAsr && lang) continue;
      u.searchParams.set('fmt', 'json3');
      return u.toString();
    } catch {
      // Skip malformed URL
    }
  }
  return '';
}

function getIsolatedLiveTimedtextUrls(videoId) {
  const urls = [];
  try {
    const entries = performance.getEntriesByType('resource') || [];
    for (let i = entries.length - 1; i >= 0 && urls.length < 6; i -= 1) {
      const name = String(entries[i]?.name || '');
      if (!name.includes('/api/timedtext')) continue;
      if (videoId && !name.includes(`v=${videoId}`)) continue;
      if (!urls.includes(name)) urls.push(name);
    }
  } catch {
    // Ignore
  }
  return urls;
}

function parseCaptionBody(bodyText) {
  const trimmed = String(bodyText || '').trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('{')) {
    try {
      return parseJson3Cues(JSON.parse(trimmed));
    } catch {
      return [];
    }
  }
  if (trimmed.startsWith('<')) {
    return parseXmlCues(trimmed);
  }
  return [];
}

function postToMainWorld(msg) {
  window.postMessage({ source: BRIDGE_SOURCE, ...msg }, '*');
}

function pickCapturedPayload(payloads, selectedTrack) {
  if (!Array.isArray(payloads) || payloads.length === 0) return null;
  if (selectedTrack?.key) {
    const exact = payloads.find((p) => p.trackKey === selectedTrack.key);
    if (exact?.body) return exact;
  }
  if (selectedTrack?.languageCode) {
    const byLang = payloads.find((p) => p.lang === selectedTrack.languageCode);
    if (byLang?.body) return byLang;
  }
  return payloads[0]?.body ? payloads[0] : null;
}

export function createYouTubeBridge({ isActiveAndUnpaused, sendMessage }) {
  let currentVideoId = '';
  let currentTitle = '';
  let cachedTracks = [];
  let activeTrackKey = '';
  let cachedCues = [];
  let isPartial = false;
  let totalCount = 0;
  let livePreview = null; // { text, startSec }
  let lastLivePreviewText = '';
  let lastLivePreviewEmitMs = 0;
  let lastError = '';
  let transcriptAbortCtrl = null;
  let isLoadingCaptions = false;
  let loadingVideoId = '';
  let loadingTrackKey = '';
  let liveCaptionObserver = null;
  let pendingCaptureWaiter = null; // { videoId, trackKey, lang, resolve }

  let videoEl = null;
  let lastTimeSentMs = 0;
  let attachRetryTimer = null;

  // Temporary slow-replay & A-B loop state
  let slowReplay = null; // { startSec, endSec, savedRate }
  let abLoop = null; // { startSec, endSec }

  function emit(msg) {
    if (typeof sendMessage === 'function') {
      sendMessage(msg);
    }
  }

  function disconnectLiveCaptionObserver() {
    if (liveCaptionObserver) {
      liveCaptionObserver.disconnect();
      liveCaptionObserver = null;
    }
  }

  function emitLivePreviewIfNeeded(force = false) {
    if (cachedCues.length > 0 || !isActiveAndUnpaused()) return;
    const text = readVisibleYouTubeCaptionText();
    if (!text) return;
    const now = performance.now();
    if (!force && text === lastLivePreviewText) return;
    if (!force && now - lastLivePreviewEmitMs < 150) return;
    lastLivePreviewText = text;
    lastLivePreviewEmitMs = now;
    const v = findVideoElement();
    const startSec = v ? Number(v.currentTime.toFixed(2)) : 0;
    livePreview = { text, startSec };
    emit({
      type: 'BATTLE_YT_LIVE_PREVIEW',
      videoId: currentVideoId || getYouTubeVideoId(),
      text,
      startSec,
    });
  }

  function startLiveCaptionObserver() {
    if (cachedCues.length > 0 || liveCaptionObserver || typeof MutationObserver === 'undefined') {
      return;
    }
    const target =
      document.querySelector('.ytp-caption-window-container') ||
      document.querySelector('#movie_player');
    if (!target) return;
    liveCaptionObserver = new MutationObserver(() => {
      if (cachedCues.length > 0 || !isActiveAndUnpaused()) {
        disconnectLiveCaptionObserver();
        return;
      }
      emitLivePreviewIfNeeded(false);
    });
    try {
      liveCaptionObserver.observe(target, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    } catch {
      liveCaptionObserver = null;
    }
  }

  function getSnapshot() {
    const v = findVideoElement();
    return {
      isYouTube: isYouTubeWatchPage(),
      videoId: currentVideoId || getYouTubeVideoId(),
      title: currentTitle || getCleanVideoTitle(),
      tracks: cachedTracks.map(({ key, languageCode, label, isAuto }) => ({
        key,
        languageCode,
        label,
        isAuto,
      })),
      activeTrackKey,
      cues: cachedCues,
      isPartial,
      totalCount: totalCount || cachedCues.length,
      livePreview,
      loading: isLoadingCaptions && cachedCues.length === 0,
      error: lastError,
      currentTime: v ? Number(v.currentTime.toFixed(2)) : 0,
      paused: v ? Boolean(v.paused) : true,
      playbackRate: v ? Number(v.playbackRate.toFixed(2)) : 1,
      duration: v && Number.isFinite(v.duration) ? Number(v.duration.toFixed(2)) : 0,
      loop: abLoop,
      slowReplayActive: Boolean(slowReplay),
    };
  }

  function getCleanVideoTitle() {
    return String(document.title || '')
      .replace(/\s*-\s*YouTube\s*$/i, '')
      .trim()
      .slice(0, 140);
  }

  function findVideoElement() {
    if (videoEl && document.contains(videoEl)) return videoEl;
    const found =
      document.querySelector('video.html5-main-video') ||
      document.querySelector('video');
    return found || null;
  }

  function restoreSlowReplay() {
    if (!slowReplay) return;
    const v = findVideoElement();
    if (v && Number.isFinite(slowReplay.savedRate)) {
      v.playbackRate = slowReplay.savedRate;
    }
    slowReplay = null;
  }

  function emitPlaybackState(force = false) {
    const v = findVideoElement();
    if (!v || !isActiveAndUnpaused()) return;
    const now = performance.now();
    if (!force && !v.paused && now - lastTimeSentMs < 190) return;
    lastTimeSentMs = now;

    emit({
      type: 'BATTLE_YT_TIME',
      videoId: currentVideoId || getYouTubeVideoId(),
      currentTime: Number(v.currentTime.toFixed(2)),
      paused: Boolean(v.paused),
      playbackRate: Number(v.playbackRate.toFixed(2)),
      duration: Number.isFinite(v.duration) ? Number(v.duration.toFixed(2)) : 0,
      loop: abLoop,
      slowReplayActive: Boolean(slowReplay),
    });
  }

  function handleTimeUpdate() {
    const v = findVideoElement();
    if (!v) return;

    if (abLoop && !v.paused && v.currentTime >= abLoop.endSec) {
      v.currentTime = abLoop.startSec;
    }

    if (slowReplay && v.currentTime >= slowReplay.endSec) {
      restoreSlowReplay();
      emitPlaybackState(true);
      return;
    }

    emitPlaybackState(false);
  }

  function handlePauseOrPlay() {
    const v = findVideoElement();
    if (v && !v.paused && isActiveAndUnpaused()) {
      const vid = getYouTubeVideoId();
      const alreadyLoadingSame = isLoadingCaptions && loadingVideoId === vid;
      if (vid && !alreadyLoadingSame && (vid !== currentVideoId || cachedCues.length === 0)) {
        emitLivePreviewIfNeeded(true);
        startLiveCaptionObserver();
        loadCaptions(vid, activeTrackKey, vid !== currentVideoId);
      }
    }
    emitPlaybackState(true);
  }

  function onDocumentVideoPlay(event) {
    if (!isYouTubeWatchPage() || !isActiveAndUnpaused()) return;
    if (!(event.target instanceof HTMLVideoElement)) return;
    attachVideoListeners();
    const vid = getYouTubeVideoId();
    const alreadyLoadingSame = isLoadingCaptions && loadingVideoId === vid;
    if (vid && !alreadyLoadingSame && (vid !== currentVideoId || cachedCues.length === 0)) {
      emitLivePreviewIfNeeded(true);
      startLiveCaptionObserver();
      loadCaptions(vid, activeTrackKey, vid !== currentVideoId);
    }
  }

  function handleSeeked() {
    const v = findVideoElement();
    if (slowReplay && v) {
      if (v.currentTime < slowReplay.startSec - 0.5 || v.currentTime > slowReplay.endSec + 0.5) {
        restoreSlowReplay();
      }
    }
    emitPlaybackState(true);
  }

  function handleRateChange() {
    emitPlaybackState(true);
  }

  function detachVideoListeners() {
    if (attachRetryTimer !== null) {
      clearTimeout(attachRetryTimer);
      attachRetryTimer = null;
    }
    if (videoEl) {
      videoEl.removeEventListener('timeupdate', handleTimeUpdate);
      videoEl.removeEventListener('pause', handlePauseOrPlay);
      videoEl.removeEventListener('play', handlePauseOrPlay);
      videoEl.removeEventListener('playing', handlePauseOrPlay);
      videoEl.removeEventListener('seeked', handleSeeked);
      videoEl.removeEventListener('ratechange', handleRateChange);
      videoEl = null;
    }
  }

  function attachVideoListeners(attempt = 0) {
    if (!isYouTubeWatchPage() || !isActiveAndUnpaused()) return;
    const found = findVideoElement();
    if (found) {
      if (videoEl !== found) {
        detachVideoListeners();
        videoEl = found;
        videoEl.addEventListener('timeupdate', handleTimeUpdate, { passive: true });
        videoEl.addEventListener('pause', handlePauseOrPlay, { passive: true });
        videoEl.addEventListener('play', handlePauseOrPlay, { passive: true });
        videoEl.addEventListener('playing', handlePauseOrPlay, { passive: true });
        videoEl.addEventListener('seeked', handleSeeked, { passive: true });
        videoEl.addEventListener('ratechange', handleRateChange, { passive: true });
      }
      emitPlaybackState(true);
      return;
    }
    if (attempt < 10) {
      attachRetryTimer = setTimeout(() => {
        attachRetryTimer = null;
        attachVideoListeners(attempt + 1);
      }, 400);
    }
  }

  function cancelTranscriptFetch() {
    isLoadingCaptions = false;
    loadingVideoId = '';
    loadingTrackKey = '';
    disconnectLiveCaptionObserver();
    if (pendingCaptureWaiter) {
      const resolve = pendingCaptureWaiter.resolve;
      pendingCaptureWaiter = null;
      resolve(null);
    }
    if (transcriptAbortCtrl) {
      try {
        transcriptAbortCtrl.abort();
      } catch {
        // Ignore
      }
      transcriptAbortCtrl = null;
    }
  }

  function waitForMainWorldCapture(videoId, selectedTrack, signal, timeoutMs = 3500) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (payload) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        if (pendingCaptureWaiter && pendingCaptureWaiter.resolve === done) {
          pendingCaptureWaiter = null;
        }
        resolve(payload);
      };
      const onAbort = () => done(null);
      const timer = setTimeout(() => done(null), timeoutMs);
      if (signal) {
        if (signal.aborted) {
          done(null);
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      pendingCaptureWaiter = {
        videoId,
        trackKey: selectedTrack?.key || '',
        lang: selectedTrack?.languageCode || '',
        resolve: done,
      };
      postToMainWorld({
        type: 'REQUEST_TRIGGER_CAPTIONS',
        videoId,
        languageCode: selectedTrack?.languageCode || '',
        kind: selectedTrack?.isAuto ? 'asr' : '',
      });
    });
  }

  function handleMainWorldTimedtextCaptured(data) {
    const vid = String(data?.videoId || '').trim();
    const activeVid = getYouTubeVideoId();
    if (!vid || (activeVid && vid !== activeVid)) return;

    // 1. If loadCaptions is actively awaiting a capture, resolve it immediately!
    if (pendingCaptureWaiter && pendingCaptureWaiter.videoId === vid) {
      const waiter = pendingCaptureWaiter;
      waiter.resolve(data);
      return;
    }

    // 2. Opportunistic push (e.g., user toggled CC on manually or switched CC in player)
    if (!isActiveAndUnpaused()) return;
    const cues = parseCaptionBody(data.body);
    if (cues.length === 0) return;

    const trackKey = String(data.trackKey || `${data.lang || ''}${data.kind === 'asr' ? ':asr' : ''}`);
    if (cachedCues.length > 0 && currentVideoId === vid && activeTrackKey === trackKey) {
      return;
    }

    currentVideoId = vid;
    currentTitle = currentTitle || getCleanVideoTitle();
    if (trackKey) activeTrackKey = trackKey;
    const serializableTracks = cachedTracks.map(({ key, languageCode, label, isAuto }) => ({
      key,
      languageCode,
      label,
      isAuto,
    }));

    writeSessionCaptionCache(vid, {
      videoId: vid,
      title: currentTitle,
      tracks: cachedTracks,
      activeTrackKey,
      cues,
    });

    const ctrl = new AbortController();
    transcriptAbortCtrl = ctrl;
    emitCuesProgressively({
      videoId: vid,
      title: currentTitle,
      serializableTracks,
      trackKey: activeTrackKey,
      allCues: cues,
      signal: ctrl.signal,
    }).finally(() => {
      if (transcriptAbortCtrl === ctrl) transcriptAbortCtrl = null;
    });
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const d = event.data;
    if (!d || d.source !== MAIN_SOURCE || d.type !== 'TIMEDTEXT_CAPTURED') return;
    handleMainWorldTimedtextCaptured(d);
  });

  function cancel() {
    cancelTranscriptFetch();
    restoreSlowReplay();
    abLoop = null;
    detachVideoListeners();
  }

  async function fetchTrackCues(track, liveTimedtextUrl, signal) {
    const base = track.baseUrl;
    const sep = base.includes('?') ? '&' : '?';
    const trackJson3Url = `${base}${sep}fmt=json3`;

    // Prefer YouTube player's live /api/timedtext URL first (carries active `pot` token!)
    const candidates = [];
    if (liveTimedtextUrl) candidates.push({ url: liveTimedtextUrl, mode: 'json3' });
    if (trackJson3Url !== liveTimedtextUrl) candidates.push({ url: trackJson3Url, mode: 'json3' });

    let gotEmpty200 = false;

    for (let i = 0; i < candidates.length; i += 1) {
      const cand = candidates[i];
      try {
        const res = await fetchWithCombinedTimeout(cand.url, {}, signal, FETCH_TIMEOUT_MS);
        if (res.ok) {
          const text = await res.text();
          if (text && text.trim().startsWith('{')) {
            const json = JSON.parse(text);
            const cues = parseJson3Cues(json);
            if (cues.length > 0) return cues;
          } else if (text && text.trim().startsWith('<')) {
            const xmlCues = parseXmlCues(text);
            if (xmlCues.length > 0) return xmlCues;
          } else {
            gotEmpty200 = true;
          }
        }
      } catch (err) {
        if (signal?.aborted) throw err;
        // Timeout or transient error — try next candidate
      }
    }

    // Only attempt XML fallback if we didn't already get an empty 200 on the same base track
    if (!gotEmpty200) {
      try {
        const xmlRes = await fetchWithCombinedTimeout(base, {}, signal, FETCH_TIMEOUT_MS);
        if (xmlRes.ok) {
          const xmlText = await xmlRes.text();
          return parseXmlCues(xmlText);
        }
      } catch (err) {
        if (signal?.aborted) throw err;
      }
    }

    return [];
  }

  function emitCuesProgressively({ videoId, title, serializableTracks, trackKey, allCues, signal }) {
    const v = findVideoElement();
    const nowSec = v ? v.currentTime : 0;
    const { priorityChunk, remainingChunks } = splitPriorityFirstChunks(
      allCues,
      nowSec,
      { prioritySize: 35, chunkSize: 120 }
    );

    lastError = '';
    livePreview = null;
    lastLivePreviewText = '';
    disconnectLiveCaptionObserver();

    totalCount = allCues.length;
    cachedCues = [...priorityChunk];
    isPartial = remainingChunks.length > 0;

    emit({
      type: 'BATTLE_YT_TRANSCRIPT_CHUNK',
      videoId,
      title,
      tracks: serializableTracks,
      activeTrackKey: trackKey,
      cues: priorityChunk,
      isFirstChunk: true,
      isPartial,
      loadedCount: cachedCues.length,
      totalCount,
    });

    return (async () => {
      for (let i = 0; i < remainingChunks.length; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 16));
        if (signal.aborted) return;
        const batch = remainingChunks[i];
        cachedCues = cachedCues.concat(batch);
        const stillPartial = i < remainingChunks.length - 1;
        isPartial = stillPartial;
        emit({
          type: 'BATTLE_YT_TRANSCRIPT_CHUNK',
          videoId,
          title,
          tracks: serializableTracks,
          activeTrackKey: trackKey,
          cues: batch,
          isFirstChunk: false,
          isPartial: stillPartial,
          loadedCount: cachedCues.length,
          totalCount,
        });
      }
      cachedCues.sort((a, b) => a.startSec - b.startSec);
    })();
  }

  async function loadCaptions(videoId, preferredTrackKey = '', forceReloadTracks = false) {
    if (!videoId || !isActiveAndUnpaused()) return;

    // In-flight deduplication: NEVER abort & restart the exact same video/track request!
    if (
      !forceReloadTracks &&
      isLoadingCaptions &&
      loadingVideoId === videoId &&
      (!preferredTrackKey || loadingTrackKey === preferredTrackKey)
    ) {
      return;
    }

    // 0ms Session Cache hit for recently viewed videos
    if (!forceReloadTracks) {
      const sessionHit = readSessionCaptionCache(videoId, preferredTrackKey);
      if (sessionHit) {
        cancelTranscriptFetch();
        currentVideoId = videoId;
        currentTitle = sessionHit.title || getCleanVideoTitle();
        cachedTracks = Array.isArray(sessionHit.tracks) ? sessionHit.tracks : [];
        activeTrackKey = sessionHit.activeTrackKey || '';
        const serializableTracks = cachedTracks.map(({ key, languageCode, label, isAuto }) => ({
          key,
          languageCode,
          label,
          isAuto,
        }));
        const ctrl = new AbortController();
        transcriptAbortCtrl = ctrl;
        try {
          await emitCuesProgressively({
            videoId,
            title: currentTitle,
            serializableTracks,
            trackKey: activeTrackKey,
            allCues: sessionHit.cues,
            signal: ctrl.signal,
          });
        } finally {
          if (transcriptAbortCtrl === ctrl) transcriptAbortCtrl = null;
        }
        return;
      }
    }

    cancelTranscriptFetch();

    const ctrl = new AbortController();
    transcriptAbortCtrl = ctrl;
    isLoadingCaptions = true;
    loadingVideoId = videoId;
    loadingTrackKey = preferredTrackKey || '';
    const { signal } = ctrl;

    // 0ms perceived latency: observe YouTube's live on-screen captions while track loads
    emitLivePreviewIfNeeded(true);
    startLiveCaptionObserver();

    try {
      let tracks = forceReloadTracks ? [] : cachedTracks;
      let title = getCleanVideoTitle();
      let liveTimedtextUrls = getIsolatedLiveTimedtextUrls(videoId);
      let capturedPayloads = [];

      if (tracks.length === 0 || currentVideoId !== videoId) {
        // 1. Fast path: read in-RAM YouTube player response + already-captured timedtext from MAIN world
        const mainData = await requestMainWorldPlayerData(videoId, MAIN_WORLD_TIMEOUT_MS);
        if (signal.aborted) return;

        if (mainData) {
          if (Array.isArray(mainData.liveTimedtextUrls) && mainData.liveTimedtextUrls.length > 0) {
            liveTimedtextUrls = mainData.liveTimedtextUrls;
          }
          if (Array.isArray(mainData.capturedPayloads) && mainData.capturedPayloads.length > 0) {
            capturedPayloads = mainData.capturedPayloads;
          }
          if (Array.isArray(mainData.captionTracks) && mainData.captionTracks.length > 0) {
            tracks = normalizeTracks(mainData.captionTracks);
            if (mainData.title) title = mainData.title;
          }
        }

        // 2. Fallback: inline <script> ytInitialPlayerResponse (only if videoId matches)
        if (tracks.length === 0) {
          const inlineResp = getInlinePlayerResponse(videoId);
          if (inlineResp) {
            tracks = normalizeTracks(
              inlineResp?.captions?.playerCaptionsTracklistRenderer?.captionTracks || []
            );
            title =
              String(inlineResp?.videoDetails?.title || '').trim().slice(0, 140) || title;
          }
        }

        // 3. Last resort: same-origin watch HTML fetch with strict 5s timeout
        if (tracks.length === 0) {
          try {
            const watchRes = await fetchWithCombinedTimeout(
              `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
              { credentials: 'include' },
              signal,
              FETCH_TIMEOUT_MS
            );
            if (watchRes.ok) {
              const html = await watchRes.text();
              const parsed = extractJsonObjectAfterMarker(
                html,
                /ytInitialPlayerResponse\s*=\s*\{/
              );
              tracks = normalizeTracks(
                parsed?.captions?.playerCaptionsTracklistRenderer?.captionTracks || []
              );
              title =
                String(parsed?.videoDetails?.title || '').trim().slice(0, 140) || title;
            }
          } catch (err) {
            if (signal.aborted) return;
          }
        }

        if (signal.aborted) return;
      }

      currentVideoId = videoId;
      currentTitle = title;
      cachedTracks = tracks;
      const serializableTracks = tracks.map(({ key, languageCode, label, isAuto }) => ({
        key,
        languageCode,
        label,
        isAuto,
      }));

      const selectedTrack = pickBestTrack(tracks, preferredTrackKey);
      if (!selectedTrack) {
        activeTrackKey = '';
        cachedCues = [];
        isPartial = false;
        totalCount = 0;
        lastError = 'NO_CAPTIONS';
        disconnectLiveCaptionObserver();
        emit({
          type: 'BATTLE_YT_TRANSCRIPT',
          videoId,
          title,
          tracks: [],
          activeTrackKey: '',
          cues: [],
          isPartial: false,
          totalCount: 0,
          error: 'NO_CAPTIONS',
        });
        return;
      }

      activeTrackKey = selectedTrack.key;
      loadingTrackKey = selectedTrack.key;

      // Layer 1 fast path: use any already-captured valid `/api/timedtext` body from MAIN world (0ms!)
      let allCues = [];
      const alreadyCaptured = pickCapturedPayload(capturedPayloads, selectedTrack);
      if (alreadyCaptured) {
        allCues = parseCaptionBody(alreadyCaptured.body);
      }

      // Layer 1b: try fetching using live URL (with `pot` token) or baseUrl
      if (allCues.length === 0) {
        const matchedLiveUrl = findMatchingLiveTimedtextUrl(
          liveTimedtextUrls,
          selectedTrack,
          videoId
        );
        allCues = await fetchTrackCues(selectedTrack, matchedLiveUrl, signal);
        if (signal.aborted) return;
      }

      // Layer 2: Ask MAIN world to trigger YouTube's captions module / CC briefly so YouTube generates a valid `pot` token
      if (allCues.length === 0 && tracks.length > 0) {
        const captured = await waitForMainWorldCapture(videoId, selectedTrack, signal, 3500);
        if (signal.aborted) return;
        setTimeout(() => {
          postToMainWorld({ type: 'RESTORE_CAPTIONS_STATE', videoId });
        }, 100);
        if (captured?.body) {
          allCues = parseCaptionBody(captured.body);
        }
      }

      if (allCues.length === 0) {
        cachedCues = [];
        isPartial = false;
        totalCount = 0;
        lastError = 'NO_CAPTIONS';
        disconnectLiveCaptionObserver();
        emit({
          type: 'BATTLE_YT_TRANSCRIPT',
          videoId,
          title,
          tracks: serializableTracks,
          activeTrackKey,
          cues: [],
          isPartial: false,
          totalCount: 0,
          error: 'NO_CAPTIONS',
        });
        return;
      }

      // Persist full parsed transcript in sessionStorage for 0ms revisits
      writeSessionCaptionCache(videoId, {
        videoId,
        title,
        tracks,
        activeTrackKey,
        cues: allCues,
      });

      await emitCuesProgressively({
        videoId,
        title,
        serializableTracks,
        trackKey: activeTrackKey,
        allCues,
        signal,
      });
    } catch (err) {
      if (err?.name === 'AbortError' || signal.aborted) return;
      lastError = 'FETCH_FAILED';
      disconnectLiveCaptionObserver();
      emit({
        type: 'BATTLE_YT_TRANSCRIPT',
        videoId,
        title: currentTitle || getCleanVideoTitle(),
        tracks: cachedTracks.map(({ key, languageCode, label, isAuto }) => ({
          key,
          languageCode,
          label,
          isAuto,
        })),
        activeTrackKey,
        cues: [],
        isPartial: false,
        totalCount: 0,
        error: 'FETCH_FAILED',
      });
    } finally {
      if (transcriptAbortCtrl === ctrl) {
        transcriptAbortCtrl = null;
        isLoadingCaptions = false;
        loadingVideoId = '';
        loadingTrackKey = '';
      }
    }
  }

  function start({ force = false } = {}) {
    const vid = getYouTubeVideoId();
    if (!vid || !isActiveAndUnpaused()) return;
    attachVideoListeners();

    // Never cancel & restart an identical in-flight fetch!
    if (!force && isLoadingCaptions && loadingVideoId === vid) {
      return;
    }

    if (force || vid !== currentVideoId || (cachedCues.length === 0 && !lastError)) {
      restoreSlowReplay();
      abLoop = null;
      loadCaptions(vid, '', force);
    } else {
      emit({
        type: 'BATTLE_YT_TRANSCRIPT',
        ...getSnapshot(),
      });
    }
  }

  function handleControl(msg) {
    const v = findVideoElement();
    const action = msg?.action;

    if (action === 'switch_track') {
      const vid = getYouTubeVideoId();
      if (vid && msg.trackKey) {
        const trackObj = cachedTracks.find((tr) => tr.key === String(msg.trackKey));
        if (trackObj?.languageCode) {
          postToMainWorld({
            type: 'REQUEST_SWITCH_TRACK',
            languageCode: trackObj.languageCode,
          });
        }
        loadCaptions(vid, String(msg.trackKey), false);
      }
      return { ok: true };
    }

    if (action === 'reload_captions') {
      const vid = getYouTubeVideoId();
      if (vid) loadCaptions(vid, activeTrackKey, true);
      return { ok: true };
    }

    if (!v) return { ok: false, error: 'NO_VIDEO' };

    if (action === 'seek') {
      restoreSlowReplay();
      const target = Math.max(0, Number(msg.time) || 0);
      v.currentTime = target;
      if (msg.play) v.play().catch(() => {});
      emitPlaybackState(true);
      return { ok: true };
    }

    if (action === 'rewind') {
      const secs = Math.max(0.5, Math.min(15, Number(msg.seconds) || 3));
      v.currentTime = Math.max(0, v.currentTime - secs);
      v.play().catch(() => {});
      emitPlaybackState(true);
      return { ok: true };
    }

    if (action === 'slow_replay') {
      const startSec = Math.max(0, Number(msg.startSec) || Math.max(0, v.currentTime - 3));
      const endSec = Math.max(startSec + 0.8, Number(msg.endSec) || v.currentTime + 0.5);
      const rate = Math.max(0.5, Math.min(0.95, Number(msg.rate) || 0.75));
      const savedRate = slowReplay ? slowReplay.savedRate : v.playbackRate || 1;
      slowReplay = { startSec, endSec, savedRate };
      v.currentTime = startSec;
      v.playbackRate = rate;
      v.play().catch(() => {});
      emitPlaybackState(true);
      return { ok: true };
    }

    if (action === 'set_loop') {
      if (msg.enabled && Number.isFinite(Number(msg.startSec)) && Number.isFinite(Number(msg.endSec))) {
        abLoop = {
          startSec: Math.max(0, Number(msg.startSec)),
          endSec: Math.max(Number(msg.startSec) + 0.8, Number(msg.endSec)),
        };
        if (v.currentTime < abLoop.startSec || v.currentTime > abLoop.endSec) {
          v.currentTime = abLoop.startSec;
        }
        v.play().catch(() => {});
      } else {
        abLoop = null;
      }
      emitPlaybackState(true);
      return { ok: true, loop: abLoop };
    }

    if (action === 'toggle_play') {
      if (v.paused) {
        v.play().catch(() => {});
      } else {
        v.pause();
      }
      emitPlaybackState(true);
      return { ok: true, paused: v.paused };
    }

    return { ok: false, error: 'UNKNOWN_ACTION' };
  }

  function onNavigate() {
    cancel();
    const vid = getYouTubeVideoId();
    currentVideoId = '';
    cachedTracks = [];
    cachedCues = [];
    isPartial = false;
    totalCount = 0;
    livePreview = null;
    lastLivePreviewText = '';
    activeTrackKey = '';
    lastError = '';
    if (vid && isActiveAndUnpaused()) {
      start({ force: true });
    }
  }

  document.addEventListener('play', onDocumentVideoPlay, true);
  window.addEventListener('yt-navigate-finish', onNavigate);
  window.addEventListener('popstate', onNavigate);

  return {
    start,
    cancel,
    getSnapshot,
    handleControl,
    isYouTubeWatchPage,
  };
}
