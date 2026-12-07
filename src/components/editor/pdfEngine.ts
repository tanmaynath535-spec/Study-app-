import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  canvasToBlob,
  dataUrlToBlob,
  loadBlob,
  loadPageThumbnailBlob,
  savePageThumbnailBlob,
} from '../../db/database';
import { clampRelativeZoom, computePdfRenderScale } from '../../lib/panZoom';
import {
  computePdfTextSpanBox,
  extractImageBoxesFromOperatorList,
  type PageRect,
  type PdfOpsCodeMap,
} from '../../lib/pdfSelect';
import { extractDominantHexFromPixels } from '../../lib/themeWallpaper';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export const MAX_PDF_BITMAP_CACHE = 8;
export const MAX_CONCURRENT_PDF_RENDERS = 2;

export interface CachedPdfBitmap {
  bitmap: ImageBitmap;
  width: number;
  height: number;
}

interface StoredPdfBitmapEntry {
  entry: CachedPdfBitmap;
  rot: number;
  quantScale: number;
}

export interface PdfRenderOptions {
  dprOverride?: number;
  signal?: AbortSignal;
  priority?: number;
  allowLargerCached?: boolean;
}

interface QueuedRenderJob {
  priority: number;
  signal?: AbortSignal;
  run: () => Promise<void>;
  onCancel: () => void;
}

const docCache = new Map<string, pdfjsLib.PDFDocumentProxy>();
const pageBitmapCache = new Map<string, StoredPdfBitmapEntry>();
const inFlightRenders = new Map<
  string,
  { promise: Promise<CachedPdfBitmap | null>; waiters: number; cancelUnderlying: () => void }
>();
const pageImageBoxesCache = new Map<string, PageRect[]>();
const pageTextCache = new Map<string, { fullText: string; spans: PdfTextSpan[] }>();

let activeRenderWorkers = 0;
const pendingRenderQueue: QueuedRenderJob[] = [];

function pumpRenderQueue(): void {
  while (activeRenderWorkers < MAX_CONCURRENT_PDF_RENDERS && pendingRenderQueue.length > 0) {
    // Pick highest priority (or latest visible page) job cleanly
    let bestIdx = 0;
    for (let i = 1; i < pendingRenderQueue.length; i++) {
      if (pendingRenderQueue[i].priority > pendingRenderQueue[bestIdx].priority) {
        bestIdx = i;
      }
    }
    const [job] = pendingRenderQueue.splice(bestIdx, 1);
    if (!job) continue;
    if (job.signal?.aborted) {
      job.onCancel();
      continue;
    }
    activeRenderWorkers++;
    void job.run().finally(() => {
      activeRenderWorkers = Math.max(0, activeRenderWorkers - 1);
      pumpRenderQueue();
    });
  }
}

function enqueuePdfRenderSlot<T>(
  fn: () => Promise<T>,
  priority = 10,
  signal?: AbortSignal
): Promise<T | null> {
  if (signal?.aborted) return Promise.resolve(null);
  return new Promise<T | null>((resolve, reject) => {
    let settled = false;
    const job: QueuedRenderJob = {
      priority,
      signal,
      run: async () => {
        if (settled || signal?.aborted) {
          if (!settled) {
            settled = true;
            resolve(null);
          }
          return;
        }
        try {
          const res = await fn();
          if (!settled) {
            settled = true;
            resolve(res);
          }
        } catch (err) {
          if (!settled) {
            settled = true;
            reject(err);
          }
        }
      },
      onCancel: () => {
        if (!settled) {
          settled = true;
          resolve(null);
        }
      },
    };

    if (signal) {
      signal.addEventListener(
        'abort',
        () => {
          const idx = pendingRenderQueue.indexOf(job);
          if (idx !== -1) {
            pendingRenderQueue.splice(idx, 1);
            job.onCancel();
          }
        },
        { once: true }
      );
    }

    pendingRenderQueue.push(job);
    pumpRenderQueue();
  });
}

