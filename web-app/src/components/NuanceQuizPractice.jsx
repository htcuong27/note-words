import { useMemo, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  RotateCcw,
  X,
  XCircle,
} from 'lucide-react';
import { matchWordInflectionRegex } from '../utils/clozePassage';
import { getTranslations } from '../utils/i18n';

function buildFallbackQuestions(words) {
  if (!Array.isArray(words) || words.length < 2) return [];
  const withContext = words.filter((w) => String(w.context || '').trim().length > 0);
  if (withContext.length < 2) return [];

  return withContext.slice(0, 5).map((target) => {
    const regex = matchWordInflectionRegex(target.word);
    const blanked = String(target.context).replace(regex, '______');
    const sentence =
      blanked === target.context
        ? `${target.context} (Hint: ${target.meaning || '...'})`
        : blanked;

    const options = words
      .map((w) => w.word)
      .filter(Boolean)
      .slice(0, 4);
    if (!options.includes(target.word)) {
      options[0] = target.word;
    }
    // Deterministic shuffle per word length
    const shuffled = [...options].sort((a, b) => a.localeCompare(b));

    return {
      sentence,
      options: shuffled,
      answer: target.word,
      explanation: target.meaning
        ? `${target.word}: ${target.meaning}`
        : `${target.word}`,
    };
  });
}

export default function NuanceQuizPractice({
  words = [],
  aiQuestions = [],
  uiLang = 'vi',
  onClose,
}) {
  const t = getTranslations(uiLang).nuance;

  const questions = useMemo(() => {
    if (Array.isArray(aiQuestions) && aiQuestions.length > 0) {
      return aiQuestions.map((q) => ({
        sentence: q.sentence || q.question || '',
        options: Array.isArray(q.options) ? q.options : [],
        answer: q.answer || q.correctWord || '',
        explanation: q.explanation || '',
      }));
    }
    return buildFallbackQuestions(words);
  }, [aiQuestions, words]);

  const [index, setIndex] = useState(0);
  const [selected, setSelected] = useState(null);
  const [score, setScore] = useState(0);
  const [finished, setFinished] = useState(false);

  const current = questions[index] || null;

  const handleSelect = (opt) => {
    if (selected !== null || !current) return;
    setSelected(opt);
    if (
      String(opt).trim().toLowerCase() ===
      String(current.answer).trim().toLowerCase()
    ) {
      setScore((s) => s + 1);
    }
  };

  const handleNext = () => {
    if (index + 1 >= questions.length) {
      setFinished(true);
    } else {
      setIndex((i) => i + 1);
      setSelected(null);
    }
  };

  const handleRetry = () => {
    setIndex(0);
    setSelected(null);
    setScore(0);
    setFinished(false);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t.quizTitle}
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/45 p-3 backdrop-blur-[2px] sm:p-6"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div className="w-full max-w-xl rounded-2xl border border-stone-200 bg-white p-6 shadow-xl">
        <div className="flex items-center justify-between gap-2 border-b border-stone-200 pb-3">
          <div>
            <h2 className="nw-headword text-lg font-bold text-stone-900">
              {t.quizTitle}
            </h2>
            {!finished && questions.length > 0 && (
              <p className="nw-tabular text-xs font-medium text-stone-600">
                {t.quizProgress(index + 1, questions.length)}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.closeAria}
            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-stone-200 text-stone-600 hover:bg-stone-100 hover:text-stone-900"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {questions.length === 0 ? (
          <div className="py-8 text-center">
            <p className="text-sm text-stone-600">{t.quizEmpty}</p>
            <button
              type="button"
              onClick={onClose}
              className="mt-4 inline-flex cursor-pointer items-center rounded-xl border border-stone-300 px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
            >
              {t.quizClose}
            </button>
          </div>
        ) : finished ? (
          <div className="py-8 text-center">
            <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-600" aria-hidden="true" />
            <p className="nw-headword mt-3 text-xl font-bold text-stone-900">
              {t.quizScore(score, questions.length)}
            </p>
            <div className="mt-5 flex justify-center gap-2.5">
              <button
                type="button"
                onClick={handleRetry}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                {t.quizRetry}
              </button>
              <button
                type="button"
                onClick={onClose}
                className="inline-flex cursor-pointer items-center rounded-xl bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
              >
                {t.quizClose}
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-5 space-y-4">
            <p className="rounded-xl border border-stone-200 bg-[#FAF8F4] px-4 py-4 text-base leading-relaxed font-medium text-stone-900">
              {current.sentence}
            </p>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {current.options.map((opt) => {
                const isSelected = selected === opt;
                const isAnswer =
                  String(opt).trim().toLowerCase() ===
                  String(current.answer).trim().toLowerCase();

                let style =
                  'border-stone-200 bg-white text-stone-800 hover:border-blue-300 hover:bg-blue-50';
                if (selected !== null) {
                  if (isAnswer) {
                    style = 'border-emerald-300 bg-emerald-50 text-emerald-900 font-bold';
                  } else if (isSelected) {
                    style = 'border-rose-300 bg-rose-50 text-rose-900';
                  } else {
                    style = 'border-stone-200 bg-stone-50 text-stone-500 opacity-75';
                  }
                }

                return (
                  <button
                    key={opt}
                    type="button"
                    disabled={selected !== null}
                    onClick={() => handleSelect(opt)}
                    className={`flex cursor-pointer items-center justify-between rounded-xl border px-4 py-3 text-left text-sm font-semibold transition-colors disabled:cursor-default ${style}`}
                  >
                    <span className="nw-headword">{opt}</span>
                    {selected !== null && isAnswer && (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
                    )}
                    {selected !== null && isSelected && !isAnswer && (
                      <XCircle className="h-4 w-4 shrink-0 text-rose-600" aria-hidden="true" />
                    )}
                  </button>
                );
              })}
            </div>

            {selected !== null && (
              <div className="space-y-3 rounded-xl border border-stone-200 bg-[#FDFBF7] p-3.5 text-xs">
                <p
                  className={`font-bold ${
                    String(selected).trim().toLowerCase() ===
                    String(current.answer).trim().toLowerCase()
                      ? 'text-emerald-800'
                      : 'text-rose-800'
                  }`}
                >
                  {String(selected).trim().toLowerCase() ===
                  String(current.answer).trim().toLowerCase()
                    ? t.quizCorrect
                    : t.quizWrong}
                </p>
                {current.explanation && (
                  <p className="leading-relaxed text-stone-700">
                    <span className="font-semibold">{t.quizExplanation}</span>{' '}
                    {current.explanation}
                  </p>
                )}
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleNext}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
                  >
                    <span>
                      {index + 1 >= questions.length ? t.quizFinish : t.quizNext}
                    </span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
