import { describe, expect, it } from 'vitest';
import {
  addDaysToDateString,
  isValidDateOnly,
  parseSinceMs,
  resolveToday,
} from '../src/lib/dates.js';

describe('date helpers', () => {
  it('validates real calendar YYYY-MM-DD dates', () => {
    expect(isValidDateOnly('2026-12-23')).toBe(true);
    expect(isValidDateOnly('2026-02-29')).toBe(false);
    expect(isValidDateOnly('not-a-date')).toBe(false);
  });

  it('adds days without timezone drift', () => {
    expect(addDaysToDateString('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDaysToDateString('2026-01-02', -5)).toBe('2025-12-28');
  });

  it('resolves valid clientToday or falls back to UTC YYYY-MM-DD', () => {
    expect(resolveToday('2026-12-23')).toBe('2026-12-23');
    expect(isValidDateOnly(resolveToday('invalid'))).toBe(true);
  });

  it('parses numeric and ISO since timestamps', () => {
    expect(parseSinceMs(1700000000000)).toBe(1700000000000);
    expect(parseSinceMs('1700000000000')).toBe(1700000000000);
    expect(parseSinceMs('2026-12-23T00:00:00.000Z')).toBe(
      Date.parse('2026-12-23T00:00:00.000Z')
    );
    expect(parseSinceMs('')).toBe(0);
    expect(parseSinceMs(-10)).toBe(0);
  });
});
