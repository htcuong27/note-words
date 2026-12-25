/**
 * Pure progressive transcript merge & render-windowing helpers for VideoTranscriptView.
 */

export function mergeTranscriptChunk(existingCues = [], incomingCues = []) {
  const byKey = new Map();

  for (let i = 0; i < existingCues.length; i += 1) {
    const cue = existingCues[i];
    if (!cue) continue;
    const key = cue.id || `${Math.round((Number(cue.startSec) || 0) * 100)}:${cue.text || ''}`;
    byKey.set(key, cue);
  }

  for (let i = 0; i < incomingCues.length; i += 1) {
    const cue = incomingCues[i];
    if (!cue) continue;
    const key = cue.id || `${Math.round((Number(cue.startSec) || 0) * 100)}:${cue.text || ''}`;
    byKey.set(key, cue);
  }

  return Array.from(byKey.values()).sort(
    (a, b) => (Number(a.startSec) || 0) - (Number(b.startSec) || 0)
  );
}

export function computeTranscriptRenderWindow(
  totalCues,
  activeCueIndex,
  { before = 55, after = 75, extraBefore = 0, extraAfter = 0 } = {}
) {
  const total = Math.max(0, Math.floor(Number(totalCues) || 0));
  if (total === 0) {
    return { startIdx: 0, endIdx: 0, hasEarlier: false, hasLater: false };
  }
  const maxInitial = before + after + 1;
  if (total <= maxInitial && extraBefore === 0 && extraAfter === 0) {
    return { startIdx: 0, endIdx: total, hasEarlier: false, hasLater: false };
  }
  const center =
    activeCueIndex >= 0 && activeCueIndex < total ? activeCueIndex : 0;
  const startIdx = Math.max(0, center - before - Math.max(0, extraBefore));
  const endIdx = Math.min(total, center + after + 1 + Math.max(0, extraAfter));
  return {
    startIdx,
    endIdx,
    hasEarlier: startIdx > 0,
    hasLater: endIdx < total,
  };
}
