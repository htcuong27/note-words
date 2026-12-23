/**
 * NoteWords Personal Vocabulary & SRS Backend (Google Apps Script)
 *
 * Entry points (`doGet`, `doPost`) and shared schema/config constants.
 * All `.gs` files in `backend-gas/` share the same Google Apps Script global scope:
 *   - Code.gs            : Constants, `doGet`, `doPost`, HTTP helpers
 *   - Auth.gs            : Google OAuth2 token verification, allowlist & ownership checks
 *   - Handlers.gs        : Action handlers (`handleGetWords`, `handleAddWord`, etc.)
 *   - SheetRepository.gs : Google Sheets lookup, row serialization, date formatting
 *   - Services.gs        : Auto-translation, Datamuse IPA lookup, server-side SM-2
 *
 * Sheet Columns (Row 1 Headers):
 *   A: id | B: word | C: meaning | D: context | E: sourceUrl | F: createdAt
 *   G: repetition | H: interval | I: easeFactor | J: nextReviewDate | K: lastReviewedAt
 *   L: phonetic | M: ownerEmail | N: partOfSpeech | O: updatedAt | P: deletedAt | Q: tags
 */

const DEFAULT_LANG = "English";
const API_VERSION = 2;

const SHEET_HEADERS = [
  "id",
  "word",
  "meaning",
  "context",
  "sourceUrl",
  "createdAt",
  "repetition",
  "interval",
  "easeFactor",
  "nextReviewDate",
  "lastReviewedAt",
  "phonetic",
  "ownerEmail",
  "partOfSpeech",
  "updatedAt",
  "deletedAt",
  "tags",
];

const REVIEW_LOGS_SHEET_NAME = "_ReviewLogs";
const REVIEW_LOG_HEADERS = [
  "timestamp",
  "ownerEmail",
  "lang",
  "wordId",
  "quality",
  "interval",
  "easeFactor",
  "mode",
];

const DEFAULT_SM2 = {
  repetition: 0,
  interval: 0,
  easeFactor: 2.5,
};

const LANG_TRANSLATE_MAP = {
  English: { source: "en", target: "vi" },
  Japanese: { source: "ja", target: "vi" },
  Korean: { source: "ko", target: "vi" },
  Chinese: { source: "zh-CN", target: "vi" },
  French: { source: "fr", target: "vi" },
  German: { source: "de", target: "vi" },
  Spanish: { source: "es", target: "vi" },
};

const SCRIPT_LOCK_TIMEOUT_MS = 25000;
const MAX_BATCH_SYNC_OPS = 100;

const MAX_FIELD_LENGTHS = {
  word: 200,
  meaning: 2000,
  context: 4000,
  sourceUrl: 2048,
  phonetic: 200,
  partOfSpeech: 100,
  tags: 300,
};

const API_CAPABILITIES = [
  "client_today",
  "lock_timeout",
  "soft_delete",
  "sync_delta",
  "batch_sync",
  "review_logs",
  "get_stats",
  "tags",
  "list_langs",
  "lookup_word",
  "export_data",
  "mirror_upsert",
];

let isHoldingScriptLock = false;

/**
 * HTTP GET handler
 * Unauthenticated GET requests are disabled to prevent leaking Google tokens in URLs.
 * Use POST with `{ action: "GET_WORDS", idToken, lang, dueOnly }`.
 */
function doGet() {
  return jsonResponse({
    success: false,
    code: "METHOD_NOT_ALLOWED",
    error: "GET is disabled when authentication is enabled. Use POST with a Google token.",
  });
}

/**
 * Execute a callback while holding the Apps Script document/script lock.
 * Re-entrant within the same execution context to avoid prematurely releasing an outer lock.
 * Throws structured `LOCK_TIMEOUT` error if the lock cannot be acquired within SCRIPT_LOCK_TIMEOUT_MS.
 */
function withScriptLock(fn) {
  if (isHoldingScriptLock) {
    return fn();
  }

  const lock = LockService.getScriptLock();
  const acquired = lock.tryLock(SCRIPT_LOCK_TIMEOUT_MS);
  if (!acquired) {
    throw createAuthError(
      "LOCK_TIMEOUT",
      "Server is busy processing another write request. Please retry shortly.",
    );
  }

  isHoldingScriptLock = true;
  try {
    return fn();
  } finally {
    isHoldingScriptLock = false;
    lock.releaseLock();
  }
}

/**
 * HTTP POST handler
 * Expects JSON body (sent with Content-Type: text/plain;charset=utf-8 to avoid CORS preflight,
 * or application/json from server/curl):
 *   {
 *     action: "AUTH_ME" | "HEALTH_CHECK" | "LIST_LANGS" | "GET_WORDS" | "ADD_WORD" | "UPDATE_REVIEW" | "EDIT_WORD" | "DELETE_WORD" | "BACKFILL_POS" | "SYNC_DELTA" | "BATCH_SYNC" | "GET_STATS" | "LOOKUP_WORD" | "EXPORT_DATA",
 *     idToken?: "<google-id-token>",
 *     accessToken?: "<google-access-token>",
 *     lang?: "English",
 *     ...
 *   }
 */
