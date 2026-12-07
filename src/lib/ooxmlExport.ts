import JSZip from 'jszip';
import { ensureAllMediaContentTypes } from './ooxmlMedia';
import type { OriginalFormat, StudyFile, StudyPage } from '../types/models';

export type ExportQuality = 'high' | 'standard' | 'compressed';
export type ExportFormatChoice = 'original' | 'pdf' | 'images_zip' | 'original_plus_pdf';

export interface ExportCapabilityInfo {
  originalFormat: OriginalFormat;
  originalFormatLabel: string;
  originalExtension: string;
  hasOriginalFile: boolean;
  isExactNativeEditable: boolean;
  isLegacyOrSpreadsheet: boolean;
  warningMessage: string | null;
  defaultChoice: ExportFormatChoice;
}

export interface PageTextNote {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  fontSize?: number;
  bold?: boolean;
  color?: string;
}

export interface RenderedPageAsset {
  overlayPngBytes?: Uint8Array;
  fullPagePngBytes?: Uint8Array;
  textNotes: PageTextNote[];
}

export function getExtensionForFormat(format: OriginalFormat, originalFileName?: string): string {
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

export function resolveFileOriginalFormat(file: StudyFile): OriginalFormat {
  if (file.originalFormat) return file.originalFormat;
  if (file.kind === 'photo') return 'image';
  if (file.kind === 'scan') return 'scan';
  if (file.kind === 'notebook') return 'notebook';
  return 'pdf';
}

export function getExportFormatLabel(format: OriginalFormat, originalFileName?: string): string {
  switch (format) {
    case 'pdf':
      return 'PDF (.pdf)';
    case 'docx':
      return 'Word (.docx)';
    case 'pptx':
      return 'PowerPoint (.pptx)';
    case 'xlsx':
      return 'Excel (.xlsx)';
    case 'doc':
      return 'Word 97–2003 (.doc)';
    case 'ppt':
      return 'PowerPoint 97–2003 (.ppt)';
    case 'txt':
      return 'Plain Text (.txt)';
    case 'image': {
      const ext = getExtensionForFormat('image', originalFileName).replace('.', '').toUpperCase();
      return `Image (${ext})`;
    }
    case 'scan':
      return 'Scan PDF (.pdf)';
    case 'notebook':
    default:
      return 'PDF (.pdf)';
  }
}

export function getExportCapability(file: StudyFile): ExportCapabilityInfo {
  const fmt = resolveFileOriginalFormat(file);
  const ext = getExtensionForFormat(fmt, file.originalFileName);
  const label = getExportFormatLabel(fmt, file.originalFileName);
  const isLegacyOrSpreadsheet = fmt === 'doc' || fmt === 'ppt' || fmt === 'xlsx';
  const hasOriginalFile = Boolean(file.originalBlobId || file.pdfBlobId || file.originalFileMeta?.length);
  const isExactNativeEditable = !isLegacyOrSpreadsheet;

  let warningMessage: string | null = null;
  if (isLegacyOrSpreadsheet) {
    warningMessage =
      fmt === 'xlsx'
        ? 'Excel spreadsheets (.xlsx) cannot embed freehand ink and inserted notebook pages inside cells while keeping the exact original workbook layout. Choose PDF with all edits, or Original + Annotations PDF.'
        : `Legacy ${ext} binary files cannot be edited natively in place without risking layout loss. Choose PDF with all edits (looks identical), or export the original ${ext} file alongside a separate annotations PDF.`;
  }

  return {
    originalFormat: fmt,
    originalFormatLabel: label,
    originalExtension: ext,
    hasOriginalFile,
    isExactNativeEditable,
    isLegacyOrSpreadsheet,
    warningMessage,
    defaultChoice: isLegacyOrSpreadsheet ? 'pdf' : 'original',
  };
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function ensureContentTypeDefault(contentTypesXml: string, ext: string, contentType: string): string {
  const extRe = new RegExp(`<Default[^>]*Extension=["']${ext}["']`, 'i');
  if (extRe.test(contentTypesXml)) return contentTypesXml;
  return contentTypesXml.replace(
    '</Types>',
    `<Default Extension="${ext}" ContentType="${contentType}"/></Types>`
  );
}

function ensureContentTypeOverride(contentTypesXml: string, partName: string, contentType: string): string {
  if (contentTypesXml.includes(`PartName="${partName}"`)) return contentTypesXml;
  return contentTypesXml.replace(
    '</Types>',
    `<Override PartName="${partName}" ContentType="${contentType}"/></Types>`
  );
}

function getNextRelNumber(relsXml: string): number {
  let maxId = 0;
  const re = /Id="rId(\d+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(relsXml)) !== null) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n > maxId) maxId = n;
  }
  return maxId + 1;
}

function appendRelationshipXml(relsXml: string, relTag: string): string {
  if (relsXml.includes('</Relationships>')) {
    return relsXml.replace('</Relationships>', `${relTag}</Relationships>`);
  }
  if (/<Relationships\b([^>]*)\/>/.test(relsXml)) {
    return relsXml.replace(/<Relationships\b([^>]*)\/>/, `<Relationships$1>${relTag}</Relationships>`);
  }
  return `${relsXml}${relTag}`;
}

function buildDocxParagraphXml(text: string, opts?: { bold?: boolean; colorHex?: string }): string {
  const cleanHex = opts?.colorHex?.replace('#', '');
  const validHex = cleanHex && /^[0-9A-Fa-f]{6}$/.test(cleanHex) ? cleanHex.toUpperCase() : null;
  const lines = text.split(/\r?\n/);
  const runs = lines
    .map((line, i) => {
      const br = i > 0 ? '<w:br/>' : '';
      const rPrParts: string[] = [];
      if (opts?.bold) rPrParts.push('<w:b/>');
      if (validHex) rPrParts.push(`<w:color w:val="${validHex}"/>`);
      const rPr = rPrParts.length ? `<w:rPr>${rPrParts.join('')}</w:rPr>` : '';
      return `<w:r>${rPr}${br}<w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r>`;
    })
    .join('');
  return `<w:p>${runs}</w:p>`;
}

function buildDocxInlineImageParagraphXml(
  rId: string,
  docPrId: number,
  imgName: string,
  widthPx: number,
  heightPx: number
): string {
  const emuPerPx = 9525;
  const maxCx = 5669280;
  const rawCx = Math.max(914400, Math.round(widthPx * emuPerPx));
  const scale = rawCx > maxCx ? maxCx / rawCx : 1;
  const cx = Math.round(rawCx * scale);
  const cy = Math.max(457200, Math.round(heightPx * emuPerPx * scale));

  return (
    `<w:p><w:r><w:drawing>` +
    `<wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">` +
    `<wp:extent cx="${cx}" cy="${cy}"/>` +
    `<wp:docPr id="${docPrId}" name="${escapeXml(imgName)}"/>` +
    `<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
    `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">` +
    `<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:nvPicPr><pic:cNvPr id="0" name="${escapeXml(imgName)}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${rId}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    `</pic:pic></a:graphicData></a:graphic></wp:inline>` +
    `</w:drawing></w:r></w:p>`
  );
}

function splitDocxBodyBlocks(bodyInner: string): { blocks: string[]; trailingSectPr: string } {
  let trailingSectPr = '';
  let work = bodyInner;
  const sectMatch = work.match(/(<w:sectPr\b[\s\S]*?<\/w:sectPr>)\s*$/);
  if (sectMatch) {
    trailingSectPr = sectMatch[1];
    work = work.slice(0, sectMatch.index);
  }

  const blocks: string[] = [];
  let pos = 0;
  while (pos < work.length) {
    const startTag = work.indexOf('<', pos);
    if (startTag === -1) break;
    if (work.startsWith('<!--', startTag)) {
      const endComment = work.indexOf('-->', startTag + 4);
      pos = endComment === -1 ? work.length : endComment + 3;
      continue;
    }
    const tagHeaderEnd = work.indexOf('>', startTag);
    if (tagHeaderEnd === -1) break;
    const headerContent = work.slice(startTag + 1, tagHeaderEnd);
    const spaceIdx = headerContent.search(/[\s/]/);
    const tagName = spaceIdx === -1 ? headerContent : headerContent.slice(0, spaceIdx);
    if (!tagName || tagName.startsWith('/')) {
      pos = tagHeaderEnd + 1;
      continue;
    }
    if (headerContent.trimEnd().endsWith('/')) {
      blocks.push(work.slice(startTag, tagHeaderEnd + 1));
      pos = tagHeaderEnd + 1;
      continue;
    }
    let depth = 1;
    let scan = tagHeaderEnd + 1;
    const openPrefix = `<${tagName}`;
    const closeTag = `</${tagName}>`;
    while (depth > 0 && scan < work.length) {
      const nextOpen = work.indexOf(openPrefix, scan);
      const nextClose = work.indexOf(closeTag, scan);
      if (nextClose === -1) {
        scan = work.length;
        break;
      }
      if (nextOpen !== -1 && nextOpen < nextClose) {
        const afterChar = work[nextOpen + openPrefix.length];
        if (afterChar === '>' || afterChar === ' ' || afterChar === '\t' || afterChar === '\n' || afterChar === '/') {
          const openEnd = work.indexOf('>', nextOpen);
          if (openEnd !== -1 && work[openEnd - 1] !== '/') {
            depth++;
          }
          scan = openEnd === -1 ? nextOpen + openPrefix.length : openEnd + 1;
          continue;
        }
        scan = nextOpen + openPrefix.length;
        continue;
      }
      depth--;
      scan = nextClose + closeTag.length;
    }
    blocks.push(work.slice(startTag, scan));
    pos = scan;
  }

  return { blocks, trailingSectPr };
}

export async function applyDocxEditsToArchive(
  zip: JSZip,
  opts: {
    pages: StudyPage[];
    assetsByPageId: Map<string, RenderedPageAsset>;
  }
): Promise<void> {
  const docFile = zip.file('word/document.xml');
  if (!docFile) {
    throw new Error('Invalid DOCX package: missing word/document.xml');
  }
  const docXml = await docFile.async('string');
  const bodyMatch = docXml.match(/<w:body\b[^>]*>([\s\S]*?)<\/w:body>/);
  if (!bodyMatch) {
    throw new Error('Invalid DOCX structure: missing w:body');
  }

  let contentTypesXml =
    (await zip.file('[Content_Types].xml')?.async('string')) ??
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>';
  let relsXml =
    (await zip.file('word/_rels/document.xml.rels')?.async('string')) ??
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';

  const { blocks, trailingSectPr } = splitDocxBodyBlocks(bodyMatch[1]);

  const originalSections: string[][] = [];
  let bucket: string[] = [];
  for (const blk of blocks) {
    bucket.push(blk);
    const hasBreak = /<w:br\b[^>]*w:type="page"/.test(blk) || /<w:sectPr\b/.test(blk);
    if (hasBreak) {
      originalSections.push(bucket);
      bucket = [];
    }
  }
  if (bucket.length > 0 || originalSections.length === 0) {
    originalSections.push(bucket);
  }

  let nextRelNum = getNextRelNumber(relsXml);
  let nextDocPrId = 9001;
  let mediaCounter = 1;
  let addedMedia = false;

  const registerPngMedia = (bytes: Uint8Array): { rId: string; docPrId: number; name: string } => {
    const fileName = `sn_page_img_${mediaCounter++}.png`;
    zip.file(`word/media/${fileName}`, bytes);
    const rId = `rId${nextRelNum++}`;
    relsXml = appendRelationshipXml(
      relsXml,
      `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${fileName}"/>`
    );
    addedMedia = true;
    return { rId, docPrId: nextDocPrId++, name: fileName };
  };

  const PAGE_BREAK_BLK = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
  const pushPageBreakIfNeeded = () => {
    if (outputBlocks.length === 0) return;
    const last = outputBlocks[outputBlocks.length - 1];
    if (last === PAGE_BREAK_BLK) return;
    outputBlocks.push(PAGE_BREAK_BLK);
  };

  const outputBlocks: string[] = [];
  const emittedSections = new Set<number>();

  for (let idx = 0; idx < opts.pages.length; idx++) {
    const page = opts.pages[idx];
    const asset = opts.assetsByPageId.get(page.id);
    const isOriginalSectionPage =
      page.sourceSectionIndex !== undefined &&
      page.sourceSectionIndex >= 0 &&
      page.sourceSectionIndex < originalSections.length;

    if (isOriginalSectionPage) {
      const sIdx = page.sourceSectionIndex!;
      if (!emittedSections.has(sIdx)) {
        emittedSections.add(sIdx);
        outputBlocks.push(...originalSections[sIdx]);
      } else if (idx > 0) {
        pushPageBreakIfNeeded();
        outputBlocks.push(...originalSections[sIdx]);
      }
      if (asset?.textNotes.length) {
        for (const note of asset.textNotes) {
          outputBlocks.push(buildDocxParagraphXml(note.text, { bold: note.bold, colorHex: note.color }));
        }
      }
      if (asset?.overlayPngBytes) {
        const reg = registerPngMedia(asset.overlayPngBytes);
        outputBlocks.push(
          buildDocxInlineImageParagraphXml(reg.rId, reg.docPrId, reg.name, page.width, page.height)
        );
      }
    } else {
      pushPageBreakIfNeeded();
      if (asset?.textNotes.length) {
        for (const note of asset.textNotes) {
          outputBlocks.push(buildDocxParagraphXml(note.text, { bold: note.bold, colorHex: note.color }));
        }
      }
      if (asset?.fullPagePngBytes) {
        const reg = registerPngMedia(asset.fullPagePngBytes);
        outputBlocks.push(
          buildDocxInlineImageParagraphXml(reg.rId, reg.docPrId, reg.name, page.width, page.height)
        );
      } else if (!asset?.textNotes.length) {
        outputBlocks.push(buildDocxParagraphXml(''));
      }
      if (idx < opts.pages.length - 1) {
        pushPageBreakIfNeeded();
      }
    }
  }

  const allZipPaths: string[] = [];
  zip.forEach((p, e) => {
    if (!e.dir) allZipPaths.push(p);
  });
  contentTypesXml = ensureAllMediaContentTypes(contentTypesXml, allZipPaths);
  if (addedMedia) {
    contentTypesXml = ensureContentTypeDefault(contentTypesXml, 'png', 'image/png');
  }
  zip.file('[Content_Types].xml', contentTypesXml);
  zip.file('word/_rels/document.xml.rels', relsXml);

  const openTagMatch = bodyMatch[0].match(/^<w:body\b[^>]*>/);
  const openTag = openTagMatch ? openTagMatch[0] : '<w:body>';
  const nextBodyXml = `${openTag}${outputBlocks.join('')}${trailingSectPr}</w:body>`;
  const updatedDocXml = docXml.replace(/<w:body\b[^>]*>[\s\S]*?<\/w:body>/, () => nextBodyXml);
  zip.file('word/document.xml', updatedDocXml);
}

