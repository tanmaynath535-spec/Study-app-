import JSZip from 'jszip';
import { renderPdfPageToBitmap, renderRawPdfBytesPageToRgba } from '../components/editor/pdfEngine';
import { exportFileToAnnotatedPdf } from '../db/backup';
import { canvasToBlob, loadBlob } from '../db/database';
import { parseCssColor } from './colorUtils';
import { getFontChip, getPaperColor } from './constants';
import {
  detectAnomalousBlackBlocks,
  verifyExportedBlob,
  type ExportVerificationResult,
} from './exportVerification';
import { buildInkOutline, drawFreehandPolygon } from './ink';
import { countArchiveMediaReferences } from './ooxmlMedia';
import {
  applyDocxEditsToArchive,
  applyPptxEditsToArchive,
  getExportCapability,
  getExportFormatLabel,
  resolveFileOriginalFormat,
  type ExportCapabilityInfo,
  type ExportFormatChoice,
  type ExportQuality,
  type PageTextNote,
  type RenderedPageAsset,
} from './ooxmlExport';
import { buildImageFilterCss } from './pdfSelect';
import type {
  PdfTextAnnotation,
  StickyElement,
  StudyFile,
  StudyPage,
  TextElement,
} from '../types/models';

export {
  applyDocxEditsToArchive,
  applyPptxEditsToArchive,
  getExportCapability,
  getExportFormatLabel,
  resolveFileOriginalFormat,
};
export type {
  ExportCapabilityInfo,
  ExportFormatChoice,
  ExportQuality,
  ExportVerificationResult,
  PageTextNote,
  RenderedPageAsset,
};

