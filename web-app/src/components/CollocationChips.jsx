import { useEffect, useState } from 'react';
import { getTranslations } from '../utils/i18n';
import { fetchCollocations } from '../utils/synonyms';

export default function CollocationChips({
  word,
  partOfSpeech = '',
  lang = 'English',
  uiLang = 'vi',
  className = '',
}) {
  const [items, setItems] = useState([]);
  const isEnglish =
    String(lang || 'English').trim().toLowerCase() === 'english' ||
    String(lang || '').trim().toLowerCase() === 'en';

  useEffect(() => {
    const cleaned = String(word || '').trim();
    if (!isEnglish || !cleaned) {
      setItems([]);
      return;
    }

    let cancelled = false;
    fetchCollocations(cleaned, { partOfSpeech })
      .then((res) => {
        if (cancelled) return;
        const list = Array.isArray(res)
          ? res
          : Array.isArray(res?.collocations)
            ? res.collocations
            : [];
        setItems(
          list
            .map((entry) => (typeof entry === 'string' ? entry : entry?.phrase || entry?.word || ''))
            .filter(Boolean)
            .slice(0, 5)
        );
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      });

    return () => {
      cancelled = true;
    };
  }, [word, partOfSpeech, isEnglish]);

  if (!isEnglish || items.length === 0) return null;

  const t = getTranslations(uiLang).collocations;

  return (
    <div className={`flex flex-wrap items-center justify-center gap-1.5 ${className}`}>
      <span className="text-[11px] font-semibold tracking-wide text-stone-500 uppercase">
        {t.label}:
      </span>
      {items.map((phrase) => (
        <span
          key={phrase}
          className="inline-flex items-center rounded-full border border-stone-200 bg-white px-2.5 py-0.5 text-xs font-medium text-stone-700"
        >
          {phrase}
        </span>
      ))}
    </div>
  );
}
