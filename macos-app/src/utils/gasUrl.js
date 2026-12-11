const GAS_EXEC_PATTERN =
  /^https:\/\/script\.google\.com\/macros\/(u\/\d+\/)?s\/[^/]+\/exec(\?.*)?$/i;

export function getGasUrlValidationMessage(raw, messages) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return messages.gasUrlErr;
  if (/docs\.google\.com\/spreadsheets/i.test(trimmed)) {
    return messages.gasUrlSheetsHint;
  }
  if (/\/dev(\?.*)?$/i.test(trimmed)) {
    return messages.gasUrlDevHint;
  }
  if (!GAS_EXEC_PATTERN.test(trimmed)) {
    return messages.gasUrlPatternHint;
  }
  return '';
}
