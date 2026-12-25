import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_UNDO_DEPTH,
  createUndoState,
  pushHistory,
  stepUndo,
  stepRedo,
} from '../undoStack.js';
import {
  buildZeroCostPassage,
  computePassageWordRating,
  getMinHiddenChars,
  validateAiPassage,
} from '../clozePassage.js';
import { detectContextPhrase } from '../../../background/battleAnalyzer.js';
import {
  computeTranscriptRenderWindow,
  mergeTranscriptChunk,
} from '../transcriptStream.js';
import { extractPhraseAroundWord } from '../../../content/contextExtractor.js';
import {
  buildWordIndex,
  findMatchesInText,
  shouldSkipHighlightWord,
} from '../../../content/webHighlighter.js';

test('undoStack enforces MAX_UNDO_DEPTH of 3 and supports undo/redo cleanly', () => {
  assert.equal(MAX_UNDO_DEPTH, 3);

  let state = createUndoState();
  for (let i = 1; i <= 5; i += 1) {
    state = pushHistory(state, { id: i });
  }
  assert.equal(state.undoStack.length, 3);
  assert.deepEqual(
    state.undoStack.map((x) => x.id),
    [3, 4, 5]
  );
  assert.equal(state.redoStack.length, 0);

  const u1 = stepUndo(state);
  assert.deepEqual(u1.action, { id: 5 });
  const u2 = stepUndo(u1.nextState);
  assert.deepEqual(u2.action, { id: 4 });
  const u3 = stepUndo(u2.nextState);
  assert.deepEqual(u3.action, { id: 3 });
  const u4 = stepUndo(u3.nextState);
  assert.equal(u4.action, null);
  assert.equal(u3.nextState.redoStack.length, 3);

  const r1 = stepRedo(u3.nextState);
  assert.deepEqual(r1.action, { id: 3 });
  const r2 = stepRedo(r1.nextState);
  assert.deepEqual(r2.action, { id: 4 });

  // New push clears redoStack
  const afterPush = pushHistory(r2.nextState, { id: 99 });
  assert.equal(afterPush.redoStack.length, 0);
  assert.deepEqual(
    afterPush.undoStack.map((x) => x.id),
    [3, 4, 99]
  );
});

test('detectContextPhrase detects idioms, phrasal verbs, and rejects plain words', () => {
  const idiom = detectContextPhrase(
    'toll',
    'The crisis could take a heavy toll on local businesses.'
  );
  assert.ok(idiom);
  assert.equal(idiom.kind, 'idiom');
  assert.equal(idiom.phrase.toLowerCase(), 'take a heavy toll on');

  const phrasal = detectContextPhrase(
    'shore',
    'Central banks acted quickly to shore up investor confidence.'
  );
  assert.ok(phrasal);
  assert.equal(phrasal.kind, 'phrasal');
  assert.equal(phrasal.phrase.toLowerCase(), 'shore up');

  const sepPhrasal = detectContextPhrase(
    'figure',
    'We need to figure it out before Friday.'
  );
  assert.ok(sepPhrasal);
  assert.equal(sepPhrasal.kind, 'phrasal');
  assert.equal(sepPhrasal.phrase.toLowerCase(), 'figure it out');

  const reverseParticle = detectContextPhrase(
    'up',
    'They plan to shore up reserves.'
  );
  assert.ok(reverseParticle);
  assert.equal(reverseParticle.phrase.toLowerCase(), 'shore up');

  const none = detectContextPhrase(
    'resilient',
    'The economy proved remarkably resilient last quarter.'
  );
  assert.equal(none, null);
});

test('getMinHiddenChars enforces Leave-2-Hidden guard', () => {
  assert.equal(getMinHiddenChars(0), 0);
  assert.equal(getMinHiddenChars(1), 0);
  assert.equal(getMinHiddenChars(2), 1);
  assert.equal(getMinHiddenChars(3), 1);
  assert.equal(getMinHiddenChars(4), 2);
  assert.equal(getMinHiddenChars(8), 2);
});

