/**
 * Google Sheets Repository, Row Serialization & Date Helpers
 */

let cachedActiveSpreadsheet = null;
let cachedSheetsByName = {};

function getActiveSpreadsheetCached() {
  if (cachedActiveSpreadsheet) {
    return cachedActiveSpreadsheet;
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    throw new Error(
      "No active spreadsheet found. Bind this Apps Script project to a Google Sheet.",
    );
  }
  cachedActiveSpreadsheet = ss;
  return ss;
}

/**
 * Get the sheet tab for the given language, creating it with headers if it does not exist.
 * Caches resolved sheets per execution, fast-paths without ScriptLock when already migrated,
 * and acquires ScriptLock (re-checking state inside the lock) only for creation or column migration.
 */
function getOrCreateSheet(sheetName) {
  if (cachedSheetsByName[sheetName]) {
    return cachedSheetsByName[sheetName];
  }

  const ss = getActiveSpreadsheetCached();

  let sheet = ss.getSheetByName(sheetName);
  if (
    sheet &&
    sheet.getLastRow() > 0 &&
    sheet.getLastColumn() >= SHEET_HEADERS.length
  ) {
    cachedSheetsByName[sheetName] = sheet;
    return sheet;
  }

  const resolved = withScriptLock(function () {
    let lockedSheet = ss.getSheetByName(sheetName);
    if (!lockedSheet) {
      lockedSheet = ss.insertSheet(sheetName);
    }

    if (lockedSheet.getLastRow() === 0) {
      const headerRange = lockedSheet.getRange(1, 1, 1, SHEET_HEADERS.length);
      headerRange.setValues([SHEET_HEADERS]);
      headerRange.setFontWeight("bold");
      lockedSheet.setFrozenRows(1);
    } else if (lockedSheet.getLastColumn() < SHEET_HEADERS.length) {
      // Auto-migrate older sheets missing newer trailing columns (e.g. `phonetic`, `partOfSpeech`, `updatedAt`, `deletedAt`, `tags`)
      const headerRange = lockedSheet.getRange(1, 1, 1, SHEET_HEADERS.length);
      const existingHeaders = headerRange.getValues()[0];
      let migrated = false;
      const mergedHeaders = [];
      for (let col = 0; col < SHEET_HEADERS.length; col++) {
        const currentHeader = String(existingHeaders[col] || "").trim();
        if (!currentHeader) {
          mergedHeaders.push(SHEET_HEADERS[col]);
          migrated = true;
        } else {
          mergedHeaders.push(existingHeaders[col]);
        }
      }
      if (migrated) {
        headerRange.setValues([mergedHeaders]);
        headerRange.setFontWeight("bold");
      }
    }

    return lockedSheet;
  });

  cachedSheetsByName[sheetName] = resolved;
  return resolved;
}

/**
 * Get or create the hidden `_ReviewLogs` tab for review history analytics.
 */
function getOrCreateReviewLogsSheet() {
  if (cachedSheetsByName[REVIEW_LOGS_SHEET_NAME]) {
    return cachedSheetsByName[REVIEW_LOGS_SHEET_NAME];
  }

  const ss = getActiveSpreadsheetCached();
  let sheet = ss.getSheetByName(REVIEW_LOGS_SHEET_NAME);
  if (
    sheet &&
    sheet.getLastRow() > 0 &&
    sheet.getLastColumn() >= REVIEW_LOG_HEADERS.length
  ) {
    cachedSheetsByName[REVIEW_LOGS_SHEET_NAME] = sheet;
    return sheet;
  }

  const resolved = withScriptLock(function () {
    let lockedSheet = ss.getSheetByName(REVIEW_LOGS_SHEET_NAME);
    if (!lockedSheet) {
      lockedSheet = ss.insertSheet(REVIEW_LOGS_SHEET_NAME);
    }
    if (lockedSheet.getLastRow() === 0) {
      const headerRange = lockedSheet.getRange(1, 1, 1, REVIEW_LOG_HEADERS.length);
      headerRange.setValues([REVIEW_LOG_HEADERS]);
      headerRange.setFontWeight("bold");
      lockedSheet.setFrozenRows(1);
    }
    return lockedSheet;
  });

  cachedSheetsByName[REVIEW_LOGS_SHEET_NAME] = resolved;
  return resolved;
}