export interface PdfTextSpan {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

function closeCachedEntry(entry: CachedPdfBitmap | undefined): void {
  if (!entry) return;
  try {
    entry.bitmap.close();
  } catch {
    // Ignore already closed bitmap
  }
}

function scheduleBitmapClose(entry: CachedPdfBitmap | undefined): void {
  if (!entry) return;
  if (typeof window !== 'undefined') {
    window.setTimeout(() => closeCachedEntry(entry), 600);
  } else {
    closeCachedEntry(entry);
  }
}

function isRenderCancelledError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = 'name' in err ? String((err as { name?: unknown }).name ?? '') : '';
  const msg = 'message' in err ? String((err as { message?: unknown }).message ?? '') : '';
  return name === 'RenderingCancelledException' || msg.toLowerCase().includes('cancelled');
}

export async function loadPdfProxy(blobId: string): Promise<pdfjsLib.PDFDocumentProxy | null> {
  if (docCache.has(blobId)) {
    const existing = docCache.get(blobId)!;
    docCache.delete(blobId);
    docCache.set(blobId, existing);
    return existing;
  }
  const blob = await loadBlob(blobId);
  if (!blob) return null;
  const buf = await blob.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buf),
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    iccUrl: '/pdfjs/iccs/',
    wasmUrl: '/pdfjs/wasm/',
  });
  const proxy = await loadingTask.promise;
  if (docCache.size >= 4) {
    const oldestId = docCache.keys().next().value;
    if (oldestId) {
      const oldProxy = docCache.get(oldestId);
      docCache.delete(oldestId);
      void oldProxy?.cleanup();
    }
  }
  docCache.set(blobId, proxy);
  return proxy;
}

export function evictPdfPagesOutsideWindow(
  blobId: string,
  activePageNumber: number,
  radius = 3
): void {
  const prefix = `${blobId}:`;
  for (const [key, stored] of pageBitmapCache.entries()) {
    if (!key.startsWith(prefix)) continue;
    const rest = key.slice(prefix.length);
    const pageNum = parseInt(rest.split(':')[0] || '0', 10);
    if (pageNum > 0 && Math.abs(pageNum - activePageNumber) > radius) {
      pageBitmapCache.delete(key);
      closeCachedEntry(stored.entry);
    }
  }
}

export function clearAllPdfCaches(): void {
  for (const stored of pageBitmapCache.values()) {
    closeCachedEntry(stored.entry);
  }
  pageBitmapCache.clear();
  pageImageBoxesCache.clear();
  pageTextCache.clear();
}

