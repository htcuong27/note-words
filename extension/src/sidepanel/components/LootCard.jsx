import { useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  Database,
  Link2,
  Loader2,
  Play,
  Plus,
  Sparkles,
  Star,
  Trash2,
  Volume2,
} from 'lucide-react';
import { formatTimestamp } from '../i18n';
import { speakWord } from '../../utils/speech';

export default function LootCard({
  item,
  sheetLang,
  lootWordSet,
  t,
  onSaveToDb,
  onDeleteItem,
  onExpandPhrase,
  onQuickSaveRelated,
  onScrollToEcho,
  onJumpToVideoTime,
}) {
  const [expanding, setExpanding] = useState(false);
  const [savingDb, setSavingDb] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [addingTermKey, setAddingTermKey] = useState('');

  const handleSpeak = () => {
    if (item?.word) {
      speakWord(item.word, sheetLang || 'English');
    }
  };

  const handleExpandClick = async () => {
    if (!item?.phraseSuggestion?.phrase || expanding) return;
    setExpanding(true);
    try {
      await onExpandPhrase?.(item, item.phraseSuggestion.phrase);
    } finally {
      setExpanding(false);
    }
  };

  const handleSaveClick = async () => {
    if (savingDb || !onSaveToDb) return;
    setSavingDb(true);
    try {
      await onSaveToDb(item);
    } finally {
      setSavingDb(false);
    }
  };

  const handleDeleteClick = async () => {
    if (deleting || !onDeleteItem) return;
    setDeleting(true);
    try {
      await onDeleteItem(item);
    } finally {
      setDeleting(false);
    }
  };

  const handleRelatedClick = async (payload, key) => {
    if (!onQuickSaveRelated || addingTermKey) return;
    setAddingTermKey(key);
    try {
      await onQuickSaveRelated(payload);
    } finally {
      setAddingTermKey('');
    }
  };

  const isVideoItem =
    item.sourceType === 'video' &&
    item.timestampSec !== null &&
    item.timestampSec !== undefined;
  const echoes = Array.isArray(item.inArticleEchoes) ? item.inArticleEchoes : [];
  const similar = Array.isArray(item.similarExpressions) ? item.similarExpressions : [];

  const isSaved = item.status === 'saved' && !item.duplicate;
  const isDuplicate = item.status === 'duplicate' || Boolean(item.duplicate);
  const isError = item.status === 'error';
  const isLoadingMeta = item.status === 'loading' || item.status === 'saving';
  const canSaveToDb = !isSaved && !isDuplicate && !savingDb && item.status !== 'saving';

  return (
    <article
      className={`nw-loot-in rounded-xl border bg-white p-3 shadow-2xs transition-colors ${
        isError
          ? 'border-rose-300 bg-rose-50/20'
          : isDuplicate
            ? 'border-amber-200/90'
            : 'border-stone-200/90 hover:border-stone-300'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="nw-headword text-base font-bold leading-tight text-stone-900 break-words">
              {item.word}
            </h3>
            {item.partOfSpeech && (
              <span className="rounded-md bg-blue-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-blue-800">
                {item.partOfSpeech.split(/[,;/|]+/)[0].trim()}
              </span>
            )}
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {item.phonetic && (
              <span className="font-mono text-[11px] text-stone-500">
                {item.phonetic}
              </span>
            )}
            {isVideoItem && (
              <button
                type="button"
                onClick={() => onJumpToVideoTime?.(item.timestampSec)}
                title={t.jumpToTime(formatTimestamp(item.timestampSec))}
                className="nw-tabular inline-flex cursor-pointer items-center gap-1 rounded-full bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-700 hover:bg-rose-100"
              >
                <Play className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
                {formatTimestamp(item.timestampSec)}
              </button>
            )}

            {/* Status badges */}
            {isLoadingMeta && (
              <span className="inline-flex items-center gap-1 rounded-full bg-stone-100 px-1.5 py-0.5 text-[10px] font-medium text-stone-600">
                <Loader2 className="h-2.5 w-2.5 animate-spin" aria-hidden="true" />
                {item.status === 'saving' ? t.savingDbBtn : t.loadingBadge}
              </span>
            )}
            {isSaved && item.queued && (
              <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                {t.queuedBadge}
              </span>
            )}
            {isSaved && !item.queued && (
              <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 ring-1 ring-emerald-200">
                <Check className="h-2.5 w-2.5" aria-hidden="true" />
                {t.savedDbBadge}
              </span>
            )}
            {isDuplicate && !item.queued && (
              <span className="rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 ring-1 ring-amber-200">
                {t.duplicateDbBadge}
              </span>
            )}
            {!isLoadingMeta && !isSaved && !isDuplicate && !isError && (
              <span className="rounded-full bg-stone-100 px-1.5 py-0.5 text-[10px] font-medium text-stone-600">
                {t.draftBadge}
              </span>
            )}
          </div>
        </div>

        {/* Action buttons: Save to DB + Speak + Delete */}
        <div className="flex shrink-0 items-center gap-1">
          {(canSaveToDb || savingDb) && (
            <button
              type="button"
              onClick={handleSaveClick}
              disabled={savingDb}
              className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 text-[10px] font-bold text-white transition-colors disabled:cursor-wait disabled:opacity-70 focus-visible:outline-2 focus-visible:outline-blue-700 ${
                isError
                  ? 'bg-rose-600 hover:bg-rose-700'
                  : 'bg-blue-700 hover:bg-blue-800'
              }`}
            >
              {savingDb ? (
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              ) : (
                <Database className="h-3 w-3" aria-hidden="true" />
              )}
              <span>
                {savingDb
                  ? t.savingDbBtn
                  : isError
                    ? t.retrySaveBtn
                    : t.saveToDbBtn}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={handleSpeak}
            title={t.pronounceTooltip(item.word)}
            aria-label={t.pronounceTooltip(item.word)}
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-stone-200 bg-stone-50 text-blue-700 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-700"
          >
            <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={handleDeleteClick}
            disabled={deleting}
            title={t.deleteWordTooltip(item.word)}
            aria-label={t.deleteWordTooltip(item.word)}
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-stone-200 bg-stone-50 text-stone-500 transition-colors hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 disabled:cursor-wait disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-rose-600"
          >
            {deleting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {item.meaning ? (
        <p className="mt-1.5 text-[13px] font-semibold leading-snug text-blue-800">
          {item.meaning}
        </p>
      ) : isLoadingMeta ? (
        <div className="mt-1.5 h-3.5 w-3/4 animate-pulse rounded bg-stone-200/80" />
      ) : null}

      {isError && item.error && (
        <div className="mt-1.5 flex items-start gap-1 rounded-lg bg-rose-50 px-2 py-1 text-[11px] font-medium text-rose-800">
          <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
          <span className="break-words">{item.error}</span>
        </div>
      )}

      {item.context && item.context.toLowerCase() !== item.word.toLowerCase() && (
        <p className="mt-1.5 line-clamp-2 text-[11px] italic leading-relaxed text-stone-600">
          “{item.context}”
        </p>
      )}

      {item.phraseSuggestion?.phrase &&
        item.phraseSuggestion.phrase.toLowerCase() !== item.word.toLowerCase() && (
          <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-blue-200/80 bg-blue-50/70 px-2 py-1.5">
            <div className="flex min-w-0 items-center gap-1 text-[11px] text-blue-900">
              <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-blue-700" aria-hidden="true" />
              <span className="truncate">
                <span className="text-blue-700/80">{t.expandPhraseLabel} </span>
                <strong className="font-semibold">“{item.phraseSuggestion.phrase}”</strong>
              </span>
            </div>
            <button
              type="button"
              onClick={handleExpandClick}
              disabled={expanding}
              className="shrink-0 cursor-pointer rounded-md bg-blue-700 px-2 py-0.5 text-[10px] font-bold text-white hover:bg-blue-800 disabled:opacity-60"
            >
              {expanding ? t.expanding : t.expandPhraseBtn}
            </button>
          </div>
        )}

      {echoes.length > 0 && (
        <div className="mt-2 border-t border-stone-100 pt-2">
          <div className="mb-1 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-stone-500">
            <Link2 className="h-3 w-3" aria-hidden="true" />
            {t.inArticleTitle}
          </div>
          <div className="flex flex-wrap gap-1">
            {echoes.map((echo) => {
              const key = `echo:${echo.term.toLowerCase()}`;
              const inLoot = lootWordSet?.has(echo.term.toLowerCase());
              const isBusy = addingTermKey === key;
              return (
                <span
                  key={`${echo.term}-${echo.paragraphIdx}`}
                  className="inline-flex items-center overflow-hidden rounded-full border border-emerald-200 bg-emerald-50/70 text-[11px] text-emerald-900"
                >
                  <button
                    type="button"
                    onClick={() => onScrollToEcho?.(echo)}
                    title={echo.snippet || t.scrollToEchoTooltip(echo.surfaceForm)}
                    className="cursor-pointer px-2 py-0.5 font-medium hover:bg-emerald-100"
                  >
                    {echo.surfaceForm}
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() =>
                      handleRelatedClick(
                        {
                          word: echo.term,
                          context: echo.snippet || item.context,
                          sourceUrl: item.sourceUrl,
                          sourceType: item.sourceType,
                          inNotebook: false,
                        },
                        key
                      )
                    }
                    title={inLoot ? t.notifyAlreadyInLoot(echo.term) : t.quickSaveTooltip(echo.term)}
                    aria-label={t.quickSaveTooltip(echo.term)}
                    className="cursor-pointer border-l border-emerald-200 px-1.5 py-0.5 text-emerald-700 hover:bg-emerald-200/70 disabled:cursor-wait"
                  >
                    {isBusy ? (
                      <Loader2 className="h-2.5 w-2.5 animate-spin" aria-hidden="true" />
                    ) : inLoot ? (
                      <Check className="h-2.5 w-2.5" aria-hidden="true" />
                    ) : (
                      <Plus className="h-2.5 w-2.5" aria-hidden="true" />
                    )}
                  </button>
                </span>
              );
            })}
          </div>
        </div>
      )}

      {similar.length > 0 && (
        <div className="mt-2 border-t border-stone-100 pt-2">
          <div className="mb-1 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-stone-500">
            <Sparkles className="h-3 w-3" aria-hidden="true" />
            {t.similarTitle}
          </div>
          <div className="flex flex-wrap gap-1">
            {similar.map((sim) => {
              const key = `sim:${sim.term.toLowerCase()}`;
              const inLoot = lootWordSet?.has(sim.term.toLowerCase());
              const isBusy = addingTermKey === key;
              return (
                <button
                  key={sim.term}
                  type="button"
                  disabled={isBusy}
                  onClick={() =>
                    handleRelatedClick(
                      {
                        word: sim.term,
                        context: item.context,
                        sourceUrl: item.sourceUrl,
                        sourceType: item.sourceType,
                        inNotebook: Boolean(sim.inNotebook),
                        savedMeaning: sim.savedMeaning || '',
                      },
                      key
                    )
                  }
                  title={
                    sim.inNotebook
                      ? `${t.savedInNotebook}${sim.savedMeaning ? `: ${sim.savedMeaning}` : ''}`
                      : inLoot
                        ? t.notifyAlreadyInLoot(sim.term)
                        : t.quickSaveTooltip(sim.term)
                  }
                  className={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors disabled:cursor-wait ${
                    sim.inNotebook
                      ? 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                      : inLoot
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                        : 'border-stone-200 bg-stone-50 text-stone-700 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-900'
                  }`}
                >
                  {sim.inNotebook && (
                    <Star className="h-2.5 w-2.5 fill-amber-500 text-amber-500" aria-hidden="true" />
                  )}
                  <span>{sim.term}</span>
                  {isBusy ? (
                    <Loader2 className="h-2.5 w-2.5 animate-spin" aria-hidden="true" />
                  ) : inLoot ? (
                    <Check className="h-2.5 w-2.5 text-emerald-700" aria-hidden="true" />
                  ) : !sim.inNotebook ? (
                    <Plus className="h-2.5 w-2.5 opacity-70" aria-hidden="true" />
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </article>
  );
}
