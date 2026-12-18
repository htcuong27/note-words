import { useEffect, useState } from 'react';
import { api } from '../utils/tauriApi';
import { getT } from '../utils/i18n';

// Module-level cache to prevent redundant Tauri IPC calls across re-renders/filters
const phoneticCache = new Map();
const MAX_CACHE_ENTRIES = 1000;

function setCacheEntry(key, value) {
  if (phoneticCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = phoneticCache.keys().next().value;
    if (oldestKey !== undefined) phoneticCache.delete(oldestKey);
  }
  phoneticCache.set(key, value);
}

export function getCachedPhoneticIpa(ipa) {
  const trimmed = String(ipa || '').trim();
  if (!trimmed) return null;
  return phoneticCache.get(`ipa:${trimmed}`) ?? null;
}

export function primePhoneticCache(batchMap) {
  if (!batchMap || typeof batchMap !== 'object') return;
  for (const [ipa, info] of Object.entries(batchMap)) {
    const trimmed = String(ipa || '').trim();
    if (trimmed && info) {
      setCacheEntry(`ipa:${trimmed}`, info);
    }
  }
}

export default function PhoneticBadge({
  word,
  phonetic = '',
  lang = 'English',
  uiLang = 'vi',
  compact = false,
}) {
  const trimmed = String(phonetic || '').trim();
  const cacheKey = trimmed ? `ipa:${trimmed}` : word && lang === 'English' ? `word:${word.toLowerCase()}` : '';
  const [info, setInfo] = useState(() => (cacheKey ? phoneticCache.get(cacheKey) ?? null : null));
  const t = getT(uiLang);

  useEffect(() => {
    if (!cacheKey) {
      setInfo(null);
      return;
    }
    if (phoneticCache.has(cacheKey)) {
      setInfo(phoneticCache.get(cacheKey));
      return;
    }

    let cancelled = false;
    const promise = trimmed
      ? api.analyzePhonetic(trimmed)
      : api.lookupPhonetic(word, lang);

    promise
      .then((res) => {
        setCacheEntry(cacheKey, res || null);
        if (!cancelled) setInfo(res || null);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [cacheKey, trimmed, word, lang]);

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
