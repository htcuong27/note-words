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

  @media (prefers-reduced-motion: reduce) {
    .nw-speak-btn,
    .nw-btn {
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

export function createShadowUi({
  getCopy,
  isSpeechSupported,
  onSpeak,
  onLookup,
  onSave,
}) {
  let shadowRoot = null;
  let hostEl = null;
  let toolbarEl = null;
  let speakBtn = null;
  let lookupBtn = null;
  let floatBtn = null;
  let popoverEl = null;
  let toastStackEl = null;
  let toolbarTween = null;
  let toolbarVisible = false;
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

  return {
    isHostEvent,
    isVisible,
    updateLabels,
    positionToolbar,
    showLookupLoading,
    showLookupResult,
    hidePopover,
    setSavingState,
    hideToolbar,
    showToast,
  };
}
