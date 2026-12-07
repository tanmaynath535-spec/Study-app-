export interface PageRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TextSpanBox extends PageRect {
  str: string;
}

export const PDF_OPS_REF = {
  SAVE: 10,
  RESTORE: 11,
  TRANSFORM: 12,
  PAINT_IMAGE_MASK_XOBJECT: 83,
  PAINT_IMAGE_XOBJECT: 85,
  PAINT_INLINE_IMAGE_XOBJECT: 86,
} as const;

export interface PdfOpsCodeMap {
  save: number;
  restore: number;
  transform: number;
  paintImageXObject: number;
  paintInlineImageXObject: number;
  paintImageMaskXObject: number;
  paintImageXObjectRepeat?: number;
  paintFormXObjectBegin?: number;
  paintFormXObjectEnd?: number;
}

export function multiplyPdfMatrix(m1: readonly number[], m2: readonly number[]): number[] {
  const [a1, b1, c1, d1, e1, f1] = m1;
  const [a2, b2, c2, d2, e2, f2] = m2;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

export function applyPdfMatrixPoint(m: readonly number[], x: number, y: number): { x: number; y: number } {
  return {
    x: m[0] * x + m[2] * y + m[4],
    y: m[1] * x + m[3] * y + m[5],
  };
}

/**
 * Computes axis-aligned text span bounding box in viewport/page coordinates from a transformed PDF text matrix.
 * Handles 0°, 90°, 180°, 270°, and FormXObject-rotated text cleanly.
 */
export function computePdfTextSpanBox(
  tx: readonly number[],
  itemWidth: number | undefined,
  itemHeight: number | undefined,
  fitScale: number,
  strLength: number
): PageRect {
  const uLen = Math.hypot(tx[0], tx[1]);
  const vLen = Math.hypot(tx[2], tx[3]);
  const ux = uLen > 1e-6 ? tx[0] / uLen : 1;
  const uy = uLen > 1e-6 ? tx[1] / uLen : 0;
  const vx = vLen > 1e-6 ? tx[2] / vLen : 0;
  const vy = vLen > 1e-6 ? tx[3] / vLen : -1;

  const fontHeight = Math.max(10, vLen || (itemHeight || 12) * fitScale);
  const width = Math.max(6, (itemWidth || Math.max(1, strLength) * 6) * fitScale);
  const desc = -0.18 * fontHeight;
  const asc = 0.92 * fontHeight;

  const corners = [
    { x: tx[4] + desc * vx, y: tx[5] + desc * vy },
    { x: tx[4] + width * ux + desc * vx, y: tx[5] + width * uy + desc * vy },
    { x: tx[4] + width * ux + asc * vx, y: tx[5] + width * uy + asc * vy },
    { x: tx[4] + asc * vx, y: tx[5] + asc * vy },
  ];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of corners) {
    if (c.x < minX) minX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.x > maxX) maxX = c.x;
    if (c.y > maxY) maxY = c.y;
  }

  return {
    x: minX,
    y: minY,
    w: Math.max(6, maxX - minX),
    h: Math.max(10, maxY - minY),
  };
}

/**
 * Computes axis-aligned image boxes in page pixel coordinates from a PDF.js operator list.
 * Each image XObject in PDF draws the unit square [0,0]..[1,1] transformed by CTM -> viewport.transform.
 */
export function extractImageBoxesFromOperatorList(
  fnArray: readonly number[],
  argsArray: readonly unknown[],
  viewportTransform: readonly number[],
  pageWidth: number,
  pageHeight: number,
  ops: PdfOpsCodeMap
): PageRect[] {
  const stack: number[][] = [];
  let ctm: number[] = [1, 0, 0, 1, 0, 0];
  const boxes: PageRect[] = [];

  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    if (fn === ops.save) {
      stack.push([...ctm]);
    } else if (fn === ops.restore || (ops.paintFormXObjectEnd !== undefined && fn === ops.paintFormXObjectEnd)) {
      ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0];
    } else if (ops.paintFormXObjectBegin !== undefined && fn === ops.paintFormXObjectBegin) {
      stack.push([...ctm]);
      const args = argsArray[i];
      if (Array.isArray(args) && args[0] && typeof (args[0] as ArrayLike<number>).length === 'number') {
        const m = Array.from(args[0] as ArrayLike<number>);
        if (m.length >= 6) {
          ctm = multiplyPdfMatrix(ctm, m);
        }
      }
    } else if (fn === ops.transform) {
      const args = argsArray[i];
      if (Array.isArray(args) && args.length >= 6) {
        ctm = multiplyPdfMatrix(ctm, args as number[]);
      }
    } else if (
      fn === ops.paintImageXObject ||
      fn === ops.paintInlineImageXObject ||
      fn === ops.paintImageMaskXObject
    ) {
      const combined = multiplyPdfMatrix(viewportTransform, ctm);
      const corners = [
        applyPdfMatrixPoint(combined, 0, 0),
        applyPdfMatrixPoint(combined, 1, 0),
        applyPdfMatrixPoint(combined, 1, 1),
        applyPdfMatrixPoint(combined, 0, 1),
      ];
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const c of corners) {
        if (c.x < minX) minX = c.x;
        if (c.y < minY) minY = c.y;
        if (c.x > maxX) maxX = c.x;
        if (c.y > maxY) maxY = c.y;
      }
      const clamped = clampRectToPage(
        { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
        pageWidth,
        pageHeight
      );
      // Skip tiny 1-2px mask artifacts and near-full-page background washes
      const coversEntirePage =
        clamped.w >= pageWidth * 0.96 && clamped.h >= pageHeight * 0.96;
      if (clamped.w >= 18 && clamped.h >= 18 && !coversEntirePage) {
        boxes.push(clamped);
      }
    }
  }

  return boxes;
}