/**
 * Best-effort append of one or more review log entries to `_ReviewLogs`.
 * Wrapped in try/catch so analytics logging never fails primary review mutations.
 */
function appendReviewLogs(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return;
  }
  try {
    const sheet = getOrCreateReviewLogsSheet();
    const startRow = sheet.getLastRow() + 1;
    const rows = entries.map(function (entry) {
      return [
        String(entry.timestamp || new Date().toISOString()),
        sanitizeCellForSheets(String(entry.ownerEmail || "").trim().toLowerCase()),
        sanitizeCellForSheets(String(entry.lang || DEFAULT_LANG)),
        sanitizeCellForSheets(String(entry.wordId || "")),
        entry.quality !== undefined && entry.quality !== null && entry.quality !== ""
          ? Number(entry.quality)
          : "",
        Number(entry.interval) || 0,
        Number(entry.easeFactor) || DEFAULT_SM2.easeFactor,
        sanitizeCellForSheets(String(entry.mode || "flashcard").trim().slice(0, 32)),
      ];
    });
    sheet.getRange(startRow, 1, rows.length, 1).setNumberFormat("@");
    sheet.getRange(startRow, 1, rows.length, REVIEW_LOG_HEADERS.length).setValues(rows);
  } catch (err) {
    Logger.log("Failed to append review logs: " + (err && err.message ? err.message : String(err)));
  }
}

/**
 * Format date/timestamp columns as plain text ("@") BEFORE writing values
 * to prevent Google Sheets Date coercion, using a single Sheets RPC.
 * Covers F (createdAt, when includeCreatedAt), J:K (nextReviewDate, lastReviewedAt),
 * and O:P (updatedAt, deletedAt).
 */
function formatDateColumnsAsText(sheet, rowIndex, includeCreatedAt) {
  if (includeCreatedAt) {
    sheet
      .getRangeList([
        "F" + rowIndex,
        "J" + rowIndex + ":K" + rowIndex,
        "O" + rowIndex + ":P" + rowIndex,
      ])
      .setNumberFormat("@");
  } else {
    sheet
      .getRangeList([
        "J" + rowIndex + ":K" + rowIndex,
        "O" + rowIndex + ":P" + rowIndex,
      ])
      .setNumberFormat("@");
  }
}

/**
 * Format date/timestamp columns as plain text ("@") across a contiguous row range
 * in a single Sheets RPC (used by BATCH_SYNC and BACKFILL_POS).
 */
function formatDateColumnsAsTextForRange(sheet, startRow, numRows) {
  if (!numRows || numRows <= 0) return;
  const endRow = startRow + numRows - 1;
  sheet
    .getRangeList([
      "F" + startRow + ":F" + endRow,
      "J" + startRow + ":K" + endRow,
      "O" + startRow + ":P" + endRow,
    ])
    .setNumberFormat("@");
}

/**
 * Find a row by its `id` in column A (reads only column A first, then fetches the matching row).
 * Returns { rowIndex (1-based), values } or null.
 */
function findRowById(sheet, id) {
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) {
    return null;
  }

  const idColumn = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (let i = 0; i < idColumn.length; i++) {
    if (String(idColumn[i][0]).trim() === id) {
      const rowIndex = i + 2;
      return {
        rowIndex: rowIndex,
        values: sheet
          .getRange(rowIndex, 1, 1, SHEET_HEADERS.length)
          .getValues()[0],
      };
    }
  }
  return null;
}

/**
 * Strip invisible zero-width chars, collapse internal whitespace, and trim both ends.
 */
