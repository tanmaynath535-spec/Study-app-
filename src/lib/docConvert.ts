import JSZip from 'jszip';
import { PDFDocument, rgb, StandardFonts, type PDFFont } from 'pdf-lib';
import { parseCssColor } from './colorUtils';
import {
  buildVectorGraphicFallbackSvg,
  decodeTiffToRgba,
  detectImageMimeFromBytes,
  extractEmbeddedRasterFromVectorMetafile,
  getRelsPathForPart,
  parseRelsXml,
  type OoxmlRelEntry,
} from './ooxmlMedia';
import type { OriginalFormat } from '../types/models';

export interface DocumentConversionResult {
  pdfBlob: Blob;
  cleanTitle: string;
  originalFormat: OriginalFormat;
  originalMimeType: string;
  pageMeta?: { sourceSlideNumber?: number; sourceSectionIndex?: number }[];
}

export function detectOriginalFormat(fileName: string, mimeType = ''): OriginalFormat {
  const lower = fileName.toLowerCase();
  const mime = mimeType.toLowerCase();
  if (lower.endsWith('.pdf') || mime === 'application/pdf') return 'pdf';
  if (lower.endsWith('.docx') || mime.includes('wordprocessingml')) return 'docx';
  if (lower.endsWith('.pptx') || mime.includes('presentationml')) return 'pptx';
  if (lower.endsWith('.xlsx') || mime.includes('spreadsheetml')) return 'xlsx';
  if (lower.endsWith('.doc') || mime === 'application/msword') return 'doc';
  if (lower.endsWith('.ppt') || mime.includes('vnd.ms-powerpoint')) return 'ppt';
  if (lower.endsWith('.txt') || lower.endsWith('.md') || mime.startsWith('text/')) return 'txt';
  if (
    mime.startsWith('image/') ||
    /\.(png|jpe?g|webp|gif|bmp|heic|svg|tiff?)$/i.test(lower)
  ) {
    return 'image';
  }
  return 'pdf';
}

export function getExtensionForOriginalFormat(format: OriginalFormat, originalFileName?: string): string {
  if (originalFileName) {
    const m = originalFileName.match(/\.([a-z0-9]+)$/i);
    if (m) return `.${m[1].toLowerCase()}`;
  }
  switch (format) {
    case 'docx':
      return '.docx';
    case 'pptx':
      return '.pptx';
    case 'xlsx':
      return '.xlsx';
    case 'doc':
      return '.doc';
    case 'ppt':
      return '.ppt';
    case 'txt':
      return '.txt';
    case 'image':
      return '.png';
    default:
      return '.pdf';
  }
}

function sanitizeWinAnsi(text: string): string {
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u2022/g, '*')
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, ' ');
}

function wrapLines(text: string, maxChars: number): string[] {
  const out: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const clean = sanitizeWinAnsi(rawLine).trimEnd();
    if (!clean) {
      out.push('');
      continue;
    }
    const words = clean.split(/\s+/);
    let current = '';
    for (const word of words) {
      if (!current) {
        current = word;
      } else if (current.length + 1 + word.length <= maxChars) {
        current += ' ' + word;
      } else {
        out.push(current);
        current = word;
      }
    }
    if (current) out.push(current);
  }
  return out;
}

async function renderTextSectionsToPdf(
  title: string,
  sections: string[],
  opts?: { pageWidth?: number; pageHeight?: number; tagPrefix?: 'section' | 'slide' }
): Promise<{
  pdfBlob: Blob;
  pageMeta: { sourceSlideNumber?: number; sourceSectionIndex?: number }[];
}> {
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const pageWidth = opts?.pageWidth ?? 612;
  const pageHeight = opts?.pageHeight ?? 792;
  const marginX = 48;
  const marginTop = 52;
  const lineHeight = 16.5;
  const usableHeight = pageHeight - marginTop * 2;
  const maxLinesPerPage = Math.max(12, Math.floor(usableHeight / lineHeight));
  const charsPerLine = Math.max(48, Math.floor((pageWidth - marginX * 2) / 6.4));
  const pageMeta: { sourceSlideNumber?: number; sourceSectionIndex?: number }[] = [];

  for (let sIdx = 0; sIdx < sections.length; sIdx++) {
    const lines = wrapLines(sections[sIdx], charsPerLine);
    let offset = 0;
    let firstSectionPage = true;
    do {
      const page = pdfDoc.addPage([pageWidth, pageHeight]);
      pageMeta.push(
        opts?.tagPrefix === 'slide'
          ? { sourceSlideNumber: sIdx + 1 }
          : { sourceSectionIndex: sIdx }
      );
      let y = pageHeight - marginTop;

      if (sIdx === 0 && firstSectionPage && opts?.tagPrefix !== 'slide') {
        page.drawText(sanitizeWinAnsi(title).slice(0, 70), {
          x: marginX,
          y,
          size: 15,
          font: boldFont,
          color: rgb(0.1, 0.1, 0.14),
        });
        y -= 26;
      }

      const chunk = lines.slice(offset, offset + maxLinesPerPage);
      for (const line of chunk) {
        if (line) {
          page.drawText(line, {
            x: marginX,
            y,
            size: 11.5,
            font,
            color: rgb(0.14, 0.14, 0.18),
          });
        }
        y -= lineHeight;
      }
      offset += maxLinesPerPage;
      firstSectionPage = false;
    } while (offset < lines.length);
  }

  if (pdfDoc.getPageCount() === 0) {
    pdfDoc.addPage([pageWidth, pageHeight]);
    pageMeta.push(opts?.tagPrefix === 'slide' ? { sourceSlideNumber: 1 } : { sourceSectionIndex: 0 });
  }

  const bytes = await pdfDoc.save();
  return {
    pdfBlob: new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' }),
    pageMeta,
  };
}

function getOrderedPptxSlidePaths(zip: JSZip, presXml?: string, relsXml?: string): string[] {
  if (presXml && relsXml) {
    try {
      const relMap = parseRelsXml(relsXml, 'ppt/presentation.xml');
      const parser = new DOMParser();
      const presDoc = parser.parseFromString(presXml, 'application/xml');
      const ordered: string[] = [];
      for (const sldId of Array.from(presDoc.getElementsByTagName('p:sldId'))) {
        const rId = sldId.getAttribute('r:id');
        const entry = rId ? relMap.get(rId) : undefined;
        if (entry?.resolvedPath) ordered.push(entry.resolvedPath);
      }
      if (ordered.length > 0) return ordered;
    } catch {
      // Fall back to numeric slide scan
    }
  }

  const slideFiles: { num: number; path: string }[] = [];
  zip.forEach((relPath) => {
    const m = relPath.match(/^ppt\/slides\/slide(\d+)\.xml$/i);
    if (m) slideFiles.push({ num: Number(m[1]), path: relPath });
  });
  slideFiles.sort((a, b) => a.num - b.num);
  return slideFiles.map((s) => s.path);
}

interface SelectableTextOverlay {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  fontSize: number;
}

interface DecodedZipImage {
  bitmap: ImageBitmap;
  width: number;
  height: number;
}

class OoxmlMediaCache {
  private zip: JSZip;
  private pathLookup = new Map<string, string>();
  private relsCache = new Map<string, Map<string, OoxmlRelEntry>>();
  private imageCache = new Map<string, DecodedZipImage | null>();
  private themeColors: Record<string, string> = {
    dk1: '#111827',
    lt1: '#FFFFFF',
    dk2: '#1F2937',
    lt2: '#F3F4F6',
    tx1: '#111827',
    tx2: '#374151',
    bg1: '#FFFFFF',
    bg2: '#F8FAFC',
    accent1: '#2563EB',
    accent2: '#EA580C',
    accent3: '#6B7280',
    accent4: '#D97706',
    accent5: '#0891B2',
    accent6: '#16A34A',
  };

  constructor(zip: JSZip) {
    this.zip = zip;
    zip.forEach((relPath, entry) => {
      if (!entry.dir) {
        this.pathLookup.set(relPath.replace(/^\/+/, '').toLowerCase(), relPath);
      }
    });
  }

