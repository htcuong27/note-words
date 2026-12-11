/**
 * External Services & Domain Logic:
 *   - Auto-translation via Google Apps Script LanguageApp
 *   - Best-effort English IPA phonetic lookup via Datamuse API
 *   - Server-side SM-2 calculation fallback
 */

/**
 * Auto-translate text using Google Apps Script LanguageApp (EN -> VI for English).
 */
function translateWord(text, lang) {
  const langConfig =
    LANG_TRANSLATE_MAP[lang] || LANG_TRANSLATE_MAP[DEFAULT_LANG];
  try {
    return LanguageApp.translate(text, langConfig.source, langConfig.target);
  } catch (err) {
    Logger.log('Translation failed for "' + text + '": ' + err.message);
    return "";
  }
}

const POS_ABBR_MAP = {
  noun: "n",
  verb: "v",
  adjective: "adj",
  adverb: "adv",
  preposition: "prep",
  conjunction: "conj",
  pronoun: "pron",
  interjection: "interj",
  determiner: "det",
  article: "det",
  exclamation: "interj",
  n: "n",
  v: "v",
  adj: "adj",
  adv: "adv",
  prep: "prep",
  conj: "conj",
  pron: "pron",
  interj: "interj",
  det: "det",
};

function cleanEnglishLookupWord(text) {
  return String(text || "")
    .trim()
    .replace(/^[.,!?;:"()[\]{}]+|[.,!?;:"()[\]{}]+$/g, "")
    .toLowerCase();
}

function isEnglishLang(lang) {
  const normalizedLang = String(lang || DEFAULT_LANG).trim().toLowerCase();
  return normalizedLang === "english" || normalizedLang === "en";
}

function formatPosList(rawTags) {
  const unique = [];
  for (let i = 0; i < rawTags.length; i++) {
    const mapped = POS_ABBR_MAP[String(rawTags[i] || "").trim().toLowerCase()];
    if (mapped && unique.indexOf(mapped) === -1) {
      unique.push(mapped);
    }
    if (unique.length >= 3) break;
  }
  return unique.join(", ");
}

/**
 * Fallback lookup via Free Dictionary API for richer POS tags (prep, conj, pron, interj, det, etc.).
 */
function fetchPartOfSpeechFromDictionary(cleanedWord) {
  if (!cleanedWord || !/^[a-z'-]+$/.test(cleanedWord)) {
    return "";
  }
  try {
    const url =
      "https://api.dictionaryapi.dev/api/v2/entries/en/" +
      encodeURIComponent(cleanedWord);
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) {
      return "";
    }
    const entries = JSON.parse(res.getContentText());
    if (!Array.isArray(entries) || entries.length === 0) return "";

    const collected = [];
    for (let i = 0; i < entries.length; i++) {
      const meanings = entries[i] && entries[i].meanings;
      if (!Array.isArray(meanings)) continue;
      for (let j = 0; j < meanings.length; j++) {
        if (meanings[j] && meanings[j].partOfSpeech) {
          collected.push(meanings[j].partOfSpeech);
        }
      }
    }
    return formatPosList(collected);
  } catch (err) {
    Logger.log('Dictionary POS lookup failed for "' + cleanedWord + '": ' + err.message);
    return "";
  }
}

/**
 * Best-effort English IPA + Part of Speech lookup via Datamuse API (`md=rp&ipa=1`),
 * with Free Dictionary API fallback when Datamuse lacks a specific POS tag.
 */
