import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Copy,
  FilePlus2,
  FileText,
  Grid3x3,
  ImagePlus,
  List,
  MoreHorizontal,
  ScanLine,
  Upload,
  X,
} from 'lucide-react';
import { PAGE_SIZES, PAPER_COLORS } from '../../lib/constants';
import { buildInsertedPage, parsePageRangeSelection } from '../../lib/pageOperations';
import { db, readOriginalImageFile, saveBlob } from '../../db/database';
import { useAppStore } from '../../store/useAppStore';
import type { PaperColorId, PaperTemplateId, StudyFile, StudyPage } from '../../types/models';
import { BottomSheet } from '../layout/PortalModal';
import { extractPdfPageText, loadPdfProxy } from './pdfEngine';

interface InsertPageSheetProps {
  open: boolean;
  fileId: string;
  insertAtIndex: number;
  pages: StudyPage[];
  onClose: () => void;
  onInsertPages: (insertAtIndex: number, inserted: StudyPage[]) => void;
  onDuplicatePageAt?: (idx: number) => void;
}

export const InsertPageSheet: React.FC<InsertPageSheetProps> = ({
  open,
  fileId,
  insertAtIndex,
  pages,
  onClose,
  onInsertPages,
  onDuplicatePageAt,
}) => {
  const allFiles = useAppStore((s) => s.files);
  const showToast = useAppStore((s) => s.showToast);

  const neighborPage =
    pages[Math.max(0, Math.min(pages.length - 1, insertAtIndex - 1))] ?? pages[0];

  const [paperColor, setPaperColor] = useState<PaperColorId>(
    neighborPage?.paperColor ?? 'white'
  );
  const [subMode, setSubMode] = useState<'menu' | 'pdfPicker'>('menu');
  const [selectedPdfBlobId, setSelectedPdfBlobId] = useState<string | null>(null);
  const [selectedPdfTitle, setSelectedPdfTitle] = useState<string>('');
  const [pdfPageCount, setPdfPageCount] = useState<number>(0);
  const [pdfRangeText, setPdfRangeText] = useState<string>('1');
  const [busy, setBusy] = useState(false);

  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const externalPdfInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setPaperColor(neighborPage?.paperColor ?? 'white');
      setSubMode('menu');
      setSelectedPdfBlobId(null);
      setPdfPageCount(0);
      setPdfRangeText('1');
      setBusy(false);
    }
  }, [open, neighborPage?.paperColor]);

  const libraryPdfs = useMemo(
    () =>
      allFiles.filter(
        (f) => !f.archived && f.pdfBlobId && (f.kind === 'pdf' || f.kind === 'scan')
      ),
    [allFiles]
  );

  const positionLabel =
    insertAtIndex === 0
      ? 'Before Page 1'
      : insertAtIndex >= pages.length
        ? `After Page ${pages.length}`
        : `Between Page ${insertAtIndex} and ${insertAtIndex + 1}`;

  const handleInsertPaper = (template: PaperTemplateId) => {
    const page = buildInsertedPage({
      id: `pg-${crypto.randomUUID().slice(0, 8)}`,
      fileId,
      refPage: neighborPage,
      template,
      paperColor,
      sizeId: neighborPage?.sizeId ?? 'letter',
    });
    onInsertPages(insertAtIndex, [page]);
    onClose();
  };

  const handlePhotoFilesSelected = async (fileList: FileList) => {
    setBusy(true);
    try {
      const refW = neighborPage?.width ?? PAGE_SIZES.letter.width;
      const refH = neighborPage?.height ?? PAGE_SIZES.letter.height;
      const inserted: StudyPage[] = [];

      for (const imgFile of Array.from(fileList)) {
        const { blob, width, height } = await readOriginalImageFile(imgFile);
        const blobId = `blob-img-${crypto.randomUUID().slice(0, 8)}`;
        await saveBlob(blobId, blob);

        const fitScale = Math.min(
          (refW - 64) / Math.max(1, width),
          (refH - 80) / Math.max(1, height)
        );
        const w = Math.max(80, Math.round(width * fitScale));
        const h = Math.max(80, Math.round(height * fitScale));

        inserted.push(
          buildInsertedPage({
            id: `pg-${crypto.randomUUID().slice(0, 8)}`,
            fileId,
            refPage: neighborPage,
            template: 'blank',
            paperColor: 'white',
            width: refW,
            height: refH,
            elements: [
              {
                id: `el-img-${crypto.randomUUID().slice(0, 8)}`,
                type: 'image',
                blobId,
                x: Math.round((refW - w) / 2),
                y: Math.round((refH - h) / 2),
                w,
                h,
                naturalW: width,
                naturalH: height,
                rotation: 0,
                crop: null,
                aspectLocked: true,
                flipX: false,
                flipY: false,
                opacity: 1,
                brightness: 100,
                contrast: 100,
                zIndex: 1,
                locked: true,
              },
            ],
          })
        );
      }

      if (inserted.length > 0) {
        onInsertPages(insertAtIndex, inserted);
        onClose();
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to insert photo page');
    } finally {
      setBusy(false);
    }
  };

  const loadSourcePdfMetadata = async (blobId: string, title: string) => {
    setBusy(true);
    try {
      const proxy = await loadPdfProxy(blobId);
      const count = proxy?.numPages ?? 0;
      if (!proxy || count === 0) {
        showToast('Could not read pages from that PDF');
        return;
      }
      setSelectedPdfBlobId(blobId);
      setSelectedPdfTitle(title);
      setPdfPageCount(count);
      setPdfRangeText(count === 1 ? '1' : `1-${Math.min(count, 3)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleLocalPdfUpload = async (pdfFile: File) => {
    setBusy(true);
    try {
      const buf = await pdfFile.arrayBuffer();
      const storedBlob = new Blob([buf], { type: 'application/pdf' });
      const blobId = `blob-pdf-${crypto.randomUUID().slice(0, 8)}`;
      await saveBlob(blobId, storedBlob);
      await loadSourcePdfMetadata(blobId, pdfFile.name.replace(/\.pdf$/i, ''));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to read PDF file');
      setBusy(false);
    }
  };

  const handleConfirmInsertPdfPages = async () => {
    if (!selectedPdfBlobId || pdfPageCount <= 0) return;
    const nums = parsePageRangeSelection(pdfRangeText, pdfPageCount);
    if (nums.length === 0) {
      showToast(`Enter page numbers between 1 and ${pdfPageCount}`);
      return;
    }

    setBusy(true);
    try {
      const proxy = await loadPdfProxy(selectedPdfBlobId);
      const inserted: StudyPage[] = [];
      for (const pageNum of nums) {
        let w = neighborPage?.width ?? 816;
        let h = neighborPage?.height ?? 1056;
        let text = '';
        if (proxy) {
          const p = await proxy.getPage(pageNum);
          const vp = p.getViewport({ scale: 1 });
          h = Math.max(420, Math.round((vp.height / Math.max(1, vp.width)) * w));
          try {
            const ext = await extractPdfPageText(selectedPdfBlobId, pageNum, w, h, 0);
            text = ext.fullText;
          } catch {
            // ignore non-text page
          }
        }
        inserted.push(
          buildInsertedPage({
            id: `pg-${crypto.randomUUID().slice(0, 8)}`,
            fileId,
            refPage: neighborPage,
            template: 'blank',
            paperColor: 'white',
            width: w,
            height: h,
            pdfBlobId: selectedPdfBlobId,
            pdfPageNumber: pageNum,
            pdfTextContent: text,
          })
        );
      }

      onInsertPages(insertAtIndex, inserted);
      onClose();
      showToast(`Inserted ${inserted.length} PDF ${inserted.length === 1 ? 'page' : 'pages'}`);
    } catch {
      showToast('Failed to insert PDF pages');
    } finally {
      setBusy(false);
    }
  };

  const duplicateSourceIdx = insertAtIndex > 0 ? insertAtIndex - 1 : 0;

  return (
    <>
      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            void handlePhotoFilesSelected(e.target.files);
            e.target.value = '';
          }
        }}
      />
      <input
        ref={externalPdfInputRef}
        type="file"
        accept=".pdf,application/pdf"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) {
            void handleLocalPdfUpload(f);
            e.target.value = '';
          }
        }}
      />

      <BottomSheet
        open={open}
        onClose={onClose}
        overlayId="insert-page-sheet"
        ariaLabel="Insert page"
        testId="insert-page-sheet"
        zIndexClass="z-[155]"
        maxWidthClass="sm:max-w-lg"
        header={
          <div className="h-14 px-4 border-b border-black/10 dark:border-white/[0.1] flex items-center justify-between">
            <button
              type="button"
              aria-label="Close insert page"
              onClick={subMode === 'pdfPicker' ? () => setSubMode('menu') : onClose}
              className="min-w-[44px] min-h-[44px] -ml-2 flex items-center justify-center sn-text-muted hover:opacity-80"
            >
              <X className="w-5 h-5" />
            </button>
            <div className="text-center min-w-0 px-2">
              <h2 className="text-[16px] font-semibold sn-text truncate">
                {subMode === 'pdfPicker' ? 'Insert from PDF' : 'Insert Page'}
              </h2>
              <p className="text-[11px] sn-text-muted truncate">{positionLabel}</p>
            </div>
            <div className="w-10" />
          </div>
        }
      >
        {subMode === 'menu' ? (
          <div className="p-4 space-y-4">
            {/* Paper tint strip */}
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider sn-text-subtle mb-2">
                Paper Colour
              </p>
              <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
                {PAPER_COLORS.map((pc) => {
                  const active = paperColor === pc.id;
                  return (
                    <button
                      key={pc.id}
                      type="button"
                      onClick={() => setPaperColor(pc.id)}
                      className={`shrink-0 h-9 px-3 rounded-full flex items-center gap-2 text-[12px] font-medium transition ${
                        active ? 'sn-glass-pill-active' : 'sn-glass sn-text'
                      }`}
                    >
                      <span
                        className="w-4 h-4 rounded-full border border-black/20"
                        style={{ backgroundColor: pc.bgHex }}
                      />
                      {pc.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Paper templates (Blank, Lined, Grid, Dotted) */}
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider sn-text-subtle mb-2">
                Add New Page
              </p>
              <div className="grid grid-cols-2 gap-2.5">
                {(
                  [
                    { id: 'blank', label: 'Blank page', desc: 'Clean unruled sheet', Icon: FileText },
                    { id: 'lined', label: 'Lined page', desc: 'Ruled horizontal lines', Icon: List },
                    { id: 'grid', label: 'Grid page', desc: 'Square graph grid', Icon: Grid3x3 },
                    { id: 'dotted', label: 'Dotted page', desc: 'Subtle dot matrix', Icon: MoreHorizontal },
                  ] as { id: PaperTemplateId; label: string; desc: string; Icon: React.FC<{ className?: string }> }[]
                ).map(({ id, label, desc, Icon }) => (
                    <button
                      key={id}
                      type="button"
                      data-testid={`insert-option-${id}`}
                      onClick={() => handleInsertPaper(id)}
                      className="min-h-[56px] px-3.5 rounded-[18px] sn-glass flex items-center gap-3 text-left hover:bg-black/5 dark:hover:bg-white/[0.08] active:scale-[0.98] transition"
                    >
                      <div className="w-9 h-9 rounded-xl bg-amber-500/15 flex items-center justify-center text-amber-600 dark:text-amber-400 shrink-0">
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-[14px] font-semibold sn-text truncate">
                          {label}
                        </p>
                        <p className="text-[11px] sn-text-muted truncate">
                          {desc}
                        </p>
                      </div>
                    </button>
                  ))}
              </div>
            </div>

            {/* From Photo / PDF / Duplicate */}
            <div className="space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider sn-text-subtle">
                From Files or Existing Page
              </p>

              <button
                type="button"
                disabled={busy}
                data-testid="insert-option-photo"
                onClick={() => photoInputRef.current?.click()}
                className="w-full min-h-[54px] px-3.5 rounded-[18px] sn-glass flex items-center gap-3.5 text-left hover:bg-black/5 dark:hover:bg-white/[0.08] active:scale-[0.99] transition"
              >
                <div className="w-10 h-10 rounded-xl bg-emerald-500/15 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                  <ImagePlus className="w-5 h-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-[14px] font-semibold sn-text">From Photo or Scan</p>
                  <p className="text-[12px] sn-text-muted">Full-resolution image placed onto a page</p>
                </div>
                <ScanLine className="w-4 h-4 sn-text-subtle" />
              </button>

              <button
                type="button"
                disabled={busy}
                data-testid="insert-option-pdf"
                onClick={() => setSubMode('pdfPicker')}
                className="w-full min-h-[54px] px-3.5 rounded-[18px] sn-glass flex items-center gap-3.5 text-left hover:bg-black/5 dark:hover:bg-white/[0.08] active:scale-[0.99] transition"
              >
                <div className="w-10 h-10 rounded-xl bg-sky-500/15 flex items-center justify-center text-sky-600 dark:text-sky-400">
                  <FilePlus2 className="w-5 h-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-[14px] font-semibold sn-text">From another PDF</p>
                  <p className="text-[12px] sn-text-muted">Pick pages from Library or upload a PDF</p>
                </div>
              </button>

              {onDuplicatePageAt && pages[duplicateSourceIdx] && (
                <button
                  type="button"
                  disabled={busy}
                  data-testid="insert-option-duplicate"
                  onClick={() => {
                    onDuplicatePageAt(duplicateSourceIdx);
                    onClose();
                  }}
                  className="w-full min-h-[54px] px-3.5 rounded-[18px] sn-glass flex items-center gap-3.5 text-left hover:bg-black/5 dark:hover:bg-white/[0.08] active:scale-[0.99] transition"
                >
                  <div className="w-10 h-10 rounded-xl bg-amber-500/15 flex items-center justify-center text-amber-600 dark:text-amber-400">
                    <Copy className="w-5 h-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-[14px] font-semibold sn-text">
                      Duplicate Page {duplicateSourceIdx + 1}
                    </p>
                    <p className="text-[12px] sn-text-muted">
                      Copies page content and annotations right here
                    </p>
                  </div>
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="p-4 space-y-4">
            <button
              type="button"
              disabled={busy}
              onClick={() => externalPdfInputRef.current?.click()}
              className="w-full min-h-[52px] px-4 rounded-[18px] sn-glass-pill-active flex items-center justify-center gap-2 text-[14px] font-semibold"
            >
              <Upload className="w-4 h-4" />
              {busy ? 'Reading PDF…' : 'Choose PDF from device'}
            </button>

            {libraryPdfs.length > 0 && (
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider sn-text-subtle mb-2">
                  Or pick a PDF in StudyNest Library
                </p>
                <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                  {libraryPdfs.map((pf: StudyFile) => {
                    const active = selectedPdfBlobId === pf.pdfBlobId;
                    return (
                      <button
                        key={pf.id}
                        type="button"
                        onClick={() =>
                          pf.pdfBlobId && void loadSourcePdfMetadata(pf.pdfBlobId, pf.title)
                        }
                        className={`w-full min-h-[46px] px-3.5 rounded-[14px] flex items-center gap-3 text-left transition ${
                          active ? 'sn-glass-pill-active' : 'sn-glass sn-text hover:bg-black/5 dark:hover:bg-white/[0.08]'
                        }`}
                      >
                        <BookOpen className="w-4 h-4 shrink-0 text-sky-500" />
                        <span className="text-[13px] font-medium truncate flex-1">{pf.title}</span>
                        <span className="text-[11px] sn-text-muted shrink-0">
                          {pf.pageIds.length}p
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {selectedPdfBlobId && pdfPageCount > 0 && (
              <div className="rounded-[18px] sn-glass p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[13px] font-semibold sn-text truncate">
                    {selectedPdfTitle}
                  </p>
                  <span className="text-[12px] sn-text-muted shrink-0">
                    {pdfPageCount} {pdfPageCount === 1 ? 'page' : 'pages'}
                  </span>
                </div>

                <div>
                  <label className="block text-[12px] font-medium sn-text-muted mb-1.5">
                    Pages to insert (e.g. 1, 2-4, 7)
                  </label>
                  <input
                    type="text"
                    value={pdfRangeText}
                    onChange={(e) => setPdfRangeText(e.target.value)}
                    placeholder={`1-${Math.min(pdfPageCount, 3)}`}
                    className="w-full h-11 rounded-[14px] sn-glass px-3.5 text-[14px] sn-text focus:outline-none"
                  />
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setPdfRangeText(`1-${pdfPageCount}`)}
                    className="h-9 px-3 rounded-xl sn-glass text-[12px] font-medium sn-text"
                  >
                    All ({pdfPageCount})
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleConfirmInsertPdfPages()}
                    className="flex-1 h-9 px-4 rounded-xl bg-amber-500 text-slate-950 font-semibold text-[13px] disabled:opacity-50"
                  >
                    {busy ? 'Inserting…' : 'Insert Selected Pages'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </BottomSheet>
    </>
  );
};

// Keep helper exported cleanly for callers verifying file existence
export async function checkBlobExists(blobId: string): Promise<boolean> {
  const row = await db.blobs.get(blobId);
  return Boolean(row);
}
