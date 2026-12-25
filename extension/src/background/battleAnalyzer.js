/**
 * Battle Mode Background Analyzer (MV3 Service Worker module)
 *
 * - Pure context phrase detector (`detectContextPhrase`) for phrasal verbs & idioms.
 * - Abort-aware Datamuse synonym/collocation lookup with bounded in-memory LRU cache.
 * - Intersects related terms with the tab's lightweight page index (`inArticleEchoes`)
 *   and cross-references the user's saved vocabulary (`similarExpressions`).
 *
 * Every network fetch accepts `signal` so tab navigation/close/pause aborts immediately.
 */

const DATAMUSE_CACHE_MAX = 200;
const DATAMUSE_CACHE_TTL_MS = 15 * 60 * 1000;
const datamuseCache = new Map();

const PHRASAL_PARTICLES = new Set([
  'up',
  'down',
  'out',
  'in',
  'on',
  'off',
  'over',
  'away',
  'back',
  'through',
  'into',
  'onto',
  'across',
  'along',
  'around',
  'about',
  'apart',
  'aside',
  'forward',
  'ahead',
  'after',
  'against',
  'for',
  'with',
  'to',
]);

const SHORT_PRONOUNS = new Set([
  'it',
  'them',
  'him',
  'her',
  'us',
  'me',
  'you',
  'this',
  'that',
  'one',
]);

const STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'and',
  'or',
  'but',
  'if',
  'then',
  'than',
  'when',
  'where',
  'while',
  'as',
  'at',
  'by',
  'for',
  'from',
  'in',
  'into',
  'of',
  'on',
  'to',
  'with',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'have',
  'has',
  'had',
  'do',
  'does',
  'did',
  'will',
  'would',
  'can',
  'could',
  'should',
  'may',
  'might',
  'must',
  'it',
  'its',
  'this',
  'that',
  'these',
  'those',
  'he',
  'she',
  'they',
  'we',
  'you',
  'i',
  'not',
  'no',
  'so',
  'too',
  'very',
]);

// Common multi-word idiomatic/prepositional frames (case-insensitive regexes)
const IDIOM_FRAME_PATTERNS = [
  { regex: /\btake\s+(?:a\s+)?(?:\w+\s+)?toll\s+on\b/i, kind: 'idiom' },
  { regex: /\bbear\s+the\s+(?:\w+\s+)?brunt\s+of\b/i, kind: 'idiom' },
  { regex: /\bshed\s+(?:\w+\s+)?light\s+on\b/i, kind: 'idiom' },
  { regex: /\bpave\s+the\s+way\s+for\b/i, kind: 'idiom' },
  { regex: /\bkeep\s+track\s+of\b/i, kind: 'idiom' },
  { regex: /\bcome\s+to\s+terms\s+with\b/i, kind: 'idiom' },
  { regex: /\bgive\s+rise\s+to\b/i, kind: 'idiom' },
  { regex: /\bplay\s+(?:a\s+)?(?:\w+\s+)?role\s+in\b/i, kind: 'idiom' },
  { regex: /\bmake\s+sense\s+of\b/i, kind: 'idiom' },
  { regex: /\bon\s+the\s+verge\s+of\b/i, kind: 'idiom' },
  { regex: /\bat\s+odds\s+with\b/i, kind: 'idiom' },
  { regex: /\bin\s+terms\s+of\b/i, kind: 'idiom' },
  { regex: /\bin\s+light\s+of\b/i, kind: 'idiom' },
  { regex: /\bas\s+a\s+result\s+of\b/i, kind: 'idiom' },
  { regex: /\bin\s+spite\s+of\b/i, kind: 'idiom' },
  { regex: /\bwith\s+regard\s+to\b/i, kind: 'idiom' },
  { regex: /\bon\s+behalf\s+of\b/i, kind: 'idiom' },
  { regex: /\btake\s+(?:\w+\s+)?advantage\s+of\b/i, kind: 'idiom' },
  { regex: /\bput\s+an\s+end\s+to\b/i, kind: 'idiom' },
  { regex: /\bget\s+rid\s+of\b/i, kind: 'idiom' },
  { regex: /\bkeep\s+an\s+eye\s+on\b/i, kind: 'idiom' },
  { regex: /\bfall\s+short\s+of\b/i, kind: 'idiom' },
  { regex: /\bsteer\s+clear\s+of\b/i, kind: 'idiom' },
  { regex: /\btake\s+for\s+granted\b/i, kind: 'idiom' },
  { regex: /\bout\s+of\s+the\s+question\b/i, kind: 'idiom' },
];

