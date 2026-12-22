/**
 * Cloudflare Pages Function: /api/ai
 *
 * Hybrid AI Gateway supporting:
 *   - `GENERATE_PASSAGE` : Generate a contextual cloze passage covering all target words
 *   - `COMPARE_NUANCE`   : Compare synonym nuances + generate nuance quiz questions
 *   - `CHECK_SENTENCE`   : Evaluate a learner-written sentence using target words
 *
 * Auth & Key Priority:
 *   1. BYOK via `X-Gemini-Key` header (never logged, bypasses server quota).
 *   2. Server `env.GEMINI_API_KEY` with bearer auth (reusing profile.js pattern),
 *      D1 response cache (`ai_cache`), and daily quota (`ai_usage_daily`, 30/day/user).
 *   3. Neither configured -> returns `{ ok: false, code: 'AI_NOT_CONFIGURED' }` (HTTP 200).
 */

const TOKEN_INFO_ENDPOINT = 'https://oauth2.googleapis.com/tokeninfo';
const PROFILE_TOKEN_VERSION = 'nwp1';
const SECRET_META_KEY = 'profile_token_secret';
const DEFAULT_GEMINI_MODEL = 'gemini-2.0-flash';
const DAILY_QUOTA_LIMIT = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

const CACHE_TTL_MS = {
  COMPARE_NUANCE: 7 * DAY_MS,
  GENERATE_PASSAGE: DAY_MS,
  CHECK_SENTENCE: 0,
};

const VALID_ACTIONS = new Set([
  'GENERATE_PASSAGE',
  'COMPARE_NUANCE',
  'CHECK_SENTENCE',
]);

const ALLOWED_ORIGIN_PATTERNS = [
  /^https:\/\/note-word\.pages\.dev$/i,
  /^https:\/\/[a-z0-9-]+\.note-word\.pages\.dev$/i,
  /^http:\/\/localhost(:\d+)?$/i,
  /^http:\/\/127\.0\.0\.1(:\d+)?$/i,
  /^chrome-extension:\/\/[a-z]{32}$/i,
];

function buildCorsHeaders(request) {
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
    headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    headers.set(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, X-Gemini-Key'
    );
    headers.set('Access-Control-Max-Age', '86400');
  }

  return headers;
}

function jsonResponse(request, payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: buildCorsHeaders(request),
  });
}

function base64UrlDecodeBytes(str) {
  const base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function base64UrlEncodeBytes(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function constantTimeEquals(a, b) {
  const strA = String(a || '');
  const strB = String(b || '');
  if (strA.length !== strB.length) return false;
  let diff = 0;
  for (let i = 0; i < strA.length; i += 1) {
    diff |= strA.charCodeAt(i) ^ strB.charCodeAt(i);
  }
  return diff === 0;
}

async function getProfileSecret(env) {
  const envSecret = String(env.PROFILE_TOKEN_SECRET || '').trim();
  if (envSecret) return envSecret;
  if (!env.DB) return '';

  const existing = await env.DB.prepare(
    'SELECT value FROM _app_meta WHERE key = ?'
  )
    .bind(SECRET_META_KEY)
    .first();

  return existing && existing.value ? String(existing.value) : '';
}

async function signHmacSha256(signingInput, secret) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuffer = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(signingInput)
  );
  return base64UrlEncodeBytes(new Uint8Array(sigBuffer));
}

async function verifyProfileToken(token, env) {
  const parts = String(token || '').trim().split('.');
  if (parts.length !== 3 || parts[0] !== PROFILE_TOKEN_VERSION) {
    return null;
  }

  const secret = await getProfileSecret(env);
  if (!secret) return null;

  const expectedSig = await signHmacSha256(`${parts[0]}.${parts[1]}`, secret);
  if (!constantTimeEquals(parts[2], expectedSig)) {
    return null;
  }

  try {
    const json = new TextDecoder().decode(base64UrlDecodeBytes(parts[1]));
    const payload = JSON.parse(json);
    const email = String(payload?.email || '').trim().toLowerCase();
    const expSec = Number(payload?.exp) || 0;
    const nowSec = Math.floor(Date.now() / 1000);
    if (!email || !expSec || expSec <= nowSec) {
      return null;
    }
    return { email, exp: expSec };
  } catch {
    return null;
  }
}

