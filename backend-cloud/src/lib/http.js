/**
 * Shared CORS & JSON response helpers for NoteWords Cloudflare Worker.
 */

export const ALLOWED_ORIGIN_PATTERNS = [
  /^https:\/\/note-word\.pages\.dev$/i,
  /^https:\/\/[a-z0-9-]+\.note-word\.pages\.dev$/i,
  /^http:\/\/localhost(:\d+)?$/i,
  /^http:\/\/127\.0\.0\.1(:\d+)?$/i,
  /^chrome-extension:\/\/[a-z]{32}$/i,
];

const DEFAULT_ALLOW_METHODS = 'GET, POST, PUT, OPTIONS';
const DEFAULT_ALLOW_HEADERS = 'Authorization, Content-Type';

export function buildCorsHeaders(request, options = {}) {
  const origin = request.headers.get('Origin') || '';
  const isAllowed =
    origin && ALLOWED_ORIGIN_PATTERNS.some((pattern) => pattern.test(origin));

  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    Vary: 'Origin',
  });

  if (isAllowed) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set(
      'Access-Control-Allow-Methods',
      options.allowMethods || DEFAULT_ALLOW_METHODS
    );
    headers.set(
      'Access-Control-Allow-Headers',
      options.allowHeaders || DEFAULT_ALLOW_HEADERS
    );
    headers.set('Access-Control-Max-Age', '86400');
  }

  return headers;
}

export function jsonResponse(request, payload, status = 200, options = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: buildCorsHeaders(request, options),
  });
}

export function optionsResponse(request, options = {}) {
  return new Response(null, {
    status: 204,
    headers: buildCorsHeaders(request, options),
  });
}
