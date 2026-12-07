import type { ImageCropRect, PageElement, ShapeElement, ShapeKind, StrokePoint } from '../types/models';
import { getStrokeBoundingBox } from './ink';

export interface Point2D {
  x: number;
  y: number;
}

export interface ViewportTransform {
  zoom: number; // 0.5 to 5.0
  panX: number;
  panY: number;
}

export const MIN_ZOOM = 0.35;
export const MAX_ZOOM = 5.0;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

export function screenToPage(screenX: number, screenY: number, viewport: ViewportTransform): Point2D {
  return {
    x: (screenX - viewport.panX) / viewport.zoom,
    y: (screenY - viewport.panY) / viewport.zoom,
  };
}

export function pageToScreen(pageX: number, pageY: number, viewport: ViewportTransform): Point2D {
  return {
    x: pageX * viewport.zoom + viewport.panX,
    y: pageY * viewport.zoom + viewport.panY,
  };
}

export function computeZoomAroundPoint(
  current: ViewportTransform,
  nextZoomRaw: number,
  focalScreenX: number,
  focalScreenY: number,
  panDeltaX = 0,
  panDeltaY = 0
): ViewportTransform {
  const nextZoom = clampZoom(nextZoomRaw);
  const pageFocalX = (focalScreenX - current.panX) / current.zoom;
  const pageFocalY = (focalScreenY - current.panY) / current.zoom;
  return {
    zoom: nextZoom,
    panX: focalScreenX - pageFocalX * nextZoom + panDeltaX,
    panY: focalScreenY - pageFocalY * nextZoom + panDeltaY,
  };
}

export function rotatePointAround(px: number, py: number, cx: number, cy: number, angleDeg: number): Point2D {
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = px - cx;
  const dy = py - cy;
  return {
    x: cx + dx * cos - dy * sin,
    y: cy + dx * sin + dy * cos,
  };
}

export type HandleKind = 'nw' | 'ne' | 'se' | 'sw' | 'n' | 'e' | 's' | 'w' | 'rotate' | 'body';

export interface BoxRect {
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
}

export function getTransformHandles(box: BoxRect, zoom: number): Record<Exclude<HandleKind, 'body'>, Point2D> {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const rotateOffset = 34 / Math.max(0.5, zoom);

  const raw: Record<Exclude<HandleKind, 'body'>, Point2D> = {
    nw: { x: box.x, y: box.y },
    n: { x: cx, y: box.y },
    ne: { x: box.x + box.w, y: box.y },
    e: { x: box.x + box.w, y: cy },
    se: { x: box.x + box.w, y: box.y + box.h },
    s: { x: cx, y: box.y + box.h },
    sw: { x: box.x, y: box.y + box.h },
    w: { x: box.x, y: cy },
    rotate: { x: cx, y: box.y - rotateOffset },
  };

  const out = {} as Record<Exclude<HandleKind, 'body'>, Point2D>;
  for (const key of Object.keys(raw) as Exclude<HandleKind, 'body'>[]) {
    out[key] = rotatePointAround(raw[key].x, raw[key].y, cx, cy, box.rotation);
  }
  return out;
}

export function hitTestBoxAndHandles(
  pagePt: Point2D,
  box: BoxRect,
  zoom: number,
  touchRadiusScreenPx = 22
): HandleKind | null {
  const hitRadiusPage = touchRadiusScreenPx / Math.max(0.4, zoom);
  const handles = getTransformHandles(box, zoom);
  const order: Exclude<HandleKind, 'body'>[] = ['rotate', 'nw', 'ne', 'se', 'sw', 'n', 'e', 's', 'w'];
  for (const h of order) {
    const pt = handles[h];
    if (Math.hypot(pagePt.x - pt.x, pagePt.y - pt.y) <= hitRadiusPage) {
      return h;
    }
  }
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const local = rotatePointAround(pagePt.x, pagePt.y, cx, cy, -box.rotation);
  if (local.x >= box.x && local.x <= box.x + box.w && local.y >= box.y && local.y <= box.y + box.h) {
    return 'body';
  }
  return null;
}

