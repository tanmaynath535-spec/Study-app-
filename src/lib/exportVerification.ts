import JSZip from 'jszip';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { countArchiveMediaReferences } from './ooxmlMedia';

export interface BlackAnomalyDetectionResult {
  hasBlackAnomaly: boolean;
  maxBlackRunPx: number;
  blackBlockAreaRatio: number;
  sampleRect?: { x: number; y: number; w: number; h: number };
}

export interface ExportVerificationResult {
  ok: boolean;
  blackIssueDetected: boolean;
  anomalyPages: number[];
  sourceImageCount: number;
  exportedImageCount: number;
  warningMessage?: string;
}

/**
 * Scans an RGBA buffer for suspicious contiguous solid-black rectangular blocks
 * (RGB <= 8, alpha >= 245) that are >= minBlockPx x minBlockPx in size.
 * Thin ink strokes, glyphs, and dark UI/paper tones (#18181B has RGB=24) are ignored.
 */
export function detectAnomalousBlackBlocks(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options?: {
    isDarkBackground?: boolean;
    minBlockPx?: number;
  }
): BlackAnomalyDetectionResult {
  if (options?.isDarkBackground || width <= 0 || height <= 0) {
    return { hasBlackAnomaly: false, maxBlackRunPx: 0, blackBlockAreaRatio: 0 };
  }

  const minBlockPx = Math.max(16, options?.minBlockPx ?? 24);
  const blockSize = Math.max(6, Math.floor(minBlockPx / 3));
  const cols = Math.floor(width / blockSize);
  const rows = Math.floor(height / blockSize);
  if (cols < 3 || rows < 3) {
    return { hasBlackAnomaly: false, maxBlackRunPx: 0, blackBlockAreaRatio: 0 };
  }

  const solidCell = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let darkPixels = 0;
      const total = blockSize * blockSize;
      const startY = r * blockSize;
      const startX = c * blockSize;
      for (let dy = 0; dy < blockSize; dy++) {
        const rowOff = (startY + dy) * width;
        for (let dx = 0; dx < blockSize; dx++) {
          const p = (rowOff + startX + dx) * 4;
          const R = rgba[p];
          const G = rgba[p + 1];
          const B = rgba[p + 2];
          const A = rgba[p + 3];
          if (A >= 245 && R <= 8 && G <= 8 && B <= 8) {
            darkPixels++;
          }
        }
      }
      if (darkPixels >= total * 0.96) {
        solidCell[r * cols + c] = 1;
      }
    }
  }

  // Check if at least a 3x3 cluster of solid cells exists (~24x24px+ contiguous solid black rectangle)
  let maxClusterSpan = 0;
  let totalSolidCells = 0;
  let sampleRect: { x: number; y: number; w: number; h: number } | undefined;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (!solidCell[r * cols + c]) continue;
      totalSolidCells++;
      if (r + 2 < rows && c + 2 < cols) {
        let all3x3 = true;
        for (let dr = 0; dr < 3 && all3x3; dr++) {
          for (let dc = 0; dc < 3; dc++) {
            if (!solidCell[(r + dr) * cols + (c + dc)]) {
              all3x3 = false;
              break;
            }
          }
        }
        if (all3x3) {
          // Measure horizontal run from (r,c)
          let runW = 3;
          while (c + runW < cols && solidCell[r * cols + (c + runW)]) runW++;
          const runPx = runW * blockSize;
          if (runPx > maxClusterSpan) {
            maxClusterSpan = runPx;
            sampleRect = {
              x: c * blockSize,
              y: r * blockSize,
              w: runPx,
              h: 3 * blockSize,
            };
          }
        }
      }
    }
  }

  const ratio = totalSolidCells / (cols * rows);
  const hasBlackAnomaly = maxClusterSpan >= minBlockPx;
  return {
    hasBlackAnomaly,
    maxBlackRunPx: maxClusterSpan,
    blackBlockAreaRatio: ratio,
    sampleRect,
  };
}

/**
 * Counts embedded Image XObjects across all pages (and Form XObjects) of a PDF byte buffer.
 */
export async function countPdfEmbeddedImages(pdfBytes: ArrayBuffer): Promise<number> {
  try {
    const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
    const seen = new Set<string>();
    let count = 0;

    for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
      if (obj instanceof PDFDict) {
        const subtype = obj.get(PDFName.of('Subtype'));
        if (subtype && subtype.toString() === '/Image') {
          const key = ref.toString();
          if (!seen.has(key)) {
            seen.add(key);
            count++;
          }
        }
      } else if (obj && 'dict' in obj && (obj as { dict?: unknown }).dict instanceof PDFDict) {
        const dict = (obj as { dict: PDFDict }).dict;
        const subtype = dict.get(PDFName.of('Subtype'));
        if (subtype && subtype.toString() === '/Image') {
          const key = ref.toString();
          if (!seen.has(key)) {
            seen.add(key);
            count++;
          }
        }
      }
    }

    // Fallback scan page Resource XObject dicts if direct inline entries exist
    if (count === 0) {
      for (const pg of doc.getPages()) {
        const resources = pg.node.Resources();
        const xobjDict = resources?.lookupMaybe(PDFName.of('XObject'), PDFDict);
        if (xobjDict) {
          for (const [, val] of xobjDict.entries()) {
            const resolved = doc.context.lookup(val);
            const dict =
              resolved instanceof PDFDict
                ? resolved
                : resolved && 'dict' in resolved && (resolved as { dict?: unknown }).dict instanceof PDFDict
                  ? (resolved as { dict: PDFDict }).dict
                  : null;
            if (dict?.get(PDFName.of('Subtype'))?.toString() === '/Image') {
              count++;
            }
          }
        }
      }
    }
    return count;
  } catch {
    return 0;
  }
}

