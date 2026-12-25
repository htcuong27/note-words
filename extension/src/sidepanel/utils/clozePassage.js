/**
 * Pure Cloze Passage & Leave-2-Hidden engine for Battle Mode Forge.
 * Mirrored from web-app/src/utils/clozePassage.js with Leave-2-Hidden hint guard.
 */

import { RATING } from '../../utils/sm2.js';

const PLACEHOLDER_RE = /\{\{(\d+)\}\}/g;
export const MIN_HIDDEN_HINT_CHARS = 2;

export function isFillableChar(ch) {
  return /[\p{L}\p{N}]/u.test(String(ch || ''));
}

export function getFillableIndices(word) {
  const indices = [];
  const str = String(word || '');
  for (let i = 0; i < str.length; i += 1) {
    if (isFillableChar(str[i])) indices.push(i);
  }
  return indices;
}

/**
 * Leave-2-Hidden Hint Guard:
 * - >= 4 fillable chars -> keep at least 2 hidden
 * - 2–3 fillable chars  -> keep at least 1 hidden
 * - < 2 fillable chars  -> keep at least 0 hidden
 */
export function getMinHiddenChars(totalFillable) {
  const n = Math.max(0, Math.floor(Number(totalFillable) || 0));
  if (n >= 4) return MIN_HIDDEN_HINT_CHARS;
  if (n >= 2) return 1;
  return 0;
}

function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isConsonant(ch) {
  return /^[bcdfghjklmnpqrstvwxyz]$/i.test(ch);
}

export function matchWordInflectionRegex(word) {
  const cleaned = String(word || '').trim().replace(/\s+/g, ' ');
  if (!cleaned) return null;
  const parts = cleaned.split(' ').filter(Boolean);
  if (parts.length === 0) return null;

  const buildSingleWordPattern = (token) => {
    const escaped = escapeRegex(token);
    if (!/^[a-zA-Z-]+$/.test(token) || token.includes('-')) return escaped;
    const lower = token.toLowerCase();
    const len = lower.length;
    const patterns = [escaped];

    if (len >= 3) {
      patterns.push(`${escaped}(?:s|es|ed|ing|er|est|ly)`);
      if (lower.endsWith('e')) {
        const stem = escapeRegex(token.slice(0, -1));
        patterns.push(`${stem}(?:ed|ing|er|est|es|d)`);
      }
      if (lower.endsWith('y') && !/[aeiou]y$/.test(lower)) {
        const stem = escapeRegex(token.slice(0, -1));
        patterns.push(`${stem}(?:ies|ied|ier|iest|ily|ying)`);
      }
      if (
        len >= 3 &&
        isConsonant(lower[len - 1]) &&
        !/[wxy]$/i.test(lower) &&
        /[aeiou]/i.test(lower[len - 2]) &&
        isConsonant(lower[len - 3])
      ) {
        const last = escapeRegex(token[len - 1]);
        patterns.push(`${escaped}${last}(?:ed|ing|er|est)`);
      }
    }
    const unique = Array.from(new Set(patterns)).sort((a, b) => b.length - a.length);
    return `(?:${unique.join('|')})`;
  };

  if (parts.length === 1) {
    return new RegExp(`\\b${buildSingleWordPattern(parts[0])}\\b`, 'i');
  }
  const firstPat = buildSingleWordPattern(parts[0]);
  const middlePats = parts.slice(1, -1).map(escapeRegex);
  const lastPat = buildSingleWordPattern(parts[parts.length - 1]);
  return new RegExp(`\\b${[firstPat, ...middlePats, lastPat].join('\\s+')}\\b`, 'i');
}

export function parsePassageSegments(text) {
  const raw = String(text || '');
  const segments = [];
  let lastIndex = 0;
  PLACEHOLDER_RE.lastIndex = 0;

  let match;
  while ((match = PLACEHOLDER_RE.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ type: 'text', value: raw.slice(lastIndex, match.index) });
    }
    segments.push({ type: 'blank', slotIndex: Number(match[1]) });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < raw.length) {
    segments.push({ type: 'text', value: raw.slice(lastIndex) });
  }
  return segments;
}

function buildFallbackSentence(wordObj, placeholder) {
  const pos = String(wordObj?.partOfSpeech || '').trim();
  const meaning = String(wordObj?.meaning || '').trim();
  const detail = [pos, meaning ? `"${meaning}"` : ''].filter(Boolean).join(' — ');
  if (detail) {
    return `In this context, the target expression (${detail}) is ${placeholder}.`;
  }
  return `Fill in the target word here: ${placeholder}.`;
}

