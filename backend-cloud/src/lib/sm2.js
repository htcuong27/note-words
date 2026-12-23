/**
 * Shared SM-2 scheduling logic (`standard` / `gentle`).
 * Kept aligned with web-app, extension, backend-gas, and macos-app.
 */

import { addDaysToDateString, resolveToday } from './dates.js';

export function normalizeSm2Mode(raw) {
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
