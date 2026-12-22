import { memo, useEffect, useMemo, useState } from 'react';
import {
  ExternalLink,
  GitCompareArrows,
  Headphones,
  Palette,
  Pencil,
  RotateCw,
  Sparkles,
  Volume2,
} from 'lucide-react';
import CollocationChips from './CollocationChips';
import ColoredContext from './ColoredContext';
import PartOfSpeechBadge from './PartOfSpeechBadge';
import PhoneticBadge from './PhoneticBadge';
import MaskedContext from './wordFill/MaskedContext';
import { getTranslations } from '../utils/i18n';
import {
  getShowSentenceStructure,
  setShowSentenceStructure,
} from '../utils/sentenceStructure';
import {
  isSpeechSupported,
  speakContext,
  speakWord,
  stopSpeaking,
} from '../utils/speech';
import { escapeRegExp } from '../utils/text';
import { STUDY_MODES } from '../utils/wordFill';

/**
 * Highlight occurrences of `word` inside `context` (case-insensitive).
 */
export const HighlightedContext = memo(function HighlightedContext({
  context,
  word,
  uiLang = 'vi',
}) {
  const t = getTranslations(uiLang).flashcard;
  const trimmedWord = String(word || '').trim();
  const lowerWord = trimmedWord.toLowerCase();

  const parts = useMemo(() => {
    if (!context || !trimmedWord) return null;
    const regex = new RegExp(`(${escapeRegExp(trimmedWord)})`, 'gi');
    return String(context).split(regex);
  }, [context, trimmedWord]);

  if (!context) {
    return <span className="italic text-stone-600">{t.noContext}</span>;
  }

  if (!parts) {
    return <span>{context}</span>;
  }

  return (
    <>
      {parts.map((part, idx) =>
        part.toLowerCase() === lowerWord ? (
          <mark
            key={idx}
            className="rounded bg-amber-100/90 px-1 py-0.5 font-semibold text-stone-950 ring-1 ring-inset ring-amber-200/80"
          >
            {part}
          </mark>
        ) : (
          <span key={idx}>{part}</span>
        )
      )}
    </>
  );
});

