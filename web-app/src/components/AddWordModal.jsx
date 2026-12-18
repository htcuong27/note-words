import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2, Plus, X } from 'lucide-react';
import { cleanWordText, normalizeWordKey } from '../utils/api';

export default function AddWordModal({
  open,
  onClose,
  onSubmit,
  existingWords = [],
  t,
}) {
  const [word, setWord] = useState('');
  const [meaning, setMeaning] = useState('');
  const [context, setContext] = useState('');
  const [partOfSpeech, setPartOfSpeech] = useState('');
  const [phonetic, setPhonetic] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const wordInputRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    setError('');
    requestAnimationFrame(() => {
      wordInputRef.current?.focus();
    });

    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && !submitting) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, submitting, onClose]);

  if (!open) return null;

  const resetForm = () => {
    setWord('');
    setMeaning('');
    setContext('');
    setPartOfSpeech('');
    setPhonetic('');
    setError('');
  };

  const handleClose = () => {
    if (submitting) return;
    resetForm();
    onClose();
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const cleanedWord = cleanWordText(word);
    if (!cleanedWord) {
      setError(t.addWordRequired);
      wordInputRef.current?.focus();
      return;
    }

    const targetKey = normalizeWordKey(cleanedWord);
    const hasDuplicate = existingWords.some(
      (item) => normalizeWordKey(item.word) === targetKey
    );
    if (hasDuplicate) {
      setError(t.duplicateErr(cleanedWord));
      wordInputRef.current?.focus();
      return;
    }

    setError('');
    setSubmitting(true);
    try {
      await onSubmit({
        word: cleanedWord,
        meaning: meaning.trim(),
        context: context.trim(),
        partOfSpeech: partOfSpeech.trim(),
        phonetic: phonetic.trim(),
      });
      resetForm();
      onClose();
    } catch (err) {
      setError(err?.message || t.addErr('Unknown error'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/45 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-word-modal-title"
        className="w-full max-w-lg rounded-2xl border border-stone-200 bg-white p-6 shadow-xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2
              id="add-word-modal-title"
              className="nw-headword text-lg font-bold text-stone-900"
            >
              {t.addModalTitle}
            </h2>
            <p className="mt-0.5 text-xs text-stone-600">{t.addModalSubtitle}</p>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={handleClose}
            aria-label={t.addCloseAria}
            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-stone-500 transition-colors hover:bg-stone-100 hover:text-stone-900 focus-visible:outline-2 focus-visible:outline-blue-700 disabled:opacity-50"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate className="mt-4 space-y-3.5">
          <div className="space-y-1">
            <label
              htmlFor="quick-add-word"
              className="block text-xs font-semibold text-stone-800"
            >
              {t.addWordLabel} <span className="text-rose-600">*</span>
            </label>
            <input
              ref={wordInputRef}
              id="quick-add-word"
              type="text"
              required
              disabled={submitting}
              value={word}
              onChange={(e) => {
                setWord(e.target.value);
                if (error) setError('');
              }}
              placeholder={t.addWordPlaceholder}
              className="w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-sm font-medium text-stone-900 placeholder:font-normal placeholder:text-stone-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none disabled:opacity-60"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="quick-add-meaning"
              className="block text-xs font-semibold text-stone-800"
            >
              {t.addMeaningLabel}
            </label>
            <input
              id="quick-add-meaning"
              type="text"
              disabled={submitting}
              value={meaning}
              onChange={(e) => setMeaning(e.target.value)}
              placeholder={t.addMeaningPlaceholder}
              className="w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none disabled:opacity-60"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="quick-add-context"
              className="block text-xs font-semibold text-stone-800"
            >
              {t.addContextLabel}
            </label>
            <textarea
              id="quick-add-context"
              rows={2}
              disabled={submitting}
              value={context}
              onChange={(e) => setContext(e.target.value)}
              placeholder={t.addContextPlaceholder}
              className="w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none disabled:opacity-60"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label
                htmlFor="quick-add-pos"
                className="block text-xs font-semibold text-stone-800"
              >
                {t.addPosLabel}
              </label>
              <input
                id="quick-add-pos"
                type="text"
                disabled={submitting}
                value={partOfSpeech}
                onChange={(e) => setPartOfSpeech(e.target.value)}
                placeholder={t.addPosPlaceholder}
                className="w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2 font-mono text-xs text-stone-900 placeholder:font-sans placeholder:text-stone-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none disabled:opacity-60"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="quick-add-phonetic"
                className="block text-xs font-semibold text-stone-800"
              >
                {t.addPhoneticLabel}
              </label>
              <input
                id="quick-add-phonetic"
                type="text"
                disabled={submitting}
                value={phonetic}
                onChange={(e) => setPhonetic(e.target.value)}
                placeholder={t.addPhoneticPlaceholder}
                className="w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-xs text-stone-900 placeholder:text-stone-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none disabled:opacity-60"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={submitting}
              onClick={handleClose}
              className="cursor-pointer rounded-xl border border-stone-300 bg-white px-4 py-2 text-xs font-semibold text-stone-700 transition-colors hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-blue-700 disabled:opacity-50"
            >
              {t.addCancelBtn}
            </button>
            <button
              type="submit"
              disabled={submitting || !word.trim()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-4 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  <span>{t.addSubmittingBtn}</span>
                </>
              ) : (
                <>
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t.addSubmitBtn}</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
