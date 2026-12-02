/**
 * Cloudflare Pages Function: /api/tts
 *
 * Same-origin audio proxy for Google Translate TTS.
 * Needed because web-app/index.html uses `strict-origin-when-cross-origin`
 * for Google Sign-In (GIS), which causes direct `<audio>` requests to
 * `translate.google.com/translate_tts` to include a `Referer` header;
 * Google rejects non-Google Referers with a 404 text/html response that
 * Chrome blocks with `net::ERR_BLOCKED_BY_ORB`.
 *
 * Endpoint:
 *   - GET /api/tts?tl=en&q=hello
 */

const ALLOWED_TTS_LANGS = new Set([
  'en',
  'ja',
  'ko',
  'fr',
  'de',
  'es',
  'zh-CN',
  'vi',
]);

const MAX_TEXT_CHARS = 180;

function jsonError(message, status) {
  return new Response(JSON.stringify({ ok: false, error: message }), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const rawQuery = (url.searchParams.get('q') || '').trim();
  const rawLang = (url.searchParams.get('tl') || 'en').trim();

  if (!rawQuery) {
    return jsonError('Missing query parameter "q".', 400);
  }

  if (rawQuery.length > MAX_TEXT_CHARS) {
    return jsonError(`Query exceeds ${MAX_TEXT_CHARS} characters.`, 400);
  }

  const tl = ALLOWED_TTS_LANGS.has(rawLang) ? rawLang : 'en';
  const upstreamUrl = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(
    tl
  )}&q=${encodeURIComponent(rawQuery)}`;

  let upstreamRes;
  try {
    upstreamRes = await fetch(upstreamUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'audio/mpeg,audio/*;q=0.9,*/*;q=0.8',
      },
    });
  } catch {
    return jsonError('Failed to reach upstream TTS service.', 502);
  }

  const contentType = (upstreamRes.headers.get('content-type') || '').toLowerCase();
  if (!upstreamRes.ok || !contentType.startsWith('audio/')) {
    return jsonError('Upstream TTS returned a non-audio response.', 502);
  }

  return new Response(upstreamRes.body, {
    status: 200,
    headers: {
      'Content-Type': contentType.split(';')[0] || 'audio/mpeg',
      'Cache-Control': 'public, max-age=86400, s-maxage=604800',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
