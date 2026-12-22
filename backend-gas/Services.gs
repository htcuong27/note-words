/**
 * External Services & Domain Logic:
 *   - Auto-translation via Google Apps Script LanguageApp
 *   - Best-effort English IPA phonetic lookup via Datamuse API
 *   - Server-side SM-2 calculation fallback
 */

const SERVICE_CACHE_TTL_SECONDS = 21600; // 6 hours
const TRANSLATE_CACHE_PREFIX = "nw_tr_v1_";
const LEXICAL_CACHE_PREFIX = "nw_lex_v1_";

function buildServiceCacheKey(prefix, rawKey) {
  const normalized = String(rawKey || "").trim().toLowerCase();
  try {
    if (
      typeof Utilities !== "undefined" &&
      typeof Utilities.computeDigest === "function" &&
      typeof Utilities.base64EncodeWebSafe === "function"
    ) {
      const digest = Utilities.computeDigest(
        Utilities.DigestAlgorithm.SHA_256,
        normalized,
        Utilities.Charset.UTF_8,
      );
      return (
        prefix +
        Utilities.base64EncodeWebSafe(digest)
          .replace(/=+$/, "")
          .slice(0, 44)
      );
    }
  } catch (_err) {
    // Fall back to sanitized truncated key (always <= 250 chars)
  }
  return (prefix + normalized.replace(/[^a-z0-9:_-]/g, "_")).slice(0, 200);
}

function safeCacheGetJson(cacheKey) {
  try {
    const cache = CacheService.getScriptCache();
    if (!cache) return null;
    const raw = cache.get(cacheKey);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch (_err) {
    return null;
  }
}

function safeCachePutJson(cacheKey, value, ttlSec) {
  try {
    const cache = CacheService.getScriptCache();
    if (!cache) return;
    cache.put(cacheKey, JSON.stringify(value), ttlSec || SERVICE_CACHE_TTL_SECONDS);
  } catch (_err) {
    // Non-fatal cache write failure
  }
}

function resolveTranslateLangConfig(lang, targetLangOverride) {
  const rawLang = String(lang || DEFAULT_LANG).trim();
  let config = LANG_TRANSLATE_MAP[rawLang];
  if (!config) {
    const lowerLang = rawLang.toLowerCase();
    const keys = Object.keys(LANG_TRANSLATE_MAP);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i].toLowerCase() === lowerLang) {
        config = LANG_TRANSLATE_MAP[keys[i]];
        break;
      }
    }
  }
  if (!config) {
    config = LANG_TRANSLATE_MAP[DEFAULT_LANG];
  }
  const cleanTarget = String(targetLangOverride || "").trim().toLowerCase();
  const target =
    cleanTarget && /^[a-z]{2}(-[a-z]{2})?$/.test(cleanTarget)
      ? cleanTarget
      : config.target;
  return {
    source: config.source,
    target: target,
  };
}

/**
 * Auto-translate text using Google Apps Script LanguageApp with 6h ScriptCache.
 * Supports multi-language LANG_TRANSLATE_MAP and optional `targetLang` override (default "vi").
 */
