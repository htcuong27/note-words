export const MIN_HIDDEN_HINT_CHARS = 2;
export const RECALL_FIRST_STORAGE_KEY = 'NOTE_WORD_RECALL_FIRST';

export function isFillableChar(ch) {
  return /[\p{L}\p{N}]/u.test(ch);
}

export function getFillableIndices(word) {
  const chars = Array.from(String(word || ''));
  const indices = [];
  for (let i = 0; i < chars.length; i += 1) {
    if (isFillableChar(chars[i])) indices.push(i);
  }
  return indices;
}

export function getMinHiddenChars(totalFillable) {
  if (totalFillable >= 4) return MIN_HIDDEN_HINT_CHARS;
  if (totalFillable >= 2) return 1;
  return 0;
}

export function getRemainingHiddenCount(word, revealedIndexSet) {
  const fillable = getFillableIndices(word);
  let hidden = 0;
  for (const idx of fillable) {
    if (!revealedIndexSet.has(idx)) hidden += 1;
  }
  return hidden;
}

export function canRevealLetterHint(word, revealedIndexSet) {
  const fillable = getFillableIndices(word);
  const minHidden = getMinHiddenChars(fillable.length);
  return getRemainingHiddenCount(word, revealedIndexSet) > minHidden;
}

export function pickNextHintIndex(word, candidateBlankIndices, revealedIndexSet) {
  if (!canRevealLetterHint(word, revealedIndexSet)) return -1;
  const unrevealed = candidateBlankIndices.filter((idx) => !revealedIndexSet.has(idx));
  if (unrevealed.length === 0) return -1;
  return unrevealed[0];
}

export function getAvailableHintsLeft(word, revealedIndexSet) {
  const fillable = getFillableIndices(word);
  const minHidden = getMinHiddenChars(fillable.length);
  return Math.max(0, getRemainingHiddenCount(word, revealedIndexSet) - minHidden);
}

export function buildHintMask(word, revealedIndexSet) {
  return Array.from(String(word || ''))
    .map((ch, idx) => {
      if (!isFillableChar(ch)) return ch === ' ' ? '  ' : ch;
      return revealedIndexSet.has(idx) ? ch : '_';
    })
    .join(' ');
}