// High-signal phrasal verb bases to avoid over-suggesting random "verb + to/in"
const COMMON_PHRASAL_BASES = new Set([
  'shore',
  'prop',
  'bolster',
  'bring',
  'call',
  'carry',
  'catch',
  'check',
  'come',
  'cut',
  'deal',
  'draw',
  'drop',
  'end',
  'fall',
  'figure',
  'find',
  'follow',
  'get',
  'give',
  'go',
  'grow',
  'hand',
  'hang',
  'hold',
  'keep',
  'lay',
  'lead',
  'leave',
  'let',
  'look',
  'make',
  'move',
  'narrow',
  'pass',
  'pay',
  'phase',
  'pick',
  'play',
  'point',
  'pull',
  'push',
  'put',
  'ramp',
  'reach',
  'rule',
  'run',
  'scale',
  'set',
  'settle',
  'shake',
  'show',
  'shut',
  'sign',
  'slow',
  'sort',
  'spark',
  'speed',
  'spell',
  'stand',
  'start',
  'step',
  'stick',
  'stumble',
  'sum',
  'take',
  'talk',
  'tear',
  'think',
  'throw',
  'tie',
  'touch',
  'track',
  'turn',
  'ward',
  'watch',
  'wear',
  'wind',
  'work',
  'wrap',
  'write',
  'back',
  'blow',
  'break',
  'build',
  'burn',
  'clamp',
  'clear',
  'close',
  'crack',
  'double',
  'ease',
  'iron',
  'kick',
  'knock',
  'opt',
  'pan',
  'pin',
  'roll',
  'root',
  'scrap',
  'single',
  'spring',
  'stamp',
  'stir',
  'strike',
  'sweep',
  'tighten',
  'tone',
  'wean',
  'weigh',
  'wipe',
  'zero',
  'zoom',
]);