export async function renderPdfPageToBitmap(
  blobId: string,
  pageNumber: number,
  targetWidth: number,
  targetHeight: number,
  relativeZoom = 1,
  extraRotation = 0,
  dprOrOptions?: number | PdfRenderOptions
): Promise<CachedPdfBitmap | null> {
  const opts: PdfRenderOptions =
    typeof dprOrOptions === 'number'
      ? { dprOverride: dprOrOptions }
      : dprOrOptions ?? {};

  if (opts.signal?.aborted) return null;

  const normRot = ((extraRotation % 360) + 360) % 360;
  const dpr = opts.dprOverride ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
  const rawScale = computePdfRenderScale(dpr, clampRelativeZoom(relativeZoom));
  // Cap backing bitmap dimension to stay fast & crash-free on mobile GPUs
  const maxDim = 2800;
  const clampedScale = Math.min(
    rawScale,
    maxDim / Math.max(1, targetWidth),
    maxDim / Math.max(1, targetHeight)
  );
  const quantScale = Math.max(0.75, Math.round(clampedScale * 4) / 4);
  const pageKey = `${blobId}:${pageNumber}`;
  const key = `${pageKey}:${normRot}:${quantScale.toFixed(2)}`;

  const stored = pageBitmapCache.get(pageKey);
  if (
    stored &&
    stored.rot === normRot &&
    (stored.quantScale === quantScale ||
      (opts.allowLargerCached && stored.quantScale >= quantScale)) &&
    stored.entry.width > 0 &&
    stored.entry.height > 0
  ) {
    pageBitmapCache.delete(pageKey);
    pageBitmapCache.set(pageKey, stored);
    return stored.entry;
  }

  const existing = inFlightRenders.get(key);
  if (existing) {
    existing.waiters++;
    if (opts.signal) {
      opts.signal.addEventListener(
        'abort',
        () => {
          existing.waiters = Math.max(0, existing.waiters - 1);
          if (existing.waiters === 0) {
            existing.cancelUnderlying();
          }
        },
        { once: true }
      );
    }
    const result = await existing.promise;
    return opts.signal?.aborted ? null : result;
  }

  let activeRenderTask: { cancel: () => void; promise: Promise<void> } | null = null;
  let cancelledByAllWaiters = false;

  const record = {
    waiters: 1,
    cancelUnderlying: () => {
      cancelledByAllWaiters = true;
      try {
        activeRenderTask?.cancel();
      } catch {
        // Ignore cancel failures
      }
    },
    promise: Promise.resolve<CachedPdfBitmap | null>(null),
  };

  if (opts.signal) {
    opts.signal.addEventListener(
      'abort',
      () => {
        record.waiters = Math.max(0, record.waiters - 1);
        if (record.waiters === 0) {
          record.cancelUnderlying();
        }
      },
      { once: true }
    );
  }

  record.promise = enqueuePdfRenderSlot(
    async (): Promise<CachedPdfBitmap | null> => {
      if (cancelledByAllWaiters || opts.signal?.aborted) return null;

      const proxy = await loadPdfProxy(blobId);
      if (!proxy) {
        throw new Error('PDF file missing from local storage');
      }
      if (pageNumber < 1 || pageNumber > proxy.numPages) {
        throw new Error(`Invalid PDF page ${pageNumber}`);
      }

      const page = await proxy.getPage(pageNumber);
      if (cancelledByAllWaiters || opts.signal?.aborted) return null;

      const totalRot = (page.rotate + normRot) % 360;
      const vp1 = page.getViewport({ scale: 1, rotation: totalRot });
      const fitScale =
        Math.min(targetWidth / Math.max(1, vp1.width), targetHeight / Math.max(1, vp1.height)) *
        quantScale;
      const vp = page.getViewport({ scale: fitScale, rotation: totalRot });

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Could not initialize 2D canvas context');
      }

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      try {
        activeRenderTask = page.render({ canvasContext: ctx, viewport: vp, canvas });
        await activeRenderTask.promise;
        if (cancelledByAllWaiters || opts.signal?.aborted) return null;

        const bitmap = await createImageBitmap(canvas);
        const entry: CachedPdfBitmap = {
          bitmap,
          width: canvas.width,
          height: canvas.height,
        };
        const previousForPage = pageBitmapCache.get(pageKey);
        if (previousForPage) {
          pageBitmapCache.delete(pageKey);
          scheduleBitmapClose(previousForPage.entry);
        } else if (pageBitmapCache.size >= MAX_PDF_BITMAP_CACHE) {
          const oldestKey = pageBitmapCache.keys().next().value;
          if (oldestKey) {
            const evicted = pageBitmapCache.get(oldestKey);
            pageBitmapCache.delete(oldestKey);
            scheduleBitmapClose(evicted?.entry);
          }
        }
        pageBitmapCache.set(pageKey, { entry, rot: normRot, quantScale });
        return entry;
      } catch (err) {
        if (isRenderCancelledError(err) || cancelledByAllWaiters || opts.signal?.aborted) {
          return null;
        }
        throw err;
      } finally {
        activeRenderTask = null;
        canvas.width = 0;
        canvas.height = 0;
      }
    },
    opts.priority ?? 10,
    opts.signal
  );

  inFlightRenders.set(key, record);
  try {
    const res = await record.promise;
    return opts.signal?.aborted ? null : res;
  } finally {
    inFlightRenders.delete(key);
  }
}