test('buildZeroCostPassage masks inflected words and preserves timestamps', () => {
  const passage = buildZeroCostPassage([
    {
      id: 'w1',
      word: 'mitigate',
      meaning: 'giảm nhẹ',
      context: 'New rules mitigated the financial risk.',
      sourceType: 'video',
      timestampSec: 124,
    },
    {
      id: 'w2',
      word: 'resilient',
      meaning: 'bền bỉ',
      context: '',
    },
  ]);

  assert.equal(passage.source, 'zero-cost');
  assert.ok(passage.text.includes('{{0}}'));
  assert.ok(passage.text.includes('{{1}}'));
  assert.equal(passage.slots[0].surfaceForm, 'mitigated');
  assert.equal(passage.slots[0].timestampSec, 124);
  assert.equal(passage.slots[1].surfaceForm, 'resilient');
});

test('validateAiPassage validates placeholders and rejects missing/duplicate tokens', () => {
  const words = [
    { id: '1', word: 'bolster', meaning: 'củng cố' },
    { id: '2', word: 'resilient', meaning: 'bền bỉ' },
  ];

  const valid = validateAiPassage(
    {
      passage: 'Reforms {{0}} the economy and make it more {{1}}.',
      translation: 'Cải cách củng cố nền kinh tế và giúp nó bền bỉ hơn.',
      blanks: [
        { index: 0, word: 'bolster', surfaceForm: 'bolster', hint: 'tăng cường' },
        { index: 1, word: 'resilient', surfaceForm: 'resilient', hint: 'kiên cường' },
      ],
    },
    words
  );
  assert.equal(valid.valid, true);
  assert.equal(valid.passage.slots.length, 2);

  const missing = validateAiPassage({ passage: 'Only {{0}} is here.' }, words);
  assert.equal(missing.valid, false);
  assert.ok(missing.errors.length > 0);
});

test('computePassageWordRating maps attempts, hints, and gaveUp to SM-2 ratings', () => {
  assert.equal(computePassageWordRating({ gaveUp: true }), 1);
  assert.equal(computePassageWordRating({ wrongAttempts: 1, hintsUsed: 0 }), 3);
  assert.equal(computePassageWordRating({ wrongAttempts: 0, hintsUsed: 2 }), 3);
  assert.equal(computePassageWordRating({ wrongAttempts: 0, hintsUsed: 1 }), 4);
  assert.equal(computePassageWordRating({ wrongAttempts: 0, hintsUsed: 0 }), 5);
});

test('mergeTranscriptChunk deduplicates and sorts priority-first chunks chronologically', () => {
  const priority = [
    { id: 'c3', startSec: 100, endSec: 105, text: 'middle one' },
    { id: 'c4', startSec: 120, endSec: 125, text: 'middle two' },
  ];
  const later = [
    { id: 'c4', startSec: 120, endSec: 125, text: 'middle two' },
    { id: 'c5', startSec: 160, endSec: 165, text: 'later one' },
  ];
  const earlier = [
    { id: 'c1', startSec: 0, endSec: 5, text: 'start one' },
    { id: 'c2', startSec: 40, endSec: 45, text: 'start two' },
  ];

  const step1 = mergeTranscriptChunk(priority, later);
  const step2 = mergeTranscriptChunk(step1, earlier);
  assert.deepEqual(
    step2.map((c) => c.id),
    ['c1', 'c2', 'c3', 'c4', 'c5']
  );
});

test('computeTranscriptRenderWindow shows all for short lists and windows long videos', () => {
  const shortWin = computeTranscriptRenderWindow(40, 10);
  assert.deepEqual(shortWin, {
    startIdx: 0,
    endIdx: 40,
    hasEarlier: false,
    hasLater: false,
  });

  const longWin = computeTranscriptRenderWindow(500, 200, { before: 55, after: 75 });
  assert.equal(longWin.startIdx, 145);
  assert.equal(longWin.endIdx, 276);
  assert.equal(longWin.hasEarlier, true);
  assert.equal(longWin.hasLater, true);

  const expanded = computeTranscriptRenderWindow(500, 200, {
    before: 55,
    after: 75,
    extraBefore: 150,
    extraAfter: 250,
  });
  assert.equal(expanded.startIdx, 0);
  assert.equal(expanded.endIdx, 500);
  assert.equal(expanded.hasEarlier, false);
  assert.equal(expanded.hasLater, false);
});

