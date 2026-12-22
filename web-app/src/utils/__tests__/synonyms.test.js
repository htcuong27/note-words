import { describe, expect, it } from 'vitest';
import { buildSynonymClusters, findClusterForWord } from '../synonyms';

describe('synonyms', () => {
  it('clusters words linked by direct Datamuse synonyms', () => {
    const words = [
      { id: '1', word: 'rapid', meaning: 'nhanh', partOfSpeech: 'adj' },
      { id: '2', word: 'swift', meaning: 'lẹ', partOfSpeech: 'adj' },
      { id: '3', word: 'ancient', meaning: 'cổ đại', partOfSpeech: 'adj' },
    ];
    const synMap = new Map([
      ['rapid', { synonyms: ['swift', 'fast', 'quick'], related: [] }],
      ['swift', { synonyms: ['fast', 'speedy'], related: [] }],
      ['ancient', { synonyms: ['old', 'antique'], related: [] }],
    ]);

    const clusters = buildSynonymClusters(words, synMap);
    expect(clusters).toHaveLength(1);
    expect(clusters[0].wordIds).toEqual(expect.arrayContaining(['1', '2']));
    expect(clusters[0].wordIds).not.toContain('3');
    expect(clusters[0].suggestedWords).toContain('fast');

    const found = findClusterForWord('2', clusters);
    expect(found).not.toBeNull();
    expect(found.id).toBe(clusters[0].id);
    expect(findClusterForWord('3', clusters)).toBeNull();
  });

  it('clusters words sharing >= 2 bridge synonyms', () => {
    const words = [
      { id: 'a', word: 'brisk', meaning: 'sôi nổi', partOfSpeech: 'adj' },
      { id: 'b', word: 'lively', meaning: 'sinh động', partOfSpeech: 'adj' },
    ];
    const synMap = {
      brisk: { synonyms: ['energetic', 'vibrant', 'crisp'], related: [] },
      lively: { synonyms: ['energetic', 'vibrant', 'animated'], related: [] },
    };

    const clusters = buildSynonymClusters(words, synMap);
    expect(clusters).toHaveLength(1);
    expect(clusters[0].words.map((w) => w.word)).toEqual(['brisk', 'lively']);
  });

  it('clusters words by overlapping Vietnamese meaning with matching POS only', () => {
    const words = [
      { id: '1', word: 'resilient', meaning: 'kiên cường, bền bỉ', partOfSpeech: 'adj' },
      { id: '2', word: 'tenacious', meaning: 'bền bỉ, ngoan cường', partOfSpeech: 'adj' },
      { id: '3', word: 'perseverance', meaning: 'bền bỉ', partOfSpeech: 'noun' },
    ];

    const clusters = buildSynonymClusters(words, new Map());
    expect(clusters).toHaveLength(1);
    expect(clusters[0].wordIds).toEqual(expect.arrayContaining(['1', '2']));
    expect(clusters[0].wordIds).not.toContain('3');
    expect(clusters[0].sharedMeanings).toContain('bền bỉ');
    expect(clusters[0].partOfSpeech).toBe('adj');
  });

  it('softly splits oversized clusters (> 10 words)', () => {
    const words = Array.from({ length: 14 }, (_, i) => ({
      id: `w${i}`,
      word: `word${i}`,
      meaning: 'nhanh chóng',
      partOfSpeech: 'adj',
    }));
    const clusters = buildSynonymClusters(words, new Map());
    expect(clusters.length).toBeGreaterThanOrEqual(2);
    for (const c of clusters) {
      expect(c.words.length).toBeLessThanOrEqual(10);
      expect(c.words.length).toBeGreaterThanOrEqual(2);
    }
  });
});
