import { describe, expect, it } from 'vitest';
import {
  checkFillAnswer,
  checkFullWordAnswer,
  getBlankCount,
  getFillableIndices,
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
});
