import { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Loader2,
  Save,
  Sparkles,
} from 'lucide-react';
import { checkSentence, getAiConfig } from '../utils/aiClient';
import { editWord } from '../utils/api';
import { matchWordInflectionRegex } from '../utils/clozePassage';
import { getTranslations } from '../utils/i18n';
import PartOfSpeechBadge from './PartOfSpeechBadge';

export default function SentenceProductionPractice({
  targetWords = [],
  lang = 'English',
  uiLang = 'vi',
  onSaved,
  onBack,
}) {
  const [sentence, setSentence] = useState('');
  const [checking, setChecking] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [checklist, setChecklist] = useState([false, false, false]);

  const t = getTranslations(uiLang).sentenceProd;
  const aiConfig = useMemo(() => getAiConfig(), []);
  const aiEnabled = aiConfig?.mode !== 'off';

  const missingWords = useMemo(() => {
    const trimmed = sentence.trim();
    if (!trimmed) return targetWords;
    return targetWords.filter((w) => {
      const regex = matchWordInflectionRegex(w.word);
      return !regex.test(trimmed);
    });
  }, [sentence, targetWords]);

  const wordCount = useMemo(
    () => sentence.trim().split(/\s+/).filter(Boolean).length,
    [sentence]
  );

  const canSave = wordCount >= 5 && missingWords.length < targetWords.length;

  const handleCheck = async () => {
    setError('');
    setFeedback(null);
    if (wordCount < 5) {
      setError(t.tooShortWarning);
      return;
    }
    if (missingWords.length > 0) {
      setError(t.missingWordsWarning(missingWords.map((w) => w.word).join(', ')));
      return;
    }

    setChecking(true);
    try {
      const res = await checkSentence({
        targetWords: targetWords.map((w) => ({
          word: w.word,
          meaning: w.meaning || '',
          partOfSpeech: w.partOfSpeech || '',
        })),
        sentence: sentence.trim(),
        uiLang,
      });
      if (res && res.ok !== false) {
        setFeedback(res.data || res);
      } else {
        setFeedback({ zeroCostFallback: true });
      }
    } catch {
      setFeedback({ zeroCostFallback: true });
    } finally {
      setChecking(false);
    }
  };

  const handleSaveContext = async () => {
    if (!canSave || saving) return;
    setSaving(true);
    setError('');
    setSavedNotice(false);
    const trimmed = sentence.trim();
    try {
      for (const w of targetWords) {
        if (!w.id) continue;
        const regex = matchWordInflectionRegex(w.word);
        if (regex.test(trimmed)) {
          const updated = await editWord({
            id: w.id,
            word: w.word,
            meaning: w.meaning,
            context: trimmed,
            partOfSpeech: w.partOfSpeech,
            phonetic: w.phonetic,
            lang,
          });
          onSaved?.(updated || { ...w, context: trimmed });
        }
      }
      setSavedNotice(true);
    } catch (err) {
      setError(t.saveErr(err?.message || ''));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="space-y-5 rounded-2xl border border-stone-200 bg-white p-6 shadow-sm sm:p-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="nw-headword text-xl font-bold text-stone-900">
            {t.title}
          </h2>
          <p className="mt-1 text-sm text-stone-600">{t.subtitle}</p>
        </div>
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            {t.backBtn}
          </button>
        )}
      </div>

      {/* Target words */}
      <div className="space-y-2 rounded-xl border border-stone-200 bg-[#FAF8F4] p-4">
        <p className="text-xs font-semibold tracking-wide text-stone-600 uppercase">
          {t.targetWordsLabel}
        </p>
        <div className="flex flex-wrap gap-2">
          {targetWords.map((w) => {
            const used = !missingWords.some((m) => m.word === w.word);
            return (
              <div
                key={w.id || w.word}
                className={`inline-flex flex-wrap items-center gap-1.5 rounded-xl border px-3 py-1.5 text-sm ${
                  used && sentence.trim()
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                    : 'border-stone-200 bg-white text-stone-900'
                }`}
              >
                <span className="nw-headword font-bold">{w.word}</span>
                <PartOfSpeechBadge
                  partOfSpeech={w.partOfSpeech}
                  uiLang={uiLang}
                  size="sm"
                />
                {w.meaning && (
                  <span className="text-xs text-stone-600">· {w.meaning}</span>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Textarea */}
      <div className="space-y-2">
        <textarea
          rows={3}
          value={sentence}
          onChange={(e) => {
            setSentence(e.target.value);
            setSavedNotice(false);
          }}
          placeholder={t.placeholder}
          className="w-full rounded-xl border border-stone-300 bg-white px-4 py-3 text-sm leading-relaxed text-stone-900 placeholder:text-stone-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20 focus:outline-none"
        />
        {sentence.trim() && missingWords.length > 0 && (
          <p className="text-xs font-medium text-amber-800">
            {t.missingWordsWarning(missingWords.map((w) => w.word).join(', '))}
          </p>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800"
        >
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {/* Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        {aiEnabled ? (
          <button
            type="button"
            disabled={checking || !sentence.trim()}
            onClick={handleCheck}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-4 py-2.5 text-xs font-semibold text-white shadow-xs hover:bg-blue-800 disabled:opacity-50"
          >
            {checking ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Sparkles className="h-4 w-4" aria-hidden="true" />
            )}
            <span>{checking ? t.checking : t.checkAiBtn}</span>
          </button>
        ) : (
          <div />
        )}

        <button
          type="button"
          disabled={!canSave || saving}
          onClick={handleSaveContext}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-900 hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {saving ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <Save className="h-4 w-4" aria-hidden="true" />
          )}
          <span>{saving ? t.saving : t.saveAsContextBtn}</span>
        </button>
      </div>

      {savedNotice && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-900"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
          <span>{t.savedSuccess}</span>
        </div>
      )}

      {/* AI feedback */}
      {feedback && !feedback.zeroCostFallback && (
        <div className="space-y-2.5 rounded-xl border border-blue-200 bg-blue-50/70 p-4 text-sm text-stone-800">
          {feedback.score !== undefined && (
            <p className="nw-tabular text-sm font-bold text-blue-900">
              {t.scoreLabel(feedback.score)}
            </p>
          )}
          {feedback.grammarFeedback && (
            <p className="text-xs leading-relaxed">
              <span className="font-semibold">{t.grammarLabel}</span>{' '}
              {feedback.grammarFeedback}
            </p>
          )}
          {feedback.nuanceFeedback && (
            <p className="text-xs leading-relaxed">
              <span className="font-semibold">{t.nuanceLabel}</span>{' '}
              {feedback.nuanceFeedback}
            </p>
          )}
          {feedback.naturalRewrite && (
            <p className="rounded-lg border border-blue-200 bg-white px-3 py-2 text-xs text-stone-900">
              <span className="font-semibold text-blue-800">{t.rewriteLabel}</span>{' '}
              “{feedback.naturalRewrite}”
            </p>
          )}
        </div>
      )}

      {/* Zero-cost self-checklist */}
      {(!aiEnabled || feedback?.zeroCostFallback) && (
        <div className="space-y-2 rounded-xl border border-stone-200 bg-[#FAF8F4] p-4">
          <p className="text-xs font-bold text-stone-800">{t.selfCheckTitle}</p>
          <ul className="space-y-1.5">
            {t.selfCheckItems.map((item, idx) => (
              <li key={idx}>
                <label className="flex cursor-pointer items-center gap-2 text-xs text-stone-700">
                  <input
                    type="checkbox"
                    checked={Boolean(checklist[idx])}
                    onChange={(e) =>
                      setChecklist((prev) => {
                        const next = [...prev];
                        next[idx] = e.target.checked;
                        return next;
                      })
                    }
                    className="h-4 w-4 rounded border-stone-300 text-blue-700 focus:ring-blue-700"
                  />
                  <span>{item}</span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
