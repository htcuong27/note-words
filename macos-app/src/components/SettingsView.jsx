import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Bell,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  Cloud,
  Copy,
  Database,
  FolderOpen,
  Keyboard,
  Loader2,
  LogOut,
  Power,
  RefreshCw,
  RotateCcw,
  ScanText,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import GoogleSignInButton from './GoogleSignInButton';
import { api } from '../utils/tauriApi';
import { getT } from '../utils/i18n';
import { getGasUrlValidationMessage } from '../utils/gasUrl';

const DEFAULT_SHORTCUT = 'CmdOrCtrl+Shift+N';

function formatShortcutDisplay(raw) {
  if (!raw) return '⌘⇧N';
  return String(raw)
    .split('+')
    .map((part) => {
      const p = part.trim();
      const lower = p.toLowerCase();
      if (lower === 'cmdorctrl' || lower === 'super' || lower === 'command' || lower === 'cmd') return '⌘';
      if (lower === 'shift') return '⇧';
      if (lower === 'alt' || lower === 'option') return '⌥';
      if (lower === 'control' || lower === 'ctrl') return '⌃';
      if (lower === 'space') return 'Space';
      return p.length === 1 ? p.toUpperCase() : p;
    })
    .join('');
}

function eventToTauriShortcut(e) {
  const mods = [];
  if (e.metaKey) mods.push('CmdOrCtrl');
  if (e.ctrlKey) mods.push('Control');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');

  const ignoreKeys = new Set(['Meta', 'Control', 'Alt', 'Shift', 'CapsLock', 'Tab', 'Escape']);
  if (ignoreKeys.has(e.key)) return null;

  let keyPart = '';
  if (e.code === 'Space') {
    keyPart = 'Space';
  } else if (/^Key[A-Z]$/.test(e.code)) {
    keyPart = e.code.slice(3);
  } else if (/^Digit[0-9]$/.test(e.code)) {
    keyPart = e.code.slice(5);
  } else if (/^F([1-9]|1[0-2])$/.test(e.code)) {
    keyPart = e.code;
  } else {
    return null;
  }

  return { mods, shortcut: [...mods, keyPart].join('+') };
}

