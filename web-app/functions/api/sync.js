/**
 * Cloudflare Pages Function: /api/sync
 *
 * High-speed D1 hot-sync endpoint (1 round-trip Push + Delta Pull, ~50–150ms).
 * No external API calls (Translate/Datamuse/Dictionary) happen here.
 *
 * Endpoints:
 *   - OPTIONS                                                    : CORS preflight
 *   - POST /api/sync                                             : Atomic batch push + delta pull (max 100 ops)
 *   - GET  /api/sync?action=LIST_LANGS&clientToday=YYYY-MM-DD    : List languages with totalWords & dueWords
 *   - GET  /api/sync?action=STATS&lang=English&clientToday=...   : Compute SRS mastery, streak, heatmap, forecast, leeches
 */

import {
  buildCorsHeaders,
  jsonResponse,
  verifyAuthToken,
} from '../_shared/auth.js';

const DEFAULT_LANG = 'English';
const MAX_BATCH_OPS = 100;
const IN_QUERY_CHUNK_SIZE = 80;
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

const MAX_LEN = {
  id: 128,
  lang: 50,
  word: 200,
  meaning: 1000,
  context: 2000,
  sourceUrl: 1000,
  phonetic: 120,
  partOfSpeech: 120,
  tags: 300,
  clientOpId: 128,
};

function sanitizeStr(value, maxLen) {
  if (value === undefined || value === null) return '';
  return String(value).trim().slice(0, maxLen);
}

function normalizeLang(raw) {
  const cleaned = sanitizeStr(raw, MAX_LEN.lang);
  return cleaned || DEFAULT_LANG;
}

function normalizeTags(raw) {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(',')
      : [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const tag = String(item || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .slice(0, 32);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= 10) break;
  }
  return out.join(', ').slice(0, MAX_LEN.tags);
}

function isValidDateOnly(str) {
  if (typeof str !== 'string' || !DATE_ONLY_RE.test(str)) return false;
  const [y, m, d] = str.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function getUtcTodayString() {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function resolveToday(clientToday) {
  const candidate = String(clientToday || '').trim();
  return isValidDateOnly(candidate) ? candidate : getUtcTodayString();
}

function addDaysToDateString(dateStr, days) {
  const base = isValidDateOnly(dateStr) ? dateStr : getUtcTodayString();
  const [y, m, d] = base.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function parseSinceMs(rawSince) {
  if (rawSince === undefined || rawSince === null || rawSince === '') return 0;
  if (typeof rawSince === 'number') {
    return Number.isFinite(rawSince) && rawSince > 0 ? Math.floor(rawSince) : 0;
  }
  const str = String(rawSince).trim();
  if (!str) return 0;
  if (/^\d+$/.test(str)) {
    const n = Number(str);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }
  const parsed = Date.parse(str);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

function normalizeSm2Mode(raw) {
  return String(raw || 'standard').trim().toLowerCase() === 'gentle'
    ? 'gentle'
    : 'standard';
}

export function calculateSm2(current, quality, clientToday, sm2Mode = 'standard') {
  const mode = normalizeSm2Mode(sm2Mode);
  const parsedQ = Number(quality);
  const q = Number.isFinite(parsedQ) ? Math.max(0, Math.min(5, Math.round(parsedQ))) : 1;
  let repetition = Math.max(0, Math.floor(Number(current?.repetition) || 0));
  const previousInterval = Math.max(0, Math.round(Number(current?.interval) || 0));
  const parsedEf = Number(current?.ease_factor ?? current?.easeFactor);
  let easeFactor =
    Number.isFinite(parsedEf) && parsedEf > 0 ? Math.max(1.3, parsedEf) : 2.5;
  let interval;

  if (q < 3) {
    repetition = 0;
    interval = 1;
  } else {
    const delta = 0.1 - (5 - q) * (0.08 + (5 - q) * 0.02);
    easeFactor = Math.round(Math.max(1.3, easeFactor + delta) * 100) / 100;

    if (mode === 'gentle' && repetition === 0) {
      interval = q >= 5 ? 3 : 1;
    } else if (mode === 'gentle' && repetition === 1) {
      interval = q >= 5 ? 6 : q >= 4 ? 3 : 2;
    } else if (mode === 'gentle' && repetition === 2) {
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
          Math.round(safeInterval * easeFactor * 1.3)
        );
      }
    }
    repetition += 1;
  }

  const baseToday = resolveToday(clientToday);
  return {
    repetition,
    interval,
    easeFactor,
    nextReviewDate: addDaysToDateString(baseToday, interval),
  };
}

function rowToWord(row) {
  const updatedAtMs = Number(row.updated_at) || 0;
  const deletedAtMs = row.deleted_at === null || row.deleted_at === undefined ? null : Number(row.deleted_at);
  return {
    id: String(row.id || ''),
    word: String(row.word || ''),
    meaning: String(row.meaning || ''),
    context: String(row.context || ''),
    sourceUrl: String(row.source_url || ''),
    createdAt: String(row.created_at || ''),
    repetition: Number(row.repetition) || 0,
    interval: Number(row.interval) || 0,
    easeFactor: Number(row.ease_factor) || 2.5,
    nextReviewDate: String(row.next_review_date || ''),
    lastReviewedAt: String(row.last_reviewed_at || ''),
    phonetic: String(row.phonetic || ''),
    ownerEmail: String(row.owner_email || ''),
    partOfSpeech: String(row.part_of_speech || ''),
    tags: String(row.tags || ''),
    updatedAt: updatedAtMs > 0 ? new Date(updatedAtMs).toISOString() : '',
    updatedAtMs,
    deletedAt: deletedAtMs && deletedAtMs > 0 ? new Date(deletedAtMs).toISOString() : '',
  };
}

function chunkArray(arr, size) {
  const chunks = [];
  for (let i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size));
  }
  return chunks;
}

