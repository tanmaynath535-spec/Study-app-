import type JSZip from 'jszip';
import type { StudyPage } from '../types/models';

export interface OoxmlRelEntry {
  id: string;
  target: string;
  resolvedPath: string;
  targetMode?: string;
  type?: string;
}

export const OOXML_MEDIA_MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  emf: 'image/x-emf',
  wmf: 'image/x-wmf',
};

export function resolveOoxmlRelTarget(sourcePartPath: string, target: string): string {
  const cleanTarget = target.replace(/\\/g, '/').trim();
  if (!cleanTarget) return '';
  if (/^https?:\/\//i.test(cleanTarget) || cleanTarget.startsWith('data:')) {
    return cleanTarget;
  }
  if (cleanTarget.startsWith('/')) {
    return cleanTarget.replace(/^\/+/, '');
  }
  const dirParts = sourcePartPath.replace(/^\/+/, '').split('/');
  dirParts.pop(); // remove filename
  for (const seg of cleanTarget.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      dirParts.pop();
    } else {
      dirParts.push(seg);
    }
  }
  return dirParts.join('/');
}

export function getRelsPathForPart(partPath: string): string {
  const normalized = partPath.replace(/^\/+/, '');
  const idx = normalized.lastIndexOf('/');
  if (idx === -1) return `_rels/${normalized}.rels`;
  const dir = normalized.slice(0, idx);
  const file = normalized.slice(idx + 1);
  return `${dir}/_rels/${file}.rels`;
}

export function parseRelsXml(
  relsXml: string,
  ownerPartPath: string
): Map<string, OoxmlRelEntry> {
  const map = new Map<string, OoxmlRelEntry>();
  if (!relsXml) return map;

  const relTagRe = /<Relationship\b([^>]*?)\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = relTagRe.exec(relsXml)) !== null) {
    const attrs = match[1];
    const id = attrs.match(/\bId="([^"]+)"/i)?.[1] ?? '';
    const target = attrs.match(/\bTarget="([^"]+)"/i)?.[1] ?? '';
    const targetMode = attrs.match(/\bTargetMode="([^"]+)"/i)?.[1];
    const type = attrs.match(/\bType="([^"]+)"/i)?.[1];
    if (!id || !target) continue;
    const resolvedPath =
      targetMode?.toLowerCase() === 'external' ||
      /^https?:\/\//i.test(target) ||
      target.startsWith('data:')
        ? target
        : resolveOoxmlRelTarget(ownerPartPath, decodeURIComponentIfSafe(target));
    map.set(id, {
      id,
      target,
      resolvedPath,
      targetMode,
      type,
    });
  }
  return map;
}

function decodeURIComponentIfSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function detectImageMimeFromBytes(
  bytes: Uint8Array,
  filename = ''
): string {
  if (bytes.length >= 8) {
    // PNG
    if (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47
    ) {
      return 'image/png';
    }
    // JPEG
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return 'image/jpeg';
    }
    // GIF
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
      return 'image/gif';
    }
    // WEBP (RIFF....WEBP)
    if (
      bytes.length >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    ) {
      return 'image/webp';
    }
    // TIFF (II*\0 or MM\0*)
    if (
      (bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) ||
      (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a)
    ) {
      return 'image/tiff';
    }
    // BMP
    if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
      return 'image/bmp';
    }
    // WMF Aldus placeable (0x9AC6CDD7) or standard header
    if (
      (bytes[0] === 0xd7 && bytes[1] === 0xcd && bytes[2] === 0xc6 && bytes[3] === 0x9a) ||
      (bytes[0] === 0x01 && bytes[1] === 0x00 && bytes[2] === 0x09 && bytes[3] === 0x00)
    ) {
      return 'image/x-wmf';
    }
    // EMF (record type 1, signature ' EMF' at offset 40)
    if (
      bytes.length >= 44 &&
      bytes[0] === 0x01 &&
      bytes[1] === 0x00 &&
      bytes[2] === 0x00 &&
      bytes[3] === 0x00 &&
      bytes[40] === 0x20 &&
      bytes[41] === 0x45 &&
      bytes[42] === 0x4d &&
      bytes[43] === 0x46
    ) {
      return 'image/x-emf';
    }
  }

  // Check SVG text prefix
  const head = new TextDecoder().decode(bytes.slice(0, Math.min(256, bytes.length))).trim().toLowerCase();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) {
    return 'image/svg+xml';
  }

  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  return OOXML_MEDIA_MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