  async initTheme(): Promise<void> {
    const themePath =
      this.resolveZipPath('ppt/theme/theme1.xml') ||
      this.resolveZipPath('word/theme/theme1.xml') ||
      this.resolveZipPath('xl/theme/theme1.xml');
    if (!themePath) return;
    const xml = await this.zip.file(themePath)?.async('string');
    if (!xml) return;
    const keys = [
      'dk1',
      'lt1',
      'dk2',
      'lt2',
      'accent1',
      'accent2',
      'accent3',
      'accent4',
      'accent5',
      'accent6',
    ];
    for (const k of keys) {
      const m = xml.match(new RegExp(`<a:${k}[^>]*>[\\s\\S]*?(?:val|lastClr)="([0-9A-Fa-f]{6})"`, 'i'));
      if (m) {
        this.themeColors[k] = `#${m[1]}`;
      }
    }
    this.themeColors.tx1 = this.themeColors.dk1;
    this.themeColors.tx2 = this.themeColors.dk2;
    this.themeColors.bg1 = this.themeColors.lt1;
    this.themeColors.bg2 = this.themeColors.lt2;
  }

  resolveZipPath(path: string): string | null {
    const clean = path.replace(/^\/+/, '');
    if (this.zip.file(clean)) return clean;
    return this.pathLookup.get(clean.toLowerCase()) ?? null;
  }

  async getRels(partPath: string): Promise<Map<string, OoxmlRelEntry>> {
    if (this.relsCache.has(partPath)) return this.relsCache.get(partPath)!;
    const relsPath = this.resolveZipPath(getRelsPathForPart(partPath));
    const xml = relsPath ? await this.zip.file(relsPath)?.async('string') : '';
    const map = parseRelsXml(xml ?? '', partPath);
    this.relsCache.set(partPath, map);
    return map;
  }

  resolveColorElement(el: Element | undefined | null): string | null {
    if (!el) return null;
    const srgb = el.getElementsByTagName('a:srgbClr')[0];
    if (srgb) {
      const val = srgb.getAttribute('val');
      if (val && /^[0-9A-Fa-f]{6}$/.test(val)) return `#${val}`;
    }
    const scheme = el.getElementsByTagName('a:schemeClr')[0];
    if (scheme) {
      const val = scheme.getAttribute('val');
      if (val && this.themeColors[val]) return this.themeColors[val];
    }
    const prst = el.getElementsByTagName('a:prstClr')[0];
    if (prst) {
      const val = prst.getAttribute('val');
      if (val && parseCssColor(val)) return val;
    }
    return null;
  }

  private async decodeBlobToImage(blob: Blob): Promise<DecodedZipImage | null> {
    try {
      const bmp = await createImageBitmap(blob);
      return { bitmap: bmp, width: bmp.width, height: bmp.height };
    } catch {
      // Fallback for SVG / exotic images via HTMLImageElement
      if (typeof Image === 'undefined') return null;
      const url = URL.createObjectURL(blob);
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Image decode failed'));
          el.src = url;
        });
        const w = Math.max(2, img.naturalWidth || 360);
        const h = Math.max(2, img.naturalHeight || 220);
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        if (!ctx) return null;
        ctx.drawImage(img, 0, 0, w, h);
        const bmp = await createImageBitmap(c);
        c.width = 0;
        c.height = 0;
        return { bitmap: bmp, width: w, height: h };
      } catch {
        return null;
      } finally {
        URL.revokeObjectURL(url);
      }
    }
  }

  async loadImageForRelId(
    ownerPartPath: string,
    rId: string
  ): Promise<DecodedZipImage | null> {
    if (!rId) return null;
    const rels = await this.getRels(ownerPartPath);
    const entry = rels.get(rId);
    if (!entry) return null;

    const cacheKey = entry.resolvedPath;
    if (this.imageCache.has(cacheKey)) return this.imageCache.get(cacheKey) ?? null;

    let decoded: DecodedZipImage | null = null;

    if (entry.resolvedPath.startsWith('data:')) {
      try {
        const res = await fetch(entry.resolvedPath);
        decoded = await this.decodeBlobToImage(await res.blob());
      } catch {
        decoded = null;
      }
    } else if (/^https?:\/\//i.test(entry.resolvedPath)) {
      try {
        const res = await fetch(entry.resolvedPath);
        if (res.ok) decoded = await this.decodeBlobToImage(await res.blob());
      } catch {
        // Offline/CORS linked image: render clean graphic placeholder
        const svg = buildVectorGraphicFallbackSvg(entry.resolvedPath, 'Linked Picture');
        decoded = await this.decodeBlobToImage(new Blob([svg], { type: 'image/svg+xml' }));
      }
    } else {
      const zipPath = this.resolveZipPath(entry.resolvedPath);
      const fileEntry = zipPath ? this.zip.file(zipPath) : null;
      if (fileEntry) {
        const bytes = await fileEntry.async('uint8array');
        const mime = detectImageMimeFromBytes(bytes, zipPath ?? entry.resolvedPath);

        if (mime === 'image/tiff') {
          const rgbaRes = decodeTiffToRgba(bytes);
          if (rgbaRes) {
            const c = document.createElement('canvas');
            c.width = rgbaRes.width;
            c.height = rgbaRes.height;
            const ctx = c.getContext('2d');
            if (ctx) {
              ctx.putImageData(new ImageData(new Uint8ClampedArray(rgbaRes.rgba), rgbaRes.width, rgbaRes.height), 0, 0);
              const bmp = await createImageBitmap(c);
              decoded = { bitmap: bmp, width: rgbaRes.width, height: rgbaRes.height };
            }
            c.width = 0;
            c.height = 0;
          } else {
            const svg = buildVectorGraphicFallbackSvg(zipPath ?? 'image.tif', 'TIFF Image');
            decoded = await this.decodeBlobToImage(new Blob([svg], { type: 'image/svg+xml' }));
          }
        } else if (mime === 'image/x-emf' || mime === 'image/x-wmf') {
          const embedded = extractEmbeddedRasterFromVectorMetafile(bytes);
          if (embedded) {
            decoded = await this.decodeBlobToImage(
              new Blob([embedded.bytes.buffer as ArrayBuffer], { type: embedded.mime })
            );
          }
          if (!decoded) {
            const label = mime === 'image/x-emf' ? 'EMF Vector Graphic' : 'WMF Vector Graphic';
            const svg = buildVectorGraphicFallbackSvg(zipPath ?? 'graphic', label);
            decoded = await this.decodeBlobToImage(new Blob([svg], { type: 'image/svg+xml' }));
          }
        } else {
          decoded = await this.decodeBlobToImage(
            new Blob([bytes.buffer as ArrayBuffer], { type: mime })
          );
        }
      }
    }

    this.imageCache.set(cacheKey, decoded);
    return decoded;
  }

  dispose(): void {
    for (const img of this.imageCache.values()) {
      if (img) {
        try {
          img.bitmap.close();
        } catch {
          // ignore
        }
      }
    }
    this.imageCache.clear();
  }
}

async function canvasToPdfImageBytes(canvas: HTMLCanvasElement): Promise<{ bytes: ArrayBuffer; isPng: boolean }> {
  const blob = await new Promise<Blob>((resolve) => {
    canvas.toBlob((b) => resolve(b ?? new Blob()), 'image/png');
  });
  return { bytes: await blob.arrayBuffer(), isPng: true };
}

function drawWrappedCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
  align: CanvasTextAlign = 'left',
  underline = false
): number {
  let cy = y;
  ctx.textAlign = align;
  for (const para of text.split(/\r?\n/)) {
    const words = para.split(/\s+/);
    let line = '';
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width > maxWidth && line) {
        const tx = align === 'center' ? x + maxWidth / 2 : align === 'right' ? x + maxWidth : x;
        ctx.fillText(line, tx, cy);
        if (underline) {
          const tw = ctx.measureText(line).width;
          const ux = align === 'center' ? tx - tw / 2 : align === 'right' ? tx - tw : tx;
          ctx.fillRect(ux, cy + lineHeight * 0.78, tw, 1);
        }
        cy += lineHeight;
        line = word;
      } else {
        line = test;
      }
    }
    if (line || para === '') {
      const tx = align === 'center' ? x + maxWidth / 2 : align === 'right' ? x + maxWidth : x;
      ctx.fillText(line, tx, cy);
      if (underline && line) {
        const tw = ctx.measureText(line).width;
        const ux = align === 'center' ? tx - tw / 2 : align === 'right' ? tx - tw : tx;
        ctx.fillRect(ux, cy + lineHeight * 0.78, tw, 1);
      }
      cy += lineHeight;
    }
  }
  return cy;
}

