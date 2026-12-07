import type {
  AppSettings,
  EditorTool,
  PageTurnDirection,
  ReadingMode,
  StudyFile,
} from '../types/models';

export const EDGE_ZONE_MIN_PX = 28;
export const EDGE_ZONE_MAX_PX = 64;
export const DRAW_BEZEL_PX = 28;
export const TURN_HALFWAY_THRESHOLD = 0.45;
export const TURN_FLICK_VELOCITY = 0.42; // progress units per second normalized threshold -> dx px/ms

export function resolveFileReadingMode(
  file: Pick<StudyFile, 'kind' | 'readingMode'>,
  settings?: Pick<AppSettings, 'defaultNotebookReadingMode' | 'defaultDocumentReadingMode'>
): ReadingMode {
  if (file.readingMode === 'scroll' || file.readingMode === 'pageTurn') {
    return file.readingMode;
  }
  if (file.kind === 'notebook') {
    return settings?.defaultNotebookReadingMode === 'scroll' ? 'scroll' : 'pageTurn';
  }
  return settings?.defaultDocumentReadingMode === 'pageTurn' ? 'pageTurn' : 'scroll';
}

export function isSpreadLayout(viewportWidth: number, viewportHeight: number): boolean {
  if (!Number.isFinite(viewportWidth) || !Number.isFinite(viewportHeight)) return false;
  return viewportWidth >= 820 && viewportWidth > viewportHeight * 1.04;
}

/**
 * Returns the page indices currently displayed in a spread (2 pages in landscape/large screen, 1 in portrait).
 * In RTL mode, swaps display order [rightLeaf, leftLeaf] visually while keeping canonical 0-based page indices.
 */
export function getSpreadPageIndices(
  anchorIdx: number,
  totalPages: number,
  isSpread: boolean
): number[] {
  if (totalPages <= 0) return [];
  const clamped = Math.max(0, Math.min(totalPages - 1, Math.floor(anchorIdx)));
  if (!isSpread || totalPages === 1) return [clamped];
  const base = clamped - (clamped % 2);
  const next = base + 1;
  return next < totalPages ? [base, next] : [base];
}

export function getDisplaySpreadSlots(
  indices: number[],
  direction: PageTurnDirection
): { leftIdx: number | null; rightIdx: number | null } {
  if (indices.length === 0) return { leftIdx: null, rightIdx: null };
  if (indices.length === 1) {
    return direction === 'rtl'
      ? { leftIdx: null, rightIdx: indices[0] }
      : { leftIdx: indices[0], rightIdx: null };
  }
  return direction === 'rtl'
    ? { leftIdx: indices[1], rightIdx: indices[0] }
    : { leftIdx: indices[0], rightIdx: indices[1] };
}

/**
 * Returns sorted unique page indices that must stay mounted & rendered in Page Turn mode:
 * current spread + 1 previous + 1 next spread/page, keeping memory strictly bounded.
 */
export function getVisibleWindowIndices(
  anchorIdx: number,
  totalPages: number,
  isSpread: boolean
): number[] {
  if (totalPages <= 0) return [];
  const clamped = Math.max(0, Math.min(totalPages - 1, Math.floor(anchorIdx)));
  const step = isSpread ? 2 : 1;
  const set = new Set<number>();
  for (const baseOffset of [-step, 0, step]) {
    const spread = getSpreadPageIndices(
      Math.max(0, Math.min(totalPages - 1, clamped + baseOffset)),
      totalPages,
      isSpread
    );
    for (const i of spread) set.add(i);
  }
  return Array.from(set).sort((a, b) => a - b);
}

/**
 * Computes normalized turn step delta (+1 forward, -1 backward) for a left/right edge action given direction.
 */
export function getTurnDeltaForSide(
  side: 'left' | 'right',
  direction: PageTurnDirection,
  isSpread: boolean
): -1 | 1 {
  const step = isSpread ? 2 : 1;
  void step;
  if (direction === 'rtl') {
    return side === 'left' ? 1 : -1;
  }
  return side === 'right' ? 1 : -1;
}

export function getStepTargetPageIndex(
  currentIdx: number,
  deltaSign: -1 | 1,
  totalPages: number,
  isSpread: boolean
): { nextIdx: number; hitBoundary: boolean } {
  if (totalPages <= 0) return { nextIdx: 0, hitBoundary: true };
  const clamped = Math.max(0, Math.min(totalPages - 1, currentIdx));
  if (!isSpread) {
    const candidate = clamped + deltaSign;
    if (candidate < 0 || candidate >= totalPages) {
      return { nextIdx: clamped, hitBoundary: true };
    }
    return { nextIdx: candidate, hitBoundary: false };
  }
  const base = clamped - (clamped % 2);
  const candidateBase = base + deltaSign * 2;
  if (candidateBase < 0 || candidateBase >= totalPages) {
    return { nextIdx: base, hitBoundary: true };
  }
  return { nextIdx: candidateBase, hitBoundary: false };
}

/**
 * Determines whether a dragged page turn should complete or spring back.
 * progress: 0..1 (absolute turn amount toward target page)
 * velocityPxPerMs: pointer horizontal velocity in screen px/ms
 * dragSign: -1 when swiping left, +1 when swiping right
 */
