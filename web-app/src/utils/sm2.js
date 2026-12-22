/**
 * SM-2 Spaced Repetition Algorithm
 *
 * Ratings:
 *   Again = 1
 *   Hard  = 3
 *   Good  = 4
 *   Easy  = 5
 */

export const RATING = {
  AGAIN: 1,
  HARD: 3,
  GOOD: 4,
  EASY: 5,
};

export const REVIEW_OPTIONS = [
  {
    shortcut: '1',
    key: 'again',
    label: 'Again',
    viLabel: 'Quên',
    enSubLabel: 'Reset',
    quality: RATING.AGAIN,
  },
  {
    shortcut: '2',
    key: 'hard',
    label: 'Hard',
    viLabel: 'Khó',
    enSubLabel: 'Challenging',
    quality: RATING.HARD,
  },
  {
    shortcut: '3',
    key: 'good',
    label: 'Good',
    viLabel: 'Tốt',
    enSubLabel: 'Recalled',
    quality: RATING.GOOD,
  },
  {
    shortcut: '4',
    key: 'easy',
    label: 'Easy',
    viLabel: 'Dễ',
    enSubLabel: 'Effortless',
    quality: RATING.EASY,
  },
];

export const SM2_MODE_STORAGE_KEY = 'NOTE_WORD_SM2_MODE';

export const SM2_MODES = {
  STANDARD: 'standard',
  GENTLE: 'gentle',
};

export function getSm2Mode() {
  try {
    const stored = localStorage.getItem(SM2_MODE_STORAGE_KEY);
    if (stored === SM2_MODES.GENTLE || stored === SM2_MODES.STANDARD) {
      return stored;
    }
    return SM2_MODES.STANDARD;
  } catch {
    return SM2_MODES.STANDARD;
  }
}

export function setSm2Mode(mode) {
  const valid = mode === SM2_MODES.GENTLE ? SM2_MODES.GENTLE : SM2_MODES.STANDARD;
  try {
    localStorage.setItem(SM2_MODE_STORAGE_KEY, valid);
  } catch {
    // Ignore storage errors
  }
  return valid;
}

const DEFAULT_EASE_FACTOR = 2.5;
const MIN_EASE_FACTOR = 1.3;
const HARD_INTERVAL_MULTIPLIER = 1.2;
const EASY_INTERVAL_BONUS = 1.3;

/**
 * Format a Date object into local calendar YYYY-MM-DD (no UTC drift).
 */
export function formatDateYYYYMMDD(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Return today's local calendar date as YYYY-MM-DD.
 */
export function getTodayDateString(now = new Date()) {
  return formatDateYYYYMMDD(now);
}

/**
 * Check whether a word is due for review today (nextReviewDate <= today).
 */
export function isWordDue(word, now = new Date()) {
  if (!word || !word.nextReviewDate) return true;
  return String(word.nextReviewDate).slice(0, 10) <= getTodayDateString(now);
}

function normalizeQuality(quality) {
  const parsed = Number(quality);
  if (!Number.isFinite(parsed)) return RATING.AGAIN;
  return Math.max(0, Math.min(5, Math.round(parsed)));
}

function normalizeEaseFactor(rawEaseFactor) {
  const parsed = Number(rawEaseFactor);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_EASE_FACTOR;
  }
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
  const isGentle = mode === SM2_MODES.GENTLE;

  if (isGentle) {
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

/**
 * Calculate the next SM-2 state for a card given a quality score from RATING (1, 3, 4, or 5).
 */
export function calculateSM2(card, quality, now = new Date(), mode = getSm2Mode()) {
  const q = normalizeQuality(quality);
  let repetition = Math.max(0, Math.floor(Number(card?.repetition) || 0));
  const previousInterval = Math.max(0, Math.round(Number(card?.interval) || 0));
  let easeFactor = normalizeEaseFactor(card?.easeFactor);
  let interval;

  if (q < RATING.HARD) {
    // Reset repetition & interval on lapse without penalizing easeFactor (prevents ease hell on requeue)
    repetition = 0;
    interval = 1;
  } else {
    easeFactor = computeNextEaseFactor(easeFactor, q);
    interval = computePassingInterval(repetition, previousInterval, easeFactor, q, mode);
    repetition += 1;
  }

  const nextDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + interval);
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

/**
 * Preview interval labels (localized) for each of the 4 review options.
 */
export function previewNextIntervals(card, uiLang = 'vi', now = new Date(), mode = getSm2Mode()) {
  const previews = {};
  for (const opt of REVIEW_OPTIONS) {
    const result = calculateSM2(card, opt.quality, now, mode);
    previews[opt.quality] = formatIntervalLabel(result.interval, uiLang);
  }
  return previews;
}

export function formatIntervalLabel(days, uiLang = 'vi') {
  if (uiLang === 'en') {
    if (days <= 1) return '1 day';
    if (days < 30) return `${days} days`;
    const months = Math.round((days / 30) * 10) / 10;
    return `${months} mo`;
  }
  if (days <= 1) return '1 ngày';
  if (days < 30) return `${days} ngày`;
  const months = Math.round((days / 30) * 10) / 10;
  return `${months} tháng`;
}
