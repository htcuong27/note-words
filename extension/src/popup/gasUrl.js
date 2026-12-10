const GAS_EXEC_PATTERN =
  /^https:\/\/script\.google\.com\/macros\/(u\/\d+\/)?s\/[^/]+\/exec(\?.*)?$/i;

export function getGasUrlValidationMessage(raw, t) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return t.gasRequired;
  if (/docs\.google\.com\/spreadsheets/i.test(trimmed)) {
    return t.gasUrlSheetsHint;
  }
  if (/\/dev(\?.*)?$/i.test(trimmed)) {
    return t.gasUrlDevHint;
  }
  if (!GAS_EXEC_PATTERN.test(trimmed)) {
    return t.gasUrlPatternHint;
  }
  return '';
}
