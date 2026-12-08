import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Bookmark,
  Copy,
  FileOutput,
  GripVertical,
  MoreHorizontal,
  Plus,
  RotateCw,
  ScanText,
  Trash2,
  X,
} from 'lucide-react';
import { loadBlob } from '../../db/database';
import { useLongPress } from '../../hooks/useLongPress';
import { getPaperColor } from '../../lib/constants';
import type { StudyPage } from '../../types/models';
import { BottomSheet } from '../layout/PortalModal';
import { getOrCreatePdfPageThumbnailBlob } from './pdfEngine';

interface PageManagerSheetProps {
  open: boolean;
  pages: StudyPage[];
  currentPageIndex: number;
  onClose: () => void;
  onJumpToPage: (idx: number) => void;
  onToggleBookmark?: (idx: number) => void;
  onRequestInsertAt: (insertAtIndex: number) => void;
  onDuplicatePage: (idx: number) => void;
  onRotatePage: (idx: number) => void;
  onExtractPage: (idx: number) => Promise<void>;
  onDeletePage: (idx: number) => void;
  onMovePage: (fromIdx: number, toIdx: number) => void;
  onRunOcrPage: (page: StudyPage) => Promise<void>;
}

interface PageRowProps {
  sheetOpen: boolean;
  pg: StudyPage;
  idx: number;
  total: number;
  isCurrent: boolean;
  isDragOver: boolean;
  ocrBusy: boolean;
  onJump: () => void;
  onToggleBookmark?: () => void;
  onOpenMenu: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDragStart: (e: React.DragEvent) => void;
  onDragOver: (e: React.DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (e: React.DragEvent) => void;
}

const PageThumbnailRow: React.FC<PageRowProps> = ({
  sheetOpen,
  pg,
  idx,
  total,
  isCurrent,
  isDragOver,
  ocrBusy,
  onJump,
  onToggleBookmark,
  onOpenMenu,
  onMoveUp,
  onMoveDown,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
}) => {
  const paper = getPaperColor(pg.paperColor);
  const lp = useLongPress({
    onLongPress: onOpenMenu,
  });

  const rowRef = useRef<HTMLDivElement | null>(null);
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);
  const [nearView, setNearView] = useState(idx < 6);
  const firstImgBlobId = pg.elements.find((e) => e.type === 'image')?.blobId;

