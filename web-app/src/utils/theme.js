export const THEME_STORAGE_KEY = 'NOTE_WORD_THEME';

export const THEMES = {
  LIGHT: 'light',
  DARK: 'dark',
  SYSTEM: 'system',
};

export function getTheme() {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === THEMES.LIGHT || raw === THEMES.DARK || raw === THEMES.SYSTEM) {
      return raw;
    }
    return THEMES.SYSTEM;
  } catch {
    return THEMES.SYSTEM;
  }
}

export function resolveTheme(theme) {
  if (theme === THEMES.DARK) return THEMES.DARK;
  if (theme === THEMES.LIGHT) return THEMES.LIGHT;
  if (
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-color-scheme: dark)').matches
  ) {
    return THEMES.DARK;
  }
  return THEMES.LIGHT;
}

export function applyTheme(theme) {
  if (typeof document === 'undefined') return;
  const effective = resolveTheme(theme);
  const isDark = effective === THEMES.DARK;
  const root = document.documentElement;
  root.classList.toggle('dark', isDark);
  root.style.colorScheme = effective;
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', isDark ? '#141210' : '#FAF8F4');
  }
}

export function setTheme(nextTheme) {
  const valid =
    nextTheme === THEMES.LIGHT ||
    nextTheme === THEMES.DARK ||
    nextTheme === THEMES.SYSTEM
      ? nextTheme
      : THEMES.SYSTEM;
  try {
    localStorage.setItem(THEME_STORAGE_KEY, valid);
  } catch {
    // Ignore storage errors
  }
  applyTheme(valid);
  return valid;
}

export function subscribeSystemTheme(onChange) {
  if (typeof window === 'undefined' || !window.matchMedia) return () => {};
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const handler = () => onChange?.();
  if (typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }
  return () => {};
}
