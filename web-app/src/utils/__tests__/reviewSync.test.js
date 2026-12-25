import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearWordsCache,
  getCachedDueWords,
  patchCachedWord,
  updateReview,
  updateReviewsBatch,
} from '../api.js';
import {
  D1_STORAGE_KEYS,
  clearD1Cursor,
  getD1Cursor,
  setSyncBackend,
  syncD1,
} from '../d1Sync.js';

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => {
      store.set(key, String(value));
    },
    removeItem: (key) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
}

function seedSession({
  email = 'tester@example.com',
  profileToken = 'nwp1.fake.token',
  sessionToken = 'gas-session-token',
} = {}) {
  localStorage.setItem(
    'NOTE_WORD_AUTH_SESSION_V1',
    JSON.stringify({
      email,
      profileToken,
      sessionToken,
      idToken: '',
      exp: Math.floor(Date.now() / 1000) + 3600,
    })
  );
}

function seedD1Cache({
  email = 'tester@example.com',
  lang = 'English',
  since = 1000,
  words = [],
} = {}) {
  localStorage.setItem(
    D1_STORAGE_KEYS.CURSOR_MAP,
    JSON.stringify({
      [`${email}::${lang}`]: { words, since },
    })
  );
}

describe('Review sync routing & batching', () => {
  let originalFetch;

  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage());
    clearWordsCache();
    clearD1Cursor();
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('routes updateReview to D1 even when url / GAS_WEB_APP_URL is provided', async () => {
    seedSession();
    setSyncBackend('d1');
    localStorage.setItem('GAS_WEB_APP_URL', 'https://script.google.com/macros/s/test/exec');
    seedD1Cache({
      words: [
        { id: 'w1', word: 'resilient', nextReviewDate: '2026-01-01', repetition: 0, interval: 0 },
      ],
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        results: [
          {
            clientOpId: 'op1',
            type: 'REVIEW',
            ok: true,
            item: {
              id: 'w1',
              word: 'resilient',
              nextReviewDate: '2099-01-01',
              repetition: 1,
              interval: 2,
            },
          },
        ],
        upserted: [
          {
            id: 'w1',
            word: 'resilient',
            nextReviewDate: '2099-01-01',
            repetition: 1,
            interval: 2,
          },
        ],
        deletedIds: [],
        serverTime: 2000,
        fullSync: false,
      }),
    });
    globalThis.fetch = fetchMock;

    await updateReview({
      id: 'w1',
      repetition: 1,
      interval: 2,
      easeFactor: 2.5,
      nextReviewDate: '2099-01-01',
      lastReviewedAt: '2026-12-25T00:00:00.000Z',
      quality: 4,
      lang: 'English',
      url: 'https://script.google.com/macros/s/test/exec',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = fetchMock.mock.calls[0];
    expect(calledUrl).toContain('/api/sync');
    const body = JSON.parse(calledInit.body);
    expect(body.ops).toHaveLength(1);
    expect(body.ops[0].type).toBe('REVIEW');
    expect(body.ops[0].payload.id).toBe('w1');
  });

  it('sends one atomic batch in D1 mode and reports per-op failures', async () => {
    seedSession();
    setSyncBackend('d1');
    seedD1Cache({
      words: [
        { id: 'w1', word: 'one', nextReviewDate: '2026-01-01' },
        { id: 'w2', word: 'two', nextReviewDate: '2026-01-01' },
      ],
    });

    const fetchMock = vi.fn().mockImplementation(async (_url, init) => {
      const body = JSON.parse(init.body);
      return {
        ok: true,
        json: async () => ({
          success: true,
          results: [
            { clientOpId: body.ops[0].clientOpId, ok: true, item: { id: 'w1', word: 'one', nextReviewDate: '2099-01-01' } },
            { clientOpId: body.ops[1].clientOpId, ok: false, code: 'NOT_FOUND', error: 'Word not found.' },
          ],
          upserted: [{ id: 'w1', word: 'one', nextReviewDate: '2099-01-01' }],
          deletedIds: [],
          serverTime: 3000,
          fullSync: false,
        }),
      };
    });
    globalThis.fetch = fetchMock;

    const result = await updateReviewsBatch({
      lang: 'English',
      reviews: [
        { id: 'w1', repetition: 1, interval: 2, easeFactor: 2.5, nextReviewDate: '2099-01-01', quality: 4 },
        { id: 'w2', repetition: 1, interval: 2, easeFactor: 2.5, nextReviewDate: '2099-01-01', quality: 4 },
      ],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.syncedIds).toEqual(['w1']);
    expect(result.failedItems).toHaveLength(1);
    expect(result.failedItems[0].item.id).toBe('w2');
    expect(result.failedItems[0].error.code).toBe('NOT_FOUND');
  });

  it('sends one BATCH_SYNC in GAS mode and falls back sequentially when unsupported', async () => {
    seedSession();
    setSyncBackend('gas');
    const gasUrl = 'https://script.google.com/macros/s/test/exec';
    localStorage.setItem('GAS_WEB_APP_URL', gasUrl);

    const fetchMock = vi.fn().mockImplementation(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.action === 'BATCH_SYNC') {
        return {
          ok: true,
          json: async () => ({
            success: false,
            code: 'BAD_REQUEST',
            error: 'Unsupported POST action: BATCH_SYNC',
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          success: true,
          data: { id: body.id, nextReviewDate: body.nextReviewDate },
        }),
      };
    });
    globalThis.fetch = fetchMock;

    const res = await updateReviewsBatch({
      lang: 'English',
      url: gasUrl,
      reviews: [
        { id: 'w1', repetition: 1, interval: 2, easeFactor: 2.5, nextReviewDate: '2099-01-01', quality: 4 },
        { id: 'w2', repetition: 1, interval: 2, easeFactor: 2.5, nextReviewDate: '2099-01-01', quality: 4 },
      ],
    });

    expect(res.syncedIds).toEqual(['w1', 'w2']);
    expect(res.failedItems).toHaveLength(0);
    const actions = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body).action);
    expect(actions).toEqual(['BATCH_SYNC', 'UPDATE_REVIEW', 'UPDATE_REVIEW']);
  });

  it('patchCachedWord updates D1 cache without losing since cursor', () => {
    seedSession();
    setSyncBackend('d1');
    seedD1Cache({
      since: 5555,
      words: [
        { id: 'w1', word: 'alpha', nextReviewDate: '2026-01-01' },
        { id: 'w2', word: 'beta', nextReviewDate: '2026-01-01' },
      ],
    });

    patchCachedWord({
      id: 'w1',
      patch: { nextReviewDate: '2099-12-31', repetition: 2 },
      lang: 'English',
    });

    const cursor = getD1Cursor('English');
    expect(cursor.since).toBe(5555);
    expect(cursor.words.find((w) => w.id === 'w1').nextReviewDate).toBe('2099-12-31');

    const due = getCachedDueWords({ lang: 'English' });
    expect(due.map((w) => w.id)).toEqual(['w2']);
  });

  it('serializes concurrent syncD1 calls so cursor advances monotonically', async () => {
    seedSession();
    setSyncBackend('d1');
    seedD1Cache({ since: 100, words: [] });

    const seenSince = [];
    globalThis.fetch = vi.fn().mockImplementation(async (_url, init) => {
      const body = JSON.parse(init.body);
      seenSince.push(body.since);
      await new Promise((resolve) => setTimeout(resolve, body.since === 100 ? 25 : 5));
      return {
        ok: true,
        json: async () => ({
          success: true,
          results: [],
          upserted: [],
          deletedIds: [],
          serverTime: body.since + 50,
          fullSync: false,
        }),
      };
    });

    await Promise.all([
      syncD1({ lang: 'English', ops: [] }),
      syncD1({ lang: 'English', ops: [] }),
    ]);

    expect(seenSince).toEqual([100, 150]);
    expect(getD1Cursor('English').since).toBe(200);
  });
});
