import fontkit from '@pdf-lib/fontkit';
import JSZip from 'jszip';
import {
  BlendMode,
  degrees,
  LineCapStyle,
  PDFDocument,
  rgb,
  StandardFonts,
  type PDFFont,
} from 'pdf-lib';
import { colorToPdfRgb, parseCssColor } from '../lib/colorUtils';
import { getFontChip, getPaperColor } from '../lib/constants';
import { stripSourceLabelsFromPage } from '../lib/ooxmlMedia';
import { buildImageFilterCss } from '../lib/pdfSelect';
import { CURRENT_SCHEMA_VERSION, validateBackupPayload } from '../lib/projectValidation';
import { normalizeAppSettings } from '../lib/themeWallpaper';
import { canvasToBlob, db, DEFAULT_SETTINGS, loadBlob, saveBlob, saveInstantAppearanceCache } from './database';
import type { AppSettings, ImageElement, Project, ProjectTopic, StudyFile, StudyPage } from '../types/models';

export async function exportFullBackupZip(): Promise<Blob> {
  const zip = new JSZip();
  const [projects, topics, files, pages, blobs, settingsRow] = await Promise.all([
    db.projects.toArray(),
    db.topics.toArray(),
    db.files.toArray(),
    db.pages.toArray(),
    db.blobs.toArray(),
    db.settings.get('app'),
  ]);

  const payload = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    exportedAt: Date.now(),
    projects,
    topics,
    files,
    pages,
    settings: settingsRow ?? DEFAULT_SETTINGS,
  };

  zip.file('studynest-data.json', JSON.stringify(payload, null, 2));
  const blobsFolder = zip.folder('blobs');
  const blobManifest: Record<string, string> = {};
  if (blobsFolder) {
    for (const b of blobs) {
      // Skip ephemeral generated page preview thumbs in portable backup if huge; keep real user media/thumbnails
      blobManifest[b.id] = b.mimeType;
      const buf = await b.data.arrayBuffer();
      blobsFolder.file(b.id, buf);
    }
  }
  zip.file('blob-manifest.json', JSON.stringify(blobManifest, null, 2));
  if (settingsRow) {
    await db.settings.update('app', { lastBackupAt: Date.now() });
  }
  return await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}

export async function importFullBackupZip(file: File): Promise<{ importedFiles: number; importedProjects: number }> {
  const zip = await JSZip.loadAsync(file);
  const dataFile = zip.file('studynest-data.json');
  if (!dataFile) {
    throw new Error('Invalid backup ZIP: missing studynest-data.json');
  }
  const rawJson = JSON.parse(await dataFile.async('string'));
  const checked = validateBackupPayload(rawJson);
  if (checked.ok === false) {
    throw new Error(checked.error);
  }

  const manifestFile = zip.file('blob-manifest.json');
  const blobManifest: Record<string, string> = manifestFile
    ? JSON.parse(await manifestFile.async('string'))
    : {};

  const blobsFolder = zip.folder('blobs');
  if (blobsFolder) {
    const entries: { id: string; entry: JSZip.JSZipObject }[] = [];
    blobsFolder.forEach((relPath, entry) => {
      if (!entry.dir) entries.push({ id: relPath, entry });
    });
    for (const { id, entry } of entries) {
      const buf = await entry.async('arraybuffer');
      const mime = blobManifest[id] || 'application/octet-stream';
      await saveBlob(id, new Blob([buf], { type: mime }));
    }
  }

  const d = checked.data;
  const currentSettings = (await db.settings.get('app')) ?? DEFAULT_SETTINGS;
  const restoredSettings: AppSettings = normalizeAppSettings(
    d.settings
      ? {
          ...currentSettings,
          ...d.settings,
          id: 'app',
          schemaVersion: CURRENT_SCHEMA_VERSION,
        }
      : currentSettings,
    DEFAULT_SETTINGS
  );

  const cleanedPages = (d.pages as StudyPage[]).map(stripSourceLabelsFromPage);

  await db.transaction(
    'rw',
    [db.projects, db.topics, db.files, db.pages, db.settings],
    async () => {
      if (d.projects.length) await db.projects.bulkPut(d.projects as Project[]);
      if (d.topics.length) await db.topics.bulkPut(d.topics as ProjectTopic[]);
      if (d.files.length) await db.files.bulkPut(d.files as StudyFile[]);
      if (cleanedPages.length) await db.pages.bulkPut(cleanedPages);
      await db.settings.put(restoredSettings);
    }
  );
  saveInstantAppearanceCache(restoredSettings);

  return {
    importedFiles: d.files.length,
    importedProjects: d.projects.length,
  };
}

