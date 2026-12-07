import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Bold,
  BookOpen,
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  Circle,
  ClipboardPaste,
  Copy,
  Download,
  Edit3,
  Eraser,
  Fingerprint,
  Hand,
  Highlighter,
  ImagePlus,
  Italic,
  LassoSelect,
  Layers,
  Lock,
  Minus,
  MoreHorizontal,
  MoveUpRight,
  PenLine,
  Redo2,
  RotateCcw,
  ScrollText,
  Shapes,
  Share2,
  SlidersHorizontal,
  Square,
  StickyNote,
  Trash2,
  Type,
  Underline,
  Undo2,
  Unlock,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { clearPageWAL, db, loadBlob, readOriginalImageFile, saveBlob, writePageWAL } from '../../db/database';
import {
  FONT_CHIPS,
  STICKY_COLORS,
  TEXT_BG_SWATCHES,
  TEXT_COLOR_SWATCHES,
  triggerHaptic,
} from '../../lib/constants';
import {
  canRedo,
  canUndo,
  createHistory,
  pushHistory,
  redoHistory,
  undoHistory,
  type HistoryStack,
} from '../../lib/history';
import {
  duplicatePageAt,
  insertPagesAt,
  movePageBetween,
  removePageAt,
} from '../../lib/pageOperations';
import { resolveFileReadingMode } from '../../lib/pageTurn';
import {
  applyRubberBand,
  clampPanOffset,
  clampRelativeZoom,
  computeFitScale,
  computePanBounds,
  isPageWithinVirtualWindow,
  PAN_ZOOM_MAX,
  PAN_ZOOM_MIN,
  stepInertiaAndBounce,
  toggleDoubleTapZoom,
  zoomAroundViewportPoint,
  type PanZoomState,
} from '../../lib/panZoom';
import { stripSourceLabelsFromPage } from '../../lib/ooxmlMedia';
import type { PageRect } from '../../lib/pdfSelect';
import { useAppStore, type EditorClipboardItem } from '../../store/useAppStore';
import { ErrorBoundary } from '../ErrorBoundary';
import type {
  EditorTool,
  EraserMode,
  ImageElement,
  PageElement,
  PdfTextAnnotation,
  ReadingMode,
  ShapeElement,
  ShapeKind,
  StickyElement,
  StrokeElement,
  StudyFile,
  StudyPage,
  TextElement,
} from '../../types/models';
import { useOverlayRegistration } from '../layout/PortalModal';
import { ChooseNotebookPageSheet } from './ChooseNotebookPageSheet';
import { ColorPickerPopover } from './ColorPickerPopover';
import { ExportDocumentSheet } from './ExportDocumentSheet';
import { InsertPageSheet } from './InsertPageSheet';
import { runOnDeviceOCR } from './ocrService';
import { PageManagerSheet } from './PageManagerSheet';
import { PageTurnStage, type PageTurnStageHandle } from './PageTurnStage';
import {
  evictPdfPagesOutsideWindow,
  extractPdfPageText,
  loadPdfProxy,
  renderPdfCropToBlob,
  renderPdfPageToBitmap,
} from './pdfEngine';
import { VirtualizedPageSurface, type SmartPenConfig } from './VirtualizedPageSurface';

const PAGE_STACK_GAP = 24;
const STAGE_PAD_X = 16;
const STAGE_PAD_TOP = 20;
const STAGE_PAD_BOTTOM = 156;

