import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Bookmark,
  Check,
  Copy,
  Crop,
  Edit3,
  FlipHorizontal,
  FlipVertical,
  Highlighter,
  ImagePlus,
  Lock,
  RefreshCw,
  RotateCw,
  Scissors,
  SlidersHorizontal,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { loadBlob } from '../../db/database';
import {
  getFontChip,
  getPaperColor,
  STICKY_COLORS,
  triggerHaptic,
} from '../../lib/constants';
import {
  getElementBounds,
  hitTestBoxAndHandles,
  hitTestStroke,
  normalizeCropRect,
  recognizeShapeFromStroke,
  rectsIntersect,
  resizeBoxFromHandle,
  type BoxRect,
  type HandleKind,
  type Point2D,
} from '../../lib/geometry';
import { buildInkOutline, drawFreehandPolygon, getStrokeBoundingBox } from '../../lib/ink';
import { isPageWithinVirtualWindow } from '../../lib/panZoom';
import {
  buildImageFilterCss,
  findNearestSpanIndex,
  findSpanIndexAtPoint,
  resizeAreaRectFromCorner,
  selectTextSpansInRange,
  type PageRect,
} from '../../lib/pdfSelect';
import {
  canHitElementWithTool,
  createPointerMachine,
  transitionOnPointerDown,
  transitionOnPointerRelease,
} from '../../lib/pointerMachine';
import type {
  EditorTool,
  EraserMode,
  ImageElement,
  PageElement,
  PdfTextAnnotation,
  ShapeElement,
  StickyElement,
  StrokeElement,
  StrokePoint,
  StudyPage,
  TextElement,
} from '../../types/models';
import {
  extractPdfPageImageRects,
  extractPdfPageText,
  renderPdfPageToBitmap,
  type CachedPdfBitmap,
  type PdfTextSpan,
} from './pdfEngine';

export interface SmartPenConfig {
  mode: 'highlighter' | 'shape';
  autoSnap: boolean;
  highlighterWidth?: number;
}

interface VirtualizedPageSurfaceProps {
  page: StudyPage;
  pageIndex: number;
  isWithinWindow: boolean;
  isCurrentPage: boolean;
  settledScale: number;
  settledRelativeZoom: number;
  visualScale: number;
  viewVersion?: number;
  isGesturingRef: React.MutableRefObject<boolean>;
  tool: EditorTool;
  activeColor: string;
  penWidth: number;
  smartPen: SmartPenConfig;
  eraserMode: EraserMode;
  fingerDraws: boolean;
  selectedIds: string[];
  editingTextId: string | null;
  onSelectIds: (ids: string[]) => void;
  onStartEditText: (el: TextElement | null) => void;
  onCommitPageElements: (pageId: string, nextElements: PageElement[]) => void;
  onCommitPdfAnnotation: (pageId: string, ann: PdfTextAnnotation) => void;
  onUpdatePdfAnnotation?: (pageId: string, annId: string, patch: Partial<PdfTextAnnotation>) => void;
  onErasePdfAnnotation?: (pageId: string, annId: string) => void;
  onUpdateTextElement: (pageId: string, id: string, patch: Partial<TextElement>) => void;
  onUpdateStickyElement: (pageId: string, id: string, patch: Partial<StickyElement>) => void;
  onReplaceImage?: (pageId: string, imageElId: string) => void;
  onDoneEditing?: () => void;
  onFocusPage: (pageIndex: number) => void;
  onPdfCopyText: (text: string) => void;
  onPdfCutTextToNotebook: (text: string) => void;
  onPdfCopyAreaToNotebook: (rect: PageRect, pageNumber: number) => Promise<void>;
  onPdfCopyAreaToClipboard: (rect: PageRect, pageNumber: number) => Promise<void>;
  onToggleBookmark?: (pageId: string) => void;
  leafSide?: 'single' | 'left' | 'right';
}

const imageCache = new Map<string, HTMLImageElement>();

function setCachedImage(blobId: string, img: HTMLImageElement) {
  if (imageCache.has(blobId)) {
    imageCache.delete(blobId);
  } else if (imageCache.size >= 40) {
    const oldestKey = imageCache.keys().next().value;
    if (oldestKey) imageCache.delete(oldestKey);
  }
  imageCache.set(blobId, img);
}