test('extractPhraseAroundWord returns concise local phrases for Battle Mode articles', () => {
  const commaClause = extractPhraseAroundWord(
    'Although the global market remained volatile, central banks acted quickly to shore up investor confidence, and analysts welcomed the move.',
    'shore'
  );
  assert.equal(commaClause, 'quickly to shore up investor confidence');

  const idiomClause = extractPhraseAroundWord(
    'The prolonged downturn could take a heavy toll on local businesses across the region.',
    'toll'
  );
  assert.equal(idiomClause, 'a heavy toll on local businesses');

  const trimmedEdges = extractPhraseAroundWord(
    'Because the system was resilient, engineers kept it running.',
    'resilient'
  );
  assert.equal(trimmedEdges, 'system was resilient');

  const shortSentence = extractPhraseAroundWord(
    'Prices surged overnight.',
    'surged'
  );
  assert.equal(shortSentence, 'Prices surged overnight');

  const trailingArticle = extractPhraseAroundWord(
    'Analysts praised resilient growth across the sector.',
    'resilient'
  );
  assert.equal(trailingArticle, 'Analysts praised resilient growth across');
});

test('shouldSkipHighlightWord and buildWordIndex hide remembered and reviewed-today words', () => {
  const today = '2026-12-25';
  const remembered = { id: '1', word: 'resilient', nextReviewDate: '2026-12-28', lastReviewedAt: '2026-12-20T10:00:00Z' };
  const reviewedTodayLeech = { id: '2', word: 'ubiquitous', isLeech: true, nextReviewDate: '2026-12-25', lastReviewedAt: '2026-12-25T08:00:00' };
  const dismissed = { id: '3', word: 'bolster', nextReviewDate: '2026-12-25' };
  const activeDue = { id: '4', word: 'mitigate', nextReviewDate: '2026-12-25', lastReviewedAt: '2026-12-20T10:00:00Z' };

  assert.equal(shouldSkipHighlightWord(remembered, { todayStr: today }), true);
  assert.equal(shouldSkipHighlightWord(reviewedTodayLeech, { todayStr: today }), true);
  assert.equal(shouldSkipHighlightWord(dismissed, { todayStr: today, dismissedIds: new Set(['3']) }), true);
  assert.equal(shouldSkipHighlightWord(activeDue, { todayStr: today }), false);

  const indexAll = buildWordIndex(
    [remembered, reviewedTodayLeech, dismissed, activeDue],
    'all',
    new Set(['3']),
    new Set(),
    today
  );
  assert.equal(indexAll.singleMap.has('resilient'), false);
  assert.equal(indexAll.singleMap.has('ubiquitous'), false);
  assert.equal(indexAll.singleMap.has('bolster'), false);
  assert.equal(indexAll.singleMap.has('mitigate'), true);
});

test('findMatchesInText always prioritizes multi-word phrases over contained single words', () => {
  const today = '2026-12-25';
  const words = [
    { id: '1', word: 'shore', nextReviewDate: today },
    { id: '2', word: 'shore up', nextReviewDate: today },
    { id: '3', word: 'take', nextReviewDate: today },
    { id: '4', word: 'toll', nextReviewDate: today },
    { id: '5', word: 'take a toll on', nextReviewDate: today },
  ];

  const index = buildWordIndex(words, 'due_only', new Set(), new Set(), today);

  const m1 = findMatchesInText('They shored   up confidence near the shore.', index);
  assert.deepEqual(
    m1.map((m) => ({ text: m.text, word: m.entry.item.word })),
    [
      { text: 'shored   up', word: 'shore up' },
      { text: 'shore', word: 'shore' },
    ]
  );

  const m2 = findMatchesInText('The crisis took a toll on families and forced them to take action.', index);
  assert.deepEqual(
    m2.map((m) => ({ text: m.text, word: m.entry.item.word })),
    [
      { text: 'took a toll on', word: 'take a toll on' },
      { text: 'take', word: 'take' },
    ]
  );
});