  useEffect(() => {
    if (!sheetOpen) {
      setThumbUrl(null);
      setNearView(idx < 6);
      return;
    }
    const el = rowRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setNearView(true);
      return;
    }
    const obs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setNearView(true);
            obs.disconnect();
            break;
          }
        }
      },
      { rootMargin: '160px 0px' }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [sheetOpen, idx]);

  useEffect(() => {
    if (!sheetOpen || !nearView) {
      return;
    }
    let active = true;
    let objUrl: string | null = null;
    const ac = new AbortController();

    (async () => {
      try {
        let blob: Blob | null = null;
        if (pg.pdfBlobId && pg.pdfPageNumber) {
          blob = await getOrCreatePdfPageThumbnailBlob(
            pg.id,
            pg.pdfBlobId,
            pg.pdfPageNumber,
            pg.rotationDeg ?? 0,
            150,
            ac.signal
          );
        } else if (firstImgBlobId) {
          blob = (await loadBlob(firstImgBlobId)) ?? null;
        }
        if (blob && active && !ac.signal.aborted) {
          objUrl = URL.createObjectURL(blob);
          setThumbUrl(objUrl);
        }
      } catch {
        // fallback cleanly to paper preview badge
      }
    })();

    return () => {
      active = false;
      ac.abort();
      if (objUrl) URL.revokeObjectURL(objUrl);
    };
  }, [sheetOpen, nearView, pg.id, pg.pdfBlobId, pg.pdfPageNumber, pg.rotationDeg, firstImgBlobId]);

  const subtitle = pg.pdfPageNumber
    ? `PDF Page #${pg.pdfPageNumber}`
    : `${pg.template.charAt(0).toUpperCase() + pg.template.slice(1)} paper`;

  return (
    <div
      ref={rowRef}
      draggable
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      data-testid={`page-manager-card-${idx}`}
      className={`rounded-[18px] sn-glass p-2 flex items-center gap-3 transition select-none ${
        isCurrent ? 'ring-2 ring-amber-500' : ''
      } ${isDragOver ? 'ring-2 ring-sky-400 scale-[1.01]' : ''}`}
    >
      <div className="sn-text-subtle cursor-grab active:cursor-grabbing pl-0.5 hidden sm:flex">
        <GripVertical className="w-4 h-4" />
      </div>

      <button
        type="button"
        {...lp.longPressProps}
        onClick={() => {
          if (lp.consumeLongPress()) return;
          onJump();
        }}
        className="flex items-center gap-3 flex-1 min-w-0 text-left"
      >
        <div
          style={{ backgroundColor: paper.bgHex }}
          className="w-14 h-[74px] shrink-0 rounded-xl border border-black/15 flex flex-col items-center justify-center text-[10px] font-bold text-slate-700 relative overflow-hidden"
        >
          {thumbUrl && (
            <img
              src={thumbUrl}
              alt=""
              loading="lazy"
              className="absolute inset-0 w-full h-full object-cover"
            />
          )}
          <span className="relative z-10 px-2 py-0.5 rounded-full bg-black/75 text-white text-[10px] tabular-nums">
            {idx + 1}
          </span>
          {pg.rotationDeg ? (
            <span className="relative z-10 mt-1 px-1 rounded bg-black/65 text-[9px] text-white">
              {pg.rotationDeg}°
            </span>
          ) : null}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="text-[14px] font-semibold sn-text truncate">Page {idx + 1}</p>
            {isCurrent && (
              <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-600 dark:text-amber-300 text-[10px] font-semibold">
                Current
              </span>
            )}
            {pg.ocrText && (
              <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-semibold">
                OCR
              </span>
            )}
            {ocrBusy && (
              <span className="px-1.5 py-0.5 rounded bg-amber-500 text-slate-950 text-[10px] font-bold animate-pulse">
                Scanning…
              </span>
            )}
          </div>
          <p className="text-[12px] sn-text-muted truncate mt-0.5">
            {subtitle}
            {pg.elements.length > 0
              ? ` · ${pg.elements.length} ${pg.elements.length === 1 ? 'item' : 'items'}`
              : ''}
          </p>
        </div>
      </button>

      <div className="flex items-center gap-0.5 shrink-0">
        {onToggleBookmark && (
          <button
            type="button"
            aria-label={pg.bookmarked ? `Remove bookmark on page ${idx + 1}` : `Bookmark page ${idx + 1}`}
            data-testid={`page-bookmark-btn-${idx}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleBookmark();
            }}
            className={`w-8 h-8 rounded-lg flex items-center justify-center transition ${
              pg.bookmarked
                ? 'text-amber-500 bg-amber-500/15'
                : 'sn-text-muted hover:bg-black/10 dark:hover:bg-white/10'
            }`}
          >
            <Bookmark className={`w-4 h-4 ${pg.bookmarked ? 'fill-current' : ''}`} />
          </button>
        )}
        <button
          type="button"
          disabled={idx === 0}
          aria-label={`Move page ${idx + 1} earlier`}
          onClick={onMoveUp}
          className="w-8 h-8 rounded-lg flex items-center justify-center sn-text-muted disabled:opacity-25 hover:bg-black/10 dark:hover:bg-white/10"
        >
          <ArrowUp className="w-4 h-4" />
        </button>
        <button
          type="button"
          disabled={idx === total - 1}
          aria-label={`Move page ${idx + 1} later`}
          onClick={onMoveDown}
          className="w-8 h-8 rounded-lg flex items-center justify-center sn-text-muted disabled:opacity-25 hover:bg-black/10 dark:hover:bg-white/10"
        >
          <ArrowDown className="w-4 h-4" />
        </button>
        <button
          type="button"
          aria-label={`Page ${idx + 1} options`}
          data-testid={`page-menu-btn-${idx}`}
          onClick={(e) => {
            e.stopPropagation();
            onOpenMenu();
          }}
          className="w-8 h-8 rounded-lg flex items-center justify-center sn-text-muted hover:bg-black/10 dark:hover:bg-white/10"
        >
          <MoreHorizontal className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};

export const PageManagerSheet: React.FC<PageManagerSheetProps> = ({
  open,
  pages,
  currentPageIndex,
  onClose,
  onJumpToPage,
  onToggleBookmark,
  onRequestInsertAt,
  onDuplicatePage,
  onRotatePage,
  onExtractPage,
  onDeletePage,
  onMovePage,
  onRunOcrPage,
}) => {
  const [ocrBusyId, setOcrBusyId] = useState<string | null>(null);
  const [contextIdx, setContextIdx] = useState<number | null>(null);
  const [dragFromIdx, setDragFromIdx] = useState<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);
  const [jumpValue, setJumpValue] = useState('');
  const [filterBookmarks, setFilterBookmarks] = useState(false);

  useEffect(() => {
    if (open) {
      setJumpValue('');
    }
  }, [open]);

  const contextPage = contextIdx !== null ? pages[contextIdx] ?? null : null;
  const bookmarkedCount = pages.filter((p) => Boolean(p.bookmarked)).length;
  const visibleEntries = pages
    .map((pg, idx) => ({ pg, idx }))
    .filter(({ pg }) => !filterBookmarks || Boolean(pg.bookmarked));

  const handleJumpSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const num = Number(jumpValue.trim());
    if (!Number.isFinite(num) || pages.length === 0) return;
    const clampedIdx = Math.max(0, Math.min(pages.length - 1, Math.round(num) - 1));
    onJumpToPage(clampedIdx);
    onClose();
  };

  return (
    <>
      <BottomSheet
        open={open}
        onClose={onClose}
        overlayId="page-manager-sheet"
        ariaLabel={`Pages (${pages.length})`}
        testId="page-manager-sheet"
        zIndexClass="z-[145]"
        maxWidthClass="sm:max-w-xl"
        header={
          <div className="h-14 px-4 border-b border-black/10 dark:border-white/[0.1] flex items-center justify-between">
            <button
              type="button"
              aria-label="Close page manager"
              onClick={onClose}
              className="min-w-[44px] min-h-[44px] -ml-2 flex items-center justify-center sn-text-muted hover:opacity-80"
            >
              <X className="w-5 h-5" />
            </button>
            <h2 className="text-[16px] font-semibold sn-text">Pages ({pages.length})</h2>
            <button
              type="button"
              data-testid="page-manager-insert-end"
              onClick={() => onRequestInsertAt(Math.min(pages.length, currentPageIndex + 1))}
              className="min-h-[44px] px-3 rounded-full flex items-center gap-1.5 text-[14px] font-bold text-amber-600 dark:text-amber-400"
            >
              <Plus className="w-4 h-4" />
              Insert
            </button>
          </div>
        }
      >
        <div className="p-4 space-y-3">
          {/* Jump to page + Bookmark filter */}
          <div className="rounded-[18px] sn-glass p-2.5 space-y-2.5">
            <form
              onSubmit={handleJumpSubmit}
              data-testid="jump-to-page-form"
              className="flex items-center gap-2"
            >
              <label className="text-[12px] font-semibold sn-text shrink-0 pl-1" htmlFor="jump-page-number">
                Jump to page
              </label>
              <input
                id="jump-page-number"
                type="number"
                inputMode="numeric"
                min={1}
                max={pages.length}
                value={jumpValue}
                onChange={(e) => setJumpValue(e.target.value)}
                placeholder={`1–${pages.length}`}
                data-testid="jump-to-page-input"
                className="flex-1 min-w-0 h-9 px-3 rounded-xl bg-black/5 dark:bg-white/[0.08] border border-black/10 dark:border-white/15 text-[13px] sn-text tabular-nums focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
              <button
                type="submit"
                data-testid="jump-to-page-go"
                className="h-9 px-3.5 rounded-xl sn-glass-pill-active text-[12px] font-semibold shrink-0"
              >
                Go
              </button>
            </form>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setFilterBookmarks(false)}
                className={`h-8 px-3 rounded-full text-[12px] font-semibold transition ${
                  !filterBookmarks ? 'sn-glass-pill-active' : 'sn-glass sn-text-muted'
                }`}
              >
                All ({pages.length})
              </button>
              <button
                type="button"
                data-testid="filter-bookmarks-btn"
                onClick={() => setFilterBookmarks(true)}
                className={`h-8 px-3 rounded-full text-[12px] font-semibold flex items-center gap-1 transition ${
                  filterBookmarks ? 'sn-glass-pill-active' : 'sn-glass sn-text-muted'
                }`}
              >
                <Bookmark className="w-3.5 h-3.5 fill-amber-500 text-amber-500" />
                Bookmarks ({bookmarkedCount})
              </button>
            </div>

            {/* Compact Thumbnail Strip */}
            <div
              data-testid="page-thumb-strip"
              className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pt-0.5 pb-0.5"
            >
              {visibleEntries.map(({ pg, idx }) => {
                const active = idx === currentPageIndex;
                const paper = getPaperColor(pg.paperColor);
                return (
                  <button
                    key={pg.id}
                    type="button"
                    data-testid={`thumb-strip-item-${idx}`}
                    onClick={() => {
                      onJumpToPage(idx);
                      onClose();
                    }}
                    style={{ backgroundColor: paper.bgHex }}
                    className={`relative w-10 h-13 shrink-0 rounded-lg border flex flex-col items-center justify-end p-1 transition ${
                      active
                        ? 'ring-2 ring-amber-500 border-amber-500 scale-105'
                        : 'border-black/15 hover:border-amber-500/50'
                    }`}
                  >
                    {pg.bookmarked && (
                      <Bookmark className="w-3 h-3 text-amber-500 fill-amber-500 absolute top-0.5 right-0.5" />
                    )}
                    <span className="px-1.5 py-0.5 rounded bg-black/75 text-white text-[9px] font-bold tabular-nums leading-none">
                      {idx + 1}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <p className="text-[11px] sn-text-muted px-1">
            Tap <span className="font-semibold sn-text">+ Insert page here</span> anywhere · Hold or tap <span className="font-semibold sn-text">⋯</span> for page actions · Drag to reorder
          </p>

          {!filterBookmarks && (
            <button
              type="button"
              data-testid="insert-page-slot-0"
              aria-label="Insert page before page 1"
              onClick={() => onRequestInsertAt(0)}
              className="w-full h-9 rounded-xl border border-dashed border-black/15 dark:border-white/20 flex items-center justify-center gap-1.5 text-[12px] font-medium sn-text-muted hover:text-amber-600 dark:hover:text-amber-400 hover:border-amber-500/50 transition"
            >
              <Plus className="w-3.5 h-3.5" />
              Insert page here (before Page 1)
            </button>
          )}

          {visibleEntries.length === 0 ? (
            <div className="rounded-[18px] sn-glass p-6 text-center text-[13px] sn-text-muted">
              No bookmarked pages yet. Tap the bookmark ribbon on any page to save it here.
            </div>
          ) : (
            visibleEntries.map(({ pg, idx }) => (
              <React.Fragment key={pg.id}>
                <PageThumbnailRow
                  sheetOpen={open}
                  pg={pg}
                  idx={idx}
                  total={pages.length}
                  isCurrent={idx === currentPageIndex}
                  isDragOver={dragOverIdx === idx}
                  ocrBusy={ocrBusyId === pg.id}
                  onJump={() => {
                    onJumpToPage(idx);
                    onClose();
                  }}
                  onToggleBookmark={onToggleBookmark ? () => onToggleBookmark(idx) : undefined}
                  onOpenMenu={() => setContextIdx(idx)}
                  onMoveUp={() => onMovePage(idx, idx - 1)}
                  onMoveDown={() => onMovePage(idx, idx + 1)}
                  onDragStart={(e) => {
                    setDragFromIdx(idx);
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', String(idx));
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    if (dragOverIdx !== idx) setDragOverIdx(idx);
                  }}
                  onDragLeave={() => {
                    if (dragOverIdx === idx) setDragOverIdx(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOverIdx(null);
                    const from = dragFromIdx ?? Number(e.dataTransfer.getData('text/plain'));
                    setDragFromIdx(null);
                    if (Number.isInteger(from) && from !== idx) {
                      onMovePage(from, idx);
                    }
                  }}
                />

                {!filterBookmarks && (
                  <button
                    type="button"
                    data-testid={`insert-page-slot-${idx + 1}`}
                    aria-label={`Insert page after page ${idx + 1}`}
                    onClick={() => onRequestInsertAt(idx + 1)}
                    className="w-full h-9 rounded-xl border border-dashed border-black/15 dark:border-white/20 flex items-center justify-center gap-1.5 text-[12px] font-medium sn-text-muted hover:text-amber-600 dark:hover:text-amber-400 hover:border-amber-500/50 transition"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {idx === pages.length - 1
                      ? 'Insert page here (after last page)'
                      : `Insert page here (between ${idx + 1} & ${idx + 2})`}
                  </button>
                )}
              </React.Fragment>
            ))
          )}
        </div>
      </BottomSheet>

      {/* Page Context Action Menu */}
      <BottomSheet
        open={contextPage !== null}
        onClose={() => setContextIdx(null)}
        overlayId="page-context-menu-sheet"
        ariaLabel={contextIdx !== null ? `Page ${contextIdx + 1} options` : 'Page options'}
        testId="page-context-menu-sheet"
        zIndexClass="z-[160]"
        maxWidthClass="sm:max-w-sm"
      >
        {contextPage && contextIdx !== null && (
          <div className="p-4 space-y-1.5">
            <div className="px-2 pb-2 border-b border-black/10 dark:border-white/[0.1] mb-1">
              <p className="text-[15px] font-bold sn-text">Page {contextIdx + 1}</p>
              <p className="text-[12px] sn-text-muted">
                {contextPage.pdfPageNumber
                  ? `PDF Page #${contextPage.pdfPageNumber}`
                  : `${contextPage.template.charAt(0).toUpperCase() + contextPage.template.slice(1)} paper`}
              </p>
            </div>

            <button
              type="button"
              onClick={() => {
                const target = contextIdx;
                setContextIdx(null);
                onRequestInsertAt(target);
              }}
              className="w-full min-h-[46px] px-3 rounded-xl flex items-center gap-3 text-[14px] sn-text hover:bg-black/5 dark:hover:bg-white/[0.08]"
            >
              <Plus className="w-4 h-4 text-amber-500" />
              Insert before
            </button>

            <button
              type="button"
              onClick={() => {
                const target = contextIdx + 1;
                setContextIdx(null);
                onRequestInsertAt(target);
              }}
              className="w-full min-h-[46px] px-3 rounded-xl flex items-center gap-3 text-[14px] sn-text hover:bg-black/5 dark:hover:bg-white/[0.08]"
            >
              <Plus className="w-4 h-4 text-amber-500" />
              Insert after
            </button>

            <button
              type="button"
              onClick={() => {
                const target = contextIdx;
                setContextIdx(null);
                onDuplicatePage(target);
              }}
              className="w-full min-h-[46px] px-3 rounded-xl flex items-center gap-3 text-[14px] sn-text hover:bg-black/5 dark:hover:bg-white/[0.08]"
            >
              <Copy className="w-4 h-4 text-sky-500" />
              Duplicate this page
            </button>

            <button
              type="button"
              onClick={() => {
                const target = contextIdx;
                setContextIdx(null);
                onRotatePage(target);
              }}
              className="w-full min-h-[46px] px-3 rounded-xl flex items-center gap-3 text-[14px] sn-text hover:bg-black/5 dark:hover:bg-white/[0.08]"
            >
              <RotateCw className="w-4 h-4 sn-text-muted" />
              Rotate 90°
            </button>

            <button
              type="button"
              onClick={async () => {
                const target = contextIdx;
                setContextIdx(null);
                await onExtractPage(target);
              }}
              className="w-full min-h-[46px] px-3 rounded-xl flex items-center gap-3 text-[14px] sn-text hover:bg-black/5 dark:hover:bg-white/[0.08]"
            >
              <FileOutput className="w-4 h-4 text-emerald-500" />
              Extract page as separate document
            </button>

            <button
              type="button"
              disabled={ocrBusyId === contextPage.id}
              onClick={async () => {
                const pg = contextPage;
                setContextIdx(null);
                setOcrBusyId(pg.id);
                try {
                  await onRunOcrPage(pg);
                } finally {
                  setOcrBusyId(null);
                }
              }}
              className="w-full min-h-[46px] px-3 rounded-xl flex items-center gap-3 text-[14px] sn-text hover:bg-black/5 dark:hover:bg-white/[0.08]"
            >
              <ScanText className="w-4 h-4 text-amber-500" />
              Run OCR
            </button>

            {pages.length > 1 && (
              <button
                type="button"
                onClick={() => {
                  const target = contextIdx;
                  setContextIdx(null);
                  onDeletePage(target);
                }}
                className="w-full min-h-[46px] px-3 rounded-xl flex items-center gap-3 text-[14px] text-rose-500 hover:bg-rose-500/10"
              >
                <Trash2 className="w-4 h-4" />
                Delete page
              </button>
            )}
          </div>
        )}
      </BottomSheet>
    </>
  );
};