function generateId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `w-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function fetchSeenOpIds(db, ownerEmail, clientOpIds) {
  const seen = new Set();
  const unique = [...new Set(clientOpIds.filter(Boolean))];
  if (unique.length === 0) return seen;

  const chunks = chunkArray(unique, IN_QUERY_CHUNK_SIZE);
  const responses = await Promise.all(
    chunks.map((chunk) => {
      const placeholders = chunk.map(() => '?').join(',');
      return db
        .prepare(
          `SELECT client_op_id FROM sync_ops_seen
           WHERE owner_email = ? AND client_op_id IN (${placeholders})`
        )
        .bind(ownerEmail, ...chunk)
        .all();
    })
  );

  for (const res of responses) {
    for (const row of res?.results || []) {
      if (row.client_op_id) seen.add(String(row.client_op_id));
    }
  }
  return seen;
}

async function fetchExistingRows(db, ownerEmail, lang, ids, lowerWords) {
  const byId = new Map();
  const activeByLowerWord = new Map();
  const queries = [];

  const uniqueIds = [...new Set(ids.filter(Boolean))];
  for (const chunk of chunkArray(uniqueIds, IN_QUERY_CHUNK_SIZE)) {
    const placeholders = chunk.map(() => '?').join(',');
    queries.push(
      db
        .prepare(
          `SELECT * FROM words WHERE owner_email = ? AND id IN (${placeholders})`
        )
        .bind(ownerEmail, ...chunk)
        .all()
    );
  }

  const uniqueWords = [...new Set(lowerWords.filter(Boolean))];
  for (const chunk of chunkArray(uniqueWords, IN_QUERY_CHUNK_SIZE)) {
    const placeholders = chunk.map(() => '?').join(',');
    queries.push(
      db
        .prepare(
          `SELECT * FROM words
           WHERE owner_email = ? AND lang = ? AND deleted_at IS NULL
             AND lower(word) IN (${placeholders})`
        )
        .bind(ownerEmail, lang, ...chunk)
        .all()
    );
  }

  if (queries.length === 0) return { byId, activeByLowerWord };

  const responses = await Promise.all(queries);
  for (const res of responses) {
    for (const row of res?.results || []) {
      const cloned = { ...row };
      byId.set(String(cloned.id), cloned);
      if (
        cloned.lang === lang &&
        (cloned.deleted_at === null || cloned.deleted_at === undefined)
      ) {
        activeByLowerWord.set(String(cloned.word || '').toLowerCase(), cloned);
      }
    }
  }

  return { byId, activeByLowerWord };
}

function buildUpsertWordStmt(db, row) {
  return db
    .prepare(
      `INSERT INTO words (
        owner_email, id, lang, word, meaning, context, source_url, created_at,
        repetition, interval, ease_factor, next_review_date, last_reviewed_at,
        phonetic, part_of_speech, tags, updated_at, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(owner_email, id) DO UPDATE SET
        lang = excluded.lang,
        word = excluded.word,
        meaning = excluded.meaning,
        context = excluded.context,
        source_url = excluded.source_url,
        created_at = excluded.created_at,
        repetition = excluded.repetition,
        interval = excluded.interval,
        ease_factor = excluded.ease_factor,
        next_review_date = excluded.next_review_date,
        last_reviewed_at = excluded.last_reviewed_at,
        phonetic = excluded.phonetic,
        part_of_speech = excluded.part_of_speech,
        tags = excluded.tags,
        updated_at = excluded.updated_at,
        deleted_at = excluded.deleted_at`
    )
    .bind(
      row.owner_email,
      row.id,
      row.lang,
      row.word,
      row.meaning,
      row.context,
      row.source_url,
      row.created_at,
      row.repetition,
      row.interval,
      row.ease_factor,
      row.next_review_date,
      row.last_reviewed_at,
      row.phonetic,
      row.part_of_speech,
      row.tags,
      row.updated_at,
      row.deleted_at
    );
}

function deriveReviewDate(payload, fallbackToday) {
  if (payload?.reviewDate && isValidDateOnly(String(payload.reviewDate).trim())) {
    return String(payload.reviewDate).trim();
  }
  if (payload?.clientToday && isValidDateOnly(String(payload.clientToday).trim())) {
    return String(payload.clientToday).trim();
  }
  return fallbackToday;
}

export async function onRequestOptions(context) {
  return new Response(null, {
    status: 204,
    headers: buildCorsHeaders(context.request),
  });
}

export async function onRequestPost(context) {
  const { request, env } = context;

  if (!env.DB) {
    return jsonResponse(
      request,
      {
        success: false,
        code: 'DB_NOT_CONFIGURED',
        error: 'Cloudflare D1 binding (DB) is not configured.',
      },
      503
    );
  }

  const identity = await verifyAuthToken(request, env);
  if (!identity?.email) {
    return jsonResponse(
      request,
      {
        success: false,
        code: 'UNAUTHORIZED',
        error: 'Invalid or expired authentication token.',
      },
      401
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(
      request,
      { success: false, code: 'BAD_REQUEST', error: 'Invalid JSON body.' },
      400
    );
  }

  const ownerEmail = identity.email;
  const lang = normalizeLang(body?.lang);
  const sinceMs = parseSinceMs(body?.since);
  const clientToday = resolveToday(body?.clientToday);
  const topSm2Mode = normalizeSm2Mode(body?.sm2Mode);
  const ops = body?.ops === undefined ? [] : body.ops;

  if (!Array.isArray(ops)) {
    return jsonResponse(
      request,
      { success: false, code: 'BAD_REQUEST', error: 'Field "ops" must be an array.' },
      400
    );
  }
  if (ops.length > MAX_BATCH_OPS) {
    return jsonResponse(
      request,
      {
        success: false,
        code: 'BAD_REQUEST',
        error: `At most ${MAX_BATCH_OPS} operations are allowed per request.`,
      },
      400
    );
  }

  const serverTime = Date.now();
  const serverIso = new Date(serverTime).toISOString();
  const results = [];

  if (ops.length > 0) {
    const clientOpIds = ops.map((op) => sanitizeStr(op?.clientOpId, MAX_LEN.clientOpId));
    const targetIds = [];
    const targetLowerWords = [];

    for (const op of ops) {
      const p = op?.payload || {};
      const id = sanitizeStr(p.id, MAX_LEN.id);
      if (id) targetIds.push(id);
      const word = sanitizeStr(p.word, MAX_LEN.word);
      if (word) targetLowerWords.push(word.toLowerCase());
    }

    const [seenOpIds, existing] = await Promise.all([
      fetchSeenOpIds(env.DB, ownerEmail, clientOpIds),
      fetchExistingRows(env.DB, ownerEmail, lang, targetIds, targetLowerWords),
    ]);

    const { byId, activeByLowerWord } = existing;
    const dirtyWordIds = new Set();
    const seenStmts = [];
    const reviewLogStmts = [];
    const opSeenInBatch = new Set();

    for (let i = 0; i < ops.length; i += 1) {
      const op = ops[i] || {};
      const clientOpId = sanitizeStr(op.clientOpId, MAX_LEN.clientOpId);
      const type = String(op.type || '').trim().toUpperCase();
      const p = op.payload && typeof op.payload === 'object' ? op.payload : {};

      if (clientOpId && (seenOpIds.has(clientOpId) || opSeenInBatch.has(clientOpId))) {
        results.push({ clientOpId, type, ok: true, skipped: true });
        continue;
      }

      if (type === 'ADD') {
        const wordText = sanitizeStr(p.word, MAX_LEN.word);
        if (!wordText) {
          results.push({ clientOpId, type, ok: false, error: 'Missing word.' });
          continue;
        }
        const wordKey = wordText.toLowerCase();
        const requestedId = sanitizeStr(p.id, MAX_LEN.id);
        const existingById = requestedId ? byId.get(requestedId) : null;
        const existingActiveByWord = activeByLowerWord.get(wordKey) || null;

        let targetRow = null;
        let isDuplicate = false;

        if (existingById) {
          // If renaming/restoring into a word already used by a different active row, merge into that active row
          if (existingActiveByWord && existingActiveByWord.id !== existingById.id) {
            targetRow = existingActiveByWord;
            isDuplicate = true;
          } else {
            targetRow = existingById;
          }
        } else if (existingActiveByWord) {
          targetRow = existingActiveByWord;
          isDuplicate = true;
        }

        const nextReviewDate =
          p.nextReviewDate && isValidDateOnly(String(p.nextReviewDate).trim())
            ? String(p.nextReviewDate).trim()
            : clientToday;

        const hasRep = p.repetition !== undefined && p.repetition !== null && p.repetition !== '';
        const hasInterval = p.interval !== undefined && p.interval !== null && p.interval !== '';
        const hasEf = p.easeFactor !== undefined && p.easeFactor !== null && p.easeFactor !== '';

        if (targetRow) {
          const oldWordKey = String(targetRow.word || '').toLowerCase();
          if (oldWordKey !== wordKey && activeByLowerWord.get(oldWordKey)?.id === targetRow.id) {
            activeByLowerWord.delete(oldWordKey);
          }

          targetRow.lang = lang;
          targetRow.word = wordText;
          if (p.meaning !== undefined && p.meaning !== null && String(p.meaning).trim() !== '') {
            targetRow.meaning = sanitizeStr(p.meaning, MAX_LEN.meaning);
          }
          if (p.context !== undefined && p.context !== null && String(p.context).trim() !== '') {
            targetRow.context = sanitizeStr(p.context, MAX_LEN.context);
          }
          if (p.sourceUrl !== undefined && p.sourceUrl !== null && String(p.sourceUrl).trim() !== '') {
            targetRow.source_url = sanitizeStr(p.sourceUrl, MAX_LEN.sourceUrl);
          }
          if (p.phonetic !== undefined && p.phonetic !== null && String(p.phonetic).trim() !== '') {
            targetRow.phonetic = sanitizeStr(p.phonetic, MAX_LEN.phonetic);
          }
          if (p.partOfSpeech !== undefined && p.partOfSpeech !== null && String(p.partOfSpeech).trim() !== '') {
            targetRow.part_of_speech = sanitizeStr(p.partOfSpeech, MAX_LEN.partOfSpeech);
          }
          if (p.tags !== undefined && p.tags !== null) {
            targetRow.tags = normalizeTags(p.tags);
          }
          if (p.createdAt) {
            targetRow.created_at = String(p.createdAt).trim();
          }
          if (hasRep) {
            targetRow.repetition = Math.max(0, Math.floor(Number(p.repetition) || 0));
          }
          if (hasInterval) {
            targetRow.interval = Math.max(0, Math.round(Number(p.interval) || 0));
          }
          if (hasEf) {
            const ef = Number(p.easeFactor);
            if (Number.isFinite(ef) && ef >= 1.3) {
              targetRow.ease_factor = Math.round(ef * 100) / 100;
            }
          }
          if (p.nextReviewDate && isValidDateOnly(String(p.nextReviewDate).trim())) {
            targetRow.next_review_date = String(p.nextReviewDate).trim();
          }
          if (p.lastReviewedAt !== undefined && p.lastReviewedAt !== null && String(p.lastReviewedAt).trim() !== '') {
            targetRow.last_reviewed_at = String(p.lastReviewedAt).trim();
          }
          targetRow.deleted_at = null;
          targetRow.updated_at = serverTime;

          byId.set(targetRow.id, targetRow);
          activeByLowerWord.set(wordKey, targetRow);
          dirtyWordIds.add(targetRow.id);
          results.push({
            clientOpId,
            type,
            ok: true,
            duplicate: isDuplicate,
            item: rowToWord(targetRow),
          });
        } else {
          const newId = requestedId || generateId();
          const efRaw = Number(p.easeFactor);
          const newRow = {
            owner_email: ownerEmail,
            id: newId,
            lang,
            word: wordText,
            meaning: sanitizeStr(p.meaning, MAX_LEN.meaning),
            context: sanitizeStr(p.context, MAX_LEN.context),
            source_url: sanitizeStr(p.sourceUrl, MAX_LEN.sourceUrl),
            created_at: sanitizeStr(p.createdAt, 64) || serverIso,
            repetition: hasRep ? Math.max(0, Math.floor(Number(p.repetition) || 0)) : 0,
            interval: hasInterval ? Math.max(0, Math.round(Number(p.interval) || 0)) : 0,
            ease_factor:
              hasEf && Number.isFinite(efRaw) && efRaw >= 1.3
                ? Math.round(efRaw * 100) / 100
                : 2.5,
            next_review_date: nextReviewDate,
            last_reviewed_at: sanitizeStr(p.lastReviewedAt, 64),
            phonetic: sanitizeStr(p.phonetic, MAX_LEN.phonetic),
            part_of_speech: sanitizeStr(p.partOfSpeech, MAX_LEN.partOfSpeech),
            tags: normalizeTags(p.tags),
            updated_at: serverTime,
            deleted_at: null,
          };

          byId.set(newRow.id, newRow);
          activeByLowerWord.set(wordKey, newRow);
          dirtyWordIds.add(newRow.id);
          results.push({ clientOpId, type, ok: true, item: rowToWord(newRow) });
        }

        if (clientOpId) {
          opSeenInBatch.add(clientOpId);
          seenStmts.push(
            env.DB.prepare(
              'INSERT OR IGNORE INTO sync_ops_seen (owner_email, client_op_id, applied_at) VALUES (?, ?, ?)'
            ).bind(ownerEmail, clientOpId, serverTime)
          );
        }
        continue;
      }

      if (type === 'EDIT') {
        const id = sanitizeStr(p.id, MAX_LEN.id);
        const row = id ? byId.get(id) : null;
        if (!row || (row.deleted_at !== null && row.deleted_at !== undefined)) {
          results.push({ clientOpId, type, ok: false, code: 'NOT_FOUND', error: 'Word not found.' });
          continue;
        }

        if (p.word !== undefined && p.word !== null) {
          const nextWord = sanitizeStr(p.word, MAX_LEN.word);
          if (!nextWord) {
            results.push({ clientOpId, type, ok: false, error: 'Word cannot be empty.' });
            continue;
          }
          const nextKey = nextWord.toLowerCase();
          const conflict = activeByLowerWord.get(nextKey);
          if (conflict && conflict.id !== row.id) {
            results.push({ clientOpId, type, ok: false, code: 'DUPLICATE_WORD', error: 'Word already exists.' });
            continue;
          }
          const oldKey = String(row.word || '').toLowerCase();
          if (oldKey !== nextKey && activeByLowerWord.get(oldKey)?.id === row.id) {
            activeByLowerWord.delete(oldKey);
          }
          row.word = nextWord;
          activeByLowerWord.set(nextKey, row);
        }

        if (p.meaning !== undefined) row.meaning = sanitizeStr(p.meaning, MAX_LEN.meaning);
        if (p.context !== undefined) row.context = sanitizeStr(p.context, MAX_LEN.context);
        if (p.sourceUrl !== undefined) row.source_url = sanitizeStr(p.sourceUrl, MAX_LEN.sourceUrl);
        if (p.phonetic !== undefined) row.phonetic = sanitizeStr(p.phonetic, MAX_LEN.phonetic);
        if (p.partOfSpeech !== undefined) row.part_of_speech = sanitizeStr(p.partOfSpeech, MAX_LEN.partOfSpeech);
        if (p.tags !== undefined) row.tags = normalizeTags(p.tags);
        row.updated_at = serverTime;

        dirtyWordIds.add(row.id);
        results.push({ clientOpId, type, ok: true, item: rowToWord(row) });

        if (clientOpId) {
          opSeenInBatch.add(clientOpId);
          seenStmts.push(
            env.DB.prepare(
              'INSERT OR IGNORE INTO sync_ops_seen (owner_email, client_op_id, applied_at) VALUES (?, ?, ?)'
            ).bind(ownerEmail, clientOpId, serverTime)
          );
        }
        continue;
      }

      if (type === 'REVIEW') {
        const id = sanitizeStr(p.id, MAX_LEN.id);
        const row = id ? byId.get(id) : null;
        if (!row || (row.deleted_at !== null && row.deleted_at !== undefined)) {
          results.push({ clientOpId, type, ok: false, code: 'NOT_FOUND', error: 'Word not found.' });
          continue;
        }

        const qualityRaw = p.quality;
        const hasQuality = qualityRaw !== undefined && qualityRaw !== null && qualityRaw !== '';
        const parsedQuality = hasQuality ? Number(qualityRaw) : null;
        const quality =
          parsedQuality !== null && Number.isFinite(parsedQuality)
            ? Math.max(0, Math.min(5, Math.round(parsedQuality)))
            : null;
        const mode = normalizeSm2Mode(p.sm2Mode || p.mode || topSm2Mode);

        const hasExplicitSm2 =
          p.repetition !== undefined &&
          p.interval !== undefined &&
          p.easeFactor !== undefined &&
          p.nextReviewDate !== undefined &&
          isValidDateOnly(String(p.nextReviewDate).trim());

        if (hasExplicitSm2) {
          row.repetition = Math.max(0, Math.floor(Number(p.repetition) || 0));
          row.interval = Math.max(0, Math.round(Number(p.interval) || 0));
          const ef = Number(p.easeFactor);
          row.ease_factor =
            Number.isFinite(ef) && ef > 0 ? Math.round(Math.max(1.3, ef) * 100) / 100 : 2.5;
          row.next_review_date = String(p.nextReviewDate).trim();
        } else if (quality !== null) {
          const calc = calculateSm2(row, quality, p.clientToday || clientToday, mode);
          row.repetition = calc.repetition;
          row.interval = calc.interval;
          row.ease_factor = calc.easeFactor;
          row.next_review_date = calc.nextReviewDate;
        } else {
          results.push({
            clientOpId,
            type,
            ok: false,
            error: 'REVIEW requires either explicit SM-2 fields or quality (0-5).',
          });
          continue;
        }

        row.last_reviewed_at = sanitizeStr(p.lastReviewedAt, 64) || serverIso;
        row.updated_at = serverTime;

        dirtyWordIds.add(row.id);
        results.push({ clientOpId, type, ok: true, item: rowToWord(row) });

        const reviewLogId = clientOpId
          ? `${ownerEmail}:${clientOpId}`
          : `${ownerEmail}:${row.id}:${serverTime}:${i}`;
        const reviewDate = deriveReviewDate(p, clientToday);
        reviewLogStmts.push(
          env.DB.prepare(
            `INSERT OR IGNORE INTO review_logs (
              id, owner_email, lang, word_id, quality, interval, ease_factor, mode, reviewed_at, review_date
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            reviewLogId,
            ownerEmail,
            row.lang || lang,
            row.id,
            quality,
            row.interval,
            row.ease_factor,
            mode,
            serverTime,
            reviewDate
          )
        );

        if (clientOpId) {
          opSeenInBatch.add(clientOpId);
          seenStmts.push(
            env.DB.prepare(
              'INSERT OR IGNORE INTO sync_ops_seen (owner_email, client_op_id, applied_at) VALUES (?, ?, ?)'
            ).bind(ownerEmail, clientOpId, serverTime)
          );
        }
        continue;
      }

      if (type === 'DELETE') {
        const id = sanitizeStr(p.id, MAX_LEN.id);
        const row = id ? byId.get(id) : null;
        if (!row) {
          // Idempotent delete: already absent
          results.push({ clientOpId, type, ok: true, skipped: true });
        } else {
          const oldKey = String(row.word || '').toLowerCase();
          if (activeByLowerWord.get(oldKey)?.id === row.id) {
            activeByLowerWord.delete(oldKey);
          }
          row.deleted_at = serverTime;
          row.updated_at = serverTime;
          dirtyWordIds.add(row.id);
          results.push({ clientOpId, type, ok: true, id: row.id });
        }

        if (clientOpId) {
          opSeenInBatch.add(clientOpId);
          seenStmts.push(
            env.DB.prepare(
              'INSERT OR IGNORE INTO sync_ops_seen (owner_email, client_op_id, applied_at) VALUES (?, ?, ?)'
            ).bind(ownerEmail, clientOpId, serverTime)
          );
        }
        continue;
      }

      results.push({ clientOpId, type, ok: false, error: `Unsupported op type: ${type}` });
    }

    const wordStmts = [];
    for (const wordId of dirtyWordIds) {
      const row = byId.get(wordId);
      if (row) wordStmts.push(buildUpsertWordStmt(env.DB, row));
    }

    const batchStmts = [...wordStmts, ...reviewLogStmts, ...seenStmts];
    if (batchStmts.length > 0) {
      await env.DB.batch(batchStmts);
    }
  }

  // Indexed delta pull after atomic batch commit
  const fullSync = sinceMs <= 0;
  const upserted = [];
  const deletedIds = [];

  if (fullSync) {
    const res = await env.DB.prepare(
      `SELECT * FROM words
       WHERE owner_email = ? AND lang = ? AND deleted_at IS NULL
       ORDER BY updated_at DESC`
    )
      .bind(ownerEmail, lang)
      .all();

    for (const row of res?.results || []) {
      upserted.push(rowToWord(row));
    }
  } else {
    const res = await env.DB.prepare(
      `SELECT * FROM words
       WHERE owner_email = ? AND lang = ? AND updated_at > ?
       ORDER BY updated_at ASC`
    )
      .bind(ownerEmail, lang, sinceMs)
      .all();

    for (const row of res?.results || []) {
      if (row.deleted_at !== null && row.deleted_at !== undefined) {
        deletedIds.push(String(row.id));
      } else {
        upserted.push(rowToWord(row));
      }
    }
  }

  return jsonResponse(request, {
    success: true,
    action: 'SYNC',
    lang,
    results,
    upserted,
    deletedIds,
    serverTime,
    fullSync,
  });
}

