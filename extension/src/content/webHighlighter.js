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

function isDueWord(item) {
  if (!item || !item.nextReviewDate) return true;
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const today = `${y}-${m}-${d}`;
  return String(item.nextReviewDate).slice(0, 10) <= today;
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

/**
 * Generates common English inflectional surface forms for a single base word
 * (plurals, 3rd-person singular, -ed, -ing) so reading highlights catch
 * natural inflections without requiring a heavy NLP stemmer.
 */
function expandWordForms(baseLower) {
  const forms = new Set([baseLower]);
  if (!baseLower || baseLower.length < MIN_WORD_LENGTH) return forms;
  // Multi-word phrases and hyphenated/apostrophe words stay exact to avoid noise
  if (/[\s'-]/.test(baseLower)) return forms;

  const len = baseLower.length;
  const last = baseLower[len - 1];
  const prev = baseLower[len - 2] || '';

  // Plural / 3rd-person singular
  if (
    last === 's' ||
    last === 'x' ||
    last === 'z' ||
    baseLower.endsWith('ch') ||
    baseLower.endsWith('sh')
  ) {
    forms.add(`${baseLower}es`);
  } else if (last === 'y' && !isVowel(prev)) {
    forms.add(`${baseLower.slice(0, -1)}ies`);
  } else if (last === 'o' && !isVowel(prev)) {
    forms.add(`${baseLower}s`);
    forms.add(`${baseLower}es`);
  } else {
    forms.add(`${baseLower}s`);
  }

  // Past tense / past participle (-ed)
  if (last === 'e') {
    forms.add(`${baseLower}d`);
  } else if (last === 'y' && !isVowel(prev)) {
    forms.add(`${baseLower.slice(0, -1)}ied`);
  } else if (shouldDoubleFinalConsonant(baseLower)) {
    forms.add(`${baseLower}${last}ed`);
  } else {
    forms.add(`${baseLower}ed`);
  }

  // Present participle / gerund (-ing)
  if (last === 'e' && !baseLower.endsWith('ee') && !baseLower.endsWith('ie') && len >= 4) {
    forms.add(`${baseLower.slice(0, -1)}ing`);
  } else if (baseLower.endsWith('ie') && len >= 4) {
    forms.add(`${baseLower.slice(0, -2)}ying`);
  } else if (shouldDoubleFinalConsonant(baseLower)) {
    forms.add(`${baseLower}${last}ing`);
  } else {
    forms.add(`${baseLower}ing`);
  }

  return forms;
}

function buildWordIndex(words, scope, dismissedIds, dismissedWords) {
  const exactMap = new Map();
  if (!Array.isArray(words)) return { map: exactMap, regex: null };

  const candidates = [];
  for (const item of words) {
    const raw = String(item?.word || '').trim();
    if (!raw || raw.length < MIN_WORD_LENGTH) continue;
    if (!/^[a-zA-Z][a-zA-Z\s'-]*$/.test(raw)) continue;

    const itemId = item?.id != null && item.id !== '' ? String(item.id) : '';
    const key = raw.toLowerCase();
    if (
      (itemId && dismissedIds?.has(itemId)) ||
      dismissedWords?.has(key)
    ) {
      continue;
    }

    const due = isDueWord(item);
    const leech = isLeechWord(item);
    if (scope === 'due_only' && !due && !leech) continue;

    if (exactMap.has(key)) continue;

    const kind = leech ? 'leech' : due ? 'due' : 'saved';
    const priority = leech ? 0 : due ? 1 : 2;
    const entry = { item, kind };
    exactMap.set(key, entry);
    candidates.push({ key, entry, priority });
  }

  if (candidates.length === 0) {
    return { map: exactMap, regex: null };
  }

  // Prioritize leech -> due -> saved and cap indexed base words for fast regex scans
  candidates.sort((a, b) => a.priority - b.priority || b.key.length - a.key.length);
  const selected = candidates.slice(0, MAX_INDEXED_WORDS);

  const map = new Map();
  // Register exact base words first so they win over inflections of another word
  for (const { key, entry } of selected) {
    map.set(key, entry);
  }
  for (const { key, entry } of selected) {
    const forms = expandWordForms(key);
    for (const form of forms) {
      if (!map.has(form)) {
        map.set(form, entry);
      }
    }
  }

  const keys = Array.from(map.keys()).sort((a, b) => b.length - a.length);
  const pattern = `\\b(${keys.map(escapeRegExp).join('|')})\\b`;
  let regex = null;
  try {
    regex = new RegExp(pattern, 'gi');
  } catch {
    return { map, regex: null };
  }
  return { map, regex };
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
    for (let i = 0; i < rangeEntries.length; i += 1) {
      const hit = rangeEntries[i];
      const rect = pointInRangeRect(hit.range, clientX, clientY);
      if (rect) {
        return { entry: hit.entry, rect };
      }
    }
    return null;
  }

  function applyCssHighlights(textNodes, wordMap, regex) {
    const dueRanges = [];
    const leechRanges = [];
    const savedRanges = [];
    const hits = [];

    for (let i = 0; i < textNodes.length; i += 1) {
      if (hits.length >= MAX_HIGHLIGHTS) break;
      const node = textNodes[i];
      const text = node.nodeValue || '';
      regex.lastIndex = 0;
      let match = regex.exec(text);
      while (match && hits.length < MAX_HIGHLIGHTS) {
        const matchedKey = match[1].toLowerCase();
        const entry = wordMap.get(matchedKey);
        if (entry) {
          try {
            const range = new Range();
            range.setStart(node, match.index);
            range.setEnd(node, match.index + match[1].length);
            if (entry.kind === 'leech') {
              leechRanges.push(range);
            } else if (entry.kind === 'due') {
              dueRanges.push(range);
            } else {
              savedRanges.push(range);
            }
            hits.push({ range, entry });
          } catch {
            // Skip invalid DOM ranges
          }
        }
        match = regex.exec(text);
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

  function applyFallbackMarks(textNodes, wordMap, regex) {
    let count = 0;
    const ops = [];

    for (let i = 0; i < textNodes.length; i += 1) {
      if (count >= MAX_HIGHLIGHTS) break;
      const node = textNodes[i];
      const text = node.nodeValue || '';
      regex.lastIndex = 0;
      const matches = [];
      let match = regex.exec(text);
      while (match && count + matches.length < MAX_HIGHLIGHTS) {
        const matchedKey = match[1].toLowerCase();
        const entry = wordMap.get(matchedKey);
        if (entry) {
          matches.push({
            start: match.index,
            end: match.index + match[1].length,
            text: match[1],
            entry,
          });
        }
        match = regex.exec(text);
      }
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

    const { map, regex } = buildWordIndex(words, scope, dismissedIds, dismissedWords);
    if (!regex || map.size === 0) return;

    const textNodes = collectSafeTextNodes(document.body);
    if (textNodes.length === 0) return;

    if (supportsCssHighlights()) {
      applyCssHighlights(textNodes, map, regex);
    } else {
      applyFallbackMarks(textNodes, map, regex);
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
