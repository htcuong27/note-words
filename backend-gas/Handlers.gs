/**
 * Action Handlers for NoteWords GAS Web App
 *
 * Handles POST (`GET_WORDS`, `ADD_WORD`, `UPDATE_REVIEW`, `EDIT_WORD`, `DELETE_WORD`)
 * operations against the target language Google Sheet tab, isolated per authenticated `userEmail`.
 */

/**
 * Fetch all words belonging to `userEmail` from the target language sheet,
 * optionally filtered by dueOnly (using `clientToday` when provided) and `filterTag`.
 */
function handleGetWords(lang, dueOnly, userEmail, clientToday, filterTag) {
  const todayStr = resolveTodayDateString(clientToday);
  const cleanTag = cleanWordText(filterTag).toLowerCase();
  const sheet = getOrCreateSheet(lang);
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) {
    return [];
  }

  const values = sheet
    .getRange(2, 1, lastRow - 1, SHEET_HEADERS.length)
    .getValues();
  const words = [];

  for (let i = 0; i < values.length; i++) {
    const row = values[i];
    if (!row[0] && !row[1]) {
      continue; // Skip empty rows
    }

    const item = rowToObject(row);
    if (item.deletedAt) {
      continue; // Skip soft-deleted tombstones
    }
    if (!isRowOwnedByUser(item.ownerEmail, userEmail)) {
      continue;
    }
    if (cleanTag && !hasMatchingTag(item.tags, cleanTag)) {
      continue;
    }

    if (dueOnly) {
      if (!item.nextReviewDate || item.nextReviewDate <= todayStr) {
        words.push(item);
      }
    } else {
      words.push(item);
    }
  }

  return words;
}

/**
 * Add a new vocabulary word with auto EN->VI translation (if meaning is empty)
 * and default SM-2 values. Skips inserting if an identical word (after trim) already exists
 * for the same user.
 *
 * External API calls (`translateWord`, `fetchPhonetic`) run outside ScriptLock to avoid
 * blocking concurrent requests; duplicate check + row insert run atomically under ScriptLock.
 */
function handleAddWord(lang, payload, userEmail) {
  const word = enforceMaxLength(
    cleanWordText(payload.word),
    MAX_FIELD_LENGTHS.word,
    "word",
    false,
  );
  if (!word) {
    throw createAuthError("BAD_REQUEST", 'Field "word" is required.');
  }

  let meaning =
    payload.meaning !== undefined && payload.meaning !== null
      ? enforceMaxLength(
          String(payload.meaning).trim(),
          MAX_FIELD_LENGTHS.meaning,
          "meaning",
          false,
        )
      : "";

  const resolvedNextReviewDate = payload.nextReviewDate
    ? parseStrictDateOnly(payload.nextReviewDate, "nextReviewDate")
    : resolveTodayDateString(payload.clientToday);

  // Fast read-only pre-check to skip external translate/IPA calls on obvious duplicates
  const existingPre = findRowByWord(getOrCreateSheet(lang), word, null, userEmail);
  if (existingPre) {
    return {
      duplicate: true,
      data: rowToObject(existingPre.values),
    };
  }

  if (!meaning) {
    meaning = enforceMaxLength(
      translateWord(word, lang, payload.targetLang),
      MAX_FIELD_LENGTHS.meaning,
      "meaning",
      true,
    );
  }

  const context = payload.context
    ? enforceMaxLength(
        String(payload.context).trim(),
        MAX_FIELD_LENGTHS.context,
        "context",
        true,
      )
    : "";
  const sourceUrl = payload.sourceUrl
    ? enforceMaxLength(
        String(payload.sourceUrl).trim(),
        MAX_FIELD_LENGTHS.sourceUrl,
        "sourceUrl",
        true,
      )
    : "";
  let phonetic =
    payload.phonetic !== undefined && payload.phonetic !== null
      ? enforceMaxLength(
          String(payload.phonetic).trim(),
          MAX_FIELD_LENGTHS.phonetic,
          "phonetic",
          true,
        )
      : "";
  let partOfSpeech =
    payload.partOfSpeech !== undefined && payload.partOfSpeech !== null
      ? enforceMaxLength(
          normalizePartOfSpeech(payload.partOfSpeech),
          MAX_FIELD_LENGTHS.partOfSpeech,
          "partOfSpeech",
          true,
        )
      : "";
  const tags =
    payload.tags !== undefined && payload.tags !== null
      ? normalizeTags(payload.tags)
      : "";

  if (!phonetic || !partOfSpeech) {
    const lexical = fetchWordLexicalInfo(word, lang);
    if (!phonetic && lexical.phonetic) {
      phonetic = enforceMaxLength(
        lexical.phonetic,
        MAX_FIELD_LENGTHS.phonetic,
        "phonetic",
        true,
      );
    }
    if (!partOfSpeech && lexical.partOfSpeech) {
      partOfSpeech = enforceMaxLength(
        lexical.partOfSpeech,
        MAX_FIELD_LENGTHS.partOfSpeech,
        "partOfSpeech",
        true,
      );
    }
  }

  return withScriptLock(function () {
    const sheet = getOrCreateSheet(lang);
    const existing = findRowByWord(sheet, word, null, userEmail);
    if (existing) {
      return {
        duplicate: true,
        data: rowToObject(existing.values),
      };
    }

    const nowIso = new Date().toISOString();

    const newRecord = {
      id: Utilities.getUuid(),
      word: word,
      meaning: meaning,
      context: context,
      sourceUrl: sourceUrl,
      createdAt: nowIso,
      repetition: DEFAULT_SM2.repetition,
      interval: DEFAULT_SM2.interval,
      easeFactor: DEFAULT_SM2.easeFactor,
      nextReviewDate: resolvedNextReviewDate,
      lastReviewedAt: "",
      phonetic: phonetic,
      ownerEmail: String(userEmail || "").trim().toLowerCase(),
      partOfSpeech: partOfSpeech,
      updatedAt: nowIso,
      deletedAt: "",
      tags: tags,
    };

    const nextRow = sheet.getLastRow() + 1;
    const rowValues = objectToRow(newRecord);

    // Format date/string columns as plain text BEFORE setValues so Sheets won't coerce YYYY-MM-DD into a Date serial
    formatDateColumnsAsText(sheet, nextRow, true);
    sheet.getRange(nextRow, 1, 1, SHEET_HEADERS.length).setValues([rowValues]);

    return {
      duplicate: false,
      data: newRecord,
    };
  });
}

/**
 * Update SM-2 spaced repetition state for a word after a review session.
 * Accepts either explicit SM-2 values (repetition, interval, easeFactor, nextReviewDate)
 * or a SM-2 quality score (0..5) to calculate them server-side.
 */
