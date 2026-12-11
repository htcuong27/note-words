import { useEffect, useRef, useState } from 'react';
import { Loader2, Plus, Sparkles, X } from 'lucide-react';
import { getT } from '../utils/i18n';

function isValidOptionalHttpUrl(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export default function QuickAddModal({
  open,
  uiLang,
  initialData = null,
  onClose,
  onSubmit,
}) {
  const [word, setWord] = useState('');
  const [meaning, setMeaning] = useState('');
  const [phonetic, setPhonetic] = useState('');
  const [partOfSpeech, setPartOfSpeech] = useState('');
  const [context, setContext] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const wordRef = useRef(null);
  const dialogRef = useRef(null);
  const previousFocusRef = useRef(null);

  const t = getT(uiLang).quickAdd;

  useEffect(() => {
    if (open) {
      previousFocusRef.current = document.activeElement;
      setError('');
      if (initialData?.word) {
        setWord(initialData.word);
      }
      if (initialData?.context !== undefined) {
        setContext(initialData.context);
      }
      const timer = setTimeout(() => wordRef.current?.focus(), 30);
      return () => clearTimeout(timer);
    }
    if (previousFocusRef.current && typeof previousFocusRef.current.focus === 'function') {
      previousFocusRef.current.focus();
      previousFocusRef.current = null;
    }
  }, [open, initialData]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll(
          'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (saving) return;
    const trimmed = word.trim();
    if (!trimmed) {
      wordRef.current?.focus();
      return;
    }
    if (!isValidOptionalHttpUrl(sourceUrl)) {
      setError(t.invalidUrl);
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSubmit({
        word: trimmed,
        meaning: meaning.trim(),
        phonetic: phonetic.trim(),
        partOfSpeech: partOfSpeech.trim(),
        context: context.trim(),
        sourceUrl: sourceUrl.trim(),
      });
      setWord('');
      setMeaning('');
      setPhonetic('');
      setPartOfSpeech('');
      setContext('');
      setSourceUrl('');
      onClose();
    } catch (err) {
      setError(String(err || 'Failed to save word.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/40 p-4 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="quick-add-title"
        aria-describedby="quick-add-subtitle"
        className="w-full max-w-lg rounded-2xl border border-stone-200 bg-white p-6 shadow-xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2
              id="quick-add-title"
              className="nw-headword flex items-center gap-2 text-xl font-bold text-stone-900"
            >
              <Sparkles className="h-4 w-4 shrink-0 text-blue-700" aria-hidden="true" />
              <span>{t.title}</span>
            </h2>
            <p id="quick-add-subtitle" className="mt-1 text-xs text-stone-600">
              {t.subtitle}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.closeAria}
            className="min-h-7 min-w-7 shrink-0 cursor-pointer rounded-lg p-1.5 text-stone-500 hover:bg-stone-100 hover:text-stone-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="mt-3 break-words rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800"
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate className="mt-4 space-y-3.5">
          <div>
            <label
              htmlFor="quick-add-word"
              className="mb-1 block text-xs font-semibold text-stone-700"
            >
              {t.wordLabel}
            </label>
            <input
              id="quick-add-word"
              ref={wordRef}
              type="text"
              required
              maxLength={120}
              value={word}
              onChange={(e) => setWord(e.target.value)}
              placeholder={t.wordPlaceholder}
              className="nw-selectable w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="quick-add-meaning"
              className="mb-1 block text-xs font-semibold text-stone-700"
            >
              {t.meaningLabel}
            </label>
            <input
              id="quick-add-meaning"
              type="text"
              maxLength={300}
              value={meaning}
              onChange={(e) => setMeaning(e.target.value)}
              placeholder={t.meaningPlaceholder}
              className="nw-selectable w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="min-w-0">
              <label
                htmlFor="quick-add-phonetic"
                className="mb-1 block text-xs font-semibold text-stone-700"
              >
                {t.phoneticLabel}
              </label>
              <input
                id="quick-add-phonetic"
                type="text"
                maxLength={120}
                value={phonetic}
                onChange={(e) => setPhonetic(e.target.value)}
                placeholder={t.phoneticPlaceholder}
                className="nw-selectable w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2 font-mono text-xs text-stone-900 placeholder:text-stone-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none"
              />
            </div>
            <div className="min-w-0">
              <label
                htmlFor="quick-add-pos"
                className="mb-1 block text-xs font-semibold text-stone-700"
              >
                {t.posLabel}
              </label>
              <input
                id="quick-add-pos"
                type="text"
                maxLength={40}
                value={partOfSpeech}
                onChange={(e) => setPartOfSpeech(e.target.value)}
                placeholder={t.posPlaceholder}
                className="nw-selectable w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-xs text-stone-900 placeholder:text-stone-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="quick-add-context"
              className="mb-1 block text-xs font-semibold text-stone-700"
            >
              {t.contextLabel}
            </label>
            <textarea
              id="quick-add-context"
              rows={2}
              maxLength={500}
              value={context}
              onChange={(e) => setContext(e.target.value)}
              placeholder={t.contextPlaceholder}
              className="nw-selectable w-full resize-none rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="quick-add-source"
              className="mb-1 block text-xs font-semibold text-stone-700"
            >
              {t.sourceLabel}
            </label>
            <input
              id="quick-add-source"
              type="url"
              maxLength={500}
              value={sourceUrl}
              onChange={(e) => {
                setSourceUrl(e.target.value);
                if (error) setError('');
              }}
              placeholder={t.sourcePlaceholder}
              className="nw-selectable w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-xs text-stone-900 placeholder:text-stone-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-xl border border-stone-200 bg-white px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
            >
              {t.cancelBtn}
            </button>
            <button
              type="submit"
              disabled={saving || !word.trim()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-60"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{saving ? t.saving : t.saveBtn}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