function toPdfRgb(colorStr: string | undefined | null, fallbackHex = '#111827') {
  const c = colorToPdfRgb(colorStr, fallbackHex);
  return rgb(c.r, c.g, c.b);
}

function sanitizePdfText(text: string): string {
  return text.replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, ' ');
}

let cachedUnicodeRegularFontBytes: Uint8Array | null = null;
let cachedUnicodeBoldFontBytes: Uint8Array | null = null;

function isValidFontBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  // TrueType (0x00010000), OpenType CFF ('OTTO'), TrueType Collection ('ttcf'), or Apple 'true'
  return (
    (bytes[0] === 0x00 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00) ||
    (bytes[0] === 0x4f && bytes[1] === 0x54 && bytes[2] === 0x54 && bytes[3] === 0x4f) ||
    (bytes[0] === 0x74 && bytes[1] === 0x74 && bytes[2] === 0x63 && bytes[3] === 0x66) ||
    (bytes[0] === 0x74 && bytes[1] === 0x72 && bytes[2] === 0x75 && bytes[3] === 0x65)
  );
}

async function loadUnicodeFonts(): Promise<{
  regular: Uint8Array | null;
  bold: Uint8Array | null;
}> {
  if (cachedUnicodeRegularFontBytes && cachedUnicodeBoldFontBytes) {
    return {
      regular: cachedUnicodeRegularFontBytes,
      bold: cachedUnicodeBoldFontBytes,
    };
  }
  if (typeof fetch !== 'function') {
    return { regular: null, bold: null };
  }
  try {
    const [regRes, boldRes] = await Promise.all([
      fetch('/fonts/DejaVuSans.ttf'),
      fetch('/fonts/DejaVuSans-Bold.ttf'),
    ]);
    const regCt = (regRes.headers.get('content-type') || '').toLowerCase();
    if (regRes.ok && !regCt.includes('text/html')) {
      const regBytes = new Uint8Array(await regRes.arrayBuffer());
      if (isValidFontBytes(regBytes)) {
        cachedUnicodeRegularFontBytes = regBytes;
      }
    }
    const boldCt = (boldRes.headers.get('content-type') || '').toLowerCase();
    if (boldRes.ok && !boldCt.includes('text/html')) {
      const boldBytes = new Uint8Array(await boldRes.arrayBuffer());
      if (isValidFontBytes(boldBytes)) {
        cachedUnicodeBoldFontBytes = boldBytes;
      }
    }
  } catch {
    // Offline or headless environment without font files falls back cleanly to StandardFonts
  }
  return {
    regular: cachedUnicodeRegularFontBytes,
    bold: cachedUnicodeBoldFontBytes,
  };
}

function pagesNeedUnicodeFont(pages: StudyPage[]): boolean {
  const nonWinAnsi = /[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/;
  for (const p of pages) {
    for (const el of p.elements) {
      if ((el.type === 'text' || el.type === 'sticky') && nonWinAnsi.test(el.text)) {
        return true;
      }
    }
  }
  return false;
}

async function normalizeImageBlobForPdfEmbed(
  blob: Blob,
  outPdf: PDFDocument
) {
  const mime = (blob.type || '').toLowerCase();
  if (mime.includes('png')) {
    return await outPdf.embedPng(await blob.arrayBuffer());
  }
  if (mime.includes('jpeg') || mime.includes('jpg')) {
    return await outPdf.embedJpg(await blob.arrayBuffer());
  }
  // Convert WebP / GIF / SVG / BMP via canvas to crisp PNG (preserving alpha cleanly without black patches)
  const bmp = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, bmp.width);
  canvas.height = Math.max(1, bmp.height);
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No 2d context');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const pngBlob = await canvasToBlob(canvas, 'image/png');
    return await outPdf.embedPng(await pngBlob.arrayBuffer());
  } finally {
    bmp.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}

