import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { FilePlus2 } from 'lucide-react';
import { triggerHaptic } from '../../lib/constants';
import {
  classifyPageTurnGesture,
  computeCurlLighting,
  detectEdgeZone,
  DRAW_BEZEL_PX,
  getDisplaySpreadSlots,
  getSpreadPageIndices,
  getStepTargetPageIndex,
  getTurnDeltaForSide,
  getVisibleWindowIndices,
  isSpreadLayout,
  shouldCompleteTurn,
  stepSpring,
} from '../../lib/pageTurn';
import { playSoftPaperTurnSound } from '../../lib/pageTurnAudio';
import {
  applyRubberBand,
  clampPanOffset,
  clampRelativeZoom,
  computePanBounds,
  PAN_ZOOM_MAX,
  PAN_ZOOM_MIN,
  toggleDoubleTapZoom,
  zoomAroundViewportPoint,
  type PanZoomState,
} from '../../lib/panZoom';
import type { PageRect } from '../../lib/pdfSelect';
import type {
  EditorTool,
  EraserMode,
  PageElement,
  PageTurnDirection,
  PdfTextAnnotation,
  StickyElement,
  StudyFile,
  StudyPage,
  TextElement,
} from '../../types/models';
import { ErrorBoundary } from '../ErrorBoundary';
import { VirtualizedPageSurface, type SmartPenConfig } from './VirtualizedPageSurface';

export interface PageTurnStageHandle {
  turnByStep: (deltaSign: -1 | 1) => void;
  turnToPage: (targetIdx: number) => void;
  animateZoomTo: (targetZoom: number, fx?: number, fy?: number) => void;
  resetZoom: () => void;
  getZoom: () => number;
}

interface PageTurnStageProps {
  file: StudyFile;
  pages: StudyPage[];
  currentPageIdx: number;
  direction: PageTurnDirection;
  simpleMode: boolean;
  soundEnabled: boolean;
  hapticsEnabled: boolean;
  viewVersion: number;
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
  onPdfCopyText: (text: string) => void;
  onPdfCutTextToNotebook: (text: string) => void;
  onPdfCopyAreaToNotebook: (rect: PageRect, pageNumber: number) => Promise<void>;
  onPdfCopyAreaToClipboard: (rect: PageRect, pageNumber: number) => Promise<void>;
  onToggleBookmark: (pageId: string) => void;
  onChangePage: (newIdx: number, opts?: { isJump?: boolean }) => void;
  onZoomSettled: (zoom: number, displayPct: number) => void;
  onZoomLivePct?: (pct: number) => void;
  onAddPageAtEnd?: () => void;
  onStylusDetected?: () => void;
  onStageBackgroundClick?: () => void;
}

interface ActiveTurnSession {
  fromAnchorIdx: number;
  targetAnchorIdx: number;
  deltaSign: -1 | 1;
  dragSign: -1 | 1; // screen horizontal direction of turn (-1 = right-to-left swipe, +1 = left-to-right swipe)
  hingeSide: 'left' | 'right'; // edge of turning leaf attached to spine/binding
  initialProgress: number;
  cornerYRatio: number;
  isBoundaryBounce: boolean;
}