function handleUpdateReview(lang, payload, userEmail) {
  const id = String(payload.id || "").trim();
  if (!id) {
    throw createAuthError("BAD_REQUEST", 'Field "id" is required.');
  }

  const sheet = getOrCreateSheet(lang);
  const match = findRowById(sheet, id);
  if (!match) {
    throw createAuthError("NOT_FOUND", "Word not found with id: " + id);
  }

  const current = rowToObject(match.values);
  if (current.deletedAt) {
    throw createAuthError("NOT_FOUND", "Word not found with id: " + id);
  }
  if (!isRowOwnedByUser(current.ownerEmail, userEmail)) {
    throw createAuthError("FORBIDDEN", "You do not have permission to review this word.");
  }

  let repetition = current.repetition;
  let interval = current.interval;
  let easeFactor = current.easeFactor;
  let nextReviewDate = current.nextReviewDate;

  const hasExplicitSm2 =
    payload.repetition !== undefined &&
    payload.interval !== undefined &&
    payload.easeFactor !== undefined &&
    payload.nextReviewDate !== undefined;

  if (hasExplicitSm2) {
    repetition = Number(payload.repetition);
    interval = Number(payload.interval);
    easeFactor = Number(payload.easeFactor);

    if (
      !Number.isFinite(repetition) ||
      repetition < 0 ||
      Math.floor(repetition) !== repetition
    ) {
      throw createAuthError(
        "BAD_REQUEST",
        'Field "repetition" must be a non-negative integer.',
      );
    }
    if (!Number.isFinite(interval) || interval < 0) {
      throw createAuthError(
        "BAD_REQUEST",
        'Field "interval" must be a non-negative finite number.',
      );
    }
    if (!Number.isFinite(easeFactor) || easeFactor < 1.3) {
      throw createAuthError(
        "BAD_REQUEST",
        'Field "easeFactor" must be a finite number >= 1.3.',
      );
    }

    nextReviewDate = parseStrictDateOnly(payload.nextReviewDate, "nextReviewDate");
  } else if (payload.quality !== undefined) {
    const parsedQuality = Number(payload.quality);
    if (!Number.isFinite(parsedQuality) || parsedQuality < 0 || parsedQuality > 5) {
      throw createAuthError(
        "BAD_REQUEST",
        'Field "quality" must be a finite number between 0 and 5.',
      );
    }
    const computed = calculateSm2(current, parsedQuality, payload.clientToday, payload.sm2Mode);
    repetition = computed.repetition;
    interval = computed.interval;
    easeFactor = computed.easeFactor;
    nextReviewDate = computed.nextReviewDate;
  } else {
    throw createAuthError(
      "BAD_REQUEST",
      "Provide either (repetition, interval, easeFactor, nextReviewDate) or (quality: 0-5).",
    );
  }

  const nowIso = new Date().toISOString();
  const lastReviewedAt = payload.lastReviewedAt
    ? String(payload.lastReviewedAt)
    : nowIso;
  const normalizedOwner = current.ownerEmail || String(userEmail || "").trim().toLowerCase();

  const updated = {
    id: current.id,
    word: current.word,
    meaning: current.meaning,
    context: current.context,
    sourceUrl: current.sourceUrl,
    createdAt: current.createdAt,
    repetition: repetition,
    interval: interval,
    easeFactor: Math.round(easeFactor * 100) / 100,
    nextReviewDate: nextReviewDate,
    lastReviewedAt: lastReviewedAt,
    phonetic: current.phonetic,
    ownerEmail: normalizedOwner,
    partOfSpeech: current.partOfSpeech,
    updatedAt: nowIso,
    deletedAt: "",
    tags: current.tags,
  };

  // Format date columns (J:K, O:P) BEFORE writing and update SM-2 columns (G:K) + sync timestamps (O:P)
  formatDateColumnsAsText(sheet, match.rowIndex, false);
  sheet
    .getRange(match.rowIndex, 7, 1, 5)
    .setValues([
      [
        updated.repetition,
        updated.interval,
        updated.easeFactor,
        updated.nextReviewDate,
        updated.lastReviewedAt,
      ],
    ]);
  sheet
    .getRange(match.rowIndex, 15, 1, 2)
    .setValues([[updated.updatedAt, ""]]);

  // Backfill legacy row ownerEmail if it was empty
  if (!current.ownerEmail && normalizedOwner) {
    sheet
      .getRange(match.rowIndex, 13)
      .setValue(sanitizeCellForSheets(normalizedOwner));
  }

  // Best-effort review log append to hidden `_ReviewLogs` tab
  appendReviewLogs([
    {
      timestamp: lastReviewedAt,
      ownerEmail: normalizedOwner,
      lang: lang,
      wordId: updated.id,
      quality:
        payload.quality !== undefined && payload.quality !== null
          ? Number(payload.quality)
          : "",
      interval: updated.interval,
      easeFactor: updated.easeFactor,
      mode: payload.mode || "flashcard",
    },
  ]);

  return updated;
}

/**
 * Edit word content fields (word, meaning, context, sourceUrl, phonetic, partOfSpeech)
 * without resetting SM-2 progress.
 * Runs optional `autoTranslate` outside ScriptLock and performs the atomic re-check + write under ScriptLock.
 */
function handleEditWord(lang, payload, userEmail) {
  const id = String(payload.id || "").trim();
  if (!id) {
    throw createAuthError("BAD_REQUEST", 'Field "id" is required.');
  }

  if (payload.word !== undefined) {
    const candidateWord = enforceMaxLength(
      cleanWordText(payload.word),
      MAX_FIELD_LENGTHS.word,
      "word",
      false,
    );
    if (!candidateWord) {
      throw createAuthError("BAD_REQUEST", 'Field "word" cannot be empty.');
    }
  }

  if (payload.meaning !== undefined) {
    enforceMaxLength(
      String(payload.meaning).trim(),
      MAX_FIELD_LENGTHS.meaning,
      "meaning",
      false,
    );
  }

  // Run external translation outside ScriptLock when requested and meaning is empty
  let autoTranslatedMeaning = "";
  if (payload.autoTranslate === true) {
    const preSheet = getOrCreateSheet(lang);
    const preMatch = findRowById(preSheet, id);
    if (!preMatch) {
      throw createAuthError("NOT_FOUND", "Word not found with id: " + id);
    }
    const preCurrent = rowToObject(preMatch.values);
    if (preCurrent.deletedAt) {
      throw createAuthError("NOT_FOUND", "Word not found with id: " + id);
    }
    if (!isRowOwnedByUser(preCurrent.ownerEmail, userEmail)) {
      throw createAuthError("FORBIDDEN", "You do not have permission to edit this word.");
    }
    const preWord =
      payload.word !== undefined
        ? cleanWordText(payload.word)
        : cleanWordText(preCurrent.word);
    const preMeaning =
      payload.meaning !== undefined
        ? String(payload.meaning).trim()
        : preCurrent.meaning;
    if (preWord && !preMeaning) {
      autoTranslatedMeaning = enforceMaxLength(
        translateWord(preWord, lang, payload.targetLang),
        MAX_FIELD_LENGTHS.meaning,
        "meaning",
        true,
      );
    }
  }

  return withScriptLock(function () {
    const sheet = getOrCreateSheet(lang);
    const match = findRowById(sheet, id);
    if (!match) {
      throw createAuthError("NOT_FOUND", "Word not found with id: " + id);
    }

    const current = rowToObject(match.values);
    if (current.deletedAt) {
      throw createAuthError("NOT_FOUND", "Word not found with id: " + id);
    }
    if (!isRowOwnedByUser(current.ownerEmail, userEmail)) {
      throw createAuthError("FORBIDDEN", "You do not have permission to edit this word.");
    }

    const updatedWord =
      payload.word !== undefined
        ? enforceMaxLength(
            cleanWordText(payload.word),
            MAX_FIELD_LENGTHS.word,
            "word",
            false,
          )
        : cleanWordText(current.word);
    if (!updatedWord) {
      throw createAuthError("BAD_REQUEST", 'Field "word" cannot be empty.');
    }

    // Only scan for duplicates within the same user's rows if the canonical word text actually changed
    if (normalizeWordKey(updatedWord) !== normalizeWordKey(current.word)) {
      const duplicateMatch = findRowByWord(sheet, updatedWord, id, userEmail);
      if (duplicateMatch) {
        throw createAuthError("CONFLICT", 'Word "' + updatedWord + '" already exists.');
      }
    }

    let updatedMeaning =
      payload.meaning !== undefined
        ? enforceMaxLength(
            String(payload.meaning).trim(),
            MAX_FIELD_LENGTHS.meaning,
            "meaning",
            false,
          )
        : current.meaning;

    if (payload.autoTranslate === true && !updatedMeaning && autoTranslatedMeaning) {
      updatedMeaning = autoTranslatedMeaning;
    }

    const nowIso = new Date().toISOString();
    const normalizedOwner = current.ownerEmail || String(userEmail || "").trim().toLowerCase();

    const updated = {
      id: current.id,
      word: updatedWord,
      meaning: updatedMeaning,
      context:
        payload.context !== undefined
          ? enforceMaxLength(
              String(payload.context).trim(),
              MAX_FIELD_LENGTHS.context,
              "context",
              true,
            )
          : current.context,
      sourceUrl:
        payload.sourceUrl !== undefined
          ? enforceMaxLength(
              String(payload.sourceUrl).trim(),
              MAX_FIELD_LENGTHS.sourceUrl,
              "sourceUrl",
              true,
            )
          : current.sourceUrl,
      createdAt: current.createdAt,
      repetition: current.repetition,
      interval: current.interval,
      easeFactor: current.easeFactor,
      nextReviewDate: current.nextReviewDate,
      lastReviewedAt: current.lastReviewedAt,
      phonetic:
        payload.phonetic !== undefined
          ? enforceMaxLength(
              String(payload.phonetic).trim(),
              MAX_FIELD_LENGTHS.phonetic,
              "phonetic",
              true,
            )
          : current.phonetic,
      ownerEmail: normalizedOwner,
      partOfSpeech:
        payload.partOfSpeech !== undefined
          ? enforceMaxLength(
              normalizePartOfSpeech(payload.partOfSpeech),
              MAX_FIELD_LENGTHS.partOfSpeech,
              "partOfSpeech",
              true,
            )
          : current.partOfSpeech,
      updatedAt: nowIso,
      deletedAt: "",
      tags:
        payload.tags !== undefined
          ? normalizeTags(payload.tags)
          : current.tags,
    };

    // Write only editable content columns (B:E, L, M, N, Q) + sync timestamps (O:P), leaving date & SM-2 columns untouched
    sheet
      .getRange(match.rowIndex, 2, 1, 4)
      .setValues([
        [
          sanitizeCellForSheets(updated.word),
          sanitizeCellForSheets(updated.meaning),
          sanitizeCellForSheets(updated.context),
          sanitizeCellForSheets(updated.sourceUrl),
        ],
      ]);
    if (updated.phonetic !== current.phonetic) {
      sheet
        .getRange(match.rowIndex, 12)
        .setValue(sanitizeCellForSheets(updated.phonetic));
    }
    if (!current.ownerEmail && normalizedOwner) {
      sheet
        .getRange(match.rowIndex, 13)
        .setValue(sanitizeCellForSheets(normalizedOwner));
    }
    if (updated.partOfSpeech !== current.partOfSpeech) {
      sheet
        .getRange(match.rowIndex, 14)
        .setValue(sanitizeCellForSheets(updated.partOfSpeech));
    }
    sheet.getRange(match.rowIndex, 15, 1, 2).setNumberFormat("@");
    sheet
      .getRange(match.rowIndex, 15, 1, 2)
      .setValues([[updated.updatedAt, ""]]);
    if (updated.tags !== current.tags) {
      sheet
        .getRange(match.rowIndex, 17)
        .setValue(sanitizeCellForSheets(updated.tags));
    }
    return updated;
  });
}