function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse({
        success: false,
        code: "BAD_REQUEST",
        error: "Missing request body.",
      });
    }

    let payload;
    try {
      payload = JSON.parse(e.postData.contents);
    } catch (parseErr) {
      return jsonResponse({
        success: false,
        code: "BAD_REQUEST",
        error: "Invalid JSON payload: " + parseErr.message,
      });
    }

    const action = payload.action;

    if (action === "MIRROR_UPSERT") {
      const mirrorResult = handleMirrorUpsertRequest(payload);
      return jsonResponse({
        success: true,
        action: action,
        lang: mirrorResult.lang,
        upsertedCount: mirrorResult.upsertedCount,
        deletedCount: mirrorResult.deletedCount,
        serverTime: mirrorResult.serverTime,
      });
    }

    const user = authenticateRequest(payload);

    if (action === "AUTH_ME") {
      const session = createSessionToken(user);
      return jsonResponse({
        success: true,
        action: action,
        user: {
          email: user.email,
          name: user.name,
          picture: user.picture,
          isAdmin: user.isAdmin,
        },
        sessionToken: session.token,
        sessionExp: session.exp,
      });
    }

    if (action === "HEALTH_CHECK") {
      return jsonResponse({
        success: true,
        action: action,
        apiVersion: API_VERSION,
        schemaVersion: SHEET_HEADERS.length,
        scriptTimeZone: Session.getScriptTimeZone(),
        capabilities: API_CAPABILITIES,
      });
    }

    if (action === "LIST_LANGS") {
      const languages = handleListLangs(payload, user.email);
      return jsonResponse({
        success: true,
        action: action,
        languages: languages,
      });
    }

    const lang = sanitizeSheetName(payload.lang || DEFAULT_LANG);

    switch (action) {
      case "GET_WORDS": {
        const dueOnly = payload.dueOnly === true || payload.dueOnly === "true" || payload.dueOnly === "1";
        const words = handleGetWords(lang, dueOnly, user.email, payload.clientToday, payload.tag);
        return jsonResponse({
          success: true,
          action: action,
          lang: lang,
          dueOnly: dueOnly,
          count: words.length,
          data: words,
        });
      }

      case "ADD_WORD": {
        // handleAddWord performs external translate/IPA fetches outside the lock
        // and acquires ScriptLock only for the atomic duplicate check + row insert.
        const result = handleAddWord(lang, payload, user.email);
        return jsonResponse({
          success: true,
          action: action,
          lang: lang,
          duplicate: result.duplicate,
          data: result.data,
        });
      }

      case "UPDATE_REVIEW": {
        const updated = withScriptLock(function () {
          return handleUpdateReview(lang, payload, user.email);
        });
        return jsonResponse({
          success: true,
          action: action,
          lang: lang,
          data: updated,
        });
      }

      case "EDIT_WORD": {
        // handleEditWord runs optional autoTranslate outside ScriptLock and acquires
        // ScriptLock only for the atomic re-check + row update.
        const edited = handleEditWord(lang, payload, user.email);
        return jsonResponse({
          success: true,
          action: action,
          lang: lang,
          data: edited,
        });
      }

      case "DELETE_WORD": {
        const deletedId = withScriptLock(function () {
          return handleDeleteWord(lang, payload, user.email);
        });
        return jsonResponse({
          success: true,
          action: action,
          lang: lang,
          deletedId: deletedId,
        });
      }

      case "BACKFILL_POS": {
        // Performs external POS lookups outside the lock and writes matched rows atomically under ScriptLock.
        const backfillResult = handleBackfillPartOfSpeech(lang, payload, user.email);
        return jsonResponse({
          success: true,
          action: action,
          lang: lang,
          data: backfillResult,
        });
      }

      case "SYNC_DELTA": {
        const deltaResult = handleSyncDelta(lang, payload, user.email);
        return jsonResponse({
          success: true,
          action: action,
          lang: lang,
          upserted: deltaResult.upserted,
          deletedIds: deltaResult.deletedIds,
          serverTime: deltaResult.serverTime,
          fullSync: deltaResult.fullSync,
        });
      }

      case "BATCH_SYNC": {
        // Pre-enrichment runs outside ScriptLock; all sheet mutations run atomically in 1 ScriptLock.
        const batchResult = handleBatchSync(lang, payload, user.email);
        return jsonResponse({
          success: true,
          action: action,
          lang: lang,
          results: batchResult.results,
          serverTime: batchResult.serverTime,
        });
      }

      case "GET_STATS": {
        const stats = handleGetStats(lang, payload, user.email);
        return jsonResponse({
          success: true,
          action: action,
          lang: lang,
          data: stats,
        });
      }

      case "LOOKUP_WORD": {
        const lookupData = handleLookupWord(lang, payload);
        return jsonResponse({
          success: true,
          action: action,
          lang: lang,
          data: lookupData,
        });
      }

      case "EXPORT_DATA": {
        const exportData = handleExportData(lang, payload, user.email);
        return jsonResponse({
          success: true,
          action: action,
          lang: lang,
          format: exportData.format,
          count: exportData.count,
          content: exportData.content,
          data: exportData.data,
        });
      }

      default:
        return jsonResponse({
          success: false,
          code: "BAD_REQUEST",
          error: "Unsupported POST action: " + action,
        });
    }
  } catch (err) {
    return jsonResponse({
      success: false,
      code: err && err.code ? err.code : "INTERNAL_ERROR",
      error: err.message || String(err),
    });
  }
}

function sanitizeSheetName(name) {
  const cleaned = String(name || DEFAULT_LANG).trim();
  if (!cleaned) {
    return DEFAULT_LANG;
  }
  // Block reserved internal tabs (e.g. _Users, _Config) and invalid Google Sheets characters
  if (cleaned.charAt(0) === "_" || /[:\\/?*\[\]]/.test(cleaned) || cleaned.length > 50) {
    throw createAuthError("FORBIDDEN", "Invalid or reserved sheet tab name: " + cleaned);
  }
  return cleaned;
}

function jsonResponse(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(
    ContentService.MimeType.JSON,
  );
}
