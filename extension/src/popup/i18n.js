export const POPUP_I18N = {
  vi: {
    subtitle: 'Sổ từ vựng thông minh',
    wordsHeading: 'Từ cần học',
    dueCountAria: (n) => `${n} từ đang cần học`,
    showMeaning: 'Hiện nghĩa',
    hideMeaning: 'Ẩn nghĩa',
    refreshAria: 'Làm mới danh sách từ cần học',
    openSettingsAria: 'Mở cài đặt liên kết',
    backToWords: 'Quay lại từ cần học',
    langGroupAria: 'Chọn ngôn ngữ giao diện',
    unconfiguredTitle: 'Kết nối sổ từ vựng Google Sheets',
    unconfiguredDesc:
      'Dán đường dẫn Web App từ Apps Script bên dưới để đồng bộ và xem các từ cần học hôm nay.',
    goToSettings: 'Mở Cài đặt liên kết',
    loadingWords: 'Đang tải danh sách từ cần học…',
    retry: 'Thử lại',
    allCaughtUpTitle: 'Tuyệt vời! Đã học hết từ hôm nay',
    allCaughtUpDesc:
      'Hiện không còn từ nào đến hạn ôn tập. Hãy bôi đen từ mới khi đọc web để lưu thêm.',
    newBadge: 'Mới',
    repBadge: (r) => `Lần ${r}`,
    tapToReveal: 'Chạm để xem nghĩa',
    noMeaning: 'Chưa có nghĩa',
    openWebApp: 'Mở Web App ôn tập',
    openWebAppWithCount: (n) => `Ôn tập ngay (${n} từ)`,
    settingsTitle: 'Cài đặt kết nối',
    statusReady: 'Đã kết nối',
    statusMissing: 'Chưa cấu hình',
    gasLabel: 'Đường dẫn kết nối sổ từ (Web App URL)',
    gasHint: 'Định dạng: https://script.google.com/macros/s/.../exec',
    gasError: 'Vui lòng nhập URL hợp lệ bắt đầu bằng https://',
    gasRequired: 'Vui lòng nhập đường dẫn kết nối sổ từ.',
    gasUrlSheetsHint:
      'Đây là đường dẫn trang Google Sheets. Hãy dán URL Web App (script.google.com/macros/s/.../exec) từ Apps Script.',
    gasUrlDevHint:
      'Đường dẫn đang kết thúc bằng /dev. Hãy dùng URL sản phẩm kết thúc bằng /exec.',
    gasUrlPatternHint:
      'Đường dẫn cần có dạng https://script.google.com/macros/s/.../exec',
    signInFailed: 'Đăng nhập Google thất bại. Vui lòng thử lại.',
    setupGuideToggle: 'Hướng dẫn lấy đường dẫn (3 bước)',
    setupGuideSteps: [
      'Mở Google Sheets sổ từ của bạn → Tiện ích mở rộng → Apps Script.',
      'Nhấn Triển khai (Deploy) → Triển khai mới → chọn Ứng dụng web.',
      'Sao chép URL kết thúc bằng /exec và dán vào ô trên.',
    ],
    uiLangLabel: 'Ngôn ngữ hiển thị',
    saveBtn: 'Lưu cài đặt',
    savedSuccess: 'Đã lưu cài đặt thành công!',
    loadSettingsErr: (m) => `Không thể đọc cài đặt: ${m}`,
    saveSettingsErr: (m) => `Lỗi lưu cài đặt: ${m}`,
    fetchErr: (m) => `Không thể tải từ cần học: ${m}`,
    fetch404Hint:
      'HTTP 404 — Kiểm tra lại Link Google Apps Script trong Cài đặt (phải có dạng https://script.google.com/macros/s/.../exec và bản deploy vẫn đang hoạt động).',
    pronounceAria: (w) => `Phát âm từ ${w}`,
    stressBadge: (n) => `Trọng âm ${n}`,
    cachedJustNow: 'Vừa cập nhật',
    cachedMinutesAgo: (m) => `Cập nhật ${m} phút trước`,
    stepSignIn: 'Đăng nhập',
    stepGasUrl: 'Kết nối sổ từ',
    continueBtn: 'Kết nối & Bắt đầu học',
    accountLabel: 'Tài khoản Google',
    signInGoogle: 'Đăng nhập bằng Google',
    signingIn: 'Đang đăng nhập…',
    signOut: 'Đăng xuất',
    signInRequiredTitle: 'Đăng nhập để mở sổ từ của bạn',
    signInRequiredDesc:
      'Đăng nhập tài khoản Google trước, sau đó dán đường dẫn Web App sổ từ để đồng bộ.',
  },
  en: {
    subtitle: 'Personal Vocabulary Studio',
    wordsHeading: 'Words to Learn',
    dueCountAria: (n) => `${n} words due for review`,
    showMeaning: 'Show meaning',
    hideMeaning: 'Hide meaning',
    refreshAria: 'Refresh due words list',
    openSettingsAria: 'Open link settings',
    backToWords: 'Back to words',
    langGroupAria: 'Select interface language',
    unconfiguredTitle: 'Connect your Google Sheets notebook',
    unconfiguredDesc:
      'Paste your deployed Apps Script Web App URL below to sync and view words due today.',
    goToSettings: 'Open Link Settings',
    loadingWords: 'Loading words to learn…',
    retry: 'Retry',
    allCaughtUpTitle: 'All caught up for today!',
    allCaughtUpDesc:
      'No words are currently due for review. Highlight new words while browsing to save them.',
    newBadge: 'New',
    repBadge: (r) => `Rep ${r}`,
    tapToReveal: 'Tap to reveal meaning',
    noMeaning: 'No meaning yet',
    openWebApp: 'Open Review Web App',
    openWebAppWithCount: (n) => `Start Review (${n} due)`,
    settingsTitle: 'Connection Settings',
    statusReady: 'Connected',
    statusMissing: 'Not set',
    gasLabel: 'Vocabulary Sheet Web App URL',
    gasHint: 'Format: https://script.google.com/macros/s/.../exec',
    gasError: 'Please enter a valid URL starting with https://',
    gasRequired: 'Please enter your Web App URL.',
    gasUrlSheetsHint:
      'That looks like a Google Sheets URL. Please paste your deployed Apps Script Web App URL (script.google.com/macros/s/.../exec).',
    gasUrlDevHint:
      'This URL ends with /dev (test deployment). Please use the URL ending with /exec.',
    gasUrlPatternHint:
      'URL should match https://script.google.com/macros/s/.../exec',
    signInFailed: 'Google Sign-In failed. Please try again.',
    setupGuideToggle: 'How to get your Web App URL (3 steps)',
    setupGuideSteps: [
      'Open your NoteWords Google Sheet → Extensions → Apps Script.',
      'Click Deploy → New deployment → select Web app.',
      'Copy the URL ending in /exec and paste it above.',
    ],
    uiLangLabel: 'Display Language',
    saveBtn: 'Save Settings',
    savedSuccess: 'Settings saved successfully!',
    loadSettingsErr: (m) => `Could not load settings: ${m}`,
    saveSettingsErr: (m) => `Failed to save settings: ${m}`,
    fetchErr: (m) => `Could not load due words: ${m}`,
    fetch404Hint:
      'HTTP 404 — Check your Google Apps Script URL in Settings (must look like https://script.google.com/macros/s/.../exec and be an active deployment).',
    pronounceAria: (w) => `Pronounce ${w}`,
    stressBadge: (n) => `Stress ${n}`,
    cachedJustNow: 'Updated just now',
    cachedMinutesAgo: (m) => `Updated ${m}m ago`,
    stepSignIn: 'Sign In',
    stepGasUrl: 'Connect Sheet',
    continueBtn: 'Connect & Start Studying',
    accountLabel: 'Google Account',
    signInGoogle: 'Sign in with Google',
    signingIn: 'Signing in…',
    signOut: 'Sign out',
    signInRequiredTitle: 'Sign in to open your notebook',
    signInRequiredDesc:
      'Sign in with Google first, then connect your vocabulary sheet URL to start syncing.',
  },
};

export function getPopupTranslations(uiLang = 'vi') {
  return POPUP_I18N[uiLang] || POPUP_I18N.vi;
}

export function formatCacheTime(updatedAt, copy) {
  if (!updatedAt) return '';
  const diffMin = Math.floor((Date.now() - Number(updatedAt)) / 60000);
  if (diffMin < 1) return copy.cachedJustNow;
  return copy.cachedMinutesAgo(diffMin);
}