export function resizeBoxFromHandle(
  initial: BoxRect,
  handle: Exclude<HandleKind, 'body' | 'rotate'>,
  deltaPageX: number,
  deltaPageY: number,
  minSize = 24,
  lockCornerAspect = true
): BoxRect {
  const rad = (initial.rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const localDx = deltaPageX * cos + deltaPageY * sin;
  const localDy = -deltaPageX * sin + deltaPageY * cos;

  let left = 0;
  let top = 0;
  let right = initial.w;
  let bottom = initial.h;

  const isCorner = handle === 'nw' || handle === 'ne' || handle === 'se' || handle === 'sw';
  const aspect = initial.w / Math.max(1, initial.h);

  if (handle.includes('w')) left += localDx;
  if (handle.includes('e')) right += localDx;
  if (handle.includes('n')) top += localDy;
  if (handle.includes('s')) bottom += localDy;

  let newW = right - left;
  let newH = bottom - top;

  if (isCorner && lockCornerAspect) {
    const scaleX = newW / Math.max(1, initial.w);
    const scaleY = newH / Math.max(1, initial.h);
    const scale = Math.max(
      minSize / Math.max(1, Math.min(initial.w, initial.h)),
      Math.abs(scaleX) > Math.abs(scaleY) ? scaleX : scaleY
    );
    const targetW = Math.max(minSize, initial.w * scale);
    const targetH = Math.max(minSize, targetW / aspect);
    if (handle.includes('w')) left = right - targetW;
    else right = left + targetW;
    if (handle.includes('n')) top = bottom - targetH;
    else bottom = top + targetH;
    newW = targetW;
    newH = targetH;
  } else {
    if (newW < minSize) {
      if (handle.includes('w')) left = right - minSize;
      else right = left + minSize;
      newW = minSize;
    }
    if (newH < minSize) {
      if (handle.includes('n')) top = bottom - minSize;
      else bottom = top + minSize;
      newH = minSize;
    }
  }

  const localCenterShiftX = (left + right) / 2 - initial.w / 2;
  const localCenterShiftY = (top + bottom) / 2 - initial.h / 2;
  const pageCenterShiftX = localCenterShiftX * cos - localCenterShiftY * sin;
  const pageCenterShiftY = localCenterShiftX * sin + localCenterShiftY * cos;

  const initCx = initial.x + initial.w / 2;
  const initCy = initial.y + initial.h / 2;
  const newCx = initCx + pageCenterShiftX;
  const newCy = initCy + pageCenterShiftY;

  return {
    x: newCx - newW / 2,
    y: newCy - newH / 2,
    w: newW,
    h: newH,
    rotation: initial.rotation,
  };
}

export function normalizeCropRect(crop: ImageCropRect): ImageCropRect {
  const x = Math.max(0, Math.min(0.92, crop.x));
  const y = Math.max(0, Math.min(0.92, crop.y));
  const w = Math.max(0.08, Math.min(1 - x, crop.w));
  const h = Math.max(0.08, Math.min(1 - y, crop.h));
  return { x, y, w, h };
}

export function distancePointToSegment(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function hitTestStroke(points: StrokePoint[], pt: Point2D, radius: number): boolean {
  if (points.length === 0) return false;
  if (points.length === 1) return Math.hypot(points[0].x - pt.x, points[0].y - pt.y) <= radius;
  for (let i = 1; i < points.length; i++) {
    if (distancePointToSegment(pt, points[i - 1], points[i]) <= radius) {
      return true;
    }
  }
  return false;
}

export function recognizeShapeFromStroke(
  points: StrokePoint[],
  color: string,
  strokeWidth: number,
  zIndex: number
): Omit<ShapeElement, 'id'> | null {
  if (points.length < 6) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let pathLen = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
    if (i > 0) {
      pathLen += Math.hypot(p.x - points[i - 1].x, p.y - points[i - 1].y);
    }
  }
  const w = maxX - minX;
  const h = maxY - minY;
  const start = points[0];
  const end = points[points.length - 1];
  const directDist = Math.hypot(end.x - start.x, end.y - start.y);

  if (pathLen > 24 && directDist / pathLen > 0.92) {
    return {
      type: 'shape',
      shapeKind: 'line',
      x: start.x,
      y: start.y,
      w: end.x - start.x,
      h: end.y - start.y,
      rotation: 0,
      color,
      strokeWidth,
      opacity: 1,
      zIndex,
      locked: false,
    };
  }

  const diag = Math.hypot(w, h);
  if (diag > 30 && directDist < diag * 0.25) {
    const cx = minX + w / 2;
    const cy = minY + h / 2;
    const rx = Math.max(8, w / 2);
    const ry = Math.max(8, h / 2);
    let ellipseErr = 0;
    for (const p of points) {
      const normR = Math.hypot((p.x - cx) / rx, (p.y - cy) / ry);
      ellipseErr += Math.abs(normR - 1);
    }
    ellipseErr /= points.length;
    const shapeKind: ShapeKind = ellipseErr < 0.19 ? 'ellipse' : 'rect';
    return {
      type: 'shape',
      shapeKind,
      x: minX,
      y: minY,
      w: Math.max(20, w),
      h: Math.max(20, h),
      rotation: 0,
      color,
      strokeWidth,
      opacity: 1,
      zIndex,
      locked: false,
    };
  }
  return null;
}

export function pointInPolygon(pt: Point2D, poly: Point2D[]): boolean {
  if (poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    const intersect = yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function getElementBounds(el: PageElement): { x: number; y: number; w: number; h: number } {
  if (el.type === 'stroke') {
    return getStrokeBoundingBox(el.points);
  }
  const x = el.w < 0 ? el.x + el.w : el.x;
  const y = el.h < 0 ? el.y + el.h : el.y;
  return { x, y, w: Math.abs(el.w), h: Math.abs(el.h) };
}

export function rectsIntersect(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number }
): boolean {
  return a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y;
}
