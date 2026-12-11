import { memo } from 'react';
import { getPosInfo, parsePartOfSpeech } from '../utils/partOfSpeech';

const PartOfSpeechBadge = memo(function PartOfSpeechBadge({
  partOfSpeech,
  uiLang = 'vi',
  size = 'sm',
  className = '',
}) {
  const tags = parsePartOfSpeech(partOfSpeech);
  if (tags.length === 0) return null;

  const sizeClass =
    size === 'md'
      ? 'px-2 py-0.5 text-xs'
      : 'px-1.5 py-0.5 text-[11px] leading-tight';

  return (
    <span
      className={`inline-flex flex-wrap items-center gap-1 ${className}`.trim()}
    >
      {tags.map((tag) => {
        const info = getPosInfo(tag, uiLang);
        return (
          <span
            key={tag}
            title={info.label}
            className={`inline-flex items-center rounded-md font-mono font-semibold tracking-tight ring-1 ring-inset ${sizeClass} ${info.badgeClass}`}
          >
            {info.abbr}
          </span>
        );
      })}
    </span>
  );
});

export default PartOfSpeechBadge;
