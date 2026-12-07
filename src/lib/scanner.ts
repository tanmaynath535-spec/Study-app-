import { PDFDocument } from 'pdf-lib';
import { canvasToBlob } from '../db/database';

export type ScanFilterMode = 'original' | 'enhance' | 'bw';

export interface ScanQuad {
  tl: { x: number; y: number }; // normalized 0..1
  tr: { x: number; y: number };
  br: { x: number; y: number };
  bl: { x: number; y: number };
}

export const SCAN_MAX_LONG_SIDE = 1600;
export const SCAN_JPEG_QUALITY = 0.9;

export const DEFAULT_SCAN_QUAD: ScanQuad = {
  tl: { x: 0.08, y: 0.08 },
  tr: { x: 0.92, y: 0.08 },
  br: { x: 0.92, y: 0.92 },
  bl: { x: 0.08, y: 0.92 },
};

export const FULL_FRAME_QUAD: ScanQuad = {
  tl: { x: 0, y: 0 },
  tr: { x: 1, y: 0 },
  br: { x: 1, y: 1 },
  bl: { x: 0, y: 1 },
};

export type CameraErrorCode =
  | 'permission-denied'
  | 'not-found'
  | 'camera-busy'
  | 'unavailable';

export function classifyCameraError(err: unknown): {
  code: CameraErrorCode;
  message: string;
} {
  const name =
    err && typeof err === 'object' && 'name' in err
      ? String((err as { name?: unknown }).name ?? '')
      : '';
  const msg =
    err && typeof err === 'object' && 'message' in err
      ? String((err as { message?: unknown }).message ?? '')
      : '';
  const combined = `${name} ${msg}`.toLowerCase();

  if (
    name === 'NotAllowedError' ||
    name === 'PermissionDeniedError' ||
    name === 'SecurityError' ||
    combined.includes('permission') ||
    combined.includes('denied')
  ) {
    return {
      code: 'permission-denied',
      message:
        'Camera permission was denied. Allow camera access in browser settings and tap Retry, or upload a photo.',
    };
  }

  if (
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    name === 'OverconstrainedError' ||
    combined.includes('not found') ||
    combined.includes('no camera') ||
    combined.includes('requested device not found')
  ) {
    return {
      code: 'not-found',
      message:
        'No camera was found on this device. Tap Retry or choose an image from your gallery.',
    };
  }

  if (
    name === 'NotReadableError' ||
    name === 'TrackStartError' ||
    name === 'AbortError' ||
    combined.includes('in use') ||
    combined.includes('busy') ||
    combined.includes('could not start video source')
  ) {
    return {
      code: 'camera-busy',
      message:
        'Camera is currently busy in another app or tab. Close it and tap Retry.',
    };
  }

  return {
    code: 'unavailable',
    message:
      'Camera could not start right now. Tap Retry or choose a page photo from your device.',
  };
}

export function computeDownscaledDimensions(
  width: number,
  height: number,
  maxLongSide = SCAN_MAX_LONG_SIDE
): { width: number; height: number } {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  const longSide = Math.max(safeW, safeH);
  if (longSide <= maxLongSide) {
    return { width: safeW, height: safeH };
  }
  const scale = maxLongSide / longSide;
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: Math.max(1, Math.round(safeH * scale)),
  };
}