/**
 * Soft-delete a word row by id (only if owned by `userEmail`) by stamping
 * `deletedAt` and `updatedAt` so delta-sync clients observe tombstones.
 */
function handleDeleteWord(lang, payload, userEmail) {
  const id = String(payload.id || "").trim();
  if (!id) {
    throw createAuthError("BAD_REQUEST", 'Field "id" is required.');
  }

  const sheet = getOrCreateSheet(lang);
  const match = findRowById(sheet, id);
  if (!match) {
    throw createAuthError("NOT_FOUND", "Word not found with id: " + id);
  }

  const current = rowToObject(match.values);
  if (current.deletedAt) {
    throw createAuthError("NOT_FOUND", "Word not found with id: " + id);
  }
  if (!isRowOwnedByUser(current.ownerEmail, userEmail)) {
    throw createAuthError("FORBIDDEN", "You do not have permission to delete this word.");
  }

  const nowIso = new Date().toISOString();
  const normalizedOwner = current.ownerEmail || String(userEmail || "").trim().toLowerCase();

  sheet.getRange(match.rowIndex, 15, 1, 2).setNumberFormat("@");
  sheet.getRange(match.rowIndex, 15, 1, 2).setValues([[nowIso, nowIso]]);
  if (!current.ownerEmail && normalizedOwner) {
    sheet
      .getRange(match.rowIndex, 13)
      .setValue(sanitizeCellForSheets(normalizedOwner));
  }
  return id;
}

/**
 * Batch-backfill `partOfSpeech` for existing English words owned by `userEmail`
 * that currently have an empty `partOfSpeech` column.
 */
function handleBackfillPartOfSpeech(lang, payload, userEmail) {
  if (!isEnglishLang(lang)) {
    return {
      updatedCount: 0,
      checkedCount: 0,
      remainingCount: 0,
      skippedIds: [],
      updatedItems: [],
    };
  }

  const parsedLimit = Number(payload && payload.limit);
  const limit = isFinite(parsedLimit)
    ? Math.max(1, Math.min(50, Math.floor(parsedLimit)))
    : 20;

  const skipIdMap = {};
  const rawSkipIds = Array.isArray(payload && payload.skipIds)
    ? payload.skipIds
    : [];
  for (let i = 0; i < rawSkipIds.length; i++) {
    const sid = String(rawSkipIds[i] || "").trim();
    if (sid) skipIdMap[sid] = true;
  }

  const sheet = getOrCreateSheet(lang);
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) {
    return {
      updatedCount: 0,
      checkedCount: 0,
      remainingCount: 0,
      skippedIds: [],
      updatedItems: [],
    };
  }

  const values = sheet
    .getRange(2, 1, lastRow - 1, SHEET_HEADERS.length)
    .getValues();
  const candidates = [];
  for (let i = 0; i < values.length; i++) {
    const row = values[i];
    if (!row[0] && !row[1]) continue;
    const item = rowToObject(row);
    if (item.deletedAt) continue;
    if (!isRowOwnedByUser(item.ownerEmail, userEmail)) continue;
    if (item.partOfSpeech || skipIdMap[item.id]) continue;
    candidates.push(item);
  }

  const batch = candidates.slice(0, limit);
  const remainingCount = Math.max(0, candidates.length - batch.length);
  const foundById = {};
  const skippedIds = [];

  const batchWords = batch.map(function (item) {
    return item.word;
  });
  const posByCleanedWord = fetchPartOfSpeechBatch(batchWords, lang);

  for (let i = 0; i < batch.length; i++) {
    const item = batch[i];
    const cleaned = cleanEnglishLookupWord(item.word);
    const pos = cleaned ? posByCleanedWord[cleaned] || "" : "";
    if (pos) {
      foundById[item.id] = pos;
    } else {
      skippedIds.push(item.id);
    }
  }

  const foundIds = Object.keys(foundById);
  const updatedItems = [];

  if (foundIds.length > 0) {
    withScriptLock(function () {
      const lockedSheet = getOrCreateSheet(lang);
      const lockedLastRow = lockedSheet.getLastRow();
      if (lockedLastRow <= 1) return;

      const currentRows = lockedSheet
        .getRange(2, 1, lockedLastRow - 1, SHEET_HEADERS.length)
        .getValues();

      const nowIso = new Date().toISOString();
      const colNOValues = new Array(currentRows.length);
      for (let i = 0; i < currentRows.length; i++) {
        const row = currentRows[i];
        const rowId = String(row[0] || "").trim();
        const existingPosRaw = row[13];
        const existingUpdatedAt = formatIsoOrString(row[14]);
        const existingDeletedAt = formatIsoOrString(row[15]);

        if (
          foundById[rowId] &&
          !existingDeletedAt &&
          isRowOwnedByUser(row[12], userEmail) &&
          !normalizePartOfSpeech(existingPosRaw)
        ) {
          const posVal = foundById[rowId];
          colNOValues[i] = [sanitizeCellForSheets(posVal), nowIso];
          updatedItems.push({
            id: rowId,
            partOfSpeech: posVal,
          });
        } else {
          colNOValues[i] = [
            typeof existingPosRaw === "string"
              ? sanitizeCellForSheets(existingPosRaw)
              : existingPosRaw,
            existingUpdatedAt,
          ];
        }
      }

      if (updatedItems.length > 0) {
        lockedSheet
          .getRange(2, 15, colNOValues.length, 1)
          .setNumberFormat("@");
        lockedSheet
          .getRange(2, 14, colNOValues.length, 2)
          .setValues(colNOValues);
      }
    });
  }

  return {
    updatedCount: updatedItems.length,
    checkedCount: batch.length,
    remainingCount: remainingCount,
    skippedIds: skippedIds,
    updatedItems: updatedItems,
  };
}

/**
 * Incremental delta sync for `userEmail`.
 * - If `since` is omitted/empty: returns all active words (`fullSync: true`, `deletedIds: []`).
 * - If `since` is provided (ISO-8601): returns only rows owned by `userEmail` with `updatedAt > since`,
 *   split into `upserted` (active) and `deletedIds` (soft-deleted tombstones).
 */
