import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export const api = {
  getAppState: () => invoke('get_app_state'),
  saveConfig: (config) => invoke('save_config', { config }),
  listWords: ({ lang, dueOnly = false, search = '' } = {}) =>
    invoke('list_words', {
      lang: lang || null,
      dueOnly,
      search: search || null,
    }),
  addWord: (input) => invoke('add_word', { input }),
  editWord: (input) => invoke('edit_word', { input }),
  deleteWord: (id, lang) => invoke('delete_word', { id, lang: lang || null }),
  reviewWord: (id, quality, lang) =>
    invoke('review_word', { input: { id, quality, lang: lang || null } }),
  previewIntervals: (word, uiLang) =>
    invoke('preview_intervals', { word, uiLang }),
  pickBlanks: (word, wrongAttempts = 0, prevBlanks = null) =>
    invoke('pick_blanks', { word, wrongAttempts, prevBlanks }),
  checkFill: (word, blankIndices, userInputs) =>
    invoke('check_fill', { word, blankIndices, userInputs }),
  checkFullWord: (word, userInput) =>
    invoke('check_full_word', { word, userInput }),
  analyzePhonetic: (ipa) => invoke('analyze_phonetic', { ipa }),
  lookupPhonetic: (word, lang = 'English') =>
    invoke('lookup_phonetic', { word, lang }),
  speakWord: (text, lang = 'English') => invoke('speak_word', { text, lang }),
  stopSpeaking: () => invoke('stop_speaking'),
  syncWithCloud: () => invoke('sync_with_cloud'),
  testGasConnection: (gasUrl) => invoke('test_gas_connection', { gasUrl }),
  signInWithToken: (rawToken, gasUrl, profileApiUrl) =>
    invoke('sign_in_with_token', {
      rawToken,
      gasUrl: gasUrl || null,
      profileApiUrl: profileApiUrl || null,
    }),
  signInWithGoogleOAuth: (clientId, gasUrl, { redirectPort, profileApiUrl } = {}) =>
    invoke('sign_in_with_google_oauth', {
      clientId,
      gasUrl: gasUrl || null,
      redirectPort: redirectPort || null,
      profileApiUrl: profileApiUrl || null,
    }),
  completeGasSetup: (gasUrl, profileApiUrl) =>
    invoke('complete_gas_setup', {
      gasUrl,
      profileApiUrl: profileApiUrl || null,
    }),
  syncProfileToCloud: (profileApiUrl) =>
    invoke('sync_profile_to_cloud', {
      profileApiUrl: profileApiUrl || null,
    }),
  renewSessionIfNeeded: () => invoke('renew_session_if_needed'),
  signOut: (clearLocalWords = false) =>
    invoke('sign_out', { clearLocalWords }),
  backfillPos: (limit = 20) => invoke('backfill_pos', { limit }),
  revealDataFolder: () => invoke('reveal_data_folder'),
  openExternalUrl: (url) => invoke('open_external_url', { url }),
  getScannerStatus: () => invoke('get_scanner_status'),
  setScannerEnabled: (enabled) => invoke('set_scanner_enabled', { enabled }),
  requestAccessibilityPermission: () => invoke('request_accessibility_permission'),
  dismissCapturePill: (bundleId = null, word = null) =>
    invoke('dismiss_capture_pill', { bundleId, word }),
  setCapturePillBusy: (busy) => invoke('set_capture_pill_busy', { busy }),
  openQuickAddWithSelection: (word, context = '') =>
    invoke('open_quick_add_with_selection', { word, context }),
};

export function subscribeTauriEvent(eventName, handler) {
  let unlistenFn = null;
  let active = true;
  listen(eventName, (event) => {
    if (active) handler(event.payload);
  }).then((fn) => {
    if (active) {
      unlistenFn = fn;
    } else {
      fn();
    }
  });
  return () => {
    active = false;
    if (unlistenFn) unlistenFn();
  };
}
