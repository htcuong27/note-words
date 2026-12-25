/**
 * Cooperative, Idle-Sliced, Immediately-Cancellable Article Scanner
 * (Manifest V3 Content Script module — zero external imports so dist/content.js stays self-contained)
 *
 * - Scans visible article paragraphs in <= 6ms requestIdleCallback slices.
 * - Immediately cancels on navigation/pagehide/pause via generation counter + cancelIdleCallback.
 * - Manages subtle CSS Custom Highlight (`notewords-battle-captured`) for words captured in session.
 * - Supports smooth scroll-to-term with bounding rect return for Shadow DOM pulse.
 */

const HOST_SHADOW_ID = 'notewords-extension-shadow-host';
const BATTLE_STYLE_ID = 'notewords-battle-captured-style';
const HL_BATTLE_CAPTURED = 'notewords-battle-captured';

const MAX_TEXT_NODES = 3000;
const MAX_PARAGRAPHS = 120;
const MAX_UNIQUE_TOKENS = 2500;
const SLICE_BUDGET_MS = 6;
const MIN_TOKEN_LEN = 3;

const SKIP_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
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
  'NAV',
  'HEADER',
  'FOOTER',
  'ASIDE',
  'CODE',
  'PRE',
  'INPUT',
  'TEXTAREA',
  'SELECT',
  'OPTION',
  'BUTTON',
]);

const BLOCK_TAGS = new Set([
  'P',
  'LI',
  'BLOCKQUOTE',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'FIGCAPTION',
  'TD',
  'TH',
  'DD',
  'DT',
]);