function handleSyncDelta(lang, payload, userEmail) {
  if (
    payload &&
    payload.clientToday !== undefined &&
    payload.clientToday !== null &&
    String(payload.clientToday).trim() !== ""
  ) {
    parseStrictDateOnly(payload.clientToday, "clientToday");
  }

  const rawSince = String((payload && payload.since) || "").trim();
  let sinceMs = null;
  if (rawSince) {
    const parsedMs = Date.parse(rawSince);
    if (!Number.isFinite(parsedMs)) {
      throw createAuthError(
        "BAD_REQUEST",
        'Field "since" must be a valid ISO-8601 timestamp.',
      );
    }
    sinceMs = parsedMs;
  }

  // Capture serverTime BEFORE reading sheet so concurrent writes at the same ms are not missed next poll
  const serverTime = new Date().toISOString();
  const fullSync = sinceMs === null;
  const sheet = getOrCreateSheet(lang);
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) {
    return {
      upserted: [],
      deletedIds: [],
      serverTime: serverTime,
      fullSync: fullSync,
    };
  }

  const values = sheet
    .getRange(2, 1, lastRow - 1, SHEET_HEADERS.length)
    .getValues();
  const upserted = [];
  const deletedIds = [];

  for (let i = 0; i < values.length; i++) {
    const row = values[i];
    if (!row[0] && !row[1]) continue;

    const item = rowToObject(row);
    if (!isRowOwnedByUser(item.ownerEmail, userEmail)) continue;

    if (fullSync) {
      if (!item.deletedAt) {
        upserted.push(item);
      }
      continue;
    }

    const effectiveUpdatedAt = item.updatedAt || item.lastReviewedAt || item.createdAt;
    const rowMs = effectiveUpdatedAt ? Date.parse(effectiveUpdatedAt) : 0;
    if (Number.isFinite(rowMs) && rowMs > sinceMs) {
      if (item.deletedAt) {
        deletedIds.push(item.id);
      } else {
        upserted.push(item);
      }
    }
  }

  return {
    upserted: upserted,
    deletedIds: deletedIds,
    serverTime: serverTime,
    fullSync: fullSync,
  };
}

/**
 * Batch sync mutations (`ADD`, `REVIEW`, `EDIT`, `DELETE`, max 100 ops/request).
 * Pre-enrichment (translation & parallel Datamuse/Dictionary lookup) runs outside ScriptLock;
 * all sheet reads/writes execute atomically in RAM under a single ScriptLock and commit in 1 batch `setValues()`.
 */