function cleanWordText(raw) {
  return String(raw || "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/[\u2018\u2019\u02BC\u2032\uFF07]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Canonical comparison key for checking 100% duplicate words (trimmed & case-insensitive).
 */
function normalizeWordKey(raw) {
  return cleanWordText(raw).toLowerCase();
}

/**
 * Find an existing active row matching `word` (after trimming & whitespace normalization, case-insensitive)
 * owned by `userEmail`.
 * Reads only the required columns (A:B, M, P) first and fetches the full row only on match.
 * Optionally skips `excludeId` when validating inline edits.
 * Returns { rowIndex (1-based), values } or null.
 */
function findRowByWord(sheet, word, excludeId, userEmail) {
  const targetKey = normalizeWordKey(word);
  if (!targetKey) {
    return null;
  }

  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) {
    return null;
  }

  const numRows = lastRow - 1;
  const abCols = sheet.getRange(2, 1, numRows, 2).getValues();
  const ownerCol = sheet.getRange(2, 13, numRows, 1).getValues();
  const deletedCol = sheet.getRange(2, 16, numRows, 1).getValues();

  for (let i = 0; i < numRows; i++) {
    if (formatIsoOrString(deletedCol[i][0])) {
      continue; // Skip soft-deleted tombstones
    }
    const rowId = String(abCols[i][0] || "").trim();
    if (excludeId && rowId === excludeId) {
      continue;
    }
    if (userEmail && !isRowOwnedByUser(ownerCol[i][0], userEmail)) {
      continue;
    }
    if (normalizeWordKey(abCols[i][1]) === targetKey) {
      const rowIndex = i + 2;
      return {
        rowIndex: rowIndex,
        values: sheet
          .getRange(rowIndex, 1, 1, SHEET_HEADERS.length)
          .getValues()[0],
      };
    }
  }
  return null;
}

/**
 * Normalize tags from an Array or CSV/semicolon string into a deduplicated lowercase CSV
 * (up to 10 tags, bounded by MAX_FIELD_LENGTHS.tags).
 */
function normalizeTags(raw) {
  if (raw === undefined || raw === null) return "";
  let list;
  if (Array.isArray(raw)) {
    list = raw;
  } else {
    list = String(raw).split(/[,;|]+/);
  }
  const unique = [];
  for (let i = 0; i < list.length; i++) {
    const cleaned = cleanWordText(list[i]).toLowerCase();
    if (cleaned && unique.indexOf(cleaned) === -1) {
      unique.push(cleaned);
    }
    if (unique.length >= 10) break;
  }
  const joined = unique.join(", ");
  return joined.length > MAX_FIELD_LENGTHS.tags
    ? joined.slice(0, MAX_FIELD_LENGTHS.tags).trim()
    : joined;
}

function hasMatchingTag(tagsCsv, filterTag) {
  const target = cleanWordText(filterTag).toLowerCase();
  if (!target) return true;
  if (!tagsCsv) return false;
  const parts = String(tagsCsv).split(",");
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].trim().toLowerCase() === target) {
      return true;
    }
  }
  return false;
}

function normalizePartOfSpeech(raw) {
  if (raw === undefined || raw === null) return "";
  const parts = String(raw)
    .split(/[,;/|]+/)
    .map(function (part) {
      return part.trim().toLowerCase();
    })
    .filter(function (part) {
      return part.length > 0;
    });
  const unique = [];
  for (let i = 0; i < parts.length; i++) {
    if (unique.indexOf(parts[i]) === -1) {
      unique.push(parts[i]);
    }
  }
  return unique.slice(0, 4).join(", ");
}

function rowToObject(row) {
  const createdAt = formatIsoOrString(row[5]);
  const lastReviewedAt = formatIsoOrString(row[10]);
  const updatedAt = formatIsoOrString(row[14]) || lastReviewedAt || createdAt;
  const deletedAt = formatIsoOrString(row[15]);
  return {
    id: String(row[0] || "").trim(),
    word: cleanWordText(row[1]),
    meaning: String(row[2] || ""),
    context: String(row[3] || ""),
    sourceUrl: String(row[4] || ""),
    createdAt: createdAt,
    repetition: Number(row[6]) || 0,
    interval: Number(row[7]) || 0,
    easeFactor:
      row[8] !== "" && row[8] !== null && row[8] !== undefined
        ? Number(row[8])
        : DEFAULT_SM2.easeFactor,
    nextReviewDate: formatDateOnly(row[9]),
    lastReviewedAt: lastReviewedAt,
    phonetic: String(row[11] || ""),
    ownerEmail: String(row[12] || "")
      .trim()
      .toLowerCase(),
    partOfSpeech: normalizePartOfSpeech(row[13]),
    updatedAt: updatedAt,
    deletedAt: deletedAt,
    tags: normalizeTags(row[16]),
  };
}

/**
 * Prevent Google Sheets Formula Injection for user-supplied text cells.
 * Prefixing a leading apostrophe forces Google Sheets to store the value as literal text
 * while `getValues()` still returns the clean unprefixed string.
 */
