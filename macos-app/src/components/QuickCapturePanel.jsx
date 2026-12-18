import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Plus, Sparkles, Volume2, X } from 'lucide-react';
import { api, subscribeTauriEvent } from '../utils/tauriApi';
import { getT } from '../utils/i18n';

export default function QuickCapturePanel() {
  const [uiLang, setUiLang] = useState('vi');
  const [lang, setLang] = useState('English');
  const [word, setWord] = useState('');
  const [meaning, setMeaning] = useState('');
  const [context, setContext] = useState('');
  const [captureSource, setCaptureSource] = useState('');
  const [saving, setSaving] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [error, setError] = useState('');
  const wordInputRef = useRef(null);

  const t = getT(uiLang).quickCapture;

  const refreshConfig = useCallback(async () => {
    try {
      const state = await api.getAppState();
      setUiLang(state?.config?.uiLang === 'en' ? 'en' : 'vi');
      setLang(state?.config?.lang || 'English');
    } catch {
      // Keep defaults
    }
  }, []);

  useEffect(() => {
    refreshConfig();
  }, [refreshConfig]);

  useEffect(() => {
    document.documentElement.lang = uiLang;
  }, [uiLang]);

  useEffect(() => {
    const unlisten = subscribeTauriEvent('notewords:quick-capture-open', (payload) => {
      refreshConfig();
      setError('');
      setSaving(false);
      setWord(payload?.word ? String(payload.word) : '');
      setMeaning(payload?.meaning ? String(payload.meaning) : '');
      setContext(payload?.context ? String(payload.context) : '');
      setCaptureSource(payload?.source ? String(payload.source) : '');
      setTimeout(() => {
        wordInputRef.current?.focus();
        wordInputRef.current?.select();
      }, 20);
    });
    return unlisten;
  }, [refreshConfig]);

  const handleClose = useCallback(() => {
    setError('');
    api.hideWindow('quick-capture').catch(() => {});
  }, []);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleClose]);

  const handleSpeak = async () => {
    const trimmed = word.trim();
    if (!trimmed || speaking) return;
    setSpeaking(true);
    try {
      await api.speakWord(trimmed, lang);
    } catch {
      // Ignore TTS errors in quick panel
    } finally {
      setSpeaking(false);
    }
  };

  const handleSubmit = async (e) => {
    e?.preventDefault();
    if (saving) return;
    const trimmed = word.trim();
    if (!trimmed) {
      setError(t.wordRequired);
      wordInputRef.current?.focus();
      return;
    }
    setSaving(true);
    setError('');
    try {
      await api.addWord({
        word: trimmed,
        meaning: meaning.trim(),
        context: context.trim(),
        phonetic: '',
        partOfSpeech: '',
        lang,
      });
      setWord('');
      setMeaning('');
      setContext('');
      setCaptureSource('');
      await api.hideWindow('quick-capture');
    } catch (err) {
      setError(String(err || 'Failed to save word.'));
    } finally {
      setSaving(false);
    }
  };

  const sourceBadge =
    captureSource === 'selection'
      ? t.fromSelection
      : captureSource === 'clipboard'
        ? t.fromClipboard
        : '';

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden rounded-2xl border border-stone-200/90 bg-[var(--nw-bg)] text-[var(--nw-ink)] select-none">
      {/* Compact draggable header */}
      <div
        data-tauri-drag-region
        className="flex items-center justify-between gap-2 border-b border-stone-200/80 bg-white/90 px-4 py-2"
      >
        <div data-tauri-drag-region className="flex items-center gap-2">
          <Sparkles className="h-3.5 w-3.5 text-blue-700" aria-hidden="true" />
          <span className="text-xs font-bold tracking-tight text-stone-800">{t.badge}</span>
          {sourceBadge && (
            <span className="rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 text-[10px] font-semibold text-blue-800">
              {sourceBadge}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={handleClose}
          aria-label={t.escHint}
          className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-stone-500 hover:bg-stone-100 hover:text-stone-900"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      <form onSubmit={handleSubmit} noValidate className="flex flex-1 flex-col justify-between p-3.5">
        <div className="space-y-2">
          {/* Primary word input + Pronounce button */}
          <div className="flex items-center gap-2">
            <input
              ref={wordInputRef}
              type="text"
              autoFocus
              maxLength={120}
              value={word}
              onChange={(e) => {
                setWord(e.target.value);
                if (error) setError('');
              }}
              placeholder={t.wordPlaceholder}
              className="nw-selectable nw-headword min-w-0 flex-1 rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-base font-bold text-stone-900 placeholder:font-sans placeholder:text-sm placeholder:font-normal placeholder:text-stone-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none"
            />
            <button
              type="button"
              disabled={!word.trim() || speaking}
              onClick={handleSpeak}
              aria-label={t.pronounceAria}
              title={t.pronounceAria}
              className="inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-stone-200 bg-white text-stone-700 hover:bg-stone-50 hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Volume2
                className={`h-4 w-4 ${speaking ? 'text-blue-700' : ''}`}
                aria-hidden="true"
              />
            </button>
          </div>

          <input
            type="text"
            maxLength={300}
            value={meaning}
            onChange={(e) => setMeaning(e.target.value)}
            placeholder={t.meaningPlaceholder}
            className="nw-selectable w-full rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs text-stone-900 placeholder:text-stone-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none"
          />

          <input
            type="text"
            maxLength={500}
            value={context}
            onChange={(e) => setContext(e.target.value)}
            placeholder={t.contextPlaceholder}
            className="nw-selectable w-full rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs text-stone-700 placeholder:text-stone-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none"
          />

          {error && (
            <p role="alert" className="text-[11px] font-semibold text-rose-700">
              {error}
            </p>
          )}
        </div>

        <div className="mt-2 flex items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-2 text-[11px] font-medium text-stone-500">
            <span className="rounded bg-stone-200/70 px-1.5 py-0.5 font-mono text-[10px] text-stone-700">
              {t.saveHint}
            </span>
            <span className="rounded bg-stone-200/70 px-1.5 py-0.5 font-mono text-[10px] text-stone-700">
              {t.escHint}
            </span>
          </div>
          <button
            type="submit"
            disabled={saving || !word.trim()}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving ? (
              <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
            ) : (
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{saving ? t.saving : t.saveBtn}</span>
          </button>
        </div>
      </form>
    </div>
  );
}
