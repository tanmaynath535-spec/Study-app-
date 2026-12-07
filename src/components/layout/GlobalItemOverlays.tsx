import React, { useEffect, useMemo, useState } from 'react';
import { Copy, FolderInput, Pencil, RotateCcw, Trash2, X } from 'lucide-react';
import { getProjectColor } from '../../lib/constants';
import { formatDeleteConfirmMessage } from '../../lib/gestures';
import { useAppStore } from '../../store/useAppStore';
import { SubjectIcon } from '../subjects/SubjectIcon';
import { BottomSheet, CenterDialog } from './PortalModal';

export const GlobalItemOverlays: React.FC = () => {
  const projects = useAppStore((s) => s.projects);
  const files = useAppStore((s) => s.files);

  const itemMenuTarget = useAppStore((s) => s.itemMenuTarget);
  const confirmDeleteTarget = useAppStore((s) => s.confirmDeleteTarget);
  const renameTarget = useAppStore((s) => s.renameTarget);
  const moveTargetFileId = useAppStore((s) => s.moveTargetFileId);

  const openItemMenu = useAppStore((s) => s.openItemMenu);
  const openConfirmDelete = useAppStore((s) => s.openConfirmDelete);
  const openRenameDialog = useAppStore((s) => s.openRenameDialog);
  const openMoveFileSheet = useAppStore((s) => s.openMoveFileSheet);

  const renameProject = useAppStore((s) => s.renameProject);
  const duplicateProject = useAppStore((s) => s.duplicateProject);
  const deleteProjectWithUndo = useAppStore((s) => s.deleteProjectWithUndo);
  const renameFile = useAppStore((s) => s.renameFile);
  const duplicateFile = useAppStore((s) => s.duplicateFile);
  const deleteFileWithUndo = useAppStore((s) => s.deleteFileWithUndo);
  const toggleArchiveFile = useAppStore((s) => s.toggleArchiveFile);
  const moveFile = useAppStore((s) => s.moveFile);

  const [renameDraft, setRenameDraft] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (renameTarget) {
      setRenameDraft(renameTarget.initialName ?? '');
    }
  }, [renameTarget]);

  const activeProject = useMemo(
    () =>
      itemMenuTarget?.kind === 'project'
        ? projects.find((p) => p.id === itemMenuTarget.id) ?? null
        : null,
    [itemMenuTarget, projects]
  );

  const activeFile = useMemo(
    () =>
      itemMenuTarget?.kind === 'file'
        ? files.find((f) => f.id === itemMenuTarget.id) ?? null
        : null,
    [itemMenuTarget, files]
  );

  const menuTitle = activeProject ? activeProject.name : activeFile ? activeFile.title : '';
  const menuSubtitle = activeProject
    ? 'Project'
    : activeFile
      ? activeFile.kind === 'pdf'
        ? 'PDF Document'
        : activeFile.kind === 'photo'
          ? 'Photo'
          : activeFile.kind === 'scan'
            ? 'Scanned PDF'
            : 'Notebook'
      : '';

  const menuOpen = Boolean(itemMenuTarget && (activeProject || activeFile));

  return (
    <>
      {/* Long-Press / More Context Menu Sheet */}
      <BottomSheet
        open={menuOpen}
        onClose={() => openItemMenu(null)}
        overlayId="item-context-menu"
        ariaLabel={menuTitle ? `Actions for ${menuTitle}` : 'Item actions'}
        testId="item-context-menu"
        zIndexClass="z-[145]"
      >
        {itemMenuTarget && (activeProject || activeFile) && (
          <div className="px-4 pt-2 space-y-1.5">
            <div className="flex items-center justify-between gap-3 px-2 pb-2 border-b border-black/10 dark:border-white/[0.1]">
              <div className="flex items-center gap-2.5 min-w-0">
                {activeProject && (
                  <SubjectIcon icon={activeProject.icon} color={activeProject.color} size="sm" />
                )}
                {activeFile && (
                  <span
                    className="w-2.5 h-8 rounded-full shrink-0"
                    style={{
                      backgroundColor: getProjectColor(
                        projects.find((p) => p.id === activeFile.projectId)?.color
                      ).hex,
                    }}
                  />
                )}
                <div className="min-w-0">
                  <p className="text-[15px] font-bold sn-text truncate">{menuTitle}</p>
                  <p className="text-[11px] sn-text-subtle">{menuSubtitle}</p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close menu"
                onClick={() => openItemMenu(null)}
                className="w-8 h-8 rounded-full sn-glass flex items-center justify-center sn-text-muted shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                const target = itemMenuTarget;
                const initialName = menuTitle;
                openItemMenu(null);
                openRenameDialog({ kind: target.kind, id: target.id, initialName });
              }}
              className="w-full min-h-[48px] px-3 rounded-xl flex items-center gap-3 text-[15px] font-medium sn-text hover:bg-black/5 dark:hover:bg-white/[0.08] active:scale-[0.99] transition"
            >
              <Pencil className="w-4 h-4 sn-text-muted" />
              Rename
            </button>

            <button
              type="button"
              onClick={async () => {
                const target = itemMenuTarget;
                openItemMenu(null);
                if (target.kind === 'project') {
                  await duplicateProject(target.id);
                } else {
                  await duplicateFile(target.id);
                }
              }}
              className="w-full min-h-[48px] px-3 rounded-xl flex items-center gap-3 text-[15px] font-medium sn-text hover:bg-black/5 dark:hover:bg-white/[0.08] active:scale-[0.99] transition"
            >
              <Copy className="w-4 h-4 sn-text-muted" />
              Duplicate
            </button>

            {activeFile && (
              <button
                type="button"
                onClick={() => {
                  const fid = activeFile.id;
                  openItemMenu(null);
                  openMoveFileSheet(fid);
                }}
                className="w-full min-h-[48px] px-3 rounded-xl flex items-center gap-3 text-[15px] font-medium sn-text hover:bg-black/5 dark:hover:bg-white/[0.08] active:scale-[0.99] transition"
              >
                <FolderInput className="w-4 h-4 sn-text-muted" />
                Move to another project
              </button>
            )}

            {activeFile && activeFile.archived && (
              <button
                type="button"
                onClick={async () => {
                  const fid = activeFile.id;
                  openItemMenu(null);
                  await toggleArchiveFile(fid);
                }}
                className="w-full min-h-[48px] px-3 rounded-xl flex items-center gap-3 text-[15px] font-medium sn-text hover:bg-black/5 dark:hover:bg-white/[0.08] active:scale-[0.99] transition"
              >
                <RotateCcw className="w-4 h-4 sn-text-muted" />
                Restore file
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                const target = itemMenuTarget;
                const name = menuTitle;
                openItemMenu(null);
                openConfirmDelete({ kind: target.kind, id: target.id, name });
              }}
              className="w-full min-h-[48px] px-3 rounded-xl flex items-center gap-3 text-[15px] font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 active:scale-[0.99] transition"
            >
              <Trash2 className="w-4 h-4" />
              Delete
            </button>

            <div className="pt-1">
              <button
                type="button"
                onClick={() => openItemMenu(null)}
                className="w-full h-11 rounded-full sn-glass text-[14px] font-semibold sn-text"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </BottomSheet>

      {/* Delete Confirmation Modal */}
      <CenterDialog
        open={Boolean(confirmDeleteTarget)}
        onClose={() => {
          if (!busy) openConfirmDelete(null);
        }}
        overlayId="confirm-delete-dialog"
        ariaLabel="Confirm delete"
        testId="confirm-delete-dialog"
        zIndexClass="z-[165]"
      >
        {confirmDeleteTarget && (
          <div className="p-5 space-y-4">
            <div className="space-y-1.5">
              <h3 className="text-[17px] font-bold sn-text">
                Delete {confirmDeleteTarget.name}?
              </h3>
              <p className="text-[13px] sn-text-muted leading-relaxed">
                {formatDeleteConfirmMessage(confirmDeleteTarget.name)}
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => openConfirmDelete(null)}
                className="h-11 rounded-full sn-glass text-[14px] font-semibold sn-text"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="confirm-delete-btn"
                disabled={busy}
                onClick={async () => {
                  const target = confirmDeleteTarget;
                  setBusy(true);
                  try {
                    openConfirmDelete(null);
                    if (target.kind === 'project') {
                      await deleteProjectWithUndo(target.id);
                    } else {
                      await deleteFileWithUndo(target.id);
                    }
                  } finally {
                    setBusy(false);
                  }
                }}
                className="h-11 rounded-full bg-rose-600 hover:bg-rose-500 text-white text-[14px] font-semibold shadow-lg active:scale-95 transition"
              >
                Delete
              </button>
            </div>
          </div>
        )}
      </CenterDialog>

      {/* Rename Modal */}
      <CenterDialog
        open={Boolean(renameTarget)}
        onClose={() => openRenameDialog(null)}
        overlayId="rename-item-dialog"
        ariaLabel={renameTarget?.kind === 'project' ? 'Rename project' : 'Rename file'}
        testId="rename-item-dialog"
        zIndexClass="z-[160]"
      >
        {renameTarget && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!renameDraft.trim()) return;
              if (renameTarget.kind === 'project') {
                await renameProject(renameTarget.id, renameDraft);
              } else {
                await renameFile(renameTarget.id, renameDraft);
              }
              openRenameDialog(null);
            }}
            className="p-5 space-y-3.5"
          >
            <h3 className="text-[16px] font-bold sn-text">
              {renameTarget.kind === 'project' ? 'Rename project' : 'Rename file'}
            </h3>
            <input
              type="text"
              value={renameDraft ?? ''}
              autoFocus
              onChange={(e) => setRenameDraft(e.target.value)}
              className="w-full h-11 rounded-[14px] sn-glass px-3.5 text-[14px] sn-text focus:outline-none focus:ring-2 focus:ring-amber-500/50"
            />
            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => openRenameDialog(null)}
                className="h-11 rounded-full sn-glass text-[13px] font-semibold sn-text"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="h-11 rounded-full sn-glass-pill-active text-[13px] font-semibold"
              >
                Save
              </button>
            </div>
          </form>
        )}
      </CenterDialog>

      {/* Move File Sheet */}
      <BottomSheet
        open={Boolean(moveTargetFileId)}
        onClose={() => openMoveFileSheet(null)}
        overlayId="move-file-sheet"
        ariaLabel="Move to project"
        testId="move-file-sheet"
        zIndexClass="z-[150]"
        header={
          <div className="h-12 px-5 flex items-center justify-between border-b border-black/10 dark:border-white/[0.1]">
            <p className="text-[15px] font-bold sn-text">Move to project</p>
            <button
              type="button"
              aria-label="Close move sheet"
              onClick={() => openMoveFileSheet(null)}
              className="w-8 h-8 rounded-full sn-glass flex items-center justify-center sn-text-muted"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        }
      >
        {moveTargetFileId && (
          <div className="px-4 py-3 space-y-1.5">
            <button
              type="button"
              onClick={async () => {
                await moveFile(moveTargetFileId, null, null);
                openMoveFileSheet(null);
              }}
              className="w-full min-h-[46px] px-3 rounded-xl text-left text-[14px] sn-text-muted hover:bg-black/5 dark:hover:bg-white/[0.08]"
            >
              No subject
            </button>
            {projects
              .filter((p) => !p.archived)
              .map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={async () => {
                    await moveFile(moveTargetFileId, p.id, null);
                    openMoveFileSheet(null);
                  }}
                  className="w-full min-h-[48px] px-3 rounded-xl flex items-center gap-3 text-left text-[15px] sn-text hover:bg-black/5 dark:hover:bg-white/[0.08]"
                >
                  <SubjectIcon icon={p.icon} color={p.color} size="sm" />
                  <span>{p.name}</span>
                </button>
              ))}
          </div>
        )}
      </BottomSheet>
    </>
  );
};
