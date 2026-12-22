/**
 * Self-contained SM-2 helper for content.js (classic MV3 content script).
 * Kept aligned with extension/src/utils/sm2.js so Rollup does not split
 * a shared ES chunk that classic content scripts cannot import.
 */

export const RATING = {
  AGAIN: 1,
  HARD: 3,
  GOOD: 4,
  EASY: 5,
};

export const SM2_MODES = {
  STANDARD: 'standard',
  GENTLE: 'gentle',
};

const DEFAULT_EASE_FACTOR = 2.5;
const MIN_EASE_FACTOR = 1.3;
const HARD_INTERVAL_MULTIPLIER = 1.2;
const EASY_INTERVAL_BONUS = 1.3;

function normalizeSm2Mode(mode) {
  return mode === SM2_MODES.GENTLE ? SM2_MODES.GENTLE : SM2_MODES.STANDARD;
}

function formatDateYYYYMMDD(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function normalizeQuality(quality) {
  const parsed = Number(quality);
  if (!Number.isFinite(parsed)) return RATING.AGAIN;
  return Math.max(0, Math.min(5, Math.round(parsed)));
}

function normalizeEaseFactor(rawEaseFactor) {
  const parsed = Number(rawEaseFactor);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_EASE_FACTOR;
  return Math.max(MIN_EASE_FACTOR, parsed);
}

function computeNextEaseFactor(easeFactor, q) {
  const delta = 0.1 - (5 - q) * (0.08 + (5 - q) * 0.02);
  const next = Math.max(MIN_EASE_FACTOR, easeFactor + delta);
  return Math.round(next * 100) / 100;
}

function computePassingInterval(
  repetition,
  previousInterval,
  nextEaseFactor,
  q,
  mode = SM2_MODES.STANDARD
) {
  if (normalizeSm2Mode(mode) === SM2_MODES.GENTLE) {
    if (repetition === 0) {
      if (q >= RATING.EASY) return 3;
      if (q >= RATING.GOOD) return 1;
      return 1;
    }
    if (repetition === 1 && previousInterval <= 3) {
      if (q >= RATING.EASY) return 6;
      if (q >= RATING.GOOD) return 3;
      return 2;
    }
    if (repetition === 2 && previousInterval <= 6) {
      if (q >= RATING.EASY) return 10;
      if (q >= RATING.GOOD) return 6;
      return 4;
    }
  } else {
    if (repetition === 0) {
      if (q >= RATING.EASY) return 4;
      if (q >= RATING.GOOD) return 2;
      return 1;
    }
    if (repetition === 1 && previousInterval <= 2) {
      if (q >= RATING.EASY) return 8;
      if (q >= RATING.GOOD) return 6;
      return 4;
    }
  }

  const safeInterval = Math.max(1, previousInterval);
  const hardInterval = Math.max(
    safeInterval + 1,
    Math.round(safeInterval * HARD_INTERVAL_MULTIPLIER)
  );
  if (q < RATING.GOOD) return hardInterval;

  const goodInterval = Math.max(
    hardInterval + 1,
    Math.round(safeInterval * nextEaseFactor)
  );
  if (q < RATING.EASY) return goodInterval;

  return Math.max(
    goodInterval + 1,
    Math.round(safeInterval * nextEaseFactor * EASY_INTERVAL_BONUS)
  );
}

export function calculateSM2(
  card,
  quality,
  now = new Date(),
  mode = SM2_MODES.STANDARD
) {
  const q = normalizeQuality(quality);
  let repetition = Math.max(0, Math.floor(Number(card?.repetition) || 0));
  const previousInterval = Math.max(0, Math.round(Number(card?.interval) || 0));
  let easeFactor = normalizeEaseFactor(card?.easeFactor);
  let interval;

  if (q < RATING.HARD) {
    repetition = 0;
    interval = 1;
  } else {
    easeFactor = computeNextEaseFactor(easeFactor, q);
    interval = computePassingInterval(
      repetition,
      previousInterval,
      easeFactor,
      q,
      mode
    );
    repetition += 1;
  }

  const nextDate = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + interval
  );
  const nextReview = formatDateYYYYMMDD(nextDate);

  return {
    repetition,
    interval,
    easeFactor,
    nextReview,
    nextReviewDate: nextReview,
    lastReviewedAt: now.toISOString(),
  };
}

export function formatIntervalLabel(days, uiLang = 'vi') {
  if (uiLang === 'en') {
    if (days <= 1) return '1d';
    if (days < 30) return `${days}d`;
    const months = Math.round((days / 30) * 10) / 10;
    return `${months}mo`;
  }
  if (days <= 1) return '1 ngày';
  if (days < 30) return `${days} ngày`;
  const months = Math.round((days / 30) * 10) / 10;
  return `${months} th`;
}

export function previewNextIntervals(
  card,
  uiLang = 'vi',
  now = new Date(),
  mode = SM2_MODES.STANDARD
) {
  return {
    [RATING.AGAIN]: formatIntervalLabel(
      calculateSM2(card, RATING.AGAIN, now, mode).interval,
      uiLang
    ),
    [RATING.HARD]: formatIntervalLabel(
      calculateSM2(card, RATING.HARD, now, mode).interval,
      uiLang
    ),
    [RATING.GOOD]: formatIntervalLabel(
      calculateSM2(card, RATING.GOOD, now, mode).interval,
      uiLang
    ),
    [RATING.EASY]: formatIntervalLabel(
      calculateSM2(card, RATING.EASY, now, mode).interval,
      uiLang
    ),
  };
}
