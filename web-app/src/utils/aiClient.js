/**
 * Hybrid AI client for NoteWords Web App.
 *
 * - Reads user AI config from localStorage (`NOTE_WORD_AI_CONFIG_V1`):
 *   `{ mode: 'auto' | 'byok' | 'off', geminiApiKey, cefrLevel, topic }`
 * - Calls Cloudflare Pages Function `POST /api/ai` (with optional BYOK `X-Gemini-Key`
 *   header and auth Bearer token when signed in).
 * - Gracefully degrades without throwing when offline, unconfigured, or quota-limited.
 * - Provides `fetchFreeDictionaryNuance(words)` as a zero-cost comparison fallback.
 */

import { getAuthSession } from './auth.js';
import { cloudApiUrl } from './cloudApi.js';

export const AI_CONFIG_STORAGE_KEY = 'NOTE_WORD_AI_CONFIG_V1';
const AI_ENDPOINT = cloudApiUrl('/api/ai');
const FREE_DICT_BASE_URL = 'https://api.dictionaryapi.dev/api/v2/entries/en';
const VALID_MODES = new Set(['auto', 'byok', 'off']);
const VALID_LEVELS = new Set(['B1', 'B2', 'C1']);

const DEFAULT_AI_CONFIG = {
  mode: 'auto',
  geminiApiKey: '',
  cefrLevel: 'B2',
  topic: '',
};

function normalizeConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const mode = VALID_MODES.has(src.mode) ? src.mode : DEFAULT_AI_CONFIG.mode;
  const cefrLevel = VALID_LEVELS.has(src.cefrLevel)
    ? src.cefrLevel
    : DEFAULT_AI_CONFIG.cefrLevel;
  return {
    mode,
    geminiApiKey: String(src.geminiApiKey || '').trim(),
    cefrLevel,
    topic: String(src.topic || '').trim(),
  };
}

export function getAiConfig() {
  try {
    const raw = localStorage.getItem(AI_CONFIG_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_AI_CONFIG };
    return normalizeConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_AI_CONFIG };
  }
}

export function setAiConfig(cfg) {
  const merged = normalizeConfig({ ...getAiConfig(), ...(cfg || {}) });
  try {
    localStorage.setItem(AI_CONFIG_STORAGE_KEY, JSON.stringify(merged));
  } catch {
    // Ignore storage errors
  }
  return merged;
}

function buildRequestHeaders(config) {
  const headers = {
    'Content-Type': 'application/json',
  };

  if (config.geminiApiKey && (config.mode === 'byok' || config.mode === 'auto')) {
    headers['X-Gemini-Key'] = config.geminiApiKey;
  }

  try {
    const session = getAuthSession();
    const bearer = String(session?.profileToken || session?.idToken || '').trim();
    if (bearer) {
      headers.Authorization = `Bearer ${bearer}`;
    }
  } catch {
    // Ignore auth lookup errors
  }

  return headers;
}

async function callAiAction(action, payload = {}, overrideConfig = null) {
  const config = overrideConfig ? normalizeConfig(overrideConfig) : getAiConfig();

  if (config.mode === 'off') {
    return { ok: false, code: 'AI_DISABLED', fallback: true };
  }

  if (config.mode === 'byok' && !config.geminiApiKey) {
    return { ok: false, code: 'BYOK_KEY_MISSING', fallback: true };
  }

  try {
    const response = await fetch(AI_ENDPOINT, {
      method: 'POST',
      headers: buildRequestHeaders(config),
      body: JSON.stringify({
        action,
        ...payload,
      }),
    });

    const json = await response.json().catch(() => null);
    if (!response.ok || !json || json.ok !== true) {
      return {
        ok: false,
        code: json?.code || `HTTP_${response.status}`,
        error: json?.error || response.statusText || 'AI request failed',
        fallback: true,
      };
    }

    return {
      ok: true,
      data: json.data ?? json,
      cached: Boolean(json.cached),
      source: json.source || (config.geminiApiKey ? 'byok' : 'server'),
    };
  } catch (err) {
    return {
      ok: false,
      code: 'NETWORK_ERROR',
      error: err?.message || 'Network error',
      fallback: true,
    };
  }
}

/**
 * Generate a contextual cloze passage via Hybrid AI.
 */
export async function generatePassage({ words, level, topic, uiLang = 'vi' } = {}) {
  const config = getAiConfig();
  const simplifiedWords = Array.isArray(words)
    ? words.map((w) => ({
        word: String(w?.word || '').trim(),
        meaning: String(w?.meaning || '').trim(),
        partOfSpeech: String(w?.partOfSpeech || w?.pos || '').trim(),
      }))
    : [];

  if (simplifiedWords.length === 0) {
    return { ok: false, code: 'EMPTY_WORDS', fallback: true };
  }

  return callAiAction('GENERATE_PASSAGE', {
    words: simplifiedWords,
    level: VALID_LEVELS.has(level) ? level : config.cefrLevel,
    topic: topic !== undefined ? String(topic || '').trim() : config.topic,
    uiLang,
  });
}