export default function Flashcard({
  card,
  isFlipped,
  onFlip,
  lang = 'English',
  uiLang = 'vi',
  studyMode = STUDY_MODES.STANDARD,
  onQuickEdit,
  onCompareNuance,
}) {
  const [speakingKind, setSpeakingKind] = useState(''); // '' | 'word' | 'slow' | 'context'
  const [showStructure, setShowStructure] = useState(() =>
    getShowSentenceStructure()
  );

  useEffect(() => {
    return () => {
      setSpeakingKind('');
      stopSpeaking();
    };
  }, [card?.id]);

  if (!card) return null;

  const t = getTranslations(uiLang).flashcard;
  const speechAvailable = isSpeechSupported();
  const isEnglish =
    String(lang || 'English').trim().toLowerCase() === 'english' ||
    String(lang || '').trim().toLowerCase() === 'en';
  const canToggleStructure = isEnglish && Boolean(card.context);
  const isReverse = studyMode === STUDY_MODES.REVERSE;
  const isListening = studyMode === STUDY_MODES.LISTENING;
  const hideWordOnFront = isReverse || isListening;

  const handleToggleStructure = (e) => {
    e.stopPropagation();
    setShowStructure((prev) => setShowSentenceStructure(!prev));
  };

  const handleSpeak = (e, rate = 0.95) => {
    e.stopPropagation();
    const kind = rate < 0.85 ? 'slow' : 'word';
    speakWord(card.word, lang, {
      rate,
      onStart: () => setSpeakingKind(kind),
      onEnd: () => setSpeakingKind(''),
      onError: () => setSpeakingKind(''),
    });
  };

  const handleSpeakContext = (e) => {
    e.stopPropagation();
    if (!card.context) return;
    speakContext(card.context, lang, {
      rate: 0.92,
      onStart: () => setSpeakingKind('context'),
      onEnd: () => setSpeakingKind(''),
      onError: () => setSpeakingKind(''),
    });
  };

  const handleQuickEditClick = (e) => {
    e.stopPropagation();
    onQuickEdit?.();
  };

  const handleCardSurfaceClick = (e) => {
    if (e.target.closest('button, a')) return;
    onFlip();
  };

  const safeUrl =
    card.sourceUrl && /^https?:\/\//i.test(card.sourceUrl)
      ? card.sourceUrl
      : '';

  return (
    <div className="flashcard-scene w-full">
      <div
        onClick={handleCardSurfaceClick}
        className={`flashcard-inner grid min-h-[300px] w-full cursor-pointer select-none rounded-2xl sm:min-h-[340px] ${
          isFlipped ? 'is-flipped' : ''
        }`}
      >
        {/* Front Face */}
        <section
          aria-hidden={isFlipped}
          className={`flashcard-face col-start-1 row-start-1 flex min-w-0 flex-col justify-between rounded-2xl border border-stone-200/90 bg-white p-6 shadow-sm transition-shadow hover:border-stone-300 hover:shadow-md sm:p-8 ${
            isFlipped ? 'pointer-events-none' : ''
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-stone-600">
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 font-semibold text-amber-900 ring-1 ring-inset ring-amber-200/80">
              {isListening ? (
                <Headphones className="h-3.5 w-3.5 text-amber-700" aria-hidden="true" />
              ) : (
                <Sparkles className="h-3.5 w-3.5 text-amber-700" aria-hidden="true" />
              )}
              {isListening
                ? t.listeningFrontBadge
                : isReverse
                  ? t.reverseFrontBadge
                  : t.frontBadge}
            </span>
            <div className="flex items-center gap-2">
              {canToggleStructure && !hideWordOnFront && (
                <button
                  type="button"
                  tabIndex={isFlipped ? -1 : 0}
                  onClick={handleToggleStructure}
                  aria-pressed={showStructure}
                  title={showStructure ? t.structureOnTitle : t.structureOffTitle}
                  className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ring-inset transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 ${
                    showStructure
                      ? 'bg-blue-50 text-blue-800 ring-blue-200'
                      : 'bg-stone-50 text-stone-600 ring-stone-200 hover:bg-stone-100 hover:text-stone-900'
                  }`}
                >
                  <Palette className="h-3 w-3" aria-hidden="true" />
                  <span>{t.structureToggleLabel}</span>
                </button>
              )}
              {onQuickEdit && (
                <button
                  type="button"
                  tabIndex={isFlipped ? -1 : 0}
                  onClick={handleQuickEditClick}
                  aria-label={t.editCardAria}
                  title={t.editCardAria}
                  className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-stone-200 bg-stone-50 text-stone-600 transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-blue-800 focus-visible:outline-2 focus-visible:outline-blue-700"
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
              <span className="nw-tabular text-stone-600">
                {uiLang === 'en'
                  ? `Reviewed ${card.repetition ?? 0}×`
                  : `Đã ôn ${card.repetition ?? 0} lần`}
              </span>
            </div>
          </div>

          <div className="my-auto py-6 text-center">
            {isListening ? (
              <>
                <div className="flex flex-wrap items-center justify-center gap-2.5">
                  {speechAvailable && (
                    <>
                      <button
                        type="button"
                        tabIndex={isFlipped ? -1 : 0}
                        onClick={(e) => handleSpeak(e, 0.95)}
                        aria-label={t.pronounceAria(card.word)}
                        title={t.pronounceTitle}
                        className={`inline-flex cursor-pointer items-center gap-2 rounded-full border px-5 py-2.5 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${
                          speakingKind === 'word'
                            ? 'border-blue-600 bg-blue-700 text-white shadow-xs'
                            : 'border-blue-200 bg-blue-50 text-blue-800 hover:bg-blue-100'
                        }`}
                      >
                        <Volume2 className="h-5 w-5" aria-hidden="true" />
                        <span>{t.listeningReplayBtn}</span>
                      </button>
                      <button
                        type="button"
                        tabIndex={isFlipped ? -1 : 0}
                        onClick={(e) => handleSpeak(e, 0.7)}
                        aria-label={t.slowPronounceAria(card.word)}
                        title={t.slowPronounceTitle}
                        className={`inline-flex h-10 cursor-pointer items-center justify-center rounded-full border px-3 font-mono text-xs font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${
                          speakingKind === 'slow'
                            ? 'border-blue-600 bg-blue-700 text-white'
                            : 'border-stone-200 bg-[#FAF8F4] text-stone-700 hover:border-blue-200 hover:bg-blue-50 hover:text-blue-800'
                        }`}
                      >
                        0.7×
                      </button>
                    </>
                  )}
                </div>
                <p className="mt-2.5 text-xs font-medium text-stone-500">
                  {t.listeningPrompt}
                </p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  <PartOfSpeechBadge
                    partOfSpeech={card.partOfSpeech}
                    uiLang={uiLang}
                    size="md"
                  />
                  <h2 className="text-2xl font-bold text-stone-900 sm:text-3xl">
                    {card.meaning || (
                      <span className="italic text-stone-600">{t.noMeaning}</span>
                    )}
                  </h2>
                </div>
                {card.context && (
                  <p className="mx-auto mt-4 max-w-xl text-base leading-relaxed text-stone-700 sm:text-lg">
                    “<MaskedContext context={card.context} word={card.word} />”
                  </p>
                )}
              </>
            ) : isReverse ? (
              <>
                <div className="mb-2 flex justify-center">
                  <PartOfSpeechBadge
                    partOfSpeech={card.partOfSpeech}
                    uiLang={uiLang}
                    size="md"
                  />
                </div>
                <h2 className="text-2xl font-bold text-stone-900 sm:text-3xl">
                  {card.meaning || (
                    <span className="italic text-stone-600">{t.noMeaning}</span>
                  )}
                </h2>
                {card.context && (
                  <p className="mx-auto mt-4 max-w-xl text-base leading-relaxed text-stone-700 sm:text-lg">
                    “<MaskedContext context={card.context} word={card.word} />”
                  </p>
                )}
              </>
            ) : (
              <>
                <div className="inline-flex flex-wrap items-center justify-center gap-2">
                  <h2 className="nw-headword text-3xl font-bold text-stone-900 sm:text-4xl">
                    {card.word}
                  </h2>
                  {speechAvailable && (
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        tabIndex={isFlipped ? -1 : 0}
                        onClick={(e) => handleSpeak(e, 0.95)}
                        aria-label={t.pronounceAria(card.word)}
                        title={t.pronounceTitle}
                        className={`inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${
                          speakingKind === 'word'
                            ? 'border-blue-600 bg-blue-700 text-white shadow-xs'
                            : 'border-stone-200 bg-[#FAF8F4] text-blue-700 hover:border-blue-200 hover:bg-blue-50 hover:text-blue-800'
                        }`}
                      >
                        <Volume2 className="h-4.5 w-4.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        tabIndex={isFlipped ? -1 : 0}
                        onClick={(e) => handleSpeak(e, 0.7)}
                        aria-label={t.slowPronounceAria(card.word)}
                        title={t.slowPronounceTitle}
                        className={`inline-flex h-8 cursor-pointer items-center justify-center rounded-full border px-2 font-mono text-[11px] font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${
                          speakingKind === 'slow'
                            ? 'border-blue-600 bg-blue-700 text-white'
                            : 'border-stone-200 bg-[#FAF8F4] text-stone-600 hover:border-blue-200 hover:bg-blue-50 hover:text-blue-800'
                        }`}
                      >
                        0.7×
                      </button>
                    </div>
                  )}
                </div>
                <div className="mt-2 flex min-h-[24px] flex-wrap items-center justify-center gap-2">
                  <PartOfSpeechBadge
                    partOfSpeech={card.partOfSpeech}
                    uiLang={uiLang}
                    size="md"
                  />
                  <PhoneticBadge
                    word={card.word}
                    phonetic={card.phonetic}
                    lang={lang}
                    uiLang={uiLang}
                    size="lg"
                  />
                </div>
                <p className="mx-auto mt-4 max-w-xl text-base leading-relaxed text-stone-700 sm:text-lg">
                  {showStructure && canToggleStructure ? (
                    <ColoredContext
                      context={card.context}
                      word={card.word}
                      uiLang={uiLang}
                      showStructure
                      showLegend
                    />
                  ) : (
                    <>
                      “<HighlightedContext context={card.context} word={card.word} uiLang={uiLang} />”
                    </>
                  )}
                </p>
                {speechAvailable && card.context && (
                  <div className="mt-2.5 flex justify-center">
                    <button
                      type="button"
                      tabIndex={isFlipped ? -1 : 0}
                      onClick={handleSpeakContext}
                      aria-label={t.speakContextAria}
                      className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 ${
                        speakingKind === 'context'
                          ? 'border-blue-600 bg-blue-700 text-white'
                          : 'border-stone-200 bg-[#FAF8F4] text-stone-600 hover:border-blue-200 hover:bg-blue-50 hover:text-blue-800'
                      }`}
                    >
                      <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t.speakContextBtn}</span>
                    </button>
                  </div>
                )}
              </>
            )}
          </div>

          <div className="flex justify-center">
            <button
              type="button"
              tabIndex={isFlipped ? -1 : 0}
              onClick={onFlip}
              aria-label={t.flipBackAria}
              className="inline-flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium text-stone-600 transition-colors hover:bg-stone-100 hover:text-stone-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
            >
              <RotateCw className="h-3.5 w-3.5 text-blue-700" aria-hidden="true" />
              <span>
                {t.clickOrSpacePrefix}{' '}
                <kbd className="rounded border border-stone-300 bg-stone-100 px-1.5 py-0.5 font-mono text-[11px] text-stone-700">
                  Space
                </kbd>{' '}
                {t.clickOrSpaceSuffix}
              </span>
            </button>
          </div>
        </section>

        {/* Back Face */}
        <section
          aria-hidden={!isFlipped}
          className={`flashcard-face flashcard-face-back col-start-1 row-start-1 flex min-w-0 flex-col justify-between rounded-2xl border border-stone-200 bg-[#FDFBF7] p-6 shadow-sm sm:p-8 ${
            !isFlipped ? 'pointer-events-none' : ''
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-stone-600">
            <span className="inline-flex items-center gap-1 rounded-full bg-blue-700 px-2.5 py-1 font-semibold text-white">
              {hideWordOnFront ? t.reverseBackBadge : t.backBadge}
            </span>
            <div className="flex items-center gap-2">
              {canToggleStructure && (
                <button
                  type="button"
                  tabIndex={!isFlipped ? -1 : 0}
                  onClick={handleToggleStructure}
                  aria-pressed={showStructure}
                  title={showStructure ? t.structureOnTitle : t.structureOffTitle}
                  className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ring-inset transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 ${
                    showStructure
                      ? 'bg-blue-50 text-blue-800 ring-blue-200'
                      : 'bg-white text-stone-600 ring-stone-200 hover:bg-stone-100 hover:text-stone-900'
                  }`}
                >
                  <Palette className="h-3 w-3" aria-hidden="true" />
                  <span>{t.structureToggleLabel}</span>
                </button>
              )}
              {onQuickEdit && (
                <button
                  type="button"
                  tabIndex={!isFlipped ? -1 : 0}
                  onClick={handleQuickEditClick}
                  aria-label={t.editCardAria}
                  title={t.editCardAria}
                  className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-stone-200 bg-white text-stone-600 transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-blue-800 focus-visible:outline-2 focus-visible:outline-blue-700"
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
              <span className="nw-tabular">
                {uiLang === 'en'
                  ? `Interval: ${card.interval ?? 0}d · Next: ${card.nextReviewDate || t.today}`
                  : `Chu kỳ: ${card.interval ?? 0} ngày · Kế tiếp: ${card.nextReviewDate || t.today}`}
              </span>
            </div>
          </div>

          <div className="my-auto py-4 text-center">
            <div className="inline-flex flex-wrap items-center justify-center gap-2">
              <p
                className={`nw-headword font-bold tracking-tight ${
                  hideWordOnFront
                    ? 'text-3xl text-stone-900 sm:text-4xl'
                    : 'text-base text-blue-800'
                }`}
              >
                {card.word}
              </p>
              {speechAvailable && (
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    tabIndex={!isFlipped ? -1 : 0}
                    onClick={(e) => handleSpeak(e, 0.95)}
                    aria-label={t.pronounceAria(card.word)}
                    title={t.pronounceTitle}
                    className={`inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${
                      speakingKind === 'word'
                        ? 'border-blue-600 bg-blue-700 text-white shadow-xs'
                        : 'border-stone-200 bg-white text-blue-700 hover:border-blue-200 hover:bg-blue-50 hover:text-blue-800'
                    }`}
                  >
                    <Volume2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    tabIndex={!isFlipped ? -1 : 0}
                    onClick={(e) => handleSpeak(e, 0.7)}
                    aria-label={t.slowPronounceAria(card.word)}
                    title={t.slowPronounceTitle}
                    className={`inline-flex h-7 cursor-pointer items-center justify-center rounded-full border px-2 font-mono text-[11px] font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${
                      speakingKind === 'slow'
                        ? 'border-blue-600 bg-blue-700 text-white'
                        : 'border-stone-200 bg-white text-stone-600 hover:border-blue-200 hover:bg-blue-50 hover:text-blue-800'
                    }`}
                  >
                    0.7×
                  </button>
                </div>
              )}
            </div>
            <div className="mt-1 flex flex-wrap items-center justify-center gap-1.5">
              <PartOfSpeechBadge
                partOfSpeech={card.partOfSpeech}
                uiLang={uiLang}
                size="sm"
              />
              <PhoneticBadge
                word={card.word}
                phonetic={card.phonetic}
                lang={lang}
                uiLang={uiLang}
                size={hideWordOnFront ? 'md' : 'sm'}
              />
            </div>
            <h2
              className={`mt-2.5 font-bold ${
                hideWordOnFront
                  ? 'text-lg text-stone-700 sm:text-xl'
                  : 'text-2xl text-stone-900 sm:text-3xl'
              }`}
            >
              {card.meaning || (
                <span className="italic text-stone-600">{t.noMeaning}</span>
              )}
            </h2>

            {card.context && (
              <div className="mx-auto mt-4 max-w-xl space-y-2">
                <p className="rounded-xl bg-white px-4 py-3 text-sm leading-relaxed text-stone-700 ring-1 ring-stone-200/80 sm:text-base">
                  {showStructure && canToggleStructure ? (
                    <ColoredContext
                      context={card.context}
                      word={card.word}
                      uiLang={uiLang}
                      showStructure
                      showLegend
                    />
                  ) : (
                    <HighlightedContext
                      context={card.context}
                      word={card.word}
                      uiLang={uiLang}
                    />
                  )}
                </p>
                {speechAvailable && (
                  <button
                    type="button"
                    tabIndex={!isFlipped ? -1 : 0}
                    onClick={handleSpeakContext}
                    aria-label={t.speakContextAria}
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 ${
                      speakingKind === 'context'
                        ? 'border-blue-600 bg-blue-700 text-white'
                        : 'border-stone-200 bg-white text-stone-600 hover:border-blue-200 hover:bg-blue-50 hover:text-blue-800'
                    }`}
                  >
                    <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t.speakContextBtn}</span>
                  </button>
                )}
              </div>
            )}

            <CollocationChips
              word={card.word}
              partOfSpeech={card.partOfSpeech}
              lang={lang}
              uiLang={uiLang}
              className="mt-4"
            />

            {onCompareNuance && (
              <div className="mt-3 flex justify-center">
                <button
                  type="button"
                  tabIndex={!isFlipped ? -1 : 0}
                  onClick={(e) => {
                    e.stopPropagation();
                    onCompareNuance(card);
                  }}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-stone-200 bg-white px-3 py-1 text-xs font-semibold text-blue-700 hover:border-blue-200 hover:bg-blue-50"
                >
                  <GitCompareArrows className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{getTranslations(uiLang).review.compareNuanceBtn}</span>
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-stone-200/80 pt-3 text-xs text-stone-600">
            {safeUrl ? (
              <a
                href={safeUrl}
                target="_blank"
                rel="noopener noreferrer"
                tabIndex={!isFlipped ? -1 : 0}
                onClick={(e) => e.stopPropagation()}
                className="inline-flex max-w-full items-center gap-1.5 truncate font-medium text-blue-700 hover:text-blue-900 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
              >
                <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{safeUrl}</span>
              </a>
            ) : (
              <span className="text-stone-600">{t.noSource}</span>
            )}
            <button
              type="button"
              tabIndex={!isFlipped ? -1 : 0}
              onClick={onFlip}
              aria-label={t.flipFrontAria}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 font-medium text-stone-600 transition-colors hover:bg-stone-200/60 hover:text-stone-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
            >
              <RotateCw className="h-3 w-3" aria-hidden="true" />
              <span>{t.spaceFlipBack}</span>
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
