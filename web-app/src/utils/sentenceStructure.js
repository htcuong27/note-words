/**
 * Client-side English sentence structure analyzer (S-V-O / Phrase roles)
 * powered by `compromise` NLP (lazy-loaded on demand so it adds 0 KB to initial load).
 */

export const STRUCTURE_STORAGE_KEY = 'NOTE_WORD_SHOW_SENTENCE_STRUCTURE';

export const ROLE_ORDER = ['subject', 'verb', 'object', 'modifier', 'conjunction'];

export const ROLE_STYLES = {
  subject: {
    chipClass:
      'rounded-[5px] bg-sky-50/95 px-1 py-0.5 text-sky-950 ring-1 ring-inset ring-sky-200/90',
    dotClass: 'bg-sky-500',
    legendClass: 'bg-sky-50 text-sky-900 ring-sky-200/90',
  },
  verb: {
    chipClass:
      'rounded-[5px] bg-emerald-50/95 px-1 py-0.5 text-emerald-950 ring-1 ring-inset ring-emerald-200/90',
    dotClass: 'bg-emerald-500',
    legendClass: 'bg-emerald-50 text-emerald-900 ring-emerald-200/90',
  },
  object: {
    chipClass:
      'rounded-[5px] bg-violet-50/95 px-1 py-0.5 text-violet-950 ring-1 ring-inset ring-violet-200/90',
    dotClass: 'bg-violet-500',
    legendClass: 'bg-violet-50 text-violet-900 ring-violet-200/90',
  },
  modifier: {
    chipClass:
      'rounded-[5px] bg-amber-50/90 px-1 py-0.5 text-amber-950 ring-1 ring-inset ring-amber-200/90',
    dotClass: 'bg-amber-500',
    legendClass: 'bg-amber-50 text-amber-950 ring-amber-200/90',
  },
  conjunction: {
    chipClass:
      'rounded-[5px] bg-rose-50/95 px-1 py-0.5 text-rose-950 ring-1 ring-inset ring-rose-200/90',
    dotClass: 'bg-rose-500',
    legendClass: 'bg-rose-50 text-rose-900 ring-rose-200/90',
  },
};

const CLAUSE_BREAK_WORDS = new Set([
  'that',
  'which',
  'who',
  'whom',
  'whose',
  'where',
  'when',
  'while',
  'although',
  'though',
  'because',
  'since',
  'unless',
  'until',
  'if',
  'whether',
  'whereas',
  'but',
  'yet',
  'so',
  'however',
  'therefore',
  'moreover',
  'furthermore',
]);

const NEGATION_WORDS = new Set(['not', "n't", 'never']);

const parseCache = new Map();
const MAX_CACHE_SIZE = 300;
let nlpInstance = null;
let nlpLoaderPromise = null;

export function isNlpLoaded() {
  return Boolean(nlpInstance);
}

export function loadSentenceNlp() {
  if (nlpInstance) return Promise.resolve(nlpInstance);
  if (!nlpLoaderPromise) {
    nlpLoaderPromise = import('compromise').then((mod) => {
      nlpInstance = mod.default || mod;
      return nlpInstance;
    });
  }
  return nlpLoaderPromise;
}

