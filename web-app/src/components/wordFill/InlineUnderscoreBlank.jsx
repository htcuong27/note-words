import { forwardRef, useCallback, useMemo, useRef } from 'react';
import { getFillableIndices } from '../../utils/wordFill';

function normalizeChar(ch) {
  return String(ch || '')
    .replace(/[\u2018\u2019\u02BC\u2032\uFF07]/g, "'")
    .toLocaleLowerCase();
}

/**
 * Filter raw user input down to fillable-slot characters that correspond
 * to the non-hinted fillable positions of `targetWord`.
 */
export function normalizeSlotTypedChars(targetWord, rawValue, revealedSet = new Set()) {
  const fillableIndices = getFillableIndices(targetWord);
  const editableIndices = fillableIndices.filter((idx) => !revealedSet.has(idx));
  const rawChars = Array.from(String(rawValue || '')).filter(
    (ch) => !/[\s\-_'’]/.test(ch)
  );
  return rawChars.slice(0, editableIndices.length).join('');
}

/**
 * Build the complete word string combining locked hint chars with user-typed chars.
 */
export function composeSlotAnswer(targetWord, typedValue, revealedSet = new Set()) {
  const chars = Array.from(String(targetWord || ''));
  const fillableSet = new Set(getFillableIndices(targetWord));
  const typedChars = Array.from(String(typedValue || ''));
  let cursor = 0;

  return chars
    .map((ch, idx) => {
      if (!fillableSet.has(idx)) return ch;
      if (revealedSet.has(idx)) return ch;
      const typed = typedChars[cursor++];
      return typed || '';
    })
    .join('');
}

/**
 * Inspect per-character slot states for inline underscore rendering & exact error highlights.
 */
export function getSlotCharCells(targetWord, typedValue, revealedSet = new Set()) {
  const chars = Array.from(String(targetWord || ''));
  const fillableSet = new Set(getFillableIndices(targetWord));
  const typedChars = Array.from(String(typedValue || ''));
  let cursor = 0;
  let wrongCount = 0;
  let filledEditableCount = 0;
  let totalEditableCount = 0;

  const cells = chars.map((expectedChar, idx) => {
    if (!fillableSet.has(idx)) {
      return { idx, kind: 'literal', display: expectedChar, isWrong: false, isFilled: true };
    }
    if (revealedSet.has(idx)) {
      return { idx, kind: 'hint', display: expectedChar, isWrong: false, isFilled: true };
    }
    totalEditableCount += 1;
    const typed = typedChars[cursor++] || '';
    if (!typed) {
      return { idx, kind: 'blank', display: '_', isWrong: false, isFilled: false };
    }
    filledEditableCount += 1;
    const isWrong = normalizeChar(typed) !== normalizeChar(expectedChar);
    if (isWrong) wrongCount += 1;
    return {
      idx,
      kind: isWrong ? 'wrong' : 'typed',
      display: typed,
      expected: expectedChar,
      isWrong,
      isFilled: true,
    };
  });

  return {
    cells,
    wrongCount,
    filledEditableCount,
    totalEditableCount,
    isComplete: totalEditableCount > 0 && filledEditableCount === totalEditableCount,
    isAllCorrect:
      totalEditableCount > 0 &&
      filledEditableCount === totalEditableCount &&
      wrongCount === 0,
  };
}

/**
 * Inline character-by-character underscore blank component.
 * Renders directly inside a sentence (Cloze Passage) or centered in Quick Drill.
 * Typing replaces each underscore directly; backspace restores it; wrong letters turn red immediately.
 */
const InlineUnderscoreBlank = forwardRef(function InlineUnderscoreBlank(
  {
    targetWord = '',
    typedValue = '',
    revealedSet,
    isActive = false,
    isSolved = false,
    isGaveUp = false,
    hasFailedCheck = false,
    disabled = false,
    size = 'inline', // 'inline' | 'lg'
    ariaLabel = '',
    slotNumber = null,
    enterKeyHint = 'next',
    onSelect,
    onChange,
    onFocus,
    onKeyDown,
  },
  ref
) {
  const localInputRef = useRef(null);
  const setRefs = useCallback(
    (node) => {
      localInputRef.current = node;
      if (typeof ref === 'function') {
        ref(node);
      } else if (ref) {
        ref.current = node;
      }
    },
    [ref]
  );

  const safeRevealed = useMemo(
    () => (revealedSet instanceof Set ? revealedSet : new Set(revealedSet || [])),
    [revealedSet]
  );

  const state = useMemo(
    () => getSlotCharCells(targetWord, typedValue, safeRevealed),
    [targetWord, typedValue, safeRevealed]
  );

  const hasWrongChar = !isGaveUp && !isSolved && state.wrongCount > 0;
  const isLg = size === 'lg';

  const containerRing = isSolved
    ? 'border-emerald-500 bg-emerald-50/90 text-emerald-900 dark:border-emerald-500/80 dark:bg-emerald-950/40 dark:text-emerald-200'
    : isGaveUp
      ? 'border-rose-400 bg-rose-50/90 text-rose-800 dark:border-rose-500/70 dark:bg-rose-950/40 dark:text-rose-200'
      : hasWrongChar
        ? 'border-rose-500 bg-rose-50/50 ring-2 ring-rose-500/20 dark:border-rose-500 dark:bg-rose-950/30'
        : isActive
          ? 'border-blue-600 bg-white ring-2 ring-blue-500/20 dark:border-blue-400 dark:bg-stone-900'
          : hasFailedCheck
            ? 'border-amber-500 bg-amber-50/50 dark:border-amber-400 dark:bg-amber-950/30'
            : 'border-stone-300 bg-white/90 hover:border-stone-400 dark:border-stone-600 dark:bg-stone-900/90';

  const handleInputChange = (e) => {
    if (disabled || isSolved || isGaveUp) return;
    const filtered = normalizeSlotTypedChars(targetWord, e.target.value, safeRevealed);
    onChange?.(filtered);
  };

  // Determine which editable blank index is the next caret position for subtle visual pulse
  const nextCaretIdx = useMemo(() => {
    if (!isActive || disabled || isSolved || isGaveUp) return -1;
    const nextBlank = state.cells.find((c) => c.kind === 'blank');
    return nextBlank ? nextBlank.idx : -1;
  }, [isActive, disabled, isSolved, isGaveUp, state.cells]);

  return (
    <span
      className={`relative inline-flex max-w-full flex-wrap cursor-text items-center align-baseline rounded-lg border-b-2 transition-colors ${
        isLg
          ? 'justify-center gap-1.5 px-3 py-2.5 shadow-xs'
          : 'mx-0.5 my-0.5 gap-[2px] px-2 py-1 sm:mx-1 sm:my-0 sm:gap-[3px] sm:py-0.5'
      } ${containerRing}`}
      onClick={() => {
        onSelect?.();
        if (!disabled && !isSolved && !isGaveUp) {
          localInputRef.current?.focus?.();
        }
      }}
    >
      {slotNumber !== null && (
        <span
          className={`mr-1 font-sans text-[11px] font-bold select-none ${
            hasWrongChar || isGaveUp
              ? 'text-rose-600 dark:text-rose-400'
              : isSolved
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-blue-700 dark:text-blue-400'
          }`}
        >
          ({slotNumber})
        </span>
      )}

      {/* Visual char-by-char underscore slots */}
      <span
        aria-hidden="true"
        className={`inline-flex max-w-full flex-wrap items-baseline font-mono font-bold select-none ${
          isLg
            ? 'justify-center gap-1.5 text-2xl sm:text-3xl'
            : 'gap-[2px] text-[15px] sm:gap-[3px] sm:text-base'
        }`}
      >
        {state.cells.map((cell) => {
          if (cell.kind === 'literal') {
            return (
              <span
                key={cell.idx}
                className={`inline-block text-center text-stone-500 dark:text-stone-400 ${
                  cell.display === ' ' ? (isLg ? 'w-3' : 'w-2') : ''
                }`}
              >
                {cell.display}
              </span>
            );
          }

          if (cell.kind === 'hint') {
            return (
              <span
                key={cell.idx}
                className={`inline-flex items-center justify-center rounded border-b-2 border-amber-400 bg-amber-50/90 text-amber-900 dark:border-amber-500 dark:bg-amber-950/50 dark:text-amber-200 ${
                  isLg ? 'h-11 min-w-[2.1rem] px-1' : 'min-w-[0.92em] px-0.5 sm:min-w-[1.05em]'
                }`}
              >
                {cell.display}
              </span>
            );
          }

          if (cell.kind === 'wrong') {
            return (
              <span
                key={cell.idx}
                className={`inline-flex items-center justify-center rounded border-b-2 border-rose-600 bg-rose-100 text-rose-700 dark:border-rose-400 dark:bg-rose-900/60 dark:text-rose-200 ${
                  isLg ? 'h-11 min-w-[2.1rem] px-1' : 'min-w-[0.92em] px-0.5 sm:min-w-[1.05em]'
                }`}
              >
                {cell.display}
              </span>
            );
          }

          if (cell.kind === 'typed') {
            return (
              <span
                key={cell.idx}
                className={`inline-flex items-center justify-center rounded border-b-2 ${
                  isSolved
                    ? 'border-emerald-500 bg-emerald-100/70 text-emerald-900 dark:border-emerald-400 dark:bg-emerald-900/50 dark:text-emerald-200'
                    : 'border-emerald-400/80 text-stone-900 dark:border-emerald-500/70 dark:text-stone-100'
                } ${isLg ? 'h-11 min-w-[2.1rem] px-1' : 'min-w-[0.92em] px-0.5 sm:min-w-[1.05em]'}`}
              >
                {cell.display}
              </span>
            );
          }

          // Blank underscore slot
          const isCaret = cell.idx === nextCaretIdx;
          return (
            <span
              key={cell.idx}
              className={`inline-flex items-center justify-center rounded border-b-2 transition-colors ${
                isCaret
                  ? 'border-blue-600 bg-blue-50/70 text-blue-600 dark:border-blue-400 dark:bg-blue-950/50 dark:text-blue-300'
                  : 'border-stone-400 text-stone-400 dark:border-stone-500 dark:text-stone-500'
              } ${isLg ? 'h-11 min-w-[2.1rem] px-1' : 'min-w-[0.92em] px-0.5 sm:min-w-[1.05em]'}`}
            >
              _
            </span>
          );
        })}
      </span>

      {/* Transparent overlay input for smooth keyboard, backspace, paste & mobile IME */}
      <input
        ref={setRefs}
        type="text"
        value={typedValue}
        disabled={disabled || isSolved || isGaveUp}
        onChange={handleInputChange}
        onFocus={onFocus}
        onKeyDown={onKeyDown}
        aria-label={ariaLabel}
        enterKeyHint={enterKeyHint}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        className="absolute inset-0 h-full w-full cursor-text bg-transparent text-base text-transparent caret-transparent focus:outline-none disabled:cursor-default"
      />
    </span>
  );
});

export default InlineUnderscoreBlank;
