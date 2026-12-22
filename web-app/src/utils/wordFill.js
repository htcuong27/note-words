/**
 * Fill-in-the-blank helpers for the Flashcard memorization round.
 * Picks random character positions to hide and increases the blank count on wrong attempts.
 */

export const SPELLING_MODE_STORAGE_KEY = 'NOTE_WORD_SPELLING_MODE';
export const STUDY_MODE_STORAGE_KEY = 'NOTE_WORD_STUDY_MODE';
export const RECALL_FIRST_STORAGE_KEY = 'NOTE_WORD_RECALL_FIRST';
export const MIN_HIDDEN_HINT_CHARS = 2;

export const SPELLING_MODES = {
  OFF: 'off',
  FILL: 'fill',
  FULL: 'full',
};

export const STUDY_MODES = {
  STANDARD: 'standard',
  REVERSE: 'reverse',
  LISTENING: 'listening',
  PASSAGE: 'passage',
};

export function getStudyMode() {
  try {
    const stored = localStorage.getItem(STUDY_MODE_STORAGE_KEY);
    if (
      stored === STUDY_MODES.STANDARD ||
      stored === STUDY_MODES.REVERSE ||
      stored === STUDY_MODES.LISTENING ||
      stored === STUDY_MODES.PASSAGE
    ) {
      return stored;
    }
    return STUDY_MODES.STANDARD;
  } catch {
    return STUDY_MODES.STANDARD;
  }
}

export function setStudyMode(mode) {
  const valid =
    mode === STUDY_MODES.STANDARD ||
    mode === STUDY_MODES.REVERSE ||
    mode === STUDY_MODES.LISTENING ||
    mode === STUDY_MODES.PASSAGE
      ? mode
      : STUDY_MODES.STANDARD;
  try {
    localStorage.setItem(STUDY_MODE_STORAGE_KEY, valid);
  } catch {
    // Ignore storage errors
  }
  return valid;
}

export function getRecallFirst() {
  try {
    const stored = localStorage.getItem(RECALL_FIRST_STORAGE_KEY);
    return stored === 'true' || stored === '1';
  } catch {
    return false;
  }
}

export function setRecallFirst(enabled) {
  const value = Boolean(enabled);
  try {
    localStorage.setItem(RECALL_FIRST_STORAGE_KEY, value ? 'true' : 'false');
  } catch {
    // Ignore storage errors
  }
  return value;
}

export function getSpellingMode() {
  try {
    const stored = localStorage.getItem(SPELLING_MODE_STORAGE_KEY);
    if (
      stored === SPELLING_MODES.OFF ||
      stored === SPELLING_MODES.FILL ||
      stored === SPELLING_MODES.FULL
    ) {
      return stored;
    }
    return SPELLING_MODES.FILL;
  } catch {
    return SPELLING_MODES.FILL;
  }
}

export function setSpellingMode(mode) {
  const valid =
    mode === SPELLING_MODES.OFF ||
    mode === SPELLING_MODES.FILL ||
    mode === SPELLING_MODES.FULL
      ? mode
      : SPELLING_MODES.FILL;
  try {
    localStorage.setItem(SPELLING_MODE_STORAGE_KEY, valid);
  } catch {
    // Ignore storage errors
  }
  return valid;
}

export function isFillableChar(ch) {
  return /[\p{L}\p{N}]/u.test(ch);
}

export function getFillableIndices(word) {
  const chars = Array.from(String(word || ''));
  const indices = [];
  for (let i = 0; i < chars.length; i += 1) {
    if (isFillableChar(chars[i])) {
      indices.push(i);
    }
  }
  return indices;
}

export function getBlankCount(totalFillable, wrongAttempts = 0) {
  if (totalFillable <= 0) return 0;
  const initial =
    totalFillable <= 2
      ? 1
      : Math.min(totalFillable - 1, Math.max(1, Math.ceil(totalFillable * 0.35)));
  const step = Math.max(1, Math.floor(totalFillable * 0.2));
  return Math.min(totalFillable, initial + Math.max(0, wrongAttempts) * step);
}

