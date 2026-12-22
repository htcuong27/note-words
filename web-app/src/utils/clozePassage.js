/**
 * Pure Cloze Passage engine for contextual multi-word fill-in-the-blank practice.
 *
 * - Zero-cost builder stitches existing `context` sentences with inflection-aware regex masking.
 * - AI passage validator verifies every `{{i}}` placeholder matches target words cleanly.
 * - Rating calculator maps wrong attempts / hints / gaveUp to SM-2 RATING values.
 */

import { RATING } from './sm2.js';

const PLACEHOLDER_RE = /\{\{(\d+)\}\}/g;

function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isConsonant(ch) {
  return /^[bcdfghjklmnpqrstvwxyz]$/i.test(ch);
}

/**
 * Build a case-insensitive regex that matches a target English word (or phrase)
 * together with common morphological inflections (e.g. mitigate/mitigated/mitigating,
 * study/studies/studied/studying, stop/stopped/stopping).
 */
export function matchWordInflectionRegex(word) {
  const cleaned = String(word || '').trim().replace(/\s+/g, ' ');
  if (!cleaned) return null;

  const parts = cleaned.split(' ').filter(Boolean);
  if (parts.length === 0) return null;

  const buildSingleWordPattern = (token) => {
    const escaped = escapeRegex(token);
    if (!/^[a-zA-Z-]+$/.test(token) || token.includes('-')) {
      return escaped;
    }

    const lower = token.toLowerCase();
    const len = lower.length;
    const patterns = [escaped];

    if (len >= 3) {
      // Standard suffixes: -s, -es, -ed, -ing, -er, -est, -ly
      patterns.push(`${escaped}(?:s|es|ed|ing|er|est|ly)`);

      // Trailing silent 'e': mitigate -> mitigated, mitigating, mitigator
      if (lower.endsWith('e')) {
        const stem = escapeRegex(token.slice(0, -1));
        patterns.push(`${stem}(?:ed|ing|er|est|es|d)`);
      }

      // Trailing consonant + 'y': study -> studies, studied, studying
      if (lower.endsWith('y') && !/[aeiou]y$/.test(lower)) {
        const stem = escapeRegex(token.slice(0, -1));
        patterns.push(`${stem}(?:ies|ied|ier|iest|ily|ying|ying)`);
      }

      // CVC doubling: stop -> stopped, stopping, stopper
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

    // Remove duplicates & sort longest-first so regex matches full inflected form
    const unique = Array.from(new Set(patterns)).sort((a, b) => b.length - a.length);
    return `(?:${unique.join('|')})`;
  };

  if (parts.length === 1) {
    return new RegExp(`\\b${buildSingleWordPattern(parts[0])}\\b`, 'i');
  }

  // Multi-word phrase: allow inflection on the first word (e.g., "give up" -> "gave up" not covered,
  // but "carry out" -> "carried out" / "carries out") and last word.
  const firstPat = buildSingleWordPattern(parts[0]);
  const middlePats = parts.slice(1, -1).map(escapeRegex);
  const lastPat = buildSingleWordPattern(parts[parts.length - 1]);
  const fullPat = [firstPat, ...middlePats, lastPat].join('\\s+');
  return new RegExp(`\\b${fullPat}\\b`, 'i');
}

/**
 * Select words for a cloze passage session, optionally prioritizing leeches.
 */
export function selectPassageWords(
  queue = [],
  { count = 5, prioritizeLeeches = true, leechIds = null } = {}
) {
  if (!Array.isArray(queue) || queue.length === 0) return [];
  const safeCount = Math.max(1, Math.min(12, Math.floor(Number(count) || 5)));

  const leechSet = new Set(
    leechIds instanceof Set
      ? Array.from(leechIds, (id) => String(id))
      : Array.isArray(leechIds)
        ? leechIds.map((id) => String(id))
        : []
  );

  // Deduplicate by id or normalized word
  const seen = new Set();
  const unique = [];
  for (const item of queue) {
    if (!item || !String(item.word || '').trim()) continue;
    const key = String(item.id ?? item.word).trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }

  if (!prioritizeLeeches || leechSet.size === 0) {
    return unique.slice(0, safeCount);
  }

  const leeches = [];
  const others = [];
  for (const item of unique) {
    const id = String(item.id ?? '');
    if (leechSet.has(id)) {
      leeches.push(item);
    } else {
      others.push(item);
    }
  }

  return [...leeches, ...others].slice(0, safeCount);
}

/**
 * Parse text containing `{{0}}`, `{{1}}`, ... into structured render segments.
 */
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

function buildFallbackSentence(wordObj, slotPlaceholder) {
  const pos = String(wordObj?.partOfSpeech || wordObj?.pos || '').trim();
  const meaning = String(wordObj?.meaning || '').trim();
  const detail = [pos, meaning ? `"${meaning}"` : ''].filter(Boolean).join(' — ');
  if (detail) {
    return `In this context, the missing term (${detail}) is ${slotPlaceholder}.`;
  }
  return `Fill in the target word here: ${slotPlaceholder}.`;
}

/**
 * Zero-cost passage builder: uses each word's existing `context` sentence
 * and masks the target word (or its inflected form) with `{{i}}`.
 * Falls back to a clear templated sentence if `context` is missing.
 */
export function buildZeroCostPassage(words = []) {
  if (!Array.isArray(words) || words.length === 0) {
    return {
      source: 'zero-cost',
      text: '',
      segments: [],
      slots: [],
      translation: '',
      missingContextCount: 0,
    };
  }

  const sentences = [];
  const slots = [];
  let missingContextCount = 0;

  words.forEach((wordObj, index) => {
    const placeholder = `{{${index}}}`;
    const word = String(wordObj?.word || '').trim();
    const rawContext = String(wordObj?.context || '').trim();
    let sentence = '';
    let surfaceForm = word;
    let isFallbackTemplate = false;

    if (rawContext) {
      const regex = matchWordInflectionRegex(word);
      const match = regex ? rawContext.match(regex) : null;
      if (match) {
        surfaceForm = match[0];
        sentence = rawContext.replace(regex, placeholder);
      } else {
        // Context exists but doesn't explicitly contain the word form
        const trimmed = /[.!?]$/.test(rawContext) ? rawContext : `${rawContext}.`;
        sentence = `${trimmed} (${placeholder})`;
        isFallbackTemplate = true;
        missingContextCount += 1;
      }
    } else {
      sentence = buildFallbackSentence(wordObj, placeholder);
      isFallbackTemplate = true;
      missingContextCount += 1;
    }

    sentences.push(sentence);
    slots.push({
      index,
      wordId: wordObj?.id ?? null,
      word,
      surfaceForm,
      meaning: String(wordObj?.meaning || '').trim(),
      partOfSpeech: String(wordObj?.partOfSpeech || wordObj?.pos || '').trim(),
      hint: '',
      isFallbackTemplate,
    });
  });

  const text = sentences.join('\n\n');
  return {
    source: 'zero-cost',
    text,
    segments: parsePassageSegments(text),
    slots,
    translation: '',
    missingContextCount,
  };
}

/**
 * Group parsed passage segments into paragraph arrays so multi-sentence passages
 * render on distinct lines/paragraphs instead of one continuous wall of text.
 * Preserves explicit newlines; for single-block AI text with multiple sentences,
 * splits at sentence boundaries.
 */
export function splitPassageSegmentsIntoParagraphs(segments = []) {
  if (!Array.isArray(segments) || segments.length === 0) return [];

  const hasExplicitNewline = segments.some(
    (s) => s.type === 'text' && /\r?\n/.test(s.value)
  );

  const paragraphs = [[]];
  const pushParagraph = () => {
    if (paragraphs[paragraphs.length - 1].length > 0) {
      paragraphs.push([]);
    }
  };

  for (const seg of segments) {
    if (seg.type !== 'text') {
      paragraphs[paragraphs.length - 1].push(seg);
      continue;
    }

    const raw = String(seg.value || '');
    if (!raw) continue;

    if (hasExplicitNewline) {
      const parts = raw.split(/\r?\n+/);
      parts.forEach((part, idx) => {
        if (idx > 0) pushParagraph();
        const trimmed = idx === 0 && paragraphs[paragraphs.length - 1].length === 0
          ? part.trimStart()
          : part;
        if (trimmed) {
          paragraphs[paragraphs.length - 1].push({ type: 'text', value: trimmed });
        }
      });
    } else {
      // Single-block text: split sentence boundaries so each sentence reads cleanly
      const parts = raw.split(/(?<=[.!?])\s+(?=[A-Z0-9"“‘(])/);
      parts.forEach((part, idx) => {
        if (idx > 0) pushParagraph();
        if (part) {
          paragraphs[paragraphs.length - 1].push({ type: 'text', value: part });
        }
      });
    }
  }

  return paragraphs.filter((p) => p.length > 0);
}

/**
 * Validate an AI-generated cloze passage against the requested target words.
 * Ensures every placeholder `{{0}}..{{n-1}}` is valid and present.
 */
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
    if (c === 0) {
      errors.push(`Missing placeholder {{${i}}} for word "${words[i]?.word || i}".`);
    } else if (c > 1) {
      errors.push(`Duplicate placeholder {{${i}}} appeared ${c} times.`);
    }
  }

  for (const idx of counts.keys()) {
    if (idx < 0 || idx >= words.length) {
      errors.push(`Out-of-range placeholder {{${idx}}}.`);
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors, passage: null };
  }

  const rawSlots = Array.isArray(rawPassage?.slots) ? rawPassage.slots : [];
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
      partOfSpeech: String(wordObj?.partOfSpeech || wordObj?.pos || '').trim(),
      hint: String(aiSlot.hint || '').trim(),
      isFallbackTemplate: false,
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
      missingContextCount: 0,
    },
  };
}

/**
 * Suggest an SM-2 RATING value based on performance for one blank in a cloze passage.
 * - gaveUp === true -> AGAIN (1)
 * - wrongAttempts > 0 || hintsUsed >= 2 -> HARD (3)
 * - hintsUsed === 1 -> GOOD (4)
 * - wrongAttempts === 0 && hintsUsed === 0 -> EASY (5)
 */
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