function addTransparentSelectableTextOverlay(
  pdfPage: ReturnType<PDFDocument['addPage']>,
  overlays: SelectableTextOverlay[],
  font: PDFFont,
  pageHeight: number
): void {
  for (const item of overlays) {
    const clean = sanitizeWinAnsi(item.text).trim();
    if (!clean) continue;
    const fSize = Math.max(6, Math.min(36, item.fontSize));
    const lines = clean.split(/\r?\n/);
    let curY = pageHeight - item.y - fSize;
    for (const line of lines) {
      if (line.trim() && curY > 4 && curY < pageHeight) {
        try {
          pdfPage.drawText(line, {
            x: Math.max(2, item.x),
            y: curY,
            size: fSize,
            font,
            color: rgb(0, 0, 0),
            opacity: 0.001,
          });
        } catch {
          // Ignore unencodable chars in invisible selectable layer
        }
      }
      curY -= fSize * 1.25;
    }
  }
}

function findBlipRelId(el: Element): string | null {
  const blips = Array.from(el.getElementsByTagName('a:blip'));
  for (const b of blips) {
    const embed = b.getAttribute('r:embed') || b.getAttribute('r:link');
    if (embed) return embed;
  }
  const imagedata = el.getElementsByTagName('v:imagedata')[0];
  if (imagedata) {
    return imagedata.getAttribute('r:id') || imagedata.getAttribute('o:relid');
  }
  return null;
}

function drawUnreadableImagePlaceholder(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  label = 'Image'
): void {
  const safeW = Math.max(24, w);
  const safeH = Math.max(24, h);
  ctx.save();
  ctx.fillStyle = '#F8FAFC';
  ctx.strokeStyle = '#94A3B8';
  ctx.lineWidth = 1.25;
  ctx.fillRect(x, y, safeW, safeH);
  ctx.strokeRect(x, y, safeW, safeH);
  ctx.fillStyle = '#475569';
  ctx.font = '600 11px Inter, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x + safeW / 2, y + safeH / 2, Math.max(16, safeW - 12));
  ctx.restore();
}

function parseAxfrm(
  spPr: Element | undefined | null,
  scaleX: number,
  scaleY: number
): { x: number; y: number; w: number; h: number; rotDeg: number; flipH: boolean; flipV: boolean } | null {
  if (!spPr) return null;
  const xfrm = spPr.getElementsByTagName('a:xfrm')[0];
  if (!xfrm) return null;
  const off = xfrm.getElementsByTagName('a:off')[0];
  const ext = xfrm.getElementsByTagName('a:ext')[0];
  if (!off || !ext) return null;
  const x = Number(off.getAttribute('x') || '0') * scaleX;
  const y = Number(off.getAttribute('y') || '0') * scaleY;
  const w = Number(ext.getAttribute('cx') || '0') * scaleX;
  const h = Number(ext.getAttribute('cy') || '0') * scaleY;
  const rotRaw = Number(xfrm.getAttribute('rot') || '0');
  const rotDeg = Number.isFinite(rotRaw) ? rotRaw / 60000 : 0;
  const flipH = xfrm.getAttribute('flipH') === '1';
  const flipV = xfrm.getAttribute('flipV') === '1';
  return { x, y, w, h, rotDeg, flipH, flipV };
}