export function shouldCompleteTurn(
  progress: number,
  velocityPxPerMs: number,
  dragSign: -1 | 1
): boolean {
  if (progress >= TURN_HALFWAY_THRESHOLD) return true;
  const alignedVelocity = velocityPxPerMs * dragSign;
  return progress >= 0.12 && alignedVelocity >= TURN_FLICK_VELOCITY;
}

/**
 * Spring step for smooth rAF settling / corner bounce (no overshoot jitter).
 */
export function stepSpring(
  value: number,
  target: number,
  velocity: number,
  dtMs: number,
  stiffness = 280,
  damping = 28
): { value: number; velocity: number; settled: boolean } {
  const dt = Math.min(0.032, Math.max(0.001, dtMs / 1000));
  const force = (target - value) * stiffness;
  const nextVel = (velocity + force * dt) * Math.max(0, 1 - damping * dt);
  const nextVal = value + nextVel * dt;
  const settled = Math.abs(target - nextVal) < 0.002 && Math.abs(nextVel) < 0.02;
  return settled
    ? { value: target, velocity: 0, settled: true }
    : { value: nextVal, velocity: nextVel, settled: false };
}

export function detectEdgeZone(
  localX: number,
  containerWidth: number,
  bezelWidth = 52
): 'left' | 'right' | 'center' {
  if (containerWidth <= 0) return 'center';
  const clampedEdge = Math.max(EDGE_ZONE_MIN_PX, Math.min(EDGE_ZONE_MAX_PX, bezelWidth));
  if (localX <= clampedEdge) return 'left';
  if (localX >= containerWidth - clampedEdge) return 'right';
  return 'center';
}

export function computeCurlLighting(progress: number): {
  underShadowOpacity: number;
  foldSheenOpacity: number;
  spineShadowOpacity: number;
  cornerLiftDeg: number;
  stickySwayDeg: number;
} {
  const p = Math.max(0, Math.min(1, progress));
  const bell = Math.sin(p * Math.PI);
  return {
    underShadowOpacity: Number((0.46 * bell).toFixed(3)),
    foldSheenOpacity: Number((0.35 * bell).toFixed(3)),
    spineShadowOpacity: Number((0.28 + 0.22 * bell).toFixed(3)),
    cornerLiftDeg: Number((bell * 6.5).toFixed(2)),
    stickySwayDeg: Number((bell * 3.8).toFixed(2)),
  };
}

export type PageTurnGestureAction =
  | 'page_turn_drag'
  | 'pan_zoomed'
  | 'draw_or_edit'
  | 'ignore';

export interface PageTurnGestureInput {
  tool: EditorTool;
  pointerType: string;
  fingerDraws: boolean;
  zoom: number;
  localX: number;
  viewportWidth: number;
  hitInteractiveItem: boolean;
  atLeftPanLimit: boolean;
  atRightPanLimit: boolean;
  swipeDx: number; // negative = swiping left, positive = swiping right
}

/**
 * Arbitrates cleanly between drawing/editing, zoomed panning, and edge/swipe page turning
 * so writing, sticky-note dragging, and zoomed panning never turn pages by accident.
 */
export function classifyPageTurnGesture(input: PageTurnGestureInput): PageTurnGestureAction {
  const isTouch = input.pointerType === 'touch';
  const isDrawingOrTextTool =
    input.tool === 'pen' ||
    input.tool === 'smartPen' ||
    input.tool === 'eraser' ||
    input.tool === 'text';

  if (input.tool === 'edit' && input.hitInteractiveItem) {
    return 'draw_or_edit';
  }

  // Stylus always draws when drawing tool active
  if (input.pointerType === 'pen' && isDrawingOrTextTool) {
    return 'draw_or_edit';
  }

  // Outer thin bezel always allows explicit edge swipe/tap to turn a page (unless zoomed mid-page pan)
  const inOuterBezel = input.localX <= DRAW_BEZEL_PX || input.localX >= input.viewportWidth - DRAW_BEZEL_PX;

  if (input.zoom > 1.02) {
    if (isDrawingOrTextTool && (!isTouch || input.fingerDraws) && !inOuterBezel) {
      return 'draw_or_edit';
    }
    const wantsLeftSwipe = input.swipeDx < 0;
    const wantsRightSwipe = input.swipeDx > 0;
    const canTurnFromEdge =
      inOuterBezel &&
      ((wantsLeftSwipe && input.atRightPanLimit) || (wantsRightSwipe && input.atLeftPanLimit));
    return canTurnFromEdge ? 'page_turn_drag' : 'pan_zoomed';
  }

  if (isDrawingOrTextTool) {
    // Palm rejection: touch when fingerDraws=false turns pages; otherwise finger/mouse draws in center and only edge turns
    if (isTouch && !input.fingerDraws) {
      return 'page_turn_drag';
    }
    return inOuterBezel ? 'page_turn_drag' : 'draw_or_edit';
  }

  if (input.tool === 'select') {
    return inOuterBezel ? 'page_turn_drag' : 'draw_or_edit';
  }

  // Hand or Edit empty space turns pages cleanly
  return 'page_turn_drag';
}
