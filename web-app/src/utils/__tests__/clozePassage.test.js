import { describe, expect, it } from 'vitest';
import { RATING } from '../sm2';
import {
  buildZeroCostPassage,
  computePassageWordRating,
  matchWordInflectionRegex,
  selectPassageWords,
  splitPassageSegmentsIntoParagraphs,
  validateAiPassage,
} from '../clozePassage';

describe('clozePassage', () => {
  it('matches common English inflections', () => {
    const mitigateRe = matchWordInflectionRegex('mitigate');
    expect('They mitigated the risk.'.match(mitigateRe)?.[0]).toBe('mitigated');
    expect('Mitigating factors matter.'.match(mitigateRe)?.[0]).toBe('Mitigating');

    const studyRe = matchWordInflectionRegex('study');
    expect('She studies every night.'.match(studyRe)?.[0]).toBe('studies');
    expect('He studied hard.'.match(studyRe)?.[0]).toBe('studied');

    const stopRe = matchWordInflectionRegex('stop');
    expect('The train stopped abruptly.'.match(stopRe)?.[0]).toBe('stopped');
    expect('No stopping now.'.match(stopRe)?.[0]).toBe('stopping');
  });

  it('prioritizes leech words in selectPassageWords', () => {
    const queue = [
      { id: '1', word: 'alpha' },
      { id: '2', word: 'beta' },
      { id: '3', word: 'gamma' },
      { id: '4', word: 'delta' },
    ];
    const picked = selectPassageWords(queue, {
      count: 2,
      prioritizeLeeches: true,
      leechIds: new Set(['3', '4']),
    });
    expect(picked.map((w) => w.id)).toEqual(['3', '4']);
  });

  it('builds a zero-cost passage with context masking and fallback template', () => {
    const words = [
      {
        id: '1',
        word: 'mitigate',
        meaning: 'giảm nhẹ',
        partOfSpeech: 'verb',
        context: 'Planting trees helps mitigating urban heat.',
      },
      {
        id: '2',
        word: 'resilient',
        meaning: 'kiên cường',
        partOfSpeech: 'adj',
        context: '',
      },
    ];

    const passage = buildZeroCostPassage(words);
    expect(passage.source).toBe('zero-cost');
    expect(passage.text).toContain('{{0}}');
    expect(passage.text).toContain('{{1}}');
    expect(passage.slots[0].surfaceForm).toBe('mitigating');
    expect(passage.slots[0].isFallbackTemplate).toBe(false);
    expect(passage.slots[1].isFallbackTemplate).toBe(true);
    expect(passage.missingContextCount).toBe(1);
    expect(passage.segments.some((s) => s.type === 'blank' && s.slotIndex === 0)).toBe(true);
    expect(passage.text).toContain('\n\n');

    const paragraphs = splitPassageSegmentsIntoParagraphs(passage.segments);
    expect(paragraphs.length).toBe(2);
    expect(paragraphs[0].some((s) => s.type === 'blank' && s.slotIndex === 0)).toBe(true);
    expect(paragraphs[1].some((s) => s.type === 'blank' && s.slotIndex === 1)).toBe(true);
  });

  it('splits single-block AI passages into separate sentence paragraphs', () => {
    const words = [
      { id: '1', word: 'resilient', meaning: 'kiên cường' },
      { id: '2', word: 'mitigate', meaning: 'giảm nhẹ' },
    ];
    const ok = validateAiPassage(
      'A {{0}} community recovers fast. Good policies {{1}} long-term damage.',
      words
    );
    expect(ok.valid).toBe(true);
    const paragraphs = splitPassageSegmentsIntoParagraphs(ok.passage.segments);
    expect(paragraphs.length).toBe(2);
  });

  it('validates AI-generated passage placeholders strictly', () => {
    const words = [
      { id: '1', word: 'resilient', meaning: 'kiên cường', partOfSpeech: 'adj' },
      { id: '2', word: 'mitigate', meaning: 'giảm nhẹ', partOfSpeech: 'verb' },
    ];

    const ok = validateAiPassage(
      {
        text: 'A {{0}} community can {{1}} sudden setbacks.',
        translation: 'Một cộng đồng kiên cường có thể giảm nhẹ những trở ngại bất ngờ.',
        slots: [
          { index: 0, surfaceForm: 'resilient', hint: 'describes strength' },
          { index: 1, surfaceForm: 'mitigate', hint: 'to reduce harm' },
        ],
      },
      words
    );
    expect(ok.valid).toBe(true);
    expect(ok.errors).toEqual([]);
    expect(ok.passage.source).toBe('ai');
    expect(ok.passage.translation).toContain('cộng đồng');

    const missing = validateAiPassage('Only {{0}} is used here.', words);
    expect(missing.valid).toBe(false);
    expect(missing.errors[0]).toContain('Missing placeholder {{1}}');

    const dup = validateAiPassage('{{0}} and {{0}} and {{1}}.', words);
    expect(dup.valid).toBe(false);
    expect(dup.errors[0]).toContain('Duplicate placeholder {{0}}');

    const oor = validateAiPassage('{{0}} and {{1}} and {{5}}.', words);
    expect(oor.valid).toBe(false);
    expect(oor.errors[0]).toContain('Out-of-range placeholder {{5}}');
  });

  it('computes SM-2 rating suggestion from passage performance', () => {
    expect(computePassageWordRating({ gaveUp: true, wrongAttempts: 0, hintsUsed: 0 })).toBe(
      RATING.AGAIN
    );
    expect(computePassageWordRating({ gaveUp: false, wrongAttempts: 1, hintsUsed: 0 })).toBe(
      RATING.HARD
    );
    expect(computePassageWordRating({ gaveUp: false, wrongAttempts: 0, hintsUsed: 2 })).toBe(
      RATING.HARD
    );
    expect(computePassageWordRating({ gaveUp: false, wrongAttempts: 0, hintsUsed: 1 })).toBe(
      RATING.GOOD
    );
    expect(computePassageWordRating({ gaveUp: false, wrongAttempts: 0, hintsUsed: 0 })).toBe(
      RATING.EASY
    );
  });
});