function handleBatchSync(lang, payload, userEmail) {
  const ops = payload && payload.ops;
  if (!Array.isArray(ops)) {
    throw createAuthError("BAD_REQUEST", 'Field "ops" must be an array.');
  }
  if (ops.length > MAX_BATCH_SYNC_OPS) {
    throw createAuthError(
      "BAD_REQUEST",
      "BATCH_SYNC supports at most " + MAX_BATCH_SYNC_OPS + " operations per request.",
    );
  }

  const resolvedToday = resolveTodayDateString(payload && payload.clientToday);
  if (ops.length === 0) {
    return {
      results: [],
      serverTime: new Date().toISOString(),
    };
  }

  // --- Phase 1: Pre-enrichment OUTSIDE ScriptLock ---
  const wordsNeedingLexical = [];
  const wordsNeedingTranslation = [];
  const seenTranslateKey = {};
  const editAutoTranslateIds = {};
  let hasEditAutoTranslate = false;

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i] || {};
    const type = String(op.type || "").trim().toUpperCase();
    const p = op.payload || {};

    if (type === "ADD") {
      const cleaned = cleanWordText(p.word);
      if (!cleaned || cleaned.length > MAX_FIELD_LENGTHS.word) continue;

      const meaning =
        p.meaning !== undefined && p.meaning !== null
          ? String(p.meaning).trim()
          : "";
      if (!meaning) {
        const key = normalizeWordKey(cleaned);
        if (!seenTranslateKey[key]) {
          seenTranslateKey[key] = true;
          wordsNeedingTranslation.push(cleaned);
        }
      }

      const phonetic =
        p.phonetic !== undefined && p.phonetic !== null
          ? String(p.phonetic).trim()
          : "";
      const pos =
        p.partOfSpeech !== undefined && p.partOfSpeech !== null
          ? normalizePartOfSpeech(p.partOfSpeech)
          : "";
      if (!phonetic || !pos) {
        wordsNeedingLexical.push(cleaned);
      }
    } else if (type === "EDIT" && p.autoTranslate === true) {
      const editId = String(p.id || "").trim();
      if (editId) {
        editAutoTranslateIds[editId] = true;
        hasEditAutoTranslate = true;
      }
    }
  }

  // If any EDIT op requests autoTranslate, pre-read sheet once outside lock to determine candidate word/meaning
  if (hasEditAutoTranslate) {
    const preSheet = getOrCreateSheet(lang);
    const preLastRow = preSheet.getLastRow();
    if (preLastRow > 1) {
      const preRows = preSheet
        .getRange(2, 1, preLastRow - 1, SHEET_HEADERS.length)
        .getValues();
      const preById = {};
      for (let i = 0; i < preRows.length; i++) {
        const rid = String(preRows[i][0] || "").trim();
        if (editAutoTranslateIds[rid]) {
          preById[rid] = rowToObject(preRows[i]);
        }
      }
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i] || {};
        const type = String(op.type || "").trim().toUpperCase();
        const p = op.payload || {};
        if (type !== "EDIT" || p.autoTranslate !== true) continue;
        const existing = preById[String(p.id || "").trim()];
        if (!existing || existing.deletedAt || !isRowOwnedByUser(existing.ownerEmail, userEmail)) {
          continue;
        }
        const preWord =
          p.word !== undefined ? cleanWordText(p.word) : cleanWordText(existing.word);
        const preMeaning =
          p.meaning !== undefined ? String(p.meaning).trim() : existing.meaning;
        if (preWord && !preMeaning) {
          const key = normalizeWordKey(preWord);
          if (!seenTranslateKey[key]) {
            seenTranslateKey[key] = true;
            wordsNeedingTranslation.push(preWord);
          }
        }
      }
    }
  }

  const lexicalByCleaned =
    wordsNeedingLexical.length > 0
      ? fetchWordLexicalInfoBatch(wordsNeedingLexical, lang)
      : {};

  const translatedByKey = {};
  for (let i = 0; i < wordsNeedingTranslation.length; i++) {
    const w = wordsNeedingTranslation[i];
    const key = normalizeWordKey(w);
    translatedByKey[key] = enforceMaxLength(
      translateWord(w, lang, payload && payload.targetLang),
      MAX_FIELD_LENGTHS.meaning,
      "meaning",
      true,
    );
  }

  // --- Phase 2: Atomic execution & single batch write INSIDE ScriptLock ---
  return withScriptLock(function () {
    const sheet = getOrCreateSheet(lang);
    const initialLastRow = sheet.getLastRow();
    const initialRows =
      initialLastRow > 1
        ? sheet
            .getRange(2, 1, initialLastRow - 1, SHEET_HEADERS.length)
            .getValues()
        : [];

    const initialRowCount = initialRows.length;
    const objects = new Array(initialRowCount);
    const idToIdx = {};
    const wordKeyToIdx = {};

    for (let i = 0; i < initialRowCount; i++) {
      const obj = rowToObject(initialRows[i]);
      objects[i] = obj;
      if (obj.id) {
        idToIdx[obj.id] = i;
      }
      if (
        !obj.deletedAt &&
        obj.word &&
        isRowOwnedByUser(obj.ownerEmail, userEmail)
      ) {
        wordKeyToIdx[normalizeWordKey(obj.word)] = i;
      }
    }

    const nowIso = new Date().toISOString();
    const normalizedUserEmail = String(userEmail || "").trim().toLowerCase();
    const results = [];
    let dirtyExisting = false;
    const appendedObjects = [];
    const reviewLogEntries = [];

    for (let i = 0; i < ops.length; i++) {
      const op = ops[i] || {};
      const clientOpId =
        op.clientOpId !== undefined && op.clientOpId !== null
          ? String(op.clientOpId)
          : "op_" + i;
      const type = String(op.type || "").trim().toUpperCase();
      const p = op.payload || {};

      try {
        if (type === "ADD") {
          const word = enforceMaxLength(
            cleanWordText(p.word),
            MAX_FIELD_LENGTHS.word,
            "word",
            false,
          );
          if (!word) {
            throw createAuthError("BAD_REQUEST", 'Field "word" is required.');
          }

          let meaning =
            p.meaning !== undefined && p.meaning !== null
              ? enforceMaxLength(
                  String(p.meaning).trim(),
                  MAX_FIELD_LENGTHS.meaning,
                  "meaning",
                  false,
                )
              : "";

          const nextReviewDate = p.nextReviewDate
            ? parseStrictDateOnly(p.nextReviewDate, "nextReviewDate")
            : p.clientToday
              ? resolveTodayDateString(p.clientToday)
              : resolvedToday;

          const wordKey = normalizeWordKey(word);
          if (wordKeyToIdx[wordKey] !== undefined) {
            const existingObj = objects[wordKeyToIdx[wordKey]];
            results.push({
              clientOpId: clientOpId,
              ok: true,
              duplicate: true,
              id: existingObj.id,
              word: existingObj,
            });
            continue;
          }

          if (!meaning && translatedByKey[wordKey]) {
            meaning = translatedByKey[wordKey];
          }

          const context = p.context
            ? enforceMaxLength(String(p.context).trim(), MAX_FIELD_LENGTHS.context, "context", true)
            : "";
          const sourceUrl = p.sourceUrl
            ? enforceMaxLength(String(p.sourceUrl).trim(), MAX_FIELD_LENGTHS.sourceUrl, "sourceUrl", true)
            : "";
          let phonetic =
            p.phonetic !== undefined && p.phonetic !== null
              ? enforceMaxLength(String(p.phonetic).trim(), MAX_FIELD_LENGTHS.phonetic, "phonetic", true)
              : "";
          let partOfSpeech =
            p.partOfSpeech !== undefined && p.partOfSpeech !== null
              ? enforceMaxLength(normalizePartOfSpeech(p.partOfSpeech), MAX_FIELD_LENGTHS.partOfSpeech, "partOfSpeech", true)
              : "";

          const cleanedLookup = cleanEnglishLookupWord(word);
          const lexical = cleanedLookup ? lexicalByCleaned[cleanedLookup] : null;
          if (lexical) {
            if (!phonetic && lexical.phonetic) {
              phonetic = enforceMaxLength(lexical.phonetic, MAX_FIELD_LENGTHS.phonetic, "phonetic", true);
            }
            if (!partOfSpeech && lexical.partOfSpeech) {
              partOfSpeech = enforceMaxLength(lexical.partOfSpeech, MAX_FIELD_LENGTHS.partOfSpeech, "partOfSpeech", true);
            }
          }

          const newRecord = {
            id: Utilities.getUuid(),
            word: word,
            meaning: meaning,
            context: context,
            sourceUrl: sourceUrl,
            createdAt: nowIso,
            repetition: DEFAULT_SM2.repetition,
            interval: DEFAULT_SM2.interval,
            easeFactor: DEFAULT_SM2.easeFactor,
            nextReviewDate: nextReviewDate,
            lastReviewedAt: "",
            phonetic: phonetic,
            ownerEmail: normalizedUserEmail,
            partOfSpeech: partOfSpeech,
            updatedAt: nowIso,
            deletedAt: "",
            tags: p.tags !== undefined && p.tags !== null ? normalizeTags(p.tags) : "",
          };

          const newIdx = objects.length;
          objects.push(newRecord);
          appendedObjects.push(newRecord);
          idToIdx[newRecord.id] = newIdx;
          wordKeyToIdx[wordKey] = newIdx;

          results.push({
            clientOpId: clientOpId,
            ok: true,
            duplicate: false,
            id: newRecord.id,
            word: newRecord,
          });
        } else if (type === "REVIEW") {
          const id = String(p.id || "").trim();
          if (!id) {
            throw createAuthError("BAD_REQUEST", 'Field "id" is required.');
          }
          const idx = idToIdx[id];
          if (idx === undefined) {
            throw createAuthError("NOT_FOUND", "Word not found with id: " + id);
          }
          const current = objects[idx];
          if (current.deletedAt) {
            throw createAuthError("NOT_FOUND", "Word not found with id: " + id);
          }
          if (!isRowOwnedByUser(current.ownerEmail, userEmail)) {
            throw createAuthError("FORBIDDEN", "You do not have permission to review this word.");
          }

          let repetition = current.repetition;
          let interval = current.interval;
          let easeFactor = current.easeFactor;
          let nextReviewDate = current.nextReviewDate;

          const hasExplicitSm2 =
            p.repetition !== undefined &&
            p.interval !== undefined &&
            p.easeFactor !== undefined &&
            p.nextReviewDate !== undefined;

          if (hasExplicitSm2) {
            repetition = Number(p.repetition);
            interval = Number(p.interval);
            easeFactor = Number(p.easeFactor);
            if (!Number.isFinite(repetition) || repetition < 0 || Math.floor(repetition) !== repetition) {
              throw createAuthError("BAD_REQUEST", 'Field "repetition" must be a non-negative integer.');
            }
            if (!Number.isFinite(interval) || interval < 0) {
              throw createAuthError("BAD_REQUEST", 'Field "interval" must be a non-negative finite number.');
            }
            if (!Number.isFinite(easeFactor) || easeFactor < 1.3) {
              throw createAuthError("BAD_REQUEST", 'Field "easeFactor" must be a finite number >= 1.3.');
            }
            nextReviewDate = parseStrictDateOnly(p.nextReviewDate, "nextReviewDate");
          } else if (p.quality !== undefined) {
            const parsedQuality = Number(p.quality);
            if (!Number.isFinite(parsedQuality) || parsedQuality < 0 || parsedQuality > 5) {
              throw createAuthError("BAD_REQUEST", 'Field "quality" must be a finite number between 0 and 5.');
            }
            const opToday = p.clientToday ? resolveTodayDateString(p.clientToday) : resolvedToday;
            const computed = calculateSm2(current, parsedQuality, opToday, p.sm2Mode || (payload && payload.sm2Mode));
            repetition = computed.repetition;
            interval = computed.interval;
            easeFactor = computed.easeFactor;
            nextReviewDate = computed.nextReviewDate;
          } else {
            throw createAuthError(
              "BAD_REQUEST",
              "Provide either (repetition, interval, easeFactor, nextReviewDate) or (quality: 0-5).",
            );
          }

          const updated = {
            id: current.id,
            word: current.word,
            meaning: current.meaning,
            context: current.context,
            sourceUrl: current.sourceUrl,
            createdAt: current.createdAt,
            repetition: repetition,
            interval: interval,
            easeFactor: Math.round(easeFactor * 100) / 100,
            nextReviewDate: nextReviewDate,
            lastReviewedAt: p.lastReviewedAt ? String(p.lastReviewedAt) : nowIso,
            phonetic: current.phonetic,
            ownerEmail: current.ownerEmail || normalizedUserEmail,
            partOfSpeech: current.partOfSpeech,
            updatedAt: nowIso,
            deletedAt: "",
            tags: current.tags,
          };

          objects[idx] = updated;
          if (idx < initialRowCount) {
            dirtyExisting = true;
          } else {
            appendedObjects[idx - initialRowCount] = updated;
          }

          reviewLogEntries.push({
            timestamp: updated.lastReviewedAt,
            ownerEmail: updated.ownerEmail,
            lang: lang,
            wordId: updated.id,
            quality:
              p.quality !== undefined && p.quality !== null
                ? Number(p.quality)
                : "",
            interval: updated.interval,
            easeFactor: updated.easeFactor,
            mode: p.mode || "flashcard",
          });

          results.push({
            clientOpId: clientOpId,
            ok: true,
            id: updated.id,
            word: updated,
          });
        } else if (type === "EDIT") {
          const id = String(p.id || "").trim();
          if (!id) {
            throw createAuthError("BAD_REQUEST", 'Field "id" is required.');
          }
          const idx = idToIdx[id];
          if (idx === undefined) {
            throw createAuthError("NOT_FOUND", "Word not found with id: " + id);
          }
          const current = objects[idx];
          if (current.deletedAt) {
            throw createAuthError("NOT_FOUND", "Word not found with id: " + id);
          }
          if (!isRowOwnedByUser(current.ownerEmail, userEmail)) {
            throw createAuthError("FORBIDDEN", "You do not have permission to edit this word.");
          }

          const updatedWord =
            p.word !== undefined
              ? enforceMaxLength(cleanWordText(p.word), MAX_FIELD_LENGTHS.word, "word", false)
              : cleanWordText(current.word);
          if (!updatedWord) {
            throw createAuthError("BAD_REQUEST", 'Field "word" cannot be empty.');
          }

          const oldWordKey = normalizeWordKey(current.word);
          const newWordKey = normalizeWordKey(updatedWord);
          if (newWordKey !== oldWordKey && wordKeyToIdx[newWordKey] !== undefined && wordKeyToIdx[newWordKey] !== idx) {
            throw createAuthError("CONFLICT", 'Word "' + updatedWord + '" already exists.');
          }

          let updatedMeaning =
            p.meaning !== undefined
              ? enforceMaxLength(String(p.meaning).trim(), MAX_FIELD_LENGTHS.meaning, "meaning", false)
              : current.meaning;
          if (p.autoTranslate === true && !updatedMeaning && translatedByKey[newWordKey]) {
            updatedMeaning = translatedByKey[newWordKey];
          }

          const updated = {
            id: current.id,
            word: updatedWord,
            meaning: updatedMeaning,
            context:
              p.context !== undefined
                ? enforceMaxLength(String(p.context).trim(), MAX_FIELD_LENGTHS.context, "context", true)
                : current.context,
            sourceUrl:
              p.sourceUrl !== undefined
                ? enforceMaxLength(String(p.sourceUrl).trim(), MAX_FIELD_LENGTHS.sourceUrl, "sourceUrl", true)
                : current.sourceUrl,
            createdAt: current.createdAt,
            repetition: current.repetition,
            interval: current.interval,
            easeFactor: current.easeFactor,
            nextReviewDate: current.nextReviewDate,
            lastReviewedAt: current.lastReviewedAt,
            phonetic:
              p.phonetic !== undefined
                ? enforceMaxLength(String(p.phonetic).trim(), MAX_FIELD_LENGTHS.phonetic, "phonetic", true)
                : current.phonetic,
            ownerEmail: current.ownerEmail || normalizedUserEmail,
            partOfSpeech:
              p.partOfSpeech !== undefined
                ? enforceMaxLength(normalizePartOfSpeech(p.partOfSpeech), MAX_FIELD_LENGTHS.partOfSpeech, "partOfSpeech", true)
                : current.partOfSpeech,
            updatedAt: nowIso,
            deletedAt: "",
            tags: p.tags !== undefined ? normalizeTags(p.tags) : current.tags,
          };

          if (newWordKey !== oldWordKey) {
            delete wordKeyToIdx[oldWordKey];
            wordKeyToIdx[newWordKey] = idx;
          }
          objects[idx] = updated;
          if (idx < initialRowCount) {
            dirtyExisting = true;
          } else {
            appendedObjects[idx - initialRowCount] = updated;
          }

          results.push({
            clientOpId: clientOpId,
            ok: true,
            id: updated.id,
            word: updated,
          });
        } else if (type === "DELETE") {
          const id = String(p.id || "").trim();
          if (!id) {
            throw createAuthError("BAD_REQUEST", 'Field "id" is required.');
          }
          const idx = idToIdx[id];
          if (idx === undefined) {
            throw createAuthError("NOT_FOUND", "Word not found with id: " + id);
          }
          const current = objects[idx];
          if (current.deletedAt) {
            throw createAuthError("NOT_FOUND", "Word not found with id: " + id);
          }
          if (!isRowOwnedByUser(current.ownerEmail, userEmail)) {
            throw createAuthError("FORBIDDEN", "You do not have permission to delete this word.");
          }

          const softDeleted = {
            id: current.id,
            word: current.word,
            meaning: current.meaning,
            context: current.context,
            sourceUrl: current.sourceUrl,
            createdAt: current.createdAt,
            repetition: current.repetition,
            interval: current.interval,
            easeFactor: current.easeFactor,
            nextReviewDate: current.nextReviewDate,
            lastReviewedAt: current.lastReviewedAt,
            phonetic: current.phonetic,
            ownerEmail: current.ownerEmail || normalizedUserEmail,
            partOfSpeech: current.partOfSpeech,
            updatedAt: nowIso,
            deletedAt: nowIso,
            tags: current.tags,
          };

          delete wordKeyToIdx[normalizeWordKey(current.word)];
          objects[idx] = softDeleted;
          if (idx < initialRowCount) {
            dirtyExisting = true;
          } else {
            appendedObjects[idx - initialRowCount] = softDeleted;
          }

          results.push({
            clientOpId: clientOpId,
            ok: true,
            id: softDeleted.id,
          });
        } else {
          throw createAuthError("BAD_REQUEST", "Unsupported batch op type: " + type);
        }
      } catch (opErr) {
        results.push({
          clientOpId: clientOpId,
          ok: false,
          code: opErr && opErr.code ? opErr.code : "INTERNAL_ERROR",
          error: opErr && opErr.message ? opErr.message : String(opErr),
        });
      }
    }

    // Commit all changes in a single batched setValues() RPC
    if (dirtyExisting) {
      const fullMatrix = new Array(objects.length);
      for (let i = 0; i < objects.length; i++) {
        fullMatrix[i] = objectToRow(objects[i]);
      }
      formatDateColumnsAsTextForRange(sheet, 2, fullMatrix.length);
      sheet
        .getRange(2, 1, fullMatrix.length, SHEET_HEADERS.length)
        .setValues(fullMatrix);
    } else if (appendedObjects.length > 0) {
      const appendMatrix = new Array(appendedObjects.length);
      for (let i = 0; i < appendedObjects.length; i++) {
        appendMatrix[i] = objectToRow(appendedObjects[i]);
      }
      const startRow = initialLastRow + 1;
      formatDateColumnsAsTextForRange(sheet, startRow, appendMatrix.length);
      sheet
        .getRange(startRow, 1, appendMatrix.length, SHEET_HEADERS.length)
        .setValues(appendMatrix);
    }

    if (reviewLogEntries.length > 0) {
      appendReviewLogs(reviewLogEntries);
    }

    return {
      results: results,
      serverTime: nowIso,
    };
  });
}

