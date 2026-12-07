import React, { useRef } from 'react';
import { BookOpen, FileUp, FolderPlus, ImagePlus, ScanLine } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { BottomSheet } from './PortalModal';

export const GlobalAddSheet: React.FC = () => {
  const show = useAppStore((s) => s.showGlobalAddSheet);
  const openProjectId = useAppStore((s) => s.openProjectId);
  const setGlobalAddSheet = useAppStore((s) => s.setGlobalAddSheet);
  const openCreateProjectSheet = useAppStore((s) => s.openCreateProjectSheet);
  const openCreateNotebookSheet = useAppStore((s) => s.openCreateNotebookSheet);
  const importDocumentFiles = useAppStore((s) => s.importDocumentFiles);
  const importPhotoFiles = useAppStore((s) => s.importPhotoFiles);
  const openScanModal = useAppStore((s) => s.openScanModal);

  const pdfInputRef = useRef<HTMLInputElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);

  return (
    <>
      <input
        ref={pdfInputRef}
        type="file"
        accept=".pdf,.txt,.md,.docx,.pptx,.xlsx,.doc,.ppt,application/pdf"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            setGlobalAddSheet(false);
            void importDocumentFiles(e.target.files, openProjectId, null);
            e.target.value = '';
          }
        }}
      />
      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            setGlobalAddSheet(false);
            void importPhotoFiles(e.target.files, openProjectId, null);
            e.target.value = '';
          }
        }}
      />

      <BottomSheet
        open={show}
        onClose={() => setGlobalAddSheet(false)}
        overlayId="global-add-sheet"
        ariaLabel="Create or Import"
        testId="global-add-sheet"
        maxWidthClass="sm:max-w-md"
      >
        <div className="px-4 pt-2 pb-1">
          <p className="px-2 pb-3 text-[12px] font-semibold uppercase tracking-wider sn-text-subtle">
            Create or Import
          </p>

          <div className="space-y-1.5">
            <button
              type="button"
              onClick={() => openCreateProjectSheet(null)}
              className="w-full min-h-[54px] px-3.5 rounded-[16px] flex items-center gap-3.5 text-left hover:bg-black/5 dark:hover:bg-white/[0.08] active:scale-[0.99] transition"
            >
              <div className="w-10 h-10 rounded-2xl bg-amber-500/15 flex items-center justify-center text-amber-600 dark:text-amber-400">
                <FolderPlus className="w-5 h-5" />
              </div>
              <div>
                <p className="text-[15px] font-semibold sn-text">New Project</p>
                <p className="text-[12px] sn-text-muted">Create a subject folder with colour &amp; icon</p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => openCreateNotebookSheet(openProjectId)}
              className="w-full min-h-[54px] px-3.5 rounded-[16px] flex items-center gap-3.5 text-left hover:bg-black/5 dark:hover:bg-white/[0.08] active:scale-[0.99] transition"
            >
              <div className="w-10 h-10 rounded-2xl bg-orange-500/15 flex items-center justify-center text-orange-600 dark:text-orange-400">
                <BookOpen className="w-5 h-5" />
              </div>
              <div>
                <p className="text-[15px] font-semibold sn-text">New Notebook</p>
                <p className="text-[12px] sn-text-muted">Blank, lined, grid, dotted or Cornell paper</p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => pdfInputRef.current?.click()}
              className="w-full min-h-[54px] px-3.5 rounded-[16px] flex items-center gap-3.5 text-left hover:bg-black/5 dark:hover:bg-white/[0.08] active:scale-[0.99] transition"
            >
              <div className="w-10 h-10 rounded-2xl bg-sky-500/15 flex items-center justify-center text-sky-600 dark:text-sky-400">
                <FileUp className="w-5 h-5" />
              </div>
              <div>
                <p className="text-[15px] font-semibold sn-text">Import PDF</p>
                <p className="text-[12px] sn-text-muted">PDF, DOCX, PPTX or TXT converted on-device</p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => photoInputRef.current?.click()}
              className="w-full min-h-[54px] px-3.5 rounded-[16px] flex items-center gap-3.5 text-left hover:bg-black/5 dark:hover:bg-white/[0.08] active:scale-[0.99] transition"
            >
              <div className="w-10 h-10 rounded-2xl bg-emerald-500/15 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                <ImagePlus className="w-5 h-5" />
              </div>
              <div>
                <p className="text-[15px] font-semibold sn-text">Photos</p>
                <p className="text-[12px] sn-text-muted">Turn lecture slides or diagrams into pages</p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => openScanModal(openProjectId)}
              className="w-full min-h-[54px] px-3.5 rounded-[16px] flex items-center gap-3.5 text-left hover:bg-black/5 dark:hover:bg-white/[0.08] active:scale-[0.99] transition"
            >
              <div className="w-10 h-10 rounded-2xl bg-rose-500/15 flex items-center justify-center text-rose-600 dark:text-rose-400">
                <ScanLine className="w-5 h-5" />
              </div>
              <div>
                <p className="text-[15px] font-semibold sn-text">Scan</p>
                <p className="text-[12px] sn-text-muted">Capture pages, crop edges &amp; save as PDF</p>
              </div>
            </button>
          </div>
        </div>
      </BottomSheet>
    </>
  );
};
