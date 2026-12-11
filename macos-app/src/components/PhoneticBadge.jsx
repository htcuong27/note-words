import { useEffect, useState } from 'react';
import { api } from '../utils/tauriApi';
import { getT } from '../utils/i18n';

export default function PhoneticBadge({
  word,
  phonetic = '',
  lang = 'English',
  uiLang = 'vi',
  compact = false,
}) {
  const [info, setInfo] = useState(null);
  const t = getT(uiLang);

  useEffect(() => {
    let cancelled = false;
    const trimmed = String(phonetic || '').trim();

    if (trimmed) {
      api
        .analyzePhonetic(trimmed)
        .then((res) => {
          if (!cancelled) setInfo(res);
        })
        .catch(() => {});
    } else if (word && lang === 'English') {
      api
        .lookupPhonetic(word, lang)
        .then((res) => {
          if (!cancelled) setInfo(res);
        })
        .catch(() => {});
    } else {
      setInfo(null);
    }

    return () => {
      cancelled = true;
    };
  }, [word, phonetic, lang]);

  if (!info || !info.ipa) return null;

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <span
        className={`font-mono tracking-tight text-stone-600 ${
          compact ? 'text-xs' : 'text-sm'
        }`}
      >
        {info.tokens.map((tok, i) => {
          if (tok.tokenType === 'primary') {
            return (
              <span
                key={i}
                className="rounded bg-blue-100/80 px-0.5 font-semibold text-blue-800"
              >
                {tok.text}
              </span>
            );
          }
          if (tok.tokenType === 'secondary') {
            return (
              <span
                key={i}
                className="rounded bg-amber-100/70 px-0.5 font-medium text-amber-900"
              >
                {tok.text}
              </span>
            );
          }
          return <span key={i}>{tok.text}</span>;
        })}
      </span>

      {info.primaryStressSyllable != null && (
        <span className="rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 text-[10px] font-semibold text-blue-800 nw-tabular">
          {t.phonetic.stressLabel(info.primaryStressSyllable)}
        </span>
      )}
    </span>
  );
}