export async function verifyExportedBlob(params: {
  blob: Blob;
  format: string;
  sourceImageCount?: number;
  darkPageIndices?: number[];
  renderPdfPageToRgba?: (
    pdfBytes: ArrayBuffer,
    pageIndex: number
  ) => Promise<{ rgba: Uint8ClampedArray; width: number; height: number } | null>;
  decodeImageBlobToRgba?: (
    blob: Blob
  ) => Promise<{ rgba: Uint8ClampedArray; width: number; height: number } | null>;
}): Promise<ExportVerificationResult> {
  const sourceImageCount = params.sourceImageCount ?? 0;
  const darkSet = new Set(params.darkPageIndices ?? []);

  if (params.format === 'pdf') {
    const buf = await params.blob.arrayBuffer();
    const doc = await PDFDocument.load(buf, { ignoreEncryption: true });
    const pageCount = doc.getPageCount();
    const exportedImageCount = await countPdfEmbeddedImages(buf);
    const anomalyPages: number[] = [];

    if (params.renderPdfPageToRgba) {
      // Sample all pages up to 16; beyond 16, sample evenly + first/middle/last
      const indices: number[] = [];
      if (pageCount <= 16) {
        for (let i = 0; i < pageCount; i++) indices.push(i);
      } else {
        for (let i = 0; i < 6; i++) indices.push(i);
        const mid = Math.floor(pageCount / 2);
        indices.push(mid - 1, mid, mid + 1);
        for (let i = Math.max(0, pageCount - 3); i < pageCount; i++) indices.push(i);
      }
      const uniqueIndices = [...new Set(indices)].filter((i) => i >= 0 && i < pageCount);
      for (const idx of uniqueIndices) {
        const rendered = await params.renderPdfPageToRgba(buf, idx);
        if (!rendered) continue;
        const res = detectAnomalousBlackBlocks(
          rendered.rgba,
          rendered.width,
          rendered.height,
          { isDarkBackground: darkSet.has(idx) }
        );
        if (res.hasBlackAnomaly) {
          anomalyPages.push(idx + 1);
        }
      }
    }

    const blackIssueDetected = anomalyPages.length > 0;
    let warningMessage: string | undefined;
    if (blackIssueDetected) {
      warningMessage = `Black region detected on exported page ${anomalyPages.join(', ')}`;
    } else if (sourceImageCount > 0 && exportedImageCount === 0) {
      warningMessage = 'Some embedded pictures could not be verified in the exported PDF';
    }

    return {
      ok: !blackIssueDetected && (sourceImageCount === 0 || exportedImageCount > 0),
      blackIssueDetected,
      anomalyPages,
      sourceImageCount,
      exportedImageCount,
      warningMessage,
    };
  }

  if (params.format === 'docx' || params.format === 'pptx') {
    try {
      const zip = await JSZip.loadAsync(await params.blob.arrayBuffer());
      const counts = await countArchiveMediaReferences(zip);
      const ok = sourceImageCount === 0 || counts.uniqueMediaCount >= sourceImageCount;
      return {
        ok,
        blackIssueDetected: false,
        anomalyPages: [],
        sourceImageCount,
        exportedImageCount: counts.uniqueMediaCount,
        warningMessage: ok
          ? undefined
          : `Expected ${sourceImageCount} embedded pictures, exported ${counts.uniqueMediaCount}`,
      };
    } catch {
      return {
        ok: false,
        blackIssueDetected: false,
        anomalyPages: [],
        sourceImageCount,
        exportedImageCount: 0,
        warningMessage: 'Could not inspect exported document package',
      };
    }
  }

  if (
    (params.format === 'image' || params.format === 'png' || params.format === 'jpeg') &&
    params.decodeImageBlobToRgba
  ) {
    const decoded = await params.decodeImageBlobToRgba(params.blob);
    if (decoded) {
      const res = detectAnomalousBlackBlocks(
        decoded.rgba,
        decoded.width,
        decoded.height,
        { isDarkBackground: darkSet.has(0) }
      );
      return {
        ok: !res.hasBlackAnomaly,
        blackIssueDetected: res.hasBlackAnomaly,
        anomalyPages: res.hasBlackAnomaly ? [1] : [],
        sourceImageCount,
        exportedImageCount: sourceImageCount,
        warningMessage: res.hasBlackAnomaly
          ? 'Black patch detected in exported image'
          : undefined,
      };
    }
  }

  return {
    ok: true,
    blackIssueDetected: false,
    anomalyPages: [],
    sourceImageCount,
    exportedImageCount: sourceImageCount,
  };
}
