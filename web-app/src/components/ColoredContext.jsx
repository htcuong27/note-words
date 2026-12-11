import { memo, useEffect, useMemo, useState } from 'react';
import { getTranslations } from '../utils/i18n';
import {
  ROLE_STYLES,
  analyzeSentenceStructure,
  isNlpLoaded,
  loadSentenceNlp,
} from '../utils/sentenceStructure';
import { escapeRegExp } from '../utils/text';

function renderWithTargetEmphasis(text, trimmedWord, lowerWord, isInsideRole) {
  if (!trimmedWord) return text;
  const regex = new RegExp(`(${escapeRegExp(trimmedWord)})`, 'gi');
  const parts = String(text).split(regex);
  if (parts.length === 1) return text;

  return parts.map((part, idx) =>
    part.toLowerCase() === lowerWord ? (
      isInsideRole ? (
        <strong
          key={idx}
          className="font-bold underline decoration-stone-900/80 decoration-2 underline-offset-2"
        >
          {part}
        </strong>
      ) : (
        <mark
          key={idx}
          className="rounded bg-amber-100/90 px-1 py-0.5 font-semibold text-stone-950 ring-1 ring-inset ring-amber-200/80"
        >
          {part}
        </mark>
      )
    ) : (
      <span key={idx}>{part}</span>
    )
  );
}

/**
 * Renders a context sentence with optional grammar-structure color-coding
 * (Subject / Verb / Object / Prep-Adverbial / Conjunction) + compact legend.
 */
const ColoredContext = memo(function ColoredContext({
  context,
  word,
  uiLang = 'vi',
  showStructure = false,
  showLegend = true,
  legendAlign = 'center',
}) {
  const flashT = getTranslations(uiLang).flashcard;
  const structT = getTranslations(uiLang).sentenceStructure;
  const trimmedWord = String(word || '').trim();
  const lowerWord = trimmedWord.toLowerCase();

  const [nlpReady, setNlpReady] = useState(() => isNlpLoaded());

  useEffect(() => {
    if (!showStructure || nlpReady) return;
    let active = true;
    loadSentenceNlp().then(() => {
      if (active) setNlpReady(true);
    });
    return () => {
      active = false;
    };
  }, [showStructure, nlpReady]);

  const analyzed = useMemo(() => {
    if (!showStructure || !context || !nlpReady) return null;
    return analyzeSentenceStructure(context);
  }, [showStructure, context, nlpReady]);

  if (!context) {
    return <span className="italic text-stone-600">{flashT.noContext}</span>;
  }

  if (!showStructure || !analyzed || analyzed.segments.length === 0) {
    return (
      <span>
        {renderWithTargetEmphasis(context, trimmedWord, lowerWord, false)}
      </span>
    );
  }

  return (
    <>
      <span className="leading-[1.9]">
        {analyzed.segments.map((seg, idx) => {
          if (!seg.role || !ROLE_STYLES[seg.role]) {
            return (
              <span key={idx}>
                {renderWithTargetEmphasis(seg.text, trimmedWord, lowerWord, false)}
              </span>
            );
          }

          const style = ROLE_STYLES[seg.role];
          const label = structT[seg.role] || seg.role;
          return (
            <span
              key={idx}
              title={label}
              className={`inline box-decoration-clone ${style.chipClass}`}
            >
              {renderWithTargetEmphasis(seg.text, trimmedWord, lowerWord, true)}
            </span>
          );
        })}
      </span>

      {showLegend && analyzed.usedRoles.length > 0 && (
        <span
          className={`mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px] font-medium not-italic ${
            legendAlign === 'left' ? 'justify-start' : 'justify-center'
          }`}
        >
          {analyzed.usedRoles.map((role) => {
            const style = ROLE_STYLES[role];
            const label = structT[role] || role;
            return (
              <span
                key={role}
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 ring-1 ring-inset ${style.legendClass}`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${style.dotClass}`}
                  aria-hidden="true"
                />
                <span>{label}</span>
              </span>
            );
          })}
        </span>
      )}
    </>
  );
});

export default ColoredContext;