function sameNumberArray(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function pickRandomBlankIndices(word, wrongAttempts = 0, prevBlanks = null) {
  const fillable = getFillableIndices(word);
  if (fillable.length === 0) return [];

  const count = getBlankCount(fillable.length, wrongAttempts);
  const maxTries = prevBlanks && count < fillable.length && fillable.length > 1 ? 3 : 1;

  let chosen = [];
  for (let attempt = 0; attempt < maxTries; attempt += 1) {
    const pool = [...fillable];
    for (let i = pool.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    chosen = pool.slice(0, count).sort((a, b) => a - b);
    if (!sameNumberArray(chosen, prevBlanks)) {
      break;
    }
  }

  return chosen;
}

function normalizeApostrophes(value) {
  return String(value || '').replace(/[\u2018\u2019\u02BC\u2032\uFF07]/g, "'");
}

export function checkFillAnswer(word, blankIndices, userInputs) {
  const chars = Array.from(String(word || ''));
  const wrongIndices = [];

  for (const idx of blankIndices || []) {
    const expected = normalizeApostrophes(chars[idx] || '').toLocaleLowerCase();
    const actual = normalizeApostrophes(userInputs?.[idx] || '')
      .trim()
      .toLocaleLowerCase();
    if (!actual || actual !== expected) {
      wrongIndices.push(idx);
    }
  }

  return {
    isCorrect: wrongIndices.length === 0,
    wrongIndices,
  };
}

export function checkFullWordAnswer(word, userInput) {
  const expected = normalizeApostrophes(word).replace(/\s+/g, ' ').trim();
  const normalizedInput = normalizeApostrophes(userInput).replace(/\s+/g, ' ').trim();
  const isCorrect =
    normalizedInput.length > 0 &&
    normalizedInput.toLocaleLowerCase() === expected.toLocaleLowerCase();

  return {
    isCorrect,
    normalizedInput,
    expected,
  };
}

/**
 * Minimum number of hidden fillable characters that must remain unrevealed by hints.
 * - Words with >= 4 fillable chars: always leave at least 2 hidden.
 * - Words with 2-3 fillable chars: leave 1 hidden.
 * - Words with < 2 fillable chars: 0.
 */
export function getMinHiddenChars(totalFillable) {
  const n = Math.max(0, Math.floor(Number(totalFillable) || 0));
  if (n >= 4) return MIN_HIDDEN_HINT_CHARS;
  if (n >= 2) return 1;
  return 0;
}

/**
 * Count how many fillable characters in `word` are still hidden (not in `revealedIndexSet`).
 */
export function getRemainingHiddenCount(word, revealedIndexSet) {
  const revealed =
    revealedIndexSet instanceof Set
      ? revealedIndexSet
      : new Set(Array.isArray(revealedIndexSet) ? revealedIndexSet : []);
  const fillable = getFillableIndices(word);
  let hidden = 0;
  for (const idx of fillable) {
    if (!revealed.has(idx)) hidden += 1;
  }
  return hidden;
}

/**
 * Return true if revealing one more letter hint still leaves at least `getMinHiddenChars` hidden.
 */
export function canRevealLetterHint(word, revealedIndexSet) {
  const fillable = getFillableIndices(word);
  const minHidden = getMinHiddenChars(fillable.length);
  return getRemainingHiddenCount(word, revealedIndexSet) > minHidden;
}

/**
 * Pick the next index to reveal as a letter hint while enforcing the Leave-2-Hidden rule.
 * Priority:
 * 1) First fillable character of the entire word (anchors initial recall).
 * 2) First fillable character of subsequent words in a phrase (after space/hyphen/etc.).
 * 3) Remaining unrevealed candidates left-to-right.
 */
export function pickNextHintIndex(word, candidateBlankIndices, revealedIndexSet) {
  const revealed =
    revealedIndexSet instanceof Set
      ? revealedIndexSet
      : new Set(Array.isArray(revealedIndexSet) ? revealedIndexSet : []);
  if (!canRevealLetterHint(word, revealed)) return -1;

  const candidates = Array.isArray(candidateBlankIndices)
    ? candidateBlankIndices
    : getFillableIndices(word);
  const unrevealed = candidates.filter((idx) => !revealed.has(idx));
  if (unrevealed.length === 0) return -1;

  const fillable = getFillableIndices(word);
  const chars = Array.from(String(word || ''));

  // 1) Anchor the first fillable character of the whole word
  if (fillable.length > 0 && unrevealed.includes(fillable[0])) {
    return fillable[0];
  }

  // 2) Anchor the first fillable character of any subsequent word in a multi-word phrase
  for (const idx of unrevealed) {
    if (idx > 0 && !isFillableChar(chars[idx - 1])) {
      return idx;
    }
  }

  // 3) Fallback: left-to-right
  return unrevealed[0];
}