export interface ExportPreviewPageItem {
  pageIndex: number;
  pageNumber: number;
  url: string;
  width: number;
  height: number;
  hasBlackWarning: boolean;
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function pageHasVisualAnnotations(page: StudyPage): boolean {
  const hasVisibleElements = page.elements.some((el) => {
    if (el.type === 'text' || el.type === 'sticky') return false;
    return el.type !== 'stroke' || (el.tool as string) !== 'eraser';
  });
  return hasVisibleElements || (page.pdfAnnotations?.length ?? 0) > 0;
}

function extractPageTextNotes(page: StudyPage): PageTextNote[] {
  const notes: PageTextNote[] = [];
  for (const el of page.elements) {
    if ((el.type === 'text' || el.type === 'sticky') && el.text.trim()) {
      notes.push({
        text: el.text,
        x: el.x,
        y: el.y,
        w: el.w,
        h: el.h,
        fontSize: el.fontSize,
        bold: el.bold,
        color: el.color,
      });
    }
  }
  return notes;
}

function getScaleForQuality(quality: ExportQuality): { scale: number; jpegQuality: number } {
  if (quality === 'high') return { scale: 2.2, jpegQuality: 0.94 };
  if (quality === 'compressed') return { scale: 1.25, jpegQuality: 0.78 };
  return { scale: 1.7, jpegQuality: 0.88 };
}

function isDarkPaperColor(paperColor?: StudyPage['paperColor']): boolean {
  return paperColor === 'dark';
}

function drawPaperBackgroundOnCanvas(
  ctx: CanvasRenderingContext2D,
  page: StudyPage
): void {
  const paper = getPaperColor(page.paperColor);
  ctx.fillStyle = paper.bgHex;
  ctx.fillRect(0, 0, page.width, page.height);

  ctx.strokeStyle = paper.lineHex;
  ctx.fillStyle = paper.lineHex;
  if (page.template === 'lined' || page.template === 'cornell') {
    ctx.lineWidth = 1;
    for (let y = 76; y < page.height - 32; y += 34) {
      ctx.beginPath();
      ctx.moveTo(24, y);
      ctx.lineTo(page.width - 24, y);
      ctx.stroke();
    }
    if (page.template === 'cornell') {
      ctx.strokeStyle = 'rgba(239, 68, 68, 0.55)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(190, 0);
      ctx.lineTo(190, page.height);
      ctx.stroke();
    }
  } else if (page.template === 'grid') {
    ctx.lineWidth = 0.8;
    for (let x = 28; x < page.width; x += 28) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, page.height);
      ctx.stroke();
    }
    for (let y = 28; y < page.height; y += 28) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(page.width, y);
      ctx.stroke();
    }
  } else if (page.template === 'dotted') {
    for (let x = 28; x < page.width - 16; x += 28) {
      for (let y = 28; y < page.height - 16; y += 28) {
        ctx.beginPath();
        ctx.arc(x, y, 1.35, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
}

function drawWrappedBoxText(
  ctx: CanvasRenderingContext2D,
  el: TextElement | StickyElement,
  padX: number,
  padY: number
): void {
  const chip = getFontChip(el.fontChip);
  const fSize = el.fontSize ?? (el.type === 'sticky' ? 15 : 18);
  const weight = el.bold || chip.defaultBold ? '700' : '400';
  const style = el.italic ? 'italic' : 'normal';
  ctx.font = `${style} ${weight} ${fSize}px ${chip.cssFamily}`;
  ctx.fillStyle = el.color || '#111827';
  ctx.textBaseline = 'top';
  ctx.textAlign = el.align ?? 'left';

  const maxW = Math.max(24, el.w - padX * 2);
  const lineH = fSize * 1.35;
  let drawY = el.y + padY;

  for (const para of el.text.split(/\r?\n/)) {
    const words = para.split(' ');
    let line = '';
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width > maxW && line) {
        const tx =
          el.align === 'center'
            ? el.x + el.w / 2
            : el.align === 'right'
              ? el.x + el.w - padX
              : el.x + padX;
        ctx.fillText(line, tx, drawY);
        if (el.underline) {
          const tw = ctx.measureText(line).width;
          const ux = el.align === 'center' ? tx - tw / 2 : el.align === 'right' ? tx - tw : tx;
          ctx.fillRect(ux, drawY + fSize + 1, tw, 1.2);
        }
        drawY += lineH;
        line = word;
      } else {
        line = test;
      }
    }
    const tx =
      el.align === 'center'
        ? el.x + el.w / 2
        : el.align === 'right'
          ? el.x + el.w - padX
          : el.x + padX;
    ctx.fillText(line, tx, drawY);
    if (el.underline && line) {
      const tw = ctx.measureText(line).width;
      const ux = el.align === 'center' ? tx - tw / 2 : el.align === 'right' ? tx - tw : tx;
      ctx.fillRect(ux, drawY + fSize + 1, tw, 1.2);
    }
    drawY += lineH;
    if (drawY > el.y + el.h - 6) break;
  }
}

export async function renderPageToImageBlob(
  file: StudyFile,
  page: StudyPage,
  opts: {
    includeBase: boolean;
    includeTextElements: boolean;
    quality: ExportQuality;
    mimeType?: 'image/png' | 'image/jpeg';
    scaleOverride?: number;
    allowLargerCached?: boolean;
  }
): Promise<Blob> {
  const qualityScale = getScaleForQuality(opts.quality);
  const scale = opts.scaleOverride ?? qualityScale.scale;
  const jpegQuality = qualityScale.jpegQuality;
  // Overlay-only layers MUST retain alpha transparency as PNG; opaque JPEG is only permitted with a solid base fill
  const mime: 'image/png' | 'image/jpeg' = !opts.includeBase
    ? 'image/png'
    : opts.mimeType ?? 'image/png';

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(page.width * scale));
  canvas.height = Math.max(1, Math.round(page.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable');

  try {
    ctx.scale(scale, scale);

    if (mime === 'image/jpeg') {
      // Never leave uninitialized black pixels behind transparent elements when saving JPEG
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, page.width, page.height);
    } else if (!opts.includeBase) {
      ctx.clearRect(0, 0, page.width, page.height);
    }

    if (opts.includeBase) {
      const activePdfBlobId = page.pdfBlobId ?? file.pdfBlobId;
      if (activePdfBlobId && page.pdfPageNumber) {
        const entry = await renderPdfPageToBitmap(
          activePdfBlobId,
          page.pdfPageNumber,
          page.width,
          page.height,
          scale,
          page.rotationDeg ?? 0,
          { allowLargerCached: opts.allowLargerCached ?? Boolean(opts.scaleOverride) }
        );
        if (entry) {
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, page.width, page.height);
          ctx.drawImage(entry.bitmap, 0, 0, page.width, page.height);
        } else {
          drawPaperBackgroundOnCanvas(ctx, page);
        }
      } else {
        drawPaperBackgroundOnCanvas(ctx, page);
      }

      if (page.bgImageBlobId) {
        const bgBlob = await loadBlob(page.bgImageBlobId);
        if (bgBlob) {
          const bmp = await createImageBitmap(bgBlob);
          try {
            ctx.drawImage(bmp, 0, 0, page.width, page.height);
          } finally {
            bmp.close();
          }
        }
      }
    }

    const canMultiply = opts.includeBase && !isDarkPaperColor(page.paperColor);

    // PDF Highlights / Underlines
    for (const ann of page.pdfAnnotations ?? ([] as PdfTextAnnotation[])) {
      const parsed = parseCssColor(ann.color);
      if (!parsed) continue;
      ctx.save();
      if (ann.kind === 'highlight') {
        ctx.fillStyle = ann.color;
        ctx.globalAlpha = 0.34;
        if (canMultiply) {
          ctx.globalCompositeOperation = 'multiply';
        }
        for (const r of ann.rects) ctx.fillRect(r.x, r.y, r.w, r.h);
      } else {
        ctx.strokeStyle = ann.color;
        ctx.lineWidth = 2;
        ctx.globalAlpha = 0.92;
        for (const r of ann.rects) {
          ctx.beginPath();
          ctx.moveTo(r.x, r.y + r.h);
          ctx.lineTo(r.x + r.w, r.y + r.h);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    const sorted = [...page.elements].sort((a, b) => a.zIndex - b.zIndex);
    for (const el of sorted) {
      if (el.type === 'stroke') {
        if ((el.tool as string) === 'eraser' || el.points.length === 0) continue;
        if (!parseCssColor(el.color)) continue;
        const outline = buildInkOutline(el.points, el.width, el.tool === 'highlighter');
        ctx.save();
        if (el.tool === 'highlighter' && canMultiply) {
          ctx.globalCompositeOperation = 'multiply';
        }
        drawFreehandPolygon(ctx, outline, el.color, el.opacity);
        ctx.restore();
      } else if (el.type === 'shape') {
        if (!parseCssColor(el.color)) continue;
        ctx.save();
        ctx.strokeStyle = el.color;
        ctx.lineWidth = el.strokeWidth;
        ctx.globalAlpha = el.opacity ?? 1;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        if (el.shapeKind === 'rect') {
          ctx.strokeRect(el.x, el.y, el.w, el.h);
        } else if (el.shapeKind === 'ellipse') {
          ctx.beginPath();
          ctx.ellipse(
            el.x + el.w / 2,
            el.y + el.h / 2,
            Math.abs(el.w / 2),
            Math.abs(el.h / 2),
            0,
            0,
            Math.PI * 2
          );
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.moveTo(el.x, el.y);
          ctx.lineTo(el.x + el.w, el.y + el.h);
          ctx.stroke();
          if (el.shapeKind === 'arrow') {
            const ang = Math.atan2(el.h, el.w);
            const hl = Math.max(10, el.strokeWidth * 3.5);
            for (const off of [2.55, -2.55]) {
              ctx.beginPath();
              ctx.moveTo(el.x + el.w, el.y + el.h);
              ctx.lineTo(
                el.x + el.w - Math.cos(ang + off - Math.PI) * hl,
                el.y + el.h - Math.sin(ang + off - Math.PI) * hl
              );
              ctx.stroke();
            }
          }
        }
        ctx.restore();
      } else if (el.type === 'image') {
        const b = await loadBlob(el.blobId);
        if (b) {
          const bmp = await createImageBitmap(b);
          try {
            ctx.save();
            ctx.globalAlpha = el.opacity ?? 1;
            ctx.filter = buildImageFilterCss(el.brightness, el.contrast);
            ctx.translate(el.x + el.w / 2, el.y + el.h / 2);
            if (el.rotation) ctx.rotate((el.rotation * Math.PI) / 180);
            ctx.scale(el.flipX ? -1 : 1, el.flipY ? -1 : 1);
            const crop = el.crop ?? { x: 0, y: 0, w: 1, h: 1 };
            ctx.drawImage(
              bmp,
              crop.x * bmp.width,
              crop.y * bmp.height,
              crop.w * bmp.width,
              crop.h * bmp.height,
              -el.w / 2,
              -el.h / 2,
              el.w,
              el.h
            );
            ctx.restore();
          } finally {
            bmp.close();
          }
        }
      } else if (opts.includeTextElements && el.type === 'sticky') {
        ctx.save();
        ctx.fillStyle = parseCssColor(el.bgColor) ? el.bgColor : '#FEF08A';
        ctx.globalAlpha = 0.96;
        ctx.fillRect(el.x, el.y, el.w, el.h);
        ctx.globalAlpha = 1;
        drawWrappedBoxText(ctx, el, 10, 10);
        ctx.restore();
      } else if (opts.includeTextElements && el.type === 'text') {
        ctx.save();
        const parsedBg = parseCssColor(el.bgColor);
        if (parsedBg) {
          ctx.fillStyle = el.bgColor!;
          ctx.globalAlpha = Math.min(1, parsedBg.a * 0.85);
          ctx.fillRect(el.x, el.y, el.w, el.h);
          ctx.globalAlpha = 1;
        }
        drawWrappedBoxText(ctx, el, 6, 6);
        ctx.restore();
      }
    }

    return await canvasToBlob(canvas, mime, mime === 'image/jpeg' ? jpegQuality : undefined);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

async function decodeImageBlobToRgba(
  blob: Blob
): Promise<{ rgba: Uint8ClampedArray; width: number; height: number } | null> {
  try {
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(1, 560 / Math.max(1, bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    try {
      const ctx = c.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(bmp, 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h).data;
      return { rgba: data, width: w, height: h };
    } finally {
      bmp.close();
      c.width = 0;
      c.height = 0;
    }
  } catch {
    return null;
  }
}

/**
 * Generates Export Preview thumbnails reflecting actual rendered pages & annotations
 * before committing to download, checking each preview for black occlusion anomalies.
 */
export async function generateExportPreviewPages(
  file: StudyFile,
  pages: StudyPage[],
  quality: ExportQuality,
  maxPreviewCount = 8
): Promise<ExportPreviewPageItem[]> {
  if (pages.length === 0) return [];
  const selectedIndices: number[] = [];
  if (pages.length <= maxPreviewCount) {
    for (let i = 0; i < pages.length; i++) selectedIndices.push(i);
  } else {
    selectedIndices.push(0, 1);
    const step = (pages.length - 2) / Math.max(1, maxPreviewCount - 3);
    for (let k = 1; k < maxPreviewCount - 2; k++) {
      selectedIndices.push(Math.min(pages.length - 2, Math.round(k * step)));
    }
    selectedIndices.push(pages.length - 1);
  }
  const uniqueIndices = [...new Set(selectedIndices)];
  const items: ExportPreviewPageItem[] = [];

  for (const idx of uniqueIndices) {
    const pg = pages[idx];
    const previewScale = Math.min(1.0, 420 / Math.max(1, pg.width, pg.height));
    const blob = await renderPageToImageBlob(file, pg, {
      includeBase: true,
      includeTextElements: true,
      quality,
      mimeType: 'image/png',
      scaleOverride: previewScale,
      allowLargerCached: true,
    });
    const decoded = await decodeImageBlobToRgba(blob);
    const blackCheck = decoded
      ? detectAnomalousBlackBlocks(decoded.rgba, decoded.width, decoded.height, {
          isDarkBackground: isDarkPaperColor(pg.paperColor) && !pg.pdfPageNumber,
          minBlockPx: 22,
        })
      : { hasBlackAnomaly: false };

    items.push({
      pageIndex: idx,
      pageNumber: idx + 1,
      url: URL.createObjectURL(blob),
      width: pg.width,
      height: pg.height,
      hasBlackWarning: blackCheck.hasBlackAnomaly,
    });
    await yieldToUi();
  }

  return items;
}

async function countSourceMediaForFile(
  file: StudyFile,
  pages: StudyPage[],
  origZip?: JSZip
): Promise<number> {
  let count = 0;
  for (const p of pages) {
    if (p.bgImageBlobId) count++;
    for (const el of p.elements) {
      if (el.type === 'image') count++;
    }
  }
  if (origZip) {
    const ref = await countArchiveMediaReferences(origZip);
    count = Math.max(count, ref.uniqueMediaCount);
  }
  return count;
}

export async function exportStudyFile(opts: {
  file: StudyFile;
  pages: StudyPage[];
  formatChoice: ExportFormatChoice;
  quality: ExportQuality;
  onProgress?: (pct: number, stage: string) => void;
}): Promise<{
  blob: Blob;
  filename: string;
  mimeType: string;
  verification?: ExportVerificationResult;
}> {
  const { file, pages, formatChoice, quality, onProgress } = opts;
  const safeBaseTitle = (file.title || 'StudyNest-Export').replace(/[\\/:*?"<>|]/g, '_');
  const cap = getExportCapability(file);
  const darkPageIndices = pages
    .map((p, i) => (isDarkPaperColor(p.paperColor) && !p.pdfPageNumber ? i : -1))
    .filter((i) => i >= 0);

  onProgress?.(4, 'Preparing export…');

  const runSafeVerifiedPdfExport = async (): Promise<{
    blob: Blob;
    verification: ExportVerificationResult;
  }> => {
    const sourceImageCount = await countSourceMediaForFile(file, pages);
    let pdfBlob = await exportFileToAnnotatedPdf(file, pages, {
      quality,
      onProgress: (pct, stage) => onProgress?.(Math.min(88, pct), stage),
    });
    onProgress?.(92, 'Verifying exported pages…');
    let verification = await verifyExportedBlob({
      blob: pdfBlob,
      format: 'pdf',
      sourceImageCount,
      darkPageIndices,
      renderPdfPageToRgba: (buf, idx) => renderRawPdfBytesPageToRgba(buf, idx, 560),
    });

    if (verification.blackIssueDetected) {
      onProgress?.(94, 'Applying safe render recovery…');
      pdfBlob = await exportFileToAnnotatedPdf(file, pages, {
        quality,
        onProgress: (pct, stage) => onProgress?.(Math.min(96, pct), stage),
        renderSafeCompositePage: (pg) =>
          renderPageToImageBlob(file, pg, {
            includeBase: true,
            includeTextElements: true,
            quality: quality === 'compressed' ? 'standard' : quality,
            mimeType: 'image/png',
          }),
      });
      verification = await verifyExportedBlob({
        blob: pdfBlob,
        format: 'pdf',
        sourceImageCount,
        darkPageIndices,
        renderPdfPageToRgba: (buf, idx) => renderRawPdfBytesPageToRgba(buf, idx, 560),
      });
    }

    return { blob: pdfBlob, verification };
  };

  // 1. Standard / Native PDF or Fallback PDF export
  if (
    formatChoice === 'pdf' ||
    (formatChoice === 'original' &&
      (cap.originalFormat === 'pdf' ||
        cap.originalFormat === 'notebook' ||
        cap.originalFormat === 'scan'))
  ) {
    const { blob, verification } = await runSafeVerifiedPdfExport();
    onProgress?.(100, 'Ready');
    return {
      blob,
      filename: `${safeBaseTitle}.pdf`,
      mimeType: 'application/pdf',
      verification,
    };
  }

  // 2. ZIP of rendered high-resolution page images
  if (formatChoice === 'images_zip') {
    const zip = new JSZip();
    const ext = quality === 'compressed' ? 'jpg' : 'png';
    const mime = quality === 'compressed' ? 'image/jpeg' : 'image/png';
    for (let i = 0; i < pages.length; i++) {
      onProgress?.(
        Math.round(8 + ((i + 1) / Math.max(1, pages.length)) * 82),
        `Rendering page ${i + 1} of ${pages.length}…`
      );
      const imgBlob = await renderPageToImageBlob(file, pages[i], {
        includeBase: true,
        includeTextElements: true,
        quality,
        mimeType: mime,
      });
      zip.file(`${safeBaseTitle}_page_${String(i + 1).padStart(3, '0')}.${ext}`, await imgBlob.arrayBuffer());
      if ((i + 1) % 2 === 0) await yieldToUi();
    }
    onProgress?.(94, 'Packaging ZIP…');
    const outZip = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
    onProgress?.(100, 'Ready');
    return {
      blob: outZip,
      filename: `${safeBaseTitle}_pages.zip`,
      mimeType: 'application/zip',
    };
  }

  // 3. Original + Separate Annotations PDF bundle
  if (formatChoice === 'original_plus_pdf') {
    const zip = new JSZip();
    if (file.originalBlobId) {
      const origBlob = await loadBlob(file.originalBlobId);
      if (origBlob) {
        const origName =
          file.originalFileName || `${safeBaseTitle}${cap.originalExtension}`;
        zip.file(origName, await origBlob.arrayBuffer());
      }
    }
    onProgress?.(20, 'Building annotations PDF…');
    const { blob: annPdf, verification } = await runSafeVerifiedPdfExport();
    zip.file(`${safeBaseTitle}_with_annotations.pdf`, await annPdf.arrayBuffer());
    onProgress?.(95, 'Creating bundle…');
    const bundle = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
    onProgress?.(100, 'Ready');
    return {
      blob: bundle,
      filename: `${safeBaseTitle}_bundle.zip`,
      mimeType: 'application/zip',
      verification,
    };
  }

  // 4. Native DOCX export (OOXML in-place package preservation)
  if (formatChoice === 'original' && cap.originalFormat === 'docx') {
    const origBlob = file.originalBlobId ? await loadBlob(file.originalBlobId) : null;
    if (!origBlob) {
      const { blob, verification } = await runSafeVerifiedPdfExport();
      return {
        blob,
        filename: `${safeBaseTitle}.pdf`,
        mimeType: 'application/pdf',
        verification,
      };
    }
    const zip = await JSZip.loadAsync(origBlob);
    const sourceImageCount = await countSourceMediaForFile(file, pages, zip);
    const assetsByPageId = new Map<string, RenderedPageAsset>();

    for (let i = 0; i < pages.length; i++) {
      const pg = pages[i];
      onProgress?.(
        Math.round(10 + ((i + 1) / Math.max(1, pages.length)) * 75),
        `Preparing Word section ${i + 1} of ${pages.length}…`
      );
      const isOrigSection = pg.sourceSectionIndex !== undefined;
      const textNotes = extractPageTextNotes(pg);
      let overlayPngBytes: Uint8Array | undefined;
      let fullPagePngBytes: Uint8Array | undefined;

      if (isOrigSection && pageHasVisualAnnotations(pg)) {
        const b = await renderPageToImageBlob(file, pg, {
          includeBase: false,
          includeTextElements: false,
          quality,
          mimeType: 'image/png',
        });
        overlayPngBytes = new Uint8Array(await b.arrayBuffer());
      } else if (!isOrigSection) {
        const b = await renderPageToImageBlob(file, pg, {
          includeBase: true,
          includeTextElements: false,
          quality,
          mimeType: 'image/png',
        });
        fullPagePngBytes = new Uint8Array(await b.arrayBuffer());
      }
      assetsByPageId.set(pg.id, { overlayPngBytes, fullPagePngBytes, textNotes });
      if ((i + 1) % 2 === 0) await yieldToUi();
    }

    onProgress?.(88, 'Updating Word document package…');
    await applyDocxEditsToArchive(zip, { pages, assetsByPageId });
    onProgress?.(94, 'Verifying Word images…');
    const outDocx = await zip.generateAsync({
      type: 'blob',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      compression: 'DEFLATE',
    });
    const verification = await verifyExportedBlob({
      blob: outDocx,
      format: 'docx',
      sourceImageCount,
    });
    if (!verification.ok) {
      onProgress?.(96, 'Retrying via safe verified PDF…');
      const fallback = await runSafeVerifiedPdfExport();
      onProgress?.(100, 'Ready');
      return {
        blob: fallback.blob,
        filename: `${safeBaseTitle}.pdf`,
        mimeType: 'application/pdf',
        verification: {
          ...fallback.verification,
          warningMessage:
            verification.warningMessage ||
            fallback.verification.warningMessage ||
            'Exported as a verified PDF so every embedded image stays intact.',
        },
      };
    }
    onProgress?.(100, 'Ready');
    return {
      blob: outDocx,
      filename: `${safeBaseTitle}.docx`,
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      verification,
    };
  }

  // 5. Native PPTX export (OOXML in-place slide & theme preservation)
  if (formatChoice === 'original' && cap.originalFormat === 'pptx') {
    const origBlob = file.originalBlobId ? await loadBlob(file.originalBlobId) : null;
    if (!origBlob) {
      const { blob, verification } = await runSafeVerifiedPdfExport();
      return {
        blob,
        filename: `${safeBaseTitle}.pdf`,
        mimeType: 'application/pdf',
        verification,
      };
    }
    const zip = await JSZip.loadAsync(origBlob);
    const sourceImageCount = await countSourceMediaForFile(file, pages, zip);
    const assetsByPageId = new Map<string, RenderedPageAsset>();

    for (let i = 0; i < pages.length; i++) {
      const pg = pages[i];
      onProgress?.(
        Math.round(10 + ((i + 1) / Math.max(1, pages.length)) * 75),
        `Preparing Slide ${i + 1} of ${pages.length}…`
      );
      const isOrigSlide = pg.sourceSlideNumber !== undefined;
      const textNotes = extractPageTextNotes(pg);
      let overlayPngBytes: Uint8Array | undefined;
      let fullPagePngBytes: Uint8Array | undefined;

      if (isOrigSlide && pageHasVisualAnnotations(pg)) {
        const b = await renderPageToImageBlob(file, pg, {
          includeBase: false,
          includeTextElements: false,
          quality,
          mimeType: 'image/png',
        });
        overlayPngBytes = new Uint8Array(await b.arrayBuffer());
      } else if (!isOrigSlide) {
        const b = await renderPageToImageBlob(file, pg, {
          includeBase: true,
          includeTextElements: false,
          quality,
          mimeType: 'image/png',
        });
        fullPagePngBytes = new Uint8Array(await b.arrayBuffer());
      }
      assetsByPageId.set(pg.id, { overlayPngBytes, fullPagePngBytes, textNotes });
      if ((i + 1) % 2 === 0) await yieldToUi();
    }

    onProgress?.(88, 'Updating PowerPoint presentation…');
    await applyPptxEditsToArchive(zip, { pages, assetsByPageId });
    onProgress?.(94, 'Verifying Slide media…');
    const outPptx = await zip.generateAsync({
      type: 'blob',
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      compression: 'DEFLATE',
    });
    const verification = await verifyExportedBlob({
      blob: outPptx,
      format: 'pptx',
      sourceImageCount,
    });
    if (!verification.ok) {
      onProgress?.(96, 'Retrying via safe verified PDF…');
      const fallback = await runSafeVerifiedPdfExport();
      onProgress?.(100, 'Ready');
      return {
        blob: fallback.blob,
        filename: `${safeBaseTitle}.pdf`,
        mimeType: 'application/pdf',
        verification: {
          ...fallback.verification,
          warningMessage:
            verification.warningMessage ||
            fallback.verification.warningMessage ||
            'Exported as a verified PDF so every slide picture stays intact.',
        },
      };
    }
    onProgress?.(100, 'Ready');
    return {
      blob: outPptx,
      filename: `${safeBaseTitle}.pptx`,
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      verification,
    };
  }

  // 6. Native Photo export
  if (formatChoice === 'original' && cap.originalFormat === 'image') {
    if (pages.length === 1) {
      const pg = pages[0];
      const imgEls = pg.elements.filter((e) => e.type === 'image');
      const onlySingleUneditedPhoto =
        imgEls.length === 1 &&
        pg.elements.length === 1 &&
        (pg.rotationDeg ?? 0) === 0 &&
        !imgEls[0].crop &&
        !imgEls[0].flipX &&
        !imgEls[0].flipY &&
        (imgEls[0].brightness ?? 100) === 100 &&
        (imgEls[0].contrast ?? 100) === 100 &&
        (pg.pdfAnnotations?.length ?? 0) === 0;

      if (onlySingleUneditedPhoto) {
        const exactBlob =
          (file.originalBlobId ? await loadBlob(file.originalBlobId) : null) ??
          (await loadBlob(imgEls[0].blobId));
        if (exactBlob) {
          onProgress?.(100, 'Ready');
          const mime = exactBlob.type || file.originalMimeType || 'image/png';
          const ext = mime.includes('jpeg') || mime.includes('jpg') ? '.jpg' : mime.includes('webp') ? '.webp' : '.png';
          return {
            blob: exactBlob,
            filename: file.originalFileName || `${safeBaseTitle}${ext}`,
            mimeType: mime,
          };
        }
      }

      onProgress?.(50, 'Rendering edited image…');
      let mime: 'image/jpeg' | 'image/png' = quality === 'compressed' ? 'image/jpeg' : 'image/png';
      let outImg = await renderPageToImageBlob(file, pg, {
        includeBase: true,
        includeTextElements: true,
        quality,
        mimeType: mime,
      });
      let verification = await verifyExportedBlob({
        blob: outImg,
        format: 'image',
        sourceImageCount: 1,
        darkPageIndices,
        decodeImageBlobToRgba,
      });
      if (mime === 'image/jpeg' && verification.blackIssueDetected) {
        onProgress?.(78, 'Re-rendering as lossless PNG…');
        mime = 'image/png';
        outImg = await renderPageToImageBlob(file, pg, {
          includeBase: true,
          includeTextElements: true,
          quality: 'high',
          mimeType: 'image/png',
        });
        verification = await verifyExportedBlob({
          blob: outImg,
          format: 'image',
          sourceImageCount: 1,
          darkPageIndices,
          decodeImageBlobToRgba,
        });
      }
      onProgress?.(100, 'Ready');
      return {
        blob: outImg,
        filename: `${safeBaseTitle}.${mime === 'image/jpeg' ? 'jpg' : 'png'}`,
        mimeType: mime,
        verification,
      };
    }

    return exportStudyFile({
      file,
      pages,
      formatChoice: 'images_zip',
      quality,
      onProgress,
    });
  }

  // 7. Native TXT export
  if (formatChoice === 'original' && cap.originalFormat === 'txt') {
    const origTxt = file.originalBlobId ? await (await loadBlob(file.originalBlobId))?.text() : '';
    const extraNotes = pages
      .map((pg, idx) => {
        const notes = extractPageTextNotes(pg).map((n) => n.text.trim()).filter(Boolean);
        return notes.length ? `\n\n--- Notes (Page ${idx + 1}) ---\n${notes.join('\n')}` : '';
      })
      .join('');
    const outTxt = `${origTxt ?? ''}${extraNotes}`.trim();
    onProgress?.(100, 'Ready');
    return {
      blob: new Blob([outTxt], { type: 'text/plain;charset=utf-8' }),
      filename: `${safeBaseTitle}.txt`,
      mimeType: 'text/plain;charset=utf-8',
    };
  }

  const { blob: pdfBlob, verification } = await runSafeVerifiedPdfExport();
  onProgress?.(100, 'Ready');
  return { blob: pdfBlob, filename: `${safeBaseTitle}.pdf`, mimeType: 'application/pdf', verification };
}

export async function saveBlobToUserDevice(
  blob: Blob,
  filename: string
): Promise<'saved' | 'downloaded' | 'cancelled'> {
  const win = typeof window !== 'undefined'
    ? (window as Window & {
        showSaveFilePicker?: (opts: {
          suggestedName?: string;
          types?: { description?: string; accept: Record<string, string[]> }[];
        }) => Promise<{ createWritable: () => Promise<{ write: (b: Blob) => Promise<void>; close: () => Promise<void> }> }>;
      })
    : undefined;

  if (win?.showSaveFilePicker) {
    try {
      const extMatch = filename.match(/\.[a-z0-9]+$/i);
      const ext = extMatch ? extMatch[0].toLowerCase() : '.pdf';
      const handle = await win.showSaveFilePicker({
        suggestedName: filename,
        types: [
          {
            description: 'Exported Document',
            accept: { [blob.type || 'application/octet-stream']: [ext] },
          },
        ],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return 'saved';
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return 'cancelled';
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  return 'downloaded';
}