function translateWord(text, lang, targetLang) {
  const cleanText = String(text || "").trim();
  if (!cleanText) return "";

  const langConfig = resolveTranslateLangConfig(lang, targetLang);
  if (langConfig.source === langConfig.target) {
    return "";
  }

  const cacheKey = buildServiceCacheKey(
    TRANSLATE_CACHE_PREFIX,
    langConfig.source + ":" + langConfig.target + ":" + cleanText,
  );
  const cached = safeCacheGetJson(cacheKey);
  if (cached && typeof cached.meaning === "string") {
    return cached.meaning;
  }

  try {
    const translated = LanguageApp.translate(
      cleanText,
      langConfig.source,
      langConfig.target,
    );
    if (translated) {
      safeCachePutJson(cacheKey, { meaning: translated }, SERVICE_CACHE_TTL_SECONDS);
    }
    return translated;
  } catch (err) {
    Logger.log('Translation failed for "' + cleanText + '": ' + err.message);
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

const LEXICAL_BATCH_CHUNK_SIZE = 10;

function parseDictionaryPosResponse(responseText) {
  try {
    const entries = JSON.parse(responseText);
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
  } catch (_err) {
    return "";
  }
}

function parseDatamuseLexicalResponse(responseText, cleanedWord) {
  let phonetic = "";
  let partOfSpeech = "";
  try {
    const entries = JSON.parse(responseText);
    if (Array.isArray(entries) && entries.length > 0) {
      const exact = entries.find(function (item) {
        return (
          item &&
          typeof item.word === "string" &&
          item.word.toLowerCase() === cleanedWord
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
  } catch (_err) {
    // Return empty lexical info on malformed JSON
  }
  return {
    phonetic: phonetic,
    partOfSpeech: partOfSpeech,
  };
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
    return parseDictionaryPosResponse(res.getContentText());
  } catch (err) {
    Logger.log('Dictionary POS lookup failed for "' + cleanedWord + '": ' + err.message);
    return "";
  }
}

/**
 * Best-effort English IPA + Part of Speech lookup via Datamuse API (`md=rp&ipa=1`),
 * with Free Dictionary API fallback and 6h ScriptCache.
 */
function fetchWordLexicalInfo(text, lang) {
  if (!isEnglishLang(lang)) {
    return { phonetic: "", partOfSpeech: "" };
  }

  const cleaned = cleanEnglishLookupWord(text);
  if (!cleaned || !/^[a-z'-]+$/.test(cleaned)) {
    return { phonetic: "", partOfSpeech: "" };
  }

  const cacheKey = buildServiceCacheKey(LEXICAL_CACHE_PREFIX, "en:" + cleaned);
  const cached = safeCacheGetJson(cacheKey);
  if (cached && typeof cached === "object") {
    return {
      phonetic: String(cached.phonetic || ""),
      partOfSpeech: String(cached.partOfSpeech || ""),
    };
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
      const parsed = parseDatamuseLexicalResponse(res.getContentText(), cleaned);
      phonetic = parsed.phonetic;
      partOfSpeech = parsed.partOfSpeech;
    }
  } catch (err) {
    Logger.log('Lexical lookup failed for "' + text + '": ' + err.message);
  }

  if (!partOfSpeech) {
    partOfSpeech = fetchPartOfSpeechFromDictionary(cleaned);
  }

  const result = {
    phonetic: phonetic,
    partOfSpeech: partOfSpeech,
  };
  if (phonetic || partOfSpeech) {
    safeCachePutJson(cacheKey, result, SERVICE_CACHE_TTL_SECONDS);
  }
  return result;
}

/**
 * Parallel batch IPA + Part of Speech lookup using `UrlFetchApp.fetchAll()` in chunks
 * with 6h ScriptCache read-through (Datamuse primary + Free Dictionary API fallback for POS misses).
 * Returns a map `{ [cleanedWord]: { phonetic, partOfSpeech } }`.
 */
function fetchWordLexicalInfoBatch(words, lang) {
  const resultsByCleaned = {};
  if (!isEnglishLang(lang) || !Array.isArray(words) || words.length === 0) {
    return resultsByCleaned;
  }

  const uncachedCleaned = [];
  const seen = {};
  for (let i = 0; i < words.length; i++) {
    const cleaned = cleanEnglishLookupWord(words[i]);
    if (!cleaned || !/^[a-z'-]+$/.test(cleaned) || seen[cleaned]) {
      continue;
    }
    seen[cleaned] = true;

    const cacheKey = buildServiceCacheKey(LEXICAL_CACHE_PREFIX, "en:" + cleaned);
    const cached = safeCacheGetJson(cacheKey);
    if (cached && typeof cached === "object") {
      resultsByCleaned[cleaned] = {
        phonetic: String(cached.phonetic || ""),
        partOfSpeech: String(cached.partOfSpeech || ""),
      };
    } else {
      uncachedCleaned.push(cleaned);
    }
  }

  if (uncachedCleaned.length === 0) {
    return resultsByCleaned;
  }

  const missingPosAfterDatamuse = [];

  // Pass 1: Parallel Datamuse fetchAll in chunks
  for (let offset = 0; offset < uncachedCleaned.length; offset += LEXICAL_BATCH_CHUNK_SIZE) {
    const chunk = uncachedCleaned.slice(offset, offset + LEXICAL_BATCH_CHUNK_SIZE);
    const requests = chunk.map(function (cleaned) {
      return {
        url:
          "https://api.datamuse.com/words?sp=" +
          encodeURIComponent(cleaned) +
          "&md=rp&ipa=1&max=1",
        muteHttpExceptions: true,
      };
    });

    try {
      const responses = UrlFetchApp.fetchAll(requests);
      for (let i = 0; i < chunk.length; i++) {
        const cleaned = chunk[i];
        const res = responses[i];
        let parsed = { phonetic: "", partOfSpeech: "" };
        if (res && res.getResponseCode() === 200) {
          parsed = parseDatamuseLexicalResponse(res.getContentText(), cleaned);
        }
        resultsByCleaned[cleaned] = parsed;
        if (!parsed.partOfSpeech) {
          missingPosAfterDatamuse.push(cleaned);
        }
      }
    } catch (chunkErr) {
      Logger.log("Datamuse fetchAll chunk failed, falling back per-item: " + chunkErr.message);
      for (let i = 0; i < chunk.length; i++) {
        const cleaned = chunk[i];
        resultsByCleaned[cleaned] = fetchWordLexicalInfo(cleaned, lang);
      }
    }
  }

  // Pass 2: Parallel Free Dictionary API fallback for Datamuse POS misses
  for (let offset = 0; offset < missingPosAfterDatamuse.length; offset += LEXICAL_BATCH_CHUNK_SIZE) {
    const chunk = missingPosAfterDatamuse.slice(offset, offset + LEXICAL_BATCH_CHUNK_SIZE);
    const requests = chunk.map(function (cleaned) {
      return {
        url:
          "https://api.dictionaryapi.dev/api/v2/entries/en/" +
          encodeURIComponent(cleaned),
        muteHttpExceptions: true,
      };
    });

    try {
      const responses = UrlFetchApp.fetchAll(requests);
      for (let i = 0; i < chunk.length; i++) {
        const cleaned = chunk[i];
        const res = responses[i];
        if (res && res.getResponseCode() === 200) {
          const pos = parseDictionaryPosResponse(res.getContentText());
          if (pos) {
            if (!resultsByCleaned[cleaned]) {
              resultsByCleaned[cleaned] = { phonetic: "", partOfSpeech: pos };
            } else {
              resultsByCleaned[cleaned].partOfSpeech = pos;
            }
          }
        }
      }
    } catch (dictChunkErr) {
      Logger.log("Dictionary fetchAll chunk failed, falling back per-item: " + dictChunkErr.message);
      for (let i = 0; i < chunk.length; i++) {
        const cleaned = chunk[i];
        const pos = fetchPartOfSpeechFromDictionary(cleaned);
        if (pos) {
          if (!resultsByCleaned[cleaned]) {
            resultsByCleaned[cleaned] = { phonetic: "", partOfSpeech: pos };
          } else {
            resultsByCleaned[cleaned].partOfSpeech = pos;
          }
        }
      }
    }
  }

  // Populate 6h ScriptCache for newly fetched hits
  for (let i = 0; i < uncachedCleaned.length; i++) {
    const cleaned = uncachedCleaned[i];
    const info = resultsByCleaned[cleaned];
    if (info && (info.phonetic || info.partOfSpeech)) {
      const cacheKey = buildServiceCacheKey(LEXICAL_CACHE_PREFIX, "en:" + cleaned);
      safeCachePutJson(cacheKey, info, SERVICE_CACHE_TTL_SECONDS);
    }
  }

  return resultsByCleaned;
}

/**
 * Parallel batch Part of Speech lookup using `UrlFetchApp.fetchAll()` in chunks.
 * Returns a map `{ [cleanedWord]: pos }`.
 */
function fetchPartOfSpeechBatch(words, lang) {
  const lexicalMap = fetchWordLexicalInfoBatch(words, lang);
  const posMap = {};
  const keys = Object.keys(lexicalMap);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (lexicalMap[key] && lexicalMap[key].partOfSpeech) {
      posMap[key] = lexicalMap[key].partOfSpeech;
    }
  }
  return posMap;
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
 * Supports `sm2Mode`: `'standard'` (default, backward compatible) or `'gentle'`.
 * Uses `clientToday` (YYYY-MM-DD) when provided to avoid server/client timezone drift.
 */
function calculateSm2(current, quality, clientToday, sm2Mode) {
  const mode =
    String(sm2Mode || "standard").trim().toLowerCase() === "gentle"
      ? "gentle"
      : "standard";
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

    if (mode === "gentle" && repetition === 0) {
      interval = q >= 5 ? 3 : 1;
    } else if (mode === "gentle" && repetition === 1) {
      interval = q >= 5 ? 6 : q >= 4 ? 3 : 2;
    } else if (mode === "gentle" && repetition === 2) {
      interval = q >= 5 ? 10 : q >= 4 ? 6 : 4;
    } else if (repetition === 0) {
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

  const baseToday = resolveTodayDateString(clientToday);

  return {
    repetition: repetition,
    interval: interval,
    easeFactor: easeFactor,
    nextReviewDate: addDaysToDateString(baseToday, interval),
  };
}
