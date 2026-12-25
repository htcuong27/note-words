import { previewNextIntervals, RATING } from './sm2';

const HOST_ID = 'notewords-extension-shadow-host';
const MAX_VISIBLE_TOASTS = 3;
const SVG_NS = 'http://www.w3.org/2000/svg';

function prefersReducedMotion() {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

const SHADOW_STYLES = `
  :host {
    all: initial;
    font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }

  .nw-toolbar {
    position: fixed;
    display: none;
    align-items: center;
    gap: 4px;
    padding: 3px;
    border-radius: 9999px;
    background: rgba(250, 248, 244, 0.98);
    border: 1px solid #e5dfd5;
    box-shadow: 0 8px 20px -4px rgba(28, 25, 23, 0.22);
    pointer-events: auto;
    user-select: none;
  }

  .nw-toolbar.visible {
    display: inline-flex;
  }

  .nw-speak-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: 1px solid #e5dfd5;
    border-radius: 9999px;
    background: #ffffff;
    color: #1d4ed8;
    cursor: pointer;
    transition: transform 0.12s ease, background 0.12s ease, border-color 0.12s ease;
  }

  .nw-speak-btn:hover {
    background: #f3efe8;
    border-color: #d6cfc2;
    color: #1e40af;
    transform: translateY(-1px);
  }

  .nw-speak-btn:active {
    transform: scale(0.95);
  }

  .nw-speak-btn.speaking {
    background: #1d4ed8;
    border-color: #1e40af;
    color: #ffffff;
  }

  .nw-lookup-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: 1px solid #e5dfd5;
    border-radius: 9999px;
    background: #ffffff;
    color: #57534e;
    cursor: pointer;
    transition: transform 0.12s ease, background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
  }

  .nw-lookup-btn:hover {
    background: #f3efe8;
    border-color: #d6cfc2;
    color: #1d4ed8;
    transform: translateY(-1px);
  }

  .nw-lookup-btn:active {
    transform: scale(0.95);
  }

  .nw-lookup-btn.active {
    background: #eff6ff;
    border-color: #93c5fd;
    color: #1d4ed8;
  }

  .nw-popover {
    position: fixed;
    display: none;
    width: 268px;
    max-width: calc(100vw - 16px);
    padding: 10px 12px;
    border-radius: 14px;
    background: rgba(255, 255, 255, 0.99);
    border: 1px solid #e5dfd5;
    box-shadow: 0 14px 32px -8px rgba(28, 25, 23, 0.24);
    color: #1c1917;
    pointer-events: auto;
    font-size: 12px;
    line-height: 1.45;
  }

  .nw-popover.visible {
    display: block;
  }

  .nw-pop-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
  }

  .nw-pop-word {
    font-weight: 700;
    font-size: 14px;
    color: #1c1917;
    word-break: break-word;
  }

  .nw-pop-close {
    border: none;
    background: transparent;
    color: #78716c;
    cursor: pointer;
    padding: 2px 4px;
    border-radius: 6px;
    font-size: 14px;
    line-height: 1;
  }

  .nw-pop-close:hover {
    background: #f5f5f4;
    color: #1c1917;
  }

  .nw-pop-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin-top: 4px;
  }

  .nw-pop-ipa {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px;
    color: #57534e;
  }

  .nw-pop-pos {
    display: inline-flex;
    align-items: center;
    padding: 1px 6px;
    border-radius: 6px;
    background: #eff6ff;
    color: #1e40af;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 10px;
    font-weight: 600;
  }

  .nw-pop-meaning {
    margin-top: 6px;
    font-size: 12px;
    font-weight: 600;
    color: #1e40af;
    word-break: break-word;
  }

  .nw-pop-muted {
    margin-top: 6px;
    font-size: 11px;
    color: #78716c;
    font-style: italic;
  }

  .nw-pop-loading {
    display: flex;
    align-items: center;
    gap: 8px;
    color: #57534e;
    font-size: 12px;
    padding: 4px 0;
  }

  .nw-pop-spinner {
    width: 13px;
    height: 13px;
    border: 2px solid #e7e5e4;
    border-top-color: #1d4ed8;
    border-radius: 50%;
    animation: nw-spin 0.7s linear infinite;
    flex-shrink: 0;
  }

  .nw-speak-btn:focus-visible,
  .nw-lookup-btn:focus-visible,
  .nw-btn:focus-visible {
    outline: 2px solid #1d4ed8;
    outline-offset: 2px;
  }

  .nw-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 12px;
    border: 1px solid #1e40af;
    border-radius: 9999px;
    background: #1d4ed8;
    color: #ffffff;
    font-size: 12px;
    font-weight: 600;
    line-height: 1.2;
    cursor: pointer;
    transition: transform 0.12s ease, background 0.12s ease, opacity 0.12s ease;
    user-select: none;
  }

  .nw-btn:hover:not(:disabled) {
    background: #1e40af;
    transform: translateY(-1px);
  }

  .nw-btn:active:not(:disabled) {
    transform: scale(0.97);
  }

  .nw-btn:disabled {
    opacity: 0.88;
    cursor: wait;
  }

  .nw-spinner {
    width: 12px;
    height: 12px;
    border: 2px solid rgba(255, 255, 255, 0.35);
    border-top-color: #ffffff;
    border-radius: 50%;
    animation: nw-spin 0.7s linear infinite;
  }

  @keyframes nw-spin {
    to { transform: rotate(360deg); }
  }

  .nw-toast-stack {
    position: fixed;
    right: 20px;
    bottom: 20px;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 8px;
    pointer-events: none;
  }

  .nw-toast {
    max-width: 340px;
    padding: 10px 14px;
    border-radius: 12px;
    font-size: 13px;
    font-weight: 500;
    line-height: 1.4;
    color: #faf8f4;
    background: #1c1917;
    border: 1px solid #44403c;
    box-shadow: 0 12px 28px -6px rgba(28, 25, 23, 0.35);
    pointer-events: auto;
    word-break: break-word;
  }

  .nw-toast.success {
    background: #065f46;
    border-color: #059669;
  }

  .nw-toast.warning {
    background: #92400e;
    border-color: #d97706;
  }

  .nw-toast.error {
    background: #9f1239;
    border-color: #e11d48;
  }

  .nw-recall {
    position: fixed;
    display: none;
    width: 288px;
    max-width: calc(100vw - 16px);
    padding: 12px;
    border-radius: 14px;
    background: rgba(255, 255, 255, 0.99);
    border: 1px solid #e5dfd5;
    box-shadow: 0 16px 36px -8px rgba(28, 25, 23, 0.28);
    color: #1c1917;
    pointer-events: auto;
    font-size: 12px;
    line-height: 1.45;
  }

  .nw-recall.visible {
    display: block;
  }

  .nw-recall-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .nw-recall-title-wrap {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .nw-recall-badge {
    display: inline-flex;
    align-items: center;
    padding: 1px 6px;
    border-radius: 9999px;
    font-size: 10px;
    font-weight: 700;
    flex-shrink: 0;
  }

  .nw-recall-badge.due {
    background: #dbeafe;
    color: #1e40af;
  }

  .nw-recall-badge.leech {
    background: #ffe4e6;
    color: #9f1239;
  }

  .nw-recall-badge.saved {
    background: #f5f5f4;
    color: #57534e;
  }

  .nw-recall-actions {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }

  .nw-recall-prompt {
    margin-top: 8px;
    padding: 8px 10px;
    border-radius: 10px;
    background: #faf8f4;
    border: 1px dashed #d6cfc2;
    color: #57534e;
    font-size: 12px;
    text-align: center;
  }

  .nw-recall-reveal-btn {
    margin-top: 8px;
    width: 100%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 7px 12px;
    border: 1px solid #1e40af;
    border-radius: 10px;
    background: #1d4ed8;
    color: #ffffff;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.12s ease;
  }

  .nw-recall-reveal-btn:hover {
    background: #1e40af;
  }

  .nw-recall-context {
    margin-top: 6px;
    font-size: 11px;
    color: #57534e;
    line-height: 1.4;
    font-style: italic;
  }

  .nw-recall-rate-grid {
    margin-top: 10px;
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 5px;
  }

  .nw-recall-rate-btn {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1px;
    padding: 6px 4px;
    border-radius: 9px;
    border: 1px solid #e5dfd5;
    background: #faf8f4;
    color: #1c1917;
    cursor: pointer;
    font-size: 11px;
    font-weight: 700;
    transition: background 0.12s ease, border-color 0.12s ease;
  }

  .nw-recall-rate-btn span.nw-interval {
    font-size: 9px;
    font-weight: 500;
    color: #78716c;
  }

  .nw-recall-rate-btn.again:hover {
    background: #ffe4e6;
    border-color: #fda4af;
    color: #9f1239;
  }

  .nw-recall-rate-btn.hard:hover {
    background: #fef3c7;
    border-color: #fcd34d;
    color: #92400e;
  }

  .nw-recall-rate-btn.good:hover {
    background: #dbeafe;
    border-color: #93c5fd;
    color: #1e40af;
  }

  .nw-recall-rate-btn.easy:hover {
    background: #d1fae5;
    border-color: #6ee7b7;
    color: #065f46;
  }

  .nw-battle-chip {
    position: fixed;
    display: none;
    align-items: center;
    gap: 5px;
    height: 26px;
    padding: 0 9px 0 7px;
    border-radius: 9999px;
    background: rgba(29, 78, 216, 0.96);
    border: 1px solid rgba(30, 64, 175, 0.98);
    color: #ffffff;
    font-size: 11px;
    font-weight: 600;
    line-height: 1;
    cursor: pointer;
    box-shadow: 0 6px 16px -4px rgba(29, 78, 216, 0.55);
    pointer-events: auto;
    user-select: none;
    white-space: nowrap;
    max-width: 180px;
    overflow: hidden;
    text-overflow: ellipsis;
    transition: transform 0.12s ease, background 0.12s ease;
  }

  .nw-battle-chip.visible {
    display: inline-flex;
  }

  .nw-battle-chip:hover {
    background: #1e40af;
    transform: translateY(-1px) scale(1.03);
  }

  .nw-battle-chip:active {
    transform: scale(0.95);
  }

  .nw-battle-chip-label {
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 132px;
  }

  .nw-battle-fly-pill {
    position: fixed;
    top: 0;
    left: 0;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 10px;
    border-radius: 9999px;
    background: #1d4ed8;
    border: 1px solid #1e40af;
    color: #ffffff;
    font-size: 11px;
    font-weight: 700;
    line-height: 1.2;
    box-shadow: 0 10px 24px -4px rgba(29, 78, 216, 0.5);
    pointer-events: none;
    will-change: transform, opacity;
    white-space: nowrap;
  }

  .nw-battle-pulse-ring {
    position: fixed;
    pointer-events: none;
    border-radius: 5px;
    border: 2px solid rgba(29, 78, 216, 0.85);
    background: rgba(59, 130, 246, 0.18);
    box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.25);
    will-change: transform, opacity;
  }

  @media (prefers-reduced-motion: reduce) {
    .nw-speak-btn,
    .nw-btn,
    .nw-recall-reveal-btn,
    .nw-recall-rate-btn,
    .nw-battle-chip {
      transition: none;
    }
  }
`;

function createSpeakerSvg() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const polygon = document.createElementNS(SVG_NS, 'polygon');
  polygon.setAttribute('points', '11 5 6 9 2 9 2 15 6 15 11 19 11 5');
  svg.appendChild(polygon);

  const path1 = document.createElementNS(SVG_NS, 'path');
  path1.setAttribute('d', 'M15.54 8.46a5 5 0 0 1 0 7.07');
  svg.appendChild(path1);

  const path2 = document.createElementNS(SVG_NS, 'path');
  path2.setAttribute('d', 'M19.07 4.93a10 10 0 0 1 0 14.14');
  svg.appendChild(path2);

  return svg;
}