export function buildZeroCostPassage(words = []) {
  if (!Array.isArray(words) || words.length === 0) {
    return {
      source: 'zero-cost',
      text: '',
      segments: [],
      slots: [],
      translation: '',
    };
  }

  const sentences = [];
  const slots = [];

  words.forEach((wordObj, index) => {
    const placeholder = `{{${index}}}`;
    const word = String(wordObj?.word || '').trim();
    const rawContext = String(wordObj?.context || '').trim();
    let sentence = '';
    let surfaceForm = word;

    if (rawContext && rawContext.toLowerCase() !== word.toLowerCase()) {
      const regex = matchWordInflectionRegex(word);
      const match = regex ? rawContext.match(regex) : null;
      if (match) {
        surfaceForm = match[0];
        sentence = rawContext.replace(regex, placeholder);
      } else {
        const trimmed = /[.!?]$/.test(rawContext) ? rawContext : `${rawContext}.`;
        sentence = `${trimmed} (${placeholder})`;
      }
    } else {
      sentence = buildFallbackSentence(wordObj, placeholder);
    }

    sentences.push(sentence);
    slots.push({
      index,
      wordId: wordObj?.id ?? null,
      word,
      surfaceForm,
      meaning: String(wordObj?.meaning || '').trim(),
      phonetic: String(wordObj?.phonetic || '').trim(),
      partOfSpeech: String(wordObj?.partOfSpeech || '').trim(),
      sourceType: wordObj?.sourceType || 'article',
      timestampSec: wordObj?.timestampSec ?? null,
      hint: '',
    });
  });

  const text = sentences.join('\n\n');
  return {
    source: 'zero-cost',
    text,
    segments: parsePassageSegments(text),
    slots,
    translation: '',
  };
}

export function validateAiPassage(rawPassage, words = []) {
  const errors = [];
  if (!Array.isArray(words) || words.length === 0) {
    return { valid: false, errors: ['Target word list is empty.'], passage: null };
  }
  const text =
    typeof rawPassage === 'string'
      ? rawPassage.trim()
      : String(rawPassage?.text || rawPassage?.passage || '').trim();
  if (!text) {
    return { valid: false, errors: ['Passage text is empty.'], passage: null };
  }

  PLACEHOLDER_RE.lastIndex = 0;
  const counts = new Map();
  let match;
  while ((match = PLACEHOLDER_RE.exec(text)) !== null) {
    const idx = Number(match[1]);
    counts.set(idx, (counts.get(idx) || 0) + 1);
  }

  for (let i = 0; i < words.length; i += 1) {
    const c = counts.get(i) || 0;
    if (c === 0) errors.push(`Missing placeholder {{${i}}}.`);
    else if (c > 1) errors.push(`Duplicate placeholder {{${i}}}.`);
  }
  for (const idx of counts.keys()) {
    if (idx < 0 || idx >= words.length) {
      errors.push(`Out-of-range placeholder {{${idx}}}.`);
    }
  }
  if (errors.length > 0) {
    return { valid: false, errors, passage: null };
  }

  const rawSlots = Array.isArray(rawPassage?.blanks)
    ? rawPassage.blanks
    : Array.isArray(rawPassage?.slots)
      ? rawPassage.slots
      : [];

  const slots = words.map((wordObj, index) => {
    const aiSlot = rawSlots.find((s) => Number(s?.index) === index) || rawSlots[index] || {};
    const baseWord = String(wordObj?.word || '').trim();
    const surfaceForm = String(aiSlot.surfaceForm || baseWord).trim() || baseWord;
    return {
      index,
      wordId: wordObj?.id ?? null,
      word: baseWord,
      surfaceForm,
      meaning: String(wordObj?.meaning || '').trim(),
      phonetic: String(wordObj?.phonetic || '').trim(),
      partOfSpeech: String(wordObj?.partOfSpeech || '').trim(),
      sourceType: wordObj?.sourceType || 'article',
      timestampSec: wordObj?.timestampSec ?? null,
      hint: String(aiSlot.hint || '').trim(),
    };
  });

  return {
    valid: true,
    errors: [],
    passage: {
      source: 'ai',
      text,
      segments: parsePassageSegments(text),
      slots,
      translation: String(rawPassage?.translation || '').trim(),
    },
  };
}

export function computePassageWordRating({
  wrongAttempts = 0,
  hintsUsed = 0,
  gaveUp = false,
} = {}) {
  if (gaveUp === true) return RATING.AGAIN;
  const wrongs = Math.max(0, Math.floor(Number(wrongAttempts) || 0));
  const hints = Math.max(0, Math.floor(Number(hintsUsed) || 0));
  if (wrongs > 0 || hints >= 2) return RATING.HARD;
  if (hints === 1) return RATING.GOOD;
  return RATING.EASY;
}