export async function renderPdfCoverThumbnail(
  blobId: string,
  pageNumber = 1,
  maxDim = 360
): Promise<{ thumbBlob: Blob; width: number; height: number; dominantColorHex: string } | null> {
  return await enqueuePdfRenderSlot(async () => {
    try {
      const proxy = await loadPdfProxy(blobId);
      if (!proxy || pageNumber < 1 || pageNumber > proxy.numPages) return null;
      const page = await proxy.getPage(pageNumber);
      const vp1 = page.getViewport({ scale: 1 });
      const scale = Math.min(1.5, maxDim / Math.max(vp1.width, vp1.height));
      const vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      try {
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
        let dominantColorHex = '#D97706';
        try {
          const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          dominantColorHex = extractDominantHexFromPixels(imgData.data);
        } catch {
          // ignore sampling failure
        }
        const thumbBlob = await canvasToBlob(canvas, 'image/jpeg', 0.84);
        return {
          thumbBlob,
          width: canvas.width,
          height: canvas.height,
          dominantColorHex,
        };
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    } catch {
      return null;
    }
  }, 4);
}

/**
 * Loads cached ~150px page thumbnail from IndexedDB, or renders & stores it cleanly at low queue priority.
 */
export async function getOrCreatePdfPageThumbnailBlob(
  pageId: string,
  pdfBlobId: string,
  pdfPageNumber: number,
  extraRotation = 0,
  targetWidth = 150,
  signal?: AbortSignal
): Promise<Blob | null> {
  if (signal?.aborted) return null;
  const existing = await loadPageThumbnailBlob(pageId);
  if (signal?.aborted) return null;
  if (existing) return existing;

  let activeThumbTask: { cancel: () => void; promise: Promise<void> } | null = null;
  const onAbort = () => {
    try {
      activeThumbTask?.cancel();
    } catch {
      // Ignore cancel errors
    }
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const rendered = await enqueuePdfRenderSlot(
      async () => {
        if (signal?.aborted) return null;
        try {
          const proxy = await loadPdfProxy(pdfBlobId);
          if (signal?.aborted || !proxy || pdfPageNumber < 1 || pdfPageNumber > proxy.numPages) {
            return null;
          }
          const page = await proxy.getPage(pdfPageNumber);
          if (signal?.aborted) return null;
          const totalRot = (page.rotate + ((extraRotation % 360) + 360) % 360) % 360;
          const vp1 = page.getViewport({ scale: 1, rotation: totalRot });
          const scale = Math.min(1.2, targetWidth / Math.max(1, vp1.width));
          const vp = page.getViewport({ scale, rotation: totalRot });

          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(vp.width));
          canvas.height = Math.max(1, Math.round(vp.height));
          try {
            const ctx = canvas.getContext('2d');
            if (!ctx) return null;
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            activeThumbTask = page.render({ canvasContext: ctx, viewport: vp, canvas });
            await activeThumbTask.promise;
            if (signal?.aborted) return null;
            return await canvasToBlob(canvas, 'image/jpeg', 0.78);
          } finally {
            activeThumbTask = null;
            canvas.width = 0;
            canvas.height = 0;
          }
        } catch (err) {
          if (isRenderCancelledError(err) || signal?.aborted) return null;
          return null;
        }
      },
      1,
      signal
    );

    if (rendered && !signal?.aborted) {
      await savePageThumbnailBlob(pageId, rendered);
    }
    return signal?.aborted ? null : rendered;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Renders an arbitrary PDF byte buffer page to RGBA for post-export visual verification.
 */
export async function renderRawPdfBytesPageToRgba(
  pdfBytes: ArrayBuffer,
  pageIndex: number,
  maxWidth = 560
): Promise<{ rgba: Uint8ClampedArray; width: number; height: number } | null> {
  try {
    const task = pdfjsLib.getDocument({
      data: new Uint8Array(pdfBytes.slice(0)),
      cMapUrl: '/pdfjs/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/pdfjs/standard_fonts/',
      iccUrl: '/pdfjs/iccs/',
      wasmUrl: '/pdfjs/wasm/',
    });
    const proxy = await task.promise;
    try {
      const pageNum = pageIndex + 1;
      if (pageNum < 1 || pageNum > proxy.numPages) return null;
      const page = await proxy.getPage(pageNum);
      const vp1 = page.getViewport({ scale: 1 });
      const scale = Math.min(1.5, maxWidth / Math.max(1, vp1.width));
      const vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      try {
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        return { rgba: img.data, width: canvas.width, height: canvas.height };
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    } finally {
      await proxy.cleanup();
    }
  } catch {
    return null;
  }
}

export async function extractPdfPageText(
  blobId: string,
  pageNumber: number,
  pageWidth: number,
  pageHeight: number,
  extraRotation = 0
): Promise<{ fullText: string; spans: PdfTextSpan[] }> {
  const normRot = ((extraRotation % 360) + 360) % 360;
  const cacheKey = `${blobId}:${pageNumber}:${normRot}:${Math.round(pageWidth)}x${Math.round(pageHeight)}`;
  const cached = pageTextCache.get(cacheKey);
  if (cached) return cached;

  const proxy = await loadPdfProxy(blobId);
  if (!proxy || pageNumber < 1 || pageNumber > proxy.numPages) {
    return { fullText: '', spans: [] };
  }
  const page = await proxy.getPage(pageNumber);
  const totalRot = (page.rotate + normRot) % 360;
  const vp1 = page.getViewport({ scale: 1, rotation: totalRot });
  const fitScale = Math.min(
    pageWidth / Math.max(1, vp1.width),
    pageHeight / Math.max(1, vp1.height)
  );
  const vp = page.getViewport({ scale: fitScale, rotation: totalRot });
  const content = await page.getTextContent();

  const spans: PdfTextSpan[] = [];
  const parts: string[] = [];
  for (const item of content.items) {
    if ('str' in item && item.str.trim()) {
      parts.push(item.str);
      const tx = pdfjsLib.Util.transform(vp.transform, item.transform);
      const box = computePdfTextSpanBox(tx, item.width, item.height, fitScale, item.str.length);
      spans.push({
        str: item.str,
        ...box,
      });
    }
  }
  const result = { fullText: parts.join(' '), spans };
  if (pageTextCache.size >= 36) {
    const oldest = pageTextCache.keys().next().value;
    if (oldest) pageTextCache.delete(oldest);
  }
  pageTextCache.set(cacheKey, result);
  return result;
}

export async function extractPdfPageImageRects(
  blobId: string,
  pageNumber: number,
  pageWidth: number,
  pageHeight: number,
  extraRotation = 0
): Promise<PageRect[]> {
  const normRot = ((extraRotation % 360) + 360) % 360;
  const cacheKey = `${blobId}:${pageNumber}:${normRot}:${Math.round(pageWidth)}x${Math.round(pageHeight)}`;
  const cached = pageImageBoxesCache.get(cacheKey);
  if (cached) return cached;

  try {
    const proxy = await loadPdfProxy(blobId);
    if (!proxy || pageNumber < 1 || pageNumber > proxy.numPages) return [];
    const page = await proxy.getPage(pageNumber);
    const totalRot = (page.rotate + normRot) % 360;
    const vp1 = page.getViewport({ scale: 1, rotation: totalRot });
    const fitScale = Math.min(
      pageWidth / Math.max(1, vp1.width),
      pageHeight / Math.max(1, vp1.height)
    );
    const vp = page.getViewport({ scale: fitScale, rotation: totalRot });
    const opList = await page.getOperatorList();
    const ops: PdfOpsCodeMap = {
      save: pdfjsLib.OPS.save,
      restore: pdfjsLib.OPS.restore,
      transform: pdfjsLib.OPS.transform,
      paintImageXObject: pdfjsLib.OPS.paintImageXObject,
      paintInlineImageXObject: pdfjsLib.OPS.paintInlineImageXObject,
      paintImageMaskXObject: pdfjsLib.OPS.paintImageMaskXObject,
      paintFormXObjectBegin: pdfjsLib.OPS.paintFormXObjectBegin,
      paintFormXObjectEnd: pdfjsLib.OPS.paintFormXObjectEnd,
    };
    const boxes = extractImageBoxesFromOperatorList(
      opList.fnArray,
      opList.argsArray,
      vp.transform,
      pageWidth,
      pageHeight,
      ops
    );
    if (pageImageBoxesCache.size >= 36) {
      const oldest = pageImageBoxesCache.keys().next().value;
      if (oldest) pageImageBoxesCache.delete(oldest);
    }
    pageImageBoxesCache.set(cacheKey, boxes);
    return boxes;
  } catch {
    return [];
  }
}

export async function renderPdfCropToBlob(
  blobId: string,
  pageNumber: number,
  pageWidth: number,
  pageHeight: number,
  cropRect: PageRect,
  extraRotation = 0
): Promise<{ blob: Blob; width: number; height: number }> {
  const normRot = ((extraRotation % 360) + 360) % 360;
  const proxy = await loadPdfProxy(blobId);
  if (!proxy || pageNumber < 1 || pageNumber > proxy.numPages) {
    throw new Error('Could not load PDF page for image capture');
  }
  const page = await proxy.getPage(pageNumber);
  const totalRot = (page.rotate + normRot) % 360;
  const vp1 = page.getViewport({ scale: 1, rotation: totalRot });
  const renderScale = Math.min(
    2.5,
    2400 / Math.max(1, pageWidth),
    2400 / Math.max(1, pageHeight)
  );
  const fitScale =
    Math.min(pageWidth / Math.max(1, vp1.width), pageHeight / Math.max(1, vp1.height)) *
    renderScale;
  const vp = page.getViewport({ scale: fitScale, rotation: totalRot });

  const renderCanvas = document.createElement('canvas');
  renderCanvas.width = Math.max(1, Math.round(vp.width));
  renderCanvas.height = Math.max(1, Math.round(vp.height));
  const rCtx = renderCanvas.getContext('2d');
  if (!rCtx) {
    renderCanvas.width = 0;
    renderCanvas.height = 0;
    throw new Error('Could not initialize 2D canvas context');
  }

  const outCanvas = document.createElement('canvas');
  try {
    rCtx.fillStyle = '#FFFFFF';
    rCtx.fillRect(0, 0, renderCanvas.width, renderCanvas.height);
    await page.render({ canvasContext: rCtx, viewport: vp, canvas: renderCanvas }).promise;

    const sx = Math.max(0, Math.floor((cropRect.x / Math.max(1, pageWidth)) * renderCanvas.width));
    const sy = Math.max(0, Math.floor((cropRect.y / Math.max(1, pageHeight)) * renderCanvas.height));
    const sw = Math.max(
      16,
      Math.min(
        renderCanvas.width - sx,
        Math.ceil((cropRect.w / Math.max(1, pageWidth)) * renderCanvas.width)
      )
    );
    const sh = Math.max(
      16,
      Math.min(
        renderCanvas.height - sy,
        Math.ceil((cropRect.h / Math.max(1, pageHeight)) * renderCanvas.height)
      )
    );

    outCanvas.width = sw;
    outCanvas.height = sh;
    const oCtx = outCanvas.getContext('2d');
    if (!oCtx) throw new Error('Canvas unavailable');
    oCtx.fillStyle = '#FFFFFF';
    oCtx.fillRect(0, 0, sw, sh);
    oCtx.drawImage(renderCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

    const blob = await canvasToBlob(outCanvas, 'image/png').catch(() => {
      const dataUrl = outCanvas.toDataURL('image/png');
      return dataUrlToBlob(dataUrl, 'image/png');
    });
    return { blob, width: sw, height: sh };
  } finally {
    renderCanvas.width = 0;
    renderCanvas.height = 0;
    outCanvas.width = 0;
    outCanvas.height = 0;
  }
}

export async function getPdfOutline(blobId: string): Promise<{ title: string; pageNumber: number }[]> {
  const proxy = await loadPdfProxy(blobId);
  if (!proxy) return [];
  try {
    const outline = await proxy.getOutline();
    if (!outline) return [];
    const out: { title: string; pageNumber: number }[] = [];
    for (const item of outline.slice(0, 40)) {
      let pageNumber = 1;
      if (typeof item.dest === 'string') {
        const dest = await proxy.getDestination(item.dest);
        if (dest && dest[0]) {
          pageNumber = (await proxy.getPageIndex(dest[0])) + 1;
        }
      } else if (Array.isArray(item.dest) && item.dest[0]) {
        pageNumber = (await proxy.getPageIndex(item.dest[0])) + 1;
      }
      out.push({ title: item.title, pageNumber });
    }
    return out;
  } catch {
    return [];
  }
}