async function renderEditedImageBytes(
  blob: Blob,
  el: ImageElement,
  quality: 'high' | 'standard' | 'compressed' = 'high'
): Promise<{ bytes: ArrayBuffer; isPng: boolean }> {
  const isNativePng = blob.type.includes('png');
  const isNativeJpeg = blob.type.includes('jpeg') || blob.type.includes('jpg');
  const needsCanvas =
    Boolean(el.crop) ||
    el.flipX ||
    el.flipY ||
    (el.brightness !== undefined && el.brightness !== 100) ||
    (el.contrast !== undefined && el.contrast !== 100) ||
    quality === 'compressed' ||
    (!isNativePng && !isNativeJpeg);

  if (!needsCanvas) {
    return { bytes: await blob.arrayBuffer(), isPng: isNativePng };
  }

  const bmp = await createImageBitmap(blob);
  try {
    const crop = el.crop ?? { x: 0, y: 0, w: 1, h: 1 };
    const scaleFactor = quality === 'compressed' ? 0.72 : quality === 'standard' ? 0.88 : 1;
    const sx = Math.max(0, Math.round(crop.x * bmp.width));
    const sy = Math.max(0, Math.round(crop.y * bmp.height));
    const sw = Math.max(2, Math.round(crop.w * bmp.width));
    const sh = Math.max(2, Math.round(crop.h * bmp.height));
    const dw = Math.max(2, Math.round(sw * scaleFactor));
    const dh = Math.max(2, Math.round(sh * scaleFactor));
    const canvas = document.createElement('canvas');
    canvas.width = dw;
    canvas.height = dh;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return { bytes: await blob.arrayBuffer(), isPng: isNativePng };
    }

    // Keep PNG alpha for PNG/SVG/WebP sources unless compressed JPEG; ALWAYS fill white before JPEG so alpha never turns black
    const outMime = quality === 'compressed' && isNativeJpeg ? 'image/jpeg' : 'image/png';
    if (outMime === 'image/jpeg') {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, dw, dh);
    } else {
      ctx.clearRect(0, 0, dw, dh);
    }

    ctx.save();
    ctx.filter = buildImageFilterCss(el.brightness, el.contrast);
    ctx.translate(dw / 2, dh / 2);
    ctx.scale(el.flipX ? -1 : 1, el.flipY ? -1 : 1);
    ctx.drawImage(bmp, sx, sy, sw, sh, -dw / 2, -dh / 2, dw, dh);
    ctx.restore();
    const outBlob = await canvasToBlob(
      canvas,
      outMime,
      outMime === 'image/jpeg' ? 0.82 : undefined
    ).catch(() => null);
    canvas.width = 0;
    canvas.height = 0;
    if (outBlob) {
      return { bytes: await outBlob.arrayBuffer(), isPng: outMime === 'image/png' };
    }
    return { bytes: await blob.arrayBuffer(), isPng: isNativePng };
  } finally {
    bmp.close();
  }
}

function wrapTextToLines(
  text: string,
  font: PDFFont,
  fontSize: number,
  maxWidth: number
): string[] {
  const out: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    if (!para) {
      out.push('');
      continue;
    }
    const words = para.split(' ');
    let line = '';
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      let width = 0;
      try {
        width = font.widthOfTextAtSize(test, fontSize);
      } catch {
        width = test.length * fontSize * 0.52;
      }
      if (width > maxWidth && line) {
        out.push(line);
        line = word;
      } else {
        line = test;
      }
    }
    out.push(line);
  }
  return out;
}

export interface PdfExportOptions {
  quality?: 'high' | 'standard' | 'compressed';
  onProgress?: (pct: number, stage: string) => void;
  /** Safe white-backed rasterized composite mode triggered automatically if vector verification detects a rendering issue */
  renderSafeCompositePage?: (page: StudyPage, index: number) => Promise<Blob | null>;
}

