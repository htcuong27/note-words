import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Eye,
  Lightbulb,
  Play,
  Sparkles,
  Volume2,
} from 'lucide-react';
import {
  buildZeroCostPassage,
  computePassageWordRating,
  getFillableIndices,
  getMinHiddenChars,
  validateAiPassage,
} from '../utils/clozePassage';
import { calculateSM2, RATING } from '../../utils/sm2';
import { speakWord } from '../../utils/speech';
import { formatTimestamp } from '../i18n';

function buildMaskedDisplay(surfaceForm, revealedSet) {
  const chars = Array.from(String(surfaceForm || ''));
  return chars
    .map((ch, idx) => {
      if (!/[\p{L}\p{N}]/u.test(ch)) return ch;
      return revealedSet.has(idx) ? ch : '•';
    })
    .join('');
}

export default function BattleForgeView({
  loot,
  topic,
  tabId,
  sheetLang,
  uiLang,
  t,
  onBack,
  onClearLoot,
  onJumpToVideoTime,
}) {
  const targetWords = useMemo(() => {
    const seen = new Set();
    const out = [];
    for (const item of loot || []) {
      const k = String(item?.word || '').trim().toLowerCase();
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push(item);
      if (out.length >= 10) break;
    }
    return out;
  }, [loot]);

  const zeroCostPassage = useMemo(
    () => buildZeroCostPassage(targetWords),
    [targetWords]
  );

  const [passage, setPassage] = useState(zeroCostPassage);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiNote, setAiNote] = useState('');

  const [inputs, setInputs] = useState({});
  const [slotStatus, setSlotStatus] = useState({}); // { [idx]: 'correct' | 'wrong' | 'gaveUp' }
  const [hintsBySlot, setHintsBySlot] = useState({}); // { [idx]: number[] }
  const [wrongAttempts, setWrongAttempts] = useState({}); // { [idx]: number }
  const [hintLockNotice, setHintLockNotice] = useState('');
  const [ratings, setRatings] = useState({});
  const [savingSm2, setSavingSm2] = useState(false);
  const [savedSm2Done, setSavedSm2Done] = useState(false);

  const resetProgress = (nextPassage) => {
    setPassage(nextPassage);
    setInputs({});
    setSlotStatus({});
    setHintsBySlot({});
    setWrongAttempts({});
    setHintLockNotice('');
    setRatings({});
    setSavedSm2Done(false);
  };

  const handleGenerateAi = async () => {
    if (aiLoading || targetWords.length === 0) return;
    setAiLoading(true);
    setAiNote('');
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'BATTLE_GENERATE_AI_PASSAGE',
        tabId,
        payload: {
          words: targetWords.map((w) => ({
            word: w.word,
            meaning: w.meaning || '',
            partOfSpeech: w.partOfSpeech || '',
          })),
          topic: String(topic || '').slice(0, 100),
          level: 'B2',
          uiLang,
        },
      });
      if (res?.ok && res.data) {
        const check = validateAiPassage(res.data, targetWords);
        if (check.valid && check.passage) {
          // Preserve video timestamps & phonetics from targetWords
          check.passage.slots = check.passage.slots.map((slot, i) => ({
            ...slot,
            phonetic: targetWords[i]?.phonetic || slot.phonetic || '',
            sourceType: targetWords[i]?.sourceType || 'article',
            timestampSec: targetWords[i]?.timestampSec ?? null,
          }));
          resetProgress(check.passage);
          return;
        }
      }
      setAiNote(t.forgeAiFallbackNote);
    } catch {
      setAiNote(t.forgeAiFallbackNote);
    } finally {
      setAiLoading(false);
    }
  };

  const allDone =
    passage.slots.length > 0 &&
    passage.slots.every(
      (s) => slotStatus[s.index] === 'correct' || slotStatus[s.index] === 'gaveUp'
    );

  const handleHintSlot = (slot) => {
    const fillable = getFillableIndices(slot.surfaceForm);
    const minHidden = getMinHiddenChars(fillable.length);
    const revealed = new Set(hintsBySlot[slot.index] || []);
    const remainingHidden = fillable.filter((i) => !revealed.has(i));

    if (remainingHidden.length <= minHidden) {
      setHintLockNotice(t.forgeHintLocked(minHidden));
      // Tier 2 non-letter clue: automatically speak word gently
      speakWord(slot.word, sheetLang || 'English', { rate: 0.72 });
      return;
    }

    setHintLockNotice('');
    const revealIdx = remainingHidden[0];
    setHintsBySlot((prev) => ({
      ...prev,
      [slot.index]: [...(prev[slot.index] || []), revealIdx],
    }));
  };

  const handleCheckSlot = (slot) => {
    const typed = String(inputs[slot.index] || '').trim().toLowerCase();
    const expectedSurface = String(slot.surfaceForm || '').trim().toLowerCase();
    const expectedBase = String(slot.word || '').trim().toLowerCase();

    if (typed && (typed === expectedSurface || typed === expectedBase)) {
      const wrongs = wrongAttempts[slot.index] || 0;
      const hints = (hintsBySlot[slot.index] || []).length;
      const suggested = computePassageWordRating({
        wrongAttempts: wrongs,
        hintsUsed: hints,
        gaveUp: false,
      });
      setSlotStatus((prev) => ({ ...prev, [slot.index]: 'correct' }));
      setRatings((prev) => ({ ...prev, [slot.index]: suggested }));
      speakWord(slot.word, sheetLang || 'English');
    } else {
      setSlotStatus((prev) => ({ ...prev, [slot.index]: 'wrong' }));
      setWrongAttempts((prev) => ({
        ...prev,
        [slot.index]: (prev[slot.index] || 0) + 1,
      }));
    }
  };

  const handleGiveUpSlot = (slot) => {
    setInputs((prev) => ({ ...prev, [slot.index]: slot.surfaceForm }));
    setSlotStatus((prev) => ({ ...prev, [slot.index]: 'gaveUp' }));
    setRatings((prev) => ({ ...prev, [slot.index]: RATING.AGAIN }));
  };

  const handleSaveSm2 = async () => {
    if (savingSm2 || savedSm2Done) return;
    setSavingSm2(true);
    try {
      const tasks = passage.slots.map((slot, i) => {
        const wordObj = targetWords[i];
        if (!wordObj?.id) return Promise.resolve();
        const quality = ratings[slot.index] || RATING.GOOD;
        const sm2 = calculateSM2(wordObj, quality);
        return chrome.runtime
          .sendMessage({
            type: 'REVIEW_WORD',
            payload: {
              lang: sheetLang || 'English',
              id: wordObj.id,
              word: wordObj.word,
              repetition: sm2.repetition,
              interval: sm2.interval,
              easeFactor: sm2.easeFactor,
              nextReviewDate: sm2.nextReviewDate,
              lastReviewedAt: sm2.lastReviewedAt,
              quality,
            },
          })
          .catch(() => {});
      });
      await Promise.all(tasks);
      setSavedSm2Done(true);
    } finally {
      setSavingSm2(false);
    }
  };

  const paragraphs = useMemo(() => {
    const out = [];
    let current = [];
    for (const seg of passage.segments) {
      if (seg.type === 'text' && seg.value.includes('\n')) {
        const parts = seg.value.split(/\n+/);
        parts.forEach((p, idx) => {
          if (idx > 0 && current.length > 0) {
            out.push(current);
            current = [];
          }
          if (p) current.push({ type: 'text', value: p });
        });
      } else {
        current.push(seg);
      }
    }
    if (current.length > 0) out.push(current);
    return out;
  }, [passage.segments]);

  const rateButtons = [
    { q: RATING.AGAIN, label: t.rateAgain, cls: 'hover:bg-rose-50 hover:text-rose-800' },
    { q: RATING.HARD, label: t.rateHard, cls: 'hover:bg-amber-50 hover:text-amber-800' },
    { q: RATING.GOOD, label: t.rateGood, cls: 'hover:bg-blue-50 hover:text-blue-800' },
    { q: RATING.EASY, label: t.rateEasy, cls: 'hover:bg-emerald-50 hover:text-emerald-800' },
  ];

  return (
    <div className="flex flex-col gap-3">
      {/* Forge toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-stone-200 bg-white px-2 py-1 text-[11px] font-semibold text-stone-700 hover:bg-stone-50"
        >
          <ArrowLeft className="h-3 w-3" aria-hidden="true" />
          {t.forgeBack}
        </button>

        <div className="flex items-center gap-1">
          {passage.source === 'ai' ? (
            <button
              type="button"
              onClick={() => resetProgress(zeroCostPassage)}
              className="cursor-pointer rounded-lg border border-stone-200 bg-white px-2 py-1 text-[11px] font-semibold text-stone-700 hover:bg-stone-50"
            >
              {t.forgeZeroCostBtn}
            </button>
          ) : (
            <button
              type="button"
              onClick={handleGenerateAi}
              disabled={aiLoading}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-bold text-blue-800 hover:bg-blue-100 disabled:opacity-60"
            >
              <Sparkles className="h-3 w-3" aria-hidden="true" />
              {aiLoading ? t.forgeAiLoading : t.forgeAiBtn}
            </button>
          )}
        </div>
      </div>

      {aiNote && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900">
          {aiNote}
        </p>
      )}

      {hintLockNotice && (
        <p className="rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-[11px] font-medium text-blue-900">
          {hintLockNotice}
        </p>
      )}

      {/* Passage card */}
      <div className="rounded-xl border border-stone-200 bg-white p-3 text-[13px] leading-relaxed text-stone-800 shadow-2xs">
        <h2 className="nw-headword mb-2 text-sm font-bold text-stone-900">
          {t.forgeTitle}
        </h2>
        <div className="flex flex-col gap-2.5">
          {paragraphs.map((segs, pIdx) => (
            <p key={pIdx} className="leading-7">
              {segs.map((seg, sIdx) => {
                if (seg.type === 'text') return <span key={sIdx}>{seg.value}</span>;
                const slot = passage.slots[seg.slotIndex];
                if (!slot) return null;
                const st = slotStatus[slot.index];
                const resolved = st === 'correct' || st === 'gaveUp';
                return (
                  <span
                    key={sIdx}
                    className={`mx-0.5 inline-flex items-center rounded-md px-1.5 py-0.5 font-mono text-[12px] font-bold ${
                      st === 'correct'
                        ? 'bg-emerald-100 text-emerald-900'
                        : st === 'gaveUp'
                          ? 'bg-rose-100 text-rose-900'
                          : st === 'wrong'
                            ? 'bg-amber-100 text-amber-900 ring-1 ring-amber-400'
                            : 'bg-blue-50 text-blue-800 ring-1 ring-blue-200'
                    }`}
                  >
                    {resolved ? slot.surfaceForm : t.forgeBlankPlaceholder(slot.index)}
                  </span>
                );
              })}
            </p>
          ))}
        </div>

        {passage.translation && (
          <details className="mt-2.5 border-t border-stone-100 pt-2 text-[11px] text-stone-600">
            <summary className="cursor-pointer font-semibold text-stone-700">
              {t.forgeTranslation}
            </summary>
            <p className="mt-1 leading-relaxed">{passage.translation}</p>
          </details>
        )}
      </div>

      {/* Interactive blank controls */}
      {!allDone && (
        <div className="flex flex-col gap-2">
          {passage.slots.map((slot) => {
            const st = slotStatus[slot.index];
            if (st === 'correct' || st === 'gaveUp') return null;
            const revealedSet = new Set(hintsBySlot[slot.index] || []);
            const hasHint = revealedSet.size > 0;
            const isVideo =
              slot.sourceType === 'video' &&
              slot.timestampSec !== null &&
              slot.timestampSec !== undefined;

            return (
              <div
                key={slot.index}
                className="rounded-xl border border-stone-200 bg-white p-2.5 shadow-2xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded bg-blue-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-blue-800">
                      #{slot.index + 1}
                    </span>
                    {slot.partOfSpeech && (
                      <span className="font-mono text-[10px] text-stone-500">
                        ({slot.partOfSpeech.split(/[,;/|]+/)[0].trim()})
                      </span>
                    )}
                    {slot.meaning && (
                      <span className="text-[11px] font-semibold text-stone-700">
                        {slot.meaning}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1">
                    {isVideo && (
                      <button
                        type="button"
                        onClick={() => onJumpToVideoTime?.(slot.timestampSec)}
                        className="nw-tabular inline-flex cursor-pointer items-center gap-0.5 rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-700"
                      >
                        <Play className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
                        {formatTimestamp(slot.timestampSec)}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => speakWord(slot.word, sheetLang || 'English', { rate: 0.72 })}
                      title={t.pronounceTooltip(slot.word)}
                      className="cursor-pointer rounded p-1 text-blue-700 hover:bg-blue-50"
                    >
                      <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {hasHint && (
                  <p className="mt-1 font-mono text-xs tracking-wider text-blue-800">
                    {buildMaskedDisplay(slot.surfaceForm, revealedSet)}
                  </p>
                )}

                <div className="mt-2 flex items-center gap-1.5">
                  <input
                    type="text"
                    value={inputs[slot.index] || ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      setInputs((prev) => ({ ...prev, [slot.index]: val }));
                      if (slotStatus[slot.index] === 'wrong') {
                        setSlotStatus((prev) => ({ ...prev, [slot.index]: undefined }));
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleCheckSlot(slot);
                    }}
                    placeholder={buildMaskedDisplay(slot.surfaceForm, revealedSet)}
                    className={`min-w-0 flex-1 rounded-lg border px-2.5 py-1.5 text-xs outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 ${
                      st === 'wrong'
                        ? 'border-amber-400 bg-amber-50'
                        : 'border-stone-200 bg-stone-50'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => handleCheckSlot(slot)}
                    className="cursor-pointer rounded-lg bg-blue-700 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-blue-800"
                  >
                    {t.forgeCheckBtn}
                  </button>
                </div>

                <div className="mt-1.5 flex items-center justify-between text-[10px]">
                  <button
                    type="button"
                    onClick={() => handleHintSlot(slot)}
                    className="inline-flex cursor-pointer items-center gap-1 font-semibold text-amber-700 hover:underline"
                  >
                    <Lightbulb className="h-3 w-3" aria-hidden="true" />
                    {t.forgeHintBtn}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleGiveUpSlot(slot)}
                    className="inline-flex cursor-pointer items-center gap-1 font-medium text-stone-500 hover:text-stone-800 hover:underline"
                  >
                    <Eye className="h-3 w-3" aria-hidden="true" />
                    {t.forgeShowAnswerBtn}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Completion & editable SM-2 summary */}
      {allDone && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3">
          <div className="flex items-center gap-2 text-emerald-900">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" />
            <h3 className="text-xs font-bold">{t.forgeCompleteTitle}</h3>
          </div>
          <p className="mt-0.5 text-[11px] text-emerald-800/90">
            {t.forgeCompleteDesc}
          </p>

          <div className="mt-2.5 flex flex-col gap-1.5">
            {passage.slots.map((slot) => {
              const currQ = ratings[slot.index] || RATING.GOOD;
              return (
                <div
                  key={slot.index}
                  className="flex items-center justify-between gap-2 rounded-lg bg-white px-2.5 py-1.5 ring-1 ring-emerald-200/80"
                >
                  <span className="nw-headword truncate text-xs font-bold text-stone-900">
                    {slot.word}
                  </span>
                  <div className="flex shrink-0 items-center gap-0.5">
                    {rateButtons.map((rb) => (
                      <button
                        key={rb.q}
                        type="button"
                        onClick={() =>
                          setRatings((prev) => ({ ...prev, [slot.index]: rb.q }))
                        }
                        className={`cursor-pointer rounded px-1.5 py-0.5 text-[10px] font-bold transition-colors ${
                          currQ === rb.q
                            ? 'bg-blue-700 text-white'
                            : `bg-stone-100 text-stone-600 ${rb.cls}`
                        }`}
                      >
                        {rb.label}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="mt-3 flex items-center gap-2">
            {savedSm2Done ? (
              <div className="flex flex-1 items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-emerald-800">
                  {t.forgeSavedSm2Done}
                </span>
                <button
                  type="button"
                  onClick={onClearLoot}
                  className="cursor-pointer rounded-lg bg-emerald-700 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-800"
                >
                  {t.forgeNewSessionBtn}
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={handleSaveSm2}
                disabled={savingSm2}
                className="w-full cursor-pointer rounded-lg bg-blue-700 py-1.5 text-xs font-bold text-white hover:bg-blue-800 disabled:opacity-60"
              >
                {savingSm2 ? t.forgeSavingSm2 : t.forgeSaveSm2Btn}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