async function renderPptxTreeToCanvas(params: {
  ctx: CanvasRenderingContext2D;
  spTree: Element;
  partPath: string;
  media: OoxmlMediaCache;
  scaleX: number;
  scaleY: number;
  isMasterOrLayout: boolean;
  selectableTexts: SelectableTextOverlay[];
  depth?: number;
}): Promise<void> {
  const { ctx, spTree, partPath, media, scaleX, scaleY, isMasterOrLayout, selectableTexts } = params;
  const depth = params.depth ?? 0;
  if (depth > 8) return;

  for (const child of Array.from(spTree.children)) {
    const tag = child.tagName;
    if (tag === 'p:grpSp') {
      const grpPr = child.getElementsByTagName('p:grpSpPr')[0];
      const xfrm = grpPr?.getElementsByTagName('a:xfrm')[0];
      const off = xfrm?.getElementsByTagName('a:off')[0];
      const ext = xfrm?.getElementsByTagName('a:ext')[0];
      const chOff = xfrm?.getElementsByTagName('a:chOff')[0];
      const chExt = xfrm?.getElementsByTagName('a:chExt')[0];
      const gx = Number(off?.getAttribute('x') || '0') * scaleX;
      const gy = Number(off?.getAttribute('y') || '0') * scaleY;
      const gw = Number(ext?.getAttribute('cx') || '0') * scaleX;
      const gh = Number(ext?.getAttribute('cy') || '0') * scaleY;
      const cx0 = Number(chOff?.getAttribute('x') || '0') * scaleX;
      const cy0 = Number(chOff?.getAttribute('y') || '0') * scaleY;
      const cw = Number(chExt?.getAttribute('cx') || '0') * scaleX;
      const ch = Number(chExt?.getAttribute('cy') || '0') * scaleY;

      ctx.save();
      if (gw > 0 && gh > 0 && cw > 0 && ch > 0) {
        ctx.translate(gx, gy);
        ctx.scale(gw / cw, gh / ch);
        ctx.translate(-cx0, -cy0);
      }
      await renderPptxTreeToCanvas({
        ...params,
        spTree: child,
        depth: depth + 1,
      });
      ctx.restore();
      continue;
    }

    if (tag === 'mc:AlternateContent') {
      const choice = child.getElementsByTagName('mc:Choice')[0] ?? child.getElementsByTagName('mc:Fallback')[0];
      if (choice) {
        await renderPptxTreeToCanvas({ ...params, spTree: choice, depth: depth + 1 });
      }
      continue;
    }

    if (tag === 'p:pic') {
      const spPr = child.getElementsByTagName('p:spPr')[0];
      const box = parseAxfrm(spPr, scaleX, scaleY);
      const rId = findBlipRelId(child);
      if (box && box.w > 1 && box.h > 1 && rId) {
        const img = await media.loadImageForRelId(partPath, rId);
        if (img) {
          const srcRect = child.getElementsByTagName('a:srcRect')[0];
          const lPct = Number(srcRect?.getAttribute('l') || '0') / 100000;
          const rPct = Number(srcRect?.getAttribute('r') || '0') / 100000;
          const tPct = Number(srcRect?.getAttribute('t') || '0') / 100000;
          const bPct = Number(srcRect?.getAttribute('b') || '0') / 100000;
          const sx = Math.max(0, lPct * img.width);
          const sy = Math.max(0, tPct * img.height);
          const sw = Math.max(2, img.width * Math.max(0.05, 1 - lPct - rPct));
          const sh = Math.max(2, img.height * Math.max(0.05, 1 - tPct - bPct));

          ctx.save();
          ctx.translate(box.x + box.w / 2, box.y + box.h / 2);
          if (box.rotDeg) ctx.rotate((box.rotDeg * Math.PI) / 180);
          ctx.scale(box.flipH ? -1 : 1, box.flipV ? -1 : 1);
          ctx.drawImage(img.bitmap, sx, sy, sw, sh, -box.w / 2, -box.h / 2, box.w, box.h);
          ctx.restore();
        } else {
          ctx.save();
          ctx.translate(box.x + box.w / 2, box.y + box.h / 2);
          if (box.rotDeg) ctx.rotate((box.rotDeg * Math.PI) / 180);
          drawUnreadableImagePlaceholder(ctx, -box.w / 2, -box.h / 2, box.w, box.h, 'Embedded Image');
          ctx.restore();
        }
      }
      continue;
    }

    if (tag === 'p:sp') {
      // Skip master/layout placeholder prompts like "Click to add title"
      if (isMasterOrLayout && child.getElementsByTagName('p:ph').length > 0) {
        continue;
      }
      const spPr = child.getElementsByTagName('p:spPr')[0];
      const box = parseAxfrm(spPr, scaleX, scaleY);
      if (!box || box.w < 1 || box.h < 1) continue;

      ctx.save();
      ctx.translate(box.x + box.w / 2, box.y + box.h / 2);
      if (box.rotDeg) ctx.rotate((box.rotDeg * Math.PI) / 180);
      ctx.translate(-box.w / 2, -box.h / 2);

      // Shape fill (solid or blipFill)
      const blipFill = spPr?.getElementsByTagName('a:blipFill')[0];
      const solidFill = Array.from(spPr?.children ?? []).find((c) => c.tagName === 'a:solidFill');
      const noFill = Array.from(spPr?.children ?? []).find((c) => c.tagName === 'a:noFill');
      const prstGeom = spPr?.getElementsByTagName('a:prstGeom')[0]?.getAttribute('prst') ?? 'rect';

      if (blipFill) {
        const rId = findBlipRelId(blipFill);
        if (rId) {
          const img = await media.loadImageForRelId(partPath, rId);
          if (img) {
            ctx.drawImage(img.bitmap, 0, 0, box.w, box.h);
          } else {
            drawUnreadableImagePlaceholder(ctx, 0, 0, box.w, box.h, 'Embedded Image');
          }
        }
      } else if (solidFill && !noFill) {
        const fillCol = media.resolveColorElement(solidFill);
        if (fillCol) {
          ctx.fillStyle = fillCol;
          if (prstGeom === 'ellipse') {
            ctx.beginPath();
            ctx.ellipse(box.w / 2, box.h / 2, box.w / 2, box.h / 2, 0, 0, Math.PI * 2);
            ctx.fill();
          } else {
            ctx.fillRect(0, 0, box.w, box.h);
          }
        }
      }

      // Shape border stroke
      const ln = spPr?.getElementsByTagName('a:ln')[0];
      if (ln && ln.getElementsByTagName('a:noFill').length === 0) {
        const lnCol = media.resolveColorElement(ln);
        if (lnCol) {
          const lnW = Math.max(1, Number(ln.getAttribute('w') || '12700') * scaleX);
          ctx.strokeStyle = lnCol;
          ctx.lineWidth = lnW;
          if (prstGeom === 'ellipse') {
            ctx.beginPath();
            ctx.ellipse(box.w / 2, box.h / 2, box.w / 2, box.h / 2, 0, 0, Math.PI * 2);
            ctx.stroke();
          } else if (prstGeom === 'line') {
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(box.w, box.h);
            ctx.stroke();
          } else {
            ctx.strokeRect(0, 0, box.w, box.h);
          }
        }
      }

      // Text body
      const txBody = child.getElementsByTagName('p:txBody')[0];
      if (txBody) {
        let curY = 8;
        const paras = Array.from(txBody.getElementsByTagName('a:p'));
        const collectedText: string[] = [];
        for (const p of paras) {
          const pPr = p.getElementsByTagName('a:pPr')[0];
          const algn = pPr?.getAttribute('algn');
          const align: CanvasTextAlign =
            algn === 'ctr' ? 'center' : algn === 'r' ? 'right' : 'left';
          const runs = Array.from(p.getElementsByTagName('a:r'));
          const pText = Array.from(p.getElementsByTagName('a:t'))
            .map((t) => t.textContent ?? '')
            .join('');
          if (!pText.trim()) {
            curY += 12;
            continue;
          }
          collectedText.push(pText);
          const firstRpr = runs[0]?.getElementsByTagName('a:rPr')[0] ?? p.getElementsByTagName('a:defRPr')[0];
          const szAttr = Number(firstRpr?.getAttribute('sz') || '1600');
          const fontPx = Math.max(10, Math.min(44, (szAttr / 100) * 1.1));
          const isBold = firstRpr?.getAttribute('b') === '1';
          const isItalic = firstRpr?.getAttribute('i') === '1';
          const txtCol =
            media.resolveColorElement(
              Array.from(firstRpr?.children ?? []).find((c) => c.tagName === 'a:solidFill')
            ) ?? '#111827';
          ctx.font = `${isItalic ? 'italic ' : ''}${isBold ? '700' : '400'} ${fontPx}px Inter, system-ui, sans-serif`;
          ctx.fillStyle = txtCol;
          ctx.textBaseline = 'top';
          curY = drawWrappedCanvasText(
            ctx,
            pText,
            8,
            curY,
            Math.max(24, box.w - 16),
            fontPx * 1.28,
            align
          );
        }
        if (collectedText.length > 0) {
          selectableTexts.push({
            text: collectedText.join('\n'),
            x: box.x + 8,
            y: box.y + 8,
            w: box.w - 16,
            h: box.h - 16,
            fontSize: 13,
          });
        }
      }

      ctx.restore();
      continue;
    }

    if (tag === 'p:graphicFrame') {
      const xfrm = child.getElementsByTagName('p:xfrm')[0] ?? child.getElementsByTagName('a:xfrm')[0];
      const off = xfrm?.getElementsByTagName('a:off')[0];
      const ext = xfrm?.getElementsByTagName('a:ext')[0];
      const x = Number(off?.getAttribute('x') || '0') * scaleX;
      const y = Number(off?.getAttribute('y') || '0') * scaleY;
      const w = Number(ext?.getAttribute('cx') || '0') * scaleX;
      const h = Number(ext?.getAttribute('cy') || '0') * scaleY;
      if (w < 10 || h < 10) continue;

      const tbl = child.getElementsByTagName('a:tbl')[0];
      if (tbl) {
        const rows = Array.from(tbl.getElementsByTagName('a:tr'));
        const rowH = Math.max(22, h / Math.max(1, rows.length));
        let ry = y;
        for (let rIdx = 0; rIdx < rows.length; rIdx++) {
          const cells = Array.from(rows[rIdx].getElementsByTagName('a:tc'));
          const colW = Math.max(24, w / Math.max(1, cells.length));
          let cx = x;
          for (const cell of cells) {
            const tcPr = cell.getElementsByTagName('a:tcPr')[0];
            const fill = media.resolveColorElement(tcPr?.getElementsByTagName('a:solidFill')[0]);
            ctx.save();
            ctx.fillStyle = fill ?? (rIdx === 0 ? '#E2E8F0' : rIdx % 2 === 0 ? '#F8FAFC' : '#FFFFFF');
            ctx.fillRect(cx, ry, colW, rowH);
            ctx.strokeStyle = '#CBD5E1';
            ctx.lineWidth = 1;
            ctx.strokeRect(cx, ry, colW, rowH);
            const cellTxt = Array.from(cell.getElementsByTagName('a:t'))
              .map((t) => t.textContent ?? '')
              .join(' ')
              .trim();
            if (cellTxt) {
              ctx.font = `${rIdx === 0 ? '700' : '400'} 11px Inter, system-ui, sans-serif`;
              ctx.fillStyle = '#0F172A';
              ctx.textBaseline = 'top';
              drawWrappedCanvasText(ctx, cellTxt, cx + 6, ry + 5, colW - 12, 14, 'left');
              selectableTexts.push({
                text: cellTxt,
                x: cx + 4,
                y: ry + 4,
                w: colW - 8,
                h: rowH - 8,
                fontSize: 10,
              });
            }
            ctx.restore();
            cx += colW;
          }
          ry += rowH;
        }
      } else {
        // Chart or SmartArt graphic frame: render crisp visual chart/diagram card
        const blipRId = findBlipRelId(child);
        if (blipRId) {
          const img = await media.loadImageForRelId(partPath, blipRId);
          if (img) {
            ctx.drawImage(img.bitmap, x, y, w, h);
            continue;
          }
        }
        ctx.save();
        ctx.fillStyle = '#F8FAFC';
        ctx.strokeStyle = '#94A3B8';
        ctx.lineWidth = 1.5;
        ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x, y, w, h);
        ctx.fillStyle = '#334155';
        ctx.font = '600 13px Inter, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('Embedded Chart / Diagram', x + w / 2, y + h / 2);
        ctx.restore();
      }
    }
  }
}

