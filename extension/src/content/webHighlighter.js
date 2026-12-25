/**
 * Opt-in Passive Web Highlighter (Manifest V3 Content Script)
 *
 * - Runs via requestIdleCallback; skips NoteWords origins, editable nodes, code/pre/script/style,
 *   and caps scanned text nodes (5000) & highlights (60 per page).
 * - Prefers CSS Custom Highlight API (CSS.highlights) with zero host DOM mutation.
 * - Falls back to bounded <mark class="nw-hl"> elements when CSS.highlights is unavailable.
 * - Respects DISABLED_DOMAINS and PAUSED_UNTIL via the `isSuppressed` callback.
 */

const HOST_SHADOW_ID = 'notewords-extension-shadow-host';
const STYLE_ID = 'notewords-web-highlighter-style';
const HL_DUE = 'notewords-due';
const HL_LEECH = 'notewords-leech';
const HL_SAVED = 'notewords-saved';

const MAX_TEXT_NODES = 5000;
const MAX_HIGHLIGHTS = 60;
const MAX_INDEXED_WORDS = 600;
const MIN_WORD_LENGTH = 3;
const HOVER_DELAY_MS = 320;
const MUTATION_DEBOUNCE_MS = 600;

const SKIP_TAGS = new Set([
  'INPUT',
  'TEXTAREA',
  'SELECT',
  'OPTION',
  'BUTTON',
  'CODE',
  'PRE',
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'SVG',
  'MATH',
  'CANVAS',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'HEAD',
  'TITLE',
  'META',
  'LINK',
]);

const INTERACTIVE_SELECTOR =
  'a, button, input, select, textarea, summary, label, [role="button"], [role="link"]';

function isNoteWordsOrigin() {
  try {
    const { protocol, hostname } = window.location;
    if (protocol === 'https:') {
      return (
        hostname === 'note-word.pages.dev' ||
        hostname.endsWith('.note-word.pages.dev')
      );
    }
    if (protocol === 'http:') {
      return hostname === 'localhost' || hostname === '127.0.0.1';
    }
    return false;
  } catch {
    return false;
  }
}

function supportsCssHighlights() {
  return (
    typeof CSS !== 'undefined' &&
    Boolean(CSS.highlights) &&
    typeof Highlight !== 'undefined'
  );
}

function scheduleIdle(fn) {
  if (typeof window.requestIdleCallback === 'function') {
    return {
      type: 'idle',
      id: window.requestIdleCallback(fn, { timeout: 1500 }),
    };
  }
  return {
    type: 'timeout',
    id: window.setTimeout(fn, 180),
  };
}

