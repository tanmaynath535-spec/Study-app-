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

export const MAX_PDF_BITMAP_CACHE = 6;
export const MAX_CONCURRENT_PDF_RENDERS = 2;
export const MAX_PDF_DOC_PROXIES = 2;
export const MAX_THUMB_URL_CACHE = 32;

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
  blobId?: string;
  pageNumber?: number;
}

interface QueuedRenderJob {
  priority: number;
  blobId?: string;
  pageNumber?: number;
  signal?: AbortSignal;
  run: () => Promise<void>;
  onCancel: () => void;
}

const docCache = new Map<string, pdfjsLib.PDFDocumentProxy>();
const pageBitmapCache = new Map<string, StoredPdfBitmapEntry>();
const pendingCloseTimers = new Map<CachedPdfBitmap, number>();
const inFlightRenders = new Map<
  string,
  {
    blobId?: string;
    pageNumber?: number;
    promise: Promise<CachedPdfBitmap | null>;
    waiters: number;
    cancelUnderlying: () => void;
  }
>();
const pageImageBoxesCache = new Map<string, PageRect[]>();
const pageTextCache = new Map<string, { fullText: string; spans: PdfTextSpan[] }>();
const thumbUrlCache = new Map<string, string>();
const fileGenerations = new Map<string, number>();
let globalReleaseGen = 0;

function getBlobGeneration(blobId: string): number {
  return (fileGenerations.get(blobId) ?? 0) + globalReleaseGen * 1_000_000;
}

let activeRenderWorkers = 0;
const pendingRenderQueue: QueuedRenderJob[] = [];