async function handleListLangs(request, env, ownerEmail, url) {
  const todayStr = resolveToday(url.searchParams.get('clientToday'));
  const res = await env.DB.prepare(
    `SELECT
       lang,
       COUNT(*) AS totalWords,
       SUM(CASE WHEN next_review_date = '' OR next_review_date <= ? THEN 1 ELSE 0 END) AS dueWords
     FROM words
     WHERE owner_email = ? AND deleted_at IS NULL
     GROUP BY lang
     ORDER BY lang ASC`
  )
    .bind(todayStr, ownerEmail)
    .all();

  const languages = (res?.results || []).map((row) => ({
    lang: String(row.lang || DEFAULT_LANG),
    totalWords: Number(row.totalWords) || 0,
    dueWords: Number(row.dueWords) || 0,
  }));

  return jsonResponse(request, {
    success: true,
    action: 'LIST_LANGS',
    languages,
  });
}

async function handleStats(request, env, ownerEmail, url) {
  const lang = normalizeLang(url.searchParams.get('lang'));
  const todayStr = resolveToday(url.searchParams.get('clientToday'));
  const parsedDays = Number(url.searchParams.get('days'));
  const days =
    Number.isFinite(parsedDays) && parsedDays >= 7
      ? Math.min(365, Math.floor(parsedDays))
      : 90;

  const [wordsRes, logsRes] = await Promise.all([
    env.DB.prepare(
      `SELECT id, repetition, interval, next_review_date, last_reviewed_at, part_of_speech
       FROM words
       WHERE owner_email = ? AND lang = ? AND deleted_at IS NULL`
    )
      .bind(ownerEmail, lang)
      .all(),
    env.DB.prepare(
      `SELECT word_id, quality, review_date
       FROM review_logs
       WHERE owner_email = ? AND lang = ?`
    )
      .bind(ownerEmail, lang)
      .all(),
  ]);

  const words = wordsRes?.results || [];
  let dueWords = 0;
  let newWords = 0;
  let learningWords = 0;
  let masteredWords = 0;
  const posBreakdown = {};
  const forecastMap = {};
  const forecastDates = [];
  const activeWordIds = new Set();
  const lastReviewedCountsByDate = {};

  for (let d = 0; d < 14; d += 1) {
    const dateStr = addDaysToDateString(todayStr, d);
    forecastDates.push(dateStr);
    forecastMap[dateStr] = 0;
  }

  for (const w of words) {
    if (w.id) activeWordIds.add(String(w.id));
    const nextRev = String(w.next_review_date || '');
    if (!nextRev || nextRev <= todayStr) {
      dueWords += 1;
      forecastMap[todayStr] = (forecastMap[todayStr] || 0) + 1;
    } else if (Object.prototype.hasOwnProperty.call(forecastMap, nextRev)) {
      forecastMap[nextRev] += 1;
    }

    const rep = Number(w.repetition) || 0;
    const interval = Number(w.interval) || 0;
    const lastRev = String(w.last_reviewed_at || '');
    if (rep === 0 && !lastRev) {
      newWords += 1;
    } else if (interval >= 21) {
      masteredWords += 1;
    } else {
      learningWords += 1;
    }

    const posStr = String(w.part_of_speech || '');
    if (posStr) {
      for (const part of posStr.split(',')) {
        const tag = part.trim();
        if (tag) posBreakdown[tag] = (posBreakdown[tag] || 0) + 1;
      }
    } else {
      posBreakdown.other = (posBreakdown.other || 0) + 1;
    }

    if (lastRev) {
      const datePart = lastRev.slice(0, 10);
      if (isValidDateOnly(datePart)) {
        lastReviewedCountsByDate[datePart] = (lastReviewedCountsByDate[datePart] || 0) + 1;
      }
    }
  }

  const logs = logsRes?.results || [];
  const countsByDate = {};
  const wordReviewStats = {};
  const recentCutoffStr = addDaysToDateString(todayStr, -13);
  let totalQualityLogs = 0;
  let passedQualityLogs = 0;

  for (const log of logs) {
    const logDate = String(log.review_date || '');
    if (isValidDateOnly(logDate)) {
      countsByDate[logDate] = (countsByDate[logDate] || 0) + 1;
    }

    if (log.quality !== null && log.quality !== undefined) {
      const q = Number(log.quality);
      if (Number.isFinite(q)) {
        totalQualityLogs += 1;
        if (q >= 3) passedQualityLogs += 1;

        const wordId = String(log.word_id || '');
        if (wordId && activeWordIds.has(wordId)) {
          if (!wordReviewStats[wordId]) {
            wordReviewStats[wordId] = {
              wordId,
              totalReviews: 0,
              totalLapses: 0,
              recentLapses14d: 0,
            };
          }
          const stat = wordReviewStats[wordId];
          stat.totalReviews += 1;
          if (q < 3) {
            stat.totalLapses += 1;
            if (isValidDateOnly(logDate) && logDate >= recentCutoffStr && logDate <= todayStr) {
              stat.recentLapses14d += 1;
            }
          }
        }
      }
    }
  }

  const leeches = [];
  for (const stat of Object.values(wordReviewStats)) {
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
  leeches.sort((a, b) => {
    if (b.recentLapses14d !== a.recentLapses14d) return b.recentLapses14d - a.recentLapses14d;
    if (a.retentionRate !== b.retentionRate) return a.retentionRate - b.retentionRate;
    return b.totalReviews - a.totalReviews;
  });

  const effectiveCounts = logs.length > 0 ? countsByDate : lastReviewedCountsByDate;
  const reviewedToday = effectiveCounts[todayStr] || 0;
  const retentionRate =
    totalQualityLogs > 0
      ? Math.round((passedQualityLogs / totalQualityLogs) * 1000) / 10
      : 0;

  const heatmap = [];
  for (let offset = -(days - 1); offset <= 0; offset += 1) {
    const dStr = addDaysToDateString(todayStr, offset);
    heatmap.push({ date: dStr, count: effectiveCounts[dStr] || 0 });
  }

  const activeDates = Object.keys(effectiveCounts)
    .filter((d) => effectiveCounts[d] > 0 && isValidDateOnly(d))
    .sort();

  let longestStreak = 0;
  let runningStreak = 0;
  let prevDate = null;
  for (const d of activeDates) {
    if (prevDate && addDaysToDateString(prevDate, 1) === d) {
      runningStreak += 1;
    } else {
      runningStreak = 1;
    }
    if (runningStreak > longestStreak) longestStreak = runningStreak;
    prevDate = d;
  }

  let streak = 0;
  const yesterdayStr = addDaysToDateString(todayStr, -1);
  let cursor =
    effectiveCounts[todayStr] > 0
      ? todayStr
      : effectiveCounts[yesterdayStr] > 0
        ? yesterdayStr
        : null;
  while (cursor && effectiveCounts[cursor] > 0) {
    streak += 1;
    cursor = addDaysToDateString(cursor, -1);
  }

  const forecast = forecastDates.map((dateStr) => ({
    date: dateStr,
    count: forecastMap[dateStr] || 0,
  }));

  return jsonResponse(request, {
    success: true,
    action: 'STATS',
    totalWords: words.length,
    dueWords,
    newWords,
    learningWords,
    masteredWords,
    reviewedToday,
    streak,
    longestStreak,
    retentionRate,
    heatmap,
    forecast,
    posBreakdown,
    leeches,
  });
}

export async function onRequestGet(context) {
  const { request, env } = context;

  if (!env.DB) {
    return jsonResponse(
      request,
      {
        success: false,
        code: 'DB_NOT_CONFIGURED',
        error: 'Cloudflare D1 binding (DB) is not configured.',
      },
      503
    );
  }

  const identity = await verifyAuthToken(request, env);
  if (!identity?.email) {
    return jsonResponse(
      request,
      {
        success: false,
        code: 'UNAUTHORIZED',
        error: 'Invalid or expired authentication token.',
      },
      401
    );
  }

  const url = new URL(request.url);
  const action = String(url.searchParams.get('action') || '').trim().toUpperCase();

  if (action === 'LIST_LANGS') {
    return handleListLangs(request, env, identity.email, url);
  }
  if (action === 'STATS') {
    return handleStats(request, env, identity.email, url);
  }

  return jsonResponse(
    request,
    {
      success: false,
      code: 'BAD_REQUEST',
      error: 'Query param "action" must be LIST_LANGS or STATS.',
    },
    400
  );
}
