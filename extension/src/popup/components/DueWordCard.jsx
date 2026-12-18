import { memo, useMemo } from 'react';
import { Volume2 } from 'lucide-react';
import PopupPhonetic from './PopupPhonetic';
import { getPosInfo, parsePartOfSpeech } from '../../utils/partOfSpeech';
import { RATING, previewNextIntervals } from '../../utils/sm2';

const RATE_BUTTONS = [
  {
    quality: RATING.AGAIN,
    labelKey: 'rateAgain',
    cls: 'border-rose-200 bg-rose-50/80 text-rose-800 hover:bg-rose-100 hover:border-rose-300',
  },
  {
    quality: RATING.HARD,
    labelKey: 'rateHard',
    cls: 'border-amber-200 bg-amber-50/80 text-amber-900 hover:bg-amber-100 hover:border-amber-300',
  },
  {
    quality: RATING.GOOD,
    labelKey: 'rateGood',
    cls: 'border-blue-200 bg-blue-50/80 text-blue-800 hover:bg-blue-100 hover:border-blue-300',
  },
  {
    quality: RATING.EASY,
    labelKey: 'rateEasy',
    cls: 'border-emerald-200 bg-emerald-50/80 text-emerald-800 hover:bg-emerald-100 hover:border-emerald-300',
  },
];

const DueWordCard = memo(function DueWordCard({
  item,
  isRevealed,
  speechAvailable,
  isSpeaking,
  sheetLang,
  uiLang,
  t,
  onToggleReveal,
  onSpeak,
  onRate,
}) {
  const rep = Number(item.repetition) || 0;
  const posTags = parsePartOfSpeech(item.partOfSpeech);
  const intervalPreviews = useMemo(
    () => (isRevealed ? previewNextIntervals(item, uiLang) : null),
    [isRevealed, item, uiLang]
  );

  const handleCardClick = (e) => {
    if (e.target.closest('button')) return;
    onToggleReveal(item.id);
  };

  return (
    <article
      onClick={handleCardClick}
      className="nw-due-card w-full cursor-pointer rounded-xl border border-stone-200/90 bg-white p-3 text-left shadow-2xs transition-transform duration-100 hover:border-stone-300 hover:bg-[#FDFBF7] active:scale-[0.99]"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => onToggleReveal(item.id)}
            aria-expanded={isRevealed}
            className="nw-headword truncate rounded text-left text-base font-bold text-stone-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
          >
            {item.word}
          </button>
          {speechAvailable && (
            <button
              type="button"
              onClick={(e) => onSpeak(e, item)}
              aria-label={t.pronounceAria(item.word)}
              className={`inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 ${
                isSpeaking
                  ? 'border-blue-600 bg-blue-700 text-white'
                  : 'border-stone-200 bg-[#FAF8F4] text-blue-700 hover:border-blue-200 hover:bg-blue-50 hover:text-blue-800'
              }`}
            >
              <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
        <span
          className={`nw-tabular shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
            rep === 0
              ? 'bg-amber-100 text-amber-950'
              : 'bg-stone-100 text-stone-700'
          }`}
        >
          {rep === 0 ? t.newBadge : t.repBadge(rep)}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <PopupPhonetic
          word={item.word}
          phonetic={item.phonetic}
          lang={sheetLang}
          stressBadge={t.stressBadge}
        />
        {posTags.length > 0 && (
          <span className="mt-1 inline-flex flex-wrap items-center gap-1">
            {posTags.map((tag) => {
              const info = getPosInfo(tag, uiLang);
              return (
                <span
                  key={tag}
                  title={info.label}
                  className={`inline-flex items-center rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none ring-1 ring-inset ${info.badgeClass}`}
                >
                  {info.abbr}
                </span>
              );
            })}
          </span>
        )}
      </div>

      <div className="mt-1.5">
        {isRevealed ? (
          <div className="nw-reveal-in">
            <p className="text-xs font-semibold text-blue-800">
              {item.meaning || (
                <span className="italic font-normal text-stone-600">
                  {t.noMeaning}
                </span>
              )}
            </p>
            {item.context && (
              <p className="mt-1.5 line-clamp-2 text-[11px] italic leading-relaxed text-stone-600">
                “{item.context}”
              </p>
            )}
            {onRate && intervalPreviews && (
              <div
                role="group"
                aria-label={t.rateGroupAria(item.word)}
                className="mt-2.5 grid grid-cols-4 gap-1 border-t border-stone-100 pt-2"
              >
                {RATE_BUTTONS.map((btn) => (
                  <button
                    key={btn.quality}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRate(item, btn.quality);
                    }}
                    className={`flex cursor-pointer flex-col items-center justify-center rounded-lg border px-1 py-1 text-center transition-colors active:scale-95 focus-visible:outline-2 focus-visible:outline-blue-700 ${btn.cls}`}
                  >
                    <span className="text-[11px] leading-tight font-semibold">
                      {t[btn.labelKey]}
                    </span>
                    <span className="nw-tabular mt-0.5 text-[9px] leading-none opacity-80">
                      {intervalPreviews[btn.quality]}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <span className="inline-block rounded-md border border-stone-200 bg-[#FAF8F4] px-2 py-0.5 text-[11px] font-medium text-stone-700">
            {t.tapToReveal}
          </span>
        )}
      </div>
    </article>
  );
});

export default DueWordCard;
