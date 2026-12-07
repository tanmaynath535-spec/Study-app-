import type { StudyFile } from '../types/models';

export const LONG_PRESS_DELAY_MS = 500;
export const LONG_PRESS_MOVE_THRESHOLD_PX = 8;
export const DELETE_UNDO_TIMEOUT_MS = 6000;

export function hasExceededMoveThreshold(
  startX: number,
  startY: number,
  currX: number,
  currY: number,
  thresholdPx: number = LONG_PRESS_MOVE_THRESHOLD_PX
): boolean {
  const dx = currX - startX;
  const dy = currY - startY;
  return dx * dx + dy * dy > thresholdPx * thresholdPx;
}

export function formatDeleteConfirmMessage(name: string): string {
  const safe = name.trim() || 'this item';
  return `Delete "${safe}"? This also deletes everything inside it and cannot be undone.`;
}

export interface ShortcutTargetResolution {
  status: 'linked' | 'latest' | 'missing' | 'empty';
  file: StudyFile | null;
}

export function computeShortcutTargetState(
  shortcutFileId: string | undefined,
  activeFiles: StudyFile[]
): ShortcutTargetResolution {
  if (shortcutFileId && shortcutFileId.trim().length > 0) {
    const found = activeFiles.find((f) => f.id === shortcutFileId) ?? null;
    if (found) return { status: 'linked', file: found };
    return { status: 'missing', file: null };
  }
  const latest = activeFiles[0] ?? null;
  if (latest) return { status: 'latest', file: latest };
  return { status: 'empty', file: null };
}

export interface SheetViewportMetrics {
  maxHeightPx: number;
  keyboardOffsetPx: number;
}

export function computeBottomSheetMetrics(
  viewportHeight: number,
  windowInnerHeight: number,
  viewportOffsetTop = 0,
  maxViewportRatio = 0.85
): SheetViewportMetrics {
  const safeWinH = Math.max(320, windowInnerHeight || viewportHeight || 640);
  const safeVvH = Math.max(200, Math.min(safeWinH, viewportHeight || safeWinH));
  const rawBottomGap = Math.max(0, Math.round(safeWinH - (safeVvH + Math.max(0, viewportOffsetTop))));
  const keyboardOpen = rawBottomGap > 80;
  const keyboardOffsetPx = keyboardOpen ? rawBottomGap : 0;
  const capFromRatio = Math.floor(safeWinH * maxViewportRatio);
  const capFromVisible = Math.floor(safeVvH - 16);
  const maxHeightPx = Math.max(200, Math.min(capFromRatio, capFromVisible));
  return {
    maxHeightPx,
    keyboardOffsetPx,
  };
}
