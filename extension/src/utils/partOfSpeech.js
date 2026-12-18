/**
 * Part of Speech (POS) parser & badge styles (synced with web-app/src/utils/partOfSpeech.js).
 */

export const POS_META = {
  n: {
    abbr: 'n',
    en: 'Noun',
    vi: 'Danh từ',
    badgeClass: 'bg-sky-50 text-sky-800 ring-sky-200/80',
  },
  v: {
    abbr: 'v',
    en: 'Verb',
    vi: 'Động từ',
    badgeClass: 'bg-emerald-50 text-emerald-800 ring-emerald-200/80',
  },
  adj: {
    abbr: 'adj',
    en: 'Adjective',
    vi: 'Tính từ',
    badgeClass: 'bg-violet-50 text-violet-800 ring-violet-200/80',
  },
  adv: {
    abbr: 'adv',
    en: 'Adverb',
    vi: 'Trạng từ',
    badgeClass: 'bg-amber-50 text-amber-900 ring-amber-200/80',
  },
  prep: {
    abbr: 'prep',
    en: 'Preposition',
    vi: 'Giới từ',
    badgeClass: 'bg-teal-50 text-teal-800 ring-teal-200/80',
  },
  conj: {
    abbr: 'conj',
    en: 'Conjunction',
    vi: 'Liên từ',
    badgeClass: 'bg-rose-50 text-rose-800 ring-rose-200/80',
  },
  pron: {
    abbr: 'pron',
    en: 'Pronoun',
    vi: 'Đại từ',
    badgeClass: 'bg-indigo-50 text-indigo-800 ring-indigo-200/80',
  },
  interj: {
    abbr: 'interj',
    en: 'Interjection',
    vi: 'Thán từ',
    badgeClass: 'bg-orange-50 text-orange-800 ring-orange-200/80',
  },
  det: {
    abbr: 'det',
    en: 'Determiner',
    vi: 'Hạn định từ',
    badgeClass: 'bg-stone-100 text-stone-700 ring-stone-200/80',
  },
};

const ALIAS_MAP = {
  noun: 'n',
  verb: 'v',
  adjective: 'adj',
  adverb: 'adv',
  preposition: 'prep',
  conjunction: 'conj',
  pronoun: 'pron',
  interjection: 'interj',
  exclamation: 'interj',
  determiner: 'det',
  article: 'det',
};

export function parsePartOfSpeech(raw) {
  if (!raw) return [];
  const parts = String(raw)
    .split(/[,;/|]+/)
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);

  const unique = [];
  for (const part of parts) {
    const key = ALIAS_MAP[part] || part;
    if (!unique.includes(key)) {
      unique.push(key);
    }
    if (unique.length >= 4) break;
  }
  return unique;
}

export function normalizePartOfSpeech(raw) {
  return parsePartOfSpeech(raw).join(', ');
}

export function getPosInfo(code, uiLang = 'vi') {
  const key = ALIAS_MAP[String(code || '').toLowerCase()] || String(code || '').toLowerCase();
  const meta = POS_META[key];
  if (meta) {
    return {
      abbr: meta.abbr,
      label: uiLang === 'en' ? meta.en : `${meta.vi} (${meta.en})`,
      badgeClass: meta.badgeClass,
    };
  }
  return {
    abbr: key,
    label: key,
    badgeClass: 'bg-stone-100 text-stone-700 ring-stone-200/80',
  };
}
