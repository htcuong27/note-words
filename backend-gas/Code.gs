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
 *   L: phonetic | M: ownerEmail | N: partOfSpeech
 */

const DEFAULT_LANG = "English";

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
];

const DEFAULT_SM2 = {
  repetition: 0,
  interval: 0,
  easeFactor: 2.5,
};

const LANG_TRANSLATE_MAP = {
  English: { source: "en", target: "vi" },
};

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
 */
function withScriptLock(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

/**
 * HTTP POST handler
 * Expects JSON body (sent with Content-Type: text/plain;charset=utf-8 to avoid CORS preflight,
 * or application/json from server/curl):
 *   {
 *     action: "AUTH_ME" | "GET_WORDS" | "ADD_WORD" | "UPDATE_REVIEW" | "EDIT_WORD" | "DELETE_WORD" | "BACKFILL_POS",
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

    const user = authenticateRequest(payload);
    const action = payload.action;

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

    const lang = sanitizeSheetName(payload.lang || DEFAULT_LANG);

    switch (action) {
      case "GET_WORDS": {
        const dueOnly = payload.dueOnly === true || payload.dueOnly === "true" || payload.dueOnly === "1";
        const words = handleGetWords(lang, dueOnly, user.email);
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
        const edited = withScriptLock(function () {
          return handleEditWord(lang, payload, user.email);
        });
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
