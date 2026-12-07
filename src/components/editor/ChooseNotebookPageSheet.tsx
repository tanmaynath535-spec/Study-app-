import React, { useEffect, useMemo, useState } from 'react';
import { BookOpen, FilePlus2, Plus, X } from 'lucide-react';
import { db } from '../../db/database';
import { getProjectColor } from '../../lib/constants';
import { useAppStore, type EditorClipboardItem } from '../../store/useAppStore';
import type { StudyPage } from '../../types/models';
import { BottomSheet } from '../layout/PortalModal';

interface ChooseNotebookPageSheetProps {
  open: boolean;
  item: EditorClipboardItem | null;
  onClose: () => void;
  onSelectTarget: (targetFileId: string, targetPageIdOrNew: string) => Promise<void>;
}

export const ChooseNotebookPageSheet: React.FC<ChooseNotebookPageSheetProps> = ({
  open,
  item,
  onClose,
  onSelectTarget,
}) => {
  const files = useAppStore((s) => s.files);
  const projects = useAppStore((s) => s.projects);
  const createNotebook = useAppStore((s) => s.createNotebook);

  const notebooks = useMemo(
    () => files.filter((f) => f.kind === 'notebook' && !f.archived),
    [files]
  );

  const [pagesByFile, setPagesByFile] = useState<Record<string, StudyPage[]>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [quickTitle, setQuickTitle] = useState('');
  const [showQuickCreate, setShowQuickCreate] = useState(false);
  const [previewImgUrl, setPreviewImgUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !item || item.kind !== 'image') {
      setPreviewImgUrl(null);
      return;
    }
    const url = URL.createObjectURL(item.blob);
    setPreviewImgUrl(url);
    return () => {
      window.setTimeout(() => URL.revokeObjectURL(url), 250);
    };
  }, [open, item]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    (async () => {
      const map: Record<string, StudyPage[]> = {};
      for (const nb of notebooks) {
        const pg = await db.pages.where('fileId').equals(nb.id).toArray();
        pg.sort((a, b) => a.order - b.order);
        map[nb.id] = pg;
      }
      if (active) setPagesByFile(map);
    })();
    return () => {
      active = false;
    };
  }, [open, notebooks]);

  const handlePick = async (fileId: string, pageIdOrNew: string) => {
    const key = `${fileId}:${pageIdOrNew}`;
    setBusyKey(key);
    try {
      await onSelectTarget(fileId, pageIdOrNew);
      onClose();
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateQuickNotebook = async () => {
    const title = quickTitle.trim() || 'Study Notes';
    setBusyKey('create-nb');
    try {
      const nb = await createNotebook({
        title,
        projectId: projects[0]?.id ?? null,
        template: 'lined',
        paperColor: 'white',
        sizeId: 'letter',
        openAfterCreate: false,
      });
      setQuickTitle('');
      setShowQuickCreate(false);
      await onSelectTarget(nb.id, nb.pageIds[0] ?? 'new');
      onClose();
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <BottomSheet
      open={Boolean(open && item)}
      onClose={onClose}
      overlayId="choose-notebook-page-sheet"
      ariaLabel="Choose notebook page"
      testId="choose-notebook-sheet"
      zIndexClass="z-[150]"
      maxWidthClass="sm:max-w-lg"
      header={
        <div className="h-14 px-4 border-b border-black/10 dark:border-white/[0.1] flex items-center justify-between">
          <button
            type="button"
            aria-label="Cancel"
            onClick={onClose}
            className="min-w-[44px] min-h-[44px] -ml-2 flex items-center justify-center sn-text-muted hover:opacity-80"
          >
            <X className="w-5 h-5" />
          </button>
          <h2 className="text-[16px] font-semibold sn-text">
            Choose notebook page
          </h2>
          <button
            type="button"
            onClick={() => setShowQuickCreate((v) => !v)}
            className="min-h-[44px] px-2.5 rounded-full flex items-center gap-1 text-[13px] font-bold text-amber-600 dark:text-amber-400"
          >
            <Plus className="w-4 h-4" />
            Notebook
          </button>
        </div>
      }
    >
      {item && (
        <>
          {/* Snippet Preview */}
          <div className="px-4 py-3 border-b border-black/10 dark:border-white/[0.08] flex items-center gap-3">
            {item.kind === 'image' && previewImgUrl ? (
              <img
                src={previewImgUrl}
                alt="Selected area"
                className="w-12 h-12 rounded-xl object-cover border border-black/15 dark:border-white/20 bg-white shrink-0"
              />
            ) : (
              <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-600 dark:text-amber-400 text-xs font-bold shrink-0">
                Aa
              </div>
            )}
            <div className="min-w-0 flex-1">
              <p className="text-[12px] sn-text line-clamp-2">
                {item.kind === 'text' ? item.text : `Image selection (${item.width}×${item.height})`}
              </p>
            </div>
          </div>

          {showQuickCreate && (
            <div className="px-4 py-3 border-b border-black/10 dark:border-white/[0.08] flex items-center gap-2">
              <input
                type="text"
                value={quickTitle ?? ''}
                onChange={(e) => setQuickTitle(e.target.value)}
                placeholder="New notebook name…"
                className="flex-1 h-10 px-3 rounded-xl sn-glass text-[13px] sn-text focus:outline-none focus:ring-2 focus:ring-amber-500/50"
              />
              <button
                type="button"
                disabled={busyKey === 'create-nb'}
                onClick={() => void handleCreateQuickNotebook()}
                className="h-10 px-3.5 rounded-full sn-glass-pill-active text-[13px] font-semibold shrink-0"
              >
                Create &amp; Paste
              </button>
            </div>
          )}

          <div className="p-4 space-y-3">
            {notebooks.length === 0 ? (
              <div className="rounded-[18px] sn-glass p-6 text-center space-y-3">
                <BookOpen className="w-8 h-8 text-amber-500 mx-auto" />
                <p className="text-[14px] font-semibold sn-text">No notebooks yet</p>
                <p className="text-[12px] sn-text-muted">
                  Create a notebook to paste this item into a page.
                </p>
                <button
                  type="button"
                  onClick={() => void handleCreateQuickNotebook()}
                  className="h-10 px-4 rounded-full sn-glass-pill-active text-[13px] font-semibold inline-flex items-center gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  Create Notebook &amp; Paste
                </button>
              </div>
            ) : (
              notebooks.map((nb) => {
                const subj = projects.find((p) => p.id === nb.projectId);
                const subjColor = getProjectColor(subj?.color);
                const nbPages = pagesByFile[nb.id] ?? [];
                return (
                  <div
                    key={nb.id}
                    className="rounded-[18px] sn-glass p-3.5 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0 flex items-center gap-2.5">
                        <div
                          className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0"
                          style={{ backgroundColor: subjColor.tileBg, color: subjColor.hex }}
                        >
                          <BookOpen className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <p className="text-[14px] font-semibold sn-text truncate">
                            {nb.title}
                          </p>
                          <p className="text-[11px] sn-text-subtle truncate">
                            {subj?.name ?? 'No subject'} · {nbPages.length || nb.pageIds.length} page
                            {(nbPages.length || nb.pageIds.length) === 1 ? '' : 's'}
                          </p>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={Boolean(busyKey)}
                        onClick={() => void handlePick(nb.id, 'new')}
                        className="h-8 px-3 rounded-full sn-glass-pill-active text-[12px] font-semibold flex items-center gap-1 shrink-0"
                      >
                        <FilePlus2 className="w-3.5 h-3.5" />
                        New page
                      </button>
                    </div>

                    <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pt-0.5">
                      {nbPages.map((pg, idx) => (
                        <button
                          key={pg.id}
                          type="button"
                          disabled={Boolean(busyKey)}
                          onClick={() => void handlePick(nb.id, pg.id)}
                          className="shrink-0 h-9 px-3.5 rounded-full sn-glass text-[12px] font-medium sn-text flex items-center gap-1.5 transition active:scale-95"
                        >
                          <span>Page {idx + 1}</span>
                          {pg.elements.length > 0 && (
                            <span className="text-[10px] sn-text-subtle">({pg.elements.length})</span>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </>
      )}
    </BottomSheet>
  );
};