function cancelIdle(handle) {
  if (!handle) return;
  if (handle.type === 'idle' && typeof window.cancelIdleCallback === 'function') {
    window.cancelIdleCallback(handle.id);
  } else {
    window.clearTimeout(handle.id);
  }
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isLeechWord(item) {
  if (!item) return false;
  if (item.isLeech === true) return true;
  const lapses = Number(item.totalLapses ?? item.lapses ?? 0);
  if (lapses >= 3) return true;
  const recent = Number(item.recentLapses14d ?? 0);
  if (recent >= 3) return true;
  return false;
}

export function getLocalTodayString(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function toLocalDateString(rawDateStr) {
  const s = String(rawDateStr || '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{4}-\d{2}-\d{2}[T\s]/.test(s)) {
    const parsed = new Date(s);
    if (!Number.isNaN(parsed.getTime())) {
      return getLocalTodayString(parsed);
    }
    return s.slice(0, 10);
  }
  return '';
}

export function isReviewedToday(item, todayStr = getLocalTodayString()) {
  if (!item || !item.lastReviewedAt) return false;
  return toLocalDateString(item.lastReviewedAt) === todayStr;
}

export function isAlreadyRemembered(item, todayStr = getLocalTodayString()) {
  if (!item || !item.nextReviewDate) return false;
  const nextDate = toLocalDateString(item.nextReviewDate);
  if (!nextDate) return false;
  return nextDate > todayStr;
}

export function shouldSkipHighlightWord(
  item,
  { todayStr = getLocalTodayString(), dismissedIds, dismissedWords } = {}
) {
  if (!item) return true;
  const id = item.id != null && item.id !== '' ? String(item.id).trim() : '';
  const wordKey = String(item.word || '').trim().toLowerCase();
  if (id && dismissedIds?.has(id)) return true;
  if (wordKey && dismissedWords?.has(wordKey)) return true;
  if (isReviewedToday(item, todayStr)) return true;
  if (isAlreadyRemembered(item, todayStr)) return true;
  return false;
}

function isDueWord(item, todayStr = getLocalTodayString()) {
  if (!item || !item.nextReviewDate) return true;
  const nextDate = toLocalDateString(item.nextReviewDate);
  if (!nextDate) return true;
  return nextDate <= todayStr;
}

function ensureHighlightStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    ::highlight(${HL_DUE}) {
      text-decoration: underline dotted #1d4ed8;
      text-decoration-thickness: 1.5px;
      text-underline-offset: 3px;
    }
    ::highlight(${HL_LEECH}) {
      text-decoration: underline dotted #e11d48;
      text-decoration-thickness: 1.5px;
      text-underline-offset: 3px;
      background-color: rgba(254, 226, 226, 0.35);
    }
    ::highlight(${HL_SAVED}) {
      text-decoration: underline dotted #78716c;
      text-decoration-thickness: 1px;
      text-underline-offset: 3px;
    }
    mark.nw-hl {
      background: transparent;
      color: inherit;
      padding: 0;
      border-radius: 2px;
      cursor: help;
    }
    mark.nw-hl-due {
      text-decoration: underline dotted #1d4ed8;
      text-decoration-thickness: 1.5px;
      text-underline-offset: 3px;
    }
    mark.nw-hl-leech {
      text-decoration: underline dotted #e11d48;
      text-decoration-thickness: 1.5px;
      text-underline-offset: 3px;
      background-color: rgba(254, 226, 226, 0.35);
    }
    mark.nw-hl-saved {
      text-decoration: underline dotted #78716c;
      text-decoration-thickness: 1px;
      text-underline-offset: 3px;
    }
  `;
  (document.head || document.documentElement).appendChild(style);
}

function removeHighlightStyles() {
  const el = document.getElementById(STYLE_ID);
  if (el && el.parentNode) {
    el.parentNode.removeChild(el);
  }
}

function isSkippedElement(el) {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
  if (el.id === HOST_SHADOW_ID) return true;
  if (SKIP_TAGS.has(el.tagName)) return true;
  if (el.isContentEditable) return true;
  if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return true;
  return false;
}

function collectSafeTextNodes(root) {
  const nodes = [];
  if (!root) return nodes;

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || node.nodeValue.trim().length < MIN_WORD_LENGTH) {
        return NodeFilter.FILTER_REJECT;
      }
      let parent = node.parentElement;
      while (parent) {
        if (isSkippedElement(parent)) {
          return NodeFilter.FILTER_REJECT;
        }
        parent = parent.parentElement;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  let scanned = 0;
  let current = walker.nextNode();
  while (current && scanned < MAX_TEXT_NODES) {
    nodes.push(current);
    scanned += 1;
    current = walker.nextNode();
  }
  return nodes;
}

const VOWELS = new Set(['a', 'e', 'i', 'o', 'u']);

function isVowel(ch) {
  return VOWELS.has(ch);
}

function shouldDoubleFinalConsonant(word) {
  const len = word.length;
  if (len < 3 || len > 7) return false;
  const last = word[len - 1];
  const prev = word[len - 2];
  const prev2 = word[len - 3];
  if (isVowel(last) || last === 'w' || last === 'x' || last === 'y') return false;
  if (!isVowel(prev)) return false;
  if (isVowel(prev2)) return false;
  return true;
}

const IRREGULAR_VERBS = {
  take: ['took', 'taken'],
  give: ['gave', 'given'],
  make: ['made'],
  come: ['came'],
  keep: ['kept'],
  bear: ['bore', 'borne'],
  bring: ['brought'],
  get: ['got', 'gotten'],
  fall: ['fell', 'fallen'],
  run: ['ran'],
  hold: ['held'],
  stand: ['stood'],
  break: ['broke', 'broken'],
  draw: ['drew', 'drawn'],
  find: ['found'],
  go: ['went', 'gone'],
  grow: ['grew', 'grown'],
  lay: ['laid'],
  lead: ['led'],
  leave: ['left'],
  pay: ['paid'],
  see: ['saw', 'seen'],
  send: ['sent'],
  show: ['showed', 'shown'],
  speak: ['spoke', 'spoken'],
  spend: ['spent'],
  strike: ['struck'],
  throw: ['threw', 'thrown'],
  wear: ['wore', 'worn'],
  win: ['won'],
  write: ['wrote', 'written'],
  put: ['putting'],
  set: ['setting'],
  cut: ['cutting'],
  shut: ['shutting'],
};

/**
 * Generates common English inflectional surface forms for a single base word
 * (plurals, 3rd-person singular, -ed, -ing, irregulars) and for multi-word
 * phrases (expanding the leading verb so "take a toll on" matches "took a toll on").
 */
export function expandWordForms(baseLower) {
  const normalized = String(baseLower || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const forms = new Set(normalized ? [normalized] : []);
  if (!normalized || normalized.length < MIN_WORD_LENGTH) return forms;

  // Multi-word phrase: expand leading verb token + keep rest intact
  if (normalized.includes(' ')) {
    const parts = normalized.split(' ').filter(Boolean);
    if (parts.length >= 2 && /^[a-z]+$/.test(parts[0])) {
      const rest = parts.slice(1).join(' ');
      const leadForms = expandWordForms(parts[0]);
      for (const lead of leadForms) {
        forms.add(`${lead} ${rest}`);
      }
    }
    return forms;
  }

  // Hyphenated/apostrophe words stay exact to avoid noise
  if (/['-]/.test(normalized)) return forms;

  const irreg = IRREGULAR_VERBS[normalized];
  if (irreg) {
    for (let i = 0; i < irreg.length; i += 1) {
      forms.add(irreg[i]);
    }
  }

  const len = normalized.length;
  const last = normalized[len - 1];
  const prev = normalized[len - 2] || '';

  // Plural / 3rd-person singular
  if (
    last === 's' ||
    last === 'x' ||
    last === 'z' ||
    normalized.endsWith('ch') ||
    normalized.endsWith('sh')
  ) {
    forms.add(`${normalized}es`);
  } else if (last === 'y' && !isVowel(prev)) {
    forms.add(`${normalized.slice(0, -1)}ies`);
  } else if (last === 'o' && !isVowel(prev)) {
    forms.add(`${normalized}s`);
    forms.add(`${normalized}es`);
  } else {
    forms.add(`${normalized}s`);
  }

  // Past tense / past participle (-ed)
  if (last === 'e') {
    forms.add(`${normalized}d`);
  } else if (last === 'y' && !isVowel(prev)) {
    forms.add(`${normalized.slice(0, -1)}ied`);
  } else if (shouldDoubleFinalConsonant(normalized)) {
    forms.add(`${normalized}${last}ed`);
  } else {
    forms.add(`${normalized}ed`);
  }

  // Present participle / gerund (-ing)
  if (last === 'e' && !normalized.endsWith('ee') && !normalized.endsWith('ie') && len >= 4) {
    forms.add(`${normalized.slice(0, -1)}ing`);
  } else if (normalized.endsWith('ie') && len >= 4) {
    forms.add(`${normalized.slice(0, -2)}ying`);
  } else if (shouldDoubleFinalConsonant(normalized)) {
    forms.add(`${normalized}${last}ing`);
  } else {
    forms.add(`${normalized}ing`);
  }

  return forms;
}

function buildRegexFromForms(formKeys, allowFlexSpaces = false) {
  if (!formKeys || formKeys.length === 0) return null;
  const sorted = [...formKeys].sort((a, b) => {
    if (allowFlexSpaces) {
      const aWords = a.split(' ').length;
      const bWords = b.split(' ').length;
      if (aWords !== bWords) return bWords - aWords;
    }
    return b.length - a.length;
  });
  const parts = sorted.map((k) => {
    const esc = escapeRegExp(k);
    return allowFlexSpaces ? esc.replace(/ +/g, '\\s+') : esc;
  });
  try {
    return new RegExp(`\\b(${parts.join('|')})\\b`, 'gi');
  } catch {
    return null;
  }
}

export function buildWordIndex(
  words,
  scope = 'due_only',
  dismissedIds = null,
  dismissedWords = null,
  todayStr = getLocalTodayString()
) {
  const phraseMap = new Map();
  const singleMap = new Map();
  if (!Array.isArray(words)) {
    return { phraseMap, phraseRegex: null, singleMap, singleRegex: null };
  }

  const seenExact = new Set();
  const candidates = [];

  for (const item of words) {
    const raw = String(item?.word || '').trim().replace(/\s+/g, ' ');
    if (!raw || raw.length < MIN_WORD_LENGTH) continue;
    if (!/^[a-zA-Z][a-zA-Z\s'-]*$/.test(raw)) continue;

    if (shouldSkipHighlightWord(item, { todayStr, dismissedIds, dismissedWords })) {
      continue;
    }

    const key = raw.toLowerCase();
    if (seenExact.has(key)) continue;

    const due = isDueWord(item, todayStr);
    const leech = isLeechWord(item);
    if (scope === 'due_only' && !due && !leech) continue;

    const isPhrase = key.includes(' ');
    const kind = leech ? 'leech' : due ? 'due' : 'saved';
    const priority = leech ? 0 : due ? 1 : 2;
    seenExact.add(key);
    candidates.push({ key, entry: { item, kind, isPhrase }, priority, isPhrase });
  }

  if (candidates.length === 0) {
    return { phraseMap, phraseRegex: null, singleMap, singleRegex: null };
  }

  // Always prioritize multi-word phrases FIRST, then leech -> due -> saved, then longer length
  candidates.sort((a, b) => {
    if (a.isPhrase !== b.isPhrase) return a.isPhrase ? -1 : 1;
    if (a.priority !== b.priority) return a.priority - b.priority;
    return b.key.length - a.key.length;
  });
  const selected = candidates.slice(0, MAX_INDEXED_WORDS);

  // Register exact forms first so they win over inflections
  for (const { key, entry, isPhrase } of selected) {
    if (isPhrase) phraseMap.set(key, entry);
    else singleMap.set(key, entry);
  }
  for (const { key, entry, isPhrase } of selected) {
    const targetMap = isPhrase ? phraseMap : singleMap;
    const forms = expandWordForms(key);
    for (const form of forms) {
      if (!targetMap.has(form)) {
        targetMap.set(form, entry);
      }
    }
  }

  return {
    phraseMap,
    phraseRegex: buildRegexFromForms(Array.from(phraseMap.keys()), true),
    singleMap,
    singleRegex: buildRegexFromForms(Array.from(singleMap.keys()), false),
  };
}

/**
 * Two-pass matcher:
 * - Pass 1: Match multi-word phrases (longest/most-words first).
 * - Pass 2: Match single words, skipping any span overlapping a matched phrase.
 */
export function findMatchesInText(text, index, limit = MAX_HIGHLIGHTS) {
  if (!text || !index || limit <= 0) return [];
  const results = [];
  const occupiedSpans = [];

  const overlapsOccupied = (start, end) => {
    for (let i = 0; i < occupiedSpans.length; i += 1) {
      const sp = occupiedSpans[i];
      if (start < sp.end && end > sp.start) return true;
    }
    return false;
  };

  if (index.phraseRegex && index.phraseMap?.size > 0) {
    index.phraseRegex.lastIndex = 0;
    let m = index.phraseRegex.exec(text);
    while (m && results.length < limit) {
      const start = m.index;
      const end = start + m[1].length;
      if (!overlapsOccupied(start, end)) {
        const key = m[1].toLowerCase().replace(/\s+/g, ' ');
        const entry = index.phraseMap.get(key);
        if (entry) {
          occupiedSpans.push({ start, end });
          results.push({ start, end, text: m[1], entry });
        }
      }
      m = index.phraseRegex.exec(text);
    }
  }

  if (index.singleRegex && index.singleMap?.size > 0 && results.length < limit) {
    index.singleRegex.lastIndex = 0;
    let m = index.singleRegex.exec(text);
    while (m && results.length < limit) {
      const start = m.index;
      const end = start + m[1].length;
      if (!overlapsOccupied(start, end)) {
        const key = m[1].toLowerCase();
        const entry = index.singleMap.get(key);
        if (entry) {
          occupiedSpans.push({ start, end });
          results.push({ start, end, text: m[1], entry });
        }
      }
      m = index.singleRegex.exec(text);
    }
  }

  results.sort((a, b) => a.start - b.start);
  return results;
}

function pointInRangeRect(range, clientX, clientY) {
  if (!range || typeof range.getClientRects !== 'function') return null;
  const rects = range.getClientRects();
  const pad = 2;
  for (let i = 0; i < rects.length; i += 1) {
    const r = rects[i];
    if (
      clientX >= r.left - pad &&
      clientX <= r.right + pad &&
      clientY >= r.top - pad &&
      clientY <= r.bottom + pad
    ) {
      return r;
    }
  }
  return null;
}

export function createWebHighlighter({
  isSuppressed,
  onSelectWord,
}) {
  if (isNoteWordsOrigin()) {
    return {
      updateConfig: () => {},
      updateWords: () => {},
      updateWord: () => {},
      removeWord: () => {},
      syncDismissedToday: () => {},
      refresh: () => {},
      clear: () => {},
      destroy: () => {},
    };
  }

  let enabled = false;
  let scope = 'due_only';
  let words = [];
  let idleHandle = null;
  let mutationTimer = null;
  let hoverTimer = null;
  let lastHoverKey = '';
  let destroyed = false;
  let isApplying = false;
  let observer = null;

  // CSS.highlights hit-test entries: { range, entry: { item, kind } }
  let rangeEntries = [];
  // Fallback <mark> elements
  let markElements = [];
  // Map wordId -> item for fallback delegation
  const wordById = new Map();
  // Words already studied/reviewed in this page session stay un-underlined
  // even after cache refreshes, in "all" scope, or for leech words.
  const dismissedIds = new Set();
  const dismissedWords = new Set();

  function isDismissedItem(item) {
    if (!item) return false;
    const id = item.id != null && item.id !== '' ? String(item.id) : '';
    if (id && dismissedIds.has(id)) return true;
    const wordKey = String(item.word || '').trim().toLowerCase();
    if (wordKey && dismissedWords.has(wordKey)) return true;
    return false;
  }

  function pruneActiveHighlights() {
    if (hoverTimer !== null) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
    lastHoverKey = '';

    if (rangeEntries.length > 0 && supportsCssHighlights()) {
      const nextHits = [];
      const dueRanges = [];
      const leechRanges = [];
      const savedRanges = [];

      for (let i = 0; i < rangeEntries.length; i += 1) {
        const hit = rangeEntries[i];
        if (isDismissedItem(hit.entry?.item)) continue;
        nextHits.push(hit);
        if (hit.entry.kind === 'leech') {
          leechRanges.push(hit.range);
        } else if (hit.entry.kind === 'due') {
          dueRanges.push(hit.range);
        } else {
          savedRanges.push(hit.range);
        }
      }

      rangeEntries = nextHits;
      try {
        if (dueRanges.length > 0) {
          CSS.highlights.set(HL_DUE, new Highlight(...dueRanges));
        } else {
          CSS.highlights.delete(HL_DUE);
        }
        if (leechRanges.length > 0) {
          CSS.highlights.set(HL_LEECH, new Highlight(...leechRanges));
        } else {
          CSS.highlights.delete(HL_LEECH);
        }
        if (savedRanges.length > 0) {
          CSS.highlights.set(HL_SAVED, new Highlight(...savedRanges));
        } else {
          CSS.highlights.delete(HL_SAVED);
        }
      } catch {
        // Ignore API errors
      }
    }

    if (markElements.length > 0) {
      isApplying = true;
      try {
        const remainingMarks = [];
        for (let i = 0; i < markElements.length; i += 1) {
          const mark = markElements[i];
          const id = mark?.dataset?.nwWordId || '';
          const entry = wordById.get(id);
          if (isDismissedItem(entry?.item)) {
            wordById.delete(id);
            if (mark && mark.parentNode) {
              const parent = mark.parentNode;
              const text = document.createTextNode(mark.textContent || '');
              parent.replaceChild(text, mark);
              if (typeof parent.normalize === 'function') {
                parent.normalize();
              }
            }
          } else {
            remainingMarks.push(mark);
          }
        }
        markElements = remainingMarks;
      } finally {
        isApplying = false;
      }
    }
  }

  function clearCssHighlights() {
    if (!supportsCssHighlights()) return;
    try {
      CSS.highlights.delete(HL_DUE);
      CSS.highlights.delete(HL_LEECH);
      CSS.highlights.delete(HL_SAVED);
    } catch {
      // Ignore API errors
    }
    rangeEntries = [];
  }

  function clearFallbackMarks() {
    isApplying = true;
    try {
      for (const mark of markElements) {
        if (!mark || !mark.parentNode) continue;
        const parent = mark.parentNode;
        const text = document.createTextNode(mark.textContent || '');
        parent.replaceChild(text, mark);
        if (typeof parent.normalize === 'function') {
          parent.normalize();
        }
      }
      markElements = [];
      wordById.clear();
    } finally {
      isApplying = false;
    }
  }

  function disconnectObserver() {
    if (mutationTimer !== null) {
      clearTimeout(mutationTimer);
      mutationTimer = null;
    }
    if (observer) {
      observer.disconnect();
      observer = null;
    }
  }

  function isRelevantAddedNode(node) {
    if (!node) return false;
    if (node.nodeType === Node.TEXT_NODE) {
      return Boolean(node.nodeValue && node.nodeValue.trim().length >= MIN_WORD_LENGTH);
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return false;
    if (node.id === HOST_SHADOW_ID || node.id === STYLE_ID) return false;
    if (node.classList && node.classList.contains('nw-hl')) return false;
    if (SKIP_TAGS.has(node.tagName)) return false;
    return Boolean(node.textContent && node.textContent.trim().length >= MIN_WORD_LENGTH);
  }

  function scheduleMutationRefresh() {
    if (destroyed || !enabled) return;
    if (typeof isSuppressed === 'function' && isSuppressed()) return;
    if (mutationTimer !== null) {
      clearTimeout(mutationTimer);
    }
    mutationTimer = setTimeout(() => {
      mutationTimer = null;
      refresh();
    }, MUTATION_DEBOUNCE_MS);
  }

  function syncObserver() {
    const shouldObserve =
      !destroyed &&
      enabled &&
      Boolean(document.body) &&
      !(typeof isSuppressed === 'function' && isSuppressed());

    if (!shouldObserve) {
      disconnectObserver();
      return;
    }

    if (observer || typeof MutationObserver === 'undefined') return;

    observer = new MutationObserver((mutations) => {
      if (isApplying || destroyed || !enabled) return;
      for (let i = 0; i < mutations.length; i += 1) {
        const m = mutations[i];
        const target = m.target;
        if (
          target &&
          target.nodeType === Node.ELEMENT_NODE &&
          (target.id === HOST_SHADOW_ID || target.closest?.(`#${HOST_SHADOW_ID}`))
        ) {
          continue;
        }
        if (m.addedNodes && m.addedNodes.length > 0) {
          for (let j = 0; j < m.addedNodes.length; j += 1) {
            if (isRelevantAddedNode(m.addedNodes[j])) {
              scheduleMutationRefresh();
              return;
            }
          }
        }
      }
    });

    try {
      observer.observe(document.body, { childList: true, subtree: true });
    } catch {
      observer = null;
    }
  }

  function clear() {
    cancelIdle(idleHandle);
    idleHandle = null;
    if (hoverTimer !== null) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
    lastHoverKey = '';
    clearCssHighlights();
    clearFallbackMarks();
  }

  function findHitEntry(clientX, clientY) {
    let best = null;
    for (let i = 0; i < rangeEntries.length; i += 1) {
      const hit = rangeEntries[i];
      const rect = pointInRangeRect(hit.range, clientX, clientY);
      if (!rect) continue;
      if (!best) {
        best = { entry: hit.entry, rect };
      } else {
        const hitLen = String(hit.entry?.item?.word || '').length;
        const bestLen = String(best.entry?.item?.word || '').length;
        if (Boolean(hit.entry?.isPhrase) && !best.entry?.isPhrase) {
          best = { entry: hit.entry, rect };
        } else if (Boolean(hit.entry?.isPhrase) === Boolean(best.entry?.isPhrase) && hitLen > bestLen) {
          best = { entry: hit.entry, rect };
        }
      }
    }
    return best;
  }

  function applyCssHighlights(textNodes, index) {
    const dueRanges = [];
    const leechRanges = [];
    const savedRanges = [];
    const hits = [];

    for (let i = 0; i < textNodes.length; i += 1) {
      const remaining = MAX_HIGHLIGHTS - hits.length;
      if (remaining <= 0) break;
      const node = textNodes[i];
      const text = node.nodeValue || '';
      const matches = findMatchesInText(text, index, remaining);
      for (let j = 0; j < matches.length; j += 1) {
        const m = matches[j];
        try {
          const range = new Range();
          range.setStart(node, m.start);
          range.setEnd(node, m.end);
          if (m.entry.kind === 'leech') {
            leechRanges.push(range);
          } else if (m.entry.kind === 'due') {
            dueRanges.push(range);
          } else {
            savedRanges.push(range);
          }
          hits.push({ range, entry: m.entry });
        } catch {
          // Skip invalid DOM ranges
        }
      }
    }

    if (hits.length === 0) return;

    ensureHighlightStyles();
    if (dueRanges.length > 0) {
      CSS.highlights.set(HL_DUE, new Highlight(...dueRanges));
    }
    if (leechRanges.length > 0) {
      CSS.highlights.set(HL_LEECH, new Highlight(...leechRanges));
    }
    if (savedRanges.length > 0) {
      CSS.highlights.set(HL_SAVED, new Highlight(...savedRanges));
    }
    rangeEntries = hits;
  }

  function applyFallbackMarks(textNodes, index) {
    let count = 0;
    const ops = [];

    for (let i = 0; i < textNodes.length; i += 1) {
      const remaining = MAX_HIGHLIGHTS - count;
      if (remaining <= 0) break;
      const node = textNodes[i];
      const text = node.nodeValue || '';
      const matches = findMatchesInText(text, index, remaining);
      if (matches.length > 0) {
        ops.push({ node, text, matches });
        count += matches.length;
      }
    }

    if (ops.length === 0) return;
    ensureHighlightStyles();

    isApplying = true;
    try {
      for (const op of ops) {
        const parent = op.node.parentNode;
        if (!parent) continue;
        const frag = document.createDocumentFragment();
        let cursor = 0;
        for (const m of op.matches) {
          if (m.start > cursor) {
            frag.appendChild(document.createTextNode(op.text.slice(cursor, m.start)));
          }
          const mark = document.createElement('mark');
          mark.className = `nw-hl nw-hl-${m.entry.kind}`;
          const id = String(m.entry.item.id || m.entry.item.word);
          mark.dataset.nwWordId = id;
          mark.dataset.nwKind = m.entry.kind;
          mark.textContent = m.text;
          wordById.set(id, m.entry);
          markElements.push(mark);
          frag.appendChild(mark);
          cursor = m.end;
        }
        if (cursor < op.text.length) {
          frag.appendChild(document.createTextNode(op.text.slice(cursor)));
        }
        parent.replaceChild(frag, op.node);
      }
    } finally {
      isApplying = false;
    }
  }

  function runScan() {
    if (destroyed) return;
    clear();
    if (!enabled || !document.body) return;
    if (typeof isSuppressed === 'function' && isSuppressed()) return;

    const index = buildWordIndex(words, scope, dismissedIds, dismissedWords);
    if (!index.phraseRegex && !index.singleRegex) return;

    const textNodes = collectSafeTextNodes(document.body);
    if (textNodes.length === 0) return;

    if (supportsCssHighlights()) {
      applyCssHighlights(textNodes, index);
    } else {
      applyFallbackMarks(textNodes, index);
    }
  }

  function refresh() {
    cancelIdle(idleHandle);
    idleHandle = null;
    if (!enabled || destroyed || (typeof isSuppressed === 'function' && isSuppressed())) {
      disconnectObserver();
      clear();
      return;
    }
    syncObserver();
    idleHandle = scheduleIdle(() => {
      idleHandle = null;
      runScan();
    });
  }

  function handlePointerMove(event) {
    if (!enabled || destroyed) return;
    if (typeof isSuppressed === 'function' && isSuppressed()) return;
    if (event.target && event.target.id === HOST_SHADOW_ID) return;

    // Fallback <mark> hover
    if (markElements.length > 0 && event.target instanceof Element) {
      const mark = event.target.closest('mark.nw-hl');
      if (mark) {
        const id = mark.dataset.nwWordId || '';
        const entry = wordById.get(id);
        if (entry && lastHoverKey !== id) {
          lastHoverKey = id;
          if (hoverTimer !== null) clearTimeout(hoverTimer);
          hoverTimer = setTimeout(() => {
            hoverTimer = null;
            if (typeof onSelectWord === 'function') {
              onSelectWord(entry.item, mark.getBoundingClientRect(), entry.kind);
            }
          }, HOVER_DELAY_MS);
        }
        return;
      }
    }

    if (rangeEntries.length === 0) return;

    // Avoid excessive rect checks while dragging/selecting
    if (event.buttons !== 0) return;

    const hit = findHitEntry(event.clientX, event.clientY);
    if (!hit) {
      lastHoverKey = '';
      if (hoverTimer !== null) {
        clearTimeout(hoverTimer);
        hoverTimer = null;
      }
      return;
    }

    const key = String(hit.entry.item.id || hit.entry.item.word);
    if (lastHoverKey === key) return;
    lastHoverKey = key;
    if (hoverTimer !== null) clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      hoverTimer = null;
      if (typeof onSelectWord === 'function') {
        onSelectWord(hit.entry.item, hit.rect, hit.entry.kind);
      }
    }, HOVER_DELAY_MS);
  }

  function handleClick(event) {
    if (!enabled || destroyed) return;
    if (typeof isSuppressed === 'function' && isSuppressed()) return;
    if (event.target && event.target.id === HOST_SHADOW_ID) return;

    // Don't hijack normal text selections
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;

    const targetEl = event.target instanceof Element ? event.target : null;
    const isInteractive = Boolean(targetEl && targetEl.closest(INTERACTIVE_SELECTOR));
    if (isInteractive && !event.altKey) return;

    if (markElements.length > 0 && targetEl) {
      const mark = targetEl.closest('mark.nw-hl');
      if (mark) {
        const entry = wordById.get(mark.dataset.nwWordId || '');
        if (entry && typeof onSelectWord === 'function') {
          if (event.altKey) {
            event.preventDefault();
            event.stopPropagation();
          }
          onSelectWord(entry.item, mark.getBoundingClientRect(), entry.kind);
        }
        return;
      }
    }

    if (rangeEntries.length === 0) return;
    const hit = findHitEntry(event.clientX, event.clientY);
    if (hit && typeof onSelectWord === 'function') {
      if (event.altKey) {
        event.preventDefault();
        event.stopPropagation();
      }
      onSelectWord(hit.entry.item, hit.rect, hit.entry.kind);
    }
  }

  function handleNavigation() {
    scheduleMutationRefresh();
  }

  document.addEventListener('mousemove', handlePointerMove, { passive: true });
  document.addEventListener('click', handleClick, { capture: false });
  window.addEventListener('popstate', handleNavigation, { passive: true });
  window.addEventListener('hashchange', handleNavigation, { passive: true });

  return {
    updateConfig(next = {}) {
      const nextEnabled = Boolean(next.enabled);
      const nextScope = next.scope === 'all' ? 'all' : 'due_only';
      const changed = nextEnabled !== enabled || nextScope !== scope;
      enabled = nextEnabled;
      scope = nextScope;
      if (!enabled) {
        disconnectObserver();
        clear();
        removeHighlightStyles();
      } else {
        syncObserver();
        if (changed) {
          refresh();
        }
      }
    },
    updateWords(nextWords) {
      words = Array.isArray(nextWords) ? nextWords : [];
      if (enabled) {
        refresh();
      }
    },
    updateWord(updatedItem) {
      if (!updatedItem || !updatedItem.id) return;
      let found = false;
      words = words.map((w) => {
        if (w.id === updatedItem.id) {
          found = true;
          return { ...w, ...updatedItem };
        }
        return w;
      });
      if (found && enabled) {
        refresh();
      }
    },
    removeWord(wordIdOrItem) {
      if (!wordIdOrItem) return;
      const isObj = typeof wordIdOrItem === 'object';
      const id = isObj
        ? wordIdOrItem.id != null && wordIdOrItem.id !== ''
          ? String(wordIdOrItem.id)
          : ''
        : String(wordIdOrItem).trim();
      const wordKey = isObj
        ? String(wordIdOrItem.word || '').trim().toLowerCase()
        : '';

      if (!id && !wordKey) return;
      if (id) dismissedIds.add(id);
      if (wordKey) dismissedWords.add(wordKey);

      words = words.filter((w) => !isDismissedItem(w));
      pruneActiveHighlights();
    },
    syncDismissedToday(entry) {
      if (!entry || typeof entry !== 'object') return;
      const todayStr = getLocalTodayString();
      if (entry.date !== todayStr) return;
      let added = false;
      if (Array.isArray(entry.ids)) {
        for (let i = 0; i < entry.ids.length; i += 1) {
          const id = String(entry.ids[i] || '').trim();
          if (id && !dismissedIds.has(id)) {
            dismissedIds.add(id);
            added = true;
          }
        }
      }
      if (Array.isArray(entry.words)) {
        for (let i = 0; i < entry.words.length; i += 1) {
          const w = String(entry.words[i] || '').trim().toLowerCase();
          if (w && !dismissedWords.has(w)) {
            dismissedWords.add(w);
            added = true;
          }
        }
      }
      if (added) {
        words = words.filter((w) => !isDismissedItem(w));
        pruneActiveHighlights();
      }
    },
    refresh,
    clear,
    destroy() {
      destroyed = true;
      disconnectObserver();
      clear();
      removeHighlightStyles();
      document.removeEventListener('mousemove', handlePointerMove);
      document.removeEventListener('click', handleClick);
      window.removeEventListener('popstate', handleNavigation);
      window.removeEventListener('hashchange', handleNavigation);
    },
  };
}
