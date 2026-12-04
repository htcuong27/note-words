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

/**
 * Best-effort English IPA phonetic lookup via Datamuse API (CMUdict, always HTTP 200).
 */
function fetchPhonetic(text, lang) {
  const normalizedLang = String(lang || DEFAULT_LANG).trim().toLowerCase();
  if (normalizedLang !== "english" && normalizedLang !== "en") {
    return "";
  }

  const cleaned = String(text || "")
    .trim()
    .replace(/^[.,!?;:"()[\]{}]+|[.,!?;:"()[\]{}]+$/g, "")
    .toLowerCase();
  if (!cleaned || !/^[a-z'-]+$/.test(cleaned)) {
    return "";
  }

  try {
    const url =
      "https://api.datamuse.com/words?sp=" +
      encodeURIComponent(cleaned) +
      "&md=r&ipa=1&max=1";
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) {
      return "";
    }

    const entries = JSON.parse(res.getContentText());
    if (!Array.isArray(entries) || entries.length === 0) return "";

    const exact = entries.find(function (item) {
      return (
        item &&
        typeof item.word === "string" &&
        item.word.toLowerCase() === cleaned
      );
    });
    if (!exact || !Array.isArray(exact.tags)) return "";

    const ipaTag = exact.tags.find(function (tag) {
      return typeof tag === "string" && tag.indexOf("ipa_pron:") === 0;
    });
    if (!ipaTag) return "";

    const ipa = ipaTag.slice("ipa_pron:".length).trim();
    if (!ipa) return "";
    if (
      (ipa.charAt(0) === "/" && ipa.charAt(ipa.length - 1) === "/") ||
      (ipa.charAt(0) === "[" && ipa.charAt(ipa.length - 1) === "]")
    ) {
      return ipa;
    }
    return "/" + ipa + "/";
  } catch (err) {
    Logger.log('Phonetic lookup failed for "' + text + '": ' + err.message);
    return "";
  }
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