function buildPptxTextShapeXml(
  spId: number,
  name: string,
  xEmu: number,
  yEmu: number,
  cxEmu: number,
  cyEmu: number,
  note: PageTextNote
): string {
  const fontSizePt = Math.max(10, Math.round((note.fontSize ?? 16) * 0.75)) * 100;
  const cleanHex = note.color?.replace('#', '');
  const colorHex = cleanHex && /^[0-9A-Fa-f]{6}$/.test(cleanHex) ? cleanHex.toUpperCase() : '111827';
  const boldAttr = note.bold ? ' b="1"' : '';
  const paras = note.text
    .split(/\r?\n/)
    .map(
      (line) =>
        `<a:p><a:r><a:rPr lang="en-US" sz="${fontSizePt}"${boldAttr}><a:solidFill><a:srgbClr val="${colorHex}"/></a:solidFill></a:rPr><a:t>${escapeXml(line)}</a:t></a:r></a:p>`
    )
    .join('');

  return (
    `<p:sp>` +
    `<p:nvSpPr><p:cNvPr id="${spId}" name="${escapeXml(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${Math.max(0, xEmu)}" y="${Math.max(0, yEmu)}"/><a:ext cx="${Math.max(120000, cxEmu)}" cy="${Math.max(120000, cyEmu)}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>` +
    `<p:txBody><a:bodyPr wrap="square" rtlCol="0"/><a:lstStyle/>${paras}</p:txBody>` +
    `</p:sp>`
  );
}