function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeTerm(raw) {
  return String(raw || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[\u2018\u2019\u02BC\u2032\uFF07]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function cacheGet(key) {
  const entry = datamuseCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > DATAMUSE_CACHE_TTL_MS) {
    datamuseCache.delete(key);
    return null;
  }
  // Refresh LRU order
  datamuseCache.delete(key);
  datamuseCache.set(key, entry);
  return entry.data;
}

function cacheSet(key, data) {
  if (datamuseCache.has(key)) {
    datamuseCache.delete(key);
  }
  datamuseCache.set(key, { ts: Date.now(), data });
  if (datamuseCache.size > DATAMUSE_CACHE_MAX) {
    const oldestKey = datamuseCache.keys().next().value;
    if (oldestKey !== undefined) datamuseCache.delete(oldestKey);
  }
}

function getInflectedStem(lower) {
  if (lower.length <= 4) return lower;
  if (lower.endsWith('ied')) return `${lower.slice(0, -3)}y`;
  if (lower.endsWith('ies')) return `${lower.slice(0, -3)}y`;
  if (lower.endsWith('ing') && lower.length > 5) return lower.slice(0, -3);
  if (lower.endsWith('ed') && lower.length > 4) return lower.slice(0, -2);
  if (lower.endsWith('es') && lower.length > 4) return lower.slice(0, -2);
  if (lower.endsWith('s') && !lower.endsWith('ss')) return lower.slice(0, -1);
  return lower;
}

function expandSimpleForms(lower) {
  const forms = new Set([lower]);
  if (!lower || lower.length < 3 || /[\s'-]/.test(lower)) return forms;
  const last = lower[lower.length - 1];
  const prev = lower[lower.length - 2] || '';

  if (last === 's' || last === 'x' || last === 'z' || lower.endsWith('ch') || lower.endsWith('sh')) {
    forms.add(`${lower}es`);
  } else if (last === 'y' && !/[aeiou]/.test(prev)) {
    forms.add(`${lower.slice(0, -1)}ies`);
    forms.add(`${lower.slice(0, -1)}ied`);
  } else {
    forms.add(`${lower}s`);
  }

  if (last === 'e') {
    forms.add(`${lower}d`);
    if (lower.length >= 4 && !lower.endsWith('ee') && !lower.endsWith('ie')) {
      forms.add(`${lower.slice(0, -1)}ing`);
    }
  } else {
    forms.add(`${lower}ed`);
    forms.add(`${lower}ing`);
  }
  return forms;
}

function baseVerbCandidate(lower) {
  if (COMMON_PHRASAL_BASES.has(lower)) return lower;
  const candidates = [];
  if (lower.endsWith('ing') && lower.length > 4) {
    candidates.push(lower.slice(0, -3), `${lower.slice(0, -3)}e`);
    if (lower.length > 5 && lower[lower.length - 4] === lower[lower.length - 5]) {
      candidates.push(lower.slice(0, -4));
    }
  }
  if (lower.endsWith('ed') && lower.length > 3) {
    candidates.push(lower.slice(0, -2), lower.slice(0, -1));
    if (lower.length > 4 && lower[lower.length - 3] === lower[lower.length - 4]) {
      candidates.push(lower.slice(0, -3));
    }
  }
  if (lower.endsWith('es') && lower.length > 3) {
    candidates.push(lower.slice(0, -2), lower.slice(0, -1));
  }
  if (lower.endsWith('s') && lower.length > 3) {
    candidates.push(lower.slice(0, -1));
  }
  return candidates.find((c) => COMMON_PHRASAL_BASES.has(c)) || null;
}

/**
 * Pure, instant phrase detector for phrasal verbs & common idiomatic frames
 * surrounding `word` inside `contextSentence`.
 * Returns `{ phrase, kind: 'idiom' | 'phrasal' | 'collocation' } | null`.
 */
export function detectContextPhrase(rawWord, rawContext) {
  const word = normalizeTerm(rawWord);
  const context = normalizeTerm(rawContext);
  if (!word || !context) return null;

  const lowerWord = word.toLowerCase();

  // 1. Check multi-word idiomatic frames containing the clicked word
  for (const frame of IDIOM_FRAME_PATTERNS) {
    const m = context.match(frame.regex);
    if (!m) continue;
    const matchedPhrase = m[0].replace(/\s+/g, ' ').trim();
    const phraseLower = matchedPhrase.toLowerCase();
    const wordRe = new RegExp(`\\b${escapeRegExp(lowerWord)}\\b`, 'i');
    if (wordRe.test(phraseLower) && phraseLower !== lowerWord) {
      return { phrase: matchedPhrase, kind: frame.kind };
    }
  }

  // Only detect phrasal verbs for single words or 2-word selections
  if (word.split(/\s+/).length > 1) return null;

  // 2. Check phrasal verb: "<word> <particle>" or "<word> <short-pronoun> <particle>"
  const wordMatch = new RegExp(`\\b(${escapeRegExp(word)})\\b`, 'i').exec(context);
  if (!wordMatch) return null;

  const afterRaw = context.slice(wordMatch.index + wordMatch[0].length);
  const afterMatch = /^\s+([a-zA-Z]+)(?:\s+([a-zA-Z]+))?/.exec(afterRaw);
  const verbBase = baseVerbCandidate(lowerWord);

  if (afterMatch && verbBase) {
    const next1 = afterMatch[1].toLowerCase();
    const next2 = afterMatch[2] ? afterMatch[2].toLowerCase() : '';

    // Strict particles that strongly form phrasal verbs (avoid noisy "look to", "go for" unless obvious)
    const isStrongParticle =
      PHRASAL_PARTICLES.has(next1) &&
      next1 !== 'to' &&
      next1 !== 'for' &&
      next1 !== 'with';

    if (isStrongParticle) {
      const phrase = `${wordMatch[1]} ${afterMatch[1]}`;
      if (phrase.toLowerCase() !== lowerWord) {
        return { phrase, kind: 'phrasal' };
      }
    }

    if (
      SHORT_PRONOUNS.has(next1) &&
      next2 &&
      PHRASAL_PARTICLES.has(next2) &&
      next2 !== 'to'
    ) {
      const phrase = `${wordMatch[1]} ${afterMatch[1]} ${afterMatch[2]}`;
      if (phrase.toLowerCase() !== lowerWord) {
        return { phrase, kind: 'phrasal' };
      }
    }
  }

  // Handle reverse case: user clicked the particle (e.g., "up" in "shore up")
  if (PHRASAL_PARTICLES.has(lowerWord)) {
    const beforeRaw = context.slice(0, wordMatch.index);
    const beforeMatch = /([a-zA-Z]+)\s+$/.exec(beforeRaw);
    if (beforeMatch) {
      const prevWord = beforeMatch[1];
      if (baseVerbCandidate(prevWord.toLowerCase())) {
        return { phrase: `${prevWord} ${wordMatch[1]}`, kind: 'phrasal' };
      }
    }
  }

  return null;
}

async function fetchDatamuseList(queryParams, signal) {
  const cacheKey = queryParams;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  if (signal?.aborted) {
    const abortErr = new Error('Aborted');
    abortErr.name = 'AbortError';
    throw abortErr;
  }

  const url = `https://api.datamuse.com/words?${queryParams}`;
  const res = await fetch(url, { signal });
  if (!res.ok) return [];
  const json = await res.json();
  if (!Array.isArray(json)) return [];

  const list = json
    .map((item) => ({
      word: String(item?.word || '').trim(),
      score: Number(item?.score) || 0,
    }))
    .filter((item) => item.word && item.word.length >= 2 && /^[a-zA-Z\s'-]+$/.test(item.word));

  cacheSet(cacheKey, list);
  return list;
}

function buildSnippetAroundTerm(paragraphText, term) {
  const text = String(paragraphText || '').trim();
  if (!text) return '';
  const re = new RegExp(`\\b${escapeRegExp(term)}\\b`, 'i');
  const m = re.exec(text);
  if (!m) return text.length > 110 ? `${text.slice(0, 110)}…` : text;
  const start = Math.max(0, m.index - 38);
  const end = Math.min(text.length, m.index + m[0].length + 48);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return `${prefix}${text.slice(start, end).trim()}${suffix}`;
}

function findCollocationInContext(word, context, collocationCandidates) {
  if (!context || !Array.isArray(collocationCandidates) || collocationCandidates.length === 0) {
    return null;
  }
  const lowerWord = word.toLowerCase();
  const re = new RegExp(`\\b(${escapeRegExp(word)})\\b`, 'i');
  const m = re.exec(context);
  if (!m) return null;

  const candidateSet = new Set(collocationCandidates.map((c) => c.word.toLowerCase()));
  const beforeMatch = /([a-zA-Z]+)\s+$/.exec(context.slice(0, m.index));
  const afterMatch = /^\s+([a-zA-Z]+)/.exec(context.slice(m.index + m[0].length));

  if (afterMatch) {
    const afterWord = afterMatch[1].toLowerCase();
    if (!STOPWORDS.has(afterWord) && afterWord !== lowerWord && candidateSet.has(afterWord)) {
      return { phrase: `${m[1]} ${afterMatch[1]}`, kind: 'collocation' };
    }
  }
  if (beforeMatch) {
    const beforeWord = beforeMatch[1].toLowerCase();
    if (!STOPWORDS.has(beforeWord) && beforeWord !== lowerWord && candidateSet.has(beforeWord)) {
      return { phrase: `${beforeMatch[1]} ${m[1]}`, kind: 'collocation' };
    }
  }
  return null;
}

/**
 * Run abort-aware analysis for a newly captured word in Battle Mode.
 * Returns `{ aborted: true }` when `signal` aborts so callers exit cleanly.
 */
export async function analyzeCapturedWord({
  word: rawWord,
  context: rawContext = '',
  pageIndex = null,
  userWords = [],
  signal,
}) {
  const word = normalizeTerm(rawWord);
  const context = normalizeTerm(rawContext);
  if (!word) {
    return {
      phraseSuggestion: null,
      inArticleEchoes: [],
      similarExpressions: [],
    };
  }

  const lowerWord = word.toLowerCase();
  const wordStem = getInflectedStem(lowerWord);
  const isSingleWord = !/\s/.test(word) && /^[a-zA-Z'-]+$/.test(word);
  const encoded = encodeURIComponent(lowerWord);

  let phraseSuggestion = detectContextPhrase(word, context);

  if (signal?.aborted) {
    return { aborted: true };
  }

  let synList = [];
  let mlList = [];
  let jjbList = [];
  let jjaList = [];

  try {
    const tasks = isSingleWord
      ? [
          fetchDatamuseList(`rel_syn=${encoded}&max=18`, signal).catch((e) => {
            if (e?.name === 'AbortError') throw e;
            return [];
          }),
          fetchDatamuseList(`ml=${encoded}&max=20`, signal).catch((e) => {
            if (e?.name === 'AbortError') throw e;
            return [];
          }),
          fetchDatamuseList(`rel_jjb=${encoded}&max=10`, signal).catch((e) => {
            if (e?.name === 'AbortError') throw e;
            return [];
          }),
          fetchDatamuseList(`rel_jja=${encoded}&max=10`, signal).catch((e) => {
            if (e?.name === 'AbortError') throw e;
            return [];
          }),
        ]
      : [
          Promise.resolve([]),
          fetchDatamuseList(`ml=${encoded}&max=15`, signal).catch((e) => {
            if (e?.name === 'AbortError') throw e;
            return [];
          }),
          Promise.resolve([]),
          Promise.resolve([]),
        ];

    [synList, mlList, jjbList, jjaList] = await Promise.all(tasks);
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) {
      return { aborted: true };
    }
  }

  if (signal?.aborted) {
    return { aborted: true };
  }

  // Upgrade phrase suggestion with Datamuse collocation confirmation if no idiom/phrasal found
  if (!phraseSuggestion && isSingleWord) {
    phraseSuggestion = findCollocationInContext(word, context, [...jjbList, ...jjaList]);
  }

  // Build ordered unique related candidates (synonyms first, then means-like)
  const synSet = new Set();
  const orderedCandidates = [];
  const seenCandidates = new Set([lowerWord]);

  for (const item of synList) {
    const key = item.word.toLowerCase();
    if (seenCandidates.has(key) || getInflectedStem(key) === wordStem) continue;
    if (STOPWORDS.has(key)) continue;
    seenCandidates.add(key);
    synSet.add(key);
    orderedCandidates.push({ term: item.word, relation: 'synonym' });
  }
  for (const item of mlList) {
    const key = item.word.toLowerCase();
    if (seenCandidates.has(key) || getInflectedStem(key) === wordStem) continue;
    if (STOPWORDS.has(key)) continue;
    seenCandidates.add(key);
    orderedCandidates.push({ term: item.word, relation: 'related' });
  }

  // Cross-reference user notebook so already-saved words get a ⭐ badge
  const userWordMap = new Map();
  if (Array.isArray(userWords)) {
    for (const uw of userWords) {
      const k = normalizeTerm(uw?.word).toLowerCase();
      if (!k) continue;
      userWordMap.set(k, String(uw?.meaning || '').trim());
    }
  }

  // In-Article Echoes: intersect candidates (+ simple inflections) with pageIndex.tokens
  const inArticleEchoes = [];
  if (pageIndex && pageIndex.tokens && typeof pageIndex.tokens === 'object') {
    const tokenMap = pageIndex.tokens;
    const paragraphs = Array.isArray(pageIndex.paragraphs) ? pageIndex.paragraphs : [];
    const seenEchoKeys = new Set();

    for (const cand of orderedCandidates) {
      if (inArticleEchoes.length >= 5) break;
      const candLower = cand.term.toLowerCase();
      if (seenEchoKeys.has(candLower)) continue;

      let matchedForm = null;
      let paragraphIdx = -1;

      if (candLower.includes(' ')) {
        // Multi-word synonym: scan bounded paragraphs array
        const re = new RegExp(`\\b${escapeRegExp(candLower)}\\b`, 'i');
        for (let i = 0; i < paragraphs.length; i += 1) {
          const m = re.exec(paragraphs[i] || '');
          if (m) {
            matchedForm = m[0];
            paragraphIdx = i;
            break;
          }
        }
      } else {
        const forms = expandSimpleForms(candLower);
        for (const form of forms) {
          if (form === lowerWord || getInflectedStem(form) === wordStem) continue;
          const hit = tokenMap[form];
          if (hit !== undefined && hit !== null) {
            matchedForm = form;
            paragraphIdx = Number(hit);
            break;
          }
        }
      }

      if (matchedForm && paragraphIdx >= 0) {
        seenEchoKeys.add(candLower);
        inArticleEchoes.push({
          term: cand.term,
          surfaceForm: matchedForm,
          paragraphIdx,
          snippet: buildSnippetAroundTerm(paragraphs[paragraphIdx] || '', matchedForm),
          relation: synSet.has(candLower) ? 'synonym' : 'related',
        });
      }
    }
  }

  // Similar Expressions: prioritize terms user already knows/saved (⭐) then synonyms
  const similarRaw = orderedCandidates.slice(0, 12).map((cand) => {
    const key = cand.term.toLowerCase();
    const inNotebook = userWordMap.has(key);
    return {
      term: cand.term,
      relation: cand.relation,
      inNotebook,
      savedMeaning: inNotebook ? userWordMap.get(key) || '' : '',
    };
  });
  similarRaw.sort((a, b) => {
    if (a.inNotebook !== b.inNotebook) return a.inNotebook ? -1 : 1;
    if (a.relation !== b.relation) return a.relation === 'synonym' ? -1 : 1;
    return 0;
  });

  return {
    phraseSuggestion,
    inArticleEchoes,
    similarExpressions: similarRaw.slice(0, 5),
  };
}