async function convertPptxToVisualPdf(
  file: File,
  cleanTitle: string,
  originalMimeType: string
): Promise<DocumentConversionResult> {
  const zip = await JSZip.loadAsync(file);
  const media = new OoxmlMediaCache(zip);
  await media.initTheme();

  try {
    const presXml = await zip.file('ppt/presentation.xml')?.async('string');
    const relsXml = await zip.file('ppt/_rels/presentation.xml.rels')?.async('string');
    let slideCx = 9144000;
    let slideCy = 5143500;
    if (presXml) {
      const m = presXml.match(/<p:sldSz[^>]*cx="(\d+)"[^>]*cy="(\d+)"/);
      if (m) {
        const cx = Number(m[1]);
        const cy = Number(m[2]);
        if (cx > 0 && cy > 0) {
          slideCx = cx;
          slideCy = cy;
        }
      }
    }
    const slideW = 792;
    const slideH = Math.max(320, Math.round((slideCy / slideCx) * slideW));
    const scaleX = slideW / slideCx;
    const scaleY = slideH / slideCy;
    const dpr = 2;

    const slidePaths = getOrderedPptxSlidePaths(zip, presXml, relsXml);
    const pdfDoc = await PDFDocument.create();
    const invisibleFont = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const pageMeta: { sourceSlideNumber?: number; sourceSectionIndex?: number }[] = [];

    for (let sIdx = 0; sIdx < slidePaths.length; sIdx++) {
      const slidePath = slidePaths[sIdx];
      const slideXml = await zip.file(slidePath)?.async('string');
      if (!slideXml) continue;

      const parser = new DOMParser();
      const slideDoc = parser.parseFromString(slideXml, 'application/xml');
      const slideRels = await media.getRels(slidePath);
      const layoutEntry = Array.from(slideRels.values()).find((r) =>
        r.type?.includes('slideLayout') || r.resolvedPath.includes('slideLayout')
      );
      const layoutPath = layoutEntry ? media.resolveZipPath(layoutEntry.resolvedPath) : null;
      const layoutXml = layoutPath ? await zip.file(layoutPath)?.async('string') : null;
      const layoutDoc = layoutXml ? parser.parseFromString(layoutXml, 'application/xml') : null;

      let masterPath: string | null = null;
      if (layoutPath) {
        const layoutRels = await media.getRels(layoutPath);
        const mEntry = Array.from(layoutRels.values()).find((r) =>
          r.type?.includes('slideMaster') || r.resolvedPath.includes('slideMaster')
        );
        masterPath = mEntry ? media.resolveZipPath(mEntry.resolvedPath) : null;
      }
      const masterXml = masterPath ? await zip.file(masterPath)?.async('string') : null;
      const masterDoc = masterXml ? parser.parseFromString(masterXml, 'application/xml') : null;

      const canvas = document.createElement('canvas');
      canvas.width = Math.round(slideW * dpr);
      canvas.height = Math.round(slideH * dpr);
      const ctx = canvas.getContext('2d');
      if (!ctx) continue;

      ctx.scale(dpr, dpr);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, slideW, slideH);

      const drawBgFromDoc = async (doc: Document | null, ownerPath: string | null): Promise<boolean> => {
        if (!doc || !ownerPath) return false;
        const bg = doc.getElementsByTagName('p:bg')[0];
        if (!bg) return false;
        const bgPr = bg.getElementsByTagName('p:bgPr')[0];
        if (!bgPr) return false;
        const blipFill = bgPr.getElementsByTagName('a:blipFill')[0];
        if (blipFill) {
          const rId = findBlipRelId(blipFill);
          if (rId) {
            const img = await media.loadImageForRelId(ownerPath, rId);
            if (img) {
              ctx.drawImage(img.bitmap, 0, 0, slideW, slideH);
              return true;
            }
          }
        }
        const solid = bgPr.getElementsByTagName('a:solidFill')[0];
        const col = media.resolveColorElement(solid);
        if (col) {
          ctx.fillStyle = col;
          ctx.fillRect(0, 0, slideW, slideH);
          return true;
        }
        return false;
      };

      const drewSlideBg = await drawBgFromDoc(slideDoc, slidePath);
      if (!drewSlideBg) {
        const drewLayoutBg = await drawBgFromDoc(layoutDoc, layoutPath);
        if (!drewLayoutBg) {
          await drawBgFromDoc(masterDoc, masterPath);
        }
      }

      const selectableTexts: SelectableTextOverlay[] = [];

      const masterTree = masterDoc?.getElementsByTagName('p:spTree')[0];
      if (masterTree && masterPath) {
        await renderPptxTreeToCanvas({
          ctx,
          spTree: masterTree,
          partPath: masterPath,
          media,
          scaleX,
          scaleY,
          isMasterOrLayout: true,
          selectableTexts,
        });
      }
      const layoutTree = layoutDoc?.getElementsByTagName('p:spTree')[0];
      if (layoutTree && layoutPath) {
        await renderPptxTreeToCanvas({
          ctx,
          spTree: layoutTree,
          partPath: layoutPath,
          media,
          scaleX,
          scaleY,
          isMasterOrLayout: true,
          selectableTexts,
        });
      }
      const slideTree = slideDoc.getElementsByTagName('p:spTree')[0];
      if (slideTree) {
        await renderPptxTreeToCanvas({
          ctx,
          spTree: slideTree,
          partPath: slidePath,
          media,
          scaleX,
          scaleY,
          isMasterOrLayout: false,
          selectableTexts,
        });
      }

      const { bytes } = await canvasToPdfImageBytes(canvas);
      canvas.width = 0;
      canvas.height = 0;

      const pdfPage = pdfDoc.addPage([slideW, slideH]);
      pageMeta.push({ sourceSlideNumber: sIdx + 1 });
      const emb = await pdfDoc.embedPng(bytes);
      pdfPage.drawImage(emb, { x: 0, y: 0, width: slideW, height: slideH });
      addTransparentSelectableTextOverlay(pdfPage, selectableTexts, invisibleFont, slideH);

      if ((sIdx + 1) % 3 === 0) await new Promise((r) => setTimeout(r, 0));
    }

    if (pdfDoc.getPageCount() === 0) {
      pdfDoc.addPage([slideW, slideH]);
      pageMeta.push({ sourceSlideNumber: 1 });
    }

    const pdfBytes = await pdfDoc.save();
    return {
      pdfBlob: new Blob([pdfBytes.buffer as ArrayBuffer], { type: 'application/pdf' }),
      cleanTitle,
      originalFormat: 'pptx',
      originalMimeType,
      pageMeta,
    };
  } finally {
    media.dispose();
  }
}

