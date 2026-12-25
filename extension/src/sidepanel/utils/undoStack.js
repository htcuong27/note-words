/**
 * Pure bounded Undo / Redo history stack for Battle Mode (max 3 steps).
 *
 * Each action object is caller-defined (e.g., `{ type: 'capture' | 'expand', ... }`).
 * Pushing a new action clears `redoStack` and trims `undoStack` to MAX_UNDO_DEPTH.
 */

export const MAX_UNDO_DEPTH = 3;

export function createUndoState() {
  return {
    undoStack: [],
    redoStack: [],
  };
}

export function pushHistory(state, action, maxDepth = MAX_UNDO_DEPTH) {
  const safeUndo = Array.isArray(state?.undoStack) ? state.undoStack : [];
  const nextUndo = [...safeUndo, action].slice(-Math.max(1, maxDepth));
  return {
    undoStack: nextUndo,
    redoStack: [],
  };
}

export function stepUndo(state, maxDepth = MAX_UNDO_DEPTH) {
  const safeUndo = Array.isArray(state?.undoStack) ? state.undoStack : [];
  const safeRedo = Array.isArray(state?.redoStack) ? state.redoStack : [];
  if (safeUndo.length === 0) {
    return { nextState: { undoStack: safeUndo, redoStack: safeRedo }, action: null };
  }
  const action = safeUndo[safeUndo.length - 1];
  const nextUndo = safeUndo.slice(0, -1);
  const nextRedo = [...safeRedo, action].slice(-Math.max(1, maxDepth));
  return {
    nextState: { undoStack: nextUndo, redoStack: nextRedo },
    action,
  };
}

export function stepRedo(state, maxDepth = MAX_UNDO_DEPTH) {
  const safeUndo = Array.isArray(state?.undoStack) ? state.undoStack : [];
  const safeRedo = Array.isArray(state?.redoStack) ? state.redoStack : [];
  if (safeRedo.length === 0) {
    return { nextState: { undoStack: safeUndo, redoStack: safeRedo }, action: null };
  }
  const action = safeRedo[safeRedo.length - 1];
  const nextRedo = safeRedo.slice(0, -1);
  const nextUndo = [...safeUndo, action].slice(-Math.max(1, maxDepth));
  return {
    nextState: { undoStack: nextUndo, redoStack: nextRedo },
    action,
  };
}