export function reorderScanDrafts<T>(
  items: readonly T[],
  fromIndex: number,
  toIndex: number
): T[] {
  if (
    fromIndex < 0 ||
    fromIndex >= items.length ||
    toIndex < 0 ||
    toIndex >= items.length ||
    fromIndex === toIndex
  ) {
    return [...items];
  }
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export function releaseCanvas(canvas: HTMLCanvasElement | null | undefined): void {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

export async function canvasToJpegBlob(
  canvas: HTMLCanvasElement,
  quality = SCAN_JPEG_QUALITY
): Promise<Blob> {
  return await canvasToBlob(canvas, 'image/jpeg', quality);
}

export function isVideoFrameReady(video: HTMLVideoElement | null): boolean {
  return Boolean(
    video &&
      video.readyState >= 2 &&
      video.videoWidth > 0 &&
      video.videoHeight > 0
  );
}

export function hasVisibleFramePixels(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
): boolean {
  try {
    const sw = Math.min(24, Math.max(1, width));
    const sh = Math.min(24, Math.max(1, height));
    const sample = document.createElement('canvas');
    sample.width = sw;
    sample.height = sh;
    const sCtx = sample.getContext('2d');
    if (!sCtx) return true;
    sCtx.drawImage(ctx.canvas, 0, 0, sw, sh);
    const data = sCtx.getImageData(0, 0, sw, sh).data;
    releaseCanvas(sample);
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] > 4 || data[i + 1] > 4 || data[i + 2] > 4) {
        return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

export async function captureVideoFrameToBlob(
  video: HTMLVideoElement,
  maxLongSide = SCAN_MAX_LONG_SIDE,
  quality = SCAN_JPEG_QUALITY
): Promise<{ blob: Blob; width: number; height: number; isAllBlack: boolean } | null> {
  if (!isVideoFrameReady(video)) return null;
  const dims = computeDownscaledDimensions(
    video.videoWidth,
    video.videoHeight,
    maxLongSide
  );
  const canvas = document.createElement('canvas');
  canvas.width = dims.width;
  canvas.height = dims.height;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(video, 0, 0, dims.width, dims.height);
    const isAllBlack = !hasVisibleFramePixels(ctx, dims.width, dims.height);
    const blob = await canvasToJpegBlob(canvas, quality);
    return { blob, width: dims.width, height: dims.height, isAllBlack };
  } finally {
    releaseCanvas(canvas);
  }
}

export async function normalizeImageFileToJpegBlob(
  file: Blob,
  maxLongSide = SCAN_MAX_LONG_SIDE,
  quality = SCAN_JPEG_QUALITY
): Promise<{ blob: Blob; width: number; height: number }> {
  const bmp = await createImageBitmap(file);
  const dims = computeDownscaledDimensions(bmp.width, bmp.height, maxLongSide);
  const canvas = document.createElement('canvas');
  canvas.width = dims.width;
  canvas.height = dims.height;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize image canvas');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, dims.width, dims.height);
    const blob = await canvasToJpegBlob(canvas, quality);
    return { blob, width: dims.width, height: dims.height };
  } finally {
    bmp.close();
    releaseCanvas(canvas);
  }
}

export async function blobToWorkingCanvas(
  blob: Blob,
  maxLongSide = SCAN_MAX_LONG_SIDE
): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(blob);
  const dims = computeDownscaledDimensions(bmp.width, bmp.height, maxLongSide);
  const canvas = document.createElement('canvas');
  canvas.width = dims.width;
  canvas.height = dims.height;
  try {
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bmp, 0, 0, dims.width, dims.height);
    }
    return canvas;
  } finally {
    bmp.close();
  }
}

export async function rotateBlob90(
  blob: Blob,
  maxLongSide = SCAN_MAX_LONG_SIDE,
  quality = SCAN_JPEG_QUALITY
): Promise<{ blob: Blob; width: number; height: number }> {
  const bmp = await createImageBitmap(blob);
  const dims = computeDownscaledDimensions(bmp.height, bmp.width, maxLongSide);
  const canvas = document.createElement('canvas');
  canvas.width = dims.width;
  canvas.height = dims.height;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not rotate image');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(dims.width / 2, dims.height / 2);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(bmp, -dims.height / 2, -dims.width / 2, dims.height, dims.width);
    const outBlob = await canvasToJpegBlob(canvas, quality);
    return { blob: outBlob, width: dims.width, height: dims.height };
  } finally {
    bmp.close();
    releaseCanvas(canvas);
  }
}

/**
 * Lightweight on-device document edge detector using downscaled luminance gradients
 * to suggest document corner coordinates inside the captured frame.
 */
