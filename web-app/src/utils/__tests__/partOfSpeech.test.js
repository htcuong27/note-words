import { describe, expect, it } from 'vitest';
import {
  getPosInfo,
  normalizePartOfSpeech,
  parsePartOfSpeech,
} from '../partOfSpeech';

describe('partOfSpeech', () => {
  it('parses aliases, deduplicates, and caps at 4 tags', () => {
    expect(parsePartOfSpeech('Noun, verb; adjective / n')).toEqual([
      'n',
      'v',
      'adj',
    ]);
    expect(parsePartOfSpeech('n, v, adj, adv, prep')).toEqual([
      'n',
      'v',
      'adj',
      'adv',
    ]);
  });

  it('normalizes part of speech into canonical comma-separated list', () => {
    expect(normalizePartOfSpeech('Adverb | noun')).toBe('adv, n');
  });

  it('returns localized labels for vi and en', () => {
    expect(getPosInfo('noun', 'vi').abbr).toBe('n');
    expect(getPosInfo('noun', 'vi').label).toBe('Danh từ (Noun)');
    expect(getPosInfo('v', 'en').label).toBe('Verb');
  });
});
