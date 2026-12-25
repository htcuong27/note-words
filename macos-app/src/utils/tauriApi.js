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
  reviewWordsBatch: (items, lang) =>
    invoke('review_words_batch', { input: { items, lang: lang || null } }),
  previewIntervals: (word, uiLang, speed = null) =>
    invoke('preview_intervals', { word, uiLang, speed }),
  getLeeches: (lang = null) =>
    invoke('get_leeches', { lang: lang || null }),
  getStorageStats: (lang = null) =>
    invoke('get_storage_stats', { lang: lang || null }),
  getWordSynonymsBatch: (words) =>
    invoke('get_word_synonyms_batch', { words }),
  pickBlanks: (word, wrongAttempts = 0, prevBlanks = null) =>
    invoke('pick_blanks', { word, wrongAttempts, prevBlanks }),
  checkFill: (word, blankIndices, userInputs) =>
    invoke('check_fill', { word, blankIndices, userInputs }),
  checkFullWord: (word, userInput) =>
    invoke('check_full_word', { word, userInput }),
  analyzePhonetic: (ipa) => invoke('analyze_phonetic', { ipa }),
  analyzePhoneticsBatch: (ipas) => invoke('analyze_phonetics_batch', { ipas }),
  lookupPhonetic: (word, lang = 'English') =>
    invoke('lookup_phonetic', { word, lang }),
  speakWord: (text, lang = 'English', rate = null) =>
    invoke('speak_word', { text, lang, rate }),
  speakContext: (text, lang = 'English', rate = null) =>
    invoke('speak_context', { text, lang, rate }),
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
  hideWindow: (label) => invoke('hide_window', { label }),
  openMainWindow: () => invoke('open_main_window'),
  openQuickCapture: () => invoke('open_quick_capture'),
  openMiniReview: () => invoke('open_mini_review'),
  updateQuickCaptureShortcut: (shortcut) =>
    invoke('update_quick_capture_shortcut', { shortcut }),
  setLaunchAtLogin: (enabled) => invoke('set_launch_at_login', { enabled }),
  sendTestNotification: () => invoke('send_test_notification'),
  getReviewAnalytics: (lang = null, days = 90) =>
    invoke('get_review_analytics', { lang, days }),
  exportWordsData: (format, lang = null) =>
    invoke('export_words_data', { format, lang }),
  importWordsData: (format, content, lang = null) =>
    invoke('import_words_data', { format, content, lang }),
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