export function getShowSentenceStructure() {
  try {
    return localStorage.getItem(STRUCTURE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setShowSentenceStructure(enabled) {
  try {
    localStorage.setItem(STRUCTURE_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage errors
  }
  return Boolean(enabled);
}

function hasTag(tags, tagName) {
  return Array.isArray(tags) && tags.includes(tagName);
}

function hasAnyTag(tags, list) {
  if (!Array.isArray(tags)) return false;
  for (let i = 0; i < list.length; i += 1) {
    if (tags.includes(list[i])) return true;
  }
  return false;
}

/**
 * Analyze an English context string into color-coded grammatical phrase chunks.
 * Returns `{ segments: Array<{ role: string | null, text: string }>, usedRoles: string[] }`.
 */
export function analyzeSentenceStructure(text) {
  const input = String(text || '');
  if (!input.trim()) {
    return { segments: [], usedRoles: [] };
  }

  if (parseCache.has(input)) {
    return parseCache.get(input);
  }

  if (!nlpInstance) {
    return null;
  }

  const doc = nlpInstance(input);
  const sentences = doc.json();
  const rawSegments = [];
  const usedRoleSet = new Set();

  for (let sIdx = 0; sIdx < sentences.length; sIdx += 1) {
    const terms = Array.isArray(sentences[sIdx]?.terms) ? sentences[sIdx].terms : [];
    let seenVerbInClause = false;
    let inPrepPhrase = false;

    for (let i = 0; i < terms.length; i += 1) {
      const term = terms[i];
      const nextTerm = terms[i + 1];
      const tags = Array.isArray(term.tags) ? term.tags : [];
      const nextTags = Array.isArray(nextTerm?.tags) ? nextTerm.tags : [];
      const lower = String(term.text || '').toLowerCase();
      const pre = String(term.pre || '');
      const wordText = String(term.text || '');
      const post = String(term.post || '');

      let role = null;

      const isInfinitiveTo =
        lower === 'to' &&
        (hasTag(nextTags, 'Verb') || hasTag(nextTags, 'Infinitive'));
      const isVerbNegation =
        NEGATION_WORDS.has(lower) &&
        (seenVerbInClause || hasAnyTag(nextTags, ['Verb', 'Auxiliary', 'Modal', 'Adjective']));

      if (isInfinitiveTo || isVerbNegation) {
        role = 'verb';
        inPrepPhrase = false;
        if (isInfinitiveTo) {
          seenVerbInClause = true;
        }
      } else if (
        hasTag(tags, 'Conjunction') ||
        (CLAUSE_BREAK_WORDS.has(lower) && !inPrepPhrase)
      ) {
        role = 'conjunction';
        inPrepPhrase = false;
        // Subordinating or clause-starting conjunction resets S-V-O tracking
        if (
          CLAUSE_BREAK_WORDS.has(lower) ||
          (lower === 'and' && hasAnyTag(nextTags, ['Pronoun', 'Noun', 'Determiner']))
        ) {
          seenVerbInClause = false;
        }
      } else if (hasTag(tags, 'Preposition')) {
        role = 'modifier';
        inPrepPhrase = true;
      } else if (
        hasAnyTag(tags, ['Verb', 'Auxiliary', 'Modal', 'Copula', 'PhrasalVerb']) &&
        !(inPrepPhrase && hasTag(tags, 'Gerund'))
      ) {
        role = 'verb';
        seenVerbInClause = true;
        inPrepPhrase = false;
      } else if (hasTag(tags, 'Adverb')) {
        role = 'modifier';
      } else if (inPrepPhrase) {
        role = 'modifier';
      } else if (
        hasAnyTag(tags, [
          'Noun',
          'Pronoun',
          'Determiner',
          'Possessive',
          'Adjective',
          'Value',
          'Demonym',
          'Acronym',
        ])
      ) {
        role = seenVerbInClause ? 'object' : 'subject';
      } else if (wordText.trim()) {
        role = seenVerbInClause ? 'object' : 'subject';
      }

      if (role) {
        usedRoleSet.add(role);
      }

      if (pre) {
        rawSegments.push({ role: null, text: pre, isSpaceOrPunct: true });
      }
      if (wordText) {
        rawSegments.push({ role, text: wordText, isSpaceOrPunct: false });
      }
      if (post) {
        rawSegments.push({ role: null, text: post, isSpaceOrPunct: true });
      }

      // Clause/phrase boundary punctuation resets
      if (/[;:]/.test(post)) {
        seenVerbInClause = false;
        inPrepPhrase = false;
      } else if (/,/.test(post)) {
        inPrepPhrase = false;
      }
    }
  }

  // Merge adjacent tokens sharing the same role (bridging single spaces inside a phrase)
  const merged = [];
  for (let i = 0; i < rawSegments.length; i += 1) {
    const seg = rawSegments[i];
    const prev = merged[merged.length - 1];
    const next = rawSegments[i + 1];

    if (
      seg.isSpaceOrPunct &&
      /^\s+$/.test(seg.text) &&
      prev &&
      prev.role &&
      next &&
      next.role === prev.role
    ) {
      prev.text += seg.text;
      continue;
    }

    if (prev && prev.role === seg.role && (seg.role !== null || seg.isSpaceOrPunct)) {
      prev.text += seg.text;
    } else {
      merged.push({ role: seg.role, text: seg.text });
    }
  }

  const usedRoles = ROLE_ORDER.filter((r) => usedRoleSet.has(r));
  const result = { segments: merged, usedRoles };

  if (parseCache.size >= MAX_CACHE_SIZE) {
    const oldestKey = parseCache.keys().next().value;
    parseCache.delete(oldestKey);
  }
  parseCache.set(input, result);
  return result;
}
