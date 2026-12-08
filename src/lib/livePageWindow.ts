import type { ReadingMode, StudyPage } from '../types/models';

export const LIVE_WINDOW_RADIUS = 2; // 2 before + current + 2 after = 5 pages in single-page view

export interface LiveWindowOptions {
  readingMode: ReadingMode;
  isSpread: boolean;
  radius?: number;
}

/**
 * Computes the exact bounded set of page indices that may stay mounted/active:
 * - Scroll mode or single-page Page Turn: [anchor - 2 .. anchor + 2] (max 5 pages)
 * - Two-page spread Page Turn: visible spread [base, base+1] plus 2 pages on each side (max 6 pages)
 */
export function computeLivePageWindow(
  anchorIdx: number,
  totalPages: number,
  options: LiveWindowOptions
): number[] {
  if (totalPages <= 0) return [];
  const radius = Math.max(1, options.radius ?? LIVE_WINDOW_RADIUS);
  const clamped = Math.max(0, Math.min(totalPages - 1, Math.floor(anchorIdx)));

  if (options.readingMode === 'pageTurn' && options.isSpread && totalPages > 1) {
    const base = clamped - (clamped % 2);
    const right = Math.min(totalPages - 1, base + 1);
    const start = Math.max(0, base - radius);
    const end = Math.min(totalPages - 1, right + radius);
    const out: number[] = [];
    for (let i = start; i <= end; i++) out.push(i);
    return out;
  }

  const start = Math.max(0, clamped - radius);
  const end = Math.min(totalPages - 1, clamped + radius);
  const out: number[] = [];
  for (let i = start; i <= end; i++) out.push(i);
  return out;
}

/**
 * Computes render priority for a page index inside the live window so:
 * 1) Active / visible page(s) render first (priority 30)
 * 2) Immediate next page(s) in movement direction render second (priority 20..22)
 * 3) Immediate previous / outer window pages render last (priority 5..14)
 */
export function getWindowPageRenderPriority(
  pageIndex: number,
  activePageIndex: number,
  direction: -1 | 0 | 1,
  isSpread = false
): number {
  let delta = pageIndex - activePageIndex;
  if (isSpread) {
    const base = activePageIndex - (activePageIndex % 2);
    const right = base + 1;
    if (pageIndex === base || pageIndex === right) return 30;
    delta = pageIndex > right ? pageIndex - right : pageIndex - base;
  } else if (pageIndex === activePageIndex) {
    return 30;
  }

  const absDist = Math.abs(delta);
  const effectiveDir = direction === 0 ? 1 : direction;
  const isInMoveDirection = delta * effectiveDir > 0;

  if (absDist === 1) {
    return isInMoveDirection ? 22 : 14;
  }
  if (absDist === 2) {
    return isInMoveDirection ? 18 : 10;
  }
  return Math.max(1, 8 - absDist);
}

export function orderWindowByPriority(
  windowIndices: number[],
  activePageIndex: number,
  direction: -1 | 0 | 1,
  isSpread = false
): number[] {
  return [...windowIndices].sort((a, b) => {
    const pa = getWindowPageRenderPriority(a, activePageIndex, direction, isSpread);
    const pb = getWindowPageRenderPriority(b, activePageIndex, direction, isSpread);
    if (pb !== pa) return pb - pa;
    return Math.abs(a - activePageIndex) - Math.abs(b - activePageIndex);
  });
}

/**
 * Given scroll stage translation/scale and viewport height, returns the set of page indices
 * currently intersecting the visible screen viewport (zero overscan) so zoomed >100% crisp renders
 * only fire for pages actually visible on screen.
 */
export function computeScreenVisiblePageIndices(
  pages: Pick<StudyPage, 'height'>[],
  ty: number,
  cssScale: number,
  viewportHeight: number,
  stagePadTop: number,
  pageGap: number
): number[] {
  if (pages.length === 0 || cssScale <= 0 || viewportHeight <= 0) return [];
  const viewTopStage = -ty / cssScale;
  const viewBottomStage = (-ty + viewportHeight) / cssScale;
  const visible: number[] = [];
  let accumY = stagePadTop;
  for (let i = 0; i < pages.length; i++) {
    const top = accumY;
    const bottom = top + pages[i].height;
    if (bottom >= viewTopStage && top <= viewBottomStage) {
      visible.push(i);
    }
    if (top > viewBottomStage) break;
    accumY = bottom + pageGap;
  }
  return visible;
}

/**
 * Computes the active 0-based page index from the scroll transform ty, cssScale, and viewport height.
 */
export function computeClosestPageIndexForScrollOffset(
  pages: Pick<StudyPage, 'height'>[],
  ty: number,
  cssScale: number,
  viewportHeight: number,
  stagePadTop: number,
  pageGap: number
): number {
  if (pages.length === 0 || cssScale <= 0) return 0;
  const viewCenterY = (-ty + viewportHeight * 0.28) / cssScale;
  let accumY = stagePadTop;
  for (let i = 0; i < pages.length; i++) {
    const pageEnd = accumY + pages[i].height;
    if (viewCenterY <= pageEnd + pageGap * 0.5 || i === pages.length - 1) {
      return i;
    }
    accumY = pageEnd + pageGap;
  }
  return 0;
}

/**
 * Returns the effective relative zoom scale a page should render at.
 * Off-screen pages inside the 5-page live window stay at 1.0x until scrolled into view.
 */
export function resolveEffectivePageRenderZoom(
  settledRelativeZoom: number,
  isOnScreen: boolean
): number {
  if (!isOnScreen || settledRelativeZoom <= 1.02) return 1.0;
  return settledRelativeZoom;
}

/**
 * Threshold helper for pausing intermediate heavy page mounts/renders during high-speed flicks
 * or rapid multi-page scrolls.
 */
export function isFastScrollVelocity(
  velocityPxPerMs: number,
  pagesCrossedSinceLastSettle = 0
): boolean {
  if (Math.abs(velocityPxPerMs) >= 1.35) return true;
  if (pagesCrossedSinceLastSettle >= 2 && Math.abs(velocityPxPerMs) >= 0.45) return true;
  return false;
}