/**
 * Compare nuances across a group of similar words via Hybrid AI.
 */
export async function compareNuance({ words, uiLang = 'vi' } = {}) {
  const simplifiedWords = Array.isArray(words)
    ? words.map((w) => ({
        word: String(w?.word || '').trim(),
        meaning: String(w?.meaning || '').trim(),
        partOfSpeech: String(w?.partOfSpeech || w?.pos || '').trim(),
      }))
    : [];

  if (simplifiedWords.length < 2) {
    return { ok: false, code: 'INSUFFICIENT_WORDS', fallback: true };
  }

  return callAiAction('COMPARE_NUANCE', {
    words: simplifiedWords,
    uiLang,
  });
}

/**
 * Check a user-written sentence using target vocabulary via Hybrid AI.
 */
export async function checkSentence({ targetWords, sentence, uiLang = 'vi' } = {}) {
  const cleanSentence = String(sentence || '').trim();
  const cleanTargets = Array.isArray(targetWords)
    ? targetWords.map((w) => (typeof w === 'string' ? w.trim() : String(w?.word || '').trim())).filter(Boolean)
    : [];

  if (!cleanSentence || cleanTargets.length === 0) {
    return { ok: false, code: 'INVALID_INPUT', fallback: true };
  }

  return callAiAction('CHECK_SENTENCE', {
    targetWords: cleanTargets,
    sentence: cleanSentence,
    uiLang,
  });
}

/**
 * Lightweight connectivity check for Settings -> "Test connection".
 */
export async function testAiConnection(overrideConfig = null) {
  const res = await callAiAction(
    'GENERATE_PASSAGE',
    {
      words: [{ word: 'resilient', meaning: 'kiên cường', partOfSpeech: 'adj' }],
      level: 'B1',
      topic: 'daily life',
      uiLang: 'en',
      ping: true,
    },
    overrideConfig
  );
  return {
    ok: res.ok,
    code: res.code || null,
    error: res.error || null,
    source: res.source || null,
  };
}

/**
 * Zero-cost nuance fallback powered by Free Dictionary API.
 * Fetches IPA, part of speech, primary definitions, examples, and synonyms.
 */
export async function fetchFreeDictionaryNuance(words = []) {
  const list = Array.isArray(words) ? words : [];
  if (list.length === 0) return [];

  const fetchOne = async (wordItem) => {
    const wordText = typeof wordItem === 'string'
      ? wordItem.trim()
      : String(wordItem?.word || '').trim();
    if (!wordText) return null;

    const fallbackMeaning = typeof wordItem === 'object'
      ? String(wordItem?.meaning || '').trim()
      : '';
    const fallbackPos = typeof wordItem === 'object'
      ? String(wordItem?.partOfSpeech || wordItem?.pos || '').trim()
      : '';

    try {
      const res = await fetch(`${FREE_DICT_BASE_URL}/${encodeURIComponent(wordText.toLowerCase())}`);
      if (!res.ok) {
        return {
          word: wordText,
          phonetic: '',
          partOfSpeech: fallbackPos,
          meaning: fallbackMeaning,
          definitions: [],
          examples: [],
          synonyms: [],
          antonyms: [],
          source: 'local',
        };
      }

      const json = await res.json();
      const entry = Array.isArray(json) ? json[0] : null;
      const meanings = Array.isArray(entry?.meanings) ? entry.meanings : [];
      const definitions = [];
      const examples = [];
      const synSet = new Set();
      const antSet = new Set();

      for (const m of meanings) {
        for (const s of m?.synonyms || []) {
          if (s) synSet.add(String(s).toLowerCase());
        }
        for (const a of m?.antonyms || []) {
          if (a) antSet.add(String(a).toLowerCase());
        }
        for (const d of (m?.definitions || []).slice(0, 2)) {
          if (d?.definition) {
            definitions.push({
              partOfSpeech: String(m?.partOfSpeech || fallbackPos).trim(),
              definition: String(d.definition).trim(),
            });
          }
          if (d?.example) {
            examples.push(String(d.example).trim());
          }
        }
      }

      const phonetic =
        String(entry?.phonetic || '').trim() ||
        String(entry?.phonetics?.find((p) => p?.text)?.text || '').trim();

      return {
        word: wordText,
        phonetic,
        partOfSpeech: String(meanings[0]?.partOfSpeech || fallbackPos).trim(),
        meaning: fallbackMeaning,
        definitions: definitions.slice(0, 3),
        examples: examples.slice(0, 2),
        synonyms: Array.from(synSet).slice(0, 6),
        antonyms: Array.from(antSet).slice(0, 4),
        source: 'free-dictionary',
      };
    } catch {
      return {
        word: wordText,
        phonetic: '',
        partOfSpeech: fallbackPos,
        meaning: fallbackMeaning,
        definitions: [],
        examples: [],
        synonyms: [],
        antonyms: [],
        source: 'local',
      };
    }
  };

  const results = await Promise.all(list.map(fetchOne));
  return results.filter(Boolean);
}