function buildPptxPictureXml(
  picId: number,
  name: string,
  rId: string,
  xEmu: number,
  yEmu: number,
  cxEmu: number,
  cyEmu: number
): string {
  return (
    `<p:pic>` +
    `<p:nvPicPr><p:cNvPr id="${picId}" name="${escapeXml(name)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>` +
    `<p:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>` +
    `<p:spPr><a:xfrm><a:off x="${Math.max(0, xEmu)}" y="${Math.max(0, yEmu)}"/><a:ext cx="${Math.max(120000, cxEmu)}" cy="${Math.max(120000, cyEmu)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>` +
    `</p:pic>`
  );
}

export async function applyPptxEditsToArchive(
  zip: JSZip,
  opts: {
    pages: StudyPage[];
    assetsByPageId: Map<string, RenderedPageAsset>;
  }
): Promise<void> {
  const presFile = zip.file('ppt/presentation.xml');
  const presRelsFile = zip.file('ppt/_rels/presentation.xml.rels');
  if (!presFile || !presRelsFile) {
    throw new Error('Invalid PPTX package: missing presentation.xml');
  }

  let presXml = await presFile.async('string');
  let presRelsXml = await presRelsFile.async('string');
  let contentTypesXml =
    (await zip.file('[Content_Types].xml')?.async('string')) ??
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>';

  let slideCx = 9144000;
  let slideCy = 6858000;
  const sldSzMatch = presXml.match(/<p:sldSz[^>]*cx="(\d+)"[^>]*cy="(\d+)"/);
  if (sldSzMatch) {
    const cx = Number(sldSzMatch[1]);
    const cy = Number(sldSzMatch[2]);
    if (cx > 0 && cy > 0) {
      slideCx = cx;
      slideCy = cy;
    }
  }

  const presRelMap = new Map<string, string>();
  const relTagRe = /<Relationship\b[^>]*>/g;
  let relM: RegExpExecArray | null;
  while ((relM = relTagRe.exec(presRelsXml)) !== null) {
    const tag = relM[0];
    const idM = tag.match(/Id="([^"]+)"/);
    const tgtM = tag.match(/Target="([^"]+)"/);
    if (idM && tgtM) {
      const target = tgtM[1].startsWith('/') ? tgtM[1].slice(1) : `ppt/${tgtM[1].replace(/^\.\//, '')}`;
      presRelMap.set(idM[1], target);
    }
  }

  const origSlideEntries: { rId: string; path: string }[] = [];
  const sldIdTagRe = /<p:sldId\b[^>]*r:id="([^"]+)"[^>]*\/?>/g;
  let sldM: RegExpExecArray | null;
  while ((sldM = sldIdTagRe.exec(presXml)) !== null) {
    const rId = sldM[1];
    const path = presRelMap.get(rId);
    if (path && zip.file(path)) {
      origSlideEntries.push({ rId, path });
    }
  }

  let maxSlideNum = 0;
  zip.forEach((relPath) => {
    const m = relPath.match(/^ppt\/slides\/slide(\d+)\.xml$/);
    if (m) maxSlideNum = Math.max(maxSlideNum, Number(m[1]));
  });
  let nextPresRelNum = getNextRelNumber(presRelsXml);
  let maxSldId = 256;
  const idAttrRe = /<p:sldId\b[^>]*\bid="(\d+)"/g;
  let idM: RegExpExecArray | null;
  while ((idM = idAttrRe.exec(presXml)) !== null) {
    maxSldId = Math.max(maxSldId, Number(idM[1]));
  }
  let nextMediaNum = 1;
  zip.forEach((relPath) => {
    const m = relPath.match(/^ppt\/media\/sn_media_(\d+)\.png$/);
    if (m) nextMediaNum = Math.max(nextMediaNum, Number(m[1]) + 1);
  });

  let defaultLayoutTarget = '../slideLayouts/slideLayout1.xml';
  if (origSlideEntries.length > 0) {
    const firstSlideRelPath = origSlideEntries[0].path.replace(
      /ppt\/slides\/([^/]+)$/,
      'ppt/slides/_rels/$1.rels'
    );
    const firstRels = await zip.file(firstSlideRelPath)?.async('string');
    const layoutMatch = firstRels?.match(/Target="([^"]*slideLayout[^"]*\.xml)"/);
    if (layoutMatch) defaultLayoutTarget = layoutMatch[1];
  } else {
    const masterRels = await zip.file('ppt/slideMasters/_rels/slideMaster1.xml.rels')?.async('string');
    const layoutMatch = masterRels?.match(/Target="([^"]*slideLayout[^"]*\.xml)"/);
    if (layoutMatch) {
      defaultLayoutTarget = layoutMatch[1].startsWith('../')
        ? layoutMatch[1]
        : `../${layoutMatch[1].replace(/^\.\//, '')}`;
    }
  }

  const usedOriginalPaths = new Set<string>();
  const finalSldIdNodes: string[] = [];
  let addedMedia = false;

  const ensureSlideNamespaces = (slideXml: string): string => {
    let out = slideXml;
    if (!out.includes('xmlns:r=')) {
      out = out.replace(
        '<p:sld ',
        '<p:sld xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
      );
    }
    return out;
  };

  for (const page of opts.pages) {
    const asset = opts.assetsByPageId.get(page.id);
    const origIdx =
      page.sourceSlideNumber !== undefined
        ? page.sourceSlideNumber - 1
        : page.pdfPageNumber !== undefined
          ? page.pdfPageNumber - 1
          : -1;
    const origEntry =
      origIdx >= 0 && origIdx < origSlideEntries.length ? origSlideEntries[origIdx] : undefined;

    let targetSlidePath: string;
    let targetSlideRId: string;

    if (origEntry && !usedOriginalPaths.has(origEntry.path)) {
      usedOriginalPaths.add(origEntry.path);
      targetSlidePath = origEntry.path;
      targetSlideRId = origEntry.rId;
    } else if (origEntry) {
      const newNum = ++maxSlideNum;
      targetSlidePath = `ppt/slides/slide${newNum}.xml`;
      const origSlideXml = (await zip.file(origEntry.path)?.async('string')) ?? '';
      zip.file(targetSlidePath, origSlideXml);
      const origRelsPath = origEntry.path.replace(/ppt\/slides\/([^/]+)$/, 'ppt/slides/_rels/$1.rels');
      const newRelsPath = `ppt/slides/_rels/slide${newNum}.xml.rels`;
      const origRelsXml = await zip.file(origRelsPath)?.async('string');
      if (origRelsXml) {
        zip.file(newRelsPath, origRelsXml);
      } else {
        zip.file(
          newRelsPath,
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="${defaultLayoutTarget}"/></Relationships>`
        );
      }
      targetSlideRId = `rId${nextPresRelNum++}`;
      presRelsXml = appendRelationshipXml(
        presRelsXml,
        `<Relationship Id="${targetSlideRId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${newNum}.xml"/>`
      );
      contentTypesXml = ensureContentTypeOverride(
        contentTypesXml,
        `/ppt/slides/slide${newNum}.xml`,
        'application/vnd.openxmlformats-officedocument.presentationml.slide+xml'
      );
    } else {
      const newNum = ++maxSlideNum;
      targetSlidePath = `ppt/slides/slide${newNum}.xml`;
      const newRelsPath = `ppt/slides/_rels/slide${newNum}.xml.rels`;
      const blankSlideXml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
        `<p:cSld><p:spTree>` +
        `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
        `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>` +
        `</p:spTree></p:cSld>` +
        `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>` +
        `</p:sld>`;
      zip.file(targetSlidePath, blankSlideXml);
      zip.file(
        newRelsPath,
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="${defaultLayoutTarget}"/></Relationships>`
      );
      targetSlideRId = `rId${nextPresRelNum++}`;
      presRelsXml = appendRelationshipXml(
        presRelsXml,
        `<Relationship Id="${targetSlideRId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${newNum}.xml"/>`
      );
      contentTypesXml = ensureContentTypeOverride(
        contentTypesXml,
        `/ppt/slides/slide${newNum}.xml`,
        'application/vnd.openxmlformats-officedocument.presentationml.slide+xml'
      );
    }

    const imgBytes = origEntry ? asset?.overlayPngBytes : asset?.fullPagePngBytes;
    const textNotes = asset?.textNotes ?? [];
    if (imgBytes || textNotes.length > 0) {
      let slideXml = ensureSlideNamespaces((await zip.file(targetSlidePath)?.async('string')) ?? '');
      const relsPath = targetSlidePath.replace(/ppt\/slides\/([^/]+)$/, 'ppt/slides/_rels/$1.rels');
      let slideRelsXml =
        (await zip.file(relsPath)?.async('string')) ??
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="${defaultLayoutTarget}"/></Relationships>`;

      let shapeIdCounter = 500;
      const maxSpIdMatch = slideXml.match(/id="(\d+)"/g);
      if (maxSpIdMatch) {
        for (const m of maxSpIdMatch) {
          const val = Number(m.replace(/\D/g, ''));
          if (val >= shapeIdCounter) shapeIdCounter = val + 1;
        }
      }

      const injections: string[] = [];
      if (imgBytes) {
        const mediaName = `sn_media_${nextMediaNum++}.png`;
        zip.file(`ppt/media/${mediaName}`, imgBytes);
        const relId = `rId${getNextRelNumber(slideRelsXml)}`;
        slideRelsXml = appendRelationshipXml(
          slideRelsXml,
          `<Relationship Id="${relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${mediaName}"/>`
        );
        addedMedia = true;
        injections.push(
          buildPptxPictureXml(
            shapeIdCounter++,
            `StudyNestOverlay_${shapeIdCounter}`,
            relId,
            0,
            0,
            slideCx,
            slideCy
          )
        );
      }

      for (const note of textNotes) {
        const xEmu = Math.round((note.x / Math.max(1, page.width)) * slideCx);
        const yEmu = Math.round((note.y / Math.max(1, page.height)) * slideCy);
        const cxEmu = Math.round((note.w / Math.max(1, page.width)) * slideCx);
        const cyEmu = Math.round((note.h / Math.max(1, page.height)) * slideCy);
        injections.push(
          buildPptxTextShapeXml(
            shapeIdCounter++,
            `StudyNestNote_${shapeIdCounter}`,
            xEmu,
            yEmu,
            cxEmu,
            cyEmu,
            note
          )
        );
      }

      if (injections.length > 0) {
        slideXml = slideXml.replace('</p:spTree>', `${injections.join('')}</p:spTree>`);
        zip.file(targetSlidePath, slideXml);
        zip.file(relsPath, slideRelsXml);
      }
    }

    finalSldIdNodes.push(`<p:sldId id="${++maxSldId}" r:id="${targetSlideRId}"/>`);
  }

  const allPptxZipPaths: string[] = [];
  zip.forEach((p, e) => {
    if (!e.dir) allPptxZipPaths.push(p);
  });
  contentTypesXml = ensureAllMediaContentTypes(contentTypesXml, allPptxZipPaths);
  if (addedMedia) {
    contentTypesXml = ensureContentTypeDefault(contentTypesXml, 'png', 'image/png');
  }

  const newSldIdLst = `<p:sldIdLst>${finalSldIdNodes.join('')}</p:sldIdLst>`;
  if (/<p:sldIdLst\b[\s\S]*?<\/p:sldIdLst>/.test(presXml)) {
    presXml = presXml.replace(/<p:sldIdLst\b[\s\S]*?<\/p:sldIdLst>/, () => newSldIdLst);
  } else {
    presXml = presXml.replace('</p:presentation>', `${newSldIdLst}</p:presentation>`);
  }

  zip.file('ppt/presentation.xml', presXml);
  zip.file('ppt/_rels/presentation.xml.rels', presRelsXml);
  zip.file('[Content_Types].xml', contentTypesXml);
}
