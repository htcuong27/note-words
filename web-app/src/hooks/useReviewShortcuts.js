import { useEffect } from 'react';
import { RATING } from '../utils/sm2';
import { speakWord } from '../utils/speech';
import { STUDY_MODES } from '../utils/wordFill';

export function useReviewShortcuts({
  currentCard,
  currentLang,
  loading,
  stage,
  studyMode = STUDY_MODES.STANDARD,
  isActive = true,
  disabled = false,
  canUndo = false,
  onFlip,
  onStartPractice,
  onRate,
  onUndo,
  onQuickEdit,
}) {
  useEffect(() => {
    if (!isActive || disabled) return;

    const onKeyDown = (e) => {
      if (loading) return;

      const tag = e.target?.tagName?.toLowerCase();
      const inEditable =
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        e.target?.isContentEditable;

      // Z: Undo last rating within 5s window (works even if queue just emptied)
      if (
        !inEditable &&
        canUndo &&
        onUndo &&
        (e.code === 'KeyZ' || e.key.toLowerCase() === 'z') &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        e.preventDefault();
        onUndo();
        return;
      }

      if (!currentCard) return;

      const isPKey = e.code === 'KeyP' || e.key.toLowerCase() === 'p';

      // Alt+P works everywhere (including inside WordFillPractice inputs)
      if (isPKey && e.altKey && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        speakWord(currentCard.word, currentLang);
        return;
      }

      if (inEditable) {
        return;
      }

      const isInteractiveTarget = tag === 'button' || tag === 'a';

      if (e.code === 'Space' && stage !== 'practice' && !isInteractiveTarget) {
        e.preventDefault();
        onFlip();
        return;
      }

      if (
        e.key === 'Enter' &&
        (stage === 'back' ||
          (stage === 'front' && studyMode === STUDY_MODES.LISTENING)) &&
        !isInteractiveTarget
      ) {
        e.preventDefault();
        onStartPractice();
        return;
      }

      if (isPKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        speakWord(currentCard.word, currentLang);
        return;
      }

      if (
        (e.code === 'KeyE' || e.key.toLowerCase() === 'e') &&
        stage !== 'practice' &&
        onQuickEdit &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        e.preventDefault();
        onQuickEdit();
        return;
      }

      if (stage === 'rate') {
        if (e.key === '1') {
          e.preventDefault();
          onRate(RATING.AGAIN);
        } else if (e.key === '2') {
          e.preventDefault();
          onRate(RATING.HARD);
        } else if (e.key === '3') {
          e.preventDefault();
          onRate(RATING.GOOD);
        } else if (e.key === '4') {
          e.preventDefault();
          onRate(RATING.EASY);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    currentCard,
    currentLang,
    loading,
    stage,
    studyMode,
    isActive,
    disabled,
    canUndo,
    onFlip,
    onStartPractice,
    onRate,
    onUndo,
    onQuickEdit,
  ]);
}