/**
 * List available language sheet tabs (excluding internal `_...` tabs)
 * along with active totalWords & dueWords counts for `userEmail`.
 */
function handleListLangs(payload, userEmail) {
  const todayStr = resolveTodayDateString(payload && payload.clientToday);
  const ss = getActiveSpreadsheetCached();
  const sheets = ss.getSheets();
  const languages = [];

  for (let s = 0; s < sheets.length; s++) {
    const sheet = sheets[s];
    const name = sheet.getName();
    if (!name || name.charAt(0) === "_") {
      continue; // Skip internal tabs such as _ReviewLogs, _Config
    }

    const lastRow = sheet.getLastRow();
    let totalWords = 0;
    let dueWords = 0;

    if (lastRow >= 1) {
      const firstHeader = String(sheet.getRange(1, 1).getValues()[0][0] || "")
        .trim()
        .toLowerCase();
      if (firstHeader && firstHeader !== "id") {
        continue; // Skip non-NoteWords auxiliary tabs
      }
    }

    if (lastRow > 1) {
      const colCount = Math.min(sheet.getLastColumn(), SHEET_HEADERS.length);
      const values = sheet.getRange(2, 1, lastRow - 1, colCount).getValues();
      for (let i = 0; i < values.length; i++) {
        const row = values[i];
        if (!row[0] && !row[1]) continue;
        const deletedAt = colCount >= 16 ? formatIsoOrString(row[15]) : "";
        if (deletedAt) continue;
        const ownerEmail = colCount >= 13 ? row[12] : "";
        if (!isRowOwnedByUser(ownerEmail, userEmail)) continue;

        totalWords += 1;
        const nextReviewDate = colCount >= 10 ? formatDateOnly(row[9]) : "";
        if (!nextReviewDate || nextReviewDate <= todayStr) {
          dueWords += 1;
        }
      }
    }

    languages.push({
      lang: name,
      totalWords: totalWords,
      dueWords: dueWords,
    });
  }

  return languages;
}

/**
 * Compute comprehensive SRS learning statistics for `userEmail` in `lang`,
 * combining active word state with historical review logs from `_ReviewLogs`.
 */