async function convertDocxToVisualPdf(
  file: File,
  cleanTitle: string,
  originalMimeType: string
): Promise<DocumentConversionResult> {
  const zip = await JSZip.loadAsync(file);
  const docXml = await zip.file('word/document.xml')?.async('string');
  if (!docXml) {
    return renderTextSectionsToPdf(cleanTitle, ['Empty DOCX document'], { tagPrefix: 'section' }).then(
      ({ pdfBlob, pageMeta }) => ({ pdfBlob, cleanTitle, originalFormat: 'docx', originalMimeType, pageMeta })
    );
  }

  const media = new OoxmlMediaCache(zip);
  await media.initTheme();

  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(docXml, 'application/xml');
    const body = doc.getElementsByTagName('w:body')[0];

    const pageW = 612;
    const pageH = 792;
    const marginX = 48;
    const marginTop = 52;
    const marginBottom = 48;
    const contentW = pageW - marginX * 2;
    const dpr = 2;

    const pdfDoc = await PDFDocument.create();
    const invisibleFont = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const pageMeta: { sourceSlideNumber?: number; sourceSectionIndex?: number }[] = [];

    // Discover all header & footer XML parts via document rels + fallback ZIP scan
    const docRels = await media.getRels('word/document.xml');
    const headerPathsSet = new Set<string>();
    const footerPathsSet = new Set<string>();
    for (const entry of docRels.values()) {
      const rp = media.resolveZipPath(entry.resolvedPath);
      if (!rp) continue;
      const relType = entry.type ?? '';
      if (relType.includes('/header') || /^word\/header/i.test(rp)) {
        headerPathsSet.add(rp);
      } else if (relType.includes('/footer') || /^word\/footer/i.test(rp)) {
        footerPathsSet.add(rp);
      }
    }
    zip.forEach((rel) => {
      if (/^word\/header\d*\.xml$/i.test(rel)) headerPathsSet.add(rel);
      if (/^word\/footer\d*\.xml$/i.test(rel)) footerPathsSet.add(rel);
    });
    const headerParts: Array<{ path: string; doc: Document }> = [];
    for (const hp of Array.from(headerPathsSet).sort()) {
      const xml = await zip.file(hp)?.async('string');
      if (xml) headerParts.push({ path: hp, doc: parser.parseFromString(xml, 'application/xml') });
    }
    const footerParts: Array<{ path: string; doc: Document }> = [];
    for (const fp of Array.from(footerPathsSet).sort()) {
      const xml = await zip.file(fp)?.async('string');
      if (xml) footerParts.push({ path: fp, doc: parser.parseFromString(xml, 'application/xml') });
    }

    const collectPartBlips = (root: Element): string[] => {
      const ids: string[] = [];
      const seen = new Set<string>();
      for (const b of Array.from(root.getElementsByTagName('a:blip'))) {
        if (b.closest('mc\\:Fallback, Fallback')) continue;
        const id = b.getAttribute('r:embed') || b.getAttribute('r:link');
        if (id && !seen.has(id)) {
          seen.add(id);
          ids.push(id);
        }
      }
      for (const v of Array.from(root.getElementsByTagName('v:imagedata'))) {
        if (v.closest('mc\\:Fallback, Fallback')) continue;
        const id = v.getAttribute('r:id') || v.getAttribute('o:relid');
        if (id && !seen.has(id)) {
          seen.add(id);
          ids.push(id);
        }
      }
      return ids;
    };

    let canvas: HTMLCanvasElement | null = null;
    let ctx: CanvasRenderingContext2D | null = null;
    let curY = marginTop;
    let currentSectionIndex = 0;
    let pageOverlays: SelectableTextOverlay[] = [];
    let pageHasContent = false;
    let pageSeq = 0;

    const startNewPage = async () => {
      pageSeq++;
      pageHasContent = false;
      canvas = document.createElement('canvas');
      canvas.width = Math.round(pageW * dpr);
      canvas.height = Math.round(pageH * dpr);
      ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.scale(dpr, dpr);
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, pageW, pageH);
      }
      pageOverlays = [];
      curY = marginTop;

      if (ctx && headerParts.length > 0) {
        let hx = marginX;
        const texts: string[] = [];
        for (const hp of headerParts) {
          const blips = collectPartBlips(hp.doc.documentElement);
          for (const rId of blips) {
            const img = await media.loadImageForRelId(hp.path, rId);
            if (img) {
              const ih = Math.min(28, (img.height / Math.max(1, img.width)) * 80);
              const iw = Math.min(120, (img.width / Math.max(1, img.height)) * ih);
              ctx.drawImage(img.bitmap, hx, 14, iw, ih);
              hx += iw + 10;
            }
          }
          const t = Array.from(hp.doc.getElementsByTagName('w:t'))
            .map((el) => el.textContent ?? '')
            .join(' ')
            .trim();
          if (t) texts.push(t);
        }
        const combinedHdr = texts.join(' · ').trim();
        if (combinedHdr) {
          ctx.fillStyle = '#64748B';
          ctx.font = '400 9.5px Inter, system-ui, sans-serif';
          ctx.textBaseline = 'top';
          ctx.fillText(combinedHdr.slice(0, 96), hx, 20);
        }
      }

      if (ctx && footerParts.length > 0) {
        let fx = marginX;
        const texts: string[] = [];
        for (const fp of footerParts) {
          const blips = collectPartBlips(fp.doc.documentElement);
          for (const rId of blips) {
            const img = await media.loadImageForRelId(fp.path, rId);
            if (img) {
              const ih = Math.min(24, (img.height / Math.max(1, img.width)) * 72);
              const iw = Math.min(100, (img.width / Math.max(1, img.height)) * ih);
              ctx.drawImage(img.bitmap, fx, pageH - 36, iw, ih);
              fx += iw + 10;
            }
          }
          const t = Array.from(fp.doc.getElementsByTagName('w:t'))
            .map((el) => el.textContent ?? '')
            .join(' ')
            .trim();
          if (t) texts.push(t);
        }
        const combinedFtr = texts.join(' · ').trim();
        if (combinedFtr) {
          ctx.fillStyle = '#64748B';
          ctx.font = '400 9.5px Inter, system-ui, sans-serif';
          ctx.textBaseline = 'top';
          ctx.fillText(combinedFtr.slice(0, 96), fx, pageH - 28);
        }
      }
    };

    const flushPage = async (force = false) => {
      if (!canvas) return;
      if (!force && !pageHasContent && pdfDoc.getPageCount() > 0) {
        canvas.width = 0;
        canvas.height = 0;
        canvas = null;
        ctx = null;
        return;
      }
      const { bytes } = await canvasToPdfImageBytes(canvas);
      canvas.width = 0;
      canvas.height = 0;
      canvas = null;
      ctx = null;

      const pdfPage = pdfDoc.addPage([pageW, pageH]);
      pageMeta.push({ sourceSectionIndex: currentSectionIndex });
      const emb = await pdfDoc.embedPng(bytes);
      pdfPage.drawImage(emb, { x: 0, y: 0, width: pageW, height: pageH });
      addTransparentSelectableTextOverlay(pdfPage, pageOverlays, invisibleFont, pageH);
    };

    await startNewPage();

    const drawParagraph = async (p: Element, ownerPath: string, leftX: number, maxW: number) => {
      if (!ctx) return;
      // Draw any embedded drawings/pictures inside this paragraph (deduplicate mc:Choice vs mc:Fallback)
      const drawings = Array.from(p.getElementsByTagName('w:drawing'));
      const seenBlips = new Set<string>();
      for (const drawing of drawings) {
        if (drawing.closest('mc\\:Fallback, Fallback')) continue;
        const rId = findBlipRelId(drawing);
        if (!rId || seenBlips.has(rId)) continue;
        seenBlips.add(rId);

        const img = await media.loadImageForRelId(ownerPath, rId);
        if (img) {
          const extEl = drawing.getElementsByTagName('wp:extent')[0];
          const rawW = extEl ? Number(extEl.getAttribute('cx') || '0') / 9525 : img.width;
          const rawH = extEl ? Number(extEl.getAttribute('cy') || '0') / 9525 : img.height;
          let drawW = Math.min(maxW, Math.max(24, rawW || img.width));
          let drawH = (Math.max(12, rawH || img.height) / Math.max(1, rawW || img.width)) * drawW;
          const maxImgH = pageH - marginTop - marginBottom - 16;
          if (drawH > maxImgH) {
            const s = maxImgH / drawH;
            drawW *= s;
            drawH *= s;
          }
          if (curY + drawH > pageH - marginBottom) {
            await flushPage();
            await startNewPage();
          }
          if (ctx) {
            ctx.drawImage(img.bitmap, leftX, curY, drawW, drawH);
            curY += drawH + 8;
            pageHasContent = true;
          }
        } else {
          const phW = Math.min(maxW, 180);
          const phH = 72;
          if (curY + phH > pageH - marginBottom) {
            await flushPage();
            await startNewPage();
          }
          if (ctx) {
            drawUnreadableImagePlaceholder(ctx, leftX, curY, phW, phH, 'Embedded Image');
            curY += phH + 8;
            pageHasContent = true;
          }
        }
      }

      // Legacy VML pict images
      for (const pict of Array.from(p.getElementsByTagName('w:pict'))) {
        if (pict.closest('mc\\:Fallback, Fallback')) continue;
        const rId = findBlipRelId(pict);
        if (!rId || seenBlips.has(rId)) continue;
        seenBlips.add(rId);
        const img = await media.loadImageForRelId(ownerPath, rId);
        if (img) {
          let drawW = Math.min(maxW, img.width);
          let drawH = (img.height / Math.max(1, img.width)) * drawW;
          const maxImgH = pageH - marginTop - marginBottom - 16;
          if (drawH > maxImgH) {
            const s = maxImgH / drawH;
            drawW *= s;
            drawH *= s;
          }
          if (curY + drawH > pageH - marginBottom) {
            await flushPage();
            await startNewPage();
          }
          ctx?.drawImage(img.bitmap, leftX, curY, drawW, drawH);
          curY += drawH + 8;
          pageHasContent = true;
        } else {
          const phW = Math.min(maxW, 180);
          const phH = 72;
          if (curY + phH > pageH - marginBottom) {
            await flushPage();
            await startNewPage();
          }
          if (ctx) {
            drawUnreadableImagePlaceholder(ctx, leftX, curY, phW, phH, 'Embedded Image');
            curY += phH + 8;
            pageHasContent = true;
          }
        }
      }

      // Paragraph text
      const pPr = p.getElementsByTagName('w:pPr')[0];
      const pStyle = pPr?.getElementsByTagName('w:pStyle')[0]?.getAttribute('w:val') ?? '';
      const jc = pPr?.getElementsByTagName('w:jc')[0]?.getAttribute('w:val') ?? 'left';
      const align: CanvasTextAlign =
        jc === 'center' ? 'center' : jc === 'right' ? 'right' : 'left';
      const hasNumPr = Boolean(pPr?.getElementsByTagName('w:numPr')[0]);

      const runs = Array.from(p.getElementsByTagName('w:r')).filter(
        (r) => !r.closest('w\\:drawing, drawing, mc\\:Fallback, Fallback')
      );
      let paraText = runs
        .map((r) =>
          Array.from(r.getElementsByTagName('w:t'))
            .map((t) => t.textContent ?? '')
            .join('')
        )
        .join('')
        .trim();

      if (paraText) {
        if (hasNumPr) paraText = `• ${paraText}`;
        const firstRpr = runs[0]?.getElementsByTagName('w:rPr')[0];
        const szHalfPt = Number(firstRpr?.getElementsByTagName('w:sz')[0]?.getAttribute('w:val') || '0');
        let fontSize = szHalfPt > 0 ? szHalfPt / 2 : 11.5;
        let bold = Boolean(firstRpr?.getElementsByTagName('w:b')[0]);
        if (/Heading1|Title/i.test(pStyle)) {
          fontSize = Math.max(fontSize, 18);
          bold = true;
        } else if (/Heading2/i.test(pStyle)) {
          fontSize = Math.max(fontSize, 14.5);
          bold = true;
        } else if (/Heading3/i.test(pStyle)) {
          fontSize = Math.max(fontSize, 12.5);
          bold = true;
        }
        const italic = Boolean(firstRpr?.getElementsByTagName('w:i')[0]);
        const colAttr = firstRpr?.getElementsByTagName('w:color')[0]?.getAttribute('w:val');
        const colHex = colAttr && /^[0-9A-Fa-f]{6}$/.test(colAttr) ? `#${colAttr}` : '#111827';

        const estLines = Math.max(1, Math.ceil((paraText.length * fontSize * 0.52) / maxW));
        const estH = estLines * fontSize * 1.42;
        if (curY + estH > pageH - marginBottom) {
          await flushPage();
          await startNewPage();
        }
        if (ctx) {
          ctx.font = `${italic ? 'italic ' : ''}${bold ? '700' : '400'} ${fontSize}px Inter, system-ui, sans-serif`;
          ctx.fillStyle = colHex;
          ctx.textBaseline = 'top';
          const startY = curY;
          curY = drawWrappedCanvasText(
            ctx,
            paraText,
            leftX,
            curY,
            maxW,
            fontSize * 1.42,
            align
          );
          curY += 6;
          pageHasContent = true;
          pageOverlays.push({
            text: paraText,
            x: leftX,
            y: startY,
            w: maxW,
            h: Math.max(14, curY - startY),
            fontSize,
          });
        }
      }
    };

    if (body) {
      for (const child of Array.from(body.children)) {
        const hasPageBreak =
          Array.from(child.getElementsByTagName('w:br')).some(
            (br) => br.getAttribute('w:type') === 'page'
          ) ||
          Boolean(child.getElementsByTagName('w:pageBreakBefore')[0]) ||
          child.getElementsByTagName('w:sectPr').length > 0;

        if (child.tagName === 'w:p') {
          await drawParagraph(child, 'word/document.xml', marginX, contentW);
        } else if (child.tagName === 'w:tbl') {
          const rows = Array.from(child.getElementsByTagName('w:tr'));
          for (let rIdx = 0; rIdx < rows.length; rIdx++) {
            const cells = Array.from(rows[rIdx].getElementsByTagName('w:tc'));
            const colW = contentW / Math.max(1, cells.length);
            const innerW = Math.max(20, colW - 12);

            // Estimate row height across all columns so page break & cell shading align
            let estRowH = 26;
            for (const cell of cells) {
              const paras = Array.from(cell.getElementsByTagName('w:p'));
              let ch = 8;
              for (const cp of paras) {
                const txt = Array.from(cp.getElementsByTagName('w:t'))
                  .map((t) => t.textContent ?? '')
                  .join('')
                  .trim();
                if (txt) {
                  const lines = Math.max(1, Math.ceil((txt.length * 11.5 * 0.54) / innerW));
                  ch += lines * 16.5 + 6;
                }
                if (cp.getElementsByTagName('w:drawing').length > 0) ch += 90;
              }
              if (ch > estRowH) estRowH = ch;
            }

            if (curY + Math.min(estRowH, 240) > pageH - marginBottom && curY > marginTop + 4) {
              await flushPage();
              await startNewPage();
            }

            const rowPageSeq = pageSeq;
            const yTop = curY;
            let maxCellEndY = yTop + Math.min(estRowH, pageH - marginBottom - yTop);
            const fillH = Math.max(24, Math.min(estRowH, pageH - marginBottom - yTop));

            for (let cIdx = 0; cIdx < cells.length; cIdx++) {
              const cell = cells[cIdx];
              const cx = marginX + cIdx * colW;
              const shdFill = cell.getElementsByTagName('w:shd')[0]?.getAttribute('w:fill');
              const bgHex =
                shdFill && /^[0-9A-Fa-f]{6}$/.test(shdFill)
                  ? `#${shdFill}`
                  : rIdx === 0
                    ? '#F1F5F9'
                    : '#FFFFFF';
              const cellCtx = ctx as CanvasRenderingContext2D | null;
              if (cellCtx && pageSeq === rowPageSeq) {
                cellCtx.fillStyle = bgHex;
                cellCtx.fillRect(cx, yTop, colW, fillH);
              }
              curY = yTop + 4;
              for (const cellPara of Array.from(cell.getElementsByTagName('w:p'))) {
                await drawParagraph(cellPara, 'word/document.xml', cx + 6, innerW);
              }
              if (pageSeq === rowPageSeq && curY > maxCellEndY) {
                maxCellEndY = curY;
              }
            }
            pageHasContent = true;
            const borderCtx = ctx as CanvasRenderingContext2D | null;
            if (borderCtx && pageSeq === rowPageSeq && maxCellEndY > yTop) {
              borderCtx.strokeStyle = '#CBD5E1';
              borderCtx.lineWidth = 1;
              for (let cIdx = 0; cIdx < cells.length; cIdx++) {
                borderCtx.strokeRect(marginX + cIdx * colW, yTop, colW, maxCellEndY - yTop);
              }
            }
            curY = pageSeq === rowPageSeq ? maxCellEndY : curY + 4;
          }
          curY += 10;
        }

        if (hasPageBreak && pageHasContent) {
          await flushPage();
          currentSectionIndex++;
          await startNewPage();
        }
      }
    }

    await flushPage();

    if (pdfDoc.getPageCount() === 0) {
      pdfDoc.addPage([pageW, pageH]);
      pageMeta.push({ sourceSectionIndex: 0 });
    }

    const pdfBytes = await pdfDoc.save();
    return {
      pdfBlob: new Blob([pdfBytes.buffer as ArrayBuffer], { type: 'application/pdf' }),
      cleanTitle,
      originalFormat: 'docx',
      originalMimeType,
      pageMeta,
    };
  } finally {
    media.dispose();
  }
}