const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'that',
  'this',
  'with',
  'you',
  'not',
  'are',
  'from',
  'have',
  'was',
  'were',
  'been',
  'will',
  'would',
  'could',
  'should',
  'into',
  'than',
  'then',
  'them',
  'they',
  'their',
  'there',
  'what',
  'when',
  'where',
  'which',
  'while',
  'about',
  'also',
  'more',
  'some',
  'only',
  'very',
  'just',
  'but',
  'can',
  'has',
  'had',
  'its',
  'our',
  'out',
  'who',
  'all',
  'any',
  'may',
  'one',
  'two',
]);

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
      id: window.requestIdleCallback(fn, { timeout: 600 }),
    };
  }
  return {
    type: 'timeout',
    id: window.setTimeout(() => fn({ timeRemaining: () => SLICE_BUDGET_MS }), 40),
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

function ensureCapturedStyle() {
  if (document.getElementById(BATTLE_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = BATTLE_STYLE_ID;
  style.textContent = `
    ::highlight(${HL_BATTLE_CAPTURED}) {
      text-decoration: underline solid rgba(29, 78, 216, 0.55);
      text-decoration-thickness: 1.5px;
      text-underline-offset: 3px;
    }
  `;
  (document.head || document.documentElement).appendChild(style);
}

function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isSkippedElement(el) {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
  if (el.id === HOST_SHADOW_ID) return true;
  if (SKIP_TAGS.has(el.tagName)) return true;
  if (el.hidden === true) return true;
  if (el.isContentEditable) return true;
  if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return true;
  return false;
}

function extractCleanBlockText(blockEl) {
  if (!blockEl) return '';
  let out = '';
  let lastWasSpace = true;
  try {
    const walker = document.createTreeWalker(blockEl, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
        let p = node.parentElement;
        while (p && p !== blockEl) {
          if (isSkippedElement(p)) return NodeFilter.FILTER_REJECT;
          p = p.parentElement;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let node = walker.nextNode();
    while (node) {
      const cleaned = node.nodeValue.replace(/[\u200B-\u200D\uFEFF]/g, '');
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
      node = walker.nextNode();
    }
  } catch {
    return '';
  }
  return out.trim();
}

function findEnclosingBlock(node) {
  let el = node?.parentElement || null;
  while (el && el !== document.body) {
    if (BLOCK_TAGS.has(el.tagName)) return el;
    el = el.parentElement;
  }
  return node?.parentElement || document.body;
}

export function createArticleScanner({ onIndexReady }) {
  let scanGen = 0;
  let idleHandle = null;
  let aborted = false;
  let paragraphRefs = [];
  let lastScanUrl = '';

  // Map lowercase captured word -> Range (for subtle CSS Custom Highlight & Undo removal)
  const capturedRanges = new Map();

  function syncCapturedHighlight() {
    if (!supportsCssHighlights()) return;
    const validRanges = [];
    for (const [key, range] of capturedRanges.entries()) {
      try {
        if (
          range &&
          range.startContainer &&
          document.contains(range.startContainer)
        ) {
          validRanges.push(range);
        } else {
          capturedRanges.delete(key);
        }
      } catch {
        capturedRanges.delete(key);
      }
    }
    try {
      if (validRanges.length > 0) {
        ensureCapturedStyle();
        CSS.highlights.set(HL_BATTLE_CAPTURED, new Highlight(...validRanges));
      } else {
        CSS.highlights.delete(HL_BATTLE_CAPTURED);
      }
    } catch {
      // Ignore CSS highlight errors
    }
  }

  function markCapturedRange(word, range) {
    const key = String(word || '').trim().toLowerCase();
    if (!key || !range) return;
    try {
      capturedRanges.set(key, range.cloneRange());
      syncCapturedHighlight();
    } catch {
      // Ignore detached range errors
    }
  }

  function unmarkWord(word) {
    const key = String(word || '').trim().toLowerCase();
    if (!key) return;
    if (capturedRanges.delete(key)) {
      syncCapturedHighlight();
    }
  }

  function clearCapturedMarks() {
    capturedRanges.clear();
    if (supportsCssHighlights()) {
      try {
        CSS.highlights.delete(HL_BATTLE_CAPTURED);
      } catch {
        // Ignore
      }
    }
  }

  function cancel() {
    scanGen += 1;
    aborted = true;
    cancelIdle(idleHandle);
    idleHandle = null;
  }

  function start({ force = false } = {}) {
    const currentUrl = window.location.href;
    if (!force && lastScanUrl === currentUrl && paragraphRefs.length > 0 && !aborted) {
      return;
    }

    cancel();
    aborted = false;
    const myGen = scanGen;
    lastScanUrl = currentUrl;
    paragraphRefs = [];

    if (!document.body) return;

    const root =
      document.querySelector('article, main, [role="main"]') || document.body;

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || node.nodeValue.trim().length < MIN_TOKEN_LEN) {
          return NodeFilter.FILTER_REJECT;
        }
        let p = node.parentElement;
        while (p) {
          if (isSkippedElement(p)) return NodeFilter.FILTER_REJECT;
          p = p.parentElement;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    const tokens = Object.create(null);
    let tokenCount = 0;
    const paragraphs = [];
    const blockToIdx = new Map();
    let scannedNodes = 0;

    function processSlice(deadline) {
      if (aborted || myGen !== scanGen) return;

      const sliceStart = performance.now();
      let node = walker.nextNode();

      while (node && scannedNodes < MAX_TEXT_NODES) {
        scannedNodes += 1;
        const rawText = node.nodeValue || '';
        const blockEl = findEnclosingBlock(node);

        let pIdx = blockToIdx.get(blockEl);
        if (pIdx === undefined) {
          if (paragraphs.length < MAX_PARAGRAPHS) {
            const fullText = extractCleanBlockText(blockEl);
            if (fullText.length >= 20) {
              pIdx = paragraphs.length;
              blockToIdx.set(blockEl, pIdx);
              paragraphs.push(fullText.slice(0, 600));
              paragraphRefs.push(
                typeof WeakRef === 'function' ? new WeakRef(blockEl) : blockEl
              );
            } else {
              pIdx = -1;
            }
          } else {
            pIdx = -1;
          }
        }

        if (pIdx >= 0 && tokenCount < MAX_UNIQUE_TOKENS) {
          const matches = rawText.match(/[a-zA-Z]{3,}/g);
          if (matches) {
            for (let i = 0; i < matches.length; i += 1) {
              const lower = matches[i].toLowerCase();
              if (STOPWORDS.has(lower)) continue;
              if (tokens[lower] === undefined) {
                tokens[lower] = pIdx;
                tokenCount += 1;
                if (tokenCount >= MAX_UNIQUE_TOKENS) break;
              }
            }
          }
        }

        const elapsed = performance.now() - sliceStart;
        const remaining =
          deadline && typeof deadline.timeRemaining === 'function'
            ? deadline.timeRemaining()
            : SLICE_BUDGET_MS - elapsed;

        if (elapsed >= SLICE_BUDGET_MS || remaining < 1.5) {
          idleHandle = scheduleIdle(processSlice);
          return;
        }

        node = walker.nextNode();
      }

      idleHandle = null;
      if (aborted || myGen !== scanGen) return;

      if (typeof onIndexReady === 'function') {
        onIndexReady({
          url: currentUrl,
          title: String(document.title || '').slice(0, 140),
          scanId: `${Date.now()}-${myGen}`,
          tokens,
          paragraphs,
        });
      }
    }

    idleHandle = scheduleIdle(processSlice);
  }

  function findTermRectInElement(el, term) {
    if (!el || !term) return null;
    const regex = new RegExp(`\\b${escapeRegExp(term)}\\b`, 'i');
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      const m = regex.exec(node.nodeValue || '');
      if (m) {
        try {
          const range = document.createRange();
          range.setStart(node, m.index);
          range.setEnd(node, m.index + m[0].length);
          const rect = range.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) return rect;
        } catch {
          return null;
        }
      }
      node = walker.nextNode();
    }
    return el.getBoundingClientRect();
  }

  function scrollToTerm(paragraphIdx, term) {
    const ref = paragraphRefs[Number(paragraphIdx)];
    const el = ref ? (typeof ref.deref === 'function' ? ref.deref() : ref) : null;
    if (!el || !document.contains(el)) return null;

    try {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch {
      el.scrollIntoView();
    }
    return findTermRectInElement(el, term);
  }

  return {
    start,
    cancel,
    markCapturedRange,
    unmarkWord,
    clearCapturedMarks,
    scrollToTerm,
  };
}