function handleGetStats(lang, payload, userEmail) {
  const todayStr = resolveTodayDateString(payload && payload.clientToday);
  const parsedDays = Number(payload && payload.days);
  const days =
    Number.isFinite(parsedDays) && parsedDays >= 7
      ? Math.min(365, Math.floor(parsedDays))
      : 90;

  const words = handleGetWords(lang, false, userEmail, todayStr);
  let dueWords = 0;
  let newWords = 0;
  let learningWords = 0;
  let masteredWords = 0;
  const posBreakdown = {};
  const forecastMap = {};
  const forecastDates = [];

  for (let d = 0; d < 14; d++) {
    const dateStr = addDaysToDateString(todayStr, d);
    forecastDates.push(dateStr);
    forecastMap[dateStr] = 0;
  }

  const lastReviewedCountsByDate = {};
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const isDue = !w.nextReviewDate || w.nextReviewDate <= todayStr;
    if (isDue) {
      dueWords += 1;
      forecastMap[todayStr] = (forecastMap[todayStr] || 0) + 1;
    } else if (Object.prototype.hasOwnProperty.call(forecastMap, w.nextReviewDate)) {
      forecastMap[w.nextReviewDate] += 1;
    }

    if (w.repetition === 0 && !w.lastReviewedAt) {
      newWords += 1;
    } else if (w.interval >= 21) {
      masteredWords += 1;
    } else {
      learningWords += 1;
    }

    if (w.partOfSpeech) {
      const posParts = w.partOfSpeech.split(",");
      for (let p = 0; p < posParts.length; p++) {
        const tag = posParts[p].trim();
        if (tag) {
          posBreakdown[tag] = (posBreakdown[tag] || 0) + 1;
        }
      }
    } else {
      posBreakdown.other = (posBreakdown.other || 0) + 1;
    }

    if (w.lastReviewedAt) {
      const lrDate = formatDateOnly(
        isNaN(Date.parse(w.lastReviewedAt))
          ? w.lastReviewedAt
          : new Date(w.lastReviewedAt),
      );
      if (isValidDateOnlyString(lrDate)) {
        lastReviewedCountsByDate[lrDate] = (lastReviewedCountsByDate[lrDate] || 0) + 1;
      }
    }
  }

  const activeWordIds = {};
  for (let i = 0; i < words.length; i++) {
    if (words[i] && words[i].id) {
      activeWordIds[String(words[i].id).trim()] = true;
    }
  }

  // Read `_ReviewLogs` if present for accurate heatmap, streaks, retentionRate, and leeches
  const countsByDate = {};
  const wordReviewStats = {};
  const recentCutoffStr = addDaysToDateString(todayStr, -13);
  let totalQualityLogs = 0;
  let passedQualityLogs = 0;
  let hasLogs = false;

  const ss = getActiveSpreadsheetCached();
  const logsSheet = ss.getSheetByName(REVIEW_LOGS_SHEET_NAME);
  if (logsSheet && logsSheet.getLastRow() > 1) {
    const logRows = logsSheet
      .getRange(2, 1, logsSheet.getLastRow() - 1, REVIEW_LOG_HEADERS.length)
      .getValues();
    const normalizedLang = String(lang || DEFAULT_LANG).trim().toLowerCase();

    for (let i = 0; i < logRows.length; i++) {
      const row = logRows[i];
      if (!isRowOwnedByUser(row[1], userEmail)) continue;
      const rowLang = String(row[2] || "").trim().toLowerCase();
      if (rowLang && rowLang !== normalizedLang) continue;

      hasLogs = true;
      const rawTs = row[0];
      const logDate =
        rawTs instanceof Date
          ? formatDateOnly(rawTs)
          : !isNaN(Date.parse(String(rawTs || "")))
            ? formatDateOnly(new Date(String(rawTs)))
            : formatDateOnly(rawTs);
      if (isValidDateOnlyString(logDate)) {
        countsByDate[logDate] = (countsByDate[logDate] || 0) + 1;
      }

      if (row[4] !== "" && row[4] !== null && row[4] !== undefined) {
        const q = Number(row[4]);
        if (Number.isFinite(q)) {
          totalQualityLogs += 1;
          if (q >= 3) {
            passedQualityLogs += 1;
          }

          const wordId = String(row[3] || "").trim();
          if (wordId && activeWordIds[wordId]) {
            if (!wordReviewStats[wordId]) {
              wordReviewStats[wordId] = {
                wordId: wordId,
                totalReviews: 0,
                totalLapses: 0,
                recentLapses14d: 0,
              };
            }
            const stat = wordReviewStats[wordId];
            stat.totalReviews += 1;
            if (q < 3) {
              stat.totalLapses += 1;
              if (
                isValidDateOnlyString(logDate) &&
                logDate >= recentCutoffStr &&
                logDate <= todayStr
              ) {
                stat.recentLapses14d += 1;
              }
            }
          }
        }
      }
    }
  }

  const leeches = [];
  const wordIds = Object.keys(wordReviewStats);
  for (let i = 0; i < wordIds.length; i++) {
    const stat = wordReviewStats[wordIds[i]];
    const isLeech =
      stat.recentLapses14d >= 3 ||
      (stat.totalReviews >= 4 && stat.totalLapses / stat.totalReviews >= 0.45);
    if (!isLeech) continue;
    const wordRetention =
      stat.totalReviews > 0
        ? Math.round(((stat.totalReviews - stat.totalLapses) / stat.totalReviews) * 1000) / 10
        : 0;
    leeches.push({
      wordId: stat.wordId,
      totalReviews: stat.totalReviews,
      totalLapses: stat.totalLapses,
      recentLapses14d: stat.recentLapses14d,
      retentionRate: wordRetention,
    });
  }
  leeches.sort(function (a, b) {
    if (b.recentLapses14d !== a.recentLapses14d) {
      return b.recentLapses14d - a.recentLapses14d;
    }
    if (a.retentionRate !== b.retentionRate) {
      return a.retentionRate - b.retentionRate;
    }
    return b.totalReviews - a.totalReviews;
  });

  // Fall back to `lastReviewedAt` counts when no `_ReviewLogs` entries exist yet
  const effectiveCounts = hasLogs ? countsByDate : lastReviewedCountsByDate;
  const reviewedToday = effectiveCounts[todayStr] || 0;
  const retentionRate =
    totalQualityLogs > 0
      ? Math.round((passedQualityLogs / totalQualityLogs) * 1000) / 10
      : 0;

  // Build heatmap array for the last `days` calendar days ending at `todayStr`
  const heatmap = [];
  for (let offset = -(days - 1); offset <= 0; offset++) {
    const dStr = addDaysToDateString(todayStr, offset);
    heatmap.push({
      date: dStr,
      count: effectiveCounts[dStr] || 0,
    });
  }

  // Compute current streak and longest streak from unique active dates
  const activeDates = Object.keys(effectiveCounts)
    .filter(function (d) {
      return effectiveCounts[d] > 0 && isValidDateOnlyString(d);
    })
    .sort();

  let longestStreak = 0;
  let runningStreak = 0;
  let prevDate = null;
  for (let i = 0; i < activeDates.length; i++) {
    const d = activeDates[i];
    if (prevDate && addDaysToDateString(prevDate, 1) === d) {
      runningStreak += 1;
    } else {
      runningStreak = 1;
    }
    if (runningStreak > longestStreak) {
      longestStreak = runningStreak;
    }
    prevDate = d;
  }

  let streak = 0;
  const yesterdayStr = addDaysToDateString(todayStr, -1);
  let cursor = effectiveCounts[todayStr] > 0
    ? todayStr
    : effectiveCounts[yesterdayStr] > 0
      ? yesterdayStr
      : null;
  while (cursor && effectiveCounts[cursor] > 0) {
    streak += 1;
    cursor = addDaysToDateString(cursor, -1);
  }

  const forecast = forecastDates.map(function (dateStr) {
    return {
      date: dateStr,
      count: forecastMap[dateStr] || 0,
    };
  });

  return {
    totalWords: words.length,
    dueWords: dueWords,
    newWords: newWords,
    learningWords: learningWords,
    masteredWords: masteredWords,
    reviewedToday: reviewedToday,
    streak: streak,
    longestStreak: longestStreak,
    retentionRate: retentionRate,
    heatmap: heatmap,
    forecast: forecast,
    posBreakdown: posBreakdown,
    leeches: leeches,
  };
}

/**
 * Fast read-only lexical & translation lookup (cached 6h in ScriptCache, never writes to Sheets).
 */
function handleLookupWord(lang, payload) {
  const word = enforceMaxLength(
    cleanWordText(payload && payload.word),
    MAX_FIELD_LENGTHS.word,
    "word",
    false,
  );
  if (!word) {
    throw createAuthError("BAD_REQUEST", 'Field "word" is required.');
  }

  const meaning = enforceMaxLength(
    translateWord(word, lang, payload && payload.targetLang),
    MAX_FIELD_LENGTHS.meaning,
    "meaning",
    true,
  );
  const lexical = fetchWordLexicalInfo(word, lang);

  return {
    word: word,
    meaning: meaning,
    phonetic: lexical.phonetic || "",
    partOfSpeech: lexical.partOfSpeech || "",
  };
}

