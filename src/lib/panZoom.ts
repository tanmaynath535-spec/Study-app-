export const PAN_ZOOM_MIN = 1.0;
export const PAN_ZOOM_MAX = 4.0;
export const DOUBLE_TAP_ZOOM = 2.5;
export const MAX_PDF_RENDER_SCALE = 3.0;

export interface PanZoomState {
  zoom: number; // Relative to fit-to-width: 1.0 (100%) to 4.0 (400%)
  tx: number; // Screen-space translation X
  ty: number; // Screen-space translation Y
}

export interface PanBounds {
  minTx: number;
  maxTx: number;
  minTy: number;
  maxTy: number;
}

export function clampRelativeZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return PAN_ZOOM_MIN;
  return Math.min(PAN_ZOOM_MAX, Math.max(PAN_ZOOM_MIN, zoom));
}

export function computePdfRenderScale(devicePixelRatioVal: number, relativeZoom: number): number {
  const safeDpr = Math.max(1, Math.min(3, Number.isFinite(devicePixelRatioVal) ? devicePixelRatioVal : 1));
  const safeZoom = clampRelativeZoom(relativeZoom);
  return Math.min(MAX_PDF_RENDER_SCALE, Math.max(1, safeDpr * safeZoom));
}

export function computeFitScale(viewportWidth: number, pageWidth: number, horizontalPadding = 24): number {
  if (viewportWidth <= 0 || pageWidth <= 0) return 1;
  const usable = Math.max(220, viewportWidth - horizontalPadding);
  return Math.max(0.25, Math.min(1.6, usable / pageWidth));
}

export function computePanBounds(
  viewportW: number,
  viewportH: number,
  stageW: number,
  stageH: number,
  cssScale: number,
  edgeMargin = 16
): PanBounds {
  const scaledW = stageW * cssScale;
  const scaledH = stageH * cssScale;

  let minTx: number;
  let maxTx: number;
  if (scaledW <= viewportW) {
    const centeredX = (viewportW - scaledW) / 2;
    minTx = centeredX;
    maxTx = centeredX;
  } else {
    maxTx = edgeMargin;
    minTx = viewportW - scaledW - edgeMargin;
  }

  let minTy: number;
  let maxTy: number;
  if (scaledH <= viewportH) {
    const centeredY = Math.max(0, (viewportH - scaledH) / 2);
    minTy = centeredY;
    maxTy = centeredY;
  } else {
    maxTy = 0;
    minTy = viewportH - scaledH;
  }

  return { minTx, maxTx, minTy, maxTy };
}

export function clampPanOffset(tx: number, ty: number, bounds: PanBounds): { tx: number; ty: number } {
  return {
    tx: Math.min(bounds.maxTx, Math.max(bounds.minTx, tx)),
    ty: Math.min(bounds.maxTy, Math.max(bounds.minTy, ty)),
  };
}

export function applyRubberBand(value: number, min: number, max: number, maxOverscroll = 72): number {
  if (value < min) {
    const over = min - value;
    const damped = (over * 0.32 * maxOverscroll) / (over * 0.32 + maxOverscroll);
    return min - damped;
  }
  if (value > max) {
    const over = value - max;
    const damped = (over * 0.32 * maxOverscroll) / (over * 0.32 + maxOverscroll);
    return max + damped;
  }
  return value;
}

export function zoomAroundViewportPoint(
  current: PanZoomState,
  nextZoomRaw: number,
  focalViewX: number,
  focalViewY: number,
  fitScale: number,
  panDeltaX = 0,
  panDeltaY = 0
): PanZoomState {
  const nextZoom = clampRelativeZoom(nextZoomRaw);
  const oldCssScale = fitScale * current.zoom;
  const newCssScale = fitScale * nextZoom;

  const stageX = (focalViewX - current.tx) / oldCssScale;
  const stageY = (focalViewY - current.ty) / oldCssScale;

  return {
    zoom: nextZoom,
    tx: focalViewX - stageX * newCssScale + panDeltaX,
    ty: focalViewY - stageY * newCssScale + panDeltaY,
  };
}

export function toggleDoubleTapZoom(currentZoom: number): number {
  return currentZoom < 1.4 ? DOUBLE_TAP_ZOOM : PAN_ZOOM_MIN;
}

export interface InertiaState {
  tx: number;
  ty: number;
  vx: number; // px per ms
  vy: number; // px per ms
}

export function stepInertiaAndBounce(
  state: InertiaState,
  dtMs: number,
  bounds: PanBounds
): { next: InertiaState; settled: boolean } {
  const dt = Math.min(32, Math.max(1, dtMs));
  const friction = Math.pow(0.92, dt / 16);
  let vx = state.vx * friction;
  let vy = state.vy * friction;

  let tx = state.tx + vx * dt;
  let ty = state.ty + vy * dt;

  const spring = 1 - Math.pow(0.76, dt / 16);

  if (tx < bounds.minTx) {
    vx *= 0.4;
    tx += (bounds.minTx - tx) * spring;
  } else if (tx > bounds.maxTx) {
    vx *= 0.4;
    tx += (bounds.maxTx - tx) * spring;
  }

  if (ty < bounds.minTy) {
    vy *= 0.4;
    ty += (bounds.minTy - ty) * spring;
  } else if (ty > bounds.maxTy) {
    vy *= 0.4;
    ty += (bounds.maxTy - ty) * spring;
  }

  const outOfBoundsX = Math.abs(tx - Math.min(bounds.maxTx, Math.max(bounds.minTx, tx)));
  const outOfBoundsY = Math.abs(ty - Math.min(bounds.maxTy, Math.max(bounds.minTy, ty)));
  const speed = Math.hypot(vx, vy);

  if (speed < 0.015 && outOfBoundsX < 0.4 && outOfBoundsY < 0.4) {
    const clamped = clampPanOffset(tx, ty, bounds);
    return {
      next: { tx: clamped.tx, ty: clamped.ty, vx: 0, vy: 0 },
      settled: true,
    };
  }

  return {
    next: { tx, ty, vx, vy },
    settled: false,
  };
}

export function isPageWithinVirtualWindow(
  pageIndex: number,
  activePageIndex: number,
  radius = 2
): boolean {
  return Math.abs(pageIndex - activePageIndex) <= radius;
}