function useLoadedImage(blobId: string | undefined): HTMLImageElement | null {
  const [img, setImg] = useState<HTMLImageElement | null>(() =>
    blobId ? imageCache.get(blobId) ?? null : null
  );

  useEffect(() => {
    if (!blobId) return;
    const cached = imageCache.get(blobId);
    if (cached) {
      setCachedImage(blobId, cached);
      setImg(cached);
      return;
    }
    let cancelled = false;
    loadBlob(blobId)
      .then((blob) => {
        if (!blob || cancelled) return;
        const url = URL.createObjectURL(blob);
        const image = new Image();
        image.onload = () => {
          setCachedImage(blobId, image);
          if (!cancelled) setImg(image);
          URL.revokeObjectURL(url);
        };
        image.onerror = () => {
          URL.revokeObjectURL(url);
        };
        image.src = url;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [blobId]);

  return img;
}

const VirtualizedPageSurfaceComponent: React.FC<VirtualizedPageSurfaceProps> = ({
  page,
  pageIndex,
  isWithinWindow,
  isCurrentPage,
  settledScale,
  settledRelativeZoom,
  visualScale,
  viewVersion = 0,
  isGesturingRef,
  tool,
  activeColor,
  penWidth,
  smartPen,
  eraserMode,
  fingerDraws,
  selectedIds,
  editingTextId,
  onSelectIds,
  onStartEditText,
  onCommitPageElements,
  onCommitPdfAnnotation,
  onUpdatePdfAnnotation,
  onErasePdfAnnotation,
  onUpdateTextElement,
  onUpdateStickyElement,
  onReplaceImage,
  onDoneEditing,
  onFocusPage,
  onPdfCopyText,
  onPdfCutTextToNotebook,
  onPdfCopyAreaToNotebook,
  onPdfCopyAreaToClipboard,
  onToggleBookmark,
  leafSide,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const bgCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [isVisible, setIsVisible] = useState(pageIndex <= 2);
  const [pdfBitmap, setPdfBitmap] = useState<CachedPdfBitmap | null>(null);
  const pdfBitmapRef = useRef<CachedPdfBitmap | null>(null);
  pdfBitmapRef.current = pdfBitmap;
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [pdfRetryNonce, setPdfRetryNonce] = useState(0);
  const [pdfSpans, setPdfSpans] = useState<PdfTextSpan[]>([]);
  const [pdfImageRects, setPdfImageRects] = useState<PageRect[]>([]);
  const [pdfTextSel, setPdfTextSel] = useState<{
    text: string;
    rects: PageRect[];
    menuAnchor: Point2D;
  } | null>(null);
  const [pdfAreaRect, setPdfAreaRect] = useState<PageRect | null>(null);
  const [pdfAreaBusy, setPdfAreaBusy] = useState(false);
  const [selectedPdfAnnId, setSelectedPdfAnnId] = useState<string | null>(null);

  const [croppingImageId, setCroppingImageId] = useState<string | null>(null);
  const [adjustingImageId, setAdjustingImageId] = useState<string | null>(null);
  const [editingStickyId, setEditingStickyId] = useState<string | null>(null);
  const [marqueeRect, setMarqueeRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [localElements, setLocalElements] = useState<PageElement[]>(page.elements);
  const latestElementsRef = useRef<PageElement[]>(page.elements);
  latestElementsRef.current = localElements;

  const isMountedCanvas = isVisible && isWithinWindow;

  const pointerMachineRef = useRef(createPointerMachine());
  useEffect(() => {
    if (!dragSessionRef.current && activePointsRef.current.length === 0) {
      latestElementsRef.current = page.elements;
      setLocalElements(page.elements);
    }
  }, [page.elements]);

  useEffect(() => {
    if (tool !== 'select') {
      setPdfTextSel(null);
      setPdfAreaRect(null);
    }
    if (tool !== 'edit') {
      setSelectedPdfAnnId(null);
    }
  }, [tool]);

  useEffect(() => {
    if (selectedIds.length !== 1) {
      setCroppingImageId(null);
      setAdjustingImageId(null);
    }
  }, [selectedIds]);

  const firstImageBlobId = useMemo(() => {
    const imgEl = localElements.find((e): e is ImageElement => e.type === 'image');
    return imgEl?.blobId;
  }, [localElements]);
  const preloadedPrimaryImg = useLoadedImage(firstImageBlobId);
  const [imgTick, setImgTick] = useState(0);

  useEffect(() => {
    const imgs = localElements.filter((e): e is ImageElement => e.type === 'image');
    for (const im of imgs) {
      if (!imageCache.has(im.blobId)) {
        loadBlob(im.blobId)
          .then((blob) => {
            if (!blob) return;
            const url = URL.createObjectURL(blob);
            const el = new Image();
            el.onload = () => {
              setCachedImage(im.blobId, el);
              setImgTick((t) => t + 1);
              URL.revokeObjectURL(url);
            };
            el.onerror = () => {
              URL.revokeObjectURL(url);
            };
            el.src = url;
          })
          .catch(() => undefined);
      }
    }
  }, [localElements]);

  // Activate visibility promptly once a page settles inside the active ±2 virtual window
  useEffect(() => {
    if (!isWithinWindow) {
      setIsVisible(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setIsVisible(true);
    }, isCurrentPage ? 16 : 50);
    return () => window.clearTimeout(timer);
  }, [isWithinWindow, isCurrentPage]);

  // Lazy visibility near viewport (debounced so rapid multi-page jumps don't flood PDF.js with skipped pages)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let timer: number | null = null;
    const obs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            onFocusPage(pageIndex);
            if (!timer) {
              timer = window.setTimeout(() => {
                timer = null;
                setIsVisible(true);
              }, 50);
            }
          } else if (timer) {
            window.clearTimeout(timer);
            timer = null;
          }
        }
      },
      { rootMargin: '550px 0px' }
    );
    obs.observe(el);
    return () => {
      if (timer) window.clearTimeout(timer);
      obs.disconnect();
    };
  }, [pageIndex, onFocusPage]);

  // Release GPU canvas buffers for pages outside the active virtual window (+/-2 pages)
  useEffect(() => {
    if (isMountedCanvas) return;
    setPdfBitmap(null);
    if (bgCanvasRef.current) {
      bgCanvasRef.current.width = 0;
      bgCanvasRef.current.height = 0;
    }
    if (activeCanvasRef.current) {
      activeCanvasRef.current.width = 0;
      activeCanvasRef.current.height = 0;
    }
  }, [isMountedCanvas]);

  const dpr = typeof window !== 'undefined' ? Math.min(3.0, window.devicePixelRatio || 1) : 1;
  const pageRot = page.rotationDeg ?? 0;

  // 2-Pass zero-flicker PDF rendering with AbortSignal cancellation + priority queue
  useEffect(() => {
    if (!isMountedCanvas || !page.pdfBlobId || !page.pdfPageNumber) return;
    let cancelled = false;
    const ac = new AbortController();
    const jobPriority = isCurrentPage ? 20 : 10;
    setPdfError(null);
    const targetRelZoom = Math.min(4.0, Math.max(1.0, settledRelativeZoom));

    const run = async () => {
      if (!pdfBitmapRef.current) {
        try {
          const previewEntry = await renderPdfPageToBitmap(
            page.pdfBlobId!,
            page.pdfPageNumber!,
            page.width,
            page.height,
            0.85,
            pageRot,
            { dprOverride: 1, signal: ac.signal, priority: jobPriority + 5 }
          );
          if (!cancelled && previewEntry) {
            setPdfBitmap(previewEntry);
          }
        } catch {
          // Allow crisp pass to report any hard failure
        }
      }

      if (cancelled || ac.signal.aborted) return;

      try {
        const crispEntry = await renderPdfPageToBitmap(
          page.pdfBlobId!,
          page.pdfPageNumber!,
          page.width,
          page.height,
          targetRelZoom,
          pageRot,
          { dprOverride: dpr, signal: ac.signal, priority: jobPriority }
        );
        if (cancelled || ac.signal.aborted) return;
        if (crispEntry) {
          setPdfBitmap(crispEntry);
          setPdfError(null);
        } else if (!pdfBitmapRef.current) {
          setPdfError('Page could not be rendered.');
        }
      } catch (err) {
        if (!cancelled && !ac.signal.aborted && !pdfBitmapRef.current) {
          setPdfError(err instanceof Error ? err.message : 'Failed to render PDF page.');
        }
      }
    };

    void run();

    extractPdfPageText(page.pdfBlobId, page.pdfPageNumber, page.width, page.height, pageRot)
      .then((res) => {
        if (!cancelled) setPdfSpans(res.spans);
      })
      .catch(() => undefined);

    extractPdfPageImageRects(page.pdfBlobId, page.pdfPageNumber, page.width, page.height, pageRot)
      .then((rects) => {
        if (!cancelled) setPdfImageRects(rects);
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      ac.abort();
    };
  }, [
    isMountedCanvas,
    isCurrentPage,
    page.pdfBlobId,
    page.pdfPageNumber,
    page.width,
    page.height,
    pageRot,
    settledRelativeZoom,
    dpr,
    pdfRetryNonce,
  ]);

  // Backing density for crisp ink/paper after zoom settles (never reallocated during pinch/pan!)
  const renderDensity = useMemo(() => {
    const maxScaleForMemory = Math.min(2800 / Math.max(1, page.width), 2800 / Math.max(1, page.height));
    return Math.min(maxScaleForMemory, Math.max(1.5, settledScale * dpr));
  }, [page.width, page.height, settledScale, dpr]);

  // Draw static layer (paper + template + PDF bitmap + annotations + images + shapes + strokes)
  useEffect(() => {
    if (!isMountedCanvas) return;
    const canvas = bgCanvasRef.current;
    if (!canvas) return;
    const pxW = Math.max(1, Math.round(page.width * renderDensity));
    const pxH = Math.max(1, Math.round(page.height * renderDensity));
    if (canvas.width !== pxW || canvas.height !== pxH) {
      canvas.width = pxW;
      canvas.height = pxH;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.setTransform(renderDensity, 0, 0, renderDensity, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    if (pdfBitmap && pdfBitmap.width > 0 && pdfBitmap.height > 0) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, page.width, page.height);
      try {
        ctx.drawImage(pdfBitmap.bitmap, 0, 0, page.width, page.height);
      } catch {
        // Bitmap was evicted while drawing — force clean re-render
        setPdfBitmap(null);
        setPdfRetryNonce((n) => n + 1);
      }
    } else {
      const paper = getPaperColor(page.paperColor);
      ctx.fillStyle = paper.bgHex;
      ctx.fillRect(0, 0, page.width, page.height);

      ctx.strokeStyle = paper.lineHex;
      ctx.fillStyle = paper.lineHex;
      if (page.template === 'lined' || page.template === 'cornell') {
        ctx.lineWidth = 1;
        for (let y = 76; y < page.height - 32; y += 34) {
          ctx.beginPath();
          ctx.moveTo(24, y);
          ctx.lineTo(page.width - 24, y);
          ctx.stroke();
        }
        if (page.template === 'cornell') {
          ctx.strokeStyle = 'rgba(244, 114, 182, 0.55)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(190, 0);
          ctx.lineTo(190, page.height);
          ctx.stroke();
          ctx.beginPath();
          ctx.strokeStyle = paper.lineHex;
          ctx.moveTo(0, 76);
          ctx.lineTo(page.width, 76);
          ctx.stroke();
        }
      } else if (page.template === 'grid') {
        ctx.lineWidth = 0.8;
        for (let x = 28; x < page.width; x += 28) {
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x, page.height);
          ctx.stroke();
        }
        for (let y = 28; y < page.height; y += 28) {
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(page.width, y);
          ctx.stroke();
        }
      } else if (page.template === 'dotted') {
        for (let x = 28; x < page.width; x += 28) {
          for (let y = 28; y < page.height; y += 28) {
            ctx.beginPath();
            ctx.arc(x, y, 1.3, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    }

    // When zoomed deep (>1.45x), compute expanded visible rect for off-screen annotation/stroke culling
    let cullRect: BoxRect | null = null;
    if (settledRelativeZoom > 1.45 && containerRef.current && typeof window !== 'undefined') {
      const box = containerRef.current.getBoundingClientRect();
      if (box.width > 0 && box.height > 0) {
        const vx0 = Math.max(0, box.left);
        const vy0 = Math.max(0, box.top);
        const vx1 = Math.min(window.innerWidth, box.right);
        const vy1 = Math.min(window.innerHeight, box.bottom);
        if (vx1 > vx0 && vy1 > vy0) {
          const overscan = Math.max(240, Math.round(Math.max(page.width, page.height) * 0.35));
          const px0 = Math.max(0, ((vx0 - box.left) / box.width) * page.width - overscan);
          const py0 = Math.max(0, ((vy0 - box.top) / box.height) * page.height - overscan);
          const px1 = Math.min(page.width, ((vx1 - box.left) / box.width) * page.width + overscan);
          const py1 = Math.min(page.height, ((vy1 - box.top) / box.height) * page.height + overscan);
          if (px1 - px0 < page.width * 0.9 || py1 - py0 < page.height * 0.9) {
            cullRect = { x: px0, y: py0, w: px1 - px0, h: py1 - py0, rotation: 0 };
          }
        }
      }
    }

    const isDarkSurface = !page.pdfPageNumber && page.paperColor === 'dark';

    for (const ann of page.pdfAnnotations ?? []) {
      ctx.save();
      ctx.fillStyle = ann.color;
      ctx.strokeStyle = ann.color;
      for (const r of ann.rects) {
        if (cullRect && !rectsIntersect(cullRect, r)) continue;
        if (ann.kind === 'highlight') {
          ctx.globalAlpha = 0.34;
          if (!isDarkSurface) {
            ctx.globalCompositeOperation = 'multiply';
          }
          ctx.fillRect(r.x, r.y, r.w, r.h);
        } else {
          ctx.globalAlpha = 0.9;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(r.x, r.y + r.h);
          ctx.lineTo(r.x + r.w, r.y + r.h);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    const sorted = [...localElements].sort((a, b) => a.zIndex - b.zIndex);
    for (const el of sorted) {
      if (cullRect) {
        if (el.type === 'stroke') {
          const sb = getStrokeBoundingBox(el.points);
          const pad = el.width + 8;
          if (!rectsIntersect(cullRect, { x: sb.x - pad, y: sb.y - pad, w: sb.w + pad * 2, h: sb.h + pad * 2 })) {
            continue;
          }
        } else {
          const eb = getElementBounds(el);
          if (!rectsIntersect(cullRect, eb)) continue;
        }
      }

      if (el.type === 'image') {
        const loaded = imageCache.get(el.blobId);
        if (loaded) {
          ctx.save();
          ctx.globalAlpha = el.opacity;
          ctx.filter = buildImageFilterCss(el.brightness, el.contrast);
          const cx = el.x + el.w / 2;
          const cy = el.y + el.h / 2;
          ctx.translate(cx, cy);
          ctx.rotate((el.rotation * Math.PI) / 180);
          ctx.scale(el.flipX ? -1 : 1, el.flipY ? -1 : 1);
          const crop = el.crop ?? { x: 0, y: 0, w: 1, h: 1 };
          const sx = crop.x * loaded.naturalWidth;
          const sy = crop.y * loaded.naturalHeight;
          const sw = Math.max(1, crop.w * loaded.naturalWidth);
          const sh = Math.max(1, crop.h * loaded.naturalHeight);
          ctx.drawImage(loaded, sx, sy, sw, sh, -el.w / 2, -el.h / 2, el.w, el.h);
          ctx.restore();
        }
      } else if (el.type === 'shape') {
        ctx.save();
        ctx.globalAlpha = el.opacity;
        ctx.strokeStyle = el.color;
        ctx.lineWidth = el.strokeWidth;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        const cx = el.x + el.w / 2;
        const cy = el.y + el.h / 2;
        if (el.rotation) {
          ctx.translate(cx, cy);
          ctx.rotate((el.rotation * Math.PI) / 180);
          ctx.translate(-cx, -cy);
        }
        if (el.shapeKind === 'rect') {
          ctx.strokeRect(el.x, el.y, el.w, el.h);
        } else if (el.shapeKind === 'ellipse') {
          ctx.beginPath();
          ctx.ellipse(
            el.x + el.w / 2,
            el.y + el.h / 2,
            Math.max(2, Math.abs(el.w / 2)),
            Math.max(2, Math.abs(el.h / 2)),
            0,
            0,
            Math.PI * 2
          );
          ctx.stroke();
        } else {
          const x1 = el.x;
          const y1 = el.y;
          const x2 = el.x + el.w;
          const y2 = el.y + el.h;
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
          if (el.shapeKind === 'arrow') {
            const ang = Math.atan2(y2 - y1, x2 - x1);
            const headLen = Math.max(12, el.strokeWidth * 3.8);
            ctx.beginPath();
            ctx.moveTo(x2, y2);
            ctx.lineTo(x2 + Math.cos(ang + 2.55) * headLen, y2 + Math.sin(ang + 2.55) * headLen);
            ctx.moveTo(x2, y2);
            ctx.lineTo(x2 + Math.cos(ang - 2.55) * headLen, y2 + Math.sin(ang - 2.55) * headLen);
            ctx.stroke();
          }
        }
        ctx.restore();
      } else if (el.type === 'stroke') {
        const isHL = el.tool === 'highlighter';
        const outline = buildInkOutline(el.points, el.width, isHL);
        if (isHL && !isDarkSurface) {
          ctx.save();
          ctx.globalCompositeOperation = 'multiply';
          drawFreehandPolygon(ctx, outline, el.color, el.opacity);
          ctx.restore();
        } else {
          drawFreehandPolygon(ctx, outline, el.color, el.opacity);
        }
      }
    }

    ctx.restore();
  }, [isMountedCanvas, renderDensity, pdfBitmap, page, localElements, preloadedPrimaryImg, imgTick, settledRelativeZoom, viewVersion]);

  // Live stroke / drag / PDF selection state
  const activePointsRef = useRef<StrokePoint[]>([]);
  const rafPendingRef = useRef(false);
  const dragSessionRef = useRef<{
    mode:
      | 'drag'
      | 'resize'
      | 'rotate'
      | 'marquee'
      | 'erase'
      | 'pdfSelectDrag'
      | 'pdfTextDrag'
      | 'pdfAreaResize'
      | 'imageCropHandle';
    startPagePt: Point2D;
    startClientPt: Point2D;
    moved: boolean;
    handle?: HandleKind;
    cropCorner?: 'nw' | 'ne' | 'se' | 'sw';
    targetImageId?: string;
    initialCrop?: { x: number; y: number; w: number; h: number };
    initialAreaRect?: PageRect;
    pdfAnchorSpanIdx?: number;
    tappedBoxEl?: PageElement | null;
    initialBoxes: Map<string, BoxRect>;
    initialElements: PageElement[];
  } | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const lastTapInfoRef = useRef<{ id: string; time: number } | null>(null);
  const lastHandDownClientRef = useRef<{ x: number; y: number } | null>(null);
  const shapeSnapTimerRef = useRef<number | null>(null);
  const snappedShapeRef = useRef<ShapeElement | null>(null);

  const flushActiveCanvas = useCallback(() => {
    rafPendingRef.current = false;
    const canvas = activeCanvasRef.current;
    if (!canvas) return;
    const activeDensity = Math.min(2.5, renderDensity);
    const pxW = Math.max(1, Math.round(page.width * activeDensity));
    const pxH = Math.max(1, Math.round(page.height * activeDensity));
    if (canvas.width !== pxW || canvas.height !== pxH) {
      canvas.width = pxW;
      canvas.height = pxH;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const pts = activePointsRef.current;
    if (pts.length === 0 && !snappedShapeRef.current) return;

    ctx.save();
    ctx.setTransform(activeDensity, 0, 0, activeDensity, 0, 0);

    if (snappedShapeRef.current) {
      const sh = snappedShapeRef.current;
      ctx.strokeStyle = sh.color;
      ctx.lineWidth = sh.strokeWidth;
      ctx.lineCap = 'round';
      if (sh.shapeKind === 'rect') {
        ctx.strokeRect(sh.x, sh.y, sh.w, sh.h);
      } else if (sh.shapeKind === 'ellipse') {
        ctx.beginPath();
        ctx.ellipse(sh.x + sh.w / 2, sh.y + sh.h / 2, Math.abs(sh.w / 2), Math.abs(sh.h / 2), 0, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.moveTo(sh.x, sh.y);
        ctx.lineTo(sh.x + sh.w, sh.y + sh.h);
        ctx.stroke();
      }
    } else if (pts.length > 0) {
      const isHL = tool === 'smartPen' && smartPen.mode === 'highlighter';
      const width = isHL ? (smartPen.highlighterWidth ?? Math.max(16, penWidth * 4)) : penWidth;
      const opacity = isHL ? 0.34 : 1;
      const outline = buildInkOutline(pts, width, isHL);
      drawFreehandPolygon(ctx, outline, activeColor, opacity);
    }

    ctx.restore();
  }, [page.width, page.height, renderDensity, tool, smartPen.mode, smartPen.highlighterWidth, penWidth, activeColor]);

  const scheduleActiveDraw = useCallback(() => {
    if (rafPendingRef.current) return;
    rafPendingRef.current = true;
    requestAnimationFrame(flushActiveCanvas);
  }, [flushActiveCanvas]);

  // Map client screen coords directly via post-CSS-transform getBoundingClientRect()
  const getPagePt = (clientX: number, clientY: number): Point2D => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return { x: 0, y: 0 };
    return {
      x: ((clientX - rect.left) / rect.width) * page.width,
      y: ((clientY - rect.top) / rect.height) * page.height,
    };
  };

  const effectiveHitScale = Math.max(0.35, visualScale);

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const eraseAtPoint = (pt: Point2D, elements: PageElement[]): PageElement[] => {
    const radius = 14 / Math.max(0.5, effectiveHitScale);
    if (onErasePdfAnnotation && (page.pdfAnnotations?.length ?? 0) > 0) {
      for (const ann of page.pdfAnnotations) {
        const hit = ann.rects.some(
          (r) => pt.x >= r.x - radius && pt.x <= r.x + r.w + radius && pt.y >= r.y - radius && pt.y <= r.y + r.h + radius
        );
        if (hit) {
          onErasePdfAnnotation(page.id, ann.id);
        }
      }
    }
    if (eraserMode === 'stroke') {
      return elements.filter((el) => {
        if (el.type === 'stroke') return !hitTestStroke(el.points, pt, radius + el.width / 2);
        return true;
      });
    }
    const out: PageElement[] = [];
    for (const el of elements) {
      if (el.type !== 'stroke') {
        out.push(el);
        continue;
      }
      let segment: StrokePoint[] = [];
      let splitCount = 0;
      for (const p of el.points) {
        if (Math.hypot(p.x - pt.x, p.y - pt.y) <= radius + el.width / 2) {
          if (segment.length >= 2) {
            out.push({
              ...el,
              id: splitCount === 0 ? el.id : `${el.id}-${crypto.randomUUID().slice(0, 4)}`,
              points: segment,
            });
            splitCount++;
          }
          segment = [];
        } else {
          segment.push(p);
        }
      }
      if (segment.length >= 2) {
        out.push({
          ...el,
          id: splitCount === 0 ? el.id : `${el.id}-${crypto.randomUUID().slice(0, 4)}`,
          points: segment,
        });
      }
    }
    return out;
  };

  const createTextBoxAt = (pt: Point2D) => {
    const cleaned = localElements.filter((el) => !(el.type === 'text' && el.text.trim() === ''));
    const nextZ = cleaned.reduce((m, el) => Math.max(m, el.zIndex), 0) + 1;
    const isPdf = Boolean(page.pdfBlobId);
    const defaultContrast = !isPdf && getPaperColor(page.paperColor).isDark ? '#F5F5F7' : '#111827';
    // Use user's chosen activeColor unless it's invisible white on light paper/PDF
    const isLightBg = isPdf || !getPaperColor(page.paperColor).isDark;
    const chosenColor =
      isLightBg && activeColor.toLowerCase() === '#ffffff' ? defaultContrast : activeColor || defaultContrast;

    const newText: TextElement = {
      id: `txt-${crypto.randomUUID().slice(0, 8)}`,
      type: 'text',
      x: Math.max(12, Math.min(page.width - 180, pt.x - 16)),
      y: Math.max(12, Math.min(page.height - 64, pt.y - 14)),
      w: 240,
      h: 64,
      rotation: 0,
      text: '',
      fontChip: 'sans',
      fontSize: 18,
      bold: false,
      italic: false,
      underline: false,
      align: 'left',
      color: chosenColor,
      bgColor: 'transparent',
      preset: 'body',
      zIndex: nextZ,
      locked: false,
    };
    const next = [...cleaned, newText];
    setLocalElements(next);
    onCommitPageElements(page.id, next);
    onSelectIds([newText.id]);
    onStartEditText(newText);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button === 2) return;
    if (isGesturingRef.current) return;

    const pt = getPagePt(e.clientX, e.clientY);
    let hitTargetKind: 'none' | 'element_body' | 'handle_resize' | 'handle_rotate' = 'none';
    let hitHandle: HandleKind | null = null;
    let hitElement: PageElement | null = null;

    const topDown = [...localElements].sort((a, b) => b.zIndex - a.zIndex);

    // 1. Check active single-selected handles first (when Edit mode OR element is unlocked for text/select)
    if (selectedIds.length === 1) {
      const selEl = localElements.find((el) => el.id === selectedIds[0]);
      if (selEl && (tool === 'edit' || canHitElementWithTool(tool, Boolean(selEl.locked)))) {
        const rawBox =
          selEl.type === 'stroke'
            ? { ...getStrokeBoundingBox(selEl.points), rotation: 0 }
            : { x: selEl.x, y: selEl.y, w: selEl.w, h: selEl.h, rotation: selEl.rotation };
        const box: BoxRect = {
          x: rawBox.x,
          y: rawBox.y,
          w: Math.max(24, rawBox.w),
          h: Math.max(24, rawBox.h),
          rotation: rawBox.rotation,
        };
        const h = hitTestBoxAndHandles(pt, box, effectiveHitScale, 26);
        if (h === 'rotate' && selEl.type !== 'stroke') {
          hitTargetKind = 'handle_rotate';
          hitHandle = h;
          hitElement = selEl;
        } else if (h && h !== 'body' && h !== 'rotate') {
          hitTargetKind = 'handle_resize';
          hitHandle = h;
          hitElement = selEl;
        } else if (h === 'body') {
          hitTargetKind = 'element_body';
          hitHandle = 'body';
          hitElement = selEl;
        }
      }
    }

    // 2. Check element bodies only when allowed by active tool (locked items NEVER block pen/smartPen/eraser/hand!)
    if (hitTargetKind === 'none') {
      for (const el of topDown) {
        if (!canHitElementWithTool(tool, Boolean(el.locked))) continue;
        if (el.type === 'stroke') {
          if (hitTestStroke(el.points, pt, Math.max(14, el.width + 6) / effectiveHitScale)) {
            hitTargetKind = 'element_body';
            hitElement = el;
            break;
          }
        } else {
          const b = { x: el.x, y: el.y, w: el.w, h: el.h, rotation: el.rotation };
          const h = hitTestBoxAndHandles(pt, b, effectiveHitScale, 18);
          if (h) {
            hitTargetKind = 'element_body';
            hitElement = el;
            break;
          }
        }
      }
    }

    // 3. In Edit tool on PDF pages, check if user tapped a saved PDF highlight annotation
    if (tool === 'edit' && hitTargetKind === 'none' && (page.pdfAnnotations?.length ?? 0) > 0) {
      const hitAnn = [...page.pdfAnnotations].reverse().find((ann) =>
        ann.rects.some((r) => pt.x >= r.x - 4 && pt.x <= r.x + r.w + 4 && pt.y >= r.y - 4 && pt.y <= r.y + r.h + 4)
      );
      if (hitAnn) {
        e.stopPropagation();
        setSelectedPdfAnnId(hitAnn.id);
        onSelectIds([]);
        onStartEditText(null);
        setEditingStickyId(null);
        triggerHaptic(6);
        return;
      }
    }
    if (tool === 'edit') {
      setSelectedPdfAnnId(null);
    }

    const isTouch = e.pointerType === 'touch';

    const res = transitionOnPointerDown(pointerMachineRef.current, e.pointerId, {
      tool,
      pointerType: e.pointerType,
      fingerDraws,
      spacePressed: false,
      hitTargetKind,
      barrelEraser: (e.buttons & 32) !== 0,
    });
    pointerMachineRef.current = res.next;

    // Two-finger pinch or single-finger pan -> reset local pointer machine & let NotebookEditor drive 60fps CSS transform
    if (
      res.action === 'pinch_start' ||
      res.action === 'panning' ||
      (isTouch && !fingerDraws && (tool === 'pen' || tool === 'smartPen' || tool === 'eraser') && hitTargetKind === 'none')
    ) {
      pointerMachineRef.current = createPointerMachine();
      if (editingTextId) onStartEditText(null);
      if (editingStickyId) setEditingStickyId(null);
      if (tool === 'hand' && hitTargetKind === 'none') {
        lastHandDownClientRef.current = { x: e.clientX, y: e.clientY };
      }
      return;
    }

    // Tapping empty space in Edit tool locks all items back in place & clears selection
    if (res.action === 'editingIdle') {
      if (selectedIds.length > 0 || editingTextId || editingStickyId) {
        onDoneEditing?.();
      }
      return;
    }

    // Stop propagation to outer pan/zoom so dragging/drawing/resizing an element doesn't pan the page!
    e.stopPropagation();
    if (res.capture) {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
    }

    if (res.action === 'create_text') {
      setEditingStickyId(null);
      createTextBoxAt(pt);
      return;
    }

    if (res.action === 'dragging' && hitElement) {
      if (editingTextId && editingTextId !== hitElement.id) onStartEditText(null);
      if (editingStickyId && editingStickyId !== hitElement.id) setEditingStickyId(null);

      // Tapping an item in Edit mode unlocks & selects it (unless already manually locked? Tap to select unlocks it!)
      let workingElements = localElements;
      if (tool === 'edit' && hitElement.locked) {
        workingElements = localElements.map((x) =>
          x.id === hitElement!.id ? { ...x, locked: false } : x
        );
        latestElementsRef.current = workingElements;
        setLocalElements(workingElements);
      }

      const targetIds = selectedIds.includes(hitElement.id) ? selectedIds : [hitElement.id];
      onSelectIds(targetIds);
      const boxes = new Map<string, BoxRect>();
      for (const el of workingElements) {
        if (targetIds.includes(el.id)) {
          if (el.type === 'stroke') {
            const b = getStrokeBoundingBox(el.points);
            boxes.set(el.id, { x: b.x, y: b.y, w: Math.max(24, b.w), h: Math.max(24, b.h), rotation: 0 });
          } else {
            boxes.set(el.id, { x: el.x, y: el.y, w: el.w, h: el.h, rotation: el.rotation });
          }
        }
      }
      dragSessionRef.current = {
        mode: 'drag',
        startPagePt: pt,
        startClientPt: { x: e.clientX, y: e.clientY },
        moved: false,
        tappedBoxEl: hitElement,
        initialBoxes: boxes,
        initialElements: workingElements,
      };
      return;
    }

    if ((res.action === 'resizing' || res.action === 'rotating') && hitElement) {
      const box: BoxRect =
        hitElement.type === 'stroke'
          ? (() => {
              const b = getStrokeBoundingBox(hitElement.points);
              return { x: b.x, y: b.y, w: Math.max(24, b.w), h: Math.max(24, b.h), rotation: 0 };
            })()
          : { x: hitElement.x, y: hitElement.y, w: hitElement.w, h: hitElement.h, rotation: hitElement.rotation };
      const boxes = new Map<string, BoxRect>([[hitElement.id, box]]);
      dragSessionRef.current = {
        mode: res.action === 'rotating' ? 'rotate' : 'resize',
        startPagePt: pt,
        startClientPt: { x: e.clientX, y: e.clientY },
        moved: false,
        handle: hitHandle ?? 'se',
        initialBoxes: boxes,
        initialElements: localElements,
      };
      return;
    }

    if (res.action === 'selectMarquee') {
      onSelectIds([]);
      onStartEditText(null);
      setEditingStickyId(null);

      // In PDF pages, Select tool supports:
      // 1) Long-press + drag to select text (Copy / Cut to Notebook / Highlight)
      // 2) Draw rectangle to capture Picture / Area (resizable corner handles -> Copy to Notebook / Cancel)
      // 3) Direct tap on an embedded PDF image to select that image
      if (page.pdfBlobId && page.pdfPageNumber) {
        setPdfTextSel(null);
        setPdfAreaRect(null);
        const startSpanIdx = findSpanIndexAtPoint(pdfSpans, pt, 8);
        dragSessionRef.current = {
          mode: 'pdfSelectDrag',
          startPagePt: pt,
          startClientPt: { x: e.clientX, y: e.clientY },
          moved: false,
          pdfAnchorSpanIdx: startSpanIdx >= 0 ? startSpanIdx : undefined,
          initialBoxes: new Map(),
          initialElements: localElements,
        };
        clearLongPressTimer();
        longPressTimerRef.current = window.setTimeout(() => {
          const sess = dragSessionRef.current;
          if (!sess || sess.mode !== 'pdfSelectDrag' || sess.moved) return;
          const nearest =
            sess.pdfAnchorSpanIdx !== undefined
              ? sess.pdfAnchorSpanIdx
              : findNearestSpanIndex(pdfSpans, sess.startPagePt, 54);
          if (nearest >= 0) {
            sess.mode = 'pdfTextDrag';
            sess.pdfAnchorSpanIdx = nearest;
            const sel = selectTextSpansInRange(pdfSpans, nearest, nearest);
            if (sel.text) {
              triggerHaptic(12);
              const lastR = sel.rects[sel.rects.length - 1] ?? {
                x: sess.startPagePt.x,
                y: sess.startPagePt.y,
                w: 40,
                h: 20,
              };
              setPdfTextSel({
                text: sel.text,
                rects: sel.rects,
                menuAnchor: { x: lastR.x + lastR.w / 2, y: lastR.y },
              });
            }
          }
        }, 300);
        return;
      }

      setMarqueeRect({ x: pt.x, y: pt.y, w: 0, h: 0 });
      dragSessionRef.current = {
        mode: 'marquee',
        startPagePt: pt,
        startClientPt: { x: e.clientX, y: e.clientY },
        moved: false,
        initialBoxes: new Map(),
        initialElements: localElements,
      };
      return;
    }

    if (res.action === 'drawing') {
      onSelectIds([]);
      onStartEditText(null);
      setEditingStickyId(null);

      if (tool === 'eraser' || (e.buttons & 32) !== 0) {
        const next = eraseAtPoint(pt, localElements);
        setLocalElements(next);
        dragSessionRef.current = {
          mode: 'erase',
          startPagePt: pt,
          startClientPt: { x: e.clientX, y: e.clientY },
          moved: true,
          initialBoxes: new Map(),
          initialElements: next,
        };
        return;
      }

      const rawEvents = e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent];
      const pts: StrokePoint[] = rawEvents.map((ev) => {
        const p = getPagePt(ev.clientX, ev.clientY);
        return { x: p.x, y: p.y, pressure: ev.pressure || 0.5, t: Date.now() };
      });
      activePointsRef.current = pts;
      snappedShapeRef.current = null;
      scheduleActiveDraw();
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (isGesturingRef.current) {
      // Cancel active ink stroke if 2-finger pinch began
      if (activePointsRef.current.length > 0) {
        activePointsRef.current = [];
        snappedShapeRef.current = null;
        scheduleActiveDraw();
      }
      pointerMachineRef.current = createPointerMachine();
      dragSessionRef.current = null;
      return;
    }

    const snap = pointerMachineRef.current;
    if (snap.state === 'idle' || (snap.activePointerId !== null && snap.activePointerId !== e.pointerId)) {
      return;
    }

    const pt = getPagePt(e.clientX, e.clientY);

    if (dragSessionRef.current) {
      const sess = dragSessionRef.current;
      const moveScreenDist = Math.hypot(e.clientX - sess.startClientPt.x, e.clientY - sess.startClientPt.y);
      if (moveScreenDist > 5) {
        sess.moved = true;
        clearLongPressTimer();
      }

      if (sess.mode === 'pdfTextDrag') {
        const focusIdx = findNearestSpanIndex(pdfSpans, pt, 80);
        const anchor = sess.pdfAnchorSpanIdx ?? focusIdx;
        if (anchor >= 0 && focusIdx >= 0) {
          const sel = selectTextSpansInRange(pdfSpans, anchor, focusIdx);
          if (sel.text) {
            const firstR = sel.rects[0];
            setPdfTextSel({
              text: sel.text,
              rects: sel.rects,
              menuAnchor: { x: firstR.x + firstR.w / 2, y: firstR.y },
            });
          }
        }
        return;
      }

      if (sess.mode === 'pdfSelectDrag') {
        if (!sess.moved) return;
        const x = Math.max(0, Math.min(sess.startPagePt.x, pt.x));
        const y = Math.max(0, Math.min(sess.startPagePt.y, pt.y));
        const w = Math.min(page.width - x, Math.abs(pt.x - sess.startPagePt.x));
        const h = Math.min(page.height - y, Math.abs(pt.y - sess.startPagePt.y));
        setPdfAreaRect({ x, y, w, h });
        return;
      }

      if (sess.mode === 'pdfAreaResize' && sess.initialAreaRect && sess.cropCorner) {
        const dx = pt.x - sess.startPagePt.x;
        const dy = pt.y - sess.startPagePt.y;
        setPdfAreaRect(
          resizeAreaRectFromCorner(sess.initialAreaRect, sess.cropCorner, dx, dy, page.width, page.height)
        );
        return;
      }

      if (sess.mode === 'imageCropHandle' && sess.targetImageId && sess.initialCrop && sess.cropCorner) {
        const targetEl = sess.initialElements.find((x): x is ImageElement => x.id === sess.targetImageId);
        if (targetEl) {
          const dxNorm = (pt.x - sess.startPagePt.x) / Math.max(1, targetEl.w);
          const dyNorm = (pt.y - sess.startPagePt.y) / Math.max(1, targetEl.h);
          let left = sess.initialCrop.x;
          let top = sess.initialCrop.y;
          let right = sess.initialCrop.x + sess.initialCrop.w;
          let bottom = sess.initialCrop.y + sess.initialCrop.h;
          if (sess.cropCorner.includes('w')) left = Math.min(right - 0.12, Math.max(0, left + dxNorm));
          if (sess.cropCorner.includes('e')) right = Math.max(left + 0.12, Math.min(1, right + dxNorm));
          if (sess.cropCorner.includes('n')) top = Math.min(bottom - 0.12, Math.max(0, top + dyNorm));
          if (sess.cropCorner.includes('s')) bottom = Math.max(top + 0.12, Math.min(1, bottom + dyNorm));
          const nextCrop = normalizeCropRect({ x: left, y: top, w: right - left, h: bottom - top });
          const updated = sess.initialElements.map((x) =>
            x.id === sess.targetImageId && x.type === 'image' ? { ...x, crop: nextCrop } : x
          );
          latestElementsRef.current = updated;
          setLocalElements(updated);
        }
        return;
      }

      if (sess.mode === 'erase') {
        const next = eraseAtPoint(pt, sess.initialElements);
        sess.initialElements = next;
        latestElementsRef.current = next;
        setLocalElements(next);
        return;
      }

      if (sess.mode === 'marquee') {
        setMarqueeRect({
          x: Math.min(sess.startPagePt.x, pt.x),
          y: Math.min(sess.startPagePt.y, pt.y),
          w: Math.abs(pt.x - sess.startPagePt.x),
          h: Math.abs(pt.y - sess.startPagePt.y),
        });
        return;
      }

      const dx = pt.x - sess.startPagePt.x;
      const dy = pt.y - sess.startPagePt.y;

      if (sess.mode === 'drag') {
        if (!sess.moved) return;
        const updated = sess.initialElements.map((el) => {
          const init = sess.initialBoxes.get(el.id);
          if (!init) return el;
          if (el.locked && tool !== 'edit') return el;
          if (el.type === 'stroke') {
            return {
              ...el,
              locked: false,
              points: el.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })),
            };
          }
          return { ...el, locked: false, x: init.x + dx, y: init.y + dy };
        });
        latestElementsRef.current = updated;
        setLocalElements(updated);
        return;
      }

      if (sess.mode === 'resize' && sess.handle && sess.handle !== 'body' && sess.handle !== 'rotate') {
        const updated = sess.initialElements.map((el) => {
          const init = sess.initialBoxes.get(el.id);
          if (!init) return el;
          if (el.locked && tool !== 'edit') return el;
          if (el.type === 'stroke') {
            const resized = resizeBoxFromHandle(
              init,
              sess.handle as Exclude<HandleKind, 'body' | 'rotate'>,
              dx,
              dy,
              24,
              false
            );
            const sx = resized.w / Math.max(1, init.w);
            const sy = resized.h / Math.max(1, init.h);
            return {
              ...el,
              locked: false,
              points: el.points.map((p) => ({
                ...p,
                x: resized.x + (p.x - init.x) * sx,
                y: resized.y + (p.y - init.y) * sy,
              })),
            };
          }
          const lockAspect = el.type === 'image' ? el.aspectLocked : false;
          const resized = resizeBoxFromHandle(
            init,
            sess.handle as Exclude<HandleKind, 'body' | 'rotate'>,
            dx,
            dy,
            28,
            lockAspect
          );
          return { ...el, locked: false, x: resized.x, y: resized.y, w: resized.w, h: resized.h };
        });
        latestElementsRef.current = updated;
        setLocalElements(updated);
        return;
      }

      if (sess.mode === 'rotate') {
        const updated = sess.initialElements.map((el) => {
          const init = sess.initialBoxes.get(el.id);
          if (!init || el.type === 'stroke') return el;
          if (el.locked && tool !== 'edit') return el;
          const cx = init.x + init.w / 2;
          const cy = init.y + init.h / 2;
          const angle = (Math.atan2(pt.y - cy, pt.x - cx) * 180) / Math.PI + 90;
          return { ...el, locked: false, rotation: Math.round(angle) };
        });
        latestElementsRef.current = updated;
        setLocalElements(updated);
        return;
      }
    }

    if (snap.state === 'drawing') {
      const coalesced = e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent];
      const nextPts = coalesced.map((ev) => {
        const p = getPagePt(ev.clientX, ev.clientY);
        return { x: p.x, y: p.y, pressure: ev.pressure || 0.5, t: Date.now() };
      });
      activePointsRef.current.push(...nextPts);

      if (tool === 'smartPen' && smartPen.mode === 'shape' && smartPen.autoSnap) {
        if (shapeSnapTimerRef.current) window.clearTimeout(shapeSnapTimerRef.current);
        snappedShapeRef.current = null;
        shapeSnapTimerRef.current = window.setTimeout(() => {
          const detected = recognizeShapeFromStroke(activePointsRef.current, activeColor, penWidth, 1);
          if (detected) {
            snappedShapeRef.current = { id: 'preview', ...detected };
            triggerHaptic(10);
            scheduleActiveDraw();
          }
        }, 260);
      }

      scheduleActiveDraw();
    }
  };

  const finalizePointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    clearLongPressTimer();
    const prev = pointerMachineRef.current;
    pointerMachineRef.current = transitionOnPointerRelease(prev, e.pointerId);

    if (shapeSnapTimerRef.current) {
      window.clearTimeout(shapeSnapTimerRef.current);
      shapeSnapTimerRef.current = null;
    }

    if (isGesturingRef.current) {
      activePointsRef.current = [];
      snappedShapeRef.current = null;
      scheduleActiveDraw();
      dragSessionRef.current = null;
      return;
    }

    if (dragSessionRef.current) {
      const sess = dragSessionRef.current;
      dragSessionRef.current = null;

      if (sess.mode === 'pdfSelectDrag') {
        const pt = getPagePt(e.clientX, e.clientY);
        if (sess.moved) {
          setPdfAreaRect((cur) => {
            if (!cur || cur.w < 14 || cur.h < 14) return null;
            return cur;
          });
        } else {
          // Direct tap on an embedded PDF image picks it immediately
          const tappedImg = pdfImageRects.find(
            (r) => pt.x >= r.x && pt.x <= r.x + r.w && pt.y >= r.y && pt.y <= r.y + r.h
          );
          if (tappedImg) {
            triggerHaptic(8);
            setPdfAreaRect(tappedImg);
          } else {
            // Direct tap on text also offers quick single-span selection if they tapped a word
            const spanIdx = findSpanIndexAtPoint(pdfSpans, pt, 6);
            if (spanIdx >= 0) {
              const sel = selectTextSpansInRange(pdfSpans, spanIdx, spanIdx);
              if (sel.text) {
                const r = sel.rects[0];
                setPdfTextSel({
                  text: sel.text,
                  rects: sel.rects,
                  menuAnchor: { x: r.x + r.w / 2, y: r.y },
                });
              }
            }
          }
        }
        return;
      }

      if (sess.mode === 'pdfTextDrag' || sess.mode === 'pdfAreaResize') {
        return;
      }

      if (sess.mode === 'imageCropHandle') {
        onCommitPageElements(page.id, latestElementsRef.current);
        return;
      }

      if (sess.mode === 'marquee' && marqueeRect) {
        const matched = localElements
          .filter((el) => rectsIntersect(getElementBounds(el), marqueeRect))
          .map((el) => el.id);
        onSelectIds(matched);
        setMarqueeRect(null);
      } else if (sess.mode === 'drag' && !sess.moved && sess.tappedBoxEl) {
        const tapped = sess.tappedBoxEl;
        const now = Date.now();
        const wasAlreadySelected = selectedIds.includes(tapped.id);
        const isQuickDouble =
          lastTapInfoRef.current &&
          lastTapInfoRef.current.id === tapped.id &&
          now - lastTapInfoRef.current.time < 340;
        lastTapInfoRef.current = { id: tapped.id, time: now };

        if (tapped.type === 'text' && (wasAlreadySelected || isQuickDouble || tool === 'text' || tool === 'edit')) {
          onStartEditText(tapped);
        } else if (tapped.type === 'sticky' && (wasAlreadySelected || isQuickDouble || tool === 'edit')) {
          setEditingStickyId(tapped.id);
        }
      } else if (sess.moved || sess.mode === 'erase' || sess.mode === 'resize' || sess.mode === 'rotate') {
        onCommitPageElements(page.id, latestElementsRef.current);
      }
      return;
    }

    if (prev.state === 'drawing' && activePointsRef.current.length > 0) {
      const nextZ = localElements.reduce((m, el) => Math.max(m, el.zIndex), 0) + 1;
      let committedEl: PageElement | null = null;

      if (snappedShapeRef.current) {
        committedEl = {
          ...snappedShapeRef.current,
          id: `shp-${crypto.randomUUID().slice(0, 8)}`,
          zIndex: nextZ,
          locked: true,
        };
      } else if (tool === 'smartPen' && smartPen.mode === 'shape' && smartPen.autoSnap) {
        const autoShape = recognizeShapeFromStroke(activePointsRef.current, activeColor, penWidth, nextZ);
        if (autoShape) {
          committedEl = { id: `shp-${crypto.randomUUID().slice(0, 8)}`, ...autoShape, locked: true };
        }
      }

      if (!committedEl) {
        const isHL = tool === 'smartPen' && smartPen.mode === 'highlighter';
        const hlWidth = smartPen.highlighterWidth ?? Math.max(16, penWidth * 4);
        committedEl = {
          id: `stk-${crypto.randomUUID().slice(0, 8)}`,
          type: 'stroke',
          tool: isHL ? 'highlighter' : 'pen',
          points: activePointsRef.current,
          color: activeColor,
          width: isHL ? hlWidth : penWidth,
          opacity: isHL ? 0.34 : 1,
          zIndex: nextZ,
          locked: true,
        } satisfies StrokeElement;
      }

      activePointsRef.current = [];
      snappedShapeRef.current = null;
      scheduleActiveDraw();

      const next = [...localElements, committedEl];
      setLocalElements(next);
      onCommitPageElements(page.id, next);
    }
  };

  const selectedElements = useMemo(
    () => localElements.filter((el) => selectedIds.includes(el.id)),
    [localElements, selectedIds]
  );

  const selectedSingleImage =
    selectedElements.length === 1 && selectedElements[0].type === 'image'
      ? (selectedElements[0] as ImageElement)
      : null;

  const selectedSingleSticky =
    selectedElements.length === 1 && selectedElements[0].type === 'sticky'
      ? (selectedElements[0] as StickyElement)
      : null;

  const selectedSingleText =
    selectedElements.length === 1 && selectedElements[0].type === 'text'
      ? (selectedElements[0] as TextElement)
      : null;

  const selectedSingleBox =
    selectedElements.length === 1 && selectedElements[0].type !== 'stroke'
      ? selectedElements[0]
      : null;

  const selectedSingleStroke =
    selectedElements.length === 1 && selectedElements[0].type === 'stroke'
      ? (selectedElements[0] as StrokeElement)
      : null;

  const selectedPdfAnnotation = useMemo(
    () => (selectedPdfAnnId ? (page.pdfAnnotations ?? []).find((a) => a.id === selectedPdfAnnId) ?? null : null),
    [selectedPdfAnnId, page.pdfAnnotations]
  );

  const updateSingleElement = (id: string, fn: (el: PageElement) => PageElement) => {
    const next = localElements.map((el) => (el.id === id ? fn(el) : el));
    setLocalElements(next);
    onCommitPageElements(page.id, next);
  };

  const deleteSelected = () => {
    const next = localElements.filter((el) => !selectedIds.includes(el.id));
    setLocalElements(next);
    onCommitPageElements(page.id, next);
    onSelectIds([]);
    onStartEditText(null);
    setEditingStickyId(null);
  };

  const startHandleDrag = (
    e: React.PointerEvent<HTMLElement>,
    el: PageElement,
    handle: HandleKind
  ) => {
    e.stopPropagation();
    if (el.locked && tool !== 'edit') return;
    const pt = getPagePt(e.clientX, e.clientY);
    const box: BoxRect =
      el.type === 'stroke'
        ? (() => {
            const b = getStrokeBoundingBox(el.points);
            return { x: b.x, y: b.y, w: Math.max(24, b.w), h: Math.max(24, b.h), rotation: 0 };
          })()
        : { x: el.x, y: el.y, w: el.w, h: el.h, rotation: el.rotation };
    const boxes = new Map<string, BoxRect>([[el.id, box]]);
    pointerMachineRef.current = {
      state: handle === 'rotate' ? 'rotating' : 'resizing',
      activePointerId: e.pointerId,
      touchPointerIds: [],
    };
    dragSessionRef.current = {
      mode: handle === 'rotate' ? 'rotate' : 'resize',
      startPagePt: pt,
      startClientPt: { x: e.clientX, y: e.clientY },
      moved: true,
      handle,
      initialBoxes: boxes,
      initialElements: localElements,
    };
    try {
      activeCanvasRef.current?.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore synthetic pointer capture failure
    }
  };

  const startPdfAreaCornerDrag = (
    e: React.PointerEvent<HTMLElement>,
    corner: 'nw' | 'ne' | 'se' | 'sw'
  ) => {
    e.stopPropagation();
    e.preventDefault();
    if (!pdfAreaRect) return;
    const startPt = getPagePt(e.clientX, e.clientY);
    const initialArea = { ...pdfAreaRect };
    const pid = e.pointerId;
    pointerMachineRef.current = {
      state: 'resizing',
      activePointerId: pid,
      touchPointerIds: [],
    };
    dragSessionRef.current = {
      mode: 'pdfAreaResize',
      startPagePt: startPt,
      startClientPt: { x: e.clientX, y: e.clientY },
      moved: true,
      cropCorner: corner,
      initialAreaRect: initialArea,
      initialBoxes: new Map(),
      initialElements: localElements,
    };

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      const curPt = getPagePt(ev.clientX, ev.clientY);
      setPdfAreaRect(
        resizeAreaRectFromCorner(
          initialArea,
          corner,
          curPt.x - startPt.x,
          curPt.y - startPt.y,
          page.width,
          page.height
        )
      );
    };
    const cleanup = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      dragSessionRef.current = null;
      pointerMachineRef.current = createPointerMachine();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  const startImageCropCornerDrag = (
    e: React.PointerEvent<HTMLElement>,
    imgEl: ImageElement,
    corner: 'nw' | 'ne' | 'se' | 'sw'
  ) => {
    e.stopPropagation();
    e.preventDefault();
    const startPt = getPagePt(e.clientX, e.clientY);
    const initialCrop = imgEl.crop ? { ...imgEl.crop } : { x: 0, y: 0, w: 1, h: 1 };
    const initialElements = localElements;
    const pid = e.pointerId;
    pointerMachineRef.current = {
      state: 'resizing',
      activePointerId: pid,
      touchPointerIds: [],
    };
    dragSessionRef.current = {
      mode: 'imageCropHandle',
      startPagePt: startPt,
      startClientPt: { x: e.clientX, y: e.clientY },
      moved: true,
      cropCorner: corner,
      targetImageId: imgEl.id,
      initialCrop,
      initialBoxes: new Map(),
      initialElements,
    };

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      const curPt = getPagePt(ev.clientX, ev.clientY);
      const dxNorm = (curPt.x - startPt.x) / Math.max(1, imgEl.w);
      const dyNorm = (curPt.y - startPt.y) / Math.max(1, imgEl.h);
      let left = initialCrop.x;
      let top = initialCrop.y;
      let right = initialCrop.x + initialCrop.w;
      let bottom = initialCrop.y + initialCrop.h;
      if (corner.includes('w')) left = Math.min(right - 0.12, Math.max(0, left + dxNorm));
      if (corner.includes('e')) right = Math.max(left + 0.12, Math.min(1, right + dxNorm));
      if (corner.includes('n')) top = Math.min(bottom - 0.12, Math.max(0, top + dyNorm));
      if (corner.includes('s')) bottom = Math.max(top + 0.12, Math.min(1, bottom + dyNorm));
      const nextCrop = normalizeCropRect({ x: left, y: top, w: right - left, h: bottom - top });
      const updated = initialElements.map((x) =>
        x.id === imgEl.id && x.type === 'image' ? { ...x, crop: nextCrop } : x
      );
      latestElementsRef.current = updated;
      setLocalElements(updated);
    };
    const cleanup = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      dragSessionRef.current = null;
      pointerMachineRef.current = createPointerMachine();
      onCommitPageElements(page.id, latestElementsRef.current);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  const invScale = 1 / Math.max(0.62, Math.min(4.5, visualScale));

  const leafRadiusClass =
    leafSide === 'left'
      ? 'rounded-l-[8px] rounded-r-[2px]'
      : leafSide === 'right'
        ? 'rounded-r-[8px] rounded-l-[2px]'
        : 'rounded-[8px]';
  const leafShadowClass = leafSide
    ? 'shadow-[0_10px_28px_rgba(0,0,0,0.34)]'
    : 'shadow-[0_12px_36px_rgba(0,0,0,0.45)]';

  return (
    <div
      ref={containerRef}
      data-testid={`page-surface-${pageIndex}`}
      style={{ width: page.width, height: page.height }}
      className={`relative ${leafRadiusClass} ${leafShadowClass} overflow-hidden select-none shrink-0 bg-white touch-none`}
    >
      {onToggleBookmark && (
        <button
          type="button"
          aria-label={page.bookmarked ? `Remove bookmark on page ${pageIndex + 1}` : `Bookmark page ${pageIndex + 1}`}
          data-testid={`page-bookmark-ribbon-${pageIndex}`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onToggleBookmark(page.id);
          }}
          className={`absolute top-0 right-3 z-[26] w-7 h-9 rounded-b-lg flex items-center justify-center transition ${
            page.bookmarked
              ? 'bg-amber-500 text-white shadow-md opacity-100'
              : 'bg-black/15 text-slate-700 dark:text-white/80 opacity-40 hover:opacity-95'
          }`}
        >
          <Bookmark className={`w-4 h-4 ${page.bookmarked ? 'fill-current' : ''}`} />
        </button>
      )}
      {isMountedCanvas ? (
        <>
          <canvas
            ref={bgCanvasRef}
            style={{ width: page.width, height: page.height }}
            className="absolute inset-0 block pointer-events-none"
          />

          {/* PDF Page Render Error Fallback with Retry Button (never blank space) */}
          {page.pdfBlobId && pdfError && (
            <div
              data-testid={`pdf-error-${pageIndex}`}
              className="absolute inset-0 z-30 flex flex-col items-center justify-start pt-44 pb-28 bg-[#F8FAFC] text-[#111827] px-6 text-center gap-3"
            >
              <p className="text-[14px] font-semibold">Page {pageIndex + 1} failed to render</p>
              <p className="text-[12px] text-[#64748B] max-w-xs">{pdfError}</p>
              <button
                type="button"
                data-testid={`pdf-retry-btn-${pageIndex}`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  setPdfError(null);
                  setPdfRetryNonce((n) => n + 1);
                }}
                className="h-10 px-4 rounded-xl bg-[#D97706] text-white text-[13px] font-semibold inline-flex items-center gap-2 shadow cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                Retry
              </button>
            </div>
          )}

          {/* Accessible PDF Text Layer Overlay (aligned on top for text coordinates & search/selection) */}
          {page.pdfBlobId && pdfSpans.length > 0 && (
            <div
              data-testid={`pdf-text-layer-${pageIndex}`}
              aria-hidden="true"
              className="absolute inset-0 pointer-events-none z-[5]"
            >
              {pdfSpans.slice(0, 2500).map((sp, i) => (
                <span
                  key={i}
                  style={{
                    left: sp.x,
                    top: sp.y,
                    width: sp.w,
                    height: sp.h,
                    fontSize: Math.max(8, sp.h * 0.8),
                  }}
                  className="absolute text-transparent leading-none whitespace-pre overflow-hidden"
                >
                  {sp.str}
                </span>
              ))}
            </div>
          )}

          {/* Live Ink + Gesture Canvas (receives ink, marquee, PDF selection, drag, and tap-to-create-text) */}
          <canvas
            ref={activeCanvasRef}
            data-testid={`page-canvas-${pageIndex}`}
            style={{
              width: page.width,
              height: page.height,
              touchAction: 'none',
            }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finalizePointer}
            onPointerCancel={finalizePointer}
            onClick={(e) => {
              if (tool === 'edit' || tool === 'select' || tool === 'text') {
                e.stopPropagation();
                return;
              }
              if (tool !== 'hand' || isGesturingRef.current) return;
              const down = lastHandDownClientRef.current;
              lastHandDownClientRef.current = null;
              if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return;
              if (pdfSpans.length > 0) {
                const pt = getPagePt(e.clientX, e.clientY);
                const hitSpan = pdfSpans.find(
                  (sp) => pt.x >= sp.x && pt.x <= sp.x + sp.w && pt.y >= sp.y && pt.y <= sp.y + sp.h
                );
                if (hitSpan) {
                  onCommitPdfAnnotation(page.id, {
                    id: `ann-${crypto.randomUUID().slice(0, 8)}`,
                    kind: 'highlight',
                    color: activeColor === '#FFFFFF' || activeColor === '#111827' ? '#FBBF24' : activeColor,
                    text: hitSpan.str,
                    rects: [{ x: hitSpan.x, y: hitSpan.y, w: hitSpan.w, h: hitSpan.h }],
                    createdAt: Date.now(),
                  });
                  triggerHaptic(6);
                  return;
                }
              }
              onSelectIds([]);
              onStartEditText(null);
              setEditingStickyId(null);
            }}
            className="absolute inset-0 z-10 block"
          />

          {/* Crisp Text & Sticky Notes Layer (pointer-events-none when not typing so dragging/handles work seamlessly) */}
          {localElements
            .filter((el): el is TextElement | StickyElement => el.type === 'text' || el.type === 'sticky')
            .map((el) => {
              const isSelected = selectedIds.includes(el.id);
              const boxStyle: React.CSSProperties = {
                left: el.x,
                top: el.y,
                width: el.w,
                minHeight: el.h,
                transform: el.rotation ? `rotate(${el.rotation}deg)` : undefined,
              };

              if (el.type === 'sticky') {
                const isEditing = editingStickyId === el.id;
                const chip = getFontChip(el.fontChip);
                const fontSize = el.fontSize ?? 15;
                const textColor = el.color ?? '#111827';
                const align = el.align ?? 'left';
                const fontWeight = el.bold || chip.defaultBold ? 700 : 400;
                const fontStyle = el.italic ? 'italic' : 'normal';
                const textDecoration = el.underline ? 'underline' : 'none';

                return (
                  <div
                    key={el.id}
                    data-testid={`sticky-el-${el.id}`}
                    style={{
                      ...boxStyle,
                      height: el.h,
                      backgroundColor: el.bgColor,
                      transformOrigin: 'top center',
                      transform: `${el.rotation ? `rotate(${el.rotation}deg) ` : ''}perspective(520px) rotateX(var(--sn-sticky-sway, 0deg))`,
                    }}
                    onPointerDown={(e) => {
                      if (isEditing) e.stopPropagation();
                    }}
                      className={`absolute z-20 rounded-xl shadow-md p-2.5 flex flex-col ${
                        isEditing ? 'pointer-events-auto cursor-text' : 'pointer-events-none'
                      } ${isSelected ? 'ring-2 ring-[#D97706]' : ''}`}
                    >
                      {isEditing ? (
                        <textarea
                          value={el.text ?? ''}
                          autoFocus
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            const nextVal = e.target.value;
                            const nextList = localElements.map((x) =>
                              x.id === el.id ? { ...x, text: nextVal } : x
                            );
                            latestElementsRef.current = nextList;
                            setLocalElements(nextList);
                            onUpdateStickyElement(page.id, el.id, { text: nextVal });
                          }}
                          onBlur={() => {
                            setEditingStickyId(null);
                            const nextLocked = latestElementsRef.current.map((x) =>
                              x.id === el.id ? { ...x, locked: true } : x
                            );
                            latestElementsRef.current = nextLocked;
                            setLocalElements(nextLocked);
                            onCommitPageElements(page.id, nextLocked);
                          }}
                          placeholder="Sticky note…"
                          style={{
                            fontFamily: chip.cssFamily,
                            letterSpacing: chip.letterSpacing,
                            fontSize,
                            fontWeight,
                            fontStyle,
                            textDecoration,
                            textAlign: align,
                            color: textColor,
                          }}
                          className="w-full h-full bg-transparent resize-none focus:outline-none placeholder:text-black/40"
                        />
                      ) : (
                        <p
                          style={{
                            fontFamily: chip.cssFamily,
                            letterSpacing: chip.letterSpacing,
                            fontSize,
                            fontWeight,
                            fontStyle,
                            textDecoration,
                            textAlign: align,
                            color: textColor,
                          }}
                          className="whitespace-pre-wrap break-words leading-snug"
                        >
                          {el.text || 'Tap twice to type…'}
                        </p>
                      )}
                    </div>
                  );
                }

                const chip = getFontChip(el.fontChip);
                const isEditing = editingTextId === el.id;
                return (
                  <div
                    key={el.id}
                    data-testid={`text-el-${el.id}`}
                    style={{
                      ...boxStyle,
                      backgroundColor: el.bgColor !== 'transparent' ? el.bgColor : undefined,
                    }}
                    onPointerDown={(e) => {
                      if (isEditing) e.stopPropagation();
                    }}
                    className={`absolute z-20 rounded-md px-1.5 py-1 ${
                      isEditing ? 'pointer-events-auto cursor-text ring-2 ring-[#D97706]' : 'pointer-events-none'
                    }`}
                  >
                  {isEditing ? (
                    <textarea
                      ref={(node) => {
                        if (node && document.activeElement !== node) {
                          node.focus();
                        }
                      }}
                      value={el.text ?? ''}
                      autoFocus
                      rows={Math.max(2, (el.text ?? '').split('\n').length)}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => {
                        const val = e.target.value;
                        const nextH = Math.max(56, Math.ceil((val.split('\n').length + 0.5) * el.fontSize * 1.4));
                        const nextList = localElements.map((x) =>
                          x.id === el.id ? { ...x, text: val, h: nextH } : x
                        );
                        latestElementsRef.current = nextList;
                        setLocalElements(nextList);
                        onUpdateTextElement(page.id, el.id, { text: val, h: nextH });
                      }}
                      onBlur={() => {
                        onStartEditText(null);
                        const nextLocked = latestElementsRef.current.map((x) =>
                          x.id === el.id ? { ...x, locked: true } : x
                        );
                        latestElementsRef.current = nextLocked;
                        setLocalElements(nextLocked);
                        onCommitPageElements(page.id, nextLocked);
                      }}
                      placeholder="Type notes…"
                      style={{
                        fontFamily: chip.cssFamily,
                        letterSpacing: chip.letterSpacing,
                        fontSize: el.fontSize,
                        fontWeight: el.bold || chip.defaultBold ? 700 : 400,
                        fontStyle: el.italic ? 'italic' : 'normal',
                        textDecoration: el.underline ? 'underline' : 'none',
                        textAlign: el.align,
                        color: el.color,
                      }}
                      className="w-full bg-transparent resize-none focus:outline-none leading-snug"
                    />
                  ) : (
                    <p
                      style={{
                        fontFamily: chip.cssFamily,
                        letterSpacing: chip.letterSpacing,
                        fontSize: el.fontSize,
                        fontWeight: el.bold || chip.defaultBold ? 700 : 400,
                        fontStyle: el.italic ? 'italic' : 'normal',
                        textDecoration: el.underline ? 'underline' : 'none',
                        textAlign: el.align,
                        color: el.color,
                      }}
                      className="whitespace-pre-wrap break-words leading-snug"
                    >
                      {el.text || 'Tap twice to type…'}
                    </p>
                  )}
                </div>
              );
            })}

          {/* PDF Highlight Inspector when tapped in Edit mode */}
          {selectedPdfAnnotation && (
            <>
              {selectedPdfAnnotation.rects.map((r, i) => (
                <div
                  key={i}
                  style={{ left: r.x - 2, top: r.y - 2, width: r.w + 4, height: r.h + 4 }}
                  className="absolute z-30 border-2 border-[#D97706] rounded-[3px] pointer-events-none"
                />
              ))}
              {selectedPdfAnnotation.rects[0] && (
                <div
                  data-testid="pdf-ann-edit-bar"
                  onPointerDown={(e) => e.stopPropagation()}
                  style={{
                    left: Math.max(12, Math.min(page.width - 230, selectedPdfAnnotation.rects[0].x)),
                    top: Math.max(8, selectedPdfAnnotation.rects[0].y - 48),
                    transform: `scale(${invScale})`,
                    transformOrigin: 'bottom left',
                  }}
                  className="absolute z-40 rounded-full bg-black/88 backdrop-blur-xl border border-white/15 px-2.5 py-1 shadow-2xl flex items-center gap-1.5"
                >
                  {['#FBBF24', '#34D399', '#60A5FA', '#FB7185', '#D97706'].map((col) => (
                    <button
                      key={col}
                      type="button"
                      aria-label={`Highlight color ${col}`}
                      onClick={() => onUpdatePdfAnnotation?.(page.id, selectedPdfAnnotation.id, { color: col })}
                      className={`w-5 h-5 rounded-full border ${
                        selectedPdfAnnotation.color.toLowerCase() === col.toLowerCase()
                          ? 'border-white scale-110'
                          : 'border-white/30'
                      }`}
                      style={{ backgroundColor: col }}
                    />
                  ))}
                  <button
                    type="button"
                    aria-label="Delete highlight"
                    onClick={() => {
                      onErasePdfAnnotation?.(page.id, selectedPdfAnnotation.id);
                      setSelectedPdfAnnId(null);
                    }}
                    className="w-7 h-7 rounded-full text-rose-400 hover:bg-rose-500/15 flex items-center justify-center"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedPdfAnnId(null);
                      onDoneEditing?.();
                    }}
                    className="h-6 px-2 rounded-full bg-[#D97706] text-white text-[11px] font-semibold flex items-center gap-0.5"
                  >
                    <Check className="w-3 h-3" /> Done
                  </button>
                </div>
              )}
            </>
          )}

          {/* PDF Selected Text Highlight + Action Menu (Copy, Cut to Notebook, Highlight) */}
          {pdfTextSel && (
            <>
              {pdfTextSel.rects.map((r, i) => (
                <div
                  key={i}
                  style={{ left: r.x, top: r.y, width: r.w, height: r.h }}
                  className="absolute z-30 bg-amber-500/35 border border-amber-500/70 rounded-[2px] pointer-events-none"
                />
              ))}
              <div
                data-testid="pdf-text-menu"
                onPointerDown={(e) => e.stopPropagation()}
                style={{
                  left: Math.max(12, Math.min(page.width - 280, pdfTextSel.menuAnchor.x - 130)),
                  top: Math.max(8, pdfTextSel.menuAnchor.y - 46),
                  transform: `scale(${invScale})`,
                  transformOrigin: 'bottom center',
                }}
                className="absolute z-40 rounded-full bg-black/88 backdrop-blur-xl border border-white/15 px-2 py-1 shadow-2xl flex items-center gap-1"
              >
                <button
                  type="button"
                  onClick={() => {
                    onPdfCopyText(pdfTextSel.text);
                    setPdfTextSel(null);
                  }}
                  className="h-7 px-2.5 rounded-full text-[11px] font-medium text-white hover:bg-white/10 flex items-center gap-1"
                >
                  <Copy className="w-3 h-3 text-sky-400" />
                  Copy
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onPdfCutTextToNotebook(pdfTextSel.text);
                    setPdfTextSel(null);
                  }}
                  className="h-7 px-2.5 rounded-full text-[11px] font-semibold bg-[#D97706] text-white flex items-center gap-1"
                >
                  <Scissors className="w-3 h-3" />
                  Cut to Notebook
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onCommitPdfAnnotation(page.id, {
                      id: `ann-${crypto.randomUUID().slice(0, 8)}`,
                      kind: 'highlight',
                      color: activeColor === '#FFFFFF' || activeColor === '#111827' ? '#FBBF24' : activeColor,
                      text: pdfTextSel.text,
                      rects: pdfTextSel.rects,
                      locked: true,
                      createdAt: Date.now(),
                    });
                    setPdfTextSel(null);
                  }}
                  className="h-7 px-2.5 rounded-full text-[11px] font-medium text-amber-300 hover:bg-white/10 flex items-center gap-1"
                >
                  <Highlighter className="w-3 h-3" />
                  Highlight
                </button>
                <button
                  type="button"
                  aria-label="Cancel selection"
                  onClick={() => setPdfTextSel(null)}
                  className="w-7 h-7 rounded-full text-white/65 hover:bg-white/10 flex items-center justify-center"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </>
          )}

          {/* PDF Picture / Area Selection Rectangle with 4 Resizable Corner Handles */}
          {pdfAreaRect && (
            <div
              data-testid="pdf-area-selection"
              style={{
                left: pdfAreaRect.x,
                top: pdfAreaRect.y,
                width: pdfAreaRect.w,
                height: pdfAreaRect.h,
              }}
              className="absolute z-30 border-2 border-[#D97706] bg-amber-500/12 pointer-events-none"
            >
              {(
                [
                  { id: 'nw', pos: '-top-2 -left-2', cursor: 'nwse-resize' },
                  { id: 'ne', pos: '-top-2 -right-2', cursor: 'nesw-resize' },
                  { id: 'se', pos: '-bottom-2 -right-2', cursor: 'nwse-resize' },
                  { id: 'sw', pos: '-bottom-2 -left-2', cursor: 'nesw-resize' },
                ] as const
              ).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  aria-label={`Resize selection ${c.id}`}
                  onPointerDown={(e) => startPdfAreaCornerDrag(e, c.id)}
                  style={{ transform: `scale(${invScale})`, cursor: c.cursor }}
                  className={`pointer-events-auto absolute ${c.pos} w-4 h-4 rounded-full bg-white border-2 border-[#D97706] shadow`}
                />
              ))}

              <div
                data-testid="pdf-area-menu"
                onPointerDown={(e) => e.stopPropagation()}
                style={{
                  top: pdfAreaRect.y < 56 ? pdfAreaRect.h + 8 : -44,
                  left: 0,
                  transform: `scale(${invScale})`,
                  transformOrigin: pdfAreaRect.y < 56 ? 'top left' : 'bottom left',
                }}
                className="pointer-events-auto absolute flex items-center gap-1 rounded-full bg-black/88 backdrop-blur-xl border border-white/15 px-2 py-1 shadow-2xl whitespace-nowrap"
              >
                <button
                  type="button"
                  disabled={pdfAreaBusy}
                  onClick={async () => {
                    setPdfAreaBusy(true);
                    try {
                      await onPdfCopyAreaToNotebook(
                        pdfAreaRect,
                        page.pdfPageNumber ?? pageIndex + 1
                      );
                      setPdfAreaRect(null);
                    } finally {
                      setPdfAreaBusy(false);
                    }
                  }}
                  className="h-7 px-2.5 rounded-full bg-[#D97706] text-white text-[11px] font-semibold flex items-center gap-1"
                >
                  <Copy className="w-3 h-3" />
                  Copy to Notebook
                </button>
                <button
                  type="button"
                  disabled={pdfAreaBusy}
                  onClick={async () => {
                    setPdfAreaBusy(true);
                    try {
                      await onPdfCopyAreaToClipboard(
                        pdfAreaRect,
                        page.pdfPageNumber ?? pageIndex + 1
                      );
                      setPdfAreaRect(null);
                    } finally {
                      setPdfAreaBusy(false);
                    }
                  }}
                  className="h-7 px-2 rounded-full text-white hover:bg-white/10 text-[11px] font-medium"
                >
                  Copy
                </button>
                <button
                  type="button"
                  onClick={() => setPdfAreaRect(null)}
                  className="h-7 px-2 rounded-full text-white/65 hover:bg-white/10 text-[11px]"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* Selection Marquee Overlay */}
          {marqueeRect && (
            <div
              style={{
                left: marqueeRect.x,
                top: marqueeRect.y,
                width: marqueeRect.w,
                height: marqueeRect.h,
              }}
              className="absolute z-30 border-2 border-dashed border-[#D97706] bg-amber-500/15 pointer-events-none rounded-sm"
            />
          )}

          {/* Selection Bounding Box + Resize Handles for Single Selected Box OR Stroke */}
          {(selectedSingleBox || selectedSingleStroke) && (() => {
            const target = (selectedSingleBox ?? selectedSingleStroke)!;
            const rect =
              target.type === 'stroke'
                ? (() => {
                    const b = getStrokeBoundingBox(target.points);
                    return { x: b.x, y: b.y, w: Math.max(24, b.w), h: Math.max(24, b.h), rotation: 0 };
                  })()
                : { x: target.x, y: target.y, w: target.w, h: target.h, rotation: target.rotation };
            const isExplicitLocked = Boolean(target.locked) && tool !== 'edit';
            return (
              <div
                data-testid="selection-box"
                style={{
                  left: rect.x,
                  top: rect.y,
                  width: rect.w,
                  height: rect.h,
                  transform: rect.rotation ? `rotate(${rect.rotation}deg)` : undefined,
                }}
                className="absolute z-30 border-2 border-[#D97706] pointer-events-none"
              >
                {!isExplicitLocked && (
                  <>
                    {(
                      [
                        { id: 'nw', pos: '-top-2 -left-2', cursor: 'nwse-resize' },
                        { id: 'n', pos: '-top-2 left-1/2 -translate-x-1/2', cursor: 'ns-resize' },
                        { id: 'ne', pos: '-top-2 -right-2', cursor: 'nesw-resize' },
                        { id: 'e', pos: 'top-1/2 -right-2 -translate-y-1/2', cursor: 'ew-resize' },
                        { id: 'se', pos: '-bottom-2 -right-2', cursor: 'nwse-resize' },
                        { id: 's', pos: '-bottom-2 left-1/2 -translate-x-1/2', cursor: 'ns-resize' },
                        { id: 'sw', pos: '-bottom-2 -left-2', cursor: 'nesw-resize' },
                        { id: 'w', pos: 'top-1/2 -left-2 -translate-y-1/2', cursor: 'ew-resize' },
                      ] as const
                    ).map((h) => (
                      <button
                        key={h.id}
                        type="button"
                        aria-label={`Resize ${h.id}`}
                        onPointerDown={(e) => startHandleDrag(e, target, h.id)}
                        style={{ transform: `scale(${invScale})`, cursor: h.cursor }}
                        className={`pointer-events-auto absolute ${h.pos} w-4 h-4 rounded-full bg-white border-2 border-[#D97706] shadow`}
                      />
                    ))}

                    {target.type !== 'stroke' && (
                      <button
                        type="button"
                        aria-label="Rotate element"
                        onPointerDown={(e) => startHandleDrag(e, target, 'rotate')}
                        style={{
                          top: rect.y < 44 ? 'calc(100% + 12px)' : '-36px',
                          transform: `translateX(-50%) scale(${invScale})`,
                        }}
                        className="pointer-events-auto absolute left-1/2 w-5 h-5 rounded-full bg-[#D97706] border-2 border-white shadow cursor-grab flex items-center justify-center"
                      >
                        <RotateCw className="w-2.5 h-2.5 text-white" />
                      </button>
                    )}
                  </>
                )}

                {selectedSingleText && editingTextId !== selectedSingleText.id && (
                  <div
                    style={{
                      top: rect.y < 48 ? 'calc(100% + 8px)' : '-40px',
                      right: 0,
                      transform: `scale(${invScale})`,
                      transformOrigin: rect.y < 48 ? 'top right' : 'bottom right',
                    }}
                    className="pointer-events-auto absolute flex items-center gap-1 rounded-full bg-black/88 backdrop-blur-xl border border-white/15 px-1.5 py-0.5 shadow-xl"
                  >
                    <button
                      type="button"
                      aria-label="Edit text"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        onStartEditText(selectedSingleText);
                      }}
                      className="h-6 px-2 rounded-full text-[11px] font-medium text-amber-400 hover:bg-white/10 flex items-center gap-1"
                    >
                      <Edit3 className="w-3 h-3" /> Edit
                    </button>
                    <button
                      type="button"
                      aria-label="Delete text box"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteSelected();
                      }}
                      className="w-6 h-6 rounded-full text-rose-400 hover:bg-rose-500/15 flex items-center justify-center"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                )}

                {selectedSingleSticky && editingStickyId !== selectedSingleSticky.id && (
                  <div
                    style={{
                      top: rect.y < 48 ? 'calc(100% + 8px)' : '-40px',
                      right: 0,
                      transform: `scale(${invScale})`,
                      transformOrigin: rect.y < 48 ? 'top right' : 'bottom right',
                    }}
                    className="pointer-events-auto absolute flex items-center gap-1 rounded-full bg-black/88 backdrop-blur-xl border border-white/15 px-1.5 py-0.5 shadow-xl"
                  >
                    <button
                      type="button"
                      aria-label="Edit sticky text"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditingStickyId(selectedSingleSticky.id);
                      }}
                      className="h-6 px-2 rounded-full text-[11px] font-medium text-amber-400 hover:bg-white/10 flex items-center gap-1"
                    >
                      <Edit3 className="w-3 h-3" /> Edit
                    </button>
                    <button
                      type="button"
                      aria-label="Delete sticky note"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteSelected();
                      }}
                      className="w-6 h-6 rounded-full text-rose-400 hover:bg-rose-500/15 flex items-center justify-center"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                )}
              </div>
            );
          })()}

          {/* Multi-select Group Toolbar */}
          {selectedElements.length > 1 && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 z-40 rounded-full bg-black/88 backdrop-blur-xl border border-white/15 px-3 py-1.5 flex items-center gap-2 shadow-xl">
              <span className="text-[12px] font-medium text-amber-400">
                {selectedElements.length} selected
              </span>
              <button
                type="button"
                onClick={() => {
                  const next = localElements.map((el) =>
                    selectedIds.includes(el.id) && (el.type === 'stroke' || el.type === 'shape' || el.type === 'text')
                      ? { ...el, color: activeColor }
                      : el
                  );
                  setLocalElements(next);
                  onCommitPageElements(page.id, next);
                }}
                className="h-7 px-2.5 rounded-full bg-white/10 text-[11px] text-white"
              >
                Recolor
              </button>
              <button
                type="button"
                onClick={deleteSelected}
                className="h-7 px-2.5 rounded-full bg-rose-500/20 text-[11px] text-rose-400"
              >
                Delete
              </button>
              <button
                type="button"
                onClick={() => onDoneEditing?.()}
                className="h-7 px-2.5 rounded-full bg-[#D97706] text-[11px] text-white font-semibold"
              >
                Done
              </button>
            </div>
          )}

          {/* Contextual Image Controls (Replace, Ratio, Rotate, Crop, Adjust, Flip, Layer, Duplicate, Lock, Delete, Done) */}
          {selectedSingleImage &&
            croppingImageId !== selectedSingleImage.id &&
            adjustingImageId !== selectedSingleImage.id && (
            <div
              data-testid="image-controls-bar"
              onPointerDown={(e) => e.stopPropagation()}
              style={{
                top:
                  selectedSingleImage.y > 68
                    ? selectedSingleImage.y - 48
                    : Math.min(page.height - 52, selectedSingleImage.y + selectedSingleImage.h + 12),
                maxWidth: Math.max(280, Math.round((page.width * 0.94) / Math.max(1, invScale))),
                transform: `translateX(-50%) scale(${invScale})`,
                transformOrigin: 'center bottom',
              }}
              className="absolute left-1/2 z-40 overflow-x-auto no-scrollbar rounded-full bg-black/88 backdrop-blur-xl border border-white/15 px-2 py-1 flex items-center gap-1 shadow-xl"
            >
              {onReplaceImage && (
                <button
                  type="button"
                  title="Replace image (uncompressed)"
                  aria-label="Replace image"
                  onClick={() => onReplaceImage(page.id, selectedSingleImage.id)}
                  className="h-8 px-2.5 rounded-full text-[11px] font-medium text-emerald-400 hover:bg-white/10 flex items-center gap-1 shrink-0"
                >
                  <ImagePlus className="w-3.5 h-3.5" />
                  Replace
                </button>
              )}
              <button
                type="button"
                title="Rotate 90°"
                aria-label="Rotate image 90 degrees"
                onClick={() =>
                  updateSingleElement(selectedSingleImage.id, (el) =>
                    el.type === 'image' ? { ...el, rotation: (el.rotation + 90) % 360 } : el
                  )
                }
                className="h-8 w-8 rounded-full flex items-center justify-center text-white hover:bg-white/10"
              >
                <RotateCw className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title="Crop image"
                aria-label="Crop image"
                onClick={() => {
                  setAdjustingImageId(null);
                  setCroppingImageId(croppingImageId === selectedSingleImage.id ? null : selectedSingleImage.id);
                }}
                className={`h-8 w-8 rounded-full flex items-center justify-center hover:bg-white/10 shrink-0 ${
                  croppingImageId === selectedSingleImage.id ? 'bg-amber-500/20 text-amber-400' : 'text-white'
                }`}
              >
                <Crop className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title="Brightness and contrast"
                aria-label="Adjust brightness and contrast"
                onClick={() => {
                  setCroppingImageId(null);
                  setAdjustingImageId(adjustingImageId === selectedSingleImage.id ? null : selectedSingleImage.id);
                }}
                className={`h-8 w-8 rounded-full flex items-center justify-center hover:bg-white/10 shrink-0 ${
                  adjustingImageId === selectedSingleImage.id ? 'bg-amber-500/20 text-amber-400' : 'text-white'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title="Flip horizontal"
                onClick={() =>
                  updateSingleElement(selectedSingleImage.id, (el) =>
                    el.type === 'image' ? { ...el, flipX: !el.flipX } : el
                  )
                }
                className="h-8 w-8 rounded-full flex items-center justify-center text-white hover:bg-white/10 shrink-0"
              >
                <FlipHorizontal className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title="Flip vertical"
                onClick={() =>
                  updateSingleElement(selectedSingleImage.id, (el) =>
                    el.type === 'image' ? { ...el, flipY: !el.flipY } : el
                  )
                }
                className="h-8 w-8 rounded-full flex items-center justify-center text-white hover:bg-white/10 shrink-0"
              >
                <FlipVertical className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title="Bring forward"
                onClick={() => {
                  const maxZ = localElements.reduce((m, x) => Math.max(m, x.zIndex), 0);
                  updateSingleElement(selectedSingleImage.id, (el) => ({ ...el, zIndex: maxZ + 1 }));
                }}
                className="h-8 w-8 rounded-full flex items-center justify-center text-white hover:bg-white/10 shrink-0"
              >
                <ArrowUp className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title="Send back"
                onClick={() => {
                  const minZ = localElements.reduce((m, x) => Math.min(m, x.zIndex), 1);
                  updateSingleElement(selectedSingleImage.id, (el) => ({ ...el, zIndex: minZ - 1 }));
                }}
                className="h-8 w-8 rounded-full flex items-center justify-center text-white hover:bg-white/10 shrink-0"
              >
                <ArrowDown className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title="Duplicate"
                onClick={() => {
                  const maxZ = localElements.reduce((m, x) => Math.max(m, x.zIndex), 0);
                  const copy: ImageElement = {
                    ...selectedSingleImage,
                    id: `el-img-${crypto.randomUUID().slice(0, 8)}`,
                    x: selectedSingleImage.x + 24,
                    y: selectedSingleImage.y + 24,
                    zIndex: maxZ + 1,
                    locked: false,
                  };
                  const next = [...localElements, copy];
                  setLocalElements(next);
                  onCommitPageElements(page.id, next);
                  onSelectIds([copy.id]);
                }}
                className="h-8 w-8 rounded-full flex items-center justify-center text-white hover:bg-white/10 shrink-0"
              >
                <Copy className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title="Delete photo"
                aria-label="Delete photo"
                onClick={deleteSelected}
                className="h-8 w-8 rounded-full flex items-center justify-center text-rose-400 hover:bg-rose-500/15 shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onDoneEditing?.()}
                className="h-7 px-2.5 rounded-full bg-[#D97706] text-white text-[11px] font-semibold flex items-center gap-1 shrink-0"
              >
                <Check className="w-3 h-3" /> Done
              </button>
            </div>
          )}

          {/* Interactive 4-Corner Crop Overlay + Bar on Selected Image */}
          {selectedSingleImage && croppingImageId === selectedSingleImage.id && (() => {
            const crop = selectedSingleImage.crop ?? { x: 0, y: 0, w: 1, h: 1 };
            const cx = selectedSingleImage.x + crop.x * selectedSingleImage.w;
            const cy = selectedSingleImage.y + crop.y * selectedSingleImage.h;
            const cw = crop.w * selectedSingleImage.w;
            const ch = crop.h * selectedSingleImage.h;
            return (
              <>
                <div
                  style={{ left: cx, top: cy, width: cw, height: ch }}
                  className="absolute z-40 border-2 border-dashed border-[#34D399] pointer-events-none"
                >
                  {(
                    [
                      { id: 'nw', pos: '-top-2 -left-2', cursor: 'nwse-resize' },
                      { id: 'ne', pos: '-top-2 -right-2', cursor: 'nesw-resize' },
                      { id: 'se', pos: '-bottom-2 -right-2', cursor: 'nwse-resize' },
                      { id: 'sw', pos: '-bottom-2 -left-2', cursor: 'nesw-resize' },
                    ] as const
                  ).map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      aria-label={`Crop corner ${c.id}`}
                      onPointerDown={(e) => startImageCropCornerDrag(e, selectedSingleImage, c.id)}
                      style={{ transform: `scale(${invScale})`, cursor: c.cursor }}
                      className={`pointer-events-auto absolute ${c.pos} w-4 h-4 rounded-full bg-[#34D399] border-2 border-white shadow`}
                    />
                  ))}
                </div>
                <div
                  onPointerDown={(e) => e.stopPropagation()}
                  style={{
                    top:
                      selectedSingleImage.y > 68
                        ? selectedSingleImage.y - 48
                        : Math.min(page.height - 52, selectedSingleImage.y + selectedSingleImage.h + 12),
                    maxWidth: Math.max(260, Math.round((page.width * 0.92) / Math.max(1, invScale))),
                    transform: `translateX(-50%) scale(${invScale})`,
                    transformOrigin: 'center bottom',
                  }}
                  className="absolute left-1/2 z-40 rounded-full bg-black/88 backdrop-blur-xl border border-emerald-400/40 px-3 py-1.5 flex items-center gap-2 shadow-xl whitespace-nowrap overflow-x-auto no-scrollbar"
                >
                  <span className="text-[11px] text-[#34D399]">Crop:</span>
                  <button
                    type="button"
                    onClick={() =>
                      updateSingleElement(selectedSingleImage.id, (el) =>
                        el.type === 'image' ? { ...el, crop: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 } } : el
                      )
                    }
                    className="text-[11px] px-2 py-0.5 rounded bg-white/10 text-white"
                  >
                    Center 80%
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      updateSingleElement(selectedSingleImage.id, (el) =>
                        el.type === 'image' ? { ...el, crop: null } : el
                      )
                    }
                    className="text-[11px] px-2 py-0.5 rounded bg-white/10 text-[#A1A1AA]"
                  >
                    Reset
                  </button>
                  <button
                    type="button"
                    onClick={() => setCroppingImageId(null)}
                    className="text-[11px] px-2 py-0.5 rounded bg-[#34D399] text-black font-semibold flex items-center gap-0.5"
                  >
                    <Check className="w-3 h-3" /> Done
                  </button>
                </div>
              </>
            );
          })()}

          {/* Photo Brightness & Contrast Adjust Bar */}
          {selectedSingleImage && adjustingImageId === selectedSingleImage.id && (
            <div
              data-testid="image-adjust-bar"
              onPointerDown={(e) => e.stopPropagation()}
              style={
                selectedSingleImage.y > 140
                  ? {
                      top: selectedSingleImage.y - 12,
                      maxWidth: Math.max(260, Math.round((page.width * 0.92) / Math.max(1, invScale))),
                      transform: `translate(-50%, -100%) scale(${invScale})`,
                      transformOrigin: 'center bottom',
                    }
                  : {
                      top: Math.min(page.height - 20, selectedSingleImage.y + selectedSingleImage.h + 14),
                      maxWidth: Math.max(260, Math.round((page.width * 0.92) / Math.max(1, invScale))),
                      transform: `translateX(-50%) scale(${invScale})`,
                      transformOrigin: 'center top',
                    }
              }
              className="absolute left-1/2 z-40 rounded-[16px] bg-black/88 backdrop-blur-xl border border-white/15 px-3.5 py-2.5 flex flex-wrap items-center gap-2.5 shadow-2xl"
            >
              <label className="flex items-center gap-2 text-[11px] text-[#A1A1AA]">
                Brightness
                <input
                  type="range"
                  aria-label="Image brightness"
                  min={50}
                  max={160}
                  step={5}
                  value={selectedSingleImage.brightness ?? 100}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    setLocalElements((prev) =>
                      prev.map((x) => (x.id === selectedSingleImage.id && x.type === 'image' ? { ...x, brightness: val } : x))
                    );
                  }}
                  onMouseUp={() => onCommitPageElements(page.id, latestElementsRef.current)}
                  onTouchEnd={() => onCommitPageElements(page.id, latestElementsRef.current)}
                  className="w-20 accent-[#D97706]"
                />
                <span className="text-white tabular-nums w-8">{selectedSingleImage.brightness ?? 100}%</span>
              </label>
              <label className="flex items-center gap-2 text-[11px] text-white/70">
                Contrast
                <input
                  type="range"
                  aria-label="Image contrast"
                  min={50}
                  max={160}
                  step={5}
                  value={selectedSingleImage.contrast ?? 100}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    setLocalElements((prev) =>
                      prev.map((x) => (x.id === selectedSingleImage.id && x.type === 'image' ? { ...x, contrast: val } : x))
                    );
                  }}
                  onMouseUp={() => onCommitPageElements(page.id, latestElementsRef.current)}
                  onTouchEnd={() => onCommitPageElements(page.id, latestElementsRef.current)}
                  className="w-20 accent-[#D97706]"
                />
                <span className="text-white tabular-nums w-8">{selectedSingleImage.contrast ?? 100}%</span>
              </label>
              <button
                type="button"
                onClick={() =>
                  updateSingleElement(selectedSingleImage.id, (el) =>
                    el.type === 'image' ? { ...el, brightness: 100, contrast: 100 } : el
                  )
                }
                className="text-[11px] px-2 py-1 rounded bg-white/10 text-white/75"
              >
                Reset
              </button>
              <button
                type="button"
                onClick={() => setAdjustingImageId(null)}
                className="text-[11px] px-2.5 py-1 rounded bg-[#D97706] text-white font-semibold"
              >
                Done
              </button>
            </div>
          )}

          {/* Contextual Sticky Note Background Color Picker */}
          {selectedSingleSticky && editingStickyId !== selectedSingleSticky.id && (
            <div
              onPointerDown={(e) => e.stopPropagation()}
              className="hidden sm:flex absolute bottom-3 left-1/2 -translate-x-1/2 z-40 rounded-full bg-black/88 backdrop-blur-xl border border-white/15 px-2.5 py-1.5 items-center gap-2 shadow-xl"
            >
              {STICKY_COLORS.map((sc) => (
                <button
                  key={sc.hex}
                  type="button"
                  aria-label={`Sticky ${sc.label}`}
                  onClick={() =>
                    updateSingleElement(selectedSingleSticky.id, (el) =>
                      el.type === 'sticky' ? { ...el, bgColor: sc.hex } : el
                    )
                  }
                  className={`w-6 h-6 rounded-full border ${
                    selectedSingleSticky.bgColor === sc.hex ? 'border-white scale-110' : 'border-black/20'
                  }`}
                  style={{ backgroundColor: sc.hex }}
                />
              ))}
              <button
                type="button"
                title="Delete sticky note"
                onClick={deleteSelected}
                className="ml-1 w-7 h-7 rounded-full flex items-center justify-center text-rose-400 hover:bg-rose-500/15"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </>
      ) : (
        <div
          className="w-full h-full flex items-center justify-center text-xs text-slate-400"
          style={{ backgroundColor: getPaperColor(page.paperColor).bgHex }}
        >
          Page {pageIndex + 1}
        </div>
      )}
    </div>
  );
};

export const VirtualizedPageSurface = React.memo(VirtualizedPageSurfaceComponent);
