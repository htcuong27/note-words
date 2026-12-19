export const MAX_WORD_LENGTH = 120;
export const MAX_CONTEXT_LENGTH = 360;

const BLOCK_TAGS = new Set([
  'P',
  'LI',
  'BLOCKQUOTE',
  'TD',
  'TH',
  'DIV',
  'ARTICLE',
  'SECTION',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'FIGCAPTION',
]);

let sentenceSegmenter = null;

function getSentenceSegmenter() {
  if (sentenceSegmenter !== null) return sentenceSegmenter;
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
      sentenceSegmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
      return sentenceSegmenter;
    }
  } catch {
    // Fallback to regex below
  }
  sentenceSegmenter = false;
  return false;
}

export function isEditableTarget(target) {
  if (!target || !(target instanceof Element)) return false;
  const tag = target.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || target.isContentEditable;
}

export function cleanSelectedWord(raw) {
  return String(raw || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[\u2018\u2019\u02BC\u2032\uFF07]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function collapseWhitespace(raw) {
  return String(raw || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Compute the selection's start offset in the collapsed textContent of `container`
 * without triggering synchronous layout reflow (`innerText`).
 */
function getSelectionOffsetInContainer(container, range) {
  if (!container || !range) return -1;
  try {
    const preRange = document.createRange();
    preRange.selectNodeContents(container);
    preRange.setEnd(range.startContainer, range.startOffset);
    const rawPrefix = preRange.toString();
    const cleanedPrefix = rawPrefix
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\s+/g, ' ')
      .trimStart();
    return cleanedPrefix.length;
  } catch {
    return -1;
  }
}

function segmentSentencesWithRanges(text) {
  const segmenter = getSentenceSegmenter();
  if (segmenter) {
    const segments = [];
    for (const seg of segmenter.segment(text)) {
      const trimmed = seg.segment.trim();
      if (!trimmed) continue;
      const leadSpaces = seg.segment.length - seg.segment.trimStart().length;
      const start = seg.index + leadSpaces;
      segments.push({
        text: trimmed,
        start,
        end: start + trimmed.length,
      });
    }
    if (segments.length > 0) return segments;
  }

  // Fallback regex avoiding common decimal/abbreviation splits where possible
  const segments = [];
  const regex = /[^.!?]+(?:[.!?]+(?=\s|$)|$)/g;
  let match;
  while ((match = regex.exec(text)) !== null) {
    const raw = match[0];
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const leadSpaces = raw.length - raw.trimStart().length;
    const start = match.index + leadSpaces;
    segments.push({
      text: trimmed,
      start,
      end: start + trimmed.length,
    });
  }
  return segments.length > 0
    ? segments
    : [{ text, start: 0, end: text.length }];
}

function sliceAroundOffset(text, offset, wordLen) {
  const safeOffset = Math.max(0, Math.min(offset, text.length));
  const half = Math.floor((MAX_CONTEXT_LENGTH - wordLen) / 2);
  const start = Math.max(0, safeOffset - half);
  const end = Math.min(text.length, safeOffset + wordLen + half);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return `${prefix}${text.slice(start, end).trim()}${suffix}`;
}

export function extractContext(selection, selectedWord) {
  if (!selection || selection.rangeCount === 0) return selectedWord;

  const range = selection.getRangeAt(0);
  let node = range.commonAncestorContainer;
  if (node.nodeType === Node.TEXT_NODE) {
    node = node.parentElement;
  }

  let blockEl = node;
  while (blockEl && blockEl !== document.body && !BLOCK_TAGS.has(blockEl.tagName)) {
    blockEl = blockEl.parentElement;
  }

  const container = blockEl || node;
  const rawText = collapseWhitespace(container ? container.textContent : '');
  if (!rawText) return selectedWord;

  const selectionOffset = getSelectionOffsetInContainer(container, range);
  const segments = segmentSentencesWithRanges(rawText);

  let matched = null;
  if (selectionOffset >= 0) {
    matched =
      segments.find(
        (seg) => selectionOffset >= seg.start && selectionOffset < seg.end
      ) ||
      segments.find(
        (seg) => selectionOffset >= seg.start - 2 && selectionOffset <= seg.end + 2
      );
  }

  if (!matched) {
    const lowerWord = selectedWord.toLowerCase();
    matched = segments.find((seg) => seg.text.toLowerCase().includes(lowerWord));
  }

  if (matched) {
    if (matched.text.length <= MAX_CONTEXT_LENGTH) {
      return matched.text;
    }
    const relOffset =
      selectionOffset >= matched.start
        ? selectionOffset - matched.start
        : Math.max(0, matched.text.toLowerCase().indexOf(selectedWord.toLowerCase()));
    return sliceAroundOffset(matched.text, relOffset, selectedWord.length);
  }

  if (rawText.length <= MAX_CONTEXT_LENGTH) {
    return rawText;
  }

  const fallbackOffset =
    selectionOffset >= 0
      ? selectionOffset
      : rawText.toLowerCase().indexOf(selectedWord.toLowerCase());
  if (fallbackOffset === -1) {
    return rawText.slice(0, MAX_CONTEXT_LENGTH).trim() + '…';
  }
  return sliceAroundOffset(rawText, fallbackOffset, selectedWord.length);
}