function createSearchSvg() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '13');
  svg.setAttribute('height', '13');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const circle = document.createElementNS(SVG_NS, 'circle');
  circle.setAttribute('cx', '11');
  circle.setAttribute('cy', '11');
  circle.setAttribute('r', '7');
  svg.appendChild(circle);

  const line = document.createElementNS(SVG_NS, 'line');
  line.setAttribute('x1', '21');
  line.setAttribute('y1', '21');
  line.setAttribute('x2', '16.65');
  line.setAttribute('y2', '16.65');
  svg.appendChild(line);

  return svg;
}

function createZapSvg() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '12');
  svg.setAttribute('height', '12');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('stroke', 'none');
  svg.setAttribute('aria-hidden', 'true');

  const poly = document.createElementNS(SVG_NS, 'polygon');
  poly.setAttribute('points', '13 2 3 14 12 14 11 22 21 10 12 10 13 2');
  svg.appendChild(poly);
  return svg;
}

export function createShadowUi({
  getCopy,
  isSpeechSupported,
  onSpeak,
  onLookup,
  onSave,
  onBattleCapture,
}) {
  let shadowRoot = null;
  let hostEl = null;
  let toolbarEl = null;
  let speakBtn = null;
  let lookupBtn = null;
  let floatBtn = null;
  let popoverEl = null;
  let recallEl = null;
  let battleChipEl = null;
  let battleChipLabelEl = null;
  let battleChipVisible = false;
  let battleChipTween = null;
  let toastStackEl = null;
  let toolbarTween = null;
  let toolbarVisible = false;
  let recallVisible = false;
  let lastAnchorRect = null;
  const activeToasts = [];

  function ensureMounted() {
    if (shadowRoot && document.contains(hostEl)) return;

    hostEl = document.createElement('div');
    hostEl.id = HOST_ID;
    hostEl.style.all = 'initial';
    hostEl.style.position = 'fixed';
    hostEl.style.top = '0';
    hostEl.style.left = '0';
    hostEl.style.zIndex = '2147483647';
    hostEl.style.pointerEvents = 'none';

    shadowRoot = hostEl.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = SHADOW_STYLES;

    const copy = getCopy();

    toolbarEl = document.createElement('div');
    toolbarEl.className = 'nw-toolbar';

    speakBtn = document.createElement('button');
    speakBtn.type = 'button';
    speakBtn.className = 'nw-speak-btn';
    speakBtn.title = copy.speakTitle;
    speakBtn.setAttribute('aria-label', copy.speakTitle);
    speakBtn.appendChild(createSpeakerSvg());

    speakBtn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    speakBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      speakBtn.classList.add('speaking');
      setTimeout(() => speakBtn?.classList.remove('speaking'), 700);
      onSpeak();
    });

    lookupBtn = document.createElement('button');
    lookupBtn.type = 'button';
    lookupBtn.className = 'nw-lookup-btn';
    lookupBtn.title = copy.lookupTitle;
    lookupBtn.setAttribute('aria-label', copy.lookupTitle);
    lookupBtn.appendChild(createSearchSvg());

    lookupBtn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    lookupBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (typeof onLookup === 'function') {
        onLookup();
      }
    });

    floatBtn = document.createElement('button');
    floatBtn.type = 'button';
    floatBtn.className = 'nw-btn';
    floatBtn.textContent = copy.saveBtn;

    floatBtn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    floatBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      onSave();
    });

    popoverEl = document.createElement('div');
    popoverEl.className = 'nw-popover';
    popoverEl.setAttribute('role', 'dialog');
    popoverEl.addEventListener('mousedown', (e) => {
      e.stopPropagation();
    });

    recallEl = document.createElement('div');
    recallEl.className = 'nw-recall';
    recallEl.setAttribute('role', 'dialog');
    recallEl.addEventListener('mousedown', (e) => {
      e.stopPropagation();
    });

    battleChipEl = document.createElement('button');
    battleChipEl.type = 'button';
    battleChipEl.className = 'nw-battle-chip';
    battleChipEl.appendChild(createZapSvg());
    battleChipLabelEl = document.createElement('span');
    battleChipLabelEl.className = 'nw-battle-chip-label';
    battleChipEl.appendChild(battleChipLabelEl);
    battleChipEl.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    battleChipEl.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (typeof onBattleCapture === 'function') {
        onBattleCapture();
      }
    });

    toastStackEl = document.createElement('div');
    toastStackEl.className = 'nw-toast-stack';

    if (isSpeechSupported()) {
      toolbarEl.appendChild(speakBtn);
    }
    toolbarEl.appendChild(lookupBtn);
    toolbarEl.appendChild(floatBtn);

    shadowRoot.appendChild(style);
    shadowRoot.appendChild(toolbarEl);
    shadowRoot.appendChild(popoverEl);
    shadowRoot.appendChild(recallEl);
    shadowRoot.appendChild(battleChipEl);
    shadowRoot.appendChild(toastStackEl);

    (document.documentElement || document.body).appendChild(hostEl);
  }

  function isHostEvent(target) {
    return Boolean(hostEl && (target === hostEl || hostEl.contains(target)));
  }

  function updateLabels(isSaving) {
    const copy = getCopy();
    if (floatBtn && !isSaving) {
      floatBtn.textContent = copy.saveBtn;
    }
    if (speakBtn) {
      speakBtn.title = copy.speakTitle;
      speakBtn.setAttribute('aria-label', copy.speakTitle);
    }
    if (lookupBtn) {
      lookupBtn.title = copy.lookupTitle;
      lookupBtn.setAttribute('aria-label', copy.lookupTitle);
    }
  }

  function positionPopover() {
    if (!popoverEl || !toolbarEl) return;
    const tbRect = toolbarEl.getBoundingClientRect();
    const anchor = tbRect.width > 0 ? tbRect : lastAnchorRect;
    if (!anchor) return;
    const margin = 8;
    const popWidth = 268;
    const popHeight = popoverEl.offsetHeight || 110;

    let top = anchor.bottom + margin;
    if (top + popHeight > window.innerHeight - margin) {
      top = Math.max(margin, anchor.top - popHeight - margin);
    }
    let left = anchor.left + anchor.width / 2 - popWidth / 2;
    left = Math.max(margin, Math.min(left, window.innerWidth - popWidth - margin));

    popoverEl.style.top = `${Math.round(top)}px`;
    popoverEl.style.left = `${Math.round(left)}px`;
  }

  function hidePopover() {
    if (popoverEl) {
      popoverEl.classList.remove('visible');
      popoverEl.textContent = '';
    }
    if (lookupBtn) {
      lookupBtn.classList.remove('active');
    }
  }

  function showLookupLoading(word) {
    ensureMounted();
    const copy = getCopy();
    popoverEl.textContent = '';

    const head = document.createElement('div');
    head.className = 'nw-pop-head';
    const title = document.createElement('div');
    title.className = 'nw-pop-word';
    title.textContent = String(word || '');
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'nw-pop-close';
    closeBtn.setAttribute('aria-label', copy.lookupClose);
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hidePopover();
    });
    head.appendChild(title);
    head.appendChild(closeBtn);

    const row = document.createElement('div');
    row.className = 'nw-pop-loading';
    const spinner = document.createElement('span');
    spinner.className = 'nw-pop-spinner';
    const txt = document.createElement('span');
    txt.textContent = copy.lookupLoading;
    row.appendChild(spinner);
    row.appendChild(txt);

    popoverEl.appendChild(head);
    popoverEl.appendChild(row);
    popoverEl.classList.add('visible');
    if (lookupBtn) lookupBtn.classList.add('active');
    positionPopover();
  }

  function showLookupResult(data) {
    if (!popoverEl || !popoverEl.classList.contains('visible')) return;
    const copy = getCopy();
    popoverEl.textContent = '';

    const head = document.createElement('div');
    head.className = 'nw-pop-head';
    const title = document.createElement('div');
    title.className = 'nw-pop-word';
    title.textContent = String(data?.word || '');
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'nw-pop-close';
    closeBtn.setAttribute('aria-label', copy.lookupClose);
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hidePopover();
    });
    head.appendChild(title);
    head.appendChild(closeBtn);
    popoverEl.appendChild(head);

    const phonetic = String(data?.phonetic || '').trim();
    const posList = String(data?.partOfSpeech || '')
      .split(/[,;/|]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 4);

    if (phonetic || posList.length > 0) {
      const meta = document.createElement('div');
      meta.className = 'nw-pop-meta';
      if (phonetic) {
        const ipaEl = document.createElement('span');
        ipaEl.className = 'nw-pop-ipa';
        ipaEl.textContent = phonetic;
        meta.appendChild(ipaEl);
      }
      for (const pos of posList) {
        const pill = document.createElement('span');
        pill.className = 'nw-pop-pos';
        pill.textContent = pos;
        meta.appendChild(pill);
      }
      popoverEl.appendChild(meta);
    }

    const meaning = String(data?.meaning || '').trim();
    const bodyEl = document.createElement('div');
    if (meaning) {
      bodyEl.className = 'nw-pop-meaning';
      bodyEl.textContent = meaning;
    } else {
      bodyEl.className = 'nw-pop-muted';
      bodyEl.textContent = copy.lookupNoMeaning;
    }
    popoverEl.appendChild(bodyEl);

    positionPopover();
  }

  function positionToolbar(rect) {
    ensureMounted();
    lastAnchorRect = rect;
    hidePopover();
    toolbarEl.classList.add('visible');
    const measured = toolbarEl.getBoundingClientRect();
    const btnWidth = measured.width > 0 ? measured.width : isSpeechSupported() ? 144 : 112;
    const btnHeight = measured.height > 0 ? measured.height : 36;
    const margin = 8;

    let top = rect.top - btnHeight - margin;
    if (top < margin) {
      top = rect.bottom + margin;
    }
    if (top + btnHeight > window.innerHeight - margin) {
      top = window.innerHeight - btnHeight - margin;
    }

    let left = rect.left + rect.width / 2 - btnWidth / 2;
    left = Math.max(margin, Math.min(left, window.innerWidth - btnWidth - margin));

    toolbarEl.style.top = `${Math.round(top)}px`;
    toolbarEl.style.left = `${Math.round(left)}px`;

    const wasVisible = toolbarVisible;
    toolbarVisible = true;

    toolbarTween?.cancel();
    toolbarTween = null;
    if (!wasVisible && !prefersReducedMotion() && typeof toolbarEl.animate === 'function') {
      toolbarTween = toolbarEl.animate(
        [
          { opacity: 0, transform: 'translateY(6px) scale(0.9)' },
          { opacity: 1, transform: 'translateY(0) scale(1)' },
        ],
        {
          duration: 210,
          easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
          fill: 'none',
        }
      );
    }
  }

  function setSavingState() {
    if (!floatBtn) return;
    const copy = getCopy();
    floatBtn.disabled = true;
    floatBtn.textContent = '';

    const spinner = document.createElement('span');
    spinner.className = 'nw-spinner';
    const label = document.createElement('span');
    label.textContent = copy.saving;

    floatBtn.appendChild(spinner);
    floatBtn.appendChild(label);
  }

  function hideToolbar() {
    hidePopover();
    if (!toolbarVisible && !floatBtn?.disabled) return;
    toolbarVisible = false;
    toolbarTween?.cancel();
    toolbarTween = null;
    if (toolbarEl) {
      toolbarEl.classList.remove('visible');
    }
    if (floatBtn) {
      floatBtn.disabled = false;
      floatBtn.textContent = getCopy().saveBtn;
    }
  }

  function dismissToastEntry(entry, immediate = false) {
    if (!entry || entry.dismissed) return;
    entry.dismissed = true;
    clearTimeout(entry.timer);
    entry.tween?.cancel();
    entry.tween = null;

    const idx = activeToasts.indexOf(entry);
    if (idx !== -1) activeToasts.splice(idx, 1);

    const removeEl = () => {
      if (entry.el && entry.el.parentNode) {
        entry.el.parentNode.removeChild(entry.el);
      }
    };

    if (immediate || prefersReducedMotion() || typeof entry.el.animate !== 'function') {
      removeEl();
      return;
    }

    const anim = entry.el.animate(
      [
        { opacity: 1, transform: 'translateY(0)' },
        { opacity: 0, transform: 'translateY(8px)' },
      ],
      {
        duration: 180,
        easing: 'cubic-bezier(0.4, 0, 1, 1)',
        fill: 'forwards',
      }
    );
    entry.tween = anim;
    anim.onfinish = removeEl;
  }

  function isVisible() {
    return toolbarVisible;
  }

  function showToast(message, variant = 'success') {
    ensureMounted();

    // Evict oldest toast if stack exceeds MAX_VISIBLE_TOASTS
    while (activeToasts.length >= MAX_VISIBLE_TOASTS) {
      dismissToastEntry(activeToasts[0], true);
    }

    const isError = variant === 'error';
    const duration = isError ? 5500 : 3400;

    const el = document.createElement('div');
    el.className = `nw-toast ${variant}`;
    el.setAttribute('role', isError ? 'alert' : 'status');
    el.setAttribute('aria-live', isError ? 'assertive' : 'polite');
    el.textContent = String(message || '');

    const entry = {
      el,
      timer: null,
      tween: null,
      dismissed: false,
    };

    el.addEventListener('mouseenter', () => {
      clearTimeout(entry.timer);
    });
    el.addEventListener('mouseleave', () => {
      if (entry.dismissed) return;
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => {
        dismissToastEntry(entry);
      }, 1800);
    });

    activeToasts.push(entry);
    toastStackEl.appendChild(el);

    if (!prefersReducedMotion() && typeof el.animate === 'function') {
      entry.tween = el.animate(
        [
          { opacity: 0, transform: 'translateY(12px) scale(0.98)' },
          { opacity: 1, transform: 'translateY(0) scale(1)' },
        ],
        {
          duration: 230,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          fill: 'none',
        }
      );
    }

    entry.timer = setTimeout(() => {
      dismissToastEntry(entry);
    }, duration);
  }

  function hideRecallPopover() {
    recallVisible = false;
    if (recallEl) {
      recallEl.classList.remove('visible');
      recallEl.textContent = '';
    }
  }

  function isRecallVisible() {
    return recallVisible;
  }

  function positionRecallPopover(rect) {
    if (!recallEl || !rect) return;
    const margin = 10;
    const width = 288;
    const height = recallEl.offsetHeight || 160;

    let top = rect.bottom + margin;
    if (top + height > window.innerHeight - margin) {
      top = Math.max(margin, rect.top - height - margin);
    }
    let left = rect.left + rect.width / 2 - width / 2;
    left = Math.max(margin, Math.min(left, window.innerWidth - width - margin));

    recallEl.style.top = `${Math.round(top)}px`;
    recallEl.style.left = `${Math.round(left)}px`;
  }

  function showRecallPopover({
    wordItem,
    rect,
    kind = 'due',
    uiLang = 'vi',
    onSpeakWord,
    onRateWord,
  }) {
    if (!wordItem || !rect) return;
    ensureMounted();
    hideToolbar();

    const copy = getCopy();
    let revealed = false;

    function render() {
      recallEl.textContent = '';

      const head = document.createElement('div');
      head.className = 'nw-recall-head';

      const titleWrap = document.createElement('div');
      titleWrap.className = 'nw-recall-title-wrap';

      const wordEl = document.createElement('div');
      wordEl.className = 'nw-pop-word';
      wordEl.textContent = String(wordItem.word || '');
      titleWrap.appendChild(wordEl);

      const badge = document.createElement('span');
      badge.className = `nw-recall-badge ${kind}`;
      badge.textContent =
        kind === 'leech'
          ? copy.recallLeechBadge
          : kind === 'due'
            ? copy.recallDueBadge
            : copy.recallSavedBadge;
      titleWrap.appendChild(badge);

      const actions = document.createElement('div');
      actions.className = 'nw-recall-actions';

      if (isSpeechSupported() && typeof onSpeakWord === 'function') {
        const spkBtn = document.createElement('button');
        spkBtn.type = 'button';
        spkBtn.className = 'nw-speak-btn';
        spkBtn.title = copy.recallSpeakTitle;
        spkBtn.setAttribute('aria-label', copy.recallSpeakTitle);
        spkBtn.appendChild(createSpeakerSvg());
        spkBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          spkBtn.classList.add('speaking');
          setTimeout(() => spkBtn.classList.remove('speaking'), 700);
          onSpeakWord(wordItem.word);
        });
        actions.appendChild(spkBtn);
      }

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'nw-pop-close';
      closeBtn.setAttribute('aria-label', copy.recallClose);
      closeBtn.textContent = '×';
      closeBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        hideRecallPopover();
      });
      actions.appendChild(closeBtn);

      head.appendChild(titleWrap);
      head.appendChild(actions);
      recallEl.appendChild(head);

      if (!revealed) {
        const prompt = document.createElement('div');
        prompt.className = 'nw-recall-prompt';
        prompt.textContent = copy.recallPrompt;
        recallEl.appendChild(prompt);

        const revealBtn = document.createElement('button');
        revealBtn.type = 'button';
        revealBtn.className = 'nw-recall-reveal-btn';
        revealBtn.textContent = copy.recallShowMeaning;
        revealBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          revealed = true;
          render();
          positionRecallPopover(rect);
        });
        recallEl.appendChild(revealBtn);
      } else {
        const phonetic = String(wordItem.phonetic || '').trim();
        const posList = String(wordItem.partOfSpeech || '')
          .split(/[,;/|]+/)
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 3);

        if (phonetic || posList.length > 0) {
          const meta = document.createElement('div');
          meta.className = 'nw-pop-meta';
          if (phonetic) {
            const ipaEl = document.createElement('span');
            ipaEl.className = 'nw-pop-ipa';
            ipaEl.textContent = phonetic;
            meta.appendChild(ipaEl);
          }
          for (const pos of posList) {
            const pill = document.createElement('span');
            pill.className = 'nw-pop-pos';
            pill.textContent = pos;
            meta.appendChild(pill);
          }
          recallEl.appendChild(meta);
        }

        const meaning = String(wordItem.meaning || '').trim();
        const meaningEl = document.createElement('div');
        if (meaning) {
          meaningEl.className = 'nw-pop-meaning';
          meaningEl.textContent = meaning;
        } else {
          meaningEl.className = 'nw-pop-muted';
          meaningEl.textContent = copy.recallNoMeaning;
        }
        recallEl.appendChild(meaningEl);

        const context = String(wordItem.context || '').trim();
        if (context && context.toLowerCase() !== String(wordItem.word || '').toLowerCase()) {
          const ctxEl = document.createElement('div');
          ctxEl.className = 'nw-recall-context';
          ctxEl.textContent = context.length > 140 ? `${context.slice(0, 140)}…` : context;
          recallEl.appendChild(ctxEl);
        }

        const intervals = previewNextIntervals(wordItem, uiLang);
        const rateGrid = document.createElement('div');
        rateGrid.className = 'nw-recall-rate-grid';

        const rateDefs = [
          { key: 'again', label: copy.recallAgain, quality: RATING.AGAIN },
          { key: 'hard', label: copy.recallHard, quality: RATING.HARD },
          { key: 'good', label: copy.recallGood, quality: RATING.GOOD },
          { key: 'easy', label: copy.recallEasy, quality: RATING.EASY },
        ];

        for (const def of rateDefs) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = `nw-recall-rate-btn ${def.key}`;

          const lbl = document.createElement('span');
          lbl.textContent = def.label;
          btn.appendChild(lbl);

          const intv = document.createElement('span');
          intv.className = 'nw-interval';
          intv.textContent = intervals[def.quality] || '';
          btn.appendChild(intv);

          btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            hideRecallPopover();
            if (typeof onRateWord === 'function') {
              onRateWord(wordItem, def.quality);
            }
          });
          rateGrid.appendChild(btn);
        }

        recallEl.appendChild(rateGrid);
      }
    }

    render();
    recallEl.classList.add('visible');
    recallVisible = true;
    positionRecallPopover(rect);
  }

  function showBattleChip(rect, word) {
    if (!rect || !word) return;
    ensureMounted();
    hideToolbar();
    hideRecallPopover();

    const copy = getCopy();
    const displayWord = word.length > 18 ? `${word.slice(0, 17)}…` : word;
    battleChipLabelEl.textContent = displayWord;
    battleChipEl.title =
      typeof copy.battleQuickSaveTitle === 'function'
        ? copy.battleQuickSaveTitle(word)
        : `Capture "${word}"`;
    battleChipEl.setAttribute(
      'aria-label',
      typeof copy.battleQuickSaveAria === 'function'
        ? copy.battleQuickSaveAria(word)
        : `Capture ${word}`
    );

    battleChipEl.classList.add('visible');
    const measured = battleChipEl.getBoundingClientRect();
    const chipW = measured.width > 0 ? measured.width : 86;
    const chipH = measured.height > 0 ? measured.height : 26;
    const margin = 6;

    let top = rect.top - chipH - margin;
    if (top < margin) {
      top = rect.bottom + margin;
    }
    if (top + chipH > window.innerHeight - margin) {
      top = window.innerHeight - chipH - margin;
    }
    let left = rect.left + rect.width / 2 - chipW / 2;
    left = Math.max(margin, Math.min(left, window.innerWidth - chipW - margin));

    battleChipEl.style.top = `${Math.round(top)}px`;
    battleChipEl.style.left = `${Math.round(left)}px`;

    const wasVisible = battleChipVisible;
    battleChipVisible = true;
    battleChipTween?.cancel();
    battleChipTween = null;
    if (!wasVisible && !prefersReducedMotion() && typeof battleChipEl.animate === 'function') {
      battleChipTween = battleChipEl.animate(
        [
          { opacity: 0, transform: 'translateY(4px) scale(0.88)' },
          { opacity: 1, transform: 'translateY(0) scale(1)' },
        ],
        { duration: 150, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
      );
    }
  }

  function hideBattleChip() {
    battleChipVisible = false;
    battleChipTween?.cancel();
    battleChipTween = null;
    if (battleChipEl) {
      battleChipEl.classList.remove('visible');
    }
  }

  function isBattleChipVisible() {
    return battleChipVisible;
  }

  function playFlyToPanel(rect, word) {
    if (!rect || !word) return;
    ensureMounted();

    const pill = document.createElement('div');
    pill.className = 'nw-battle-fly-pill';
    pill.appendChild(createZapSvg());
    const txt = document.createElement('span');
    txt.textContent = word.length > 20 ? `${word.slice(0, 19)}…` : word;
    pill.appendChild(txt);

    const startX = Math.max(8, Math.min(window.innerWidth - 100, rect.left));
    const startY = Math.max(8, Math.min(window.innerHeight - 36, rect.top));
    pill.style.left = `${Math.round(startX)}px`;
    pill.style.top = `${Math.round(startY)}px`;

    shadowRoot.appendChild(pill);

    const removePill = () => {
      if (pill.parentNode) pill.parentNode.removeChild(pill);
    };

    if (prefersReducedMotion() || typeof pill.animate !== 'function') {
      setTimeout(removePill, 120);
      return;
    }

    const targetX = window.innerWidth - 18;
    const targetY = Math.max(68, Math.min(window.innerHeight * 0.28, startY));
    const dx = targetX - startX;
    const dy = targetY - startY;

    const anim = pill.animate(
      [
        { transform: 'translate3d(0, 0, 0) scale(1)', opacity: 1 },
        {
          transform: `translate3d(${Math.round(dx * 0.45)}px, ${Math.round(dy * 0.35 - 24)}px, 0) scale(0.94)`,
          opacity: 0.95,
          offset: 0.48,
        },
        {
          transform: `translate3d(${Math.round(dx)}px, ${Math.round(dy)}px, 0) scale(0.45)`,
          opacity: 0,
        },
      ],
      {
        duration: 380,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'forwards',
      }
    );
    anim.onfinish = removePill;
    anim.oncancel = removePill;
  }

  function showBattleCapturedPulse(rect) {
    if (!rect) return;
    ensureMounted();
    const ring = document.createElement('div');
    ring.className = 'nw-battle-pulse-ring';
    const pad = 3;
    ring.style.left = `${Math.round(rect.left - pad)}px`;
    ring.style.top = `${Math.round(rect.top - pad)}px`;
    ring.style.width = `${Math.round(rect.width + pad * 2)}px`;
    ring.style.height = `${Math.round(rect.height + pad * 2)}px`;
    shadowRoot.appendChild(ring);

    const removeRing = () => {
      if (ring.parentNode) ring.parentNode.removeChild(ring);
    };

    if (prefersReducedMotion() || typeof ring.animate !== 'function') {
      setTimeout(removeRing, 900);
      return;
    }

    const anim = ring.animate(
      [
        { opacity: 0, transform: 'scale(0.96)' },
        { opacity: 1, transform: 'scale(1.03)', offset: 0.22 },
        { opacity: 0.9, transform: 'scale(1)', offset: 0.72 },
        { opacity: 0, transform: 'scale(1.02)' },
      ],
      { duration: 1200, easing: 'ease-out', fill: 'forwards' }
    );
    anim.onfinish = removeRing;
    anim.oncancel = removeRing;
  }

  return {
    isHostEvent,
    isVisible,
    isRecallVisible,
    isBattleChipVisible,
    updateLabels,
    positionToolbar,
    showLookupLoading,
    showLookupResult,
    hidePopover,
    showRecallPopover,
    hideRecallPopover,
    showBattleChip,
    hideBattleChip,
    playFlyToPanel,
    showBattleCapturedPulse,
    setSavingState,
    hideToolbar,
    showToast,
  };
}
