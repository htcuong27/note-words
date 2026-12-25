import { RefreshCw, Zap } from 'lucide-react';
import LootCard from './LootCard';

export default function ArticleBattleView({
  loot,
  lootWordSet,
  sheetLang,
  pageIndexStats,
  rescanning = false,
  t,
  onRescan,
  onSaveToDb,
  onDeleteItem,
  onExpandPhrase,
  onQuickSaveRelated,
  onScrollToEcho,
}) {
  const hasStats =
    pageIndexStats &&
    (pageIndexStats.paragraphCount > 0 || pageIndexStats.tokenCount > 0);

  if (!Array.isArray(loot) || loot.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center px-3 py-10 text-center">
        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-blue-200 bg-blue-50 text-blue-700 shadow-2xs">
          <Zap className="h-6 w-6" aria-hidden="true" />
        </div>
        <h2 className="nw-headword text-base font-bold text-stone-900">
          {t.articleEmptyTitle}
        </h2>
        <p className="mt-1.5 max-w-[280px] text-xs leading-relaxed text-stone-600">
          {t.articleEmptyDesc}
        </p>
        <p className="mt-3 rounded-lg bg-stone-100/90 px-2.5 py-1.5 text-[11px] font-medium text-stone-600">
          {t.articleHintAlt}
        </p>

        {hasStats && (
          <p className="nw-tabular mt-3 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-800">
            {t.pageIndexedStats(pageIndexStats.paragraphCount, pageIndexStats.tokenCount)}
          </p>
        )}

        {typeof onRescan === 'function' && (
          <button
            type="button"
            onClick={onRescan}
            disabled={rescanning}
            className="mt-3 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-[11px] font-semibold text-stone-700 hover:bg-stone-50 disabled:cursor-wait disabled:opacity-70"
          >
            <RefreshCw
              className={`h-3 w-3 ${rescanning ? 'animate-spin text-blue-700' : ''}`}
              aria-hidden="true"
            />
            {rescanning ? t.rescanning : t.rescanPage}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2 rounded-lg border border-stone-200/80 bg-white/80 px-2.5 py-1.5 text-[10px]">
        <span className="nw-tabular truncate font-medium text-stone-600">
          {hasStats
            ? t.pageIndexedStats(pageIndexStats.paragraphCount, pageIndexStats.tokenCount)
            : rescanning
              ? t.rescanning
              : t.modeArticle}
        </span>
        {typeof onRescan === 'function' && (
          <button
            type="button"
            onClick={onRescan}
            disabled={rescanning}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-stone-200 bg-white px-2 py-0.5 font-semibold text-stone-700 hover:bg-stone-50 disabled:cursor-wait disabled:opacity-70"
          >
            <RefreshCw
              className={`h-2.5 w-2.5 ${rescanning ? 'animate-spin text-blue-700' : ''}`}
              aria-hidden="true"
            />
            {rescanning ? t.rescanning : t.rescanPage}
          </button>
        )}
      </div>

      {loot.map((item) => (
        <LootCard
          key={item.captureId}
          item={item}
          sheetLang={sheetLang}
          lootWordSet={lootWordSet}
          t={t}
          onSaveToDb={onSaveToDb}
          onDeleteItem={onDeleteItem}
          onExpandPhrase={onExpandPhrase}
          onQuickSaveRelated={onQuickSaveRelated}
          onScrollToEcho={onScrollToEcho}
        />
      ))}
    </div>
  );
}
