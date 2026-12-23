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

import { verifyAuthToken } from '../lib/auth.js';
import { getUtcTodayString } from '../lib/dates.js';
import { jsonResponse as baseJsonResponse, optionsResponse } from '../lib/http.js';

const DEFAULT_GEMINI_MODEL = 'gemini-2.0-flash';
const DAILY_QUOTA_LIMIT = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

const AI_CORS_OPTIONS = {
  allowMethods: 'POST, OPTIONS',
  allowHeaders: 'Authorization, Content-Type, X-Gemini-Key',
};

function jsonResponse(request, payload, status = 200) {
  return baseJsonResponse(request, payload, status, AI_CORS_OPTIONS);
}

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
  return optionsResponse(context.request, AI_CORS_OPTIONS);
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
      const identity = await verifyAuthToken(request, env);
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
  const identity = await verifyAuthToken(request, env);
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

  const usageDate = getUtcTodayString();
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