export const NotebookEditor: React.FC = () => {
  const openFileId = useAppStore((s) => s.openFileId);
  const initialPageIndex = useAppStore((s) => s.initialPageIndex);
  const settings = useAppStore((s) => s.settings);
  const blurDegraded = useAppStore((s) => s.blurDegraded);
  const closeEditor = useAppStore((s) => s.closeEditor);
  const clipboardItem = useAppStore((s) => s.clipboardItem);
  const setClipboardItem = useAppStore((s) => s.setClipboardItem);
  const pasteItemToTargetPage = useAppStore((s) => s.pasteItemToTargetPage);
  const showToast = useAppStore((s) => s.showToast);

  const [file, setFile] = useState<StudyFile | null>(null);
  const [pagesHistory, setPagesHistory] = useState<HistoryStack<StudyPage[]>>(() => createHistory([]));
  const pages = pagesHistory.present;

  const [readingMode, setReadingMode] = useState<ReadingMode>('scroll');
  const [currentPageIdx, setCurrentPageIdx] = useState(0);
  const [backToPageIdx, setBackToPageIdx] = useState<number | null>(null);
  const [stylusDetected, setStylusDetected] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(() =>
    typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  );
  const [saveStatus, setSaveStatus] = useState<'Saved' | 'Saving…'>('Saved');

  const [tool, setTool] = useState<EditorTool>('pen');
  const [activePopover, setActivePopover] = useState<'pen' | 'smartPen' | 'eraser' | 'textMenu' | 'color' | null>(null);
  const [showTextColorWheel, setShowTextColorWheel] = useState(false);
  const [activeColor, setActiveColor] = useState(settings.lastColor || '#D97706');
  const [penWidth, setPenWidth] = useState(
    typeof settings.lastPenWidth === 'number' && Number.isFinite(settings.lastPenWidth)
      ? settings.lastPenWidth
      : 3
  );
  const [smartPen, setSmartPen] = useState<SmartPenConfig>({
    mode: 'highlighter',
    autoSnap: Boolean(settings.shapeSnapEnabled ?? true),
    highlighterWidth: 20,
  });
  const [eraserMode, setEraserMode] = useState<EraserMode>('stroke');
  const [fingerDraws, setFingerDraws] = useState(Boolean(settings.fingerDrawsDefault));

  // Settled zoom (relative 1.0..4.0) triggers sharp bitmap re-render ONLY after gesture ends
  const [settledZoom, setSettledZoom] = useState(1.0);
  const [displayZoomPct, setDisplayZoomPct] = useState(100);
  const [viewVersion, setViewVersion] = useState(0);
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth : 390
  );

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [editingTextId, setEditingTextId] = useState<string | null>(null);
  const [showPageManager, setShowPageManager] = useState(false);
  const [insertAtIndex, setInsertAtIndex] = useState<number | null>(null);
  const [showExportSheet, setShowExportSheet] = useState(false);
  const [exportTryShare, setExportTryShare] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [pendingSheetItem, setPendingSheetItem] = useState<EditorClipboardItem | null>(null);
  const [confirmResetOriginal, setConfirmResetOriginal] = useState(false);

  useOverlayRegistration('editor-more-menu', showMoreMenu, () => {
    setShowMoreMenu(false);
    setConfirmResetOriginal(false);
  });

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const pageTurnStageRef = useRef<PageTurnStageHandle | null>(null);
  const zoomMenuBtnRef = useRef<HTMLButtonElement | null>(null);
  const pageSlotRefs = useRef<(HTMLDivElement | null)[]>([]);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const replacePhotoInputRef = useRef<HTMLInputElement | null>(null);
  const replacingTargetRef = useRef<{ pageId: string; imageElId: string } | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const posSaveTimerRef = useRef<number | null>(null);
  const sliderOriginIdxRef = useRef<number | null>(null);
  const pendingSaveRef = useRef<{ pages: StudyPage[]; file?: StudyFile } | null>(null);
  const fileRef = useRef<StudyFile | null>(null);
  fileRef.current = file;
  const readingModeRef = useRef<ReadingMode>('scroll');
  readingModeRef.current = readingMode;

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReducedMotion(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  const maxPageWidth = useMemo(
    () => pages.reduce((m, p) => Math.max(m, p.width), 816),
    [pages]
  );
  const stageWidth = maxPageWidth + STAGE_PAD_X * 2;
  const stageHeight = useMemo(() => {
    const pagesSum = pages.reduce((acc, p) => acc + p.height, 0);
    const gaps = Math.max(0, pages.length - 1) * PAGE_STACK_GAP;
    return STAGE_PAD_TOP + pagesSum + gaps + STAGE_PAD_BOTTOM;
  }, [pages]);

  const fitScale = useMemo(
    () => computeFitScale(viewportWidth, maxPageWidth, STAGE_PAD_X * 2),
    [viewportWidth, maxPageWidth]
  );

  // Mutable 60fps pan-zoom state (never triggers React re-renders during active gestures!)
  const pzRef = useRef<PanZoomState>({ zoom: 1.0, tx: 0, ty: 0 });
  const isGesturingRef = useRef(false);
  const transformRafRef = useRef<number | null>(null);
  const inertiaRafRef = useRef<number | null>(null);
  const settleTimerRef = useRef<number | null>(null);
  const currentPageIdxRef = useRef(0);
  currentPageIdxRef.current = currentPageIdx;

  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  const fitScaleRef = useRef(fitScale);
  fitScaleRef.current = fitScale;

  const getViewportDims = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return { w: 390, h: 700 };
    return { w: el.clientWidth, h: el.clientHeight };
  }, []);

  const getCurrentBounds = useCallback(
    (zoomVal = pzRef.current.zoom) => {
      const { w, h } = getViewportDims();
      const cssScale = fitScale * zoomVal;
      return computePanBounds(w, h, stageWidth, stageHeight, cssScale, 16);
    },
    [getViewportDims, fitScale, stageWidth, stageHeight]
  );

  const syncDomTransformNow = useCallback(() => {
    transformRafRef.current = null;
    const stage = stageRef.current;
    if (!stage) return;
    const { zoom, tx, ty } = pzRef.current;
    const cssScale = fitScaleRef.current * zoom;
    stage.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${cssScale.toFixed(5)})`;

    // Update current page counter cleanly when crossing page centers
    const { h } = getViewportDims();
    const curPages = pagesRef.current;
    const viewCenterY = (-ty + h * 0.28) / cssScale;
    let accumY = STAGE_PAD_TOP;
    let closestIdx = 0;
    for (let i = 0; i < curPages.length; i++) {
      const pageEnd = accumY + curPages[i].height;
      if (viewCenterY <= pageEnd + PAGE_STACK_GAP * 0.5 || i === curPages.length - 1) {
        closestIdx = i;
        break;
      }
      accumY = pageEnd + PAGE_STACK_GAP;
    }
    if (closestIdx !== currentPageIdxRef.current) {
      currentPageIdxRef.current = closestIdx;
      setCurrentPageIdx(closestIdx);
    }
    if (readingModeRef.current === 'scroll') {
      if (posSaveTimerRef.current) window.clearTimeout(posSaveTimerRef.current);
      posSaveTimerRef.current = window.setTimeout(() => {
        const fCur = fileRef.current;
        if (!fCur) return;
        void db.files.update(fCur.id, {
          lastPageIndex: currentPageIdxRef.current,
          lastScrollOffsetY: pzRef.current.ty,
          lastZoom: pzRef.current.zoom,
        });
      }, 280);
    }
  }, [getViewportDims]);

  const scheduleDomTransform = useCallback(() => {
    if (transformRafRef.current !== null) return;
    transformRafRef.current = requestAnimationFrame(syncDomTransformNow);
  }, [syncDomTransformNow]);

  const scheduleZoomSettle = useCallback(() => {
    if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current);
    const pct = Math.round(pzRef.current.zoom * 100);
    if (zoomMenuBtnRef.current) {
      zoomMenuBtnRef.current.textContent = `${pct}%`;
    }
    settleTimerRef.current = window.setTimeout(() => {
      setDisplayZoomPct(Math.round(pzRef.current.zoom * 100));
      setSettledZoom(pzRef.current.zoom);
      if (pzRef.current.zoom > 1.45) {
        setViewVersion((v) => v + 1);
      }
    }, 150);
  }, []);

  const stopAnimations = useCallback(() => {
    if (inertiaRafRef.current !== null) {
      cancelAnimationFrame(inertiaRafRef.current);
      inertiaRafRef.current = null;
    }
  }, []);

  const hasLoadedFile = Boolean(file);

  // Measure viewport resize & center initial transform
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const updateSize = () => {
      const w = el.clientWidth || window.innerWidth;
      setViewportWidth(w);
      const nextFit = computeFitScale(w, maxPageWidth, STAGE_PAD_X * 2);
      fitScaleRef.current = nextFit;
      const cssScale = nextFit * pzRef.current.zoom;
      const bounds = computePanBounds(w, el.clientHeight || 700, stageWidth, stageHeight, cssScale, 16);
      const clamped = clampPanOffset(pzRef.current.tx, pzRef.current.ty, bounds);
      pzRef.current = { ...pzRef.current, tx: clamped.tx, ty: clamped.ty };
      scheduleDomTransform();
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasLoadedFile, maxPageWidth, stageWidth, stageHeight, scheduleDomTransform]);

  // Center horizontally & snap to page on load
  const scrollToPage = useCallback(
    (idx: number, animated = false) => {
      if (idx < 0 || idx >= pages.length) return;
      stopAnimations();
      let targetTop = STAGE_PAD_TOP;
      for (let i = 0; i < idx; i++) {
        targetTop += pages[i].height + PAGE_STACK_GAP;
      }
      const { w } = getViewportDims();
      const cssScale = fitScale * pzRef.current.zoom;
      const bounds = getCurrentBounds(pzRef.current.zoom);
      const targetTy = Math.min(bounds.maxTy, Math.max(bounds.minTy, -(targetTop - 12) * cssScale));
      const targetTx =
        pzRef.current.zoom <= 1.02
          ? Math.max(bounds.minTx, Math.min(bounds.maxTx, (w - stageWidth * cssScale) / 2))
          : Math.max(bounds.minTx, Math.min(bounds.maxTx, pzRef.current.tx));
      const startTx = pzRef.current.tx;
      const startTy = pzRef.current.ty;

      if (!animated) {
        pzRef.current = { ...pzRef.current, tx: targetTx, ty: targetTy };
        scheduleDomTransform();
        setCurrentPageIdx(idx);
        return;
      }

      const startTime = performance.now();
      const duration = 240;
      const tick = (now: number) => {
        const t = Math.min(1, (now - startTime) / duration);
        const ease = 1 - Math.pow(1 - t, 3);
        pzRef.current = {
          ...pzRef.current,
          tx: startTx + (targetTx - startTx) * ease,
          ty: startTy + (targetTy - startTy) * ease,
        };
        syncDomTransformNow();
        if (t < 1) {
          inertiaRafRef.current = requestAnimationFrame(tick);
        } else {
          inertiaRafRef.current = null;
        }
      };
      inertiaRafRef.current = requestAnimationFrame(tick);
    },
    [pages, fitScale, stageWidth, getViewportDims, getCurrentBounds, scheduleDomTransform, syncDomTransformNow, stopAnimations]
  );

  // Smoothly animate zoom around a focal viewport coordinate (e.g. double-tap or +/- buttons)
  const animateZoomTo = useCallback(
    (targetZoomRaw: number, focalViewX?: number, focalViewY?: number) => {
      stopAnimations();
      const { w, h } = getViewportDims();
      const fx = focalViewX ?? w / 2;
      const fy = focalViewY ?? h / 2;
      const startState = { ...pzRef.current };
      const targetZoom = clampRelativeZoom(targetZoomRaw);
      const endRaw = zoomAroundViewportPoint(startState, targetZoom, fx, fy, fitScale);
      const endBounds = computePanBounds(w, h, stageWidth, stageHeight, fitScale * targetZoom, 16);
      const clampedEnd = clampPanOffset(endRaw.tx, endRaw.ty, endBounds);

      const startTime = performance.now();
      const duration = 210;
      const step = (now: number) => {
        const p = Math.min(1, (now - startTime) / duration);
        const ease = 1 - Math.pow(1 - p, 3);
        const curZoom = startState.zoom + (targetZoom - startState.zoom) * ease;
        const curTx = startState.tx + (clampedEnd.tx - startState.tx) * ease;
        const curTy = startState.ty + (clampedEnd.ty - startState.ty) * ease;
        pzRef.current = { zoom: curZoom, tx: curTx, ty: curTy };
        syncDomTransformNow();
        if (p < 1) {
          inertiaRafRef.current = requestAnimationFrame(step);
        } else {
          inertiaRafRef.current = null;
          setDisplayZoomPct(Math.round(targetZoom * 100));
          setSettledZoom(targetZoom);
        }
      };
      inertiaRafRef.current = requestAnimationFrame(step);
    },
    [stopAnimations, getViewportDims, fitScale, stageWidth, stageHeight, syncDomTransformNow]
  );

  // Load file & pages from Dexie
  useEffect(() => {
    if (!openFileId) return;
    let active = true;
    (async () => {
      const f = await db.files.get(openFileId);
      if (!f || !active) return;
      const rawLoadedPages = await db.pages.where('fileId').equals(f.id).toArray();
      rawLoadedPages.sort((a, b) => a.order - b.order);
      const loadedPages = rawLoadedPages.map(stripSourceLabelsFromPage);
      if (!active) return;

      const resolvedMode = resolveFileReadingMode(f, settings);
      readingModeRef.current = resolvedMode;
      setReadingMode(resolvedMode);
      setFile(f);
      setPagesHistory(createHistory(loadedPages));
      setTool(f.kind === 'pdf' || f.kind === 'scan' ? 'hand' : 'pen');
      setSelectedIds([]);
      setEditingTextId(null);
      setBackToPageIdx(null);

      const vw = viewportRef.current?.clientWidth || window.innerWidth;
      const maxW = loadedPages.reduce((m, p) => Math.max(m, p.width), 816);
      const fScale = computeFitScale(vw, maxW, STAGE_PAD_X * 2);
      const sW = maxW + STAGE_PAD_X * 2;
      const centeredTx = Math.max(0, (vw - sW * fScale) / 2);

      const startIdx = Math.max(0, Math.min(loadedPages.length - 1, initialPageIndex));
      let startTop = STAGE_PAD_TOP;
      for (let i = 0; i < startIdx; i++) startTop += loadedPages[i].height + PAGE_STACK_GAP;
      const restoredZoom =
        resolvedMode === 'scroll' &&
        startIdx === (f.lastPageIndex ?? 0) &&
        typeof f.lastZoom === 'number' &&
        Number.isFinite(f.lastZoom)
          ? clampRelativeZoom(f.lastZoom)
          : 1.0;
      const fallbackTy = startIdx > 0 ? -(startTop - 12) * fScale * restoredZoom : 0;
      const startTy =
        resolvedMode === 'scroll' &&
        startIdx === (f.lastPageIndex ?? 0) &&
        typeof f.lastScrollOffsetY === 'number' &&
        Number.isFinite(f.lastScrollOffsetY)
          ? f.lastScrollOffsetY
          : fallbackTy;

      pagesRef.current = loadedPages;
      fitScaleRef.current = fScale;
      pzRef.current = { zoom: restoredZoom, tx: centeredTx, ty: startTy };
      setSettledZoom(restoredZoom);
      setDisplayZoomPct(Math.round(restoredZoom * 100));
      currentPageIdxRef.current = startIdx;
      setCurrentPageIdx(startIdx);
      if (resolvedMode === 'scroll') {
        requestAnimationFrame(syncDomTransformNow);
      }
    })();

    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openFileId, initialPageIndex]);

  // Evict distant rendered PDF ImageBitmaps from GPU/RAM outside +/-3 pages + background pre-render nearby pages
  useEffect(() => {
    if (!file?.pdfBlobId) return;
    evictPdfPagesOutsideWindow(file.pdfBlobId, currentPageIdx + 1, 3);
    const nearbyIndices = [currentPageIdx + 1, currentPageIdx - 1, currentPageIdx + 2];
    for (const ni of nearbyIndices) {
      const pg = pages[ni];
      if (pg?.pdfBlobId && pg.pdfPageNumber) {
        void renderPdfPageToBitmap(
          pg.pdfBlobId,
          pg.pdfPageNumber,
          pg.width,
          pg.height,
          settledZoom,
          pg.rotationDeg ?? 0,
          { priority: 2, allowLargerCached: true }
        ).catch(() => undefined);
      }
    }
  }, [file?.pdfBlobId, currentPageIdx, pages, settledZoom]);

  const flushReadingPositionNow = useCallback(async () => {
    if (posSaveTimerRef.current) {
      window.clearTimeout(posSaveTimerRef.current);
      posSaveTimerRef.current = null;
    }
    const fCur = fileRef.current;
    if (!fCur) return;
    try {
      await db.files.update(fCur.id, {
        readingMode: readingModeRef.current,
        lastPageIndex: currentPageIdxRef.current,
        lastScrollOffsetY: pzRef.current.ty,
        lastZoom:
          readingModeRef.current === 'pageTurn'
            ? pageTurnStageRef.current?.getZoom() ?? 1
            : pzRef.current.zoom,
      });
    } catch {
      // Non-fatal
    }
  }, []);

  // Flush pending Dexie save cleanly
  const flushPersistNow = useCallback(async () => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    await flushReadingPositionNow();
    const pending = pendingSaveRef.current;
    if (!pending) return;
    pendingSaveRef.current = null;
    try {
      await db.pages.bulkPut(pending.pages);
      if (pending.file) {
        const keepIds = new Set(pending.pages.map((p) => p.id));
        const dbKeys = await db.pages.where('fileId').equals(pending.file.id).primaryKeys();
        const toDelete = dbKeys.filter((k) => !keepIds.has(k));
        if (toDelete.length > 0) {
          await db.pages.bulkDelete(toDelete);
        }
        await db.files.put(pending.file);
      } else if (fileRef.current) {
        await db.files.update(fileRef.current.id, { updatedAt: Date.now() });
      }
      for (const p of pending.pages) clearPageWAL(p.id);
      setSaveStatus('Saved');
    } catch {
      setSaveStatus('Saved');
    }
  }, [flushReadingPositionNow]);

  const schedulePersistPages = useCallback(
    (nextPages: StudyPage[], nextFile?: StudyFile) => {
      setSaveStatus('Saving…');
      for (const p of nextPages) writePageWAL(p);
      pendingSaveRef.current = { pages: nextPages, file: nextFile };
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        void flushPersistNow();
      }, 240);
    },
    [flushPersistNow]
  );

  // Ensure pending edits flush on unmount or pagehide
  useEffect(() => {
    const onUnload = () => {
      void flushPersistNow();
    };
    window.addEventListener('pagehide', onUnload);
    return () => {
      window.removeEventListener('pagehide', onUnload);
      void flushPersistNow();
    };
  }, [flushPersistNow]);

  const handleCloseEditor = async () => {
    await flushPersistNow();
    await closeEditor();
  };

  const handleSwitchReadingMode = useCallback(
    (nextMode: ReadingMode) => {
      if (!fileRef.current || nextMode === readingModeRef.current) return;
      triggerHaptic(6);
      const stayIdx = currentPageIdxRef.current;
      readingModeRef.current = nextMode;
      setReadingMode(nextMode);
      const updatedFile: StudyFile = {
        ...fileRef.current,
        readingMode: nextMode,
        lastPageIndex: stayIdx,
      };
      setFile(updatedFile);
      void db.files.update(updatedFile.id, {
        readingMode: nextMode,
        lastPageIndex: stayIdx,
      });
      if (nextMode === 'scroll') {
        requestAnimationFrame(() => scrollToPage(stayIdx, false));
      } else {
        setSettledZoom(1.0);
        setDisplayZoomPct(100);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const handleChangePageFromStage = useCallback(
    (nextIdx: number, opts?: { isJump?: boolean }) => {
      const clamped = Math.max(0, Math.min(pagesRef.current.length - 1, nextIdx));
      const prev = currentPageIdxRef.current;
      if (opts?.isJump && Math.abs(clamped - prev) > 1) {
        setBackToPageIdx(prev);
      } else if (clamped === backToPageIdx) {
        setBackToPageIdx(null);
      }
      currentPageIdxRef.current = clamped;
      setCurrentPageIdx(clamped);
      if (fileRef.current) {
        void db.files.update(fileRef.current.id, { lastPageIndex: clamped });
      }
    },
    [backToPageIdx]
  );

  const handleJumpToPage = useCallback(
    (targetIdx: number) => {
      const clamped = Math.max(0, Math.min(pagesRef.current.length - 1, targetIdx));
      const prev = currentPageIdxRef.current;
      if (Math.abs(clamped - prev) > 1) {
        setBackToPageIdx(prev);
      }
      if (readingModeRef.current === 'pageTurn') {
        pageTurnStageRef.current?.turnToPage(clamped);
      } else {
        scrollToPage(clamped, true);
      }
    },
    [scrollToPage]
  );

  const handleToggleBookmarkByPageId = useCallback(
    (pageId: string) => {
      const now = Date.now();
      let toggledState = false;
      setPagesHistory((h) => {
        const nextPages = h.present.map((pg) => {
          if (pg.id !== pageId) return pg;
          toggledState = !pg.bookmarked;
          return { ...pg, bookmarked: toggledState, updatedAt: now };
        });
        schedulePersistPages(nextPages);
        return { ...h, present: nextPages };
      });
      triggerHaptic(6);
      showToast(toggledState ? 'Page bookmarked' : 'Bookmark removed');
    },
    [schedulePersistPages, showToast]
  );

  // --- 60FPS Pointer-Event Pan, Pinch-to-Zoom, Inertia, Edge Bounce, Double-Tap ---
  const activeTouchesRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchSessionRef = useRef<{
    prevMidX: number;
    prevMidY: number;
    prevDist: number;
  } | null>(null);
  const panSessionRef = useRef<{
    pointerId: number;
    lastX: number;
    lastY: number;
    startX: number;
    startY: number;
    moved: boolean;
    samples: { x: number; y: number; t: number }[];
  } | null>(null);
  const lastDoubleTapRef = useRef<{ x: number; y: number; t: number } | null>(null);

  const startInertiaLoop = useCallback(
    (vx: number, vy: number) => {
      stopAnimations();
      let state = { tx: pzRef.current.tx, ty: pzRef.current.ty, vx, vy };
      let lastTime = performance.now();

      const step = (now: number) => {
        const dt = now - lastTime;
        lastTime = now;
        const bounds = getCurrentBounds(pzRef.current.zoom);
        const res = stepInertiaAndBounce(state, dt, bounds);
        state = res.next;
        pzRef.current = { ...pzRef.current, tx: state.tx, ty: state.ty };
        syncDomTransformNow();
        if (!res.settled) {
          inertiaRafRef.current = requestAnimationFrame(step);
        } else {
          inertiaRafRef.current = null;
          if (pzRef.current.zoom > 1.45) {
            setViewVersion((v) => v + 1);
          }
        }
      };
      inertiaRafRef.current = requestAnimationFrame(step);
    },
    [getCurrentBounds, stopAnimations, syncDomTransformNow]
  );

  const getViewLocalPt = (clientX: number, clientY: number) => {
    const rect = viewportRef.current?.getBoundingClientRect();
    if (!rect) return { x: clientX, y: clientY };
    return { x: clientX - rect.left, y: clientY - rect.top };
  };

  const handleViewportPointerDownCapture = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'touch') return;
    const pt = getViewLocalPt(e.clientX, e.clientY);
    activeTouchesRef.current.set(e.pointerId, pt);

    if (activeTouchesRef.current.size >= 2) {
      isGesturingRef.current = true;
      panSessionRef.current = null;
      stopAnimations();
      const pts = Array.from(activeTouchesRef.current.values());
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const dist = Math.max(8, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
      pinchSessionRef.current = { prevMidX: midX, prevMidY: midY, prevDist: dist };
    }
  };

  const handleViewportPointerMoveCapture = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'touch') return;
    if (!activeTouchesRef.current.has(e.pointerId)) return;
    const pt = getViewLocalPt(e.clientX, e.clientY);
    activeTouchesRef.current.set(e.pointerId, pt);

    if (activeTouchesRef.current.size >= 2 && pinchSessionRef.current) {
      const pts = Array.from(activeTouchesRef.current.values());
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const dist = Math.max(8, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));

      const prev = pinchSessionRef.current;
      const scaleFactor = dist / prev.prevDist;
      const panDx = midX - prev.prevMidX;
      const panDy = midY - prev.prevMidY;

      const nextRawZoom = clampRelativeZoom(pzRef.current.zoom * scaleFactor);
      const next = zoomAroundViewportPoint(pzRef.current, nextRawZoom, midX, midY, fitScale, panDx, panDy);
      const bounds = getCurrentBounds(next.zoom);
      pzRef.current = {
        zoom: next.zoom,
        tx: applyRubberBand(next.tx, bounds.minTx, bounds.maxTx, 60),
        ty: applyRubberBand(next.ty, bounds.minTy, bounds.maxTy, 60),
      };

      pinchSessionRef.current = { prevMidX: midX, prevMidY: midY, prevDist: dist };
      scheduleDomTransform();
      if (zoomMenuBtnRef.current) {
        zoomMenuBtnRef.current.textContent = `${Math.round(next.zoom * 100)}%`;
      }
    }
  };

  const handleViewportPointerEndCapture = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'touch') return;
    activeTouchesRef.current.delete(e.pointerId);

    if (activeTouchesRef.current.size < 2 && pinchSessionRef.current) {
      pinchSessionRef.current = null;
      // Smoothly snap back inside bounds & trigger sharp re-render
      startInertiaLoop(0, 0);
      scheduleZoomSettle();
      // Brief grace window so lifted 2nd finger doesn't draw a dot
      window.setTimeout(() => {
        if (activeTouchesRef.current.size === 0) {
          isGesturingRef.current = false;
        }
      }, 60);
    } else if (activeTouchesRef.current.size === 0) {
      isGesturingRef.current = false;
    }
  };

  // Single-pointer panning (Hand tool, middle mouse, or finger-when-palm-rejection-on)
  const handleViewportPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button === 2) return;
    if (isGesturingRef.current || activeTouchesRef.current.size >= 2) return;

    const isMiddleMouse = e.button === 1;
    const isSingleTouchNonDraw =
      e.pointerType === 'touch' &&
      !fingerDraws &&
      (tool === 'pen' || tool === 'smartPen' || tool === 'eraser');
    const canPan = tool === 'hand' || isMiddleMouse || isSingleTouchNonDraw;

    if (!canPan) return;

    stopAnimations();
    const pt = getViewLocalPt(e.clientX, e.clientY);
    panSessionRef.current = {
      pointerId: e.pointerId,
      lastX: pt.x,
      lastY: pt.y,
      startX: pt.x,
      startY: pt.y,
      moved: false,
      samples: [{ x: pt.x, y: pt.y, t: performance.now() }],
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
  };

  const handleViewportPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isGesturingRef.current || !panSessionRef.current || panSessionRef.current.pointerId !== e.pointerId) return;
    const sess = panSessionRef.current;
    const pt = getViewLocalPt(e.clientX, e.clientY);
    const dx = pt.x - sess.lastX;
    const dy = pt.y - sess.lastY;
    sess.lastX = pt.x;
    sess.lastY = pt.y;
    if (Math.hypot(pt.x - sess.startX, pt.y - sess.startY) > 5) {
      sess.moved = true;
    }

    const now = performance.now();
    sess.samples.push({ x: pt.x, y: pt.y, t: now });
    if (sess.samples.length > 6) sess.samples.shift();

    const bounds = getCurrentBounds(pzRef.current.zoom);
    const rawTx = pzRef.current.tx + dx;
    const rawTy = pzRef.current.ty + dy;
    pzRef.current = {
      ...pzRef.current,
      tx: applyRubberBand(rawTx, bounds.minTx, bounds.maxTx, 72),
      ty: applyRubberBand(rawTy, bounds.minTy, bounds.maxTy, 72),
    };
    scheduleDomTransform();
  };

  const handleViewportPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const sess = panSessionRef.current;
    if (!sess || sess.pointerId !== e.pointerId) return;
    panSessionRef.current = null;

    if (!sess.moved) {
      // Check double-tap on viewport to toggle fit-to-width (100%) <-> 250%
      const now = performance.now();
      const pt = getViewLocalPt(e.clientX, e.clientY);
      const prev = lastDoubleTapRef.current;
      if (
        prev &&
        now - prev.t < 300 &&
        Math.hypot(pt.x - prev.x, pt.y - prev.y) < 28 &&
        selectedIds.length === 0 &&
        !editingTextId
      ) {
        lastDoubleTapRef.current = null;
        const nextZoom = toggleDoubleTapZoom(pzRef.current.zoom);
        animateZoomTo(nextZoom, pt.x, pt.y);
        return;
      }
      lastDoubleTapRef.current = { x: pt.x, y: pt.y, t: now };

      // Bounce back gently if slightly over edge
      const bounds = getCurrentBounds(pzRef.current.zoom);
      if (
        pzRef.current.tx < bounds.minTx ||
        pzRef.current.tx > bounds.maxTx ||
        pzRef.current.ty < bounds.minTy ||
        pzRef.current.ty > bounds.maxTy
      ) {
        startInertiaLoop(0, 0);
      }
      return;
    }

    // Compute flick velocity over last ~90ms
    const now = performance.now();
    const recent = sess.samples.filter((s) => now - s.t <= 95);
    let vx = 0;
    let vy = 0;
    if (recent.length >= 2) {
      const first = recent[0];
      const last = recent[recent.length - 1];
      const dt = Math.max(8, last.t - first.t);
      vx = Math.max(-2.6, Math.min(2.6, (last.x - first.x) / dt));
      vy = Math.max(-2.6, Math.min(2.6, (last.y - first.y) / dt));
    }
    startInertiaLoop(vx, vy);
  };

  // Non-passive wheel zoom (Ctrl/Cmd + wheel) & smooth XY trackpad pan
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      stopAnimations();
      const rect = el.getBoundingClientRect();
      const fx = e.clientX - rect.left;
      const fy = e.clientY - rect.top;

      if (e.ctrlKey || e.metaKey) {
        const factor = Math.exp(-e.deltaY * 0.004);
        const nextZoom = clampRelativeZoom(pzRef.current.zoom * factor);
        const next = zoomAroundViewportPoint(pzRef.current, nextZoom, fx, fy, fitScale);
        const bounds = getCurrentBounds(next.zoom);
        const clamped = clampPanOffset(next.tx, next.ty, bounds);
        pzRef.current = { zoom: next.zoom, tx: clamped.tx, ty: clamped.ty };
        scheduleDomTransform();
        scheduleZoomSettle();
      } else {
        const bounds = getCurrentBounds(pzRef.current.zoom);
        const clamped = clampPanOffset(
          pzRef.current.tx - e.deltaX,
          pzRef.current.ty - e.deltaY,
          bounds
        );
        pzRef.current = { ...pzRef.current, tx: clamped.tx, ty: clamped.ty };
        scheduleDomTransform();
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [fitScale, getCurrentBounds, scheduleDomTransform, scheduleZoomSettle, stopAnimations]);

  // Commit page element mutations with Undo/Redo + IndexedDB persistence
  const handleCommitPageElements = useCallback(
    (pageId: string, nextElements: PageElement[]) => {
      const now = Date.now();
      setPagesHistory((h) => {
        const nextPages = h.present.map((pg) =>
          pg.id === pageId ? { ...pg, elements: nextElements, updatedAt: now } : pg
        );
        schedulePersistPages(nextPages);
        return pushHistory(h, nextPages);
      });
    },
    [schedulePersistPages]
  );

  const handleCommitPdfAnnotation = useCallback(
    (pageId: string, ann: PdfTextAnnotation) => {
      const now = Date.now();
      setPagesHistory((h) => {
        const nextPages = h.present.map((pg) =>
          pg.id === pageId
            ? { ...pg, pdfAnnotations: [...(pg.pdfAnnotations ?? []), ann], updatedAt: now }
            : pg
        );
        schedulePersistPages(nextPages);
        return pushHistory(h, nextPages);
      });
    },
    [schedulePersistPages]
  );

  const handleUpdatePdfAnnotation = useCallback(
    (pageId: string, annId: string, patch: Partial<PdfTextAnnotation>) => {
      const now = Date.now();
      setPagesHistory((h) => {
        const nextPages = h.present.map((pg) =>
          pg.id === pageId
            ? {
                ...pg,
                pdfAnnotations: (pg.pdfAnnotations ?? []).map((a) =>
                  a.id === annId ? { ...a, ...patch } : a
                ),
                updatedAt: now,
              }
            : pg
        );
        schedulePersistPages(nextPages);
        return pushHistory(h, nextPages);
      });
    },
    [schedulePersistPages]
  );

  const handleErasePdfAnnotation = useCallback(
    (pageId: string, annId: string) => {
      const now = Date.now();
      setPagesHistory((h) => {
        const nextPages = h.present.map((pg) =>
          pg.id === pageId
            ? {
                ...pg,
                pdfAnnotations: (pg.pdfAnnotations ?? []).filter((a) => a.id !== annId),
                updatedAt: now,
              }
            : pg
        );
        schedulePersistPages(nextPages);
        return pushHistory(h, nextPages);
      });
    },
    [schedulePersistPages]
  );

  const handleUpdateTextElement = useCallback(
    (pageId: string, textId: string, patch: Partial<TextElement>, recordUndo = false) => {
      const now = Date.now();
      setPagesHistory((h) => {
        const nextPages = h.present.map((pg) =>
          pg.id === pageId
            ? {
                ...pg,
                elements: pg.elements.map((el) =>
                  el.id === textId && el.type === 'text' ? { ...el, ...patch } : el
                ),
                updatedAt: now,
              }
            : pg
        );
        schedulePersistPages(nextPages);
        return recordUndo ? pushHistory(h, nextPages) : { ...h, present: nextPages };
      });
    },
    [schedulePersistPages]
  );

  const handleUpdateStickyElement = useCallback(
    (pageId: string, stickyId: string, patch: Partial<StickyElement>, recordUndo = false) => {
      const now = Date.now();
      setPagesHistory((h) => {
        const nextPages = h.present.map((pg) =>
          pg.id === pageId
            ? {
                ...pg,
                elements: pg.elements.map((el) =>
                  el.id === stickyId && el.type === 'sticky' ? { ...el, ...patch } : el
                ),
                updatedAt: now,
              }
            : pg
        );
        schedulePersistPages(nextPages);
        return recordUndo ? pushHistory(h, nextPages) : { ...h, present: nextPages };
      });
    },
    [schedulePersistPages]
  );

  const handleDeleteElement = useCallback(
    (pageId: string, elementId: string) => {
      const now = Date.now();
      setPagesHistory((h) => {
        const nextPages = h.present.map((pg) =>
          pg.id === pageId
            ? {
                ...pg,
                elements: pg.elements.filter((el) => el.id !== elementId),
                updatedAt: now,
              }
            : pg
        );
        schedulePersistPages(nextPages);
        return pushHistory(h, nextPages);
      });
      setSelectedIds((ids) => ids.filter((id) => id !== elementId));
      if (editingTextId === elementId) setEditingTextId(null);
      setShowTextColorWheel(false);
    },
    [schedulePersistPages, editingTextId]
  );

  const handleUndo = () => {
    if (!canUndo(pagesHistory)) return;
    triggerHaptic(6);
    const next = undoHistory(pagesHistory);
    setPagesHistory(next);
    setCurrentPageIdx((c) => Math.max(0, Math.min(c, next.present.length - 1)));
    const curFile = fileRef.current;
    if (curFile && next.present.map((p) => p.id).join(',') !== curFile.pageIds.join(',')) {
      const nextFile: StudyFile = {
        ...curFile,
        pageIds: next.present.map((p) => p.id),
        updatedAt: Date.now(),
      };
      setFile(nextFile);
      schedulePersistPages(next.present, nextFile);
    } else {
      schedulePersistPages(next.present);
    }
  };

  const handleRedo = () => {
    if (!canRedo(pagesHistory)) return;
    triggerHaptic(6);
    const next = redoHistory(pagesHistory);
    setPagesHistory(next);
    setCurrentPageIdx((c) => Math.max(0, Math.min(c, next.present.length - 1)));
    const curFile = fileRef.current;
    if (curFile && next.present.map((p) => p.id).join(',') !== curFile.pageIds.join(',')) {
      const nextFile: StudyFile = {
        ...curFile,
        pageIds: next.present.map((p) => p.id),
        updatedAt: Date.now(),
      };
      setFile(nextFile);
      schedulePersistPages(next.present, nextFile);
    } else {
      schedulePersistPages(next.present);
    }
  };

  const lockUnlockedElementsIfNeeded = useCallback(() => {
    const hasUnlocked = pagesRef.current.some((pg) => pg.elements.some((el) => !el.locked));
    if (!hasUnlocked) return;
    const now = Date.now();
    setPagesHistory((h) => {
      const nextPages = h.present.map((pg) =>
        pg.elements.some((el) => !el.locked)
          ? {
              ...pg,
              elements: pg.elements.map((el) => (el.locked ? el : { ...el, locked: true })),
              updatedAt: now,
            }
          : pg
      );
      schedulePersistPages(nextPages);
      return { ...h, present: nextPages };
    });
  }, [schedulePersistPages]);

  const handleDoneEditing = useCallback(() => {
    lockUnlockedElementsIfNeeded();
    setEditingTextId(null);
    setSelectedIds([]);
    setShowTextColorWheel(false);
    setActivePopover(null);
  }, [lockUnlockedElementsIfNeeded]);

  const handleStartReplaceImage = useCallback((pageId: string, imageElId: string) => {
    replacingTargetRef.current = { pageId, imageElId };
    replacePhotoInputRef.current?.click();
  }, []);

  const handleReplacePhotoFile = async (imgFile: File) => {
    const target = replacingTargetRef.current;
    replacingTargetRef.current = null;
    if (!target) return;
    const pg = pagesRef.current.find((p) => p.id === target.pageId);
    const existing = pg?.elements.find((e): e is ImageElement => e.id === target.imageElId && e.type === 'image');
    if (!pg || !existing) return;

    const { blob, width, height } = await readOriginalImageFile(imgFile);
    const newBlobId = `blob-img-${crypto.randomUUID().slice(0, 8)}`;
    await saveBlob(newBlobId, blob);

    const nextH = Math.max(48, Math.round(existing.w * (height / Math.max(1, width))));
    const nextElements = pg.elements.map((el) =>
      el.id === existing.id && el.type === 'image'
        ? {
            ...el,
            blobId: newBlobId,
            naturalW: width,
            naturalH: height,
            h: nextH,
            crop: null,
          }
        : el
    );
    handleCommitPageElements(pg.id, nextElements);
    showToast('Photo replaced at original quality');
  };

  const handleUpdateElementProps = useCallback(
    (pageId: string, elementId: string, patch: Partial<PageElement>, recordUndo = true) => {
      const now = Date.now();
      setPagesHistory((h) => {
        const nextPages = h.present.map((pg) =>
          pg.id === pageId
            ? {
                ...pg,
                elements: pg.elements.map((el) =>
                  el.id === elementId ? ({ ...el, ...patch } as PageElement) : el
                ),
                updatedAt: now,
              }
            : pg
        );
        schedulePersistPages(nextPages);
        return recordUndo ? pushHistory(h, nextPages) : { ...h, present: nextPages };
      });
    },
    [schedulePersistPages]
  );

  const handleShiftElementLayer = useCallback(
    (pageId: string, elementId: string, direction: 'forward' | 'back') => {
      const pg = pagesRef.current.find((p) => p.id === pageId);
      if (!pg) return;
      const maxZ = pg.elements.reduce((m, x) => Math.max(m, x.zIndex), 0);
      const minZ = pg.elements.reduce((m, x) => Math.min(m, x.zIndex), 1);
      handleUpdateElementProps(
        pageId,
        elementId,
        { zIndex: direction === 'forward' ? maxZ + 1 : minZ - 1 },
        true
      );
    },
    [handleUpdateElementProps]
  );

  const handleDuplicateElement = useCallback(
    (pageId: string, elementId: string) => {
      const pg = pagesRef.current.find((p) => p.id === pageId);
      const src = pg?.elements.find((e) => e.id === elementId);
      if (!pg || !src) return;
      const maxZ = pg.elements.reduce((m, x) => Math.max(m, x.zIndex), 0);
      let clone: PageElement;
      if (src.type === 'stroke') {
        clone = {
          ...src,
          id: `stk-${crypto.randomUUID().slice(0, 8)}`,
          points: src.points.map((pt) => ({ ...pt, x: pt.x + 20, y: pt.y + 20 })),
          zIndex: maxZ + 1,
          locked: true,
        };
      } else {
        clone = {
          ...src,
          id: `${src.type}-${crypto.randomUUID().slice(0, 8)}`,
          x: src.x + 20,
          y: src.y + 20,
          zIndex: maxZ + 1,
          locked: true,
        } as PageElement;
      }
      handleCommitPageElements(pg.id, [...pg.elements, clone]);
      setSelectedIds([clone.id]);
      setTool('edit');
    },
    [handleCommitPageElements]
  );

  const handleInsertSticky = () => {
    const targetPage = pages[currentPageIdx];
    if (!targetPage) return;
    const nextZ = targetPage.elements.reduce((m, el) => Math.max(m, el.zIndex), 0) + 1;
    const sticky: StickyElement = {
      id: `stk-note-${crypto.randomUUID().slice(0, 8)}`,
      type: 'sticky',
      x: Math.round(targetPage.width / 2 - 110),
      y: Math.round(targetPage.height / 3),
      w: 220,
      h: 170,
      rotation: 0,
      text: '',
      bgColor: STICKY_COLORS[0].hex,
      fontChip: 'sans',
      fontSize: 15,
      bold: false,
      italic: false,
      underline: false,
      align: 'left',
      color: '#111827',
      zIndex: nextZ,
      locked: true,
    };
    handleCommitPageElements(targetPage.id, [...targetPage.elements, sticky]);
    setSelectedIds([sticky.id]);
    setTool('edit');
    setActivePopover(null);
  };

  const handleInsertPhoto = async (imgFile: File) => {
    const targetPage = pages[currentPageIdx];
    if (!targetPage) return;
    const { blob, width, height } = await readOriginalImageFile(imgFile);
    const blobId = `blob-img-${crypto.randomUUID().slice(0, 8)}`;
    await saveBlob(blobId, blob);

    const scale = Math.min(1, 340 / Math.max(1, width), 340 / Math.max(1, height));
    const w = Math.max(80, Math.round(width * scale));
    const h = Math.max(80, Math.round(height * scale));
    const nextZ = targetPage.elements.reduce((m, el) => Math.max(m, el.zIndex), 0) + 1;

    const imgEl: ImageElement = {
      id: `el-img-${crypto.randomUUID().slice(0, 8)}`,
      type: 'image',
      blobId,
      x: Math.round((targetPage.width - w) / 2),
      y: Math.round((targetPage.height - h) / 2),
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
      zIndex: nextZ,
      locked: true,
    };
    handleCommitPageElements(targetPage.id, [...targetPage.elements, imgEl]);
    setSelectedIds([imgEl.id]);
    setTool('edit');
    setActivePopover(null);
  };

  const handleInsertShape = (shapeKind: ShapeKind) => {
    const targetPage = pages[currentPageIdx];
    if (!targetPage) return;
    const nextZ = targetPage.elements.reduce((m, el) => Math.max(m, el.zIndex), 0) + 1;
    const isLight = Boolean(targetPage.pdfBlobId) || targetPage.paperColor !== 'dark';
    const col = isLight && activeColor.toLowerCase() === '#ffffff' ? '#111827' : activeColor;
    const w = shapeKind === 'line' || shapeKind === 'arrow' ? 180 : 160;
    const h = shapeKind === 'line' || shapeKind === 'arrow' ? 40 : 120;
    const shapeEl: ShapeElement = {
      id: `shp-${crypto.randomUUID().slice(0, 8)}`,
      type: 'shape',
      shapeKind,
      x: Math.round((targetPage.width - w) / 2),
      y: Math.round(targetPage.height * 0.35),
      w,
      h,
      rotation: 0,
      color: col,
      strokeWidth: Math.max(2, penWidth),
      opacity: 1,
      zIndex: nextZ,
      locked: true,
    };
    handleCommitPageElements(targetPage.id, [...targetPage.elements, shapeEl]);
    setSelectedIds([shapeEl.id]);
    setTool('edit');
    setActivePopover(null);
  };

  const handlePdfCopyText = useCallback(
    (text: string) => {
      try {
        navigator.clipboard?.writeText(text)?.catch(() => undefined);
      } catch {
        // Ignore clipboard permissions on HTTP/iframe
      }
      setClipboardItem({ kind: 'text', text });
      showToast('Copied text — Paste in any notebook');
    },
    [setClipboardItem, showToast]
  );

  const handlePdfCutTextToNotebook = useCallback((text: string) => {
    setPendingSheetItem({ kind: 'text', text });
  }, []);

  const handlePdfCopyArea = useCallback(
    async (rect: PageRect, pageNumber: number, openSheet: boolean) => {
      const srcPage =
        pagesRef.current.find((p) => (p.pdfPageNumber ?? p.order + 1) === pageNumber) ??
        pagesRef.current[currentPageIdxRef.current];
      if (!srcPage?.pdfBlobId || !srcPage.pdfPageNumber) return;
      try {
        const { blob, width, height } = await renderPdfCropToBlob(
          srcPage.pdfBlobId,
          srcPage.pdfPageNumber,
          srcPage.width,
          srcPage.height,
          rect,
          srcPage.rotationDeg ?? 0
        );
        const item: EditorClipboardItem = { kind: 'image', blob, width, height };
        if (openSheet) {
          setPendingSheetItem(item);
        } else {
          setClipboardItem(item);
          showToast('Copied picture — Paste in any notebook');
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to capture PDF region');
      }
    },
    [setClipboardItem, showToast]
  );

  const handlePdfCopyAreaToNotebook = useCallback(
    (rect: PageRect, pageNumber: number) => handlePdfCopyArea(rect, pageNumber, true),
    [handlePdfCopyArea]
  );

  const handlePdfCopyAreaToClipboard = useCallback(
    (rect: PageRect, pageNumber: number) => handlePdfCopyArea(rect, pageNumber, false),
    [handlePdfCopyArea]
  );

  const handleStartEditTextEl = useCallback((el: TextElement | null) => {
    setEditingTextId(el?.id ?? null);
  }, []);

  const handlePasteClipboardHere = useCallback(async () => {
    const item = clipboardItem;
    const targetPage = pagesRef.current[currentPageIdxRef.current];
    if (!item || !targetPage) return;

    const nextZ = targetPage.elements.reduce((m, el) => Math.max(m, el.zIndex), 0) + 1;
    const offsetBump = (targetPage.elements.length % 5) * 16;
    const isDarkPaper = targetPage.paperColor === 'dark' && !targetPage.pdfBlobId;

    if (item.kind === 'text') {
      const boxW = Math.min(440, Math.max(220, targetPage.width - 96));
      const estLines = Math.max(2, Math.ceil(item.text.length / 42));
      const boxH = Math.min(340, Math.max(68, estLines * 24 + 24));
      const newText: TextElement = {
        id: `txt-${crypto.randomUUID().slice(0, 8)}`,
        type: 'text',
        x: Math.round(Math.max(28, (targetPage.width - boxW) / 2 + offsetBump)),
        y: Math.round(Math.max(48, 84 + offsetBump * 1.5)),
        w: boxW,
        h: boxH,
        rotation: 0,
        text: item.text,
        fontChip: 'sans',
        fontSize: 16,
        bold: false,
        italic: false,
        underline: false,
        align: 'left',
        color: isDarkPaper ? '#F5F5F7' : '#111827',
        bgColor: isDarkPaper ? '#27272A' : '#FEF3C7',
        preset: 'body',
        zIndex: nextZ,
        locked: true,
      };
      handleCommitPageElements(targetPage.id, [...targetPage.elements, newText]);
      setSelectedIds([newText.id]);
      setTool('edit');
      showToast('Pasted text box');
    } else {
      const blobId = `blob-clip-${crypto.randomUUID().slice(0, 8)}`;
      await saveBlob(blobId, item.blob);
      const fitScale = Math.min(
        1,
        (targetPage.width - 120) / Math.max(1, item.width),
        (targetPage.height * 0.45) / Math.max(1, item.height)
      );
      const w = Math.max(80, Math.round(item.width * fitScale));
      const h = Math.max(60, Math.round(item.height * fitScale));
      const newImg: ImageElement = {
        id: `el-img-${crypto.randomUUID().slice(0, 8)}`,
        type: 'image',
        blobId,
        x: Math.round(Math.max(28, (targetPage.width - w) / 2 + offsetBump)),
        y: Math.round(Math.max(48, 96 + offsetBump * 1.5)),
        w,
        h,
        naturalW: item.width,
        naturalH: item.height,
        rotation: 0,
        crop: null,
        aspectLocked: true,
        flipX: false,
        flipY: false,
        opacity: 1,
        brightness: 100,
        contrast: 100,
        zIndex: nextZ,
        locked: true,
      };
      handleCommitPageElements(targetPage.id, [...targetPage.elements, newImg]);
      setSelectedIds([newImg.id]);
      setTool('edit');
      showToast('Pasted picture');
    }
  }, [clipboardItem, handleCommitPageElements, showToast]);

  useEffect(() => {
    const onPasteKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'v') {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        if (clipboardItem) {
          e.preventDefault();
          void handlePasteClipboardHere();
        }
      }
    };
    window.addEventListener('keydown', onPasteKey);
    return () => window.removeEventListener('keydown', onPasteKey);
  }, [clipboardItem, handlePasteClipboardHere]);

  const handleInsertPagesAt = (atIndex: number, inserted: StudyPage[]) => {
    if (!file || inserted.length === 0) return;
    const now = Date.now();
    const clampedIdx = Math.max(0, Math.min(pages.length, atIndex));
    const nextPages = insertPagesAt(pages, clampedIdx, inserted, now);
    const nextFile: StudyFile = {
      ...file,
      pageIds: nextPages.map((p) => p.id),
      updatedAt: now,
    };
    setFile(nextFile);
    setPagesHistory((h) => pushHistory(h, nextPages));
    schedulePersistPages(nextPages, nextFile);
    setShowPageManager(false);
    requestAnimationFrame(() => {
      if (readingModeRef.current === 'pageTurn') {
        pageTurnStageRef.current?.turnToPage(clampedIdx);
      } else {
        scrollToPage(clampedIdx, true);
      }
    });
  };

  const handleAddBlankPageAtEnd = () => {
    if (!file || pages.length === 0) return;
    const templateSrc = pages[pages.length - 1];
    const now = Date.now();
    const blank: StudyPage = {
      id: `pg-${crypto.randomUUID().slice(0, 8)}`,
      fileId: file.id,
      order: pages.length,
      width: templateSrc.width,
      height: templateSrc.height,
      template: templateSrc.pdfBlobId ? file.template : templateSrc.template,
      paperColor: templateSrc.pdfBlobId ? file.paperColor : templateSrc.paperColor,
      sizeId: templateSrc.sizeId,
      elements: [],
      pdfAnnotations: [],
      updatedAt: now,
    };
    handleInsertPagesAt(pages.length, [blank]);
  };

  const handleRotatePage = (idx: number) => {
    const src = pages[idx];
    if (!file || !src) return;
    const nextRot = ((src.rotationDeg ?? 0) + 90) % 360;
    const now = Date.now();
    const rotatedPage: StudyPage = {
      ...src,
      width: src.height,
      height: src.width,
      rotationDeg: nextRot,
      elements: src.elements.map((el) =>
        el.type === 'image' && !el.blobId.startsWith('blob-clip-')
          ? {
              ...el,
              rotation: (el.rotation + 90) % 360,
              x: Math.max(
                12,
                Math.min(Math.max(12, src.height - el.w - 12), Math.round((src.height - el.w) / 2))
              ),
              y: Math.max(
                12,
                Math.min(Math.max(12, src.width - el.h - 12), Math.round((src.width - el.h) / 2))
              ),
            }
          : el
      ),
      updatedAt: now,
    };
    const nextPages = pages.map((p, i) => (i === idx ? rotatedPage : p));
    setPagesHistory((h) => pushHistory(h, nextPages));
    schedulePersistPages(nextPages);
  };

  const handleDuplicatePage = (idx: number) => {
    if (!file || !pages[idx]) return;
    const now = Date.now();
    const nextPages = duplicatePageAt(
      pages,
      idx,
      `pg-${crypto.randomUUID().slice(0, 8)}`,
      `cp-${crypto.randomUUID().slice(0, 4)}`,
      now
    );
    const nextFile: StudyFile = { ...file, pageIds: nextPages.map((p) => p.id), updatedAt: now };
    setFile(nextFile);
    setPagesHistory((h) => pushHistory(h, nextPages));
    schedulePersistPages(nextPages, nextFile);
    showToast(`Duplicated Page ${idx + 1}`);
  };

  const handleExtractPage = async (idx: number) => {
    const src = pages[idx];
    if (!file || !src) return;
    try {
      const now = Date.now();
      const extractedFileId = `file-${crypto.randomUUID().slice(0, 8)}`;
      const extractedPageId = `pg-${crypto.randomUUID().slice(0, 8)}`;

      let clonedPdfBlobId: string | undefined;
      if (src.pdfBlobId) {
        const pdfBlob = await loadBlob(src.pdfBlobId);
        if (pdfBlob) {
          clonedPdfBlobId = `blob-pdf-${crypto.randomUUID().slice(0, 8)}`;
          await saveBlob(clonedPdfBlobId, pdfBlob);
        }
      }

      let clonedBgBlobId: string | undefined;
      if (src.bgImageBlobId) {
        const bgBlob = await loadBlob(src.bgImageBlobId);
        if (bgBlob) {
          clonedBgBlobId = `blob-bg-${crypto.randomUUID().slice(0, 8)}`;
          await saveBlob(clonedBgBlobId, bgBlob);
        }
      }

      const clonedElements = await Promise.all(
        src.elements.map(async (el) => {
          if (el.type === 'image') {
            const imgBlob = await loadBlob(el.blobId);
            if (imgBlob) {
              const nextImgId = `blob-img-${crypto.randomUUID().slice(0, 8)}`;
              await saveBlob(nextImgId, imgBlob);
              return { ...el, id: `${el.id}-ext`, blobId: nextImgId };
            }
          }
          return { ...el, id: `${el.id}-ext` };
        })
      );

      const extractedPage: StudyPage = {
        ...src,
        id: extractedPageId,
        fileId: extractedFileId,
        order: 0,
        pdfBlobId: clonedPdfBlobId,
        bgImageBlobId: clonedBgBlobId,
        elements: clonedElements,
        pdfAnnotations: (src.pdfAnnotations ?? []).map((a) => ({ ...a, id: `${a.id}-ext` })),
        updatedAt: now,
      };

      const extractedFile: StudyFile = {
        id: extractedFileId,
        projectId: file.projectId,
        topicId: file.topicId,
        title: `${file.title} (Page ${idx + 1})`,
        kind: src.pdfPageNumber ? 'pdf' : file.kind === 'photo' ? 'photo' : 'notebook',
        archived: false,
        pageIds: [extractedPageId],
        activePageId: extractedPageId,
        pdfBlobId: clonedPdfBlobId,
        originalBlobId: clonedPdfBlobId,
        originalFormat: src.pdfPageNumber ? 'pdf' : 'notebook',
        dominantColorHex: file.dominantColorHex,
        template: src.template,
        paperColor: src.paperColor,
        sizeId: src.sizeId,
        lastOpenedAt: now,
        createdAt: now,
        updatedAt: now,
      };

      await db.transaction('rw', [db.files, db.pages], async () => {
        await db.pages.put(extractedPage);
        await db.files.put(extractedFile);
      });
      await useAppStore.getState().refreshAll();
      showToast(`Extracted Page ${idx + 1} as "${extractedFile.title}"`);
    } catch {
      showToast('Failed to extract page');
    }
  };

  const handleDeletePage = (idx: number) => {
    if (!file || pages.length <= 1) return;
    const nextPages = removePageAt(pages, idx);
    const nextFile: StudyFile = { ...file, pageIds: nextPages.map((p) => p.id), updatedAt: Date.now() };
    setFile(nextFile);
    setPagesHistory((h) => pushHistory(h, nextPages));
    schedulePersistPages(nextPages, nextFile);
    setCurrentPageIdx((c) => Math.min(c, nextPages.length - 1));
    showToast(`Removed Page ${idx + 1} (tap Undo to restore)`);
  };

  const handleMovePage = (fromIdx: number, toIdx: number) => {
    if (!file || toIdx < 0 || toIdx >= pages.length) return;
    const nextPages = movePageBetween(pages, fromIdx, toIdx);
    const nextFile: StudyFile = { ...file, pageIds: nextPages.map((p) => p.id), updatedAt: Date.now() };
    setFile(nextFile);
    setPagesHistory((h) => pushHistory(h, nextPages));
    schedulePersistPages(nextPages, nextFile);
  };

  const handleRunOcrOnPage = async (pg: StudyPage) => {
    let sourceCanvas: HTMLCanvasElement | null = null;
    try {
      if (pg.pdfBlobId && pg.pdfPageNumber) {
        const entry = await renderPdfPageToBitmap(
          pg.pdfBlobId,
          pg.pdfPageNumber,
          pg.width,
          pg.height,
          1.5,
          pg.rotationDeg ?? 0
        );
        if (entry) {
          sourceCanvas = document.createElement('canvas');
          sourceCanvas.width = entry.width;
          sourceCanvas.height = entry.height;
          const ctx = sourceCanvas.getContext('2d');
          ctx?.drawImage(entry.bitmap, 0, 0);
        }
      } else {
        const primaryImage = pg.elements.find((el): el is ImageElement => el.type === 'image');
        const targetBlobId = pg.bgImageBlobId ?? primaryImage?.blobId;
        if (targetBlobId) {
          const imgBlob = await loadBlob(targetBlobId);
          if (imgBlob) {
            const bmp = await createImageBitmap(imgBlob);
            try {
              const scale = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
              sourceCanvas = document.createElement('canvas');
              sourceCanvas.width = Math.max(1, Math.round(bmp.width * scale));
              sourceCanvas.height = Math.max(1, Math.round(bmp.height * scale));
              const ctx = sourceCanvas.getContext('2d');
              ctx?.drawImage(bmp, 0, 0, sourceCanvas.width, sourceCanvas.height);
            } finally {
              bmp.close();
            }
          }
        }
      }

      if (!sourceCanvas) {
        showToast('Add or scan a page image to run OCR');
        return;
      }
      const text = await runOnDeviceOCR(sourceCanvas);
      const nextPages = pages.map((p) => (p.id === pg.id ? { ...p, ocrText: text, updatedAt: Date.now() } : p));
      setPagesHistory((h) => ({ ...h, present: nextPages }));
      schedulePersistPages(nextPages);
      showToast(text ? 'OCR text indexed for search' : 'No text detected');
    } catch {
      showToast('OCR requires cached language data or connectivity');
    } finally {
      if (sourceCanvas) {
        sourceCanvas.width = 0;
        sourceCanvas.height = 0;
      }
    }
  };

  const handleOpenExportSheet = (tryShare = false) => {
    if (!file) return;
    setShowMoreMenu(false);
    setConfirmResetOriginal(false);
    setExportTryShare(tryShare);
    setShowExportSheet(true);
  };

  const handleResetToOriginal = async () => {
    if (!file) return;
    setConfirmResetOriginal(false);
    setShowMoreMenu(false);
    const now = Date.now();
    try {
      let restoredPages: StudyPage[] = [];

      if (file.pdfBlobId) {
        const proxy = await loadPdfProxy(file.pdfBlobId);
        const numPages = proxy?.numPages ?? pages.length;
        for (let i = 1; i <= numPages; i++) {
          let w = 816;
          let h = 1056;
          let pdfTextContent = '';
          if (proxy) {
            const p = await proxy.getPage(i);
            const vp = p.getViewport({ scale: 1 });
            h = Math.max(420, Math.round((vp.height / Math.max(1, vp.width)) * w));
            try {
              const extracted = await extractPdfPageText(file.pdfBlobId, i, w, h, 0);
              pdfTextContent = extracted.fullText;
            } catch {
              // Ignore
            }
          }
          restoredPages.push({
            id: pages[i - 1]?.id ?? `pg-${crypto.randomUUID().slice(0, 8)}`,
            fileId: file.id,
            order: i - 1,
            width: w,
            height: h,
            template: 'blank',
            paperColor: 'white',
            sizeId: 'letter',
            rotationDeg: 0,
            pdfPageNumber: i,
            pdfBlobId: file.pdfBlobId,
            sourceSlideNumber: file.originalFormat === 'pptx' ? i : undefined,
            sourceSectionIndex: file.originalFormat === 'docx' ? i - 1 : undefined,
            elements: [],
            pdfAnnotations: [],
            pdfTextContent,
            updatedAt: now,
          });
        }
      } else if (file.kind === 'photo' && (file.originalFileMeta?.length ?? 0) > 0) {
        restoredPages = file.originalFileMeta!.map((meta, idx) => {
          const pageW = 816;
          const pageH = 1056;
          const fitScale = Math.min(
            (pageW - 80) / Math.max(1, meta.width),
            (pageH - 100) / Math.max(1, meta.height)
          );
          const imgW = Math.round(meta.width * fitScale);
          const imgH = Math.round(meta.height * fitScale);
          return {
            id: pages[idx]?.id ?? `pg-${crypto.randomUUID().slice(0, 8)}`,
            fileId: file.id,
            order: idx,
            width: pageW,
            height: pageH,
            template: 'blank',
            paperColor: 'white',
            sizeId: 'letter',
            elements: [
              {
                id: `el-img-${crypto.randomUUID().slice(0, 8)}`,
                type: 'image',
                blobId: meta.blobId,
                x: Math.round((pageW - imgW) / 2),
                y: Math.round((pageH - imgH) / 2),
                w: imgW,
                h: imgH,
                naturalW: meta.width,
                naturalH: meta.height,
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
            pdfAnnotations: [],
            updatedAt: now,
          };
        });
      } else {
        restoredPages = pages.map((pg, idx) => ({
          ...pg,
          order: idx,
          rotationDeg: 0,
          elements:
            file.kind === 'photo'
              ? pg.elements
                  .filter((el): el is ImageElement => el.type === 'image')
                  .map((el) => ({
                    ...el,
                    rotation: 0,
                    crop: null,
                    flipX: false,
                    flipY: false,
                    brightness: 100,
                    contrast: 100,
                  }))
              : [],
          pdfAnnotations: [],
          updatedAt: now,
        }));
      }

      const oldIds = new Set(pages.map((p) => p.id));
      const nextIds = new Set(restoredPages.map((p) => p.id));
      for (const oid of oldIds) {
        if (!nextIds.has(oid)) await db.pages.delete(oid);
      }
      const nextFile: StudyFile = {
        ...file,
        pageIds: restoredPages.map((p) => p.id),
        updatedAt: now,
      };
      setFile(nextFile);
      setSelectedIds([]);
      setEditingTextId(null);
      setPagesHistory((h) => pushHistory(h, restoredPages));
      schedulePersistPages(restoredPages, nextFile);
      await flushPersistNow();
      showToast('Restored to original');
    } catch {
      showToast('Could not reset file');
    }
  };

  // Active formatting target: either actively editing Text box OR single selected Text box / Sticky note
  const activeFormatTarget = useMemo(() => {
    const targetId = editingTextId || (selectedIds.length === 1 ? selectedIds[0] : null);
    if (!targetId) return null;
    for (const pg of pages) {
      const found = pg.elements.find(
        (el): el is TextElement | StickyElement =>
          el.id === targetId && (el.type === 'text' || el.type === 'sticky')
      );
      if (found) return { pageId: pg.id, el: found };
    }
    return null;
  }, [editingTextId, selectedIds, pages]);

  // Single selected Stroke or Shape inspector in Edit tool
  const activeEditElementTarget = useMemo(() => {
    if (activeFormatTarget || tool !== 'edit' || selectedIds.length !== 1) return null;
    const targetId = selectedIds[0];
    for (const pg of pages) {
      const found = pg.elements.find(
        (el): el is StrokeElement | ShapeElement =>
          el.id === targetId && (el.type === 'stroke' || el.type === 'shape')
      );
      if (found) return { pageId: pg.id, el: found };
    }
    return null;
  }, [activeFormatTarget, tool, selectedIds, pages]);

  const applyActiveColor = useCallback(
    (nextHex: string) => {
      setActiveColor(nextHex);
      void db.settings.update('app', { lastColor: nextHex });
      if (activeFormatTarget) {
        if (activeFormatTarget.el.type === 'text') {
          handleUpdateTextElement(activeFormatTarget.pageId, activeFormatTarget.el.id, { color: nextHex }, true);
        } else {
          handleUpdateStickyElement(activeFormatTarget.pageId, activeFormatTarget.el.id, { color: nextHex }, true);
        }
      } else if (activeEditElementTarget) {
        handleUpdateElementProps(activeEditElementTarget.pageId, activeEditElementTarget.el.id, { color: nextHex }, true);
      }
    },
    [activeFormatTarget, activeEditElementTarget, handleUpdateTextElement, handleUpdateStickyElement, handleUpdateElementProps]
  );

  const handleToolTap = (nextTool: EditorTool) => {
    triggerHaptic(6);
    setEditingTextId(null);
    setShowTextColorWheel(false);
    if (tool === nextTool) {
      if (nextTool === 'pen') setActivePopover((p) => (p === 'pen' ? null : 'pen'));
      else if (nextTool === 'smartPen') setActivePopover((p) => (p === 'smartPen' ? null : 'smartPen'));
      else if (nextTool === 'eraser') setActivePopover((p) => (p === 'eraser' ? null : 'eraser'));
      else if (nextTool === 'text') setActivePopover((p) => (p === 'textMenu' ? null : 'textMenu'));
      else setActivePopover(null);
    } else {
      lockUnlockedElementsIfNeeded();
      setTool(nextTool);
      if (nextTool === 'text') {
        setActivePopover('textMenu');
      } else {
        setActivePopover(null);
      }
      if (nextTool !== 'select' && nextTool !== 'edit' && nextTool !== 'text') setSelectedIds([]);
    }
  };

  if (!file) return null;

  const formatTargetIsText = activeFormatTarget?.el.type === 'text';
  const formatEl = activeFormatTarget?.el;
  const formatFontSize = formatEl
    ? Number.isFinite(formatEl.fontSize)
      ? formatEl.fontSize
      : formatEl.type === 'text'
        ? 18
        : 15
    : 18;
  const formatFontChip = formatEl ? (formatEl.type === 'text' ? formatEl.fontChip : formatEl.fontChip ?? 'sans') : 'sans';
  const formatBold = formatEl ? Boolean(formatEl.bold) : false;
  const formatItalic = formatEl ? Boolean(formatEl.italic) : false;
  const formatUnderline = formatEl ? Boolean(formatEl.underline) : false;
  const formatAlign = formatEl ? (formatEl.align ?? 'left') : 'left';
  const formatTextColor = formatEl ? (formatEl.color ?? '#111827') : '#111827';
  const formatBgColor = formatEl ? (formatEl.bgColor ?? 'transparent') : 'transparent';

  return (
    <div className="fixed inset-0 z-40 bg-transparent flex flex-col overflow-hidden">
      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleInsertPhoto(f);
          e.target.value = '';
        }}
      />
      <input
        ref={replacePhotoInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleReplacePhotoFile(f);
          e.target.value = '';
        }}
      />

      {/* Editor Top Bar */}
      <header className="h-14 px-2.5 sm:px-4 sn-glass-strong border-b border-black/10 dark:border-white/[0.1] flex items-center justify-between gap-2 shrink-0 pt-safe z-30">
        <button
          type="button"
          aria-label="Back to workspace"
          onClick={() => void handleCloseEditor()}
          className="min-w-[44px] min-h-[44px] flex items-center justify-center sn-text active:scale-95 transition"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>

        <button
          type="button"
          onClick={() => setShowPageManager(true)}
          className="min-w-0 flex-1 text-center rounded-xl py-0.5 hover:bg-black/5 dark:hover:bg-white/[0.06] transition"
        >
          <p className="text-[14px] font-semibold sn-text truncate">{file.title}</p>
          <p data-testid="editor-status" className="text-[11px] sn-text-subtle tabular-nums whitespace-nowrap truncate">
            {currentPageIdx + 1} / {pages.length} · {displayZoomPct}% · {saveStatus}
          </p>
        </button>

        <div className="flex items-center gap-0.5 relative">
          {/* Scroll / Page Turn Reading Mode Switch */}
          <div
            data-testid="reading-mode-switch"
            className="flex items-center rounded-full sn-glass p-0.5 mr-0.5 shrink-0"
          >
            <button
              type="button"
              aria-label="Scroll mode"
              title="Scroll reading mode"
              aria-pressed={readingMode === 'scroll'}
              data-testid="mode-scroll-btn"
              onClick={() => handleSwitchReadingMode('scroll')}
              className={`h-8 px-2 md:px-2.5 rounded-full flex items-center gap-1 text-[11px] font-semibold transition ${
                readingMode === 'scroll' ? 'sn-glass-pill-active' : 'sn-text-muted'
              }`}
            >
              <ScrollText className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Scroll</span>
            </button>
            <button
              type="button"
              aria-label="Page turn mode"
              title="Page turn reading mode"
              aria-pressed={readingMode === 'pageTurn'}
              data-testid="mode-pageturn-btn"
              onClick={() => handleSwitchReadingMode('pageTurn')}
              className={`h-8 px-2 md:px-2.5 rounded-full flex items-center gap-1 text-[11px] font-semibold transition ${
                readingMode === 'pageTurn' ? 'sn-glass-pill-active' : 'sn-text-muted'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Page turn</span>
            </button>
          </div>

          <button
            type="button"
            aria-label="Undo"
            disabled={!canUndo(pagesHistory)}
            onClick={handleUndo}
            className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl flex items-center justify-center sn-text disabled:opacity-30 hover:bg-black/5 dark:hover:bg-white/[0.08]"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            aria-label="Redo"
            disabled={!canRedo(pagesHistory)}
            onClick={handleRedo}
            className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl flex items-center justify-center sn-text disabled:opacity-30 hover:bg-black/5 dark:hover:bg-white/[0.08]"
          >
            <Redo2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            data-testid="finger-mode-toggle"
            aria-label={
              fingerDraws
                ? 'Finger draws'
                : readingMode === 'pageTurn'
                  ? 'Finger turns pages'
                  : 'Palm rejection on'
            }
            title={
              fingerDraws
                ? 'Finger draws (tap to switch to Finger turns pages)'
                : readingMode === 'pageTurn'
                  ? 'Finger turns pages (stylus draws)'
                  : 'Finger pans (palm rejection)'
            }
            onClick={() => {
              triggerHaptic(8);
              setFingerDraws((v) => !v);
            }}
            className={`h-9 sm:h-10 px-2 rounded-xl flex items-center gap-1 justify-center transition ${
              fingerDraws
                ? 'bg-amber-500/20 text-amber-600 dark:text-amber-400'
                : 'sn-text-muted hover:bg-black/5 dark:hover:bg-white/[0.08]'
            }`}
          >
            <Fingerprint className="w-4 h-4" />
            {(stylusDetected || readingMode === 'pageTurn') && (
              <span className="hidden lg:inline text-[11px] font-medium whitespace-nowrap">
                {fingerDraws ? 'Finger draws' : 'Finger turns pages'}
              </span>
            )}
          </button>
          <button
            type="button"
            aria-label="Page manager"
            data-testid="page-manager-btn"
            onClick={() => setShowPageManager(true)}
            className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl flex items-center justify-center sn-text-muted hover:opacity-90 hover:bg-black/5 dark:hover:bg-white/[0.08]"
          >
            <Layers className="w-4 h-4" />
          </button>
          <button
            type="button"
            aria-label="More editor actions"
            data-testid="more-editor-actions-btn"
            onClick={() => setShowMoreMenu((v) => !v)}
            className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl flex items-center justify-center sn-text-muted hover:opacity-90 hover:bg-black/5 dark:hover:bg-white/[0.08]"
          >
            <MoreHorizontal className="w-5 h-5" />
          </button>

          {showMoreMenu && (
            <>
              <div
                aria-hidden="true"
                onClick={() => {
                  setShowMoreMenu(false);
                  setConfirmResetOriginal(false);
                }}
                className="fixed inset-0 z-40"
              />
              <div className="absolute right-0 top-12 w-60 rounded-[18px] sn-glass-strong p-1.5 shadow-2xl z-50">
              <button
                type="button"
                data-testid="menu-export-file-btn"
                onClick={() => handleOpenExportSheet(false)}
                className="w-full min-h-[40px] px-3 rounded-xl flex items-center gap-2.5 text-[13px] sn-text hover:bg-black/5 dark:hover:bg-white/[0.08]"
              >
                <Download className="w-4 h-4 text-amber-500" />
                Export…
              </button>
              <button
                type="button"
                data-testid="menu-share-file-btn"
                onClick={() => handleOpenExportSheet(true)}
                className="w-full min-h-[40px] px-3 rounded-xl flex items-center gap-2.5 text-[13px] sn-text hover:bg-black/5 dark:hover:bg-white/[0.08]"
              >
                <Share2 className="w-4 h-4 text-sky-500" />
                Share…
              </button>
              <button
                type="button"
                data-testid="menu-insert-page-btn"
                onClick={() => {
                  setShowMoreMenu(false);
                  setInsertAtIndex(currentPageIdx + 1);
                }}
                className="w-full min-h-[40px] px-3 rounded-xl flex items-center gap-2.5 text-[13px] sn-text hover:bg-black/5 dark:hover:bg-white/[0.08]"
              >
                <Layers className="w-4 h-4 text-amber-500" />
                Insert page here…
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowMoreMenu(false);
                  handleInsertSticky();
                }}
                className="w-full min-h-[40px] px-3 rounded-xl flex items-center gap-2.5 text-[13px] sn-text hover:bg-black/5 dark:hover:bg-white/[0.08]"
              >
                <StickyNote className="w-4 h-4 text-amber-400" />
                Add Sticky Note
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowMoreMenu(false);
                  photoInputRef.current?.click();
                }}
                className="w-full min-h-[40px] px-3 rounded-xl flex items-center gap-2.5 text-[13px] sn-text hover:bg-black/5 dark:hover:bg-white/[0.08]"
              >
                <ImagePlus className="w-4 h-4 text-emerald-500" />
                Insert Photo
              </button>
              {clipboardItem && (
                <button
                  type="button"
                  onClick={() => {
                    setShowMoreMenu(false);
                    void handlePasteClipboardHere();
                  }}
                  className="w-full min-h-[40px] px-3 rounded-xl flex items-center gap-2.5 text-[13px] font-medium text-amber-600 dark:text-amber-400 hover:bg-black/5 dark:hover:bg-white/[0.08]"
                >
                  <ClipboardPaste className="w-4 h-4" />
                  Paste ({clipboardItem.kind === 'text' ? 'Text' : 'Image'})
                </button>
              )}

              <div className="my-1 border-t border-black/10 dark:border-white/[0.08]" />
              {!confirmResetOriginal ? (
                <button
                  type="button"
                  onClick={() => setConfirmResetOriginal(true)}
                  className="w-full min-h-[40px] px-3 rounded-xl flex items-center gap-2.5 text-[13px] text-rose-500 hover:bg-rose-500/10"
                >
                  <RotateCcw className="w-4 h-4" />
                  Reset to original
                </button>
              ) : (
                <div className="px-2 py-1.5 space-y-1.5">
                  <p className="text-[11px] text-rose-500">Remove all edits on this file?</p>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => setConfirmResetOriginal(false)}
                      className="h-8 rounded-lg sn-glass text-[12px] sn-text"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleResetToOriginal()}
                      className="h-8 rounded-lg bg-rose-500 text-white text-[12px] font-semibold"
                    >
                      Reset
                    </button>
                  </div>
                </div>
              )}

              <div className="my-1 border-t border-black/10 dark:border-white/[0.08]" />
              <div className="flex items-center justify-between px-2 py-1">
                <button
                  type="button"
                  aria-label="Zoom out"
                  onClick={() => {
                    if (readingMode === 'pageTurn') {
                      const z = pageTurnStageRef.current?.getZoom() ?? settledZoom;
                      pageTurnStageRef.current?.animateZoomTo(Math.max(PAN_ZOOM_MIN, z - 0.5));
                    } else {
                      animateZoomTo(Math.max(PAN_ZOOM_MIN, pzRef.current.zoom - 0.5));
                    }
                  }}
                  className="w-9 h-9 rounded-lg flex items-center justify-center sn-text-muted hover:bg-black/5 dark:hover:bg-white/[0.08]"
                >
                  <ZoomOut className="w-4 h-4" />
                </button>
                <button
                  ref={zoomMenuBtnRef}
                  type="button"
                  onClick={() => {
                    if (readingMode === 'pageTurn') {
                      pageTurnStageRef.current?.resetZoom();
                    } else {
                      animateZoomTo(PAN_ZOOM_MIN);
                    }
                  }}
                  className="text-[12px] font-medium sn-text tabular-nums px-2"
                >
                  {displayZoomPct}%
                </button>
                <button
                  type="button"
                  aria-label="Zoom in"
                  onClick={() => {
                    if (readingMode === 'pageTurn') {
                      const z = pageTurnStageRef.current?.getZoom() ?? settledZoom;
                      pageTurnStageRef.current?.animateZoomTo(Math.min(PAN_ZOOM_MAX, z + 0.5));
                    } else {
                      animateZoomTo(Math.min(PAN_ZOOM_MAX, pzRef.current.zoom + 0.5));
                    }
                  }}
                  className="w-9 h-9 rounded-lg flex items-center justify-center sn-text-muted hover:bg-black/5 dark:hover:bg-white/[0.08]"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
              </div>
              </div>
            </>
          )}
        </div>
      </header>

      {/* Main Stage: Realistic Page-Turn Book View OR Continuous Scroll Stage */}
      {readingMode === 'pageTurn' ? (
        <PageTurnStage
          ref={pageTurnStageRef}
          file={file}
          pages={pages}
          currentPageIdx={currentPageIdx}
          direction={settings.pageTurnDirection ?? 'ltr'}
          simpleMode={Boolean(settings.performanceMode) || reducedMotion || blurDegraded}
          soundEnabled={Boolean(settings.pageTurnSoundEnabled)}
          hapticsEnabled={settings.pageTurnHapticsEnabled !== false}
          viewVersion={viewVersion}
          isGesturingRef={isGesturingRef}
          tool={tool}
          activeColor={activeColor}
          penWidth={penWidth}
          smartPen={smartPen}
          eraserMode={eraserMode}
          fingerDraws={fingerDraws}
          selectedIds={selectedIds}
          editingTextId={editingTextId}
          onSelectIds={setSelectedIds}
          onStartEditText={handleStartEditTextEl}
          onCommitPageElements={handleCommitPageElements}
          onCommitPdfAnnotation={handleCommitPdfAnnotation}
          onUpdatePdfAnnotation={handleUpdatePdfAnnotation}
          onErasePdfAnnotation={handleErasePdfAnnotation}
          onUpdateTextElement={handleUpdateTextElement}
          onUpdateStickyElement={handleUpdateStickyElement}
          onReplaceImage={handleStartReplaceImage}
          onDoneEditing={handleDoneEditing}
          onPdfCopyText={handlePdfCopyText}
          onPdfCutTextToNotebook={handlePdfCutTextToNotebook}
          onPdfCopyAreaToNotebook={handlePdfCopyAreaToNotebook}
          onPdfCopyAreaToClipboard={handlePdfCopyAreaToClipboard}
          onToggleBookmark={handleToggleBookmarkByPageId}
          onChangePage={handleChangePageFromStage}
          onZoomSettled={(nextZ, nextPct) => {
            setSettledZoom(nextZ);
            setDisplayZoomPct(nextPct);
            if (nextZ > 1.45) setViewVersion((v) => v + 1);
          }}
          onZoomLivePct={(pct) => {
            if (zoomMenuBtnRef.current) {
              zoomMenuBtnRef.current.textContent = `${pct}%`;
            }
          }}
          onAddPageAtEnd={file.kind === 'notebook' ? handleAddBlankPageAtEnd : undefined}
          onStylusDetected={() => setStylusDetected(true)}
          onStageBackgroundClick={() => {
            setActivePopover(null);
            setShowMoreMenu(false);
            setShowTextColorWheel(false);
            handleDoneEditing();
          }}
        />
      ) : (
        /* 60fps CSS-Transformed Pan/Zoom Scroll Stage (no backdrop-blur over stage) */
        <div
          ref={viewportRef}
          data-testid="editor-viewport"
          onPointerDownCapture={(e) => {
            if (e.pointerType === 'pen') setStylusDetected(true);
            handleViewportPointerDownCapture(e);
          }}
          onPointerMoveCapture={handleViewportPointerMoveCapture}
          onPointerUpCapture={handleViewportPointerEndCapture}
          onPointerCancelCapture={handleViewportPointerEndCapture}
          onPointerDown={handleViewportPointerDown}
          onPointerMove={handleViewportPointerMove}
          onPointerUp={handleViewportPointerEnd}
          onPointerCancel={handleViewportPointerEnd}
          onClick={(e) => {
            setActivePopover(null);
            setShowMoreMenu(false);
            setShowTextColorWheel(false);
            if (!(e.target as HTMLElement | null)?.closest('[data-testid^="page-surface-"]')) {
              handleDoneEditing();
            }
          }}
          style={{ touchAction: 'none' }}
          className="relative flex-1 overflow-hidden bg-black/45 dark:bg-black/65 select-none"
        >
          <div
            ref={stageRef}
            data-testid="editor-stage"
            style={{
              width: stageWidth,
              minHeight: stageHeight,
              padding: `${STAGE_PAD_TOP}px ${STAGE_PAD_X}px ${STAGE_PAD_BOTTOM}px`,
              gap: PAGE_STACK_GAP,
              transformOrigin: '0 0',
              willChange: 'transform',
            }}
            className="absolute top-0 left-0 flex flex-col items-center"
          >
            {pages.map((pg, idx) => (
              <div
                key={pg.id}
                ref={(el) => {
                  pageSlotRefs.current[idx] = el;
                }}
              >
                <ErrorBoundary variant="inline" label={`Page ${idx + 1}`} resetKey={pg.id}>
                  <VirtualizedPageSurface
                    page={pg}
                    pageIndex={idx}
                    isWithinWindow={isPageWithinVirtualWindow(idx, currentPageIdx, 2)}
                    isCurrentPage={idx === currentPageIdx}
                    settledScale={fitScale * settledZoom}
                    settledRelativeZoom={settledZoom}
                    visualScale={fitScale * settledZoom}
                    viewVersion={viewVersion}
                    isGesturingRef={isGesturingRef}
                    tool={tool}
                    activeColor={activeColor}
                    penWidth={penWidth}
                    smartPen={smartPen}
                    eraserMode={eraserMode}
                    fingerDraws={fingerDraws}
                    selectedIds={selectedIds}
                    editingTextId={editingTextId}
                    onSelectIds={setSelectedIds}
                    onStartEditText={handleStartEditTextEl}
                    onCommitPageElements={handleCommitPageElements}
                    onCommitPdfAnnotation={handleCommitPdfAnnotation}
                    onUpdatePdfAnnotation={handleUpdatePdfAnnotation}
                    onErasePdfAnnotation={handleErasePdfAnnotation}
                    onUpdateTextElement={handleUpdateTextElement}
                    onUpdateStickyElement={handleUpdateStickyElement}
                    onReplaceImage={handleStartReplaceImage}
                    onDoneEditing={handleDoneEditing}
                    onFocusPage={setCurrentPageIdx}
                    onPdfCopyText={handlePdfCopyText}
                    onPdfCutTextToNotebook={handlePdfCutTextToNotebook}
                    onPdfCopyAreaToNotebook={handlePdfCopyAreaToNotebook}
                    onPdfCopyAreaToClipboard={handlePdfCopyAreaToClipboard}
                    onToggleBookmark={handleToggleBookmarkByPageId}
                  />
                </ErrorBoundary>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Text & Sticky Note Formatting Bar (shown whenever a Text Box or Sticky Note is selected or edited) */}
      {activeFormatTarget && formatEl && (
        <div
          data-testid="text-format-bar"
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 w-[96%] max-w-2xl flex flex-col items-center gap-2 pb-safe"
        >
          {showTextColorWheel && (
            <ColorPickerPopover
              color={formatTextColor}
              label="Text colour"
              onChange={(hex) => applyActiveColor(hex)}
              onClose={() => setShowTextColorWheel(false)}
            />
          )}

          <div className="w-full rounded-[22px] sn-glass-strong p-3 shadow-2xl space-y-2.5">
            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={handleDoneEditing}
                  className="h-8 px-3 rounded-full sn-glass-pill-active text-[12px] font-semibold flex items-center gap-1"
                >
                  <Check className="w-3.5 h-3.5" /> Done
                </button>
                {formatTargetIsText && editingTextId !== formatEl.id && (
                  <button
                    type="button"
                    aria-label="Type in text box"
                    onClick={() => setEditingTextId(formatEl.id)}
                    className="h-8 px-2.5 rounded-full sn-glass sn-text text-[12px] font-medium flex items-center gap-1"
                  >
                    <Edit3 className="w-3.5 h-3.5" /> Type
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2 overflow-x-auto no-scrollbar min-w-0 flex-1">
                {formatTargetIsText && formatEl.type === 'text' && (
                  <div className="flex items-center gap-1 sn-glass rounded-full p-0.5 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        handleUpdateTextElement(
                          activeFormatTarget.pageId,
                          formatEl.id,
                          {
                            preset: 'heading',
                            fontSize: 26,
                            bold: true,
                          },
                          true
                        )
                      }
                      className={`h-7 px-2.5 rounded-full text-[11px] font-medium ${
                        formatEl.preset === 'heading' ? 'bg-amber-500/20 text-amber-600 dark:text-amber-300' : 'sn-text-muted'
                      }`}
                    >
                      Heading
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        handleUpdateTextElement(
                          activeFormatTarget.pageId,
                          formatEl.id,
                          {
                            preset: 'body',
                            fontSize: 18,
                            bold: false,
                          },
                          true
                        )
                      }
                      className={`h-7 px-2.5 rounded-full text-[11px] font-medium ${
                        formatEl.preset === 'body' ? 'bg-amber-500/20 text-amber-600 dark:text-amber-300' : 'sn-text-muted'
                      }`}
                    >
                      Body
                    </button>
                  </div>
                )}

                {/* Bold, Italic, Underline */}
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    aria-label="Bold"
                    onClick={() =>
                      formatTargetIsText
                        ? handleUpdateTextElement(activeFormatTarget.pageId, formatEl.id, { bold: !formatBold }, true)
                        : handleUpdateStickyElement(activeFormatTarget.pageId, formatEl.id, { bold: !formatBold }, true)
                    }
                    className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                      formatBold ? 'sn-glass-pill-active' : 'sn-text-muted'
                    }`}
                  >
                    <Bold className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Italic"
                    onClick={() =>
                      formatTargetIsText
                        ? handleUpdateTextElement(activeFormatTarget.pageId, formatEl.id, { italic: !formatItalic }, true)
                        : handleUpdateStickyElement(activeFormatTarget.pageId, formatEl.id, { italic: !formatItalic }, true)
                    }
                    className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                      formatItalic ? 'sn-glass-pill-active' : 'sn-text-muted'
                    }`}
                  >
                    <Italic className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Underline"
                    onClick={() =>
                      formatTargetIsText
                        ? handleUpdateTextElement(activeFormatTarget.pageId, formatEl.id, { underline: !formatUnderline }, true)
                        : handleUpdateStickyElement(activeFormatTarget.pageId, formatEl.id, { underline: !formatUnderline }, true)
                    }
                    className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                      formatUnderline ? 'sn-glass-pill-active' : 'sn-text-muted'
                    }`}
                  >
                    <Underline className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Align */}
                <div className="flex items-center gap-0.5 shrink-0">
                  {(['left', 'center', 'right'] as const).map((al) => (
                    <button
                      key={al}
                      type="button"
                      aria-label={`Align ${al}`}
                      onClick={() =>
                        formatTargetIsText
                          ? handleUpdateTextElement(activeFormatTarget.pageId, formatEl.id, { align: al }, true)
                          : handleUpdateStickyElement(activeFormatTarget.pageId, formatEl.id, { align: al }, true)
                      }
                      className={`w-7 h-7 rounded-lg flex items-center justify-center ${
                        formatAlign === al ? 'bg-amber-500/20 text-amber-600 dark:text-amber-300' : 'sn-text-subtle'
                      }`}
                    >
                      {al === 'left' ? (
                        <AlignLeft className="w-3.5 h-3.5" />
                      ) : al === 'center' ? (
                        <AlignCenter className="w-3.5 h-3.5" />
                      ) : (
                        <AlignRight className="w-3.5 h-3.5" />
                      )}
                    </button>
                  ))}
                </div>

                {/* Layer, Duplicate, Lock/Unlock, Delete */}
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    title="Bring forward"
                    aria-label="Bring forward"
                    onClick={() => handleShiftElementLayer(activeFormatTarget.pageId, formatEl.id, 'forward')}
                    className="w-8 h-8 rounded-lg flex items-center justify-center sn-text-muted hover:bg-black/5 dark:hover:bg-white/10"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Send back"
                    aria-label="Send back"
                    onClick={() => handleShiftElementLayer(activeFormatTarget.pageId, formatEl.id, 'back')}
                    className="w-8 h-8 rounded-lg flex items-center justify-center sn-text-muted hover:bg-black/5 dark:hover:bg-white/10"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Duplicate"
                    aria-label="Duplicate item"
                    onClick={() => handleDuplicateElement(activeFormatTarget.pageId, formatEl.id)}
                    className="w-8 h-8 rounded-lg flex items-center justify-center sn-text-muted hover:bg-black/5 dark:hover:bg-white/10"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    title={formatEl.locked ? 'Locked when done (tap to unlock)' : 'Unlocked (tap to lock)'}
                    aria-label={formatEl.locked ? 'Unlock item' : 'Lock item'}
                    onClick={() =>
                      handleUpdateElementProps(
                        activeFormatTarget.pageId,
                        formatEl.id,
                        { locked: !formatEl.locked },
                        true
                      )
                    }
                    className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                      formatEl.locked ? 'text-amber-500' : 'sn-text-muted'
                    }`}
                  >
                    {formatEl.locked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                  </button>
                  <button
                    type="button"
                    aria-label="Delete selected text"
                    onClick={() => handleDeleteElement(activeFormatTarget.pageId, formatEl.id)}
                    className="w-8 h-8 rounded-lg flex items-center justify-center text-rose-500 hover:bg-rose-500/15"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>

            {/* Font Size Slider + Text Color Dot + Swatches + Background Swatches */}
            <div className="flex items-center gap-2.5 overflow-x-auto no-scrollbar">
              <div className="flex items-center gap-2 shrink-0 sn-glass rounded-full px-2.5 py-1">
                <span className="text-[11px] sn-text-muted">Size</span>
                <input
                  type="range"
                  aria-label="Font size"
                  min={10}
                  max={56}
                  step={1}
                  value={formatFontSize}
                  onChange={(e) => {
                    const nextSize = Number(e.target.value);
                    if (formatTargetIsText) {
                      handleUpdateTextElement(activeFormatTarget.pageId, formatEl.id, { fontSize: nextSize });
                    } else {
                      handleUpdateStickyElement(activeFormatTarget.pageId, formatEl.id, { fontSize: nextSize });
                    }
                  }}
                  className="w-24 accent-amber-500"
                />
                <span className="text-[11px] sn-text tabular-nums w-7 text-right">
                  {formatFontSize}px
                </span>
              </div>

              {/* Colour Wheel Trigger */}
              <button
                type="button"
                aria-label="Open text colour picker"
                onClick={() => setShowTextColorWheel((v) => !v)}
                className={`w-7 h-7 rounded-full border-2 shrink-0 flex items-center justify-center ${
                  showTextColorWheel ? 'border-amber-500 scale-110' : 'border-black/25 dark:border-white/75'
                }`}
                style={{ backgroundColor: formatTextColor }}
                title="Custom colour wheel"
              />

              <div className="flex items-center gap-1.5 shrink-0">
                {TEXT_COLOR_SWATCHES.slice(0, 6).map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={`Text color ${c}`}
                    onClick={() => applyActiveColor(c)}
                    className={`w-6 h-6 rounded-full border ${
                      formatTextColor.toLowerCase() === c.toLowerCase()
                        ? 'ring-2 ring-amber-500 border-white'
                        : 'border-black/20 dark:border-white/25'
                    }`}
                    style={{ backgroundColor: c }}
                  />
                ))}
              </div>

              <div className="h-4 w-px bg-black/15 dark:bg-white/15 shrink-0" />

              <div className="flex items-center gap-1.5 shrink-0">
                {(formatTargetIsText ? TEXT_BG_SWATCHES : STICKY_COLORS.map((s) => s.hex)).map((bg) => (
                  <button
                    key={bg}
                    type="button"
                    aria-label={`Background ${bg}`}
                    onClick={() =>
                      formatTargetIsText
                        ? handleUpdateTextElement(activeFormatTarget.pageId, formatEl.id, { bgColor: bg }, true)
                        : handleUpdateStickyElement(activeFormatTarget.pageId, formatEl.id, { bgColor: bg }, true)
                    }
                    className={`w-6 h-6 rounded-md border ${
                      formatBgColor === bg ? 'ring-2 ring-amber-500 border-white' : 'border-black/20 dark:border-white/25'
                    }`}
                    style={{
                      backgroundColor: bg === 'transparent' ? '#000000' : bg,
                    }}
                  >
                    {bg === 'transparent' && <span className="text-[10px] text-white/70">×</span>}
                  </button>
                ))}
              </div>
            </div>

            {/* 9 Font Family Chips */}
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              {FONT_CHIPS.map((fc) => {
                const active = formatFontChip === fc.id;
                return (
                  <button
                    key={fc.id}
                    type="button"
                    onClick={() =>
                      formatTargetIsText
                        ? handleUpdateTextElement(activeFormatTarget.pageId, formatEl.id, { fontChip: fc.id }, true)
                        : handleUpdateStickyElement(activeFormatTarget.pageId, formatEl.id, { fontChip: fc.id }, true)
                    }
                    style={{
                      fontFamily: fc.cssFamily,
                      letterSpacing: fc.letterSpacing,
                      fontWeight: fc.defaultBold ? 700 : 500,
                    }}
                    className={`shrink-0 h-8 px-3 rounded-full text-[13px] transition ${
                      active
                        ? 'sn-glass-pill-active font-semibold'
                        : 'sn-glass sn-text'
                    }`}
                  >
                    {fc.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Floating Tool Popover + Shape/Stroke Edit Inspector + Bottom Glass Pill */}
      {!activeFormatTarget && !pendingSheetItem && !showPageManager && insertAtIndex === null && !showExportSheet && (
        <div
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 flex flex-col items-center gap-2 pb-safe max-w-[96%]"
        >
          {/* Selected Stroke or Shape Inspector in Edit Tool */}
          {activeEditElementTarget && (() => {
            const { pageId: targetPgId, el } = activeEditElementTarget;
            const rawThickness = el.type === 'stroke' ? el.width : el.strokeWidth;
            const currentThickness =
              typeof rawThickness === 'number' && Number.isFinite(rawThickness) ? rawThickness : 3;
            return (
              <div
                data-testid="shape-stroke-edit-bar"
                className="rounded-[20px] sn-glass-strong px-3 py-2 shadow-2xl flex items-center gap-2 overflow-x-auto no-scrollbar max-w-full"
              >
                <button
                  type="button"
                  onClick={handleDoneEditing}
                  className="h-8 px-3 rounded-full sn-glass-pill-active text-[12px] font-semibold flex items-center gap-1 shrink-0"
                >
                  <Check className="w-3.5 h-3.5" /> Done
                </button>

                <div className="flex items-center gap-1 shrink-0">
                  {['#111827', '#D97706', '#EF4444', '#10B981', '#3B82F6', '#FFFFFF'].map((swatch) => (
                    <button
                      key={swatch}
                      type="button"
                      aria-label={`Element color ${swatch}`}
                      onClick={() =>
                        handleUpdateElementProps(targetPgId, el.id, { color: swatch }, true)
                      }
                      className={`w-5 h-5 rounded-full border ${
                        el.color.toLowerCase() === swatch.toLowerCase()
                          ? 'ring-2 ring-amber-500 border-white scale-110'
                          : 'border-black/20 dark:border-white/30'
                      }`}
                      style={{ backgroundColor: swatch }}
                    />
                  ))}
                </div>

                <label className="flex items-center gap-1.5 sn-glass rounded-full px-2.5 py-1 shrink-0">
                  <span className="text-[11px] sn-text-muted">Size</span>
                  <input
                    type="range"
                    aria-label="Element thickness"
                    min={1}
                    max={32}
                    step={1}
                    value={Math.round(currentThickness)}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (el.type === 'stroke') {
                        handleUpdateElementProps(targetPgId, el.id, { width: val }, true);
                      } else {
                        handleUpdateElementProps(targetPgId, el.id, { strokeWidth: val }, true);
                      }
                    }}
                    className="w-20 accent-amber-500"
                  />
                  <span className="text-[11px] sn-text tabular-nums w-6">{Math.round(currentThickness)}</span>
                </label>

                <button
                  type="button"
                  title="Bring forward"
                  aria-label="Bring forward"
                  onClick={() => handleShiftElementLayer(targetPgId, el.id, 'forward')}
                  className="w-8 h-8 rounded-full flex items-center justify-center sn-text-muted hover:bg-black/5 dark:hover:bg-white/10 shrink-0"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  title="Send back"
                  aria-label="Send back"
                  onClick={() => handleShiftElementLayer(targetPgId, el.id, 'back')}
                  className="w-8 h-8 rounded-full flex items-center justify-center sn-text-muted hover:bg-black/5 dark:hover:bg-white/10 shrink-0"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  title="Duplicate"
                  aria-label="Duplicate"
                  onClick={() => handleDuplicateElement(targetPgId, el.id)}
                  className="w-8 h-8 rounded-full flex items-center justify-center sn-text-muted hover:bg-black/5 dark:hover:bg-white/10 shrink-0"
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  title={el.locked ? 'Locked when done (tap to unlock)' : 'Unlocked (tap to lock)'}
                  aria-label={el.locked ? 'Unlock item' : 'Lock item'}
                  onClick={() =>
                    handleUpdateElementProps(targetPgId, el.id, { locked: !el.locked }, true)
                  }
                  className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${
                    el.locked ? 'text-amber-500' : 'sn-text-muted'
                  }`}
                >
                  {el.locked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                </button>
                <button
                  type="button"
                  aria-label="Delete item"
                  onClick={() => handleDeleteElement(targetPgId, el.id)}
                  className="w-8 h-8 rounded-full flex items-center justify-center text-rose-500 hover:bg-rose-500/15 shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })()}

          {activePopover === 'pen' && (
            <div className="rounded-[18px] sn-glass-strong px-4 py-3 shadow-2xl flex items-center gap-3">
              <span className="text-[12px] sn-text-muted">Pen size</span>
              <input
                type="range"
                aria-label="Pen thickness"
                min={1.5}
                max={14}
                step={0.5}
                value={Number.isFinite(penWidth) ? penWidth : 3}
                onChange={(e) => {
                  const nextW = Number(e.target.value);
                  setPenWidth(nextW);
                  void db.settings.update('app', { lastPenWidth: nextW });
                }}
                className="w-28 accent-amber-500"
              />
              <span className="text-[12px] sn-text tabular-nums w-9">
                {Number.isFinite(penWidth) ? penWidth : 3}px
              </span>
            </div>
          )}

          {activePopover === 'smartPen' && (
            <div className="rounded-[18px] sn-glass-strong p-2.5 shadow-2xl flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSmartPen((s) => ({ ...s, mode: 'highlighter' }))}
                  className={`h-9 px-3 rounded-xl text-[12px] font-medium flex items-center gap-1.5 ${
                    smartPen.mode === 'highlighter' ? 'sn-glass-pill-active' : 'sn-text-muted'
                  }`}
                >
                  <Highlighter className="w-3.5 h-3.5" />
                  Highlighter
                </button>
                <button
                  type="button"
                  onClick={() => setSmartPen((s) => ({ ...s, mode: 'shape', autoSnap: true }))}
                  className={`h-9 px-3 rounded-xl text-[12px] font-medium flex items-center gap-1.5 ${
                    smartPen.mode === 'shape' ? 'sn-glass-pill-active' : 'sn-text-muted'
                  }`}
                >
                  <Shapes className="w-3.5 h-3.5" />
                  Shape Snap
                </button>
              </div>
              {smartPen.mode === 'highlighter' ? (
                <div className="flex items-center gap-3 px-1">
                  <span className="text-[12px] sn-text-muted">Size</span>
                  <input
                    type="range"
                    aria-label="Highlighter thickness"
                    min={10}
                    max={44}
                    step={2}
                    value={smartPen.highlighterWidth ?? 20}
                    onChange={(e) =>
                      setSmartPen((s) => ({ ...s, highlighterWidth: Number(e.target.value) }))
                    }
                    className="w-28 accent-amber-500"
                  />
                  <span className="text-[12px] sn-text tabular-nums w-9">
                    {smartPen.highlighterWidth ?? 20}px
                  </span>
                </div>
              ) : (
                <div className="flex items-center gap-1.5 pt-0.5">
                  <span className="text-[11px] sn-text-subtle px-1">Insert:</span>
                  {(
                    [
                      { kind: 'rect', label: 'Rect', Icon: Square },
                      { kind: 'ellipse', label: 'Circle', Icon: Circle },
                      { kind: 'line', label: 'Line', Icon: Minus },
                      { kind: 'arrow', label: 'Arrow', Icon: MoveUpRight },
                    ] as const
                  ).map(({ kind, label, Icon }) => (
                    <button
                      key={kind}
                      type="button"
                      aria-label={`Insert ${label}`}
                      onClick={() => handleInsertShape(kind)}
                      className="h-8 px-2.5 rounded-lg sn-glass text-[11px] sn-text flex items-center gap-1"
                    >
                      <Icon className="w-3.5 h-3.5 text-amber-500" />
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {activePopover === 'eraser' && (
            <div className="rounded-[18px] sn-glass-strong p-2 shadow-2xl flex items-center gap-2">
              <button
                type="button"
                onClick={() => setEraserMode('stroke')}
                className={`h-9 px-3 rounded-xl text-[12px] font-medium ${
                  eraserMode === 'stroke' ? 'sn-glass-pill-active' : 'sn-text-muted'
                }`}
              >
                Stroke
              </button>
              <button
                type="button"
                onClick={() => setEraserMode('pixel')}
                className={`h-9 px-3 rounded-xl text-[12px] font-medium ${
                  eraserMode === 'pixel' ? 'sn-glass-pill-active' : 'sn-text-muted'
                }`}
              >
                Partial
              </button>
            </div>
          )}

          {activePopover === 'textMenu' && (
            <div className="rounded-[18px] sn-glass-strong p-2 shadow-2xl flex items-center gap-2">
              <span className="px-2 text-[11px] sn-text-subtle">Tap page for Text</span>
              <button
                type="button"
                onClick={handleInsertSticky}
                className="h-9 px-3 rounded-xl sn-glass text-[12px] font-medium sn-text flex items-center gap-1.5"
              >
                <StickyNote className="w-3.5 h-3.5 text-amber-400" />
                Sticky Note
              </button>
              <button
                type="button"
                onClick={() => photoInputRef.current?.click()}
                className="h-9 px-3 rounded-xl sn-glass text-[12px] font-medium sn-text flex items-center gap-1.5"
              >
                <ImagePlus className="w-3.5 h-3.5 text-emerald-500" />
                Photo
              </button>
            </div>
          )}

          {activePopover === 'color' && (
            <ColorPickerPopover
              color={activeColor}
              label={
                tool === 'smartPen' && smartPen.mode === 'highlighter'
                  ? 'Highlighter colour'
                  : tool === 'text'
                    ? 'Text colour'
                    : 'Pen colour'
              }
              onChange={(hex) => applyActiveColor(hex)}
              onClose={() => setActivePopover(null)}
            />
          )}

          {backToPageIdx !== null && backToPageIdx !== currentPageIdx && (
            <button
              type="button"
              data-testid="back-to-prev-page-btn"
              onClick={() => {
                const target = backToPageIdx;
                setBackToPageIdx(null);
                if (readingMode === 'pageTurn') {
                  pageTurnStageRef.current?.turnToPage(target);
                } else {
                  scrollToPage(target, true);
                }
              }}
              className="h-8 px-3 rounded-full sn-glass-pill-active text-[11px] font-semibold flex items-center gap-1 shadow-lg hover:opacity-95 active:scale-95 transition"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to where I was (p.{backToPageIdx + 1})
            </button>
          )}

          {readingMode === 'pageTurn' && pages.length > 0 && (
            <div
              data-testid="page-turn-bar"
              className="rounded-full sn-glass-strong px-2 py-1 shadow-xl flex items-center gap-1.5 max-w-full"
            >
              <button
                type="button"
                aria-label="Previous page"
                data-testid="page-prev-btn"
                disabled={currentPageIdx === 0}
                onClick={() => pageTurnStageRef.current?.turnByStep(-1)}
                className="w-8 h-8 rounded-full flex items-center justify-center sn-text disabled:opacity-30 hover:bg-black/5 dark:hover:bg-white/[0.08]"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>

              {pages.length > 1 && (
                <input
                  type="range"
                  aria-label="Page slider"
                  data-testid="page-turn-slider"
                  min={1}
                  max={pages.length}
                  step={1}
                  value={currentPageIdx + 1}
                  onPointerDown={() => {
                    sliderOriginIdxRef.current = currentPageIdx;
                  }}
                  onChange={(e) => {
                    const nextIdx = Math.max(0, Math.min(pages.length - 1, Number(e.target.value) - 1));
                    const origin = sliderOriginIdxRef.current ?? currentPageIdx;
                    if (Math.abs(nextIdx - origin) > 1) {
                      setBackToPageIdx(origin);
                    }
                    handleChangePageFromStage(nextIdx, { isJump: false });
                  }}
                  onPointerUp={() => {
                    sliderOriginIdxRef.current = null;
                  }}
                  className="w-28 sm:w-44 accent-amber-500 cursor-pointer"
                />
              )}

              <button
                type="button"
                data-testid="page-turn-counter-btn"
                onClick={() => setShowPageManager(true)}
                className="h-7 px-2.5 rounded-full sn-glass text-[11px] font-semibold sn-text tabular-nums whitespace-nowrap hover:opacity-90"
              >
                {currentPageIdx + 1} / {pages.length}
              </button>

              <button
                type="button"
                aria-label={pages[currentPageIdx]?.bookmarked ? 'Remove bookmark' : 'Bookmark current page'}
                data-testid="bookmark-toggle-btn"
                onClick={() => {
                  const pg = pages[currentPageIdx];
                  if (pg) handleToggleBookmarkByPageId(pg.id);
                }}
                className={`w-8 h-8 rounded-full flex items-center justify-center transition ${
                  pages[currentPageIdx]?.bookmarked
                    ? 'text-amber-500 bg-amber-500/15'
                    : 'sn-text-muted hover:bg-black/5 dark:hover:bg-white/[0.08]'
                }`}
              >
                <Bookmark className={`w-3.5 h-3.5 ${pages[currentPageIdx]?.bookmarked ? 'fill-current' : ''}`} />
              </button>

              <button
                type="button"
                aria-label="Next page"
                data-testid="page-next-btn"
                disabled={currentPageIdx >= pages.length - 1 && file.kind !== 'notebook'}
                onClick={() => pageTurnStageRef.current?.turnByStep(1)}
                className="w-8 h-8 rounded-full flex items-center justify-center sn-text disabled:opacity-30 hover:bg-black/5 dark:hover:bg-white/[0.08]"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Floating Liquid Glass Tool Pill */}
          <div className="rounded-full sn-glass-strong px-2 py-1.5 shadow-2xl flex items-center gap-1 max-w-full overflow-x-auto no-scrollbar">
            {(
              [
                { id: 'pen', label: 'Pen', Icon: PenLine },
                { id: 'smartPen', label: 'Smart', Icon: Highlighter },
                { id: 'eraser', label: 'Eraser', Icon: Eraser },
                { id: 'text', label: 'Aa', Icon: Type },
                { id: 'select', label: 'Select', Icon: LassoSelect },
                { id: 'edit', label: 'Edit', Icon: SlidersHorizontal },
                { id: 'hand', label: 'Hand', Icon: Hand },
              ] as { id: EditorTool; label: string; Icon: React.FC<{ className?: string }> }[]
            ).map(({ id, label, Icon }) => {
              const active = tool === id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-label={label}
                  data-testid={`tool-${id}`}
                  onClick={() => handleToolTap(id)}
                  className={`h-10 px-2.5 sm:px-3 rounded-full flex items-center gap-1.5 text-[12px] font-medium transition active:scale-95 shrink-0 ${
                    active ? 'sn-glass-pill-active' : 'sn-text-muted hover:opacity-90'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  <span className="hidden sm:inline">{label}</span>
                </button>
              );
            })}

            {clipboardItem && (
              <button
                type="button"
                aria-label="Paste copied item"
                data-testid="bottom-paste-btn"
                onClick={() => void handlePasteClipboardHere()}
                className="h-9 px-2.5 rounded-full bg-amber-500/20 text-amber-600 dark:text-amber-400 hover:bg-amber-500/30 flex items-center gap-1 text-[11px] font-semibold shrink-0"
              >
                <ClipboardPaste className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Paste</span>
              </button>
            )}

            <div className="h-5 w-px bg-black/15 dark:bg-white/15 mx-1 shrink-0" />

            <button
              type="button"
              aria-label="Pick color"
              data-testid="bottom-color-dot"
              onClick={() => setActivePopover((p) => (p === 'color' ? null : 'color'))}
              className="w-9 h-9 rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 shrink-0"
            >
              <span
                className="w-5 h-5 rounded-full border-2 border-black/25 dark:border-white/80"
                style={{ backgroundColor: activeColor }}
              />
            </button>
          </div>
        </div>
      )}

      <ErrorBoundary variant="screen" screenName="Page Manager" resetKey={showPageManager}>
        <PageManagerSheet
          open={showPageManager}
          pages={pages}
          currentPageIndex={currentPageIdx}
          onClose={() => setShowPageManager(false)}
          onJumpToPage={handleJumpToPage}
          onToggleBookmark={(idx) => {
            const pg = pages[idx];
            if (pg) handleToggleBookmarkByPageId(pg.id);
          }}
          onRequestInsertAt={(idx) => setInsertAtIndex(idx)}
          onDuplicatePage={handleDuplicatePage}
          onRotatePage={handleRotatePage}
          onExtractPage={handleExtractPage}
          onDeletePage={handleDeletePage}
          onMovePage={handleMovePage}
          onRunOcrPage={handleRunOcrOnPage}
        />
      </ErrorBoundary>

      <ErrorBoundary variant="screen" screenName="Insert Page" resetKey={insertAtIndex !== null}>
        <InsertPageSheet
          open={insertAtIndex !== null}
          fileId={file.id}
          insertAtIndex={insertAtIndex ?? pages.length}
          pages={pages}
          onClose={() => setInsertAtIndex(null)}
          onInsertPages={handleInsertPagesAt}
          onDuplicatePageAt={handleDuplicatePage}
        />
      </ErrorBoundary>

      <ErrorBoundary variant="screen" screenName="Export Document" resetKey={showExportSheet}>
        <ExportDocumentSheet
          open={showExportSheet}
          file={file}
          pages={pages}
          initialTryShare={exportTryShare}
          onBeforeExport={flushPersistNow}
          onClose={() => setShowExportSheet(false)}
        />
      </ErrorBoundary>

      <ErrorBoundary variant="screen" screenName="Choose Notebook Page" resetKey={Boolean(pendingSheetItem)}>
        <ChooseNotebookPageSheet
          open={Boolean(pendingSheetItem)}
          item={pendingSheetItem}
          onClose={() => setPendingSheetItem(null)}
          onSelectTarget={async (targetFileId, targetPageIdOrNew) => {
            if (!pendingSheetItem) return;
            const res = await pasteItemToTargetPage(targetFileId, targetPageIdOrNew, pendingSheetItem);
            const targetNb = useAppStore.getState().files.find((f) => f.id === targetFileId);
            setPendingSheetItem(null);
            showToast(
              `Added to ${targetNb?.title ?? 'Notebook'} · Page ${res.pageIndex + 1}`
            );
          }}
        />
      </ErrorBoundary>
    </div>
  );
};
