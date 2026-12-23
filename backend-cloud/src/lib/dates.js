/**
 * Timezone-safe YYYY-MM-DD date helpers for NoteWords D1 sync & SM-2 scheduling.
 */

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidDateOnly(str) {
  if (typeof str !== 'string' || !DATE_ONLY_RE.test(str)) return false;
  const [y, m, d] = str.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function getUtcTodayString() {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function resolveToday(clientToday) {
  const candidate = String(clientToday || '').trim();
  return isValidDateOnly(candidate) ? candidate : getUtcTodayString();
}

export function addDaysToDateString(dateStr, days) {
  const base = isValidDateOnly(dateStr) ? dateStr : getUtcTodayString();
  const [y, m, d] = base.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function parseSinceMs(rawSince) {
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