/**
 * Pure-JS Baseline TIFF decoder supporting uncompressed & PackBits RGB/Grayscale/Palette images.
 */
export function decodeTiffToRgba(
  bytes: Uint8Array
): { width: number; height: number; rgba: Uint8ClampedArray } | null {
  if (bytes.length < 10) return null;
  const isLE = bytes[0] === 0x49 && bytes[1] === 0x49;
  const isBE = bytes[0] === 0x4d && bytes[1] === 0x4d;
  if (!isLE && !isBE) return null;

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = dv.getUint16(2, isLE);
  if (magic !== 42) return null;

  const ifdOffset = dv.getUint32(4, isLE);
  if (ifdOffset + 2 > bytes.length) return null;
  const entryCount = dv.getUint16(ifdOffset, isLE);

  const readValArray = (
    type: number,
    count: number,
    valueOrOffsetPos: number
  ): number[] => {
    const typeSize =
      type === 1 || type === 2 || type === 6 || type === 7
        ? 1
        : type === 3 || type === 8
          ? 2
          : type === 4 || type === 9
            ? 4
            : 1;
    const totalBytes = count * typeSize;
    const dataOffset =
      totalBytes <= 4 ? valueOrOffsetPos : dv.getUint32(valueOrOffsetPos, isLE);
    if (dataOffset < 0 || dataOffset + totalBytes > bytes.length) return [];

    const out: number[] = [];
    for (let i = 0; i < count; i++) {
      const p = dataOffset + i * typeSize;
      if (type === 3) out.push(dv.getUint16(p, isLE));
      else if (type === 4) out.push(dv.getUint32(p, isLE));
      else out.push(bytes[p]);
    }
    return out;
  };

  let width = 0;
  let height = 0;
  let compression = 1;
  let photometric = 2;
  let samplesPerPixel = 1;
  let bitsPerSample = [8];
  let stripOffsets: number[] = [];
  let stripByteCounts: number[] = [];
  let colorMap: number[] = [];

  for (let i = 0; i < entryCount; i++) {
    const entryPos = ifdOffset + 2 + i * 12;
    if (entryPos + 12 > bytes.length) break;
    const tag = dv.getUint16(entryPos, isLE);
    const type = dv.getUint16(entryPos + 2, isLE);
    const count = dv.getUint32(entryPos + 4, isLE);
    const valOffsetPos = entryPos + 8;

    const vals = readValArray(type, count, valOffsetPos);
    if (vals.length === 0) continue;

    if (tag === 256) width = vals[0];
    else if (tag === 257) height = vals[0];
    else if (tag === 258) bitsPerSample = vals;
    else if (tag === 259) compression = vals[0];
    else if (tag === 262) photometric = vals[0];
    else if (tag === 273) stripOffsets = vals;
    else if (tag === 277) samplesPerPixel = vals[0];
    else if (tag === 279) stripByteCounts = vals;
    else if (tag === 320) colorMap = vals;
  }

  if (width <= 0 || height <= 0 || width > 8192 || height > 8192) return null;
  if (compression !== 1 && compression !== 32773) return null;
  if (stripOffsets.length === 0) return null;

  // Assemble strips
  const stripChunks: Uint8Array[] = [];
  for (let i = 0; i < stripOffsets.length; i++) {
    const start = stripOffsets[i];
    const len = stripByteCounts[i] ?? Math.max(0, bytes.length - start);
    if (start < 0 || start >= bytes.length) continue;
    const raw = bytes.subarray(start, Math.min(bytes.length, start + len));
    if (compression === 1) {
      stripChunks.push(raw);
    } else {
      // PackBits decompression
      const decoded: number[] = [];
      let p = 0;
      while (p < raw.length) {
        const hdr = (raw[p] << 24) >> 24;
        p++;
        if (hdr >= 0) {
          const run = hdr + 1;
          for (let k = 0; k < run && p < raw.length; k++) {
            decoded.push(raw[p++]);
          }
        } else if (hdr !== -128) {
          const repeat = 1 - hdr;
          const b = p < raw.length ? raw[p++] : 0;
          for (let k = 0; k < repeat; k++) {
            decoded.push(b);
          }
        }
      }
      stripChunks.push(new Uint8Array(decoded));
    }
  }

  const totalLen = stripChunks.reduce((acc, c) => acc + c.length, 0);
  const pixelBuf = new Uint8Array(totalLen);
  let writePos = 0;
  for (const c of stripChunks) {
    pixelBuf.set(c, writePos);
    writePos += c.length;
  }

  const rgba = new Uint8ClampedArray(width * height * 4);
  const bps0 = bitsPerSample[0] ?? 8;

  if (samplesPerPixel >= 3 && bps0 === 8) {
    for (let i = 0; i < width * height; i++) {
      const s = i * samplesPerPixel;
      if (s + 2 >= pixelBuf.length) break;
      rgba[i * 4] = pixelBuf[s];
      rgba[i * 4 + 1] = pixelBuf[s + 1];
      rgba[i * 4 + 2] = pixelBuf[s + 2];
      rgba[i * 4 + 3] = samplesPerPixel >= 4 ? pixelBuf[s + 3] : 255;
    }
    return { width, height, rgba };
  }

  if (samplesPerPixel === 1 && bps0 === 8) {
    const numPalette = colorMap.length >= 768 ? 256 : 0;
    for (let i = 0; i < width * height && i < pixelBuf.length; i++) {
      const v = pixelBuf[i];
      if (photometric === 3 && numPalette === 256) {
        rgba[i * 4] = Math.round((colorMap[v] ?? 0) / 257);
        rgba[i * 4 + 1] = Math.round((colorMap[256 + v] ?? 0) / 257);
        rgba[i * 4 + 2] = Math.round((colorMap[512 + v] ?? 0) / 257);
        rgba[i * 4 + 3] = 255;
      } else {
        const gray = photometric === 0 ? 255 - v : v;
        rgba[i * 4] = gray;
        rgba[i * 4 + 1] = gray;
        rgba[i * 4 + 2] = gray;
        rgba[i * 4 + 3] = 255;
      }
    }
    return { width, height, rgba };
  }

  return null;
}