async function verifyGoogleIdToken(idToken, env) {
  const cleanToken = String(idToken || '').trim();
  if (!cleanToken) return null;

  const res = await fetch(
    `${TOKEN_INFO_ENDPOINT}?id_token=${encodeURIComponent(cleanToken)}`
  );
  if (!res.ok) return null;

  let info;
  try {
    info = await res.json();
  } catch {
    return null;
  }

  const emailVerified =
    info.email_verified === true ||
    String(info.email_verified || '').toLowerCase() === 'true';
  const email = String(info.email || '').trim().toLowerCase();
  if (!email || !emailVerified) return null;

  const allowedClients = String(
    env.ALLOWED_GOOGLE_CLIENT_IDS || env.VITE_GOOGLE_CLIENT_ID || ''
  )
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

  if (allowedClients.length > 0) {
    const aud = String(info.aud || '').trim();
    const azp = String(info.azp || '').trim();
    if (!allowedClients.includes(aud) && !(azp && allowedClients.includes(azp))) {
      return null;
    }
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = Number(info.exp) || 0;
  if (expSec && expSec <= nowSec) return null;

  return { email, exp: expSec };
}

async function authenticateBearer(request, env) {
  const authHeader = request.headers.get('Authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = match ? match[1].trim() : '';
  if (!token) return null;

  if (token.startsWith(`${PROFILE_TOKEN_VERSION}.`)) {
    return await verifyProfileToken(token, env);
  }
  return await verifyGoogleIdToken(token, env);
}

async function sha256Hex(input) {
  const data = new TextEncoder().encode(String(input || ''));
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const bytes = new Uint8Array(hashBuffer);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function getUtcDateString() {
  return new Date().toISOString().slice(0, 10);
}

function normalizeWords(rawWords) {
  if (!Array.isArray(rawWords)) return [];
  const cleaned = [];
  for (let i = 0; i < rawWords.length && cleaned.length < 10; i += 1) {
    const item = rawWords[i];
    if (typeof item === 'string') {
      const w = item.trim().slice(0, 80);
      if (w) cleaned.push({ word: w, meaning: '', partOfSpeech: '' });
    } else if (item && typeof item === 'object') {
      const w = String(item.word || '').trim().slice(0, 80);
      if (!w) continue;
      cleaned.push({
        word: w,
        meaning: String(item.meaning || '').trim().slice(0, 160),
        partOfSpeech: String(item.partOfSpeech || '').trim().slice(0, 40),
      });
    }
  }
  return cleaned;
}

function buildPrompt(action, body) {
  const uiLang = body?.uiLang === 'en' ? 'en' : 'vi';
  const feedbackLang = uiLang === 'en' ? 'English' : 'Vietnamese';

  if (action === 'GENERATE_PASSAGE') {
    const words = normalizeWords(body?.words);
    if (words.length === 0) {
      return { error: 'At least one target word is required in "words".' };
    }
    const rawLevel = String(body?.level || 'B2').trim().toUpperCase();
    const level = rawLevel === 'B1' || rawLevel === 'C1' ? rawLevel : 'B2';
    const topic = String(body?.topic || '').trim().slice(0, 100);

    const wordListLines = words
      .map(
        (item, idx) =>
          `${idx}. "${item.word}"` +
          (item.partOfSpeech ? ` (${item.partOfSpeech})` : '') +
          (item.meaning ? ` — ${item.meaning}` : '')
      )
      .join('\n');

    const prompt = [
      `You are an English vocabulary tutor.`,
      `Write ONE natural, cohesive English passage of 80-130 words at CEFR level ${level}` +
        (topic ? ` about "${topic}".` : '.'),
      `You MUST use every target word listed below exactly once, replaced in the passage with its placeholder {{0}}, {{1}}, ..., {{${words.length - 1}}}.`,
      `Target words:\n${wordListLines}`,
      `Return ONLY valid JSON with this exact structure:`,
      `{`,
      `  "passage": "English passage containing {{0}} ... {{${words.length - 1}}}",`,
      `  "translation": "Natural ${feedbackLang} translation of the complete passage",`,
      `  "blanks": [`,
      `    { "index": 0, "word": "exact base word", "surfaceForm": "exact inflected form used in sentence", "hint": "short contextual clue in ${feedbackLang} without revealing the word" }`,
      `  ]`,
      `}`,
    ].join('\n\n');

    return {
      prompt,
      cacheKeySource: JSON.stringify({
        action,
        level,
        topic: topic.toLowerCase(),
        uiLang,
        words: words.map((w) => w.word.toLowerCase()).sort(),
      }),
    };
  }

  if (action === 'COMPARE_NUANCE') {
    const words = normalizeWords(body?.words);
    if (words.length < 2) {
      return { error: 'At least two words are required in "words".' };
    }

    const wordListLines = words
      .map(
        (item) =>
          `- "${item.word}"` +
          (item.partOfSpeech ? ` (${item.partOfSpeech})` : '') +
          (item.meaning ? ` — ${item.meaning}` : '')
      )
      .join('\n');

    const prompt = [
      `You are an expert English lexicographer helping a learner distinguish near-synonyms.`,
      `Compare these words:\n${wordListLines}`,
      `Write explanations in ${feedbackLang}. Keep English examples natural and distinct.`,
      `Return ONLY valid JSON with this exact structure:`,
      `{`,
      `  "summary": "Brief overview of how these words differ in ${feedbackLang}",`,
      `  "items": [`,
      `    {`,
      `      "word": "word",`,
      `      "formality": "formal | neutral | informal",`,
      `      "context": "When and where to use it (${feedbackLang})",`,
      `      "coreDifference": "What distinguishes it from the others (${feedbackLang})",`,
      `      "collocations": ["common collocation 1", "common collocation 2"],`,
      `      "example": "Clear English example sentence showing its exact nuance",`,
      `      "exampleTranslation": "${feedbackLang} translation of the example"`,
      `    }`,
      `  ],`,
      `  "nuanceQuestions": [`,
      `    {`,
      `      "question": "English fill-in-the-blank sentence using ___ where only one word fits best",`,
      `      "options": ["word1", "word2"],`,
      `      "answerIndex": 0,`,
      `      "explanation": "Why this word fits and the others do not (${feedbackLang})"`,
      `    }`,
      `  ]`,
      `}`,
      `Include 2 to 3 nuanceQuestions.`,
    ].join('\n\n');

    return {
      prompt,
      cacheKeySource: JSON.stringify({
        action,
        uiLang,
        words: words.map((w) => w.word.toLowerCase()).sort(),
      }),
    };
  }

  // CHECK_SENTENCE
  const targetWords = normalizeWords(body?.targetWords || body?.words);
  const sentence = String(body?.sentence || '').trim().slice(0, 600);
  if (targetWords.length === 0) {
    return { error: 'At least one target word is required in "targetWords".' };
  }
  if (!sentence) {
    return { error: 'Field "sentence" is required.' };
  }

  const prompt = [
    `You are an English writing coach evaluating a learner's sentence.`,
    `Target words: ${targetWords.map((w) => `"${w.word}"`).join(', ')}.`,
    `Learner sentence: "${sentence}"`,
    `Provide all feedback fields in ${feedbackLang}.`,
    `Return ONLY valid JSON with this exact structure:`,
    `{`,
    `  "isCorrect": true,`,
    `  "score": 4,`,
    `  "grammarFeedback": "Grammar review in ${feedbackLang}",`,
    `  "nuanceFeedback": "Word choice and collocation feedback in ${feedbackLang}",`,
    `  "naturalRewrite": "A more natural native English version of the sentence"`,
    `}`,
    `Where "score" is an integer from 1 to 5.`,
  ].join('\n\n');

  return {
    prompt,
    cacheKeySource: null,
  };
}

async function callGeminiJson(apiKey, model, prompt) {
  const endpoint =
    `https://generativelanguage.googleapis.com/v1beta/models/` +
    `${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [{ text: prompt }],
        },
      ],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.4,
      },
    }),
  });

  if (!res.ok) {
    return { ok: false, status: res.status };
  }

  const raw = await res.json();
  const text = raw?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  if (!text) {
    return { ok: false, parseError: true };
  }

  try {
    const parsed = JSON.parse(text);
    return { ok: true, data: parsed };
  } catch {
    return { ok: false, parseError: true };
  }
}

async function readCache(env, cacheKey) {
  if (!env.DB || !cacheKey) return null;
  try {
    const row = await env.DB.prepare(
      'SELECT payload_json, expires_at FROM ai_cache WHERE cache_key = ?'
    )
      .bind(cacheKey)
      .first();
    if (!row) return null;
    if (Number(row.expires_at) <= Date.now()) return null;
    return JSON.parse(String(row.payload_json || ''));
  } catch {
    return null;
  }
}

async function writeCache(env, cacheKey, action, data, ttlMs) {
  if (!env.DB || !cacheKey || !ttlMs) return;
  const now = Date.now();
  try {
    await env.DB.prepare(
      `INSERT INTO ai_cache (cache_key, action, payload_json, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET
         action = excluded.action,
         payload_json = excluded.payload_json,
         created_at = excluded.created_at,
         expires_at = excluded.expires_at`
    )
      .bind(cacheKey, action, JSON.stringify(data), now, now + ttlMs)
      .run();
  } catch {
    // Non-fatal cache write failure
  }
}

async function getDailyUsage(env, userEmail, usageDate) {
  if (!env.DB) return 0;
  try {
    const row = await env.DB.prepare(
      'SELECT request_count FROM ai_usage_daily WHERE user_email = ? AND usage_date = ?'
    )
      .bind(userEmail, usageDate)
      .first();
    return row ? Number(row.request_count) || 0 : 0;
  } catch {
    return 0;
  }
}

async function incrementDailyUsage(env, userEmail, usageDate) {
  if (!env.DB) return;
  try {
    await env.DB.prepare(
      `INSERT INTO ai_usage_daily (user_email, usage_date, request_count)
       VALUES (?, ?, 1)
       ON CONFLICT(user_email, usage_date) DO UPDATE SET
         request_count = request_count + 1`
    )
      .bind(userEmail, usageDate)
      .run();
  } catch {
    // Non-fatal quota write failure
  }
}

export async function onRequestOptions(context) {
  return new Response(null, {
    status: 204,
    headers: buildCorsHeaders(context.request),
  });
}

export async function onRequestPost(context) {
  const { request, env } = context;

  const byokKey = String(request.headers.get('X-Gemini-Key') || '').trim();
  const serverKey = String(env.GEMINI_API_KEY || '').trim();
  const model = String(env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;

  if (!byokKey && !serverKey) {
    return jsonResponse(request, {
      ok: false,
      code: 'AI_NOT_CONFIGURED',
      error: 'AI is not configured on the server and no BYOK key was provided.',
    });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(
      request,
      { ok: false, code: 'BAD_REQUEST', error: 'Invalid JSON body.' },
      400
    );
  }

  const action = String(body?.action || '').trim().toUpperCase();
  if (!VALID_ACTIONS.has(action)) {
    return jsonResponse(
      request,
      {
        ok: false,
        code: 'BAD_REQUEST',
        error: 'Unsupported action. Use GENERATE_PASSAGE, COMPARE_NUANCE, or CHECK_SENTENCE.',
      },
      400
    );
  }

  const built = buildPrompt(action, body);
  if (built.error) {
    return jsonResponse(
      request,
      { ok: false, code: 'BAD_REQUEST', error: built.error },
      400
    );
  }

  // BYOK path: never log key, bypass server quota & cache
  if (byokKey) {
    const hasAuthHeader = Boolean(request.headers.get('Authorization'));
    if (hasAuthHeader) {
      const identity = await authenticateBearer(request, env);
      if (!identity?.email) {
        return jsonResponse(
          request,
          { ok: false, code: 'UNAUTHORIZED', error: 'Invalid or expired authentication token.' },
          401
        );
      }
    }

    const result = await callGeminiJson(byokKey, model, built.prompt);
    if (!result.ok) {
      return jsonResponse(
        request,
        {
          ok: false,
          code: result.parseError ? 'AI_PARSE_ERROR' : 'AI_UPSTREAM_ERROR',
          error: result.parseError
            ? 'AI returned invalid JSON.'
            : 'Failed to generate AI response.',
        },
        result.parseError ? 502 : 502
      );
    }

    return jsonResponse(request, {
      ok: true,
      action,
      source: 'byok',
      cached: false,
      data: result.data,
    });
  }

  // Server key path: require bearer authentication matching profile.js
  const identity = await authenticateBearer(request, env);
  if (!identity?.email) {
    return jsonResponse(
      request,
      {
        ok: false,
        code: 'UNAUTHORIZED',
        error: 'Invalid or expired authentication token.',
      },
      401
    );
  }

  const ttlMs = CACHE_TTL_MS[action] || 0;
  const cacheKey =
    ttlMs > 0 && built.cacheKeySource
      ? await sha256Hex(built.cacheKeySource)
      : '';

  if (cacheKey) {
    const cachedData = await readCache(env, cacheKey);
    if (cachedData !== null) {
      return jsonResponse(request, {
        ok: true,
        action,
        source: 'server',
        cached: true,
        data: cachedData,
      });
    }
  }

  const usageDate = getUtcDateString();
  const usedToday = await getDailyUsage(env, identity.email, usageDate);
  if (usedToday >= DAILY_QUOTA_LIMIT) {
    return jsonResponse(
      request,
      {
        ok: false,
        code: 'QUOTA_EXCEEDED',
        error: `Daily AI quota exceeded (${DAILY_QUOTA_LIMIT}/day).`,
        limit: DAILY_QUOTA_LIMIT,
        used: usedToday,
      },
      429
    );
  }

  const result = await callGeminiJson(serverKey, model, built.prompt);
  if (!result.ok) {
    return jsonResponse(
      request,
      {
        ok: false,
        code: result.parseError ? 'AI_PARSE_ERROR' : 'AI_UPSTREAM_ERROR',
        error: result.parseError
          ? 'AI returned invalid JSON.'
          : 'Failed to generate AI response.',
      },
      502
    );
  }

  await incrementDailyUsage(env, identity.email, usageDate);
  if (cacheKey && ttlMs > 0) {
    await writeCache(env, cacheKey, action, result.data, ttlMs);
  }

  return jsonResponse(request, {
    ok: true,
    action,
    source: 'server',
    cached: false,
    data: result.data,
    quotaRemaining: Math.max(0, DAILY_QUOTA_LIMIT - (usedToday + 1)),
  });
}