async function convertXlsxToVisualPdf(
  file: File,
  cleanTitle: string,
  originalMimeType: string
): Promise<DocumentConversionResult> {
  const zip = await JSZip.loadAsync(file);
  const media = new OoxmlMediaCache(zip);
  await media.initTheme();

  try {
    const parser = new DOMParser();
    const sharedXml = await zip.file('xl/sharedStrings.xml')?.async('string');
    const sharedStrings: string[] = [];
    if (sharedXml) {
      const sDoc = parser.parseFromString(sharedXml, 'application/xml');
      for (const si of Array.from(sDoc.getElementsByTagName('si'))) {
        sharedStrings.push(
          Array.from(si.getElementsByTagName('t'))
            .map((t) => t.textContent ?? '')
            .join('')
        );
      }
    }

    const sheetPaths: string[] = [];
    zip.forEach((rel) => {
      if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(rel)) sheetPaths.push(rel);
    });
    sheetPaths.sort();

    const pageW = 792;
    const pageH = 612;
    const margin = 36;
    const dpr = 2;
    const pdfDoc = await PDFDocument.create();
    const invisibleFont = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const pageMeta: { sourceSectionIndex?: number }[] = [];

    for (let sIdx = 0; sIdx < sheetPaths.length; sIdx++) {
      const sheetPath = sheetPaths[sIdx];
      const sXml = await zip.file(sheetPath)?.async('string');
      if (!sXml) continue;
      const doc = parser.parseFromString(sXml, 'application/xml');
      const rows = Array.from(doc.getElementsByTagName('row')).slice(0, 60);

      // Load optional xl/drawings/drawingN.xml linked from this sheet
      const sheetRels = await media.getRels(sheetPath);
      const drawingRel = Array.from(sheetRels.values()).find((r) =>
        r.resolvedPath.includes('drawing')
      );
      const drawingPath = drawingRel ? media.resolveZipPath(drawingRel.resolvedPath) : null;
      const drawingXml = drawingPath ? await zip.file(drawingPath)?.async('string') : null;

      const canvas = document.createElement('canvas');
      canvas.width = Math.round(pageW * dpr);
      canvas.height = Math.round(pageH * dpr);
      const ctx = canvas.getContext('2d');
      if (!ctx) continue;

      ctx.scale(dpr, dpr);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, pageW, pageH);

      ctx.fillStyle = '#0F172A';
      ctx.font = '700 14px Inter, system-ui, sans-serif';
      ctx.textBaseline = 'top';
      ctx.fillText(`Sheet ${sIdx + 1}`, margin, margin - 14);

      const overlays: SelectableTextOverlay[] = [];
      const rowH = 22;
      const colW = 112;
      let ry = margin + 12;

      for (let rIdx = 0; rIdx < rows.length && ry + rowH < pageH - margin; rIdx++) {
        const cells = Array.from(rows[rIdx].getElementsByTagName('c')).slice(0, 6);
        for (let cIdx = 0; cIdx < cells.length; cIdx++) {
          const c = cells[cIdx];
          const type = c.getAttribute('t');
          const rawV = c.getElementsByTagName('v')[0]?.textContent ?? '';
          const inlineT = c.getElementsByTagName('is')[0]?.textContent ?? '';
          const val = inlineT || (type === 's' ? sharedStrings[Number(rawV)] ?? rawV : rawV);
          const cx = margin + cIdx * colW;
          ctx.fillStyle = rIdx === 0 ? '#F1F5F9' : '#FFFFFF';
          ctx.fillRect(cx, ry, colW, rowH);
          ctx.strokeStyle = '#CBD5E1';
          ctx.lineWidth = 0.8;
          ctx.strokeRect(cx, ry, colW, rowH);
          if (val) {
            ctx.fillStyle = '#111827';
            ctx.font = `${rIdx === 0 ? '700' : '400'} 10.5px Inter, system-ui, sans-serif`;
            ctx.fillText(val.slice(0, 18), cx + 5, ry + 5);
            overlays.push({ text: val, x: cx + 4, y: ry + 4, w: colW - 8, h: rowH - 6, fontSize: 10 });
          }
        }
        ry += rowH;
      }

      // Draw any embedded drawings/pictures on the sheet
      if (drawingXml && drawingPath) {
        const dDoc = parser.parseFromString(drawingXml, 'application/xml');
        const anchors = [
          ...Array.from(dDoc.getElementsByTagName('xdr:twoCellAnchor')),
          ...Array.from(dDoc.getElementsByTagName('xdr:oneCellAnchor')),
        ];
        let imgX = margin;
        let imgY = Math.min(ry + 12, pageH - 180);
        for (const anchor of anchors) {
          const rId = findBlipRelId(anchor);
          if (!rId) continue;
          const img = await media.loadImageForRelId(drawingPath, rId);
          if (img) {
            const drawH = Math.min(150, pageH - margin - imgY);
            const drawW = Math.min(260, (img.width / Math.max(1, img.height)) * drawH);
            ctx.drawImage(img.bitmap, imgX, imgY, drawW, drawH);
            imgX += drawW + 12;
            if (imgX + 120 > pageW - margin) {
              imgX = margin;
              imgY += drawH + 10;
            }
          }
        }
      }

      const { bytes } = await canvasToPdfImageBytes(canvas);
      canvas.width = 0;
      canvas.height = 0;

      const pdfPage = pdfDoc.addPage([pageW, pageH]);
      pageMeta.push({ sourceSectionIndex: sIdx });
      const emb = await pdfDoc.embedPng(bytes);
      pdfPage.drawImage(emb, { x: 0, y: 0, width: pageW, height: pageH });
      addTransparentSelectableTextOverlay(pdfPage, overlays, invisibleFont, pageH);
    }

    if (pdfDoc.getPageCount() === 0) {
      pdfDoc.addPage([pageW, pageH]);
      pageMeta.push({ sourceSectionIndex: 0 });
    }

    const pdfBytes = await pdfDoc.save();
    return {
      pdfBlob: new Blob([pdfBytes.buffer as ArrayBuffer], { type: 'application/pdf' }),
      cleanTitle,
      originalFormat: 'xlsx',
      originalMimeType,
      pageMeta,
    };
  } finally {
    media.dispose();
  }
}