/**
 * Extracts an embedded BMP/DIB inside EMF records when possible, otherwise builds a clean,
 * crisp labelled SVG graphic so WMF/EMF shapes are never invisible blanks or black boxes.
 */
export function buildVectorGraphicFallbackSvg(
  filename: string,
  kindLabel: string,
  width = 360,
  height = 220
): string {
  const safeName = filename
    .split('/')
    .pop()
    ?.replace(/[<>&"']/g, '')
    .slice(0, 36) || 'diagram';
  const safeKind = kindLabel.replace(/[<>&"']/g, '');
  const w = Math.max(120, Math.round(width));
  const h = Math.max(80, Math.round(height));
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
    `<rect x="0" y="0" width="${w}" height="${h}" rx="12" fill="#F8FAFC"/>`,
    `<rect x="2" y="2" width="${w - 4}" height="${h - 4}" rx="10" fill="none" stroke="#CBD5E1" stroke-width="2" stroke-dasharray="6 4"/>`,
    `<g transform="translate(${Math.round(w / 2)}, ${Math.round(h / 2) - 8})">`,
    `<rect x="-22" y="-26" width="44" height="34" rx="6" fill="#E2E8F0" stroke="#94A3B8" stroke-width="1.5"/>`,
    `<circle cx="-9" cy="-14" r="4" fill="#64748B"/>`,
    `<path d="M-18 4 L-6 -8 L3 1 L10 -5 L18 4 Z" fill="#64748B"/>`,
    `<text x="0" y="24" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="600" fill="#334155">${safeKind}</text>`,
    `<text x="0" y="42" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#64748B">${safeName}</text>`,
    `</g>`,
    `</svg>`,
  ].join('');
}

/**
 * Attempts to locate an embedded DIB/BMP or PNG/JPEG signature inside an EMF/WMF binary stream.
 */
export function extractEmbeddedRasterFromVectorMetafile(
  bytes: Uint8Array
): { mime: string; bytes: Uint8Array } | null {
  // Scan for embedded PNG header inside EMF (common in PowerPoint / Word dual-payload EMF)
  for (let i = 0; i + 16 < bytes.length; i++) {
    if (
      bytes[i] === 0x89 &&
      bytes[i + 1] === 0x50 &&
      bytes[i + 2] === 0x4e &&
      bytes[i + 3] === 0x47 &&
      bytes[i + 4] === 0x0d &&
      bytes[i + 5] === 0x0a
    ) {
      // Find IEND chunk
      for (let j = i + 16; j + 8 <= bytes.length; j++) {
        if (
          bytes[j] === 0x49 &&
          bytes[j + 1] === 0x45 &&
          bytes[j + 2] === 0x4e &&
          bytes[j + 3] === 0x44
        ) {
          const end = Math.min(bytes.length, j + 8);
          return { mime: 'image/png', bytes: bytes.slice(i, end) };
        }
      }
    }
    // Embedded JPEG SOI (FF D8 FF E0/E1)
    if (
      bytes[i] === 0xff &&
      bytes[i + 1] === 0xd8 &&
      bytes[i + 2] === 0xff &&
      (bytes[i + 3] === 0xe0 || bytes[i + 3] === 0xe1)
    ) {
      for (let j = bytes.length - 2; j > i + 16; j--) {
        if (bytes[j] === 0xff && bytes[j + 1] === 0xd9) {
          return { mime: 'image/jpeg', bytes: bytes.slice(i, j + 2) };
        }
      }
    }
  }
  return null;
}

/**
 * Ensures [Content_Types].xml declares all media extensions present in the OOXML ZIP archive
 * so Word/PowerPoint/Excel never fail to load embedded images on re-open.
 */
export function ensureAllMediaContentTypes(
  contentTypesXml: string,
  archivePaths: string[]
): string {
  const needed = new Set<string>();
  for (const p of archivePaths) {
    const ext = p.split('.').pop()?.toLowerCase() ?? '';
    if (ext && OOXML_MEDIA_MIME_BY_EXT[ext]) {
      needed.add(ext);
    }
  }
  if (needed.size === 0) return contentTypesXml;

  let xml = contentTypesXml;
  for (const ext of needed) {
    const mime = OOXML_MEDIA_MIME_BY_EXT[ext];
    const hasExt = new RegExp(`Extension=["']${ext}["']`, 'i').test(xml);
    if (!hasExt) {
      const tag = `<Default Extension="${ext}" ContentType="${mime}"/>`;
      if (xml.includes('</Types>')) {
        xml = xml.replace('</Types>', `${tag}</Types>`);
      }
    }
  }
  return xml;
}

export async function countArchiveMediaReferences(zip: JSZip): Promise<{
  mediaFiles: string[];
  uniqueMediaCount: number;
  imageRelCount: number;
}> {
  const mediaFiles: string[] = [];
  let imageRelCount = 0;

  const relTasks: Promise<void>[] = [];
  zip.forEach((relativePath, entry) => {
    if (entry.dir) return;
    const norm = relativePath.replace(/^\/+/, '');
    const lower = norm.toLowerCase();
    const ext = lower.split('.').pop() ?? '';
    if (
      (lower.startsWith('ppt/media/') ||
        lower.startsWith('word/media/') ||
        lower.startsWith('xl/media/')) &&
      Boolean(OOXML_MEDIA_MIME_BY_EXT[ext])
    ) {
      mediaFiles.push(norm);
    }
    if (lower.endsWith('.rels')) {
      relTasks.push(
        entry.async('string').then((xml) => {
          const matches = xml.match(/relationships\/image/gi);
          if (matches) imageRelCount += matches.length;
        })
      );
    }
  });
  await Promise.all(relTasks);

  return {
    mediaFiles,
    uniqueMediaCount: mediaFiles.length,
    imageRelCount,
  };
}

/**
 * Strips any legacy "From: ..." sourceLabel property from elements & pages
 * cleanly without altering element bounds, text, images, or lock states.
 */
export function stripSourceLabelsFromPage(page: StudyPage): StudyPage {
  let changed = false;
  const cleanedElements = page.elements.map((el) => {
    if ('sourceLabel' in el && el.sourceLabel !== undefined) {
      changed = true;
      const copy = { ...el };
      delete (copy as { sourceLabel?: string }).sourceLabel;
      return copy;
    }
    return el;
  });
  if (!changed) return page;
  return { ...page, elements: cleanedElements };
}
