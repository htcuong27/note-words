import { describe, expect, it } from 'vitest';
import {
  RATING,
  SM2_MODES,
  calculateSM2,
  formatDateYYYYMMDD,
  formatIntervalLabel,
  isWordDue,
  previewNextIntervals,
} from '../sm2';

describe('sm2', () => {
  const fixedNow = new Date(2026, 4, 15, 10, 30, 0); // 2026-05-15 local

  it('formats local calendar dates without UTC drift', () => {
    expect(formatDateYYYYMMDD(fixedNow)).toBe('2026-05-15');
  });

  it('schedules first-time reviews properly for Hard / Good / Easy', () => {
    const newCard = { repetition: 0, interval: 0, easeFactor: 2.5 };

    const hard = calculateSM2(newCard, RATING.HARD, fixedNow);
    expect(hard.repetition).toBe(1);
    expect(hard.interval).toBe(1);
    expect(hard.nextReviewDate).toBe('2026-05-16');

    const good = calculateSM2(newCard, RATING.GOOD, fixedNow);
    expect(good.repetition).toBe(1);
    expect(good.interval).toBe(2);
    expect(good.nextReviewDate).toBe('2026-05-17');

    const easy = calculateSM2(newCard, RATING.EASY, fixedNow);
    expect(easy.repetition).toBe(1);
    expect(easy.interval).toBe(4);
    expect(easy.nextReviewDate).toBe('2026-05-19');
    expect(easy.easeFactor).toBeGreaterThan(2.5);
  });

  it('resets repetition & interval on Again without penalizing easeFactor (anti-ease-hell)', () => {
    const card = { repetition: 4, interval: 18, easeFactor: 2.3 };
    const again = calculateSM2(card, RATING.AGAIN, fixedNow);

    expect(again.repetition).toBe(0);
    expect(again.interval).toBe(1);
    expect(again.easeFactor).toBe(2.3);
    expect(again.nextReviewDate).toBe('2026-05-16');
  });

  it('never drops easeFactor below 1.3', () => {
    const card = { repetition: 2, interval: 6, easeFactor: 1.3 };
    const hard = calculateSM2(card, RATING.HARD, fixedNow);
    expect(hard.easeFactor).toBe(1.3);
  });

  it('detects due words accurately', () => {
    expect(isWordDue({ nextReviewDate: '' }, fixedNow)).toBe(true);
    expect(isWordDue({ nextReviewDate: '2026-05-14' }, fixedNow)).toBe(true);
    expect(isWordDue({ nextReviewDate: '2026-05-15' }, fixedNow)).toBe(true);
    expect(isWordDue({ nextReviewDate: '2026-05-16' }, fixedNow)).toBe(false);
  });

  it('formats localized interval previews', () => {
    expect(formatIntervalLabel(1, 'vi')).toBe('1 ngày');
    expect(formatIntervalLabel(6, 'en')).toBe('6 days');
    expect(formatIntervalLabel(45, 'vi')).toBe('1.5 tháng');
    const previews = previewNextIntervals({ repetition: 0, interval: 0, easeFactor: 2.5 }, 'en', fixedNow);
    expect(previews[RATING.GOOD]).toBe('2 days');
    expect(previews[RATING.EASY]).toBe('4 days');
  });

  it('schedules gentler early intervals in GENTLE mode vs STANDARD mode', () => {
    const rep0 = { repetition: 0, interval: 0, easeFactor: 2.5 };
    expect(calculateSM2(rep0, RATING.HARD, fixedNow, SM2_MODES.GENTLE).interval).toBe(1);
    expect(calculateSM2(rep0, RATING.GOOD, fixedNow, SM2_MODES.GENTLE).interval).toBe(1);
    expect(calculateSM2(rep0, RATING.EASY, fixedNow, SM2_MODES.GENTLE).interval).toBe(3);

    const rep1 = { repetition: 1, interval: 1, easeFactor: 2.5 };
    expect(calculateSM2(rep1, RATING.HARD, fixedNow, SM2_MODES.GENTLE).interval).toBe(2);
    expect(calculateSM2(rep1, RATING.GOOD, fixedNow, SM2_MODES.GENTLE).interval).toBe(3);
    expect(calculateSM2(rep1, RATING.EASY, fixedNow, SM2_MODES.GENTLE).interval).toBe(6);

    const rep2 = { repetition: 2, interval: 3, easeFactor: 2.5 };
    expect(calculateSM2(rep2, RATING.HARD, fixedNow, SM2_MODES.GENTLE).interval).toBe(4);
    expect(calculateSM2(rep2, RATING.GOOD, fixedNow, SM2_MODES.GENTLE).interval).toBe(6);
    expect(calculateSM2(rep2, RATING.EASY, fixedNow, SM2_MODES.GENTLE).interval).toBe(10);

    const gentlePreviews = previewNextIntervals(rep0, 'en', fixedNow, SM2_MODES.GENTLE);
    expect(gentlePreviews[RATING.GOOD]).toBe('1 day');
    expect(gentlePreviews[RATING.EASY]).toBe('3 days');
  });
});