export async function exportFileToAnnotatedPdf(
  file: StudyFile,
  pages: StudyPage[],
  options?: PdfExportOptions
): Promise<Blob> {
  const quality = options?.quality ?? 'high';
  const onProgress = options?.onProgress;

  const outPdf = await PDFDocument.create();
  let unicodeRegularFont: PDFFont | null = null;
  let unicodeBoldFont: PDFFont | null = null;

  if (pagesNeedUnicodeFont(pages)) {
    const { regular, bold } = await loadUnicodeFonts();
    if (regular) {
      outPdf.registerFontkit(fontkit);
      unicodeRegularFont = await outPdf.embedFont(regular, { subset: true }).catch(() => null);
      if (bold) {
        unicodeBoldFont = await outPdf.embedFont(bold, { subset: true }).catch(() => null);
      }
    }
  }

  const fontRegular = await outPdf.embedFont(StandardFonts.Helvetica);
  const fontBold = await outPdf.embedFont(StandardFonts.HelveticaBold);
  const fontOblique = await outPdf.embedFont(StandardFonts.HelveticaOblique);
  const fontBoldOblique = await outPdf.embedFont(StandardFonts.HelveticaBoldOblique);
  const fontSerif = await outPdf.embedFont(StandardFonts.TimesRoman);
  const fontSerifBold = await outPdf.embedFont(StandardFonts.TimesRomanBold);
  const fontMono = await outPdf.embedFont(StandardFonts.Courier);
  const fontMonoBold = await outPdf.embedFont(StandardFonts.CourierBold);

  const sourcePdfCache = new Map<string, PDFDocument>();
  const getSourcePdf = async (blobId?: string): Promise<PDFDocument | null> => {
    const id = blobId ?? file.pdfBlobId;
    if (!id) return null;
    if (sourcePdfCache.has(id)) return sourcePdfCache.get(id)!;
    const pdfBlob = await loadBlob(id);
    if (!pdfBlob) return null;
    const loaded = await PDFDocument.load(await pdfBlob.arrayBuffer(), { ignoreEncryption: true });
    sourcePdfCache.set(id, loaded);
    return loaded;
  };

  const pickSafeFontAndText = (
    rawText: string,
    preferBold: boolean,
    preferItalic: boolean,
    chipId: string
  ): { font: PDFFont; text: string } => {
    const hasNonWinAnsi = /[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/.test(rawText);
    if (hasNonWinAnsi && unicodeRegularFont) {
      return {
        font: preferBold && unicodeBoldFont ? unicodeBoldFont : unicodeRegularFont,
        text: rawText,
      };
    }
    const font =
      chipId === 'serif' || chipId === 'elegant'
        ? preferBold
          ? fontSerifBold
          : fontSerif
        : chipId === 'mono' || chipId === 'typewriter'
          ? preferBold
            ? fontMonoBold
            : fontMono
          : preferBold && preferItalic
            ? fontBoldOblique
            : preferBold
              ? fontBold
              : preferItalic
                ? fontOblique
                : fontRegular;
    return {
      font,
      text: sanitizePdfText(rawText),
    };
  };

  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    const page = pages[pIdx];
    onProgress?.(
      Math.round(8 + ((pIdx + 1) / Math.max(1, pages.length)) * 84),
      `Exporting page ${pIdx + 1} of ${pages.length}…`
    );

    if (options?.renderSafeCompositePage) {
      const safeImgBlob = await options.renderSafeCompositePage(page, pIdx);
      if (safeImgBlob) {
        const pdfPage = outPdf.addPage([page.width, page.height]);
        const emb = await normalizeImageBlobForPdfEmbed(safeImgBlob, outPdf);
        pdfPage.drawImage(emb, { x: 0, y: 0, width: page.width, height: page.height });
        if ((pIdx + 1) % 3 === 0) await new Promise((r) => setTimeout(r, 0));
        continue;
      }
    }

    const rot = (((page.rotationDeg ?? 0) % 360) + 360) % 360;
    const sourcePdfDoc = page.pdfPageNumber ? await getSourcePdf(page.pdfBlobId) : null;
    let pdfPage;
    if (
      sourcePdfDoc &&
      page.pdfPageNumber &&
      page.pdfPageNumber <= sourcePdfDoc.getPageCount()
    ) {
      if (rot === 0) {
        const [copied] = await outPdf.copyPages(sourcePdfDoc, [page.pdfPageNumber - 1]);
        pdfPage = outPdf.addPage(copied);
      } else {
        const srcPage = sourcePdfDoc.getPage(page.pdfPageNumber - 1);
        const embedded = await outPdf.embedPage(srcPage);
        const { width: ew, height: eh } = embedded.size();
        const targetW = rot === 90 || rot === 270 ? eh : ew;
        const targetH = rot === 90 || rot === 270 ? ew : eh;
        pdfPage = outPdf.addPage([targetW, targetH]);
        if (rot === 90) {
          pdfPage.drawPage(embedded, { x: 0, y: targetH, width: ew, height: eh, rotate: degrees(-90) });
        } else if (rot === 180) {
          pdfPage.drawPage(embedded, { x: targetW, y: targetH, width: ew, height: eh, rotate: degrees(180) });
        } else if (rot === 270) {
          pdfPage.drawPage(embedded, { x: targetW, y: 0, width: ew, height: eh, rotate: degrees(90) });
        }
      }
    } else {
      pdfPage = outPdf.addPage([page.width, page.height]);
    }

    const { width: pw, height: ph } = pdfPage.getSize();
    const sx = pw / page.width;
    const sy = ph / page.height;

    if (!page.pdfPageNumber) {
      const paper = getPaperColor(page.paperColor);
      pdfPage.drawRectangle({
        x: 0,
        y: 0,
        width: pw,
        height: ph,
        color: toPdfRgb(paper.bgHex, '#FFFFFF'),
        opacity: 1,
      });

      const lineCol = toPdfRgb(paper.lineHex, '#CBD5E1');
      if (page.template === 'lined' || page.template === 'cornell') {
        for (let y = 76; y < page.height - 32; y += 34) {
          pdfPage.drawLine({
            start: { x: 24 * sx, y: ph - y * sy },
            end: { x: pw - 24 * sx, y: ph - y * sy },
            thickness: 0.6,
            color: lineCol,
            opacity: 1,
          });
        }
        if (page.template === 'cornell') {
          pdfPage.drawLine({
            start: { x: 190 * sx, y: ph },
            end: { x: 190 * sx, y: 0 },
            thickness: 1.1,
            color: rgb(0.9, 0.52, 0.56),
            opacity: 1,
          });
        }
      } else if (page.template === 'grid') {
        for (let x = 28; x < page.width; x += 28) {
          pdfPage.drawLine({
            start: { x: x * sx, y: ph },
            end: { x: x * sx, y: 0 },
            thickness: 0.5,
            color: lineCol,
            opacity: 1,
          });
        }
        for (let y = 28; y < page.height; y += 28) {
          pdfPage.drawLine({
            start: { x: 0, y: ph - y * sy },
            end: { x: pw, y: ph - y * sy },
            thickness: 0.5,
            color: lineCol,
            opacity: 1,
          });
        }
      } else if (page.template === 'dotted') {
        for (let x = 28; x < page.width - 16; x += 28) {
          for (let y = 28; y < page.height - 16; y += 28) {
            pdfPage.drawCircle({
              x: x * sx,
              y: ph - y * sy,
              size: 1.0,
              color: lineCol,
              opacity: 1,
            });
          }
        }
      }
    }

    if (page.bgImageBlobId) {
      try {
        const bgBlob = await loadBlob(page.bgImageBlobId);
        if (bgBlob) {
          const emb = await normalizeImageBlobForPdfEmbed(bgBlob, outPdf);
          pdfPage.drawImage(emb, { x: 0, y: 0, width: pw, height: ph, opacity: 1 });
        }
      } catch {
        // Ignore unreadable photo bg
      }
    }

    // PDF text highlights / underlines with real opacity and Multiply blend so underlying dark text stays crisp
    for (const ann of page.pdfAnnotations ?? []) {
      const parsed = parseCssColor(ann.color);
      if (!parsed) continue;
      const col = rgb(parsed.r, parsed.g, parsed.b);
      for (const r of ann.rects) {
        if (r.w <= 0 || r.h <= 0) continue;
        if (ann.kind === 'highlight') {
          pdfPage.drawRectangle({
            x: r.x * sx,
            y: ph - (r.y + r.h) * sy,
            width: r.w * sx,
            height: r.h * sy,
            color: col,
            opacity: 0.34,
            blendMode: BlendMode.Multiply,
          });
        } else {
          pdfPage.drawLine({
            start: { x: r.x * sx, y: ph - (r.y + r.h) * sy },
            end: { x: (r.x + r.w) * sx, y: ph - (r.y + r.h) * sy },
            thickness: 1.5,
            color: col,
            opacity: 0.9,
          });
        }
      }
    }

    const sorted = [...page.elements].sort((a, b) => a.zIndex - b.zIndex);
    for (const el of sorted) {
      if (el.type === 'stroke') {
        if ((el.tool as string) === 'eraser' || el.points.length === 0) continue;
        const parsed = parseCssColor(el.color);
        if (!parsed) continue;
        const col = rgb(parsed.r, parsed.g, parsed.b);
        const isHighlighter = el.tool === 'highlighter';
        const effectiveOpacity = isHighlighter
          ? Math.min(0.42, Math.max(0.18, el.opacity ?? 0.34))
          : Math.min(1, Math.max(0.05, el.opacity ?? 1));
        const blendMode = isHighlighter ? BlendMode.Multiply : BlendMode.Normal;

        if (el.points.length === 1) {
          const p0 = el.points[0];
          pdfPage.drawCircle({
            x: p0.x * sx,
            y: ph - p0.y * sy,
            size: Math.max(0.8, (el.width * sx) / 2),
            color: col,
            opacity: effectiveOpacity,
            blendMode,
          });
        } else {
          for (let i = 1; i < el.points.length; i++) {
            const a = el.points[i - 1];
            const b = el.points[i];
            pdfPage.drawLine({
              start: { x: a.x * sx, y: ph - a.y * sy },
              end: { x: b.x * sx, y: ph - b.y * sy },
              thickness: Math.max(0.8, el.width * sx),
              color: col,
              opacity: effectiveOpacity,
              lineCap: LineCapStyle.Round,
              blendMode,
            });
          }
        }
      } else if (el.type === 'text') {
        const chip = getFontChip(el.fontChip);
        const isBold = Boolean(el.bold || chip.defaultBold);
        const { font, text } = pickSafeFontAndText(el.text, isBold, Boolean(el.italic), chip.id);
        const col = toPdfRgb(el.color, '#111827');

        const bgParsed = parseCssColor(el.bgColor);
        if (bgParsed) {
          pdfPage.drawRectangle({
            x: el.x * sx,
            y: ph - (el.y + el.h) * sy,
            width: Math.max(2, el.w * sx),
            height: Math.max(2, el.h * sy),
            color: rgb(bgParsed.r, bgParsed.g, bgParsed.b),
            opacity: Math.min(1, bgParsed.a * 0.85),
          });
        }

        const fSize = Math.max(8, el.fontSize * sy);
        const boxInnerW = Math.max(32, (el.w - 12) * sx);
        const lines = wrapTextToLines(text, font, fSize, boxInnerW);
        let curY = ph - (el.y + el.fontSize + 4) * sy;
        const minY = ph - (el.y + el.h - 4) * sy;

        for (const line of lines) {
          if (curY < minY) break;
          if (line.trim()) {
            let lineWidth = 0;
            try {
              lineWidth = font.widthOfTextAtSize(line, fSize);
            } catch {
              lineWidth = line.length * fSize * 0.52;
            }
            let drawX = (el.x + 6) * sx;
            if (el.align === 'center' && lineWidth < boxInnerW) {
              drawX += (boxInnerW - lineWidth) / 2;
            } else if (el.align === 'right' && lineWidth < boxInnerW) {
              drawX += boxInnerW - lineWidth;
            }
            pdfPage.drawText(line, {
              x: drawX,
              y: curY,
              size: fSize,
              font,
              color: col,
              opacity: 1,
            });
            if (el.underline) {
              pdfPage.drawLine({
                start: { x: drawX, y: curY - 1.5 },
                end: { x: drawX + Math.min(boxInnerW, lineWidth), y: curY - 1.5 },
                thickness: 0.8,
                color: col,
                opacity: 1,
              });
            }
          }
          curY -= el.fontSize * 1.35 * sy;
        }
      } else if (el.type === 'sticky') {
        const bgCol = toPdfRgb(el.bgColor, '#FEF08A');
        pdfPage.drawRectangle({
          x: el.x * sx,
          y: ph - (el.y + el.h) * sy,
          width: Math.max(10, el.w * sx),
          height: Math.max(10, el.h * sy),
          color: bgCol,
          opacity: 0.96,
          borderColor: rgb(0.85, 0.78, 0.42),
          borderWidth: 0.8,
          borderOpacity: 0.4,
        });
        const { font: stickyFont, text: stickyText } = pickSafeFontAndText(
          el.text,
          Boolean(el.bold),
          Boolean(el.italic),
          el.fontChip ?? 'sans'
        );
        const fSize = Math.max(8, (el.fontSize ?? 13) * sy);
        const innerW = Math.max(30, (el.w - 20) * sx);
        const wrapped = wrapTextToLines(stickyText, stickyFont, fSize, innerW);
        let curY = ph - (el.y + 22) * sy;
        const minY = ph - (el.y + el.h - 8) * sy;
        const txtCol = toPdfRgb(el.color, '#14141F');
        for (const line of wrapped) {
          if (curY < minY) break;
          if (line.trim()) {
            pdfPage.drawText(line, {
              x: (el.x + 10) * sx,
              y: curY,
              size: fSize,
              font: stickyFont,
              color: txtCol,
              opacity: 1,
            });
          }
          curY -= (el.fontSize ?? 13) * 1.35 * sy;
        }
      } else if (el.type === 'shape') {
        const parsed = parseCssColor(el.color);
        if (!parsed) continue;
        const col = rgb(parsed.r, parsed.g, parsed.b);
        const strokeAlpha = Math.min(1, Math.max(0.05, el.opacity ?? 1));
        if (el.shapeKind === 'rect') {
          pdfPage.drawRectangle({
            x: el.x * sx,
            y: ph - (el.y + el.h) * sy,
            width: el.w * sx,
            height: el.h * sy,
            borderColor: col,
            borderWidth: Math.max(1, el.strokeWidth * sx),
            borderOpacity: strokeAlpha,
          });
        } else if (el.shapeKind === 'ellipse') {
          pdfPage.drawEllipse({
            x: (el.x + el.w / 2) * sx,
            y: ph - (el.y + el.h / 2) * sy,
            xScale: Math.max(1, Math.abs(el.w / 2) * sx),
            yScale: Math.max(1, Math.abs(el.h / 2) * sy),
            borderColor: col,
            borderWidth: Math.max(1, el.strokeWidth * sx),
            borderOpacity: strokeAlpha,
          });
        } else {
          const x1 = el.x * sx;
          const y1 = ph - el.y * sy;
          const x2 = (el.x + el.w) * sx;
          const y2 = ph - (el.y + el.h) * sy;
          pdfPage.drawLine({
            start: { x: x1, y: y1 },
            end: { x: x2, y: y2 },
            thickness: Math.max(1, el.strokeWidth * sx),
            color: col,
            opacity: strokeAlpha,
          });
          if (el.shapeKind === 'arrow') {
            const ang = Math.atan2(y2 - y1, x2 - x1);
            const headLen = Math.max(8, el.strokeWidth * sx * 3.5);
            for (const offset of [2.55, -2.55]) {
              pdfPage.drawLine({
                start: { x: x2, y: y2 },
                end: { x: x2 + Math.cos(ang + offset) * headLen, y: y2 + Math.sin(ang + offset) * headLen },
                thickness: Math.max(1, el.strokeWidth * sx),
                color: col,
                opacity: strokeAlpha,
              });
            }
          }
        }
      } else if (el.type === 'image') {
        try {
          const b = await loadBlob(el.blobId);
          if (b) {
            const { bytes, isPng } = await renderEditedImageBytes(b, el, quality);
            const embedded = isPng ? await outPdf.embedPng(bytes) : await outPdf.embedJpg(bytes);
            const drawW = el.w * sx;
            const drawH = el.h * sy;
            const rotDeg = el.rotation || 0;
            const imgAlpha = Math.min(1, Math.max(0.05, el.opacity ?? 1));
            if (rotDeg === 0) {
              pdfPage.drawImage(embedded, {
                x: el.x * sx,
                y: ph - (el.y + el.h) * sy,
                width: drawW,
                height: drawH,
                opacity: imgAlpha,
              });
            } else {
              const cx = (el.x + el.w / 2) * sx;
              const cy = ph - (el.y + el.h / 2) * sy;
              const rad = (-rotDeg * Math.PI) / 180;
              const dx = (-drawW / 2) * Math.cos(rad) - (-drawH / 2) * Math.sin(rad);
              const dy = (-drawW / 2) * Math.sin(rad) + (-drawH / 2) * Math.cos(rad);
              pdfPage.drawImage(embedded, {
                x: cx + dx,
                y: cy + dy,
                width: drawW,
                height: drawH,
                rotate: degrees(-rotDeg),
                opacity: imgAlpha,
              });
            }
          }
        } catch {
          // Ignore unreadable image
        }
      }
    }

    if ((pIdx + 1) % 3 === 0) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  onProgress?.(95, 'Saving PDF…');
  const pdfBytes = await outPdf.save();
  onProgress?.(100, 'Ready');
  return new Blob([pdfBytes.buffer as ArrayBuffer], { type: 'application/pdf' });
}