export const PageTurnStage = forwardRef<PageTurnStageHandle, PageTurnStageProps>(
  (
    {
      file,
      pages,
      currentPageIdx,
      direction,
      simpleMode,
      soundEnabled,
      hapticsEnabled,
      viewVersion,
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
      onPdfCopyText,
      onPdfCutTextToNotebook,
      onPdfCopyAreaToNotebook,
      onPdfCopyAreaToClipboard,
      onToggleBookmark,
      onChangePage,
      onZoomSettled,
      onZoomLivePct,
      onAddPageAtEnd,
      onStylusDetected,
      onStageBackgroundClick,
    },
    ref
  ) => {
    const viewportRef = useRef<HTMLDivElement | null>(null);
    const stageRef = useRef<HTMLDivElement | null>(null);
    const turningLeafRef = useRef<HTMLDivElement | null>(null);
    const frontFaceRef = useRef<HTMLDivElement | null>(null);
    const backFaceRef = useRef<HTMLDivElement | null>(null);
    const underShadowRef = useRef<HTMLDivElement | null>(null);
    const foldSheenRef = useRef<HTMLDivElement | null>(null);
    const simpleOutRef = useRef<HTMLDivElement | null>(null);
    const simpleInRef = useRef<HTMLDivElement | null>(null);

    const [viewportDims, setViewportDims] = useState(() => ({
      w: typeof window !== 'undefined' ? window.innerWidth : 390,
      h: typeof window !== 'undefined' ? Math.max(400, window.innerHeight - 56) : 700,
    }));
    const [settledZoom, setSettledZoom] = useState(1.0);
    const [lowFpsFallback, setLowFpsFallback] = useState(false);
    const [endBounceNotice, setEndBounceNotice] = useState(false);

    const [turnSession, setTurnSession] = useState<ActiveTurnSession | null>(null);
    const turnSessionRef = useRef<ActiveTurnSession | null>(null);
    turnSessionRef.current = turnSession;

    const turnProgressRef = useRef(0);
    const turnAnimRafRef = useRef<number | null>(null);
    const zoomAnimRafRef = useRef<number | null>(null);
    const transformRafRef = useRef<number | null>(null);
    const settleTimerRef = useRef<number | null>(null);
    const slowFramesRef = useRef(0);

    const effectiveSimpleMode = simpleMode || lowFpsFallback;
    const isSpread = isSpreadLayout(viewportDims.w, viewportDims.h);

    const refPage = pages[currentPageIdx] ?? pages[0] ?? { width: 816, height: 1056 };
    const stageNaturalWidth = isSpread ? refPage.width * 2 + 4 : refPage.width;
    const stageNaturalHeight = refPage.height;

    const fitScale = useMemo(() => {
      const padX = isSpread ? 48 : 24;
      const padY = 128; // leave clean headroom for bottom scrubber + tool bar
      const availW = Math.max(180, viewportDims.w - padX);
      const availH = Math.max(220, viewportDims.h - padY);
      return Math.max(0.14, Math.min(availW / stageNaturalWidth, availH / stageNaturalHeight));
    }, [viewportDims.w, viewportDims.h, isSpread, stageNaturalWidth, stageNaturalHeight]);

    const fitScaleRef = useRef(fitScale);
    fitScaleRef.current = fitScale;

    const pzRef = useRef<PanZoomState>({ zoom: 1.0, tx: 0, ty: 0 });

    const getCenterOffset = useCallback(
      (zoomVal: number, vw: number, vh: number, fScale: number) => {
        const scaledW = stageNaturalWidth * fScale * zoomVal;
        const scaledH = stageNaturalHeight * fScale * zoomVal;
        return {
          tx: (vw - scaledW) / 2,
          ty: Math.max(12, (vh - 100 - scaledH) / 2),
        };
      },
      [stageNaturalWidth, stageNaturalHeight]
    );

    const getBoundsForZoom = useCallback(
      (zoomVal = pzRef.current.zoom) => {
        const { w, h } = viewportDims;
        const cssScale = fitScale * zoomVal;
        if (zoomVal <= 1.02) {
          const c = getCenterOffset(zoomVal, w, h, fitScale);
          return { minTx: c.tx, maxTx: c.tx, minTy: c.ty, maxTy: c.ty };
        }
        return computePanBounds(w, h - 84, stageNaturalWidth, stageNaturalHeight, cssScale, 20);
      },
      [viewportDims, fitScale, getCenterOffset, stageNaturalWidth, stageNaturalHeight]
    );

    const syncStageTransformNow = useCallback(() => {
      transformRafRef.current = null;
      const stage = stageRef.current;
      if (!stage) return;
      const { zoom, tx, ty } = pzRef.current;
      const cssScale = fitScaleRef.current * zoom;
      stage.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${cssScale.toFixed(5)})`;
    }, []);

    const scheduleStageTransform = useCallback(() => {
      if (transformRafRef.current !== null) return;
      transformRafRef.current = requestAnimationFrame(syncStageTransformNow);
    }, [syncStageTransformNow]);

    const scheduleZoomSettle = useCallback(() => {
      if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current);
      const livePct = Math.round(pzRef.current.zoom * 100);
      onZoomLivePct?.(livePct);
      settleTimerRef.current = window.setTimeout(() => {
        const finalZ = pzRef.current.zoom;
        setSettledZoom(finalZ);
        onZoomSettled(finalZ, Math.round(finalZ * 100));
      }, 150);
    }, [onZoomLivePct, onZoomSettled]);

    // Resize observer keeps book centered cleanly on orientation / window changes
    useEffect(() => {
      const el = viewportRef.current;
      if (!el) return;
      const update = () => {
        const w = el.clientWidth || window.innerWidth;
        const h = el.clientHeight || Math.max(400, window.innerHeight - 56);
        setViewportDims({ w, h });
        const fScale = Math.max(
          0.14,
          Math.min(
            Math.max(180, w - (isSpreadLayout(w, h) ? 48 : 24)) / stageNaturalWidth,
            Math.max(220, h - 128) / stageNaturalHeight
          )
        );
        fitScaleRef.current = fScale;
        if (pzRef.current.zoom <= 1.02) {
          const c = getCenterOffset(pzRef.current.zoom, w, h, fScale);
          pzRef.current = { ...pzRef.current, tx: c.tx, ty: c.ty };
        }
        scheduleStageTransform();
      };
      update();
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }, [stageNaturalWidth, stageNaturalHeight, getCenterOffset, scheduleStageTransform]);

    const applyTurnProgressDom = useCallback(
      (progressRaw: number, sess: ActiveTurnSession | null) => {
        const sessActive = sess ?? turnSessionRef.current;
        if (!sessActive) return;
        const p = Math.max(0, Math.min(1, progressRaw));
        turnProgressRef.current = p;

        if (effectiveSimpleMode) {
          const slideDist = stageNaturalWidth * 0.28;
          if (simpleOutRef.current) {
            const x = sessActive.dragSign * slideDist * p;
            simpleOutRef.current.style.transform = `translate3d(${x.toFixed(1)}px, 0, 0)`;
            simpleOutRef.current.style.opacity = `${Math.max(0, 1 - p * 1.15).toFixed(3)}`;
          }
          if (simpleInRef.current) {
            const x = -sessActive.dragSign * slideDist * (1 - p);
            simpleInRef.current.style.transform = `translate3d(${x.toFixed(1)}px, 0, 0)`;
            simpleInRef.current.style.opacity = `${Math.min(1, 0.25 + p * 0.75).toFixed(3)}`;
          }
          return;
        }

        const leaf = turningLeafRef.current;
        if (!leaf) return;

        // Compute realistic paper hinge rotation
        // Forward in LTR (hinge left, dragSign -1): 0 -> -180deg
        // Backward in LTR (hinge left in spread, or hinge left in single): -180deg -> 0deg
        let rotY = 0;
        const cornerShift = (sessActive.cornerYRatio - 0.5) * 1.4;
        const light = computeCurlLighting(p);

        if (sessActive.hingeSide === 'left') {
          rotY = sessActive.deltaSign > 0 ? -180 * p : -180 * (1 - p);
        } else {
          rotY = sessActive.deltaSign > 0 ? 180 * p : 180 * (1 - p);
        }

        const tiltX = light.cornerLiftDeg * cornerShift;
        leaf.style.transform = `rotateY(${rotY.toFixed(2)}deg) rotateX(${tiltX.toFixed(2)}deg)`;
        leaf.style.setProperty('--sn-sticky-sway', `${light.stickySwayDeg.toFixed(2)}deg`);

        // Toggle face brightness subtly with curve angle
        if (frontFaceRef.current) {
          const frontVisible = Math.abs(rotY) <= 90;
          frontFaceRef.current.style.opacity = frontVisible ? '1' : '0';
        }
        if (backFaceRef.current) {
          const backVisible = Math.abs(rotY) > 90;
          backFaceRef.current.style.opacity = backVisible ? '1' : '0';
        }
        if (underShadowRef.current) {
          underShadowRef.current.style.opacity = `${light.underShadowOpacity}`;
        }
        if (foldSheenRef.current) {
          foldSheenRef.current.style.opacity = `${light.foldSheenOpacity}`;
        }
      },
      [effectiveSimpleMode, stageNaturalWidth]
    );

    const stopTurnAnim = useCallback(() => {
      if (turnAnimRafRef.current !== null) {
        cancelAnimationFrame(turnAnimRafRef.current);
        turnAnimRafRef.current = null;
      }
    }, []);

    const finishTurnAnimation = useCallback(
      (sess: ActiveTurnSession, complete: boolean, initialVelocity = 0) => {
        stopTurnAnim();
        const target = complete && !sess.isBoundaryBounce ? 1 : 0;
        let current = turnProgressRef.current;
        let vel = initialVelocity;
        let lastTime = performance.now();
        slowFramesRef.current = 0;

        if (complete && !sess.isBoundaryBounce) {
          if (soundEnabled) playSoftPaperTurnSound();
          if (hapticsEnabled) triggerHaptic(8);
        }

        const step = (now: number) => {
          const dt = Math.max(4, now - lastTime);
          lastTime = now;
          if (!effectiveSimpleMode && dt > 36) {
            slowFramesRef.current += 1;
            if (slowFramesRef.current >= 4) {
              setLowFpsFallback(true);
            }
          } else {
            slowFramesRef.current = 0;
          }

          const res = stepSpring(current, target, vel, dt, 260, 26);
          current = res.value;
          vel = res.velocity;
          applyTurnProgressDom(current, sess);

          if (!res.settled) {
            turnAnimRafRef.current = requestAnimationFrame(step);
          } else {
            turnAnimRafRef.current = null;
            if (simpleOutRef.current) {
              simpleOutRef.current.style.transform = '';
              simpleOutRef.current.style.opacity = '';
            }
            setTurnSession(null);
            turnSessionRef.current = null;
            turnProgressRef.current = 0;
            if (complete && !sess.isBoundaryBounce) {
              onChangePage(sess.targetAnchorIdx);
            }
          }
        };

        turnAnimRafRef.current = requestAnimationFrame(step);
      },
      [
        stopTurnAnim,
        soundEnabled,
        hapticsEnabled,
        effectiveSimpleMode,
        applyTurnProgressDom,
        onChangePage,
      ]
    );

    const triggerProgrammaticTurn = useCallback(
      (targetIdxRaw: number, explicitDeltaSign?: -1 | 1) => {
        if (pages.length === 0) return;
        const clampedTarget = Math.max(0, Math.min(pages.length - 1, targetIdxRaw));
        const curSpread = getSpreadPageIndices(currentPageIdx, pages.length, isSpread);
        if (curSpread.includes(clampedTarget) && explicitDeltaSign === undefined) {
          onChangePage(clampedTarget);
          return;
        }

        const deltaSign: -1 | 1 =
          explicitDeltaSign ?? (clampedTarget >= currentPageIdx ? 1 : -1);

        if (clampedTarget === currentPageIdx || (deltaSign === 1 && currentPageIdx >= pages.length - 1 && file.kind === 'notebook')) {
          if (deltaSign === 1 && currentPageIdx >= pages.length - 1 && file.kind === 'notebook') {
            setEndBounceNotice(true);
            window.setTimeout(() => setEndBounceNotice(false), 1800);
          }
          // Subtle boundary spring nudge
          const hingeSide: 'left' | 'right' = direction === 'rtl' ? 'right' : 'left';
          const dragSign: -1 | 1 = direction === 'rtl' ? (deltaSign > 0 ? 1 : -1) : (deltaSign > 0 ? -1 : 1);
          const bounceSess: ActiveTurnSession = {
            fromAnchorIdx: currentPageIdx,
            targetAnchorIdx: currentPageIdx,
            deltaSign,
            dragSign,
            hingeSide,
            initialProgress: 0.14,
            cornerYRatio: 0.5,
            isBoundaryBounce: true,
          };
          setTurnSession(bounceSess);
          turnSessionRef.current = bounceSess;
          turnProgressRef.current = 0.14;
          requestAnimationFrame(() => {
            applyTurnProgressDom(0.14, bounceSess);
            finishTurnAnimation(bounceSess, false, 0);
          });
          return;
        }

        const hingeSide: 'left' | 'right' = direction === 'rtl' ? 'right' : 'left';
        const dragSign: -1 | 1 =
          direction === 'rtl' ? (deltaSign > 0 ? 1 : -1) : (deltaSign > 0 ? -1 : 1);

        const sess: ActiveTurnSession = {
          fromAnchorIdx: currentPageIdx,
          targetAnchorIdx: clampedTarget,
          deltaSign,
          dragSign,
          hingeSide,
          initialProgress: 0.02,
          cornerYRatio: 0.52,
          isBoundaryBounce: false,
        };
        setTurnSession(sess);
        turnSessionRef.current = sess;
        turnProgressRef.current = 0.02;
        requestAnimationFrame(() => {
          applyTurnProgressDom(0.02, sess);
          finishTurnAnimation(sess, true, 1.4);
        });
      },
      [
        pages.length,
        currentPageIdx,
        isSpread,
        file.kind,
        direction,
        onChangePage,
        applyTurnProgressDom,
        finishTurnAnimation,
      ]
    );

    const animateZoomTo = useCallback(
      (targetZoomRaw: number, fx?: number, fy?: number) => {
        if (zoomAnimRafRef.current !== null) cancelAnimationFrame(zoomAnimRafRef.current);
        const { w, h } = viewportDims;
        const focalX = fx ?? w / 2;
        const focalY = fy ?? h / 2;
        const startState = { ...pzRef.current };
        const targetZoom = clampRelativeZoom(targetZoomRaw);

        const endRaw =
          targetZoom <= 1.02
            ? {
                zoom: PAN_ZOOM_MIN,
                ...getCenterOffset(PAN_ZOOM_MIN, w, h, fitScale),
              }
            : (() => {
                const raw = zoomAroundViewportPoint(startState, targetZoom, focalX, focalY, fitScale);
                const b = computePanBounds(
                  w,
                  h - 84,
                  stageNaturalWidth,
                  stageNaturalHeight,
                  fitScale * targetZoom,
                  20
                );
                const cl = clampPanOffset(raw.tx, raw.ty, b);
                return { zoom: targetZoom, tx: cl.tx, ty: cl.ty };
              })();

        const startTime = performance.now();
        const duration = 200;
        const step = (now: number) => {
          const t = Math.min(1, (now - startTime) / duration);
          const ease = 1 - Math.pow(1 - t, 3);
          pzRef.current = {
            zoom: startState.zoom + (endRaw.zoom - startState.zoom) * ease,
            tx: startState.tx + (endRaw.tx - startState.tx) * ease,
            ty: startState.ty + (endRaw.ty - startState.ty) * ease,
          };
          syncStageTransformNow();
          onZoomLivePct?.(Math.round(pzRef.current.zoom * 100));
          if (t < 1) {
            zoomAnimRafRef.current = requestAnimationFrame(step);
          } else {
            zoomAnimRafRef.current = null;
            setSettledZoom(endRaw.zoom);
            onZoomSettled(endRaw.zoom, Math.round(endRaw.zoom * 100));
          }
        };
        zoomAnimRafRef.current = requestAnimationFrame(step);
      },
      [
        viewportDims,
        fitScale,
        getCenterOffset,
        stageNaturalWidth,
        stageNaturalHeight,
        syncStageTransformNow,
        onZoomLivePct,
        onZoomSettled,
      ]
    );

    useImperativeHandle(
      ref,
      () => ({
        turnByStep: (deltaSign) => {
          const { nextIdx, hitBoundary } = getStepTargetPageIndex(
            currentPageIdx,
            deltaSign,
            pages.length,
            isSpread
          );
          triggerProgrammaticTurn(hitBoundary ? currentPageIdx : nextIdx, deltaSign);
        },
        turnToPage: (targetIdx) => {
          triggerProgrammaticTurn(targetIdx);
        },
        animateZoomTo,
        resetZoom: () => animateZoomTo(PAN_ZOOM_MIN),
        getZoom: () => pzRef.current.zoom,
      }),
      [currentPageIdx, pages.length, isSpread, triggerProgrammaticTurn, animateZoomTo]
    );

    // Cleanup animation frames on unmount
    useEffect(() => {
      return () => {
        if (turnAnimRafRef.current !== null) cancelAnimationFrame(turnAnimRafRef.current);
        if (zoomAnimRafRef.current !== null) cancelAnimationFrame(zoomAnimRafRef.current);
        if (transformRafRef.current !== null) cancelAnimationFrame(transformRafRef.current);
        if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current);
      };
    }, []);

    // Pointer tracking for Pinch + Zoomed Pan + 3D Page Drag/Tap
    const activeTouchesRef = useRef<Map<number, { x: number; y: number }>>(new Map());
    const pinchRef = useRef<{ prevMidX: number; prevMidY: number; prevDist: number } | null>(null);
    const dragRef = useRef<{
      pointerId: number;
      mode: 'pending_turn' | 'turn_drag' | 'pan_zoomed';
      startX: number;
      startY: number;
      lastX: number;
      lastY: number;
      cornerYRatio: number;
      fromBezel: boolean;
      samples: { x: number; t: number }[];
    } | null>(null);
    const lastDoubleTapRef = useRef<{ x: number; y: number; t: number } | null>(null);

    const getLocalPt = (clientX: number, clientY: number) => {
      const rect = viewportRef.current?.getBoundingClientRect();
      if (!rect) return { x: clientX, y: clientY, h: viewportDims.h };
      return { x: clientX - rect.left, y: clientY - rect.top, h: rect.height };
    };

    const handleCapturePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType === 'pen') {
        onStylusDetected?.();
      }
      if (e.pointerType !== 'touch') return;
      const pt = getLocalPt(e.clientX, e.clientY);
      activeTouchesRef.current.set(e.pointerId, { x: pt.x, y: pt.y });

      if (activeTouchesRef.current.size >= 2) {
        isGesturingRef.current = true;
        dragRef.current = null;
        if (turnSessionRef.current) {
          finishTurnAnimation(turnSessionRef.current, false, 0);
        }
        const pts = Array.from(activeTouchesRef.current.values());
        const midX = (pts[0].x + pts[1].x) / 2;
        const midY = (pts[0].y + pts[1].y) / 2;
        const dist = Math.max(8, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
        pinchRef.current = { prevMidX: midX, prevMidY: midY, prevDist: dist };
      }
    };

    const handleCapturePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType !== 'touch' || !activeTouchesRef.current.has(e.pointerId)) return;
      const pt = getLocalPt(e.clientX, e.clientY);
      activeTouchesRef.current.set(e.pointerId, { x: pt.x, y: pt.y });

      if (activeTouchesRef.current.size >= 2 && pinchRef.current) {
        const pts = Array.from(activeTouchesRef.current.values());
        const midX = (pts[0].x + pts[1].x) / 2;
        const midY = (pts[0].y + pts[1].y) / 2;
        const dist = Math.max(8, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));

        const prev = pinchRef.current;
        const scaleFactor = dist / prev.prevDist;
        const panDx = midX - prev.prevMidX;
        const panDy = midY - prev.prevMidY;

        const nextRawZoom = clampRelativeZoom(pzRef.current.zoom * scaleFactor);
        const next = zoomAroundViewportPoint(
          pzRef.current,
          nextRawZoom,
          midX,
          midY,
          fitScale,
          panDx,
          panDy
        );
        const b = computePanBounds(
          viewportDims.w,
          viewportDims.h - 84,
          stageNaturalWidth,
          stageNaturalHeight,
          fitScale * next.zoom,
          20
        );
        pzRef.current = {
          zoom: next.zoom,
          tx: applyRubberBand(next.tx, b.minTx, b.maxTx, 56),
          ty: applyRubberBand(next.ty, b.minTy, b.maxTy, 56),
        };
        pinchRef.current = { prevMidX: midX, prevMidY: midY, prevDist: dist };
        scheduleStageTransform();
        onZoomLivePct?.(Math.round(next.zoom * 100));
      }
    };

    const handleCapturePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType !== 'touch') return;
      activeTouchesRef.current.delete(e.pointerId);
      if (activeTouchesRef.current.size < 2 && pinchRef.current) {
        pinchRef.current = null;
        if (pzRef.current.zoom <= 1.02) {
          animateZoomTo(PAN_ZOOM_MIN);
        } else {
          const b = getBoundsForZoom(pzRef.current.zoom);
          const clamped = clampPanOffset(pzRef.current.tx, pzRef.current.ty, b);
          pzRef.current = { ...pzRef.current, tx: clamped.tx, ty: clamped.ty };
          scheduleStageTransform();
          scheduleZoomSettle();
        }
        window.setTimeout(() => {
          if (activeTouchesRef.current.size === 0) {
            isGesturingRef.current = false;
          }
        }, 60);
      } else if (activeTouchesRef.current.size === 0) {
        isGesturingRef.current = false;
      }
    };

    const startViewportPointerDown = (e: React.PointerEvent<HTMLDivElement>, fromBezel: boolean) => {
      if (e.button === 2) return;
      if (isGesturingRef.current || activeTouchesRef.current.size >= 2) return;
      if (turnAnimRafRef.current !== null) return;

      const pt = getLocalPt(e.clientX, e.clientY);
      const b = getBoundsForZoom(pzRef.current.zoom);
      const atLeftPanLimit = pzRef.current.tx >= b.maxTx - 3;
      const atRightPanLimit = pzRef.current.tx <= b.minTx + 3;

      const action = classifyPageTurnGesture({
        tool,
        pointerType: e.pointerType,
        fingerDraws,
        zoom: pzRef.current.zoom,
        localX: fromBezel ? (pt.x < viewportDims.w / 2 ? 4 : viewportDims.w - 4) : pt.x,
        viewportWidth: viewportDims.w,
        hitInteractiveItem: false,
        atLeftPanLimit,
        atRightPanLimit,
        swipeDx: pt.x < viewportDims.w / 2 ? 1 : -1,
      });

      if (action === 'draw_or_edit' && !fromBezel) return;

      if (fromBezel) e.stopPropagation();

      const mode =
        pzRef.current.zoom > 1.02 && action === 'pan_zoomed'
          ? 'pan_zoomed'
          : 'pending_turn';

      dragRef.current = {
        pointerId: e.pointerId,
        mode,
        startX: pt.x,
        startY: pt.y,
        lastX: pt.x,
        lastY: pt.y,
        cornerYRatio: Math.max(0.08, Math.min(0.92, pt.y / Math.max(1, pt.h))),
        fromBezel,
        samples: [{ x: pt.x, t: performance.now() }],
      };

      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
    };

    const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      if (isGesturingRef.current) return;
      const d = dragRef.current;
      if (!d || d.pointerId !== e.pointerId) return;
      const pt = getLocalPt(e.clientX, e.clientY);
      const totalDx = pt.x - d.startX;
      const stepDx = pt.x - d.lastX;
      const stepDy = pt.y - d.lastY;
      d.lastX = pt.x;
      d.lastY = pt.y;
      d.samples.push({ x: pt.x, t: performance.now() });
      if (d.samples.length > 6) d.samples.shift();

      if (d.mode === 'pan_zoomed') {
        const b = getBoundsForZoom(pzRef.current.zoom);
        // Check if bezel swipe at pan limit wants to turn page cleanly
        if (d.fromBezel && Math.abs(totalDx) > 16) {
          const atLeft = pzRef.current.tx >= b.maxTx - 4 && totalDx > 0;
          const atRight = pzRef.current.tx <= b.minTx + 4 && totalDx < 0;
          if (atLeft || atRight) {
            d.mode = 'pending_turn';
          }
        }
        if (d.mode === 'pan_zoomed') {
          pzRef.current = {
            ...pzRef.current,
            tx: applyRubberBand(pzRef.current.tx + stepDx, b.minTx, b.maxTx, 56),
            ty: applyRubberBand(pzRef.current.ty + stepDy, b.minTy, b.maxTy, 56),
          };
          scheduleStageTransform();
          return;
        }
      }

      if (d.mode === 'pending_turn' && Math.abs(totalDx) >= 8) {
        const side: 'left' | 'right' = totalDx < 0 ? 'right' : 'left';
        const deltaSign = getTurnDeltaForSide(side, direction, isSpread);
        const { nextIdx, hitBoundary } = getStepTargetPageIndex(
          currentPageIdx,
          deltaSign,
          pages.length,
          isSpread
        );
        const hingeSide: 'left' | 'right' = direction === 'rtl' ? 'right' : 'left';
        const dragSign: -1 | 1 = totalDx < 0 ? -1 : 1;

        if (hitBoundary && deltaSign === 1 && file.kind === 'notebook') {
          setEndBounceNotice(true);
          window.setTimeout(() => setEndBounceNotice(false), 1800);
        }

        const sess: ActiveTurnSession = {
          fromAnchorIdx: currentPageIdx,
          targetAnchorIdx: hitBoundary ? currentPageIdx : nextIdx,
          deltaSign,
          dragSign,
          hingeSide,
          initialProgress: 0,
          cornerYRatio: d.cornerYRatio,
          isBoundaryBounce: hitBoundary,
        };
        d.mode = 'turn_drag';
        setTurnSession(sess);
        turnSessionRef.current = sess;
      }

      if (d.mode === 'turn_drag' && turnSessionRef.current) {
        const sess = turnSessionRef.current;
        const dragRange = Math.max(220, Math.min(520, viewportDims.w * 0.72));
        const rawAligned = (pt.x - d.startX) * sess.dragSign;
        const rawProgress = Math.max(0, Math.min(1, rawAligned / dragRange));
        const visualProgress = sess.isBoundaryBounce ? Math.min(0.16, rawProgress * 0.25) : rawProgress;
        applyTurnProgressDom(visualProgress, sess);
      }
    };

    const handleStagePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
      const d = dragRef.current;
      if (!d || d.pointerId !== e.pointerId) return;
      dragRef.current = null;
      const pt = getLocalPt(e.clientX, e.clientY);

      if (d.mode === 'pan_zoomed') {
        const movedDist = Math.hypot(pt.x - d.startX, pt.y - d.startY);
        if (movedDist < 6) {
          const now = performance.now();
          const prev = lastDoubleTapRef.current;
          if (prev && now - prev.t < 300 && Math.hypot(pt.x - prev.x, pt.y - prev.y) < 28) {
            lastDoubleTapRef.current = null;
            animateZoomTo(toggleDoubleTapZoom(pzRef.current.zoom), pt.x, pt.y);
            return;
          }
          lastDoubleTapRef.current = { x: pt.x, y: pt.y, t: now };
        }
        const b = getBoundsForZoom(pzRef.current.zoom);
        const clamped = clampPanOffset(pzRef.current.tx, pzRef.current.ty, b);
        pzRef.current = { ...pzRef.current, tx: clamped.tx, ty: clamped.ty };
        scheduleStageTransform();
        return;
      }

      if (d.mode === 'turn_drag' && turnSessionRef.current) {
        const now = performance.now();
        const recent = d.samples.filter((s) => now - s.t <= 100);
        let vx = 0;
        if (recent.length >= 2) {
          const first = recent[0];
          const last = recent[recent.length - 1];
          const dt = Math.max(8, last.t - first.t);
          vx = (last.x - first.x) / dt;
        }
        const sess = turnSessionRef.current;
        const complete = !sess.isBoundaryBounce && shouldCompleteTurn(turnProgressRef.current, vx, sess.dragSign);
        finishTurnAnimation(sess, complete, Math.abs(vx) * 2.2);
        return;
      }

      // Small tap without drag: check double-tap OR left/right edge zone tap!
      const movedDist = Math.hypot(pt.x - d.startX, pt.y - d.startY);
      if (movedDist < 10) {
        const edge = d.fromBezel
          ? pt.x < viewportDims.w / 2
            ? 'left'
            : 'right'
          : detectEdgeZone(pt.x, viewportDims.w, 56);

        if (edge !== 'center' && selectedIds.length === 0 && !editingTextId) {
          const deltaSign = getTurnDeltaForSide(edge, direction, isSpread);
          const { nextIdx, hitBoundary } = getStepTargetPageIndex(
            currentPageIdx,
            deltaSign,
            pages.length,
            isSpread
          );
          triggerProgrammaticTurn(hitBoundary ? currentPageIdx : nextIdx, deltaSign);
          return;
        }

        const now = performance.now();
        const prev = lastDoubleTapRef.current;
        if (
          prev &&
          now - prev.t < 300 &&
          Math.hypot(pt.x - prev.x, pt.y - prev.y) < 28 &&
          selectedIds.length === 0 &&
          !editingTextId
        ) {
          lastDoubleTapRef.current = null;
          animateZoomTo(toggleDoubleTapZoom(pzRef.current.zoom), pt.x, pt.y);
          return;
        }
        lastDoubleTapRef.current = { x: pt.x, y: pt.y, t: now };
        onStageBackgroundClick?.();
      }
    };

    // Wheel zoom (Ctrl/Cmd + wheel) & pan when zoomed
    useEffect(() => {
      const el = viewportRef.current;
      if (!el) return;
      const onWheel = (e: WheelEvent) => {
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const fx = e.clientX - rect.left;
        const fy = e.clientY - rect.top;
        if (e.ctrlKey || e.metaKey) {
          const factor = Math.exp(-e.deltaY * 0.004);
          const nextZoom = clampRelativeZoom(pzRef.current.zoom * factor);
          if (nextZoom <= 1.02) {
            const c = getCenterOffset(PAN_ZOOM_MIN, viewportDims.w, viewportDims.h, fitScale);
            pzRef.current = { zoom: PAN_ZOOM_MIN, tx: c.tx, ty: c.ty };
          } else {
            const next = zoomAroundViewportPoint(pzRef.current, nextZoom, fx, fy, fitScale);
            const b = computePanBounds(
              viewportDims.w,
              viewportDims.h - 84,
              stageNaturalWidth,
              stageNaturalHeight,
              fitScale * next.zoom,
              20
            );
            const cl = clampPanOffset(next.tx, next.ty, b);
            pzRef.current = { zoom: next.zoom, tx: cl.tx, ty: cl.ty };
          }
          scheduleStageTransform();
          scheduleZoomSettle();
        } else if (pzRef.current.zoom > 1.02) {
          const b = getBoundsForZoom(pzRef.current.zoom);
          const cl = clampPanOffset(
            pzRef.current.tx - e.deltaX,
            pzRef.current.ty - e.deltaY,
            b
          );
          pzRef.current = { ...pzRef.current, tx: cl.tx, ty: cl.ty };
          scheduleStageTransform();
        }
      };
      el.addEventListener('wheel', onWheel, { passive: false });
      return () => el.removeEventListener('wheel', onWheel);
    }, [
      fitScale,
      getBoundsForZoom,
      getCenterOffset,
      scheduleStageTransform,
      scheduleZoomSettle,
      stageNaturalHeight,
      stageNaturalWidth,
      viewportDims.h,
      viewportDims.w,
    ]);

    // Visible bounded window (current + prev + next only)
    const visibleWindow = useMemo(
      () => new Set(getVisibleWindowIndices(currentPageIdx, pages.length, isSpread)),
      [currentPageIdx, pages.length, isSpread]
    );

    const renderSurface = (idx: number, leafSide: 'single' | 'left' | 'right') => {
      const pg = pages[idx];
      if (!pg) return null;
      return (
        <ErrorBoundary key={pg.id} variant="inline" label={`Page ${idx + 1}`} resetKey={pg.id}>
          <VirtualizedPageSurface
            page={pg}
            pageIndex={idx}
            isWithinWindow={visibleWindow.has(idx) || turnSession?.targetAnchorIdx === idx}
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
            onSelectIds={onSelectIds}
            onStartEditText={onStartEditText}
            onCommitPageElements={onCommitPageElements}
            onCommitPdfAnnotation={onCommitPdfAnnotation}
            onUpdatePdfAnnotation={onUpdatePdfAnnotation}
            onErasePdfAnnotation={onErasePdfAnnotation}
            onUpdateTextElement={onUpdateTextElement}
            onUpdateStickyElement={onUpdateStickyElement}
            onReplaceImage={onReplaceImage}
            onDoneEditing={onDoneEditing}
            onFocusPage={(focusIdx) => {
              if (focusIdx !== currentPageIdx) onChangePage(focusIdx);
            }}
            onPdfCopyText={onPdfCopyText}
            onPdfCutTextToNotebook={onPdfCutTextToNotebook}
            onPdfCopyAreaToNotebook={onPdfCopyAreaToNotebook}
            onPdfCopyAreaToClipboard={onPdfCopyAreaToClipboard}
            onToggleBookmark={onToggleBookmark}
            leafSide={leafSide}
          />
        </ErrorBoundary>
      );
    };

    const currentIndices = getSpreadPageIndices(currentPageIdx, pages.length, isSpread);
    const currentSlots = getDisplaySpreadSlots(currentIndices, direction);
    const isAtLastPage =
      pages.length > 0 && currentIndices.includes(pages.length - 1);

    // Prepare underneath & turning leaf slots during an active turn
    const activeTurn = turnSession;
    const renderTurnOverlay = () => {
      if (!activeTurn) return null;

      if (effectiveSimpleMode) {
        const targetIndices = getSpreadPageIndices(
          activeTurn.targetAnchorIdx,
          pages.length,
          isSpread
        );
        const targetSlots = getDisplaySpreadSlots(targetIndices, direction);
        return (
          <div className="absolute inset-0 pointer-events-none z-20 overflow-visible">
            <div
              ref={simpleInRef}
              style={{
                width: stageNaturalWidth,
                height: stageNaturalHeight,
                transform: `translate3d(${-activeTurn.dragSign * stageNaturalWidth * 0.28}px, 0, 0)`,
                opacity: 0.25,
                willChange: 'transform, opacity',
              }}
              className="absolute inset-0 flex items-center justify-center"
            >
              {isSpread ? (
                <div className="flex items-center justify-center gap-1 w-full h-full">
                  <div style={{ width: refPage.width, height: refPage.height }}>
                    {targetSlots.leftIdx !== null && renderSurface(targetSlots.leftIdx, 'left')}
                  </div>
                  <div style={{ width: refPage.width, height: refPage.height }}>
                    {targetSlots.rightIdx !== null && renderSurface(targetSlots.rightIdx, 'right')}
                  </div>
                </div>
              ) : (
                targetIndices[0] !== undefined && renderSurface(targetIndices[0], 'single')
              )}
            </div>
          </div>
        );
      }

      // Realistic 3D Curl Mode
      if (!isSpread) {
        // Single page: target lies beneath (forward) OR previous folds over (backward)
        const forward = activeTurn.deltaSign > 0;
        const movingIdx = forward ? activeTurn.fromAnchorIdx : activeTurn.targetAnchorIdx;
        const baseIdx = forward ? activeTurn.targetAnchorIdx : activeTurn.fromAnchorIdx;
        const hingeLeft = activeTurn.hingeSide === 'left';

        return (
          <div
            data-testid="turning-leaf"
            className="absolute inset-0 z-20 pointer-events-none"
            style={{ perspective: '2200px', transformStyle: 'preserve-3d' }}
          >
            {/* Underneath base leaf */}
            <div className="absolute inset-0">{renderSurface(baseIdx, 'single')}</div>
            {/* Moving cast shadow on underneath leaf */}
            <div
              ref={underShadowRef}
              style={{ opacity: 0.2, willChange: 'opacity' }}
              className={`absolute inset-0 pointer-events-none rounded-[8px] ${
                hingeLeft
                  ? 'bg-gradient-to-r from-black/45 via-black/15 to-transparent'
                  : 'bg-gradient-to-l from-black/45 via-black/15 to-transparent'
              }`}
            />

            {/* Turning 3D Paper Leaf */}
            <div
              ref={turningLeafRef}
              style={{
                width: refPage.width,
                height: refPage.height,
                transformOrigin: hingeLeft ? 'left center' : 'right center',
                transformStyle: 'preserve-3d',
                willChange: 'transform',
              }}
              className="absolute inset-0"
            >
              {/* Front Face */}
              <div
                ref={frontFaceRef}
                style={{ backfaceVisibility: 'hidden', WebkitBackfaceVisibility: 'hidden' }}
                className="absolute inset-0"
              >
                {renderSurface(movingIdx, 'single')}
                <div
                  ref={foldSheenRef}
                  style={{ opacity: 0.15 }}
                  className={`absolute inset-0 pointer-events-none rounded-[8px] ${
                    hingeLeft
                      ? 'bg-gradient-to-r from-white/25 via-transparent to-black/15'
                      : 'bg-gradient-to-l from-white/25 via-transparent to-black/15'
                  }`}
                />
              </div>

              {/* Lighter Back Face of Turning Paper */}
              <div
                ref={backFaceRef}
                style={{
                  transform: 'rotateY(180deg)',
                  backfaceVisibility: 'hidden',
                  WebkitBackfaceVisibility: 'hidden',
                  background: 'linear-gradient(135deg, #FAF8F2 0%, #EFECE3 100%)',
                }}
                className="absolute inset-0 rounded-[8px] shadow-[0_14px_32px_rgba(0,0,0,0.28)] border border-black/10"
              >
                <div className="absolute inset-0 bg-gradient-to-r from-black/10 via-transparent to-white/25 pointer-events-none rounded-[8px]" />
              </div>
            </div>
          </div>
        );
      }

      // Two-Page Spread 3D Leaf Folding Over Center Spine
      const fromSpread = getSpreadPageIndices(activeTurn.fromAnchorIdx, pages.length, true);
      const targetSpread = getSpreadPageIndices(activeTurn.targetAnchorIdx, pages.length, true);
      const fromSlots = getDisplaySpreadSlots(fromSpread, direction);
      const targetSlots = getDisplaySpreadSlots(targetSpread, direction);

      const forward = activeTurn.deltaSign > 0;
      const isLtr = direction === 'ltr';

      // Which half does the turning leaf sit over at angle 0deg?
      // LTR: forward turns right->left across spine (starts on right slot, hinges at left edge of right slot);
      //      backward turns left->right across spine (hinges at left edge of right slot, starts at -180deg)
      const leafStartsOnRight = isLtr;
      const frontIdx = leafStartsOnRight
        ? (forward ? fromSlots.rightIdx : targetSlots.rightIdx)
        : (forward ? fromSlots.leftIdx : targetSlots.leftIdx);
      const backIdx = leafStartsOnRight
        ? (forward ? targetSlots.leftIdx : fromSlots.leftIdx)
        : (forward ? targetSlots.rightIdx : fromSlots.rightIdx);

      const underLeftIdx = isLtr
        ? (forward ? fromSlots.leftIdx : targetSlots.leftIdx)
        : (forward ? targetSlots.leftIdx : fromSlots.leftIdx);
      const underRightIdx = isLtr
        ? (forward ? targetSlots.rightIdx : fromSlots.rightIdx)
        : (forward ? fromSlots.rightIdx : targetSlots.rightIdx);

      return (
        <div
          data-testid="turning-leaf"
          className="absolute inset-0 z-20 pointer-events-none"
          style={{ perspective: '2600px', transformStyle: 'preserve-3d' }}
        >
          {/* Underneath open spread halves */}
          <div className="flex items-center justify-center gap-1 w-full h-full">
            <div style={{ width: refPage.width, height: refPage.height }} className="relative">
              {underLeftIdx !== null && renderSurface(underLeftIdx, 'left')}
            </div>
            <div style={{ width: refPage.width, height: refPage.height }} className="relative">
              {underRightIdx !== null && renderSurface(underRightIdx, 'right')}
            </div>
          </div>

          {/* Moving soft shadow cast onto underneath pages */}
          <div
            ref={underShadowRef}
            style={{ opacity: 0.2, willChange: 'opacity' }}
            className="absolute inset-0 pointer-events-none bg-gradient-to-r from-black/15 via-black/35 to-black/15 rounded-[8px]"
          />

          {/* Turning Spread Leaf Hinged at Center Spine */}
          <div
            ref={turningLeafRef}
            style={{
              left: leafStartsOnRight ? refPage.width + 4 : 0,
              top: 0,
              width: refPage.width,
              height: refPage.height,
              transformOrigin: leafStartsOnRight ? 'left center' : 'right center',
              transformStyle: 'preserve-3d',
              willChange: 'transform',
            }}
            className="absolute"
          >
            {/* Front Face */}
            <div
              ref={frontFaceRef}
              style={{ backfaceVisibility: 'hidden', WebkitBackfaceVisibility: 'hidden' }}
              className="absolute inset-0"
            >
              {frontIdx !== null ? (
                renderSurface(frontIdx, leafStartsOnRight ? 'right' : 'left')
              ) : (
                <div className="w-full h-full rounded-[8px] bg-[#FAF8F2] border border-black/10" />
              )}
              <div
                ref={foldSheenRef}
                style={{ opacity: 0.15 }}
                className="absolute inset-0 pointer-events-none rounded-[8px] bg-gradient-to-r from-white/25 via-transparent to-black/15"
              />
            </div>

            {/* Back Face */}
            <div
              ref={backFaceRef}
              style={{
                transform: 'rotateY(180deg)',
                backfaceVisibility: 'hidden',
                WebkitBackfaceVisibility: 'hidden',
              }}
              className="absolute inset-0"
            >
              {backIdx !== null ? (
                renderSurface(backIdx, leafStartsOnRight ? 'left' : 'right')
              ) : (
                <div className="w-full h-full rounded-[8px] bg-[#F5F2EA] border border-black/10" />
              )}
            </div>
          </div>
        </div>
      );
    };

    const initialCenter = getCenterOffset(1.0, viewportDims.w, viewportDims.h, fitScale);

    return (
      <div
        ref={viewportRef}
        data-testid="page-turn-stage"
        onPointerDownCapture={handleCapturePointerDown}
        onPointerMoveCapture={handleCapturePointerMove}
        onPointerUpCapture={handleCapturePointerEnd}
        onPointerCancelCapture={handleCapturePointerEnd}
        onPointerDown={(e) => startViewportPointerDown(e, false)}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerEnd}
        onPointerCancel={handleStagePointerEnd}
        style={{ touchAction: 'none' }}
        className="relative flex-1 overflow-hidden bg-black/45 dark:bg-black/65 select-none"
      >
        {/* Thin Outer Left & Right Bezel Zones (always allow clean edge tap / corner drag even while Pen/Text active or Zoomed) */}
        <div
          data-testid="page-turn-bezel-left"
          aria-label="Previous page edge"
          onPointerDown={(e) => startViewportPointerDown(e, true)}
          onPointerMove={handleStagePointerMove}
          onPointerUp={handleStagePointerEnd}
          onPointerCancel={handleStagePointerEnd}
          style={{ width: DRAW_BEZEL_PX }}
          className="absolute inset-y-0 left-0 z-30 cursor-pointer"
        />
        <div
          data-testid="page-turn-bezel-right"
          aria-label="Next page edge"
          onPointerDown={(e) => startViewportPointerDown(e, true)}
          onPointerMove={handleStagePointerMove}
          onPointerUp={handleStagePointerEnd}
          onPointerCancel={handleStagePointerEnd}
          style={{ width: DRAW_BEZEL_PX }}
          className="absolute inset-y-0 right-0 z-30 cursor-pointer"
        />

        {/* Scaled Open Book / Single Leaf Stage */}
        <div
          ref={stageRef}
          data-testid="page-turn-spread"
          style={{
            width: stageNaturalWidth,
            height: stageNaturalHeight,
            transformOrigin: '0 0',
            transform: `translate3d(${initialCenter.tx.toFixed(2)}px, ${initialCenter.ty.toFixed(2)}px, 0) scale(${fitScale.toFixed(5)})`,
            willChange: 'transform',
          }}
          className="absolute top-0 left-0"
        >
          {/* Stationary Current Spread */}
          <div
            ref={simpleOutRef}
            style={{ willChange: effectiveSimpleMode ? 'transform, opacity' : undefined }}
            className={`relative w-full h-full flex items-center justify-center ${
              activeTurn && !effectiveSimpleMode ? 'opacity-0 pointer-events-none' : ''
            }`}
          >
            {isSpread ? (
              <div className="relative flex items-center justify-center gap-1 w-full h-full">
                {/* Left Book Stack Thickness Strip */}
                {currentPageIdx > 1 && (
                  <div
                    aria-hidden="true"
                    className="absolute -left-2.5 inset-y-1.5 w-2.5 rounded-l-md bg-gradient-to-r from-stone-400/75 via-stone-200/90 to-stone-300/80 shadow-md pointer-events-none"
                  />
                )}
                <div style={{ width: refPage.width, height: refPage.height }} className="relative">
                  {currentSlots.leftIdx !== null ? (
                    renderSurface(currentSlots.leftIdx, 'left')
                  ) : (
                    <div className="w-full h-full rounded-l-[8px] bg-black/15 border border-white/10" />
                  )}
                </div>

                {/* Center Spine Fold Shadow */}
                <div
                  data-testid="page-turn-spine"
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 left-1/2 -translate-x-1/2 w-8 z-25 bg-gradient-to-r from-transparent via-black/22 to-transparent"
                />

                <div style={{ width: refPage.width, height: refPage.height }} className="relative">
                  {currentSlots.rightIdx !== null ? (
                    renderSurface(currentSlots.rightIdx, 'right')
                  ) : (
                    <div className="w-full h-full rounded-r-[8px] bg-black/15 border border-white/10 flex flex-col items-center justify-center gap-3 text-white/75">
                      <p className="text-[20px] font-semibold">The End</p>
                      {file.kind === 'notebook' && onAddPageAtEnd && (
                        <button
                          type="button"
                          data-testid="end-add-page-btn"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            onAddPageAtEnd();
                          }}
                          className="h-11 px-5 rounded-full bg-amber-500 text-slate-950 font-bold text-[14px] flex items-center gap-2 shadow-lg cursor-pointer"
                        >
                          <FilePlus2 className="w-4 h-4" />
                          + Add page
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Right Book Stack Thickness Strip */}
                {currentPageIdx + 2 < pages.length && (
                  <div
                    aria-hidden="true"
                    className="absolute -right-2.5 inset-y-1.5 w-2.5 rounded-r-md bg-gradient-to-l from-stone-400/75 via-stone-200/90 to-stone-300/80 shadow-md pointer-events-none"
                  />
                )}
              </div>
            ) : (
              <div className="relative w-full h-full">
                {currentIndices[0] !== undefined && renderSurface(currentIndices[0], 'single')}
                {/* Subtle right-hand stack thickness edge */}
                {currentPageIdx < pages.length - 1 && (
                  <div
                    aria-hidden="true"
                    className="absolute -right-2 inset-y-1.5 w-2 rounded-r-md bg-gradient-to-l from-stone-400/70 via-stone-200/85 to-stone-300/75 shadow pointer-events-none"
                  />
                )}
              </div>
            )}
          </div>

          {/* Active Turning Leaf / Simple Slide Overlay */}
          {renderTurnOverlay()}
        </div>

        {/* Last Page "The End · + Add page" prompt for Notebooks (visible on single page or filled last spread) */}
        {isAtLastPage && file.kind === 'notebook' && onAddPageAtEnd && (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className={`absolute top-3 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 rounded-full sn-glass-strong px-3.5 py-1.5 shadow-lg transition-transform ${
              endBounceNotice ? 'scale-105 ring-2 ring-amber-500' : ''
            }`}
          >
            <span className="text-[12px] font-medium sn-text-muted">The End</span>
            <button
              type="button"
              data-testid="end-add-page-btn"
              onClick={onAddPageAtEnd}
              className="h-7 px-3 rounded-full bg-amber-500 text-slate-950 font-bold text-[12px] flex items-center gap-1 shadow-sm hover:opacity-95 active:scale-95 transition"
            >
              <FilePlus2 className="w-3.5 h-3.5" />
              + Add page
            </button>
          </div>
        )}
      </div>
    );
  }
);

PageTurnStage.displayName = 'PageTurnStage';
