import { memo } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Volume2 } from 'lucide-react';
import PopupPhonetic from './PopupPhonetic';
import { getPosInfo, parsePartOfSpeech } from '../../utils/partOfSpeech';

const DueWordCard = memo(function DueWordCard({
  item,
  isRevealed,
  speechAvailable,
  isSpeaking,
  sheetLang,
  t,
  onToggleReveal,
  onSpeak,
}) {
  const rep = Number(item.repetition) || 0;
  const posTags = parsePartOfSpeech(item.partOfSpeech);

  const handleCardClick = (e) => {
    if (e.target.closest('button')) return;
    onToggleReveal(item.id);
  };

  return (
    <motion.article
      onClick={handleCardClick}
      whileTap={{ scale: 0.99 }}
      className="nw-due-card w-full cursor-pointer rounded-xl border border-stone-200/90 bg-white p-3 text-left shadow-2xs transition-colors hover:border-stone-300 hover:bg-[#FDFBF7]"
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
              const info = getPosInfo(tag);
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
        <AnimatePresence mode="wait" initial={false}>
          {isRevealed ? (
            <motion.div
              key="revealed"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -3 }}
              transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            >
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
            </motion.div>
          ) : (
            <motion.span
              key="hidden"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.12 }}
              className="inline-block rounded-md border border-stone-200 bg-[#FAF8F4] px-2 py-0.5 text-[11px] font-medium text-stone-700"
            >
              {t.tapToReveal}
            </motion.span>
          )}
        </AnimatePresence>
      </div>
    </motion.article>
  );
});

export default DueWordCard;
