import { describe, expect, it } from 'vitest';
import { getGasUrlValidationMessage } from '../gasUrl';

const MESSAGES = {
  gasUrlErr: 'EMPTY',
  gasUrlSheetsHint: 'SHEETS',
  gasUrlDevHint: 'DEV',
  gasUrlPatternHint: 'PATTERN',
};

describe('gasUrl', () => {
  it('accepts valid GAS /exec URLs', () => {
    expect(
      getGasUrlValidationMessage(
        'https://script.google.com/macros/s/AKfycbx123456/exec',
        MESSAGES
      )
    ).toBe('');
    expect(
      getGasUrlValidationMessage(
        'https://script.google.com/macros/u/0/s/AKfycbx123456/exec?foo=1',
        MESSAGES
      )
    ).toBe('');
  });

  it('rejects empty, Sheets, /dev, and arbitrary HTTPS URLs', () => {
    expect(getGasUrlValidationMessage('', MESSAGES)).toBe('EMPTY');
    expect(
      getGasUrlValidationMessage(
        'https://docs.google.com/spreadsheets/d/123/edit',
        MESSAGES
      )
    ).toBe('SHEETS');
    expect(
      getGasUrlValidationMessage(
        'https://script.google.com/macros/s/AKfycbx123456/dev',
        MESSAGES
      )
    ).toBe('DEV');
    expect(
      getGasUrlValidationMessage('https://example.com/exec', MESSAGES)
    ).toBe('PATTERN');
  });
});