function escapeCsvCell(val) {
  const str = String(val === undefined || val === null ? "" : val);
  if (/[",\r\n]/.test(str)) {
    return '"' + str.replace(/"/g, '""') + '"';
  }
  return str;
}

function sanitizeAnkiField(val) {
  return String(val === undefined || val === null ? "" : val)
    .replace(/\t+/g, " ")
    .replace(/\r?\n/g, "<br>")
    .trim();
}

/**
 * Export all active words for `userEmail` in `json`, `csv`, or `anki` (TSV) format.
 */
function handleExportData(lang, payload, userEmail) {
  const format = String((payload && payload.format) || "json")
    .trim()
    .toLowerCase();
  if (format !== "json" && format !== "csv" && format !== "anki") {
    throw createAuthError(
      "BAD_REQUEST",
      'Field "format" must be one of: json, csv, anki.',
    );
  }

  const words = handleGetWords(lang, false, userEmail);

  if (format === "json") {
    return {
      format: "json",
      count: words.length,
      content: JSON.stringify(words, null, 2),
      data: words,
    };
  }

  if (format === "csv") {
    const headers = [
      "word",
      "meaning",
      "phonetic",
      "partOfSpeech",
      "context",
      "sourceUrl",
      "tags",
      "repetition",
      "interval",
      "easeFactor",
      "nextReviewDate",
      "createdAt",
    ];
    const lines = [headers.join(",")];
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      lines.push(
        [
          w.word,
          w.meaning,
          w.phonetic,
          w.partOfSpeech,
          w.context,
          w.sourceUrl,
          w.tags,
          w.repetition,
          w.interval,
          w.easeFactor,
          w.nextReviewDate,
          w.createdAt,
        ]
          .map(escapeCsvCell)
          .join(","),
      );
    }
    return {
      format: "csv",
      count: words.length,
      content: lines.join("\n"),
      data: null,
    };
  }

  // Anki TSV: Front \t Back \t Tags
  const tsvLines = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const front = sanitizeAnkiField(w.word);
    const metaParts = [];
    if (w.phonetic) metaParts.push(w.phonetic);
    if (w.partOfSpeech) metaParts.push("(" + w.partOfSpeech + ")");
    let back = sanitizeAnkiField(w.meaning);
    if (metaParts.length > 0) {
      back = (back ? back + " " : "") + sanitizeAnkiField(metaParts.join(" "));
    }
    if (w.context) {
      back += "<br>" + sanitizeAnkiField(w.context);
    }
    const ankiTags = String(w.tags || "")
      .split(",")
      .map(function (t) {
        return t.trim().replace(/\s+/g, "_");
      })
      .filter(function (t) {
        return t.length > 0;
      })
      .join(" ");
    tsvLines.push(front + "\t" + back + "\t" + ankiTags);
  }

  return {
    format: "anki",
    count: words.length,
    content: tsvLines.join("\n"),
    data: null,
  };
}

/**
 * Constant-time string comparison for MIRROR_SECRET verification.
 */
function constantTimeEqualStrings(a, b) {
  const strA = String(a || "");
  const strB = String(b || "");
  if (!strA || strA.length !== strB.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < strA.length; i++) {
    diff |= strA.charCodeAt(i) ^ strB.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Authorize & execute one-way D1 -> Google Sheets mirror upsert.
 * Accepts either:
 *   1. `mirrorSecret` matching Script Property `MIRROR_SECRET` (for background Cron Trigger)
 *   2. Normal `idToken` / `sessionToken` via `authenticateRequest(payload)` (for manual calls)
 */
function handleMirrorUpsertRequest(payload) {
  const providedSecret = String((payload && payload.mirrorSecret) || "").trim();
  const configuredSecret = String(getScriptProp("MIRROR_SECRET") || "").trim();
  let ownerEmail = "";

  if (providedSecret) {
    if (!configuredSecret || !constantTimeEqualStrings(providedSecret, configuredSecret)) {
      throw createAuthError("UNAUTHORIZED", "Invalid MIRROR_SECRET.");
    }
    ownerEmail = String((payload && payload.ownerEmail) || "")
      .trim()
      .toLowerCase();
    if (!ownerEmail) {
      throw createAuthError("BAD_REQUEST", "ownerEmail is required for MIRROR_UPSERT.");
    }
  } else {
    const user = authenticateRequest(payload);
    ownerEmail = String(user.email || "").trim().toLowerCase();
  }

  const lang = sanitizeSheetName((payload && payload.lang) || DEFAULT_LANG);
  const upserted = Array.isArray(payload && payload.upserted) ? payload.upserted : [];
  const deletedIds = Array.isArray(payload && payload.deletedIds) ? payload.deletedIds : [];

  if (upserted.length > MAX_BATCH_SYNC_OPS || deletedIds.length > MAX_BATCH_SYNC_OPS) {
    throw createAuthError(
      "BAD_REQUEST",
      "At most " + MAX_BATCH_SYNC_OPS + " items per array are allowed in MIRROR_UPSERT.",
    );
  }

  const serverIso = new Date().toISOString();

  return withScriptLock(function () {
    const sheet = getOrCreateSheet(lang);
    const lastRow = sheet.getLastRow();
    const rowIndexById = {};
    let existingValues = [];

    if (lastRow > 1) {
      existingValues = sheet
        .getRange(2, 1, lastRow - 1, SHEET_HEADERS.length)
        .getValues();
      for (let i = 0; i < existingValues.length; i++) {
        const id = String(existingValues[i][0] || "").trim();
        if (id) {
          rowIndexById[id] = i;
        }
      }
    }

    const updatedIndexes = {};
    const rowsToAppend = [];
    let upsertedCount = 0;
    let deletedCount = 0;

    for (let i = 0; i < upserted.length; i++) {
      const item = upserted[i];
      if (!item || typeof item !== "object") continue;
      const id = String(item.id || "").trim();
      const word = cleanWordText(item.word);
      if (!id || !word) continue;

      const rowObj = {
        id: id,
        word: word,
        meaning: String(item.meaning || "").trim(),
        context: String(item.context || "").trim(),
        sourceUrl: String(item.sourceUrl || "").trim(),
        createdAt: formatIsoOrString(item.createdAt) || serverIso,
        repetition: Math.max(0, Math.floor(Number(item.repetition) || 0)),
        interval: Math.max(0, Math.round(Number(item.interval) || 0)),
        easeFactor:
          Number.isFinite(Number(item.easeFactor)) && Number(item.easeFactor) >= 1.3
            ? Math.round(Number(item.easeFactor) * 100) / 100
            : DEFAULT_SM2.easeFactor,
        nextReviewDate: formatDateOnly(item.nextReviewDate) || getTodayDateString(),
        lastReviewedAt: formatIsoOrString(item.lastReviewedAt),
        phonetic: String(item.phonetic || "").trim(),
        ownerEmail: ownerEmail,
        partOfSpeech: normalizePartOfSpeech(item.partOfSpeech),
        updatedAt: formatIsoOrString(item.updatedAt) || serverIso,
        deletedAt: "",
        tags: normalizeTags(item.tags),
      };

      const serialized = objectToRow(rowObj);
      if (Object.prototype.hasOwnProperty.call(rowIndexById, id)) {
        const idx = rowIndexById[id];
        existingValues[idx] = serialized;
        updatedIndexes[idx] = true;
      } else {
        rowIndexById[id] = existingValues.length + rowsToAppend.length;
        rowsToAppend.push(serialized);
      }
      upsertedCount++;
    }

    for (let j = 0; j < deletedIds.length; j++) {
      const delId = String(deletedIds[j] || "").trim();
      if (!delId || !Object.prototype.hasOwnProperty.call(rowIndexById, delId)) {
        continue;
      }
      const idx = rowIndexById[delId];
      if (idx < existingValues.length) {
        existingValues[idx][14] = serverIso; // updatedAt
        existingValues[idx][15] = serverIso; // deletedAt
        updatedIndexes[idx] = true;
        deletedCount++;
      }
    }

    if (Object.keys(updatedIndexes).length > 0 && existingValues.length > 0) {
      sheet
        .getRange(2, 1, existingValues.length, SHEET_HEADERS.length)
        .setValues(existingValues);
      formatDateColumnsAsTextForRange(sheet, 2, existingValues.length);
    }

    if (rowsToAppend.length > 0) {
      const startRow = sheet.getLastRow() + 1;
      sheet
        .getRange(startRow, 1, rowsToAppend.length, SHEET_HEADERS.length)
        .setValues(rowsToAppend);
      formatDateColumnsAsTextForRange(sheet, startRow, rowsToAppend.length);
    }

    return {
      lang: lang,
      upsertedCount: upsertedCount,
      deletedCount: deletedCount,
      serverTime: Date.now(),
    };
  });
}
