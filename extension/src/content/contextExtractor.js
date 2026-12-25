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

const HOST_SHADOW_ID = 'notewords-extension-shadow-host';

const NON_CONTENT_TAGS = new Set([
  'STYLE',
  'SCRIPT',
  'NOSCRIPT',
  'TEMPLATE',
  'SVG',
  'MATH',
  'HEAD',
  'TITLE',
  'META',
  'LINK',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'CANVAS',
  'AUDIO',
  'VIDEO',
  'TEXTAREA',
  'INPUT',
  'SELECT',
  'OPTION',
]);

const CSS_PROP_RE =
  /(?:^|[;{\s])(?:top|left|right|bottom|width|height|margin(?:-(?:top|right|bottom|left))?|padding(?:-(?:top|right|bottom|left))?|border(?:-(?:top|right|bottom|left|radius|color|width|style))?|display|position|z-index|background(?:-color)?|font(?:-(?:size|weight|family))?|color|opacity|transform|transition|overflow|flex|align-items|justify-content|line-height|box-shadow)\s*:/gi;

/**
 * Defensive guard to detect leaked inline CSS / JS code fragments
 * so they never pollute a saved word's `context`.
 */
export function isLikelyCssOrCodeJunk(raw) {
  const text = String(raw || '').trim();
  if (!text) return false;
  const semicolons = (text.match(/;/g) || []).length;
  const cssPropMatches = (text.match(CSS_PROP_RE) || []).length;
  if (cssPropMatches >= 2 && semicolons >= 2) return true;
  if (cssPropMatches >= 3) return true;
  const braces = (text.match(/[{}]/g) || []).length;
  if (braces >= 2 && semicolons >= 2) return true;
  return false;
}

function isInsideNonContentNode(el, boundary) {
  let curr = el;
  while (curr && curr !== boundary) {
    if (curr.nodeType === Node.ELEMENT_NODE) {
      if (curr.id === HOST_SHADOW_ID) return true;
      if (NON_CONTENT_TAGS.has(curr.tagName)) return true;
      if (curr.hidden === true) return true;
      if (curr.getAttribute && curr.getAttribute('aria-hidden') === 'true') {
        return true;
      }
    }
    curr = curr.parentElement;
  }
  return false;
}

/**
 * Single-pass TreeWalker that builds collapsed readable text inside `container`
 * while skipping `<style>`, `<script>`, `<noscript>`, `<template>`, `<svg>`, hidden nodes,
 * and computes the exact `selectionOffset` of `range` without layout reflow.
 */
function collectCleanContainerTextAndOffset(container, range) {
  if (!container) return { rawText: '', selectionOffset: -1 };

  const startNode = range?.startContainer || null;
  const startOff = Number(range?.startOffset) || 0;
  let selectionOffset = -1;
  let out = '';
  let lastWasSpace = true;

  const appendCleaned = (chunk, isBeforeCaret = false) => {
    const cleaned = String(chunk || '').replace(/[\u200B-\u200D\uFEFF]/g, '');
    for (let i = 0; i < cleaned.length; i += 1) {
      const ch = cleaned[i];
      if (/\s/.test(ch)) {
        if (!lastWasSpace) {
          out += ' ';
          lastWasSpace = true;
        }
      } else {
        out += ch;
        lastWasSpace = false;
      }
    }
    if (isBeforeCaret) {
      selectionOffset = out.length;
    }
  };

  try {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
        if (isInsideNonContentNode(node.parentElement, container)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    let node = walker.nextNode();
    while (node) {
      const val = node.nodeValue || '';
      if (startNode && node === startNode) {
        const clamped = Math.max(0, Math.min(startOff, val.length));
        appendCleaned(val.slice(0, clamped), true);
        appendCleaned(val.slice(clamped), false);
      } else {
        appendCleaned(val, false);
      }
      node = walker.nextNode();
    }
  } catch {
    return { rawText: '', selectionOffset: -1 };
  }

  // Handle element-boundary startContainer if not matched directly as a text node
  if (selectionOffset === -1 && range && startNode) {
    try {
      const preRange = document.createRange();
      preRange.selectNodeContents(container);
      preRange.setEnd(startNode, startOff);
      const frag = preRange.cloneContents();
      const nonContentEls = frag.querySelectorAll(
        Array.from(NON_CONTENT_TAGS).join(',') + `, [hidden], [aria-hidden="true"], #${HOST_SHADOW_ID}`
      );
      nonContentEls.forEach((el) => el.remove());
      selectionOffset = collapseWhitespace(frag.textContent || '').length;
    } catch {
      selectionOffset = -1;
    }
  }

  return {
    rawText: out.trim(),
    selectionOffset,
  };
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

export function extractContextFromRange(range, selectedWord) {
  if (!range) return selectedWord;

  let node = range.commonAncestorContainer;
  if (node.nodeType === Node.TEXT_NODE) {
    node = node.parentElement;
  }

  let blockEl = node;
  while (blockEl && blockEl !== document.body && !BLOCK_TAGS.has(blockEl.tagName)) {
    blockEl = blockEl.parentElement;
  }

  const container = blockEl || node;
  const { rawText, selectionOffset } = collectCleanContainerTextAndOffset(
    container,
    range
  );
  if (!rawText) return selectedWord;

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

  let result = '';
  if (matched) {
    if (matched.text.length <= MAX_CONTEXT_LENGTH) {
      result = matched.text;
    } else {
      const relOffset =
        selectionOffset >= matched.start
          ? selectionOffset - matched.start
          : Math.max(0, matched.text.toLowerCase().indexOf(selectedWord.toLowerCase()));
      result = sliceAroundOffset(matched.text, relOffset, selectedWord.length);
    }
  } else if (rawText.length <= MAX_CONTEXT_LENGTH) {
    result = rawText;
  } else {
    const fallbackOffset =
      selectionOffset >= 0
        ? selectionOffset
        : rawText.toLowerCase().indexOf(selectedWord.toLowerCase());
    result =
      fallbackOffset === -1
        ? rawText.slice(0, MAX_CONTEXT_LENGTH).trim() + '…'
        : sliceAroundOffset(rawText, fallbackOffset, selectedWord.length);
  }

  return isLikelyCssOrCodeJunk(result) ? selectedWord : result;
}

export function extractContext(selection, selectedWord) {
  if (!selection || selection.rangeCount === 0) return selectedWord;
  return extractContextFromRange(selection.getRangeAt(0), selectedWord);
}

const LEADING_TRIM_WORDS = new Set([
  'and',
  'or',
  'but',
  'yet',
  'so',
  'which',
  'that',
  'while',
  'although',
  'because',
]);

const TRAILING_TRIM_WORDS = new Set([
  'the',
  'a',
  'an',
  'and',
  'or',
  'but',
  'which',
  'that',
  'who',
  'whose',
  'to',
  'of',
  'in',
  'on',
  'for',
  'with',
  'by',
  'as',
  'at',
  'from',
]);

function escapeRegExpSimple(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripOuterPunctuation(str) {
  return String(str || '')
    .replace(/^[\s,;:.!?"'\u201C\u201D\u2018\u2019()[\]\u2014\u2013-]+/, '')
    .replace(/[\s,;:.!?"'\u201C\u201D\u2018\u2019()[\]\u2014\u2013-]+$/, '')
    .trim();
}

/**
 * Narrow a full sentence down to a concise local phrase (~3–7 words)
 * centered around `selectedWord`, splitting on clause punctuation first.
 */
export function extractPhraseAroundWord(
  rawSentence,
  rawWord,
  { wordsBefore = 2, wordsAfter = 3, maxWords = 7, maxChars = 72 } = {}
) {
  const sentence = collapseWhitespace(rawSentence);
  const word = cleanSelectedWord(rawWord);
  if (!word) return '';
  if (!sentence) return word;
  if (isLikelyCssOrCodeJunk(sentence)) return word;

  const wordLower = word.toLowerCase();
  const wordRe = new RegExp(`\\b${escapeRegExpSimple(word)}\\b`, 'i');

  // 1. Narrow to the local clause containing `selectedWord`
  const clauses = sentence
    .split(/[,;:()\u2014\u2013"[\]]+/)
    .map((c) => c.trim())
    .filter(Boolean);
  let targetClause =
    clauses.find((c) => wordRe.test(c)) ||
    clauses.find((c) => c.toLowerCase().includes(wordLower)) ||
    sentence;

  const tokens = targetClause.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return word;

  // 2. Locate the selected word (or multi-word phrase) inside `tokens`
  const wordTokens = word.split(/\s+/).filter(Boolean);
  let matchStart = -1;
  let matchEnd = -1;

  for (let i = 0; i <= tokens.length - wordTokens.length; i += 1) {
    let allMatch = true;
    for (let j = 0; j < wordTokens.length; j += 1) {
      const tokClean = stripOuterPunctuation(tokens[i + j]).toLowerCase();
      const targetClean = wordTokens[j].toLowerCase();
      if (tokClean !== targetClean && !tokClean.startsWith(targetClean)) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) {
      matchStart = i;
      matchEnd = i + wordTokens.length - 1;
      break;
    }
  }

  if (matchStart === -1) {
    // Fallback substring token match
    const idx = tokens.findIndex((t) => t.toLowerCase().includes(wordLower));
    if (idx === -1) {
      const clean = stripOuterPunctuation(targetClause);
      if (clean.length <= maxChars && clean.split(/\s+/).length <= maxWords) {
        return isLikelyCssOrCodeJunk(clean) ? word : clean;
      }
      return word;
    }
    matchStart = idx;
    matchEnd = idx;
  }

  // 3. Slice local window around matched word
  let start = Math.max(0, matchStart - Math.max(0, wordsBefore));
  let end = Math.min(tokens.length - 1, matchEnd + Math.max(0, wordsAfter));

  // Enforce maxWords cap, trimming from whichever side has more extra context
  while (end - start + 1 > maxWords) {
    const beforeExtra = matchStart - start;
    const afterExtra = end - matchEnd;
    if (afterExtra >= beforeExtra && end > matchEnd) {
      end -= 1;
    } else if (start < matchStart) {
      start += 1;
    } else {
      break;
    }
  }

  // 4. Trim awkward leading conjunctions (only tokens strictly before matchStart)
  while (start < matchStart) {
    const cleanedTok = stripOuterPunctuation(tokens[start]).toLowerCase();
    if (LEADING_TRIM_WORDS.has(cleanedTok)) {
      start += 1;
    } else {
      break;
    }
  }

  // 5. Trim dangling trailing glue words — keep a phrasal particle right next to target word!
  while (end > matchEnd + 1) {
    const cleanedTok = stripOuterPunctuation(tokens[end]).toLowerCase();
    if (TRAILING_TRIM_WORDS.has(cleanedTok)) {
      end -= 1;
    } else {
      break;
    }
  }
  if (end === matchEnd + 1) {
    const nextTok = stripOuterPunctuation(tokens[end]).toLowerCase();
    if (nextTok === 'the' || nextTok === 'a' || nextTok === 'an' || nextTok === 'and' || nextTok === 'or' || nextTok === 'but') {
      end -= 1;
    }
  }

  // 6. Enforce maxChars cap cleanly on token boundaries
  while (end > matchEnd && stripOuterPunctuation(tokens.slice(start, end + 1).join(' ')).length > maxChars) {
    end -= 1;
  }
  while (start < matchStart && stripOuterPunctuation(tokens.slice(start, end + 1).join(' ')).length > maxChars) {
    start += 1;
  }

  const phrase = stripOuterPunctuation(tokens.slice(start, end + 1).join(' '));
  if (!phrase || isLikelyCssOrCodeJunk(phrase)) return word;
  return phrase;
}

export function extractPhraseContextFromRange(range, selectedWord, options) {
  const sentence = extractContextFromRange(range, selectedWord);
  return extractPhraseAroundWord(sentence, selectedWord, options);
}

const BATTLE_INTERACTIVE_SELECTOR =
  'a, button, input, textarea, select, option, label, summary, video, audio, canvas, svg, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [contenteditable="true"], [contenteditable=""]';
const WORD_CHAR_RE = /[A-Za-z0-9'\u2019-]/;

function getCaretNodeAndOffset(clientX, clientY) {
  if (typeof document.caretPositionFromPoint === 'function') {
    try {
      const pos = document.caretPositionFromPoint(clientX, clientY);
      if (pos && pos.offsetNode) {
        return { node: pos.offsetNode, offset: pos.offset };
      }
    } catch {
      // Fall back to caretRangeFromPoint
    }
  }
  if (typeof document.caretRangeFromPoint === 'function') {
    try {
      const range = document.caretRangeFromPoint(clientX, clientY);
      if (range && range.startContainer) {
        return { node: range.startContainer, offset: range.startOffset };
      }
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Resolve the exact full English word located at viewport coordinates (clientX, clientY)
 * without requiring text selection. Returns `{ word, range, rect }` or `null`.
 */
export function getWordAtPoint(clientX, clientY) {
  const caret = getCaretNodeAndOffset(clientX, clientY);
  if (!caret || !caret.node || caret.node.nodeType !== Node.TEXT_NODE) {
    return null;
  }

  const parent = caret.node.parentElement;
  if (!parent) return null;
  if (isEditableTarget(parent)) return null;
  if (parent.id === HOST_SHADOW_ID || parent.closest?.(`#${HOST_SHADOW_ID}`)) {
    return null;
  }
  if (parent.closest?.(BATTLE_INTERACTIVE_SELECTOR)) {
    return null;
  }

  const text = caret.node.nodeValue || '';
  if (!text) return null;

  let idx = Math.max(0, Math.min(caret.offset, text.length - 1));
  if (!WORD_CHAR_RE.test(text[idx])) {
    if (idx > 0 && WORD_CHAR_RE.test(text[idx - 1])) {
      idx -= 1;
    } else {
      return null;
    }
  }

  let start = idx;
  let end = idx + 1;
  while (start > 0 && WORD_CHAR_RE.test(text[start - 1])) start -= 1;
  while (end < text.length && WORD_CHAR_RE.test(text[end])) end += 1;

  // Trim leading/trailing punctuation characters like apostrophes or hyphens
  while (start < end && /['\u2019-]/.test(text[start])) start += 1;
  while (end > start && /['\u2019-]/.test(text[end - 1])) end -= 1;

  if (end <= start) return null;
  const rawWord = text.slice(start, end);
  const word = cleanSelectedWord(rawWord);
  if (!word || word.length < 2 || word.length > 60 || !/[a-zA-Z]/.test(word)) {
    return null;
  }

  try {
    const wordRange = document.createRange();
    wordRange.setStart(caret.node, start);
    wordRange.setEnd(caret.node, end);
    const rects = wordRange.getClientRects();
    const pad = 5;
    let matchedRect = null;
    for (let i = 0; i < rects.length; i += 1) {
      const r = rects[i];
      if (
        clientX >= r.left - pad &&
        clientX <= r.right + pad &&
        clientY >= r.top - pad &&
        clientY <= r.bottom + pad
      ) {
        matchedRect = r;
        break;
      }
    }
    if (!matchedRect) {
      const fallbackRect = wordRange.getBoundingClientRect();
      if (
        fallbackRect.width === 0 ||
        fallbackRect.height === 0 ||
        clientX < fallbackRect.left - pad ||
        clientX > fallbackRect.right + pad ||
        clientY < fallbackRect.top - pad ||
        clientY > fallbackRect.bottom + pad
      ) {
        return null;
      }
      matchedRect = fallbackRect;
    }

    return {
      word,
      range: wordRange,
      rect: matchedRect,
    };
  } catch {
    return null;
  }
}
