import type {
  PageElement,
  PageSizeId,
  PaperColorId,
  PaperTemplateId,
  StudyPage,
} from '../types/models';

export type InsertPageKind =
  | 'blank'
  | 'lined'
  | 'grid'
  | 'dotted'
  | 'photo'
  | 'pdf'
  | 'duplicate';

export function buildInsertedPage(opts: {
  id: string;
  fileId: string;
  refPage?: Pick<StudyPage, 'width' | 'height' | 'paperColor' | 'sizeId'>;
  template: PaperTemplateId;
  paperColor?: PaperColorId;
  sizeId?: PageSizeId;
  width?: number;
  height?: number;
  elements?: PageElement[];
  pdfBlobId?: string;
  pdfPageNumber?: number;
  pdfTextContent?: string;
  now?: number;
}): StudyPage {
  const now = opts.now ?? Date.now();
  return {
    id: opts.id,
    fileId: opts.fileId,
    order: 0,
    width: opts.width ?? opts.refPage?.width ?? 816,
    height: opts.height ?? opts.refPage?.height ?? 1056,
    template: opts.template,
    paperColor: opts.paperColor ?? opts.refPage?.paperColor ?? 'white',
    sizeId: opts.sizeId ?? opts.refPage?.sizeId ?? 'letter',
    pdfBlobId: opts.pdfBlobId,
    pdfPageNumber: opts.pdfPageNumber,
    elements: opts.elements ?? [],
    pdfAnnotations: [],
    pdfTextContent: opts.pdfTextContent,
    updatedAt: now,
  };
}

export function insertPagesAt(
  pages: StudyPage[],
  insertIndex: number,
  inserted: StudyPage[],
  now = Date.now()
): StudyPage[] {
  const clampedIdx = Math.max(0, Math.min(pages.length, insertIndex));
  const merged = [
    ...pages.slice(0, clampedIdx),
    ...inserted.map((p) => ({ ...p, updatedAt: now })),
    ...pages.slice(clampedIdx),
  ];
  return merged.map((p, idx) => ({ ...p, order: idx }));
}

export function duplicatePageAt(
  pages: StudyPage[],
  sourceIndex: number,
  newPageId: string,
  idSuffix: string,
  now = Date.now()
): StudyPage[] {
  const src = pages[sourceIndex];
  if (!src) return pages;
  const clone: StudyPage = {
    ...src,
    id: newPageId,
    elements: src.elements.map((el) => ({
      ...el,
      id: `${el.id}-${idSuffix}`,
    })),
    pdfAnnotations: (src.pdfAnnotations ?? []).map((ann) => ({
      ...ann,
      id: `${ann.id}-${idSuffix}`,
    })),
    updatedAt: now,
  };
  return insertPagesAt(pages, sourceIndex + 1, [clone], now);
}

export function removePageAt(pages: StudyPage[], removeIndex: number): StudyPage[] {
  if (pages.length <= 1 || removeIndex < 0 || removeIndex >= pages.length) {
    return pages;
  }
  return pages.filter((_, idx) => idx !== removeIndex).map((p, idx) => ({ ...p, order: idx }));
}

export function movePageBetween(
  pages: StudyPage[],
  fromIndex: number,
  toIndex: number,
  now = Date.now()
): StudyPage[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    fromIndex >= pages.length ||
    toIndex < 0 ||
    toIndex >= pages.length
  ) {
    return pages;
  }
  const arr = [...pages];
  const [moved] = arr.splice(fromIndex, 1);
  arr.splice(toIndex, 0, { ...moved, updatedAt: now });
  return arr.map((p, idx) => ({ ...p, order: idx }));
}

export function parsePageRangeSelection(raw: string, maxPage: number): number[] {
  const total = Math.max(1, maxPage);
  const picked = new Set<number>();
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const rangeMatch = trimmed.match(/^(\d+)\s*-\s*(\d+)$/);
    if (rangeMatch) {
      const a = Math.max(1, Math.min(total, Number(rangeMatch[1])));
      const b = Math.max(1, Math.min(total, Number(rangeMatch[2])));
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      for (let i = lo; i <= hi; i++) picked.add(i);
    } else if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      if (n >= 1 && n <= total) picked.add(n);
    }
  }
  return Array.from(picked).sort((a, b) => a - b);
}
