import { describe, expect, it } from 'vitest';
import {
  MIN_HIDDEN_HINT_CHARS,
  STUDY_MODES,
  canRevealLetterHint,
  checkFillAnswer,
  checkFullWordAnswer,
  getBlankCount,
  getFillableIndices,
  getMinHiddenChars,
  getRemainingHiddenCount,
  pickNextHintIndex,
  pickRandomBlankIndices,
} from '../wordFill';

describe('wordFill', () => {
  it('identifies only alphanumeric fillable indices', () => {
    expect(getFillableIndices('give up!')).toEqual([0, 1, 2, 3, 5, 6]);
    expect(getFillableIndices('well-known')).toEqual([0, 1, 2, 3, 5, 6, 7, 8, 9]);
  });

  it('increases blank count progressively on wrong attempts', () => {
    const first = getBlankCount(10, 0);
    const second = getBlankCount(10, 1);
    const maxed = getBlankCount(10, 10);

    expect(first).toBe(4);
    expect(second).toBeGreaterThan(first);
    expect(maxed).toBe(10);
  });

  it('picks sorted valid blank indices', () => {
    const blanks = pickRandomBlankIndices('resilient', 0);
    expect(blanks.length).toBe(getBlankCount(9, 0));
    const sorted = [...blanks].sort((a, b) => a - b);
    expect(blanks).toEqual(sorted);
  });

  it('validates fill-in-the-blank answers case-insensitively', () => {
    const ok = checkFillAnswer('Apple', [0, 4], { 0: 'a', 4: 'E' });
    expect(ok).toEqual({ isCorrect: true, wrongIndices: [] });

    const fail = checkFillAnswer('Apple', [0, 4], { 0: 'a', 4: 'x' });
    expect(fail).toEqual({ isCorrect: false, wrongIndices: [4] });
  });

  it('validates full-word answers with whitespace normalization', () => {
    expect(checkFullWordAnswer('give up', '  GIVE   up ')).toEqual({
      isCorrect: true,
      normalizedInput: 'GIVE up',
      expected: 'give up',
    });
    expect(checkFullWordAnswer('give up', 'give in').isCorrect).toBe(false);
  });

  it('normalizes curly apostrophes to straight ASCII apostrophes', () => {
    expect(checkFullWordAnswer("don’t", "don't")).toEqual({
      isCorrect: true,
      normalizedInput: "don't",
      expected: "don't",
    });
    expect(checkFullWordAnswer("it‘s oneʼs turn", "it's one's turn").isCorrect).toBe(true);
  });

  it('exposes STUDY_MODES.PASSAGE', () => {
    expect(STUDY_MODES.PASSAGE).toBe('passage');
  });

  it('enforces the Leave-2-Hidden hint rule across word lengths', () => {
    expect(MIN_HIDDEN_HINT_CHARS).toBe(2);
    expect(getMinHiddenChars(9)).toBe(2); // resilient
    expect(getMinHiddenChars(4)).toBe(2); // fast
    expect(getMinHiddenChars(3)).toBe(1); // apt
    expect(getMinHiddenChars(2)).toBe(1); // go
    expect(getMinHiddenChars(1)).toBe(0); // a

    // "fast" (4 fillable chars) -> must keep 2 hidden
    expect(getRemainingHiddenCount('fast', new Set([0]))).toBe(3);
    expect(canRevealLetterHint('fast', new Set([0]))).toBe(true);
    expect(canRevealLetterHint('fast', new Set([0, 1]))).toBe(false);
    expect(pickNextHintIndex('fast', [0, 1, 2, 3], new Set([0, 1]))).toBe(-1);

    // "apt" (3 fillable chars) -> must keep 1 hidden
    expect(canRevealLetterHint('apt', new Set([0]))).toBe(true);
    expect(canRevealLetterHint('apt', new Set([0, 1]))).toBe(false);
    expect(pickNextHintIndex('apt', [0, 1, 2], new Set([0, 1]))).toBe(-1);

    // "give up" (6 fillable chars, space at 4) -> anchors index 0 then index 5
    expect(pickNextHintIndex('give up', [0, 1, 2, 3, 5, 6], new Set())).toBe(0);
    expect(pickNextHintIndex('give up', [0, 1, 2, 3, 5, 6], new Set([0]))).toBe(5);
    expect(pickNextHintIndex('give up', [0, 1, 2, 3, 5, 6], new Set([0, 5]))).toBe(1);
    expect(canRevealLetterHint('give up', new Set([0, 1, 2, 5]))).toBe(false);

    // "well-known" (9 fillable chars, hyphen at 4) -> anchors index 0 then index 5
    expect(pickNextHintIndex('well-known', [0, 1, 2, 3, 5, 6, 7, 8, 9], new Set())).toBe(0);
    expect(pickNextHintIndex('well-known', [0, 1, 2, 3, 5, 6, 7, 8, 9], new Set([0]))).toBe(5);
  });
});
