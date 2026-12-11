import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Loader2, Pencil, Plus, X } from 'lucide-react';
import { api, subscribeTauriEvent } from '../utils/tauriApi';
import { getT } from '../utils/i18n';

export default function CapturePillApp() {
  const [selection, setSelection] = useState(null);
  const [uiLang, setUiLang] = useState('vi');
  const [status, setStatus] = useState('idle'); // 'idle' | 'saving' | 'saved' | 'error'
  const [hovered, setHovered] = useState(false);
  const autoHideTimerRef = useRef(null);

  const t = getT(uiLang).scanner;

  // Transparent background for the floating pill window
  useEffect(() => {
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    document.body.classList.remove('bg-[var(--nw-bg)]');
    api
      .getAppState()
      .then((st) => {
        if (st?.config?.uiLang === 'en') setUiLang('en');
      })
      .catch(() => {});
  }, []);

  const dismiss = useCallback(
    (sel = selection) => {
      if (autoHideTimerRef.current) {
        clearTimeout(autoHideTimerRef.current);
        autoHideTimerRef.current = null;
      }
      api.dismissCapturePill(sel?.bundleId || null, sel?.word || null).catch(() => {});
    },
    [selection]
  );

  // Listen for new captured selections from Rust watcher
  useEffect(() => {
    const unlisten = subscribeTauriEvent('notewords:captured-selection', (payload) => {
      if (!payload?.word) return;
      setSelection(payload);
      setStatus('idle');
      api
        .getAppState()
        .then((st) => {
          setUiLang(st?.config?.uiLang === 'en' ? 'en' : 'vi');
        })
        .catch(() => {});
    });
    return () => unlisten();
  }, []);

  // Auto-hide after 6.5s when idle & not hovered
  useEffect(() => {
    if (!selection || hovered || status === 'saving') return;
    const delay = status === 'saved' ? 1100 : 6500;
    autoHideTimerRef.current = setTimeout(() => {
      dismiss(selection);
    }, delay);
    return () => {
      if (autoHideTimerRef.current) {
        clearTimeout(autoHideTimerRef.current);
        autoHideTimerRef.current = null;
      }
    };
  }, [dismiss, hovered, selection, status]);

  const handleQuickSave = async () => {
    if (!selection?.word || status === 'saving' || status === 'saved') return;
    setStatus('saving');
    api.setCapturePillBusy(true).catch(() => {});
    try {
      await api.addWord({
        word: selection.word,
        context: selection.context || '',
        meaning: '',
        phonetic: '',
        partOfSpeech: '',
        sourceUrl: '',
      });
      setStatus('saved');
    } catch {
      setStatus('error');
      api.setCapturePillBusy(false).catch(() => {});
    }
  };

  const handleOpenDetails = () => {
    if (!selection?.word) return;
    api
      .openQuickAddWithSelection(selection.word, selection.context || '')
      .catch(() => {});
  };

  if (!selection) {
    return null;
  }

  return (
    <div
      className="flex h-screen w-screen items-center justify-center p-1.5"
      onMouseEnter={() => {
        setHovered(true);
        api.setCapturePillBusy(true).catch(() => {});
      }}
      onMouseLeave={() => {
        setHovered(false);
        if (status !== 'saving') {
          api.setCapturePillBusy(false).catch(() => {});
        }
      }}
    >
      <div className="flex w-full items-center gap-2 rounded-2xl border border-stone-200/95 bg-[#FAF8F4]/98 px-2.5 py-2 shadow-lg ring-1 ring-stone-900/5 backdrop-blur-md">
        <img
          src="/logo.png"
          alt=""
          className="h-6 w-6 shrink-0 rounded-lg shadow-2xs"
          draggable={false}
        />

        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-bold text-stone-900">
            {selection.word}
          </p>
          <p className="truncate text-[10px] font-medium text-stone-500">
            {status === 'saved'
              ? t.pillSaved
              : status === 'error'
                ? t.pillError
                : selection.appName || t.pillFromOtherApp}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={handleQuickSave}
            disabled={status === 'saving' || status === 'saved'}
            className={`inline-flex cursor-pointer items-center gap-1 rounded-xl px-2.5 py-1.5 text-[11px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-blue-700 ${
              status === 'saved'
                ? 'bg-emerald-600 text-white'
                : 'bg-blue-700 text-white hover:bg-blue-800 disabled:opacity-70'
            }`}
          >
            {status === 'saving' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : status === 'saved' ? (
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{status === 'saved' ? t.pillSavedShort : t.pillSaveBtn}</span>
          </button>

          {status !== 'saved' && (
            <button
              type="button"
              onClick={handleOpenDetails}
              title={t.pillEditTitle}
              aria-label={t.pillEditTitle}
              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-xl border border-stone-200 bg-white text-stone-600 transition-colors hover:bg-stone-100 hover:text-stone-900"
            >
              <Pencil className="h-3 w-3" aria-hidden="true" />
            </button>
          )}

          <button
            type="button"
            onClick={() => dismiss(selection)}
            title={t.pillDismissAria}
            aria-label={t.pillDismissAria}
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-xl text-stone-500 transition-colors hover:bg-stone-200/70 hover:text-stone-900"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}
