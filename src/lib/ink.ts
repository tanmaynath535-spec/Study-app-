import { getStroke } from 'perfect-freehand';
import type { StrokePoint } from '../types/models';

export function buildInkOutline(
  points: StrokePoint[],
  baseWidth: number,
  isHighlighter = false
): number[][] {
  if (points.length === 0) return [];
  const input = points.map((p) => [p.x, p.y, p.pressure || 0.5] as [number, number, number]);

  return getStroke(input, {
    size: Math.max(1.5, baseWidth),
    thinning: isHighlighter ? 0.05 : 0.48,
    smoothing: 0.58,
    streamline: 0.52,
    simulatePressure: points.every((p) => Math.abs((p.pressure || 0.5) - 0.5) < 0.01),
    easing: (t) => t,
    start: {
      taper: isHighlighter ? 0 : Math.min(8, baseWidth * 1.4),
      cap: true,
    },
    end: {
      taper: isHighlighter ? 0 : Math.min(10, baseWidth * 1.6),
      cap: true,
    },
  });
}

export function drawFreehandPolygon(
  ctx: CanvasRenderingContext2D,
  outline: number[][],
  color: string,
  opacity: number
): void {
  if (outline.length === 0) return;
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.fillStyle = color;
  ctx.beginPath();

  const len = outline.length;
  if (len < 3) {
    const [x, y] = outline[0];
    ctx.arc(x, y, 1.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  let [x0, y0] = outline[0];
  let [x1, y1] = outline[1];
  ctx.moveTo((x0 + x1) / 2, (y0 + y1) / 2);

  for (let i = 1; i < len; i++) {
    [x0, y0] = outline[i];
    [x1, y1] = outline[(i + 1) % len];
    ctx.quadraticCurveTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
  }

  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export function getStrokeBoundingBox(points: StrokePoint[]): { x: number; y: number; w: number; h: number } {
  if (points.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return {
    x: minX,
    y: minY,
    w: Math.max(1, maxX - minX),
    h: Math.max(1, maxY - minY),
  };
}