function InlineErrorBanner({ message, onDismiss, dismissAria }) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="mt-3 flex items-start justify-between gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900"
    >
      <div className="flex min-w-0 items-start gap-2">
        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-700" aria-hidden="true" />
        <p className="nw-selectable min-w-0 break-words leading-relaxed">{message}</p>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label={dismissAria}
          className="inline-flex min-h-7 min-w-7 shrink-0 cursor-pointer items-center justify-center rounded-md p-1.5 text-rose-700 hover:bg-rose-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export default function SettingsView({
  appState,
  uiLang,
  syncing,
  onStateUpdated,
  onSyncNow,
  onSignOut,
  onSwitchToOffline,
  onToast,
}) {
  const t = getT(uiLang).settings;
  const authT = getT(uiLang).auth;
  const scannerT = getT(uiLang).scanner;
  const autoT = getT(uiLang).automation;
  const reviewT = getT(uiLang).review;
  const toasts = getT(uiLang).toasts;

  const config = appState?.config || {};
  const auth = appState?.authSession || null;
  const stats = appState?.stats || {};
  const pendingOps = Number(stats.pendingOps || 0);
  const envClientId = String(import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim();

  const savedGasUrl = String(config.gasUrl || '').trim();
  const savedLang = String(config.lang || 'English').trim() || 'English';

  const [gasUrl, setGasUrl] = useState(config.gasUrl || '');
  const [gasUrlError, setGasUrlError] = useState('');
  const [lang, setLang] = useState(config.lang || 'English');
  const [googleClientId, setGoogleClientId] = useState(
    config.googleClientId || envClientId
  );
  const [rawToken, setRawToken] = useState('');

  const [prefSaving, setPrefSaving] = useState(false);
  const [prefError, setPrefError] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [oauthLoading, setOauthLoading] = useState(false);
  const [tokenLoading, setTokenLoading] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);

  const [cloudError, setCloudError] = useState('');
  const [authError, setAuthError] = useState('');
  const [scannerError, setScannerError] = useState('');
  const [scannerNotice, setScannerNotice] = useState('');

  const [scannerStatus, setScannerStatus] = useState(null);
  const [scannerLoading, setScannerLoading] = useState(true);
  const [scannerRechecking, setScannerRechecking] = useState(false);
  const [scannerUpdating, setScannerUpdating] = useState(false);
  const [copiedRedirect, setCopiedRedirect] = useState(false);
  const [recordingShortcut, setRecordingShortcut] = useState(false);
  const [shortcutUpdating, setShortcutUpdating] = useState(false);
  const [automationError, setAutomationError] = useState('');
  const [launchUpdating, setLaunchUpdating] = useState(false);
  const [reminderUpdating, setReminderUpdating] = useState(false);
  const [testingNotif, setTestingNotif] = useState(false);

  const gasUrlInputRef = useRef(null);
  const copyTimerRef = useRef(null);
  const prevConfigRef = useRef({
    gasUrl: config.gasUrl || '',
    lang: config.lang || 'English',
    googleClientId: config.googleClientId || '',
  });

  const redirectUri = `http://127.0.0.1:${Number(import.meta.env.VITE_GOOGLE_REDIRECT_PORT) || 43821}/callback`;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopyRedirectUri = async () => {
    try {
      await navigator.clipboard.writeText(redirectUri);
      setCopiedRedirect(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedRedirect(false), 2000);
    } catch (err) {
      onToast?.(String(err), 'error');
    }
  };

  const savedClientId = String(config.googleClientId || envClientId).trim();
  const isCloudDirty =
    gasUrl.trim() !== savedGasUrl ||
    (lang.trim() || 'English') !== savedLang ||
    googleClientId.trim() !== savedClientId;
  const cloudBusy = saving || testing || syncing || disconnecting;

  // Connection status badge for unified Sync & Backend card
  const isD1Backend = (config.syncBackend || 'gas') === 'd1';
  const connectionStatus = auth
    ? savedGasUrl || isD1Backend
      ? {
          label: t.statusConnected,
          tone: 'border-emerald-200 bg-emerald-50 text-emerald-900',
          dot: 'bg-emerald-600',
        }
      : {
          label: t.statusNeedsUrl,
          tone: 'border-amber-200 bg-amber-50 text-amber-950',
          dot: 'bg-amber-500',
        }
    : {
        label: t.statusLocalOnly,
        tone: 'border-stone-200 bg-stone-100 text-stone-700',
        dot: 'bg-stone-400',
      };

  // Sync only fields whose external saved value actually changed, so toggling VI/EN
  // or spellingMode never wipes unsaved GAS URL / Sheet Tab drafts.
  useEffect(() => {
    const nextGas = config.gasUrl || '';
    const nextLang = config.lang || 'English';
    const nextClientId = config.googleClientId || '';

    if (prevConfigRef.current.gasUrl !== nextGas) {
      setGasUrl(nextGas);
      prevConfigRef.current.gasUrl = nextGas;
    }
    if (prevConfigRef.current.lang !== nextLang) {
      setLang(nextLang);
      prevConfigRef.current.lang = nextLang;
    }
    if (prevConfigRef.current.googleClientId !== nextClientId) {
      if (nextClientId) {
        setGoogleClientId(nextClientId);
      }
      prevConfigRef.current.googleClientId = nextClientId;
    }
  }, [config.gasUrl, config.lang, config.googleClientId]);

  const loadScannerStatus = useCallback(
    async ({ manual = false } = {}) => {
      if (manual) {
        setScannerRechecking(true);
        setScannerError('');
        setScannerNotice('');
      }
      try {
        const status = await api.getScannerStatus();
        setScannerStatus(status);
        if (manual) {
          if (status?.accessibilityGranted) {
            setScannerNotice('');
            onToast?.(scannerT.permissionGranted);
          } else {
            setScannerNotice(scannerT.permissionStillMissing);
          }
        }
      } catch (err) {
        if (manual) {
          setScannerError(String(err));
        }
      } finally {
        setScannerLoading(false);
        if (manual) {
          setScannerRechecking(false);
        }
      }
    },
    [onToast, scannerT.permissionGranted, scannerT.permissionStillMissing]
  );

  useEffect(() => {
    loadScannerStatus({ manual: false });
  }, [loadScannerStatus]);

  // Auto-recheck Accessibility permission when returning from macOS System Settings
  useEffect(() => {
    const onFocus = () => {
      loadScannerStatus({ manual: false });
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [loadScannerStatus]);

  const handleAutoSavePreference = async (patch) => {
    setPrefSaving(true);
    setPrefError('');
    try {
      const next = await api.saveConfig({
        ...config,
        ...patch,
      });
      onStateUpdated(next);
      if (patch.uiLang && next?.stats?.isCloudConnected) {
        api.syncProfileToCloud(import.meta.env.VITE_PROFILE_API_URL || '').catch(() => {});
      }
      onToast?.(t.preferenceSavedToast);
    } catch (err) {
      setPrefError(String(err));
    } finally {
      setPrefSaving(false);
    }
  };

  const handleToggleScanner = async () => {
    const nextEnabled = !(scannerStatus?.enabled ?? config.scannerEnabled ?? true);
    setScannerUpdating(true);
    setScannerError('');
    try {
      const updated = await api.setScannerEnabled(nextEnabled);
      setScannerStatus(updated);
      const nextState = await api.getAppState();
      onStateUpdated(nextState);
    } catch (err) {
      setScannerError(String(err));
    } finally {
      setScannerUpdating(false);
    }
  };

  const handleRequestAccessibility = async () => {
    setScannerError('');
    setScannerNotice('');
    try {
      await api.requestAccessibilityPermission();
    } catch (err) {
      setScannerError(String(err));
    }
  };

  const applyShortcutChange = useCallback(
    async (shortcutStr) => {
      setShortcutUpdating(true);
      setAutomationError('');
      try {
        const next = await api.updateQuickCaptureShortcut(shortcutStr);
        onStateUpdated(next);
        onToast?.(autoT.shortcutSavedToast(formatShortcutDisplay(shortcutStr)));
      } catch (err) {
        setAutomationError(String(err));
      } finally {
        setShortcutUpdating(false);
        setRecordingShortcut(false);
      }
    },
    [autoT, onStateUpdated, onToast]
  );

  useEffect(() => {
    if (!recordingShortcut) return;
    const onKeyDown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setRecordingShortcut(false);
        return;
      }
      const parsed = eventToTauriShortcut(e);
      if (!parsed) return;
      if (parsed.mods.length === 0) {
        setAutomationError(autoT.shortcutNeedsModifier);
        return;
      }
      applyShortcutChange(parsed.shortcut);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [applyShortcutChange, autoT.shortcutNeedsModifier, recordingShortcut]);

  const handleToggleLaunchAtLogin = async () => {
    const nextEnabled = !Boolean(config.launchAtLogin);
    setLaunchUpdating(true);
    setAutomationError('');
    try {
      const next = await api.setLaunchAtLogin(nextEnabled);
      onStateUpdated(next);
      onToast?.(nextEnabled ? autoT.launchAtLoginOnToast : autoT.launchAtLoginOffToast);
    } catch (err) {
      setAutomationError(String(err));
    } finally {
      setLaunchUpdating(false);
    }
  };

  const handleUpdateReminder = async (patch) => {
    setReminderUpdating(true);
    setAutomationError('');
    try {
      const next = await api.saveConfig({
        ...config,
        ...patch,
      });
      onStateUpdated(next);
      onToast?.(t.preferenceSavedToast);
    } catch (err) {
      setAutomationError(String(err));
    } finally {
      setReminderUpdating(false);
    }
  };

  const handleTestNotification = async () => {
    setTestingNotif(true);
    setAutomationError('');
    try {
      await api.sendTestNotification();
      onToast?.(autoT.testNotificationSent);
    } catch (err) {
      setAutomationError(String(err));
    } finally {
      setTestingNotif(false);
    }
  };

  const validateGasInput = useCallback(
    (raw, { required = false } = {}) => {
      const trimmed = String(raw || '').trim();
      if (!trimmed) {
        return required ? t.gasUrlErr : '';
      }
      return getGasUrlValidationMessage(trimmed, t);
    },
    [t]
  );

  const persistCloudDraft = useCallback(
    async ({ allowDisconnect = false } = {}) => {
      const trimmedGas = gasUrl.trim();
      const normalizedLang = lang.trim() || 'English';

      const validationMsg = validateGasInput(trimmedGas, { required: false });
      if (validationMsg) {
        setGasUrlError(validationMsg);
        gasUrlInputRef.current?.focus();
        return { ok: false, reason: 'invalid' };
      }

      if (!trimmedGas && auth && savedGasUrl && !isD1Backend && !allowDisconnect) {
        setConfirmDisconnect(true);
        return { ok: false, reason: 'confirm-disconnect' };
      }

      setGasUrlError('');
      setCloudError('');
      setConfirmDisconnect(false);
      setSaving(true);
      try {
        if (!trimmedGas && auth && !isD1Backend) {
          onSwitchToOffline?.();
        }
        const next = await api.saveConfig({
          ...config,
          gasUrl: trimmedGas,
          lang: normalizedLang,
          googleClientId: googleClientId.trim(),
        });
        prevConfigRef.current.gasUrl = trimmedGas;
        prevConfigRef.current.lang = normalizedLang;
        prevConfigRef.current.googleClientId = googleClientId.trim();
        onStateUpdated(next);
        if (trimmedGas && auth) {
          api.syncProfileToCloud(import.meta.env.VITE_PROFILE_API_URL || '').catch(() => {});
        }
        return { ok: true, state: next };
      } catch (err) {
        setCloudError(String(err));
        return { ok: false, reason: 'error' };
      } finally {
        setSaving(false);
      }
    },
    [auth, config, gasUrl, googleClientId, isD1Backend, lang, onStateUpdated, onSwitchToOffline, savedGasUrl, validateGasInput]
  );

  const handleSave = useCallback(
    async (e) => {
      e?.preventDefault();
      if (cloudBusy) return;
      const result = await persistCloudDraft({ allowDisconnect: false });
      if (result.ok) {
        onToast?.(t.savedToast);
      }
    },
    [cloudBusy, onToast, persistCloudDraft, t.savedToast]
  );

  const handleConfirmDisconnect = async () => {
    if (cloudBusy) return;
    setDisconnecting(true);
    try {
      const result = await persistCloudDraft({ allowDisconnect: true });
      if (result.ok) {
        onToast?.(t.disconnectedToast);
      }
    } finally {
      setDisconnecting(false);
    }
  };

  const handleDiscardCloudDraft = () => {
    setGasUrl(config.gasUrl || '');
    setLang(config.lang || 'English');
    setGoogleClientId(config.googleClientId || envClientId);
    setGasUrlError('');
    setCloudError('');
    setConfirmDisconnect(false);
  };

  // Cmd+S saves dirty Cloud/Sheet configuration
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.metaKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (isCloudDirty && !cloudBusy) {
          handleSave();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cloudBusy, handleSave, isCloudDirty]);

  const handleTestConnection = async () => {
    if (cloudBusy) return;
    const trimmedGas = gasUrl.trim();
    const validationMsg = validateGasInput(trimmedGas, { required: true });
    if (validationMsg) {
      setGasUrlError(validationMsg);
      gasUrlInputRef.current?.focus();
      return;
    }

    setGasUrlError('');
    setCloudError('');
    setConfirmDisconnect(false);
    setTesting(true);
    try {
      const normalizedLang = lang.trim() || 'English';
      await api.saveConfig({
        ...config,
        gasUrl: trimmedGas,
        lang: normalizedLang,
        googleClientId: googleClientId.trim(),
      });
      prevConfigRef.current.gasUrl = trimmedGas;
      prevConfigRef.current.lang = normalizedLang;
      const sess = await api.testGasConnection(trimmedGas);
      const next = await api.getAppState();
      onStateUpdated(next);
      onToast?.(toasts.testOk(sess?.email));
    } catch (err) {
      setCloudError(String(err));
    } finally {
      setTesting(false);
    }
  };

  const handleSyncClick = async () => {
    if (cloudBusy) return;
    setCloudError('');
    if (isCloudDirty) {
      const saved = await persistCloudDraft({ allowDisconnect: false });
      if (!saved.ok) return;
    }
    await onSyncNow?.();
  };

  const handleGoogleOAuth = async () => {
    if (oauthLoading || tokenLoading) return;
    setOauthLoading(true);
    setAuthError('');
    try {
      const redirectPort = Number(import.meta.env.VITE_GOOGLE_REDIRECT_PORT) || undefined;
      const profileApiUrl = import.meta.env.VITE_PROFILE_API_URL || undefined;
      const next = await api.signInWithGoogleOAuth(
        googleClientId.trim(),
        gasUrl.trim(),
        { redirectPort, profileApiUrl }
      );
      onStateUpdated(next);
      onToast?.(toasts.signedInOk(next?.authSession?.email));
      if (next?.stats?.isCloudConnected) {
        onSyncNow?.();
      }
    } catch (err) {
      setAuthError(String(err));
    } finally {
      setOauthLoading(false);
    }
  };

  const handleTokenSignIn = async (e) => {
    e?.preventDefault();
    if (!rawToken.trim() || tokenLoading || oauthLoading) return;
    setTokenLoading(true);
    setAuthError('');
    try {
      const sess = await api.signInWithToken(
        rawToken.trim(),
        gasUrl.trim(),
        import.meta.env.VITE_PROFILE_API_URL || undefined
      );
      setRawToken('');
      const next = await api.getAppState();
      onStateUpdated(next);
      onToast?.(toasts.signedInOk(sess?.email));
      if (next?.stats?.isCloudConnected) {
        onSyncNow?.();
      }
    } catch (err) {
      setAuthError(String(err));
    } finally {
      setTokenLoading(false);
    }
  };

  const executeSignOut = async ({ syncFirst = false } = {}) => {
    if (signingOut) return;
    setSigningOut(true);
    setAuthError('');
    try {
      if (syncFirst && onSyncNow) {
        const synced = await onSyncNow();
        if (synced === false) {
          setSigningOut(false);
          return;
        }
      }
      if (onSignOut) {
        await onSignOut();
      } else {
        const next = await api.signOut(false);
        onStateUpdated(next);
      }
      setConfirmSignOut(false);
    } catch (err) {
      setAuthError(String(err));
    } finally {
      setSigningOut(false);
    }
  };

  const lastSyncedLabel = config.lastSyncedAt
    ? new Date(config.lastSyncedAt * 1000).toLocaleString(
        uiLang === 'en' ? 'en-US' : 'vi-VN'
      )
    : t.neverSynced;

  const focusBtnClass =
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700';
  const inputClass =
    'w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs font-medium text-stone-900 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none';

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 pb-10">
      <header>
        <h1 className="nw-headword text-2xl font-bold text-stone-900">{t.title}</h1>
        <p className="mt-1 text-sm text-stone-600">{t.subtitle}</p>
      </header>

      {/* TIER 1: Primary Configuration Cards */}
      <div className="flex flex-col gap-4">
        {/* 1. Sync & Backend */}
        <section className="rounded-2xl border border-stone-200 bg-white p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Cloud className="h-4 w-4 text-blue-700" aria-hidden="true" />
                <h2 className="text-sm font-bold text-stone-900">{t.cloudTitle}</h2>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-stone-600">{t.cloudDesc}</p>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {isCloudDirty && (
                <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900">
                  {t.unsavedBadge}
                </span>
              )}
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${connectionStatus.tone}`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${connectionStatus.dot}`}
                  aria-hidden="true"
                />
                <span>{connectionStatus.label}</span>
              </span>
            </div>
          </div>

          {/* Sub-section A: Google Account */}
          <div className="mt-4">
            <h3 className="text-xs font-semibold text-stone-700">{t.accountSubLabel}</h3>

            <InlineErrorBanner
              message={authError}
              onDismiss={() => setAuthError('')}
              dismissAria={t.dismissErrorAria}
            />

            {auth ? (
              <div className="mt-2 space-y-3">
                <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5">
                  <div className="flex min-w-0 items-center gap-3">
                    {auth.picture ? (
                      <img
                        src={auth.picture}
                        alt=""
                        referrerPolicy="no-referrer"
                        className="h-8 w-8 shrink-0 rounded-full object-cover ring-1 ring-emerald-200"
                      />
                    ) : (
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-blue-700 text-xs font-bold text-white uppercase">
                        {(auth.email || auth.name || 'G').charAt(0)}
                      </span>
                    )}
                    <div className="min-w-0">
                      <p className="text-[11px] font-medium text-emerald-800">{t.signedInAs}</p>
                      <p className="nw-selectable truncate text-xs font-bold text-stone-900">
                        {auth.email || auth.name || 'Google Account'}
                      </p>
                    </div>
                  </div>
                  {!confirmSignOut && (
                    <button
                      type="button"
                      disabled={signingOut}
                      onClick={() => {
                        setAuthError('');
                        setConfirmSignOut(true);
                      }}
                      className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50 ${focusBtnClass}`}
                    >
                      <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t.signOut}</span>
                    </button>
                  )}
                </div>

                {confirmSignOut && (
                  <div
                    role="alert"
                    className="rounded-xl border border-amber-200 bg-amber-50/90 p-3.5 text-xs text-amber-950"
                  >
                    <p className="font-bold">{t.signOutConfirmTitle}</p>
                    <p className="mt-1 leading-relaxed text-amber-900">{t.signOutConfirmSafe}</p>
                    {pendingOps > 0 && (
                      <p className="mt-1.5 font-semibold text-amber-950">
                        {t.signOutPendingWarn(pendingOps)}
                      </p>
                    )}
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      {pendingOps > 0 && savedGasUrl && (
                        <button
                          type="button"
                          disabled={signingOut || syncing}
                          aria-busy={signingOut || syncing}
                          onClick={() => executeSignOut({ syncFirst: true })}
                          className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60 ${focusBtnClass}`}
                        >
                          {(signingOut || syncing) && (
                            <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
                          )}
                          <span>{t.syncAndSignOutBtn}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={signingOut}
                        aria-busy={signingOut}
                        onClick={() => executeSignOut({ syncFirst: false })}
                        className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-60 ${focusBtnClass}`}
                      >
                        {signingOut && (
                          <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
                        )}
                        <span>{signingOut ? t.signingOut : t.confirmSignOutBtn}</span>
                      </button>
                      <button
                        type="button"
                        disabled={signingOut}
                        onClick={() => setConfirmSignOut(false)}
                        className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 disabled:opacity-60 ${focusBtnClass}`}
                      >
                        <span>{t.cancelBtn}</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="mt-2 space-y-3">
                <div className="flex flex-wrap items-center gap-3">
                  <GoogleSignInButton
                    uiLang={uiLang}
                    loading={oauthLoading}
                    disabled={!googleClientId.trim() || tokenLoading}
                    onClick={handleGoogleOAuth}
                  />
                </div>

                {!googleClientId.trim() && (
                  <p
                    role="status"
                    className="rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs leading-relaxed text-amber-950"
                  >
                    {authT.missingEnvClientId}
                  </p>
                )}

                <details
                  open={!googleClientId.trim()}
                  className="group rounded-xl border border-stone-200 bg-[var(--nw-bg)] px-3.5 py-2.5"
                >
                  <summary
                    className={`flex cursor-pointer list-none items-center justify-between gap-2 rounded-md text-xs font-semibold text-stone-700 ${focusBtnClass}`}
                  >
                    <span>{t.advancedAuthToggle}</span>
                    <ChevronDown
                      className="h-4 w-4 shrink-0 text-stone-500 transition-transform group-open:rotate-180"
                      aria-hidden="true"
                    />
                  </summary>

                  <div className="mt-3 space-y-3">
                    <div>
                      <label
                        htmlFor="settings-oauth-client-id"
                        className="mb-1 block text-xs font-semibold text-stone-700"
                      >
                        {envClientId ? t.oauthClientIdOptionalLabel : t.oauthClientIdLabel}
                      </label>
                      <input
                        id="settings-oauth-client-id"
                        type="text"
                        value={googleClientId}
                        onChange={(e) => setGoogleClientId(e.target.value)}
                        placeholder={t.oauthClientIdPlaceholder}
                        className="nw-selectable w-full rounded-xl border border-stone-300 bg-white px-3 py-2 font-mono text-xs text-stone-900 placeholder:text-stone-500 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none"
                      />
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-stone-600">
                        <span>{t.redirectUriHint}</span>
                        <code className="nw-selectable rounded bg-stone-200/70 px-1.5 py-0.5 font-mono text-[11px] text-stone-800">
                          {redirectUri}
                        </code>
                        <button
                          type="button"
                          onClick={handleCopyRedirectUri}
                          aria-label={t.copyRedirectAria}
                          className={`inline-flex min-h-7 cursor-pointer items-center gap-1 rounded-md border border-stone-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-stone-700 hover:bg-stone-50 ${focusBtnClass}`}
                        >
                          {copiedRedirect ? (
                            <Check className="h-3 w-3 text-emerald-700" aria-hidden="true" />
                          ) : (
                            <Copy className="h-3 w-3" aria-hidden="true" />
                          )}
                          <span>{copiedRedirect ? t.copiedBtn : t.copyBtn}</span>
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center gap-3 text-[11px] font-medium text-stone-600">
                      <div className="h-px flex-1 bg-stone-200" />
                      <span>{t.orTokenDivider}</span>
                      <div className="h-px flex-1 bg-stone-200" />
                    </div>

                    <form onSubmit={handleTokenSignIn} className="flex flex-wrap items-center gap-2">
                      <label htmlFor="settings-raw-token" className="sr-only">
                        {t.orTokenDivider}
                      </label>
                      <input
                        id="settings-raw-token"
                        type="password"
                        value={rawToken}
                        onChange={(e) => setRawToken(e.target.value)}
                        placeholder={t.tokenPlaceholder}
                        className="nw-selectable min-w-[220px] flex-1 rounded-xl border border-stone-300 bg-white px-3 py-2 font-mono text-xs text-stone-900 placeholder:text-stone-500 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={tokenLoading || oauthLoading || !rawToken.trim()}
                        aria-busy={tokenLoading}
                        className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-4 py-2 text-xs font-semibold text-stone-800 hover:bg-stone-50 disabled:cursor-not-allowed disabled:opacity-50 ${focusBtnClass}`}
                      >
                        {tokenLoading && (
                          <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
                        )}
                        <span>{tokenLoading ? t.connectingTokenBtn : t.connectTokenBtn}</span>
                      </button>
                    </form>
                  </div>
                </details>
              </div>
            )}
          </div>

          {/* Sub-section B: Google Sheets Notebook Form */}
          <form
            noValidate
            onSubmit={handleSave}
            className="mt-5 border-t border-stone-100 pt-4"
          >
            <h3 className="text-xs font-semibold text-stone-700">{t.sheetSubLabel}</h3>

            <div className="mt-3">
              <label
                htmlFor="settings-sync-backend"
                className="mb-1 block text-xs font-semibold text-stone-700"
              >
                {t.syncBackendLabel}
              </label>
              <select
                id="settings-sync-backend"
                value={config.syncBackend || 'gas'}
                disabled={prefSaving}
                onChange={(e) => handleAutoSavePreference({ syncBackend: e.target.value })}
                className="nw-select"
              >
                <option value="gas">{t.syncBackendGas}</option>
                <option value="d1">{t.syncBackendD1}</option>
              </select>
              <p className="mt-1 text-[11px] text-stone-500">{t.syncBackendHint}</p>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="min-w-0 sm:col-span-2">
                <label
                  htmlFor="settings-gas-url"
                  className="mb-1 block text-xs font-semibold text-stone-700"
                >
                  {t.gasUrlLabel}
                </label>
                <input
                  ref={gasUrlInputRef}
                  id="settings-gas-url"
                  type="url"
                  value={gasUrl}
                  aria-invalid={gasUrlError ? 'true' : 'false'}
                  aria-describedby={
                    gasUrlError ? 'settings-gas-url-error' : 'settings-gas-url-hint'
                  }
                  onChange={(e) => {
                    setGasUrl(e.target.value);
                    if (gasUrlError) setGasUrlError('');
                    if (confirmDisconnect) setConfirmDisconnect(false);
                  }}
                  placeholder={t.gasUrlPlaceholder}
                  className="nw-selectable w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2 font-mono text-xs text-stone-900 placeholder:text-stone-500 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none"
                />
                {gasUrlError ? (
                  <p
                    id="settings-gas-url-error"
                    role="alert"
                    className="mt-1.5 text-xs font-medium text-rose-700"
                  >
                    {gasUrlError}
                  </p>
                ) : (
                  <p id="settings-gas-url-hint" className="mt-1.5 text-[11px] text-stone-600">
                    {isD1Backend ? (
                      t.gasUrlOptionalHint
                    ) : (
                      <>
                        {t.formatPrefix}{' '}
                        <code className="font-mono text-[11px] text-stone-700">
                          script.google.com/macros/s/…/exec
                        </code>
                      </>
                    )}
                  </p>
                )}
              </div>

              <div className="min-w-0">
                <label
                  htmlFor="settings-sheet-lang"
                  className="mb-1 block text-xs font-semibold text-stone-700"
                >
                  {t.sheetLangLabel}
                </label>
                <input
                  id="settings-sheet-lang"
                  type="text"
                  maxLength={60}
                  placeholder="English"
                  value={lang}
                  aria-describedby="settings-sheet-lang-hint"
                  onChange={(e) => setLang(e.target.value)}
                  className={`nw-selectable ${inputClass} placeholder:text-stone-500`}
                />
                <p id="settings-sheet-lang-hint" className="mt-1.5 text-[11px] text-stone-600">
                  {t.sheetLangHint}
                </p>
              </div>
            </div>

            {/* Collapsible 3-step GAS setup guide */}
            <details className="group mt-3 rounded-xl border border-stone-200/80 bg-[var(--nw-bg)] px-3.5 py-2">
              <summary
                className={`flex cursor-pointer list-none items-center justify-between gap-2 rounded-md text-xs font-semibold text-stone-700 ${focusBtnClass}`}
              >
                <span>{authT.setupGuideToggle}</span>
                <ChevronDown
                  className="h-4 w-4 shrink-0 text-stone-500 transition-transform group-open:rotate-180"
                  aria-hidden="true"
                />
              </summary>
              <ol className="mt-2 list-decimal space-y-1 pl-4 text-xs leading-relaxed text-stone-600">
                {authT.setupGuideSteps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            </details>

            {confirmDisconnect && (
              <div
                role="alert"
                className="mt-3 rounded-xl border border-amber-200 bg-amber-50/90 p-3.5 text-xs text-amber-950"
              >
                <p className="font-bold">{t.disconnectConfirmTitle}</p>
                <p className="mt-1 leading-relaxed text-amber-900">{t.disconnectConfirmDesc}</p>
                {pendingOps > 0 && (
                  <p className="mt-1.5 font-semibold text-amber-950">
                    {t.disconnectPendingWarn(pendingOps)}
                  </p>
                )}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={cloudBusy}
                    aria-busy={disconnecting}
                    onClick={handleConfirmDisconnect}
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-60 ${focusBtnClass}`}
                  >
                    {disconnecting && (
                      <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
                    )}
                    <span>{t.disconnectConfirmBtn}</span>
                  </button>
                  <button
                    type="button"
                    disabled={cloudBusy}
                    onClick={() => {
                      setGasUrl(config.gasUrl || '');
                      setConfirmDisconnect(false);
                    }}
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 disabled:opacity-60 ${focusBtnClass}`}
                  >
                    <span>{t.restoreUrlBtn}</span>
                  </button>
                </div>
              </div>
            )}

            <InlineErrorBanner
              message={cloudError}
              onDismiss={() => setCloudError('')}
              dismissAria={t.dismissErrorAria}
            />

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                type="submit"
                title="⌘S"
                disabled={cloudBusy || !isCloudDirty}
                aria-busy={saving}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-50 ${focusBtnClass}`}
              >
                {saving ? (
                  <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{saving ? t.savingGeneral : t.saveGeneral}</span>
                {isCloudDirty && !saving && (
                  <kbd className="ml-0.5 rounded bg-white/15 px-1 py-0.5 font-mono text-[10px] leading-none font-medium text-white/95">
                    ⌘S
                  </kbd>
                )}
              </button>

              {isCloudDirty && (
                <button
                  type="button"
                  disabled={cloudBusy}
                  onClick={handleDiscardCloudDraft}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50 disabled:cursor-not-allowed disabled:opacity-50 ${focusBtnClass}`}
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t.discardChanges}</span>
                </button>
              )}

              {(gasUrl.trim() || isD1Backend) && auth ? (
                <>
                  {gasUrl.trim() && (
                    <button
                      type="button"
                      onClick={handleTestConnection}
                      disabled={cloudBusy}
                      aria-busy={testing}
                      className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3.5 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50 disabled:cursor-not-allowed disabled:opacity-50 ${focusBtnClass}`}
                    >
                      {testing ? (
                        <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
                      ) : (
                        <ShieldCheck className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                      )}
                      <span>{testing ? t.testingBtn : t.testBtn}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleSyncClick}
                    disabled={cloudBusy}
                    aria-busy={syncing}
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-semibold text-blue-800 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50 ${focusBtnClass}`}
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${syncing ? 'motion-safe:animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>
                      {syncing
                        ? t.syncingBtn
                        : isCloudDirty
                          ? t.saveAndSyncBtn
                          : t.syncNowBtn}
                    </span>
                  </button>
                </>
              ) : !auth ? (
                <p className="text-xs text-stone-600">{t.signInToSyncHint}</p>
              ) : null}
            </div>
          </form>
        </section>

        {/* 2. Display & Language */}
        <section className="rounded-2xl border border-stone-200 bg-white p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="h-4 w-4 text-blue-700" aria-hidden="true" />
              <h2 className="text-sm font-bold text-stone-900">{t.generalTitle}</h2>
            </div>
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-stone-500">
              {prefSaving && (
                <Loader2 className="h-3 w-3 motion-safe:animate-spin" aria-hidden="true" />
              )}
              <span>{prefSaving ? t.savingGeneral : t.autoSaveHint}</span>
            </span>
          </div>

          <div className="mt-4 max-w-xs">
            <label
              htmlFor="settings-ui-lang"
              className="mb-1 block text-xs font-semibold text-stone-700"
            >
              {t.uiLangLabel}
            </label>
            <select
              id="settings-ui-lang"
              value={uiLang}
              disabled={prefSaving}
              onChange={(e) => handleAutoSavePreference({ uiLang: e.target.value })}
              className="nw-select"
            >
              <option value="vi">Tiếng Việt</option>
              <option value="en">English</option>
            </select>
            <p className="mt-1 text-[11px] text-stone-500">{t.profileSyncHint}</p>
          </div>
        </section>

        {/* 3. Study & SRS */}
        <section className="rounded-2xl border border-stone-200 bg-white p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-blue-700" aria-hidden="true" />
              <h2 className="text-sm font-bold text-stone-900">{t.studyTitle}</h2>
            </div>
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-stone-500">
              {prefSaving && (
                <Loader2 className="h-3 w-3 motion-safe:animate-spin" aria-hidden="true" />
              )}
              <span>{prefSaving ? t.savingGeneral : t.autoSaveHint}</span>
            </span>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="min-w-0">
              <label
                htmlFor="settings-sm2-speed"
                className="mb-1 block text-xs font-semibold text-stone-700"
              >
                {t.sm2SpeedLabel}
              </label>
              <select
                id="settings-sm2-speed"
                value={config.sm2Speed || 'standard'}
                disabled={prefSaving}
                onChange={(e) => handleAutoSavePreference({ sm2Speed: e.target.value })}
                className="nw-select"
              >
                <option value="standard">{t.sm2Standard}</option>
                <option value="gentle">{t.sm2Gentle}</option>
              </select>
              <p className="mt-1 text-[11px] text-stone-500">{t.sm2SpeedHint}</p>
            </div>

            <div className="min-w-0">
              <label
                htmlFor="settings-spelling-mode"
                className="mb-1 block text-xs font-semibold text-stone-700"
              >
                {t.spellingModeLabel}
              </label>
              <select
                id="settings-spelling-mode"
                value={config.spellingMode || 'fill'}
                disabled={prefSaving}
                onChange={(e) => handleAutoSavePreference({ spellingMode: e.target.value })}
                className="nw-select"
              >
                <option value="off">{reviewT.spellingOff}</option>
                <option value="fill">{reviewT.spellingFill}</option>
                <option value="full">{reviewT.spellingFull}</option>
              </select>
            </div>
          </div>

          <InlineErrorBanner
            message={prefError}
            onDismiss={() => setPrefError('')}
            dismissAria={t.dismissErrorAria}
          />
        </section>

        {/* 4. AI Assistant */}
        <section className="rounded-2xl border border-stone-200 bg-white p-5">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-blue-700" aria-hidden="true" />
            <h2 className="text-sm font-bold text-stone-900">{t.aiSectionTitle}</h2>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-stone-600">{t.aiSectionDesc}</p>

          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="min-w-0">
              <label
                htmlFor="settings-ai-mode"
                className="mb-1 block text-xs font-semibold text-stone-700"
              >
                {t.aiModeLabel}
              </label>
              <select
                id="settings-ai-mode"
                value={config.aiMode || 'auto'}
                disabled={prefSaving}
                onChange={(e) => handleAutoSavePreference({ aiMode: e.target.value })}
                className="nw-select"
              >
                <option value="auto">{t.aiModeAuto}</option>
                <option value="byok">{t.aiModeByok}</option>
                <option value="off">{t.aiModeOff}</option>
              </select>
            </div>

            <div className="min-w-0">
              <label
                htmlFor="settings-ai-cefr"
                className="mb-1 block text-xs font-semibold text-stone-700"
              >
                {t.cefrLabel}
              </label>
              <select
                id="settings-ai-cefr"
                value={config.aiCefrLevel || 'B2'}
                disabled={prefSaving}
                onChange={(e) => handleAutoSavePreference({ aiCefrLevel: e.target.value })}
                className="nw-select"
              >
                <option value="B1">B1 — Intermediate</option>
                <option value="B2">B2 — Upper Intermediate</option>
                <option value="C1">C1 — Advanced</option>
              </select>
            </div>

            <div className="min-w-0 sm:col-span-2">
              <label
                htmlFor="settings-gemini-key"
                className="mb-1 block text-xs font-semibold text-stone-700"
              >
                {t.geminiKeyLabel}
              </label>
              <input
                id="settings-gemini-key"
                type="password"
                autoComplete="off"
                defaultValue={config.geminiApiKey || ''}
                onBlur={(e) => {
                  const nextKey = e.target.value.trim();
                  if (nextKey !== (config.geminiApiKey || '')) {
                    handleAutoSavePreference({ geminiApiKey: nextKey });
                  }
                }}
                placeholder={t.geminiKeyPlaceholder}
                className={inputClass}
              />
              <p className="mt-1 text-[11px] text-stone-500">{t.localKeyNote}</p>
            </div>
          </div>
        </section>

        {/* 5. This device (macOS) */}
        <div className="mt-2">
          <h2 className="text-xs font-bold tracking-wide text-stone-700 uppercase">
            {t.thisDeviceTitle}
          </h2>
          <p className="mt-0.5 text-xs text-stone-500">{t.thisDeviceDesc}</p>
        </div>

        {/* 3. Cross-App Word Scanner (macOS, excludes browsers) */}
        <section className="rounded-2xl border border-stone-200 bg-white p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <ScanText className="h-4 w-4 text-blue-700" aria-hidden="true" />
                <h2 className="text-sm font-bold text-stone-900">{scannerT.title}</h2>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-stone-600">{scannerT.desc}</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(scannerStatus?.enabled ?? config.scannerEnabled ?? true)}
              aria-label={scannerT.toggleLabel}
              aria-describedby="settings-scanner-permission"
              aria-busy={scannerUpdating}
              disabled={scannerUpdating}
              onClick={handleToggleScanner}
              className={`relative mt-0.5 inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${focusBtnClass} ${
                (scannerStatus?.enabled ?? config.scannerEnabled ?? true)
                  ? 'bg-blue-700'
                  : 'bg-stone-300'
              }`}
            >
              <span
                className={`nw-switch-thumb inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow-xs transition-transform ${
                  (scannerStatus?.enabled ?? config.scannerEnabled ?? true)
                    ? 'translate-x-5.5'
                    : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {/* macOS Accessibility Permission Status */}
          <div
            id="settings-scanner-permission"
            className={`mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs ${
              scannerLoading
                ? 'border-stone-200 bg-stone-50 text-stone-700'
                : scannerStatus?.accessibilityGranted
                  ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900'
                  : 'border-amber-200 bg-amber-50/80 text-amber-950'
            }`}
          >
            <div className="flex items-center gap-2 font-semibold">
              {scannerLoading ? (
                <Loader2 className="h-4 w-4 shrink-0 motion-safe:animate-spin text-stone-500" aria-hidden="true" />
              ) : scannerStatus?.accessibilityGranted ? (
                <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
              ) : (
                <ShieldAlert className="h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
              )}
              <span>
                {scannerLoading
                  ? scannerT.permissionChecking
                  : scannerStatus?.accessibilityGranted
                    ? scannerT.permissionGranted
                    : scannerT.permissionMissing}
              </span>
            </div>

            {!scannerLoading && (
              <div className="flex items-center gap-2">
                {!scannerStatus?.accessibilityGranted && (
                  <button
                    type="button"
                    onClick={handleRequestAccessibility}
                    className={`cursor-pointer rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-stone-800 ${focusBtnClass}`}
                  >
                    {scannerT.grantPermissionBtn}
                  </button>
                )}
                <button
                  type="button"
                  disabled={scannerRechecking}
                  aria-busy={scannerRechecking}
                  onClick={() => loadScannerStatus({ manual: true })}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 disabled:opacity-60 ${focusBtnClass}`}
                >
                  {scannerRechecking && (
                    <Loader2 className="h-3 w-3 motion-safe:animate-spin" aria-hidden="true" />
                  )}
                  <span>{scannerRechecking ? scannerT.recheckingBtn : scannerT.recheckBtn}</span>
                </button>
              </div>
            )}
          </div>

          {scannerNotice && (
            <p role="status" className="mt-2 text-xs leading-relaxed text-amber-900">
              {scannerNotice}
            </p>
          )}

          <InlineErrorBanner
            message={scannerError}
            onDismiss={() => setScannerError('')}
            dismissAria={t.dismissErrorAria}
          />

          <p className="mt-3 text-xs text-stone-600">{scannerT.hotkeyTip}</p>

          {Array.isArray(scannerStatus?.excludedBrowsers) &&
            scannerStatus.excludedBrowsers.length > 0 && (
              <div className="mt-3 border-t border-stone-100 pt-3">
                <p className="text-[11px] font-semibold text-stone-600">
                  {scannerT.excludedLabel}
                </p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {scannerStatus.excludedBrowsers.map((browser) => (
                    <span
                      key={browser}
                      className="rounded-md border border-stone-200 bg-[var(--nw-bg)] px-2 py-0.5 text-[11px] font-medium text-stone-600"
                    >
                      {browser}
                    </span>
                  ))}
                </div>
              </div>
            )}
        </section>

        {/* 3b. Quick Capture Shortcut, Launch at Login & Daily Reminders */}
        <section className="rounded-2xl border border-stone-200 bg-white p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-blue-700" aria-hidden="true" />
                <h2 className="text-sm font-bold text-stone-900">{autoT.title}</h2>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-stone-600">{autoT.desc}</p>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => api.openQuickCapture().catch(() => {})}
                className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-stone-700 hover:bg-stone-50 ${focusBtnClass}`}
              >
                <Sparkles className="h-3 w-3 text-blue-700" aria-hidden="true" />
                <span>{autoT.tryQuickCapture}</span>
              </button>
              <button
                type="button"
                onClick={() => api.openMiniReview().catch(() => {})}
                className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-stone-700 hover:bg-stone-50 ${focusBtnClass}`}
              >
                <BookOpen className="h-3 w-3 text-blue-700" aria-hidden="true" />
                <span>{autoT.tryMiniReview}</span>
              </button>
            </div>
          </div>

          <InlineErrorBanner
            message={automationError}
            onDismiss={() => setAutomationError('')}
            dismissAria={t.dismissErrorAria}
          />

          <div className="mt-4 divide-y divide-stone-100">
            {/* Global Quick Capture Shortcut */}
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-stone-800">{autoT.shortcutLabel}</p>
                <p className="mt-0.5 text-[11px] text-stone-600">{autoT.shortcutHint}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <kbd className="rounded-lg border border-stone-300 bg-[var(--nw-bg)] px-2.5 py-1 font-mono text-xs font-bold text-stone-900">
                  {recordingShortcut
                    ? autoT.recordingPrompt
                    : formatShortcutDisplay(config.quickCaptureShortcut || DEFAULT_SHORTCUT)}
                </kbd>
                <button
                  type="button"
                  disabled={shortcutUpdating}
                  onClick={() => {
                    setAutomationError('');
                    setRecordingShortcut((v) => !v);
                  }}
                  className={`cursor-pointer rounded-lg border px-2.5 py-1.5 text-xs font-semibold disabled:opacity-50 ${focusBtnClass} ${
                    recordingShortcut
                      ? 'border-blue-300 bg-blue-50 text-blue-800'
                      : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-50'
                  }`}
                >
                  {recordingShortcut ? autoT.cancelRecord : autoT.recordBtn}
                </button>
                {(config.quickCaptureShortcut || DEFAULT_SHORTCUT) !== DEFAULT_SHORTCUT && (
                  <button
                    type="button"
                    disabled={shortcutUpdating}
                    onClick={() => applyShortcutChange(DEFAULT_SHORTCUT)}
                    className={`cursor-pointer rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-600 hover:bg-stone-50 disabled:opacity-50 ${focusBtnClass}`}
                  >
                    {autoT.resetDefault}
                  </button>
                )}
              </div>
            </div>

            {/* Launch at Login */}
            <div className="flex items-center justify-between gap-3 py-3.5">
              <div className="flex min-w-0 items-start gap-2.5">
                <Power className="mt-0.5 h-4 w-4 shrink-0 text-stone-500" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-stone-800">{autoT.launchAtLoginLabel}</p>
                  <p className="mt-0.5 text-[11px] text-stone-600">{autoT.launchAtLoginDesc}</p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(config.launchAtLogin)}
                aria-label={autoT.launchAtLoginLabel}
                disabled={launchUpdating}
                onClick={handleToggleLaunchAtLogin}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:opacity-60 ${focusBtnClass} ${
                  config.launchAtLogin ? 'bg-blue-700' : 'bg-stone-300'
                }`}
              >
                <span
                  className={`nw-switch-thumb inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow-xs transition-transform ${
                    config.launchAtLogin ? 'translate-x-5.5' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            {/* Daily Review Reminder */}
            <div className="pt-3.5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-start gap-2.5">
                  <Bell className="mt-0.5 h-4 w-4 shrink-0 text-stone-500" aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-stone-800">{autoT.reminderLabel}</p>
                    <p className="mt-0.5 text-[11px] text-stone-600">{autoT.reminderDesc}</p>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(config.dailyReminderEnabled)}
                  aria-label={autoT.reminderLabel}
                  disabled={reminderUpdating}
                  onClick={() =>
                    handleUpdateReminder({
                      dailyReminderEnabled: !Boolean(config.dailyReminderEnabled),
                    })
                  }
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:opacity-60 ${focusBtnClass} ${
                    config.dailyReminderEnabled ? 'bg-blue-700' : 'bg-stone-300'
                  }`}
                >
                  <span
                    className={`nw-switch-thumb inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow-xs transition-transform ${
                      config.dailyReminderEnabled ? 'translate-x-5.5' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2.5 pl-6">
                <label
                  htmlFor="settings-reminder-time"
                  className="text-[11px] font-semibold text-stone-700"
                >
                  {autoT.reminderTimeLabel}
                </label>
                <input
                  id="settings-reminder-time"
                  type="time"
                  value={config.dailyReminderTime || '20:00'}
                  disabled={reminderUpdating}
                  onChange={(e) => {
                    if (e.target.value) {
                      handleUpdateReminder({ dailyReminderTime: e.target.value });
                    }
                  }}
                  className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 font-mono text-xs font-semibold text-stone-900 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none disabled:opacity-60"
                />
                <button
                  type="button"
                  disabled={testingNotif}
                  onClick={handleTestNotification}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-xs font-semibold text-stone-700 hover:bg-stone-50 disabled:opacity-50 ${focusBtnClass}`}
                >
                  {testingNotif && (
                    <Loader2 className="h-3 w-3 motion-safe:animate-spin" aria-hidden="true" />
                  )}
                  <span>{autoT.testNotificationBtn}</span>
                </button>
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* TIER 2: Secondary Quiet Utilities & Reference */}
      <div className="flex flex-col gap-3">
        {/* 4. Local Storage & Sync Health */}
        <section className="rounded-2xl border border-stone-200/80 bg-stone-100/50 px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Database className="h-4 w-4 text-stone-600" aria-hidden="true" />
              <h2 className="text-xs font-bold tracking-wide text-stone-800 uppercase">
                {t.engineTitle}
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {pendingOps > 0 && auth && savedGasUrl && (
                <button
                  type="button"
                  disabled={cloudBusy}
                  aria-busy={syncing}
                  onClick={handleSyncClick}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-semibold text-blue-800 hover:bg-blue-100 disabled:opacity-50 ${focusBtnClass}`}
                >
                  <RefreshCw
                    className={`h-3 w-3 ${syncing ? 'motion-safe:animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>{syncing ? t.syncingBtn : t.syncNowBtn}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  api.revealDataFolder().catch((err) => onToast?.(String(err), 'error'))
                }
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 ${focusBtnClass}`}
              >
                <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t.openDataFolder}</span>
              </button>
            </div>
          </div>

          <dl className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {[
              { label: t.totalWords, val: stats.totalWords ?? 0, highlight: false },
              { label: t.dueWords, val: stats.dueWords ?? 0, highlight: false },
              { label: t.cachedIpa, val: stats.cachedPhonetics ?? 0, highlight: false },
              { label: t.pendingOps, val: pendingOps, highlight: pendingOps > 0 },
            ].map(({ label, val, highlight }) => (
              <div
                key={label}
                className={`rounded-xl border px-3 py-2 ${
                  highlight
                    ? 'border-amber-200 bg-amber-50/80'
                    : 'border-stone-200/70 bg-white/80'
                }`}
              >
                <dt
                  className={`text-[11px] font-medium ${
                    highlight ? 'text-amber-900' : 'text-stone-600'
                  }`}
                >
                  {label}
                </dt>
                <dd
                  className={`mt-0.5 text-lg font-bold nw-tabular ${
                    highlight ? 'text-amber-950' : 'text-stone-900'
                  }`}
                >
                  {val}
                </dd>
              </div>
            ))}
          </dl>

          <p className="mt-2.5 text-xs text-stone-600">
            <span className="font-semibold text-stone-700">{t.lastSynced}:</span>{' '}
            {lastSyncedLabel}
          </p>
        </section>

        {/* 5. Collapsible Keyboard Shortcuts Reference */}
        <details className="group rounded-2xl border border-stone-200/80 bg-stone-100/50 px-5 py-3.5">
          <summary
            className={`flex cursor-pointer list-none items-center justify-between gap-2 rounded-md ${focusBtnClass}`}
          >
            <div className="flex items-center gap-2">
              <Keyboard className="h-4 w-4 text-stone-600" aria-hidden="true" />
              <span className="text-xs font-bold tracking-wide text-stone-800 uppercase">
                {t.shortcutsTitle}
              </span>
            </div>
            <div className="flex items-center gap-2 text-xs text-stone-600">
              <span>{t.shortcutsCount(t.shortcuts.length)}</span>
              <ChevronDown
                className="h-4 w-4 shrink-0 text-stone-500 transition-transform group-open:rotate-180"
                aria-hidden="true"
              />
            </div>
          </summary>

          <div className="mt-3 divide-y divide-stone-200/70 border-t border-stone-200/70 pt-1 text-xs">
            {t.shortcuts.map(([keys, desc]) => (
              <div key={keys} className="flex items-center justify-between gap-4 py-2">
                <span className="text-stone-700">{desc}</span>
                <kbd className="shrink-0 rounded-md border border-stone-200 bg-white px-2 py-0.5 font-mono text-[11px] font-semibold text-stone-800">
                  {keys}
                </kbd>
              </div>
            ))}
          </div>
        </details>
      </div>
    </div>
  );
}