function fetchWordLexicalInfo(text, lang) {
  if (!isEnglishLang(lang)) {
    return { phonetic: "", partOfSpeech: "" };
  }

  const cleaned = cleanEnglishLookupWord(text);
  if (!cleaned || !/^[a-z'-]+$/.test(cleaned)) {
    return { phonetic: "", partOfSpeech: "" };
  }

  let phonetic = "";
  let partOfSpeech = "";

  try {
    const url =
      "https://api.datamuse.com/words?sp=" +
      encodeURIComponent(cleaned) +
      "&md=rp&ipa=1&max=1";
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    if (res.getResponseCode() === 200) {
      const entries = JSON.parse(res.getContentText());
      if (Array.isArray(entries) && entries.length > 0) {
        const exact = entries.find(function (item) {
          return (
            item &&
            typeof item.word === "string" &&
            item.word.toLowerCase() === cleaned
          );
        });
        if (exact && Array.isArray(exact.tags)) {
          const ipaTag = exact.tags.find(function (tag) {
            return typeof tag === "string" && tag.indexOf("ipa_pron:") === 0;
          });
          if (ipaTag) {
            const ipa = ipaTag.slice("ipa_pron:".length).trim();
            if (ipa) {
              phonetic =
                (ipa.charAt(0) === "/" && ipa.charAt(ipa.length - 1) === "/") ||
                (ipa.charAt(0) === "[" && ipa.charAt(ipa.length - 1) === "]")
                  ? ipa
                  : "/" + ipa + "/";
            }
          }

          const posTags = exact.tags.filter(function (tag) {
            return (
              tag === "n" ||
              tag === "v" ||
              tag === "adj" ||
              tag === "adv"
            );
          });
          partOfSpeech = formatPosList(posTags);
        }
      }
    }
  } catch (err) {
    Logger.log('Lexical lookup failed for "' + text + '": ' + err.message);
  }

  if (!partOfSpeech) {
    partOfSpeech = fetchPartOfSpeechFromDictionary(cleaned);
  }

  return {
    phonetic: phonetic,
    partOfSpeech: partOfSpeech,
  };
}

/**
 * Best-effort English IPA phonetic lookup via Datamuse API.
 */
function fetchPhonetic(text, lang) {
  return fetchWordLexicalInfo(text, lang).phonetic;
}

/**
 * Best-effort English Part of Speech lookup.
 */
function fetchPartOfSpeech(text, lang) {
  return fetchWordLexicalInfo(text, lang).partOfSpeech;
}

/**
 * Server-side SM-2 calculation fallback (used when UPDATE_REVIEW receives `quality` 0-5).
 * Aligned with web-app/src/utils/sm2.js (RATING: AGAIN=1, HARD=3, GOOD=4, EASY=5).
 */
function calculateSm2(current, quality) {
  const parsedQ = Number(quality);
  const q = isFinite(parsedQ) ? Math.max(0, Math.min(5, Math.round(parsedQ))) : 1;
  let repetition = Math.max(0, Math.floor(Number(current && current.repetition) || 0));
  const previousInterval = Math.max(0, Math.round(Number(current && current.interval) || 0));
  const parsedEf = Number(current && current.easeFactor);
  let easeFactor =
    isFinite(parsedEf) && parsedEf > 0
      ? Math.max(1.3, parsedEf)
      : DEFAULT_SM2.easeFactor;
  let interval;

  if (q < 3) {
    repetition = 0;
    interval = 1;
  } else {
    const delta = 0.1 - (5 - q) * (0.08 + (5 - q) * 0.02);
    easeFactor = Math.round(Math.max(1.3, easeFactor + delta) * 100) / 100;

    if (repetition === 0) {
      interval = q >= 5 ? 4 : q >= 4 ? 2 : 1;
    } else if (repetition === 1 && previousInterval <= 2) {
      interval = q >= 5 ? 8 : q >= 4 ? 6 : 4;
    } else {
      const safeInterval = Math.max(1, previousInterval);
      const hardInterval = Math.max(safeInterval + 1, Math.round(safeInterval * 1.2));
      const goodInterval = Math.max(hardInterval + 1, Math.round(safeInterval * easeFactor));
      if (q < 4) {
        interval = hardInterval;
      } else if (q < 5) {
        interval = goodInterval;
      } else {
        interval = Math.max(
          goodInterval + 1,
          Math.round(safeInterval * easeFactor * 1.3),
        );
      }
    }
    repetition += 1;
  }

  const nextDate = new Date();
  nextDate.setDate(nextDate.getDate() + interval);

  return {
    repetition: repetition,
    interval: interval,
    easeFactor: easeFactor,
    nextReviewDate: formatDateOnly(nextDate),
  };
}
