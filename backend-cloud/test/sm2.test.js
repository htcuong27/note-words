import { describe, expect, it } from 'vitest';
import { calculateSm2, normalizeSm2Mode } from '../src/lib/sm2.js';

describe('sm2 helpers', () => {
  it('normalizes mode to standard by default', () => {
    expect(normalizeSm2Mode('gentle')).toBe('gentle');
    expect(normalizeSm2Mode('GENTLE')).toBe('gentle');
    expect(normalizeSm2Mode('standard')).toBe('standard');
    expect(normalizeSm2Mode('')).toBe('standard');
  });

  it('resets repetition and interval on lapse (q < 3)', () => {
    const res = calculateSm2(
      { repetition: 4, interval: 18, easeFactor: 2.5 },
      1,
      '2026-12-23',
      'standard'
    );
    expect(res.repetition).toBe(0);
    expect(res.interval).toBe(1);
    expect(res.nextReviewDate).toBe('2026-12-24');
  });

  it('schedules first good review differently for standard vs gentle', () => {
    const std = calculateSm2(
      { repetition: 0, interval: 0, easeFactor: 2.5 },
      4,
      '2026-12-23',
      'standard'
    );
    const gentle = calculateSm2(
      { repetition: 0, interval: 0, easeFactor: 2.5 },
      4,
      '2026-12-23',
      'gentle'
    );
    expect(std.interval).toBe(2);
    expect(std.nextReviewDate).toBe('2026-12-25');
    expect(gentle.interval).toBe(1);
    expect(gentle.nextReviewDate).toBe('2026-12-24');
  });

  it('floors ease factor at 1.3', () => {
    const res = calculateSm2(
      { repetition: 2, interval: 6, easeFactor: 1.3 },
      3,
      '2026-12-23',
      'standard'
    );
    expect(res.easeFactor).toBe(1.3);
  });
});
