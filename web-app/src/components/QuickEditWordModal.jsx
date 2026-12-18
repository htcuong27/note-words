import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Check, Loader2, X } from 'lucide-react';

export default function QuickEditWordModal({
  card,
  open,
  onClose,
  onSave,
  t,
  listT,
}) {
  const [meaning, setMeaning] = useState('');
  const [context, setContext] = useState('');
  const [partOfSpeech, setPartOfSpeech] = useState('');
  const [phonetic, setPhonetic] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const meaningInputRef = useRef(null);

  useEffect(() => {
    if (!open || !card) return;
    setMeaning(card.meaning || '');
    setContext(card.context || '');
    setPartOfSpeech(card.partOfSpeech || '');
    setPhonetic(card.phonetic || '');
    setError('');
    requestAnimationFrame(() => {
      meaningInputRef.current?.focus();
    });

    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && !saving) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, card, saving, onClose]);

  if (!open || !card) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      await onSave({
        id: card.id,
        word: card.word,
        meaning: meaning.trim(),
        context: context.trim(),
        partOfSpeech: partOfSpeech.trim(),
        phonetic: phonetic.trim(),
      });
      onClose();
    } catch (err) {
      setError(err?.message || t.quickEditErr('Unknown error'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/45 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="quick-edit-modal-title"
        className="w-full max-w-lg rounded-2xl border border-stone-200 bg-white p-6 shadow-xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2
              id="quick-edit-modal-title"
              className="nw-headword text-lg font-bold text-stone-900"
            >
              {t.quickEditTitle}:{' '}
              <span className="text-blue-800">{card.word}</span>
            </h2>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            aria-label={listT.addCloseAria}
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

        <form onSubmit={handleSubmit} className="mt-4 space-y-3.5">
          <div className="space-y-1">
            <label
              htmlFor="quick-edit-meaning"
              className="block text-xs font-semibold text-stone-800"
            >
              {listT.addMeaningLabel}
            </label>
            <input
              ref={meaningInputRef}
              id="quick-edit-meaning"
              type="text"
              disabled={saving}
              value={meaning}
              onChange={(e) => setMeaning(e.target.value)}
              placeholder={listT.addMeaningPlaceholder}
              className="w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none disabled:opacity-60"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="quick-edit-context"
              className="block text-xs font-semibold text-stone-800"
            >
              {listT.addContextLabel}
            </label>
            <textarea
              id="quick-edit-context"
              rows={3}
              disabled={saving}
              value={context}
              onChange={(e) => setContext(e.target.value)}
              placeholder={listT.addContextPlaceholder}
              className="w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none disabled:opacity-60"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label
                htmlFor="quick-edit-pos"
                className="block text-xs font-semibold text-stone-800"
              >
                {listT.addPosLabel}
              </label>
              <input
                id="quick-edit-pos"
                type="text"
                disabled={saving}
                value={partOfSpeech}
                onChange={(e) => setPartOfSpeech(e.target.value)}
                placeholder={listT.addPosPlaceholder}
                className="w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2 font-mono text-xs text-stone-900 placeholder:font-sans placeholder:text-stone-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none disabled:opacity-60"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="quick-edit-phonetic"
                className="block text-xs font-semibold text-stone-800"
              >
                {listT.addPhoneticLabel}
              </label>
              <input
                id="quick-edit-phonetic"
                type="text"
                disabled={saving}
                value={phonetic}
                onChange={(e) => setPhonetic(e.target.value)}
                placeholder={listT.addPhoneticPlaceholder}
                className="w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-xs text-stone-900 placeholder:text-stone-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none disabled:opacity-60"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="cursor-pointer rounded-xl border border-stone-300 bg-white px-4 py-2 text-xs font-semibold text-stone-700 transition-colors hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-blue-700 disabled:opacity-50"
            >
              {listT.addCancelBtn}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-4 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  <span>{listT.addSubmittingBtn}</span>
                </>
              ) : (
                <>
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{listT.addSubmitBtn}</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