export async function convertDocumentFileToPdf(file: File): Promise<DocumentConversionResult> {
  const lower = file.name.toLowerCase();
  const cleanTitle = file.name.replace(/\.[^.]+$/, '') || 'Imported Document';
  const originalFormat = detectOriginalFormat(file.name, file.type);
  const originalMimeType = file.type || 'application/octet-stream';

  if (originalFormat === 'pdf') {
    return { pdfBlob: file, cleanTitle, originalFormat: 'pdf', originalMimeType: 'application/pdf' };
  }

  if (originalFormat === 'txt') {
    const txt = await file.text();
    const { pdfBlob, pageMeta } = await renderTextSectionsToPdf(cleanTitle, [txt], { tagPrefix: 'section' });
    return { pdfBlob, cleanTitle, originalFormat: 'txt', originalMimeType, pageMeta };
  }

  if (originalFormat === 'docx') {
    return convertDocxToVisualPdf(file, cleanTitle, originalMimeType);
  }

  if (originalFormat === 'pptx') {
    return convertPptxToVisualPdf(file, cleanTitle, originalMimeType);
  }

  if (originalFormat === 'xlsx') {
    return convertXlsxToVisualPdf(file, cleanTitle, originalMimeType);
  }

  // Legacy .doc / .ppt binary text extraction
  const rawBytes = new Uint8Array(await file.arrayBuffer());
  let extracted = '';
  for (let i = 0; i < rawBytes.length; i++) {
    const ch = rawBytes[i];
    if (ch === 10 || ch === 13 || (ch >= 32 && ch <= 126)) {
      extracted += String.fromCharCode(ch);
    } else if (extracted.length && extracted[extracted.length - 1] !== ' ') {
      extracted += ' ';
    }
  }
  const readableChunks = extracted.match(/[A-Za-z0-9.,;:'"()\-/ ]{6,}/g) ?? [];
  const { pdfBlob, pageMeta } = await renderTextSectionsToPdf(
    cleanTitle,
    [readableChunks.slice(0, 400).join('\n') || `Imported file: ${file.name}`],
    { tagPrefix: 'section' }
  );
  const fallbackFmt: OriginalFormat = lower.endsWith('.ppt')
    ? 'ppt'
    : lower.endsWith('.doc')
      ? 'doc'
      : originalFormat;
  return { pdfBlob, cleanTitle, originalFormat: fallbackFmt, originalMimeType, pageMeta };
}
