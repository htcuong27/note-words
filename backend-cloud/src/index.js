/**
 * NoteWords Cloud API — Standalone Cloudflare Worker (`notewords-api`)
 *
 * Routes:
 *   - GET     /api/health
 *   - OPTIONS/GET/POST /api/sync
 *   - OPTIONS/GET/PUT  /api/profile
 *   - OPTIONS/POST     /api/ai
 *   - OPTIONS/GET/POST /api/mirror
 */

import { jsonResponse, optionsResponse } from './lib/http.js';
import * as aiRoute from './routes/ai.js';
import * as mirrorRoute from './routes/mirror.js';
import * as profileRoute from './routes/profile.js';
import * as syncRoute from './routes/sync.js';

function dispatch(route, context) {
  const method = context.request.method.toUpperCase();
  if (method === 'OPTIONS' && route.onRequestOptions) {
    return route.onRequestOptions(context);
  }
  if (method === 'GET' && route.onRequestGet) {
    return route.onRequestGet(context);
  }
  if (method === 'POST' && route.onRequestPost) {
    return route.onRequestPost(context);
  }
  if (method === 'PUT' && route.onRequestPut) {
    return route.onRequestPut(context);
  }
  return jsonResponse(
    context.request,
    { ok: false, code: 'METHOD_NOT_ALLOWED', error: `Method ${method} not allowed.` },
    405
  );
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const context = { request, env, ctx };

    if (path === '/api/health') {
      if (request.method === 'OPTIONS') return optionsResponse(request);
      if (request.method !== 'GET') {
        return jsonResponse(request, { ok: false, code: 'METHOD_NOT_ALLOWED' }, 405);
      }
      return jsonResponse(request, {
        ok: true,
        service: 'notewords-api',
        hasDb: Boolean(env.DB),
        hasServerAi: Boolean(env.GEMINI_API_KEY),
        timestamp: Date.now(),
      });
    }

    if (path === '/api/sync') return dispatch(syncRoute, context);
    if (path === '/api/profile') return dispatch(profileRoute, context);
    if (path === '/api/ai') return dispatch(aiRoute, context);
    if (path === '/api/mirror') return dispatch(mirrorRoute, context);

    return jsonResponse(
      request,
      { ok: false, code: 'NOT_FOUND', error: `Route not found: ${path}` },
      404
    );
  },

  async scheduled(_event, env, ctx) {
    ctx.waitUntil(mirrorRoute.runScheduledMirrors(env));
  },
};