function sanitizeCellForSheets(val) {
  if (typeof val !== "string" || !val) {
    return val;
  }
  if (/^[\t\r\n ]*[=+\-@]/.test(val) || val.charAt(0) === "'") {
    return "'" + val;
  }
  return val;
}

/**
 * Enforce maximum length for text fields.
 * When `truncate` is true, slices safely to `maxLen`; otherwise throws `BAD_REQUEST`.
 */
function enforceMaxLength(value, maxLen, fieldName, truncate) {
  const str = String(value || "");
  if (str.length <= maxLen) {
    return str;
  }
  if (truncate) {
    return str.slice(0, maxLen).trim();
  }
  throw createAuthError(
    "BAD_REQUEST",
    'Field "' + fieldName + '" exceeds maximum length of ' + maxLen + " characters.",
  );
}

function objectToRow(obj) {
  return [
    sanitizeCellForSheets(String(obj.id || "")),
    sanitizeCellForSheets(String(obj.word || "")),
    sanitizeCellForSheets(String(obj.meaning || "")),
    sanitizeCellForSheets(String(obj.context || "")),
    sanitizeCellForSheets(String(obj.sourceUrl || "")),
    obj.createdAt || "",
    obj.repetition,
    obj.interval,
    obj.easeFactor,
    obj.nextReviewDate || "",
    obj.lastReviewedAt || "",
    sanitizeCellForSheets(String(obj.phonetic || "")),
    sanitizeCellForSheets(
      String(obj.ownerEmail || "")
        .trim()
        .toLowerCase(),
    ),
    sanitizeCellForSheets(normalizePartOfSpeech(obj.partOfSpeech)),
    obj.updatedAt || "",
    obj.deletedAt || "",
    sanitizeCellForSheets(normalizeTags(obj.tags)),
  ];
}

function getTodayDateString() {
  return Utilities.formatDate(
    new Date(),
    Session.getScriptTimeZone(),
    "yyyy-MM-dd",
  );
}

/**
 * Validate that a string is a real calendar date in `YYYY-MM-DD` format.
 */
function isValidDateOnlyString(str) {
  if (typeof str !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    return false;
  }
  const year = Number(str.slice(0, 4));
  const month = Number(str.slice(5, 7));
  const day = Number(str.slice(8, 10));
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

/**
 * Strictly parse and validate a `YYYY-MM-DD` date field from client payloads.
 * Throws `BAD_REQUEST` if malformed or not a valid calendar date.
 */
function parseStrictDateOnly(val, fieldName) {
  const formatted = formatDateOnly(val);
  if (!isValidDateOnlyString(formatted)) {
    throw createAuthError(
      "BAD_REQUEST",
      'Field "' + (fieldName || "date") + '" must be a valid YYYY-MM-DD date.',
    );
  }
  return formatted;
}

/**
 * Resolve "today" as `YYYY-MM-DD`, preferring an explicit client-supplied `clientToday`
 * (validated strictly) to avoid server/client timezone drift.
 */
function resolveTodayDateString(clientToday) {
  if (
    clientToday !== undefined &&
    clientToday !== null &&
    String(clientToday).trim() !== ""
  ) {
    return parseStrictDateOnly(clientToday, "clientToday");
  }
  return getTodayDateString();
}

/**
 * Add an integer number of days to a `YYYY-MM-DD` calendar date using UTC arithmetic
 * (immune to DST and script timezone drift).
 */
function addDaysToDateString(dateStr, days) {
  const base = isValidDateOnlyString(dateStr) ? dateStr : getTodayDateString();
  const year = Number(base.slice(0, 4));
  const month = Number(base.slice(5, 7));
  const day = Number(base.slice(8, 10));
  const offsetDays = Math.round(Number(days) || 0);
  const d = new Date(Date.UTC(year, month - 1, day + offsetDays));
  const y = String(d.getUTCFullYear());
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return y + "-" + m + "-" + dd;
}

function formatDateOnly(val) {
  if (!val) return "";
  if (val instanceof Date) {
    return Utilities.formatDate(val, Session.getScriptTimeZone(), "yyyy-MM-dd");
  }
  const str = String(val).trim();
  // Keep YYYY-MM-DD prefix if ISO timestamp was passed
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
    return str.slice(0, 10);
  }
  return str;
}

function formatIsoOrString(val) {
  if (!val) return "";
  if (val instanceof Date) {
    return val.toISOString();
  }
  return String(val);
}
