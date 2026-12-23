/**
 * Base URL helper for the standalone `backend-cloud` Worker (`notewords-api`).
 *
 * Reads `VITE_CLOUD_API_BASE` when configured (e.g. https://notewords-api.<sub >.workers.dev),
 * otherwise falls back to relative same-origin `/api/...` (which proxies to the Worker).
 */

export function getCloudApiBase() {
  try {
    return String(import.meta.env?.VITE_CLOUD_API_BASE || '')
      .trim()
      .replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function cloudApiUrl(path) {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const base = getCloudApiBase();
  return base ? `${base}${normalizedPath}` : normalizedPath;
}