export function clampRectToPage(rect: PageRect, pageWidth: number, pageHeight: number): PageRect {
  const x1 = Math.max(0, Math.min(pageWidth, rect.x));
  const y1 = Math.max(0, Math.min(pageHeight, rect.y));
  const x2 = Math.max(0, Math.min(pageWidth, rect.x + rect.w));
  const y2 = Math.max(0, Math.min(pageHeight, rect.y + rect.h));
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    w: Math.abs(x2 - x1),
    h: Math.abs(y2 - y1),
  };
}

export function resizeAreaRectFromCorner(
  initial: PageRect,
  corner: 'nw' | 'ne' | 'se' | 'sw',
  dx: number,
  dy: number,
  pageWidth: number,
  pageHeight: number,
  minSize = 18
): PageRect {
  let left = initial.x;
  let top = initial.y;
  let right = initial.x + initial.w;
  let bottom = initial.y + initial.h;

  if (corner.includes('w')) left = Math.min(right - minSize, Math.max(0, left + dx));
  if (corner.includes('e')) right = Math.max(left + minSize, Math.min(pageWidth, right + dx));
  if (corner.includes('n')) top = Math.min(bottom - minSize, Math.max(0, top + dy));
  if (corner.includes('s')) bottom = Math.max(top + minSize, Math.min(pageHeight, bottom + dy));

  return {
    x: left,
    y: top,
    w: Math.max(minSize, right - left),
    h: Math.max(minSize, bottom - top),
  };
}

export function findSpanIndexAtPoint(
  spans: readonly TextSpanBox[],
  pt: { x: number; y: number },
  tolerance = 6
): number {
  for (let i = 0; i < spans.length; i++) {
    const s = spans[i];
    if (
      pt.x >= s.x - tolerance &&
      pt.x <= s.x + s.w + tolerance &&
      pt.y >= s.y - tolerance &&
      pt.y <= s.y + s.h + tolerance
    ) {
      return i;
    }
  }
  return -1;
}

export function findNearestSpanIndex(
  spans: readonly TextSpanBox[],
  pt: { x: number; y: number },
  maxDistance = 42
): number {
  const direct = findSpanIndexAtPoint(spans, pt, 4);
  if (direct >= 0) return direct;
  let bestIdx = -1;
  let bestDist = maxDistance;
  for (let i = 0; i < spans.length; i++) {
    const s = spans[i];
    const cx = Math.max(s.x, Math.min(pt.x, s.x + s.w));
    const cy = Math.max(s.y, Math.min(pt.y, s.y + s.h));
    const d = Math.hypot(pt.x - cx, pt.y - cy);
    if (d <= bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export function selectTextSpansInRange(
  spans: readonly TextSpanBox[],
  anchorIdx: number,
  focusIdx: number
): { text: string; rects: PageRect[]; indices: number[] } {
  if (anchorIdx < 0 || focusIdx < 0 || spans.length === 0) {
    return { text: '', rects: [], indices: [] };
  }
  const start = Math.max(0, Math.min(anchorIdx, focusIdx));
  const end = Math.min(spans.length - 1, Math.max(anchorIdx, focusIdx));
  const indices: number[] = [];
  const chosen: TextSpanBox[] = [];
  for (let i = start; i <= end; i++) {
    indices.push(i);
    chosen.push(spans[i]);
  }
  const text = chosen
    .map((s) => s.str.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Merge spans on the same horizontal line into clean contiguous highlight rects
  const merged: PageRect[] = [];
  for (const s of chosen) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      Math.abs(prev.y - s.y) < Math.max(prev.h, s.h) * 0.55 &&
      s.x <= prev.x + prev.w + 18 &&
      s.x + s.w >= prev.x - 10
    ) {
      const nx = Math.min(prev.x, s.x);
      const ny = Math.min(prev.y, s.y);
      const nx2 = Math.max(prev.x + prev.w, s.x + s.w);
      const ny2 = Math.max(prev.y + prev.h, s.y + s.h);
      prev.x = nx;
      prev.y = ny;
      prev.w = nx2 - nx;
      prev.h = ny2 - ny;
    } else {
      merged.push({ x: s.x, y: s.y, w: s.w, h: s.h });
    }
  }
  return { text, rects: merged, indices };
}

export function buildImageFilterCss(brightness = 100, contrast = 100): string {
  const b = Math.max(50, Math.min(160, Math.round(brightness)));
  const c = Math.max(50, Math.min(160, Math.round(contrast)));
  if (b === 100 && c === 100) return 'none';
  return `brightness(${b}%) contrast(${c}%)`;
}
