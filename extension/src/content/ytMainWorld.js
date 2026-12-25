/**
 * Lightweight MAIN-world YouTube Player & Timedtext Bridge (MV3 content script)
 *
 * Runs strictly on youtube.com / m.youtube.com with ZERO imports and ZERO eval().
 * Layer 1: Read-only capture of YouTube player's own `/api/timedtext` responses
 *          (fetch + XHR) which already include the valid BotGuard `pot` token.
 * Layer 2: Safe player caption-module trigger (with automatic CC state restore)
 *          when the user has CC turned off, plus track switching.
 */
(function initNoteWordsYtMainWorld() {
  if (window.__NOTEWORDS_YT_MAIN_LOADED__) return;
  window.__NOTEWORDS_YT_MAIN_LOADED__ = true;

  const BRIDGE_SOURCE = 'notewords-yt-bridge';
  const MAIN_SOURCE = 'notewords-yt-main';
  const MAX_CAPTURED_ENTRIES = 12;

  const capturedByKey = new Map();
  let temporarilyEnabledVideoId = '';
  let triggerFallbackTimer = null;

  function parseTimedtextMeta(urlStr) {
    try {
      const u = new URL(urlStr, window.location.origin);
      if (!u.pathname.includes('/api/timedtext')) return null;
      return {
        url: u.toString(),
        videoId: String(u.searchParams.get('v') || '').trim(),
        lang: String(u.searchParams.get('lang') || '').trim(),
        kind: String(u.searchParams.get('kind') || '').trim(),
      };
    } catch {
      return null;
    }
  }

  function storeCapturedPayload(meta, body) {
    const trimmed = String(body || '').trim();
    if (!meta?.videoId || trimmed.length < 10) return;

    const trackKey = `${meta.lang}${meta.kind === 'asr' ? ':asr' : ''}`;
    const entry = {
      videoId: meta.videoId,
      lang: meta.lang,
      kind: meta.kind,
      trackKey,
      url: meta.url,
      body: trimmed,
      capturedAt: Date.now(),
    };

    const specificKey = `${meta.videoId}::${trackKey}`;
    const latestKey = `${meta.videoId}::__latest__`;

    for (const k of [specificKey, latestKey]) {
      if (capturedByKey.has(k)) capturedByKey.delete(k);
      capturedByKey.set(k, entry);
    }
    while (capturedByKey.size > MAX_CAPTURED_ENTRIES) {
      const oldest = capturedByKey.keys().next().value;
      if (oldest === undefined) break;
      capturedByKey.delete(oldest);
    }

    if (triggerFallbackTimer !== null) {
      clearTimeout(triggerFallbackTimer);
      triggerFallbackTimer = null;
    }

    window.postMessage(
      {
        source: MAIN_SOURCE,
        type: 'TIMEDTEXT_CAPTURED',
        ...entry,
      },
      '*'
    );
  }

  // Layer 1a: Read-only fetch capture for `/api/timedtext`
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function noteWordsFetchHook(input, init) {
      const urlStr =
        typeof input === 'string'
          ? input
          : input && typeof input.url === 'string'
            ? input.url
            : '';
      const meta = urlStr.includes('/api/timedtext') ? parseTimedtextMeta(urlStr) : null;
      const promise = origFetch.apply(this, arguments);
      if (meta) {
        promise
          .then((res) => {
            if (!res || !res.ok || typeof res.clone !== 'function') return;
            res
              .clone()
              .text()
              .then((text) => storeCapturedPayload(meta, text))
              .catch(() => {});
          })
          .catch(() => {});
      }
      return promise;
    };
  }

  // Layer 1b: Read-only XHR capture for `/api/timedtext`
  const origXhrOpen = XMLHttpRequest.prototype.open;
  const origXhrSend = XMLHttpRequest.prototype.send;
  if (typeof origXhrOpen === 'function' && typeof origXhrSend === 'function') {
    XMLHttpRequest.prototype.open = function noteWordsXhrOpen(method, url) {
      try {
        const urlStr = typeof url === 'string' ? url : String(url || '');
        this.__nwTimedtextMeta = urlStr.includes('/api/timedtext')
          ? parseTimedtextMeta(urlStr)
          : null;
      } catch {
        this.__nwTimedtextMeta = null;
      }
      return origXhrOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function noteWordsXhrSend() {
      const meta = this.__nwTimedtextMeta;
      if (meta) {
        this.addEventListener(
          'load',
          function onLoad() {
            try {
              if (this.status >= 200 && this.status < 300) {
                const body =
                  this.responseType === '' || this.responseType === 'text'
                    ? this.responseText
                    : '';
                if (body) storeCapturedPayload(meta, body);
              }
            } catch {
              // Ignore unreadable responseType
            }
          },
          { once: true }
        );
      }
      return origXhrSend.apply(this, arguments);
    };
  }

  function getCapturedPayloadsForVideo(videoId) {
    if (!videoId) return [];
    const out = [];
    const seen = new Set();
    for (const entry of capturedByKey.values()) {
      if (entry.videoId !== videoId) continue;
      if (seen.has(entry.trackKey)) continue;
      seen.add(entry.trackKey);
      out.push(entry);
    }
    return out;
  }

  function getLiveTimedtextUrls(videoId) {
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
      // Ignore performance API errors
    }
    return urls;
  }

  function readPlayerData(requestedVideoId) {
    let playerResponse = null;

    // 1. Live YouTube player API (always reflects SPA navigations in 0ms)
    try {
      const playerEl = document.querySelector('#movie_player');
      if (playerEl && typeof playerEl.getPlayerResponse === 'function') {
        const live = playerEl.getPlayerResponse();
        if (
          live &&
          (!requestedVideoId || live?.videoDetails?.videoId === requestedVideoId)
        ) {
          playerResponse = live;
        }
      }
    } catch {
      // Ignore player API errors
    }

    // 2. Fallback to initial player response global if videoId matches
    if (!playerResponse) {
      try {
        const init = window.ytInitialPlayerResponse;
        if (
          init &&
          (!requestedVideoId || init?.videoDetails?.videoId === requestedVideoId)
        ) {
          playerResponse = init;
        }
      } catch {
        // Ignore
      }
    }

    const rawTracks =
      playerResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    const captionTracks = Array.isArray(rawTracks)
      ? rawTracks.map((tr) => ({
          baseUrl: String(tr?.baseUrl || ''),
          languageCode: String(tr?.languageCode || ''),
          kind: String(tr?.kind || ''),
          name: {
            simpleText: String(
              tr?.name?.simpleText ||
                (Array.isArray(tr?.name?.runs)
                  ? tr.name.runs.map((r) => r?.text || '').join('')
                  : '') ||
                ''
            ),
          },
        }))
      : [];

    const resolvedVideoId = String(
      playerResponse?.videoDetails?.videoId || requestedVideoId || ''
    );

    return {
      videoId: resolvedVideoId,
      title: String(playerResponse?.videoDetails?.title || '').slice(0, 140),
      captionTracks,
      liveTimedtextUrls: getLiveTimedtextUrls(resolvedVideoId),
      capturedPayloads: getCapturedPayloadsForVideo(resolvedVideoId),
    };
  }

  function triggerPlayerCaptions(videoId, languageCode = '') {
    if (triggerFallbackTimer !== null) {
      clearTimeout(triggerFallbackTimer);
      triggerFallbackTimer = null;
    }

    const beforeCount = getCapturedPayloadsForVideo(videoId).length;
    const playerEl = document.querySelector('#movie_player');
    if (playerEl) {
      try {
        if (typeof playerEl.loadModule === 'function') {
          playerEl.loadModule('captions');
        }
        if (languageCode && typeof playerEl.setOption === 'function') {
          playerEl.setOption('captions', 'track', { languageCode });
        }
      } catch {
        // Fall through to CC button check below
      }
    }

    const ccBtn = document.querySelector('.ytp-subtitles-button');
    const wasOff =
      ccBtn && ccBtn.getAttribute('aria-pressed') === 'false';

    if (wasOff) {
      triggerFallbackTimer = setTimeout(() => {
        triggerFallbackTimer = null;
        const afterCount = getCapturedPayloadsForVideo(videoId).length;
        if (afterCount > beforeCount) return;
        const btn = document.querySelector('.ytp-subtitles-button');
        if (btn && btn.getAttribute('aria-pressed') === 'false') {
          temporarilyEnabledVideoId = videoId;
          btn.click();
        }
      }, 500);
    }
  }

  function restoreCaptionsState(videoId) {
    if (triggerFallbackTimer !== null) {
      clearTimeout(triggerFallbackTimer);
      triggerFallbackTimer = null;
    }
    if (!videoId || temporarilyEnabledVideoId !== videoId) return;
    temporarilyEnabledVideoId = '';
    const ccBtn = document.querySelector('.ytp-subtitles-button');
    if (ccBtn && ccBtn.getAttribute('aria-pressed') === 'true') {
      ccBtn.click();
    }
  }

  function switchPlayerTrack(languageCode) {
    if (!languageCode) return;
    const playerEl = document.querySelector('#movie_player');
    if (!playerEl) return;
    try {
      if (typeof playerEl.loadModule === 'function') {
        playerEl.loadModule('captions');
      }
      if (typeof playerEl.setOption === 'function') {
        playerEl.setOption('captions', 'track', { languageCode });
      }
    } catch {
      // Ignore
    }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== BRIDGE_SOURCE) return;

    if (data.type === 'REQUEST_PLAYER_DATA') {
      const reqId = data.reqId;
      const videoId = String(data.videoId || '').trim();
      const payload = readPlayerData(videoId);
      window.postMessage(
        {
          source: MAIN_SOURCE,
          type: 'PLAYER_DATA',
          reqId,
          ...payload,
        },
        '*'
      );
      return;
    }

    if (data.type === 'REQUEST_TRIGGER_CAPTIONS') {
      triggerPlayerCaptions(
        String(data.videoId || '').trim(),
        String(data.languageCode || '').trim()
      );
      return;
    }

    if (data.type === 'RESTORE_CAPTIONS_STATE') {
      restoreCaptionsState(String(data.videoId || '').trim());
      return;
    }

    if (data.type === 'REQUEST_SWITCH_TRACK') {
      switchPlayerTrack(String(data.languageCode || '').trim());
    }
  });
})();
