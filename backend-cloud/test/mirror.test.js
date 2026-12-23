import { describe, expect, it, vi } from 'vitest';
import {
  chunkArray,
  groupMirrorRowsByLang,
  mirrorUserToGas,
} from '../src/routes/mirror.js';

function makeMockDb(rows = []) {
  const updates = [];
  return {
    updates,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async all() {
              if (sql.includes('FROM words')) {
                return { results: rows };
              }
              return { results: [] };
            },
            async run() {
              updates.push({ sql, args });
              return { success: true };
            },
          };
        },
      };
    },
  };
}

describe('mirror helpers', () => {
  it('groups rows by language and separates upserts from deletes', () => {
    const groups = groupMirrorRowsByLang([
      { id: '1', lang: 'English', word: 'resilient', updated_at: 100, deleted_at: null },
      { id: '2', lang: 'English', word: 'old', updated_at: 150, deleted_at: 150 },
      { id: '3', lang: 'Japanese', word: '猫', updated_at: 120, deleted_at: null },
    ]);

    expect(groups).toHaveLength(2);
    const en = groups.find((g) => g.lang === 'English');
    expect(en.upserted.map((w) => w.id)).toEqual(['1']);
    expect(en.deletedIds).toEqual(['2']);
    expect(en.maxUpdatedAt).toBe(150);
  });

  it('chunks arrays accurately', () => {
    expect(chunkArray([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });

  it('advances last_gas_sync_at on successful GAS mirror push', async () => {
    const db = makeMockDb([
      {
        id: 'w-1',
        lang: 'English',
        word: 'lucid',
        meaning: 'rõ ràng',
        updated_at: 5000,
        deleted_at: null,
      },
    ]);
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({ success: true, upsertedCount: 1, deletedCount: 0 });
      },
    }));

    const res = await mirrorUserToGas(
      { DB: db },
      {
        email: 'user@example.com',
        gas_url: 'https://script.google.com/macros/s/test/exec',
        gas_mirror_secret: 'secret-1234567890',
        last_gas_sync_at: 1000,
      },
      { fetchImpl: fetchMock }
    );

    expect(res.ok).toBe(true);
    expect(res.syncedCount).toBe(1);
    expect(res.lastGasSyncAt).toBe(5000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain('script.google.com');
    expect(init.headers['Content-Type']).toBe('text/plain;charset=utf-8');
    expect(db.updates[0].args[0]).toBe(5000);
  });

  it('does NOT advance last_gas_sync_at when GAS returns error', async () => {
    const db = makeMockDb([
      {
        id: 'w-2',
        lang: 'English',
        word: 'vivid',
        meaning: 'sống động',
        updated_at: 9000,
        deleted_at: null,
      },
    ]);
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 500,
      async text() {
        return JSON.stringify({ success: false, error: 'Sheet locked' });
      },
    }));

    const res = await mirrorUserToGas(
      { DB: db },
      {
        email: 'user@example.com',
        gas_url: 'https://script.google.com/macros/s/test/exec',
        gas_mirror_secret: 'secret-1234567890',
        last_gas_sync_at: 2000,
      },
      { fetchImpl: fetchMock }
    );

    expect(res.ok).toBe(false);
    expect(res.code).toBe('GAS_MIRROR_FAILED');
    expect(res.lastGasSyncAt).toBe(2000);
    expect(db.updates[0].args[0]).toBe('error');
  });
});