function pumpRenderQueue(): void {
  while (activeRenderWorkers < MAX_CONCURRENT_PDF_RENDERS && pendingRenderQueue.length > 0) {
    // Pick highest priority job cleanly (active page -> next in direction -> outer window)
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
  signal?: AbortSignal,
  meta?: { blobId?: string; pageNumber?: number }
): Promise<T | null> {
  if (signal?.aborted) return Promise.resolve(null);
  return new Promise<T | null>((resolve, reject) => {
    let settled = false;
    const job: QueuedRenderJob = {
      priority,
      blobId: meta?.blobId,
      pageNumber: meta?.pageNumber,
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
  const pendingTimer = pendingCloseTimers.get(entry);
  if (pendingTimer !== undefined && typeof window !== 'undefined') {
    window.clearTimeout(pendingTimer);
    pendingCloseTimers.delete(entry);
  }
  try {
    entry.bitmap.close();
  } catch {
    // Ignore already closed bitmap
  }
}

function scheduleBitmapClose(entry: CachedPdfBitmap | undefined): void {
  if (!entry) return;
  if (typeof window !== 'undefined') {
    const t = window.setTimeout(() => {
      pendingCloseTimers.delete(entry);
      closeCachedEntry(entry);
    }, 350);
    pendingCloseTimers.set(entry, t);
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

export function getCachedPageThumbnailUrlSync(pageId: string): string | null {
  const url = thumbUrlCache.get(pageId) ?? null;
  if (url) {
    thumbUrlCache.delete(pageId);
    thumbUrlCache.set(pageId, url);
  }
  return url;
}

export async function loadCachedPageThumbnailUrl(pageId: string): Promise<string | null> {
  const cached = getCachedPageThumbnailUrlSync(pageId);
  if (cached) return cached;
  const blob = await loadPageThumbnailBlob(pageId);
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  if (thumbUrlCache.size >= MAX_THUMB_URL_CACHE) {
    const oldest = thumbUrlCache.keys().next().value;
    if (oldest) {
      const oldUrl = thumbUrlCache.get(oldest);
      thumbUrlCache.delete(oldest);
      if (oldUrl) URL.revokeObjectURL(oldUrl);
    }
  }
  thumbUrlCache.set(pageId, url);
  return url;
}

export function clearThumbnailUrlCache(): void {
  for (const url of thumbUrlCache.values()) {
    URL.revokeObjectURL(url);
  }
  thumbUrlCache.clear();
}

function disposePdfProxy(proxy: pdfjsLib.PDFDocumentProxy | undefined): void {
  if (!proxy) return;
  const maybeDestroy = (proxy as unknown as { destroy?: () => Promise<void> }).destroy;
  if (typeof maybeDestroy === 'function') {
    void maybeDestroy.call(proxy).catch(() => void proxy.cleanup().catch(() => undefined));
  } else {
    void proxy.cleanup().catch(() => undefined);
  }
}

export async function loadPdfProxy(blobId: string): Promise<pdfjsLib.PDFDocumentProxy | null> {
  if (docCache.has(blobId)) {
    const existing = docCache.get(blobId)!;
    docCache.delete(blobId);
    docCache.set(blobId, existing);
    return existing;
  }
  const gen = getBlobGeneration(blobId);
  const blob = await loadBlob(blobId);
  if (!blob || getBlobGeneration(blobId) !== gen) return null;
  const buf = await blob.arrayBuffer();
  if (getBlobGeneration(blobId) !== gen) return null;
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buf),
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    iccUrl: '/pdfjs/iccs/',
    wasmUrl: '/pdfjs/wasm/',
  });
  const proxy = await loadingTask.promise;
  if (getBlobGeneration(blobId) !== gen) {
    disposePdfProxy(proxy);
    return null;
  }
  while (docCache.size >= MAX_PDF_DOC_PROXIES) {
    const oldestId = docCache.keys().next().value;
    if (!oldestId) break;
    const oldProxy = docCache.get(oldestId);
    docCache.delete(oldestId);
    disposePdfProxy(oldProxy);
  }
  docCache.set(blobId, proxy);
  return proxy;
}

export function cancelPdfRendersOutsideWindow(
  blobId: string,
  keepPageNumbers: Set<number>
): void {
  for (let i = pendingRenderQueue.length - 1; i >= 0; i--) {
    const job = pendingRenderQueue[i];
    if (
      job.blobId === blobId &&
      typeof job.pageNumber === 'number' &&
      !keepPageNumbers.has(job.pageNumber)
    ) {
      pendingRenderQueue.splice(i, 1);
      job.onCancel();
    }
  }
  for (const [key, rec] of inFlightRenders.entries()) {
    if (
      rec.blobId === blobId &&
      typeof rec.pageNumber === 'number' &&
      !keepPageNumbers.has(rec.pageNumber)
    ) {
      rec.cancelUnderlying();
      inFlightRenders.delete(key);
    }
  }
}

export function evictPdfPagesOutsideWindow(
  blobId: string,
  activePageOrKeepSet: number | Set<number>,
  radius = 2
): void {
  const prefix = `${blobId}:`;
  const keepSet = typeof activePageOrKeepSet === 'number' ? null : activePageOrKeepSet;
  for (const [key, stored] of pageBitmapCache.entries()) {
    if (!key.startsWith(prefix)) continue;
    const rest = key.slice(prefix.length);
    const pageNum = parseInt(rest.split(':')[0] || '0', 10);
    if (pageNum <= 0) continue;
    const shouldKeep = keepSet
      ? keepSet.has(pageNum)
      : Math.abs(pageNum - (activePageOrKeepSet as number)) <= radius;
    if (!shouldKeep) {
      pageBitmapCache.delete(key);
      closeCachedEntry(stored.entry);
    }
  }
  if (keepSet) {
    cancelPdfRendersOutsideWindow(blobId, keepSet);
  }
}

export function releaseFilePdfResources(blobId?: string): void {
  if (!blobId) {
    globalReleaseGen += 1;
    clearAllPdfCaches();
    clearThumbnailUrlCache();
    for (const [id, proxy] of docCache.entries()) {
      docCache.delete(id);
      disposePdfProxy(proxy);
    }
    return;
  }

  fileGenerations.set(blobId, (fileGenerations.get(blobId) ?? 0) + 1);
  cancelPdfRendersOutsideWindow(blobId, new Set<number>());

  const prefix = `${blobId}:`;
  for (const [key, stored] of pageBitmapCache.entries()) {
    if (key.startsWith(prefix)) {
      pageBitmapCache.delete(key);
      closeCachedEntry(stored.entry);
    }
  }
  for (const key of pageTextCache.keys()) {
    if (key.startsWith(prefix)) pageTextCache.delete(key);
  }
  for (const key of pageImageBoxesCache.keys()) {
    if (key.startsWith(prefix)) pageImageBoxesCache.delete(key);
  }
  const proxy = docCache.get(blobId);
  if (proxy) {
    docCache.delete(blobId);
    disposePdfProxy(proxy);
  }
  clearThumbnailUrlCache();
}

export function clearAllPdfCaches(): void {
  for (let i = pendingRenderQueue.length - 1; i >= 0; i--) {
    const [job] = pendingRenderQueue.splice(i, 1);
    job?.onCancel();
  }
  for (const rec of inFlightRenders.values()) {
    rec.cancelUnderlying();
  }
  inFlightRenders.clear();
  for (const stored of pageBitmapCache.values()) {
    closeCachedEntry(stored.entry);
  }
  pageBitmapCache.clear();
  pageImageBoxesCache.clear();
  pageTextCache.clear();
}

export function getPdfCacheCounts(): {
  bitmaps: number;
  docs: number;
  queued: number;
  inFlight: number;
  thumbUrls: number;
  textEntries: number;
  imageBoxEntries: number;
} {
  return {
    bitmaps: pageBitmapCache.size,
    docs: docCache.size,
    queued: pendingRenderQueue.length,
    inFlight: inFlightRenders.size,
    thumbUrls: thumbUrlCache.size,
    textEntries: pageTextCache.size,
    imageBoxEntries: pageImageBoxesCache.size,
  };
}

export function getCachedPdfBitmapSync(
  blobId: string,
  pageNumber: number,
  extraRotation = 0
): CachedPdfBitmap | null {
  const normRot = ((extraRotation % 360) + 360) % 360;
  const pageKey = `${blobId}:${pageNumber}`;
  const stored = pageBitmapCache.get(pageKey);
  if (
    stored &&
    stored.rot === normRot &&
    stored.entry.width > 0 &&
    stored.entry.height > 0
  ) {
    return stored.entry;
  }
  return null;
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
    blobId,
    pageNumber,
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

  const renderGen = getBlobGeneration(blobId);

  record.promise = enqueuePdfRenderSlot(
    async (): Promise<CachedPdfBitmap | null> => {
      if (cancelledByAllWaiters || opts.signal?.aborted || getBlobGeneration(blobId) !== renderGen) return null;

      const proxy = await loadPdfProxy(blobId);
      if (!proxy || getBlobGeneration(blobId) !== renderGen) {
        return null;
      }
      if (pageNumber < 1 || pageNumber > proxy.numPages) {
        throw new Error(`Invalid PDF page ${pageNumber}`);
      }

      const page = await proxy.getPage(pageNumber);
      if (cancelledByAllWaiters || opts.signal?.aborted || getBlobGeneration(blobId) !== renderGen) return null;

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
        if (cancelledByAllWaiters || opts.signal?.aborted || getBlobGeneration(blobId) !== renderGen) return null;

        const bitmap = await createImageBitmap(canvas);
        if (cancelledByAllWaiters || opts.signal?.aborted || getBlobGeneration(blobId) !== renderGen) {
          bitmap.close();
          return null;
        }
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
    opts.signal,
    { blobId, pageNumber }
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
      signal,
      { blobId: pdfBlobId, pageNumber: pdfPageNumber }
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

  const gen = getBlobGeneration(blobId);
  const proxy = await loadPdfProxy(blobId);
  if (!proxy || pageNumber < 1 || pageNumber > proxy.numPages || getBlobGeneration(blobId) !== gen) {
    return { fullText: '', spans: [] };
  }
  const page = await proxy.getPage(pageNumber);
  if (getBlobGeneration(blobId) !== gen) {
    return { fullText: '', spans: [] };
  }
  const totalRot = (page.rotate + normRot) % 360;
  const vp1 = page.getViewport({ scale: 1, rotation: totalRot });
  const fitScale = Math.min(
    pageWidth / Math.max(1, vp1.width),
    pageHeight / Math.max(1, vp1.height)
  );
  const vp = page.getViewport({ scale: fitScale, rotation: totalRot });
  const content = await page.getTextContent();
  if (getBlobGeneration(blobId) !== gen) {
    return { fullText: '', spans: [] };
  }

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
  if (getBlobGeneration(blobId) !== gen) {
    return result;
  }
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

  const gen = getBlobGeneration(blobId);
  try {
    const proxy = await loadPdfProxy(blobId);
    if (!proxy || pageNumber < 1 || pageNumber > proxy.numPages || getBlobGeneration(blobId) !== gen) return [];
    const page = await proxy.getPage(pageNumber);
    if (getBlobGeneration(blobId) !== gen) return [];
    const totalRot = (page.rotate + normRot) % 360;
    const vp1 = page.getViewport({ scale: 1, rotation: totalRot });
    const fitScale = Math.min(
      pageWidth / Math.max(1, vp1.width),
      pageHeight / Math.max(1, vp1.height)
    );
    const vp = page.getViewport({ scale: fitScale, rotation: totalRot });
    const opList = await page.getOperatorList();
    if (getBlobGeneration(blobId) !== gen) return [];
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
    if (getBlobGeneration(blobId) !== gen) return boxes;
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