export function detectDocumentQuad(canvas: HTMLCanvasElement): ScanQuad {
  const sampleW = 160;
  const sampleH = Math.max(
    90,
    Math.round((canvas.height / Math.max(1, canvas.width)) * sampleW)
  );
  const tmp = document.createElement('canvas');
  tmp.width = sampleW;
  tmp.height = sampleH;
  try {
    const ctx = tmp.getContext('2d');
    if (!ctx) {
      return { ...DEFAULT_SCAN_QUAD };
    }
    ctx.drawImage(canvas, 0, 0, sampleW, sampleH);
    const { data } = ctx.getImageData(0, 0, sampleW, sampleH);

    let sumLum = 0;
    const lums = new Float32Array(sampleW * sampleH);
    for (let i = 0; i < lums.length; i++) {
      const lum =
        0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
      lums[i] = lum;
      sumLum += lum;
    }
    const mean = sumLum / lums.length;
    const threshold = Math.min(220, Math.max(90, mean * 1.04));

    let minX = sampleW,
      maxX = 0,
      minY = sampleH,
      maxY = 0;
    let brightCount = 0;
    for (let y = 4; y < sampleH - 4; y++) {
      for (let x = 4; x < sampleW - 4; x++) {
        if (lums[y * sampleW + x] > threshold) {
          brightCount++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    const coverage = brightCount / (sampleW * sampleH);
    if (
      coverage < 0.12 ||
      maxX - minX < sampleW * 0.25 ||
      maxY - minY < sampleH * 0.25
    ) {
      return { ...DEFAULT_SCAN_QUAD };
    }

    const x0 = Math.max(0.03, Math.min(0.25, minX / sampleW));
    const x1 = Math.min(0.97, Math.max(0.75, maxX / sampleW));
    const y0 = Math.max(0.03, Math.min(0.25, minY / sampleH));
    const y1 = Math.min(0.97, Math.max(0.75, maxY / sampleH));

    return {
      tl: { x: x0, y: y0 },
      tr: { x: x1, y: y0 },
      br: { x: x1, y: y1 },
      bl: { x: x0, y: y1 },
    };
  } finally {
    releaseCanvas(tmp);
  }
}

/**
 * Applies bilinear perspective warp & filter (Original / Enhance / B&W) to a scanned frame,
 * keeping the output long side <= maxLongSide (1600px default).
 */
export function warpAndFilterScan(
  sourceCanvas: HTMLCanvasElement,
  quad: ScanQuad,
  filter: ScanFilterMode,
  maxLongSide = SCAN_MAX_LONG_SIDE
): HTMLCanvasElement {
  const sw = sourceCanvas.width;
  const sh = sourceCanvas.height;

  const tlx = quad.tl.x * sw;
  const tly = quad.tl.y * sh;
  const trx = quad.tr.x * sw;
  const try_ = quad.tr.y * sh;
  const brx = quad.br.x * sw;
  const bry = quad.br.y * sh;
  const blx = quad.bl.x * sw;
  const bly = quad.bl.y * sh;

  const topW = Math.hypot(trx - tlx, try_ - tly);
  const botW = Math.hypot(brx - blx, bry - bly);
  const leftH = Math.hypot(blx - tlx, bly - tly);
  const rightH = Math.hypot(brx - trx, bry - try_);

  const rawW = Math.max(240, Math.round(Math.max(topW, botW)));
  const rawH = Math.max(240, Math.round(Math.max(leftH, rightH)));
  const dims = computeDownscaledDimensions(rawW, rawH, maxLongSide);
  const targetW = dims.width;
  const targetH = dims.height;

  const sCtx = sourceCanvas.getContext('2d');
  const out = document.createElement('canvas');
  out.width = targetW;
  out.height = targetH;
  const oCtx = out.getContext('2d');
  if (!sCtx || !oCtx) return sourceCanvas;

  const srcData = sCtx.getImageData(0, 0, sw, sh).data;
  const outImg = oCtx.createImageData(targetW, targetH);
  const dst = outImg.data;

  for (let y = 0; y < targetH; y++) {
    const v = y / Math.max(1, targetH - 1);
    const leftX = tlx + (blx - tlx) * v;
    const leftY = tly + (bly - tly) * v;
    const rightX = trx + (brx - trx) * v;
    const rightY = try_ + (bry - try_) * v;

    for (let x = 0; x < targetW; x++) {
      const u = x / Math.max(1, targetW - 1);
      const sx = Math.min(
        sw - 1,
        Math.max(0, Math.round(leftX + (rightX - leftX) * u))
      );
      const sy = Math.min(
        sh - 1,
        Math.max(0, Math.round(leftY + (rightY - leftY) * u))
      );

      const sIdx = (sy * sw + sx) * 4;
      const dIdx = (y * targetW + x) * 4;
      let r = srcData[sIdx];
      let g = srcData[sIdx + 1];
      let b = srcData[sIdx + 2];

      if (filter === 'enhance') {
        const contrast = 1.32;
        const brighten = 16;
        r = Math.min(255, Math.max(0, (r - 128) * contrast + 128 + brighten));
        g = Math.min(255, Math.max(0, (g - 128) * contrast + 128 + brighten));
        b = Math.min(255, Math.max(0, (b - 128) * contrast + 128 + brighten));
      } else if (filter === 'bw') {
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const val =
          lum > 136
            ? 250
            : lum < 95
              ? 20
              : Math.min(255, Math.max(0, (lum - 115) * 4 + 128));
        r = val;
        g = val;
        b = val;
      }

      dst[dIdx] = r;
      dst[dIdx + 1] = g;
      dst[dIdx + 2] = b;
      dst[dIdx + 3] = 255;
    }
  }

  oCtx.putImageData(outImg, 0, 0);
  return out;
}

export async function cropAndFilterBlob(
  blob: Blob,
  quad: ScanQuad,
  filter: ScanFilterMode,
  maxLongSide = SCAN_MAX_LONG_SIDE,
  quality = SCAN_JPEG_QUALITY
): Promise<{ blob: Blob; width: number; height: number }> {
  const srcCanvas = await blobToWorkingCanvas(blob, maxLongSide);
  let outCanvas: HTMLCanvasElement | null = null;
  try {
    outCanvas = warpAndFilterScan(srcCanvas, quad, filter, maxLongSide);
    const outBlob = await canvasToJpegBlob(outCanvas, quality);
    return {
      blob: outBlob,
      width: outCanvas.width,
      height: outCanvas.height,
    };
  } finally {
    if (outCanvas && outCanvas !== srcCanvas) releaseCanvas(outCanvas);
    releaseCanvas(srcCanvas);
  }
}

export async function buildPdfFromScanBlobs(
  blobs: Blob[],
  onProgress?: (current: number, total: number) => void
): Promise<Blob> {
  const pdf = await PDFDocument.create();
  const total = blobs.length;

  for (let i = 0; i < total; i++) {
    const rawBlob = blobs[i];
    const bytes = await rawBlob.arrayBuffer();
    const img = rawBlob.type.includes('png')
      ? await pdf.embedPng(bytes)
      : await pdf.embedJpg(bytes);
    const pageW = 612;
    const pageH = Math.max(
      360,
      Math.round((img.height / Math.max(1, img.width)) * pageW)
    );
    const page = pdf.addPage([pageW, pageH]);
    page.drawImage(img, { x: 0, y: 0, width: pageW, height: pageH });
    onProgress?.(i + 1, total);

    // Yield periodically so 20+ page PDF builds stay smooth on mobile devices
    if ((i + 1) % 3 === 0) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  const bytes = await pdf.save();
  return new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' });
}

export async function buildPdfFromScanCanvases(
  canvases: HTMLCanvasElement[]
): Promise<Blob> {
  const blobs: Blob[] = [];
  for (const canvas of canvases) {
    blobs.push(await canvasToJpegBlob(canvas, SCAN_JPEG_QUALITY));
  }
  return buildPdfFromScanBlobs(blobs);
}
