import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Camera,
  Check,
  Crop,
  ImagePlus,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Sparkles,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { deleteBlob, deleteBlobs, loadBlob, saveBlob } from '../../db/database';
import {
  blobToWorkingCanvas,
  buildPdfFromScanBlobs,
  captureVideoFrameToBlob,
  classifyCameraError,
  cropAndFilterBlob,
  detectDocumentQuad,
  isVideoFrameReady,
  normalizeImageFileToJpegBlob,
  releaseCanvas,
  reorderScanDrafts,
  rotateBlob90,
  SCAN_MAX_LONG_SIDE,
  type CameraErrorCode,
  type ScanFilterMode,
  type ScanQuad,
} from '../../lib/scanner';
import { useAppStore } from '../../store/useAppStore';
import { DocumentPortal, useOverlayRegistration } from '../layout/PortalModal';

interface ScannedPageMeta {
  id: string;
  blobId: string;
  rawBlobId: string;
  width: number;
  height: number;
  filter: ScanFilterMode;
}

interface ScannedPageEntry extends ScannedPageMeta {
  previewUrl: string;
}

interface PersistedScanDraft {
  projectId: string | null;
  title: string;
  pages: ScannedPageMeta[];
}

const SCAN_SESSION_STORAGE_KEY = 'sn2_scan_session_draft';

function readPersistedDraft(): PersistedScanDraft | null {
  try {
    const raw = localStorage.getItem(SCAN_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedScanDraft;
    if (!parsed || !Array.isArray(parsed.pages)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writePersistedDraft(draft: PersistedScanDraft): void {
  try {
    localStorage.setItem(SCAN_SESSION_STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // Ignore storage quota issues; IndexedDB holds blobs
  }
}

function clearPersistedDraft(): void {
  try {
    localStorage.removeItem(SCAN_SESSION_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export const ScanModal: React.FC = () => {
  const show = useAppStore((s) => s.showScanModal);
  const defaultProjectId = useAppStore((s) => s.scanDefaultProjectId);
  const closeScanModal = useAppStore((s) => s.closeScanModal);
  const saveScanAsFile = useAppStore((s) => s.saveScanAsFile);
  const saveScanPagesToNotebook = useAppStore((s) => s.saveScanPagesToNotebook);
  const showToast = useAppStore((s) => s.showToast);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cropStageRef = useRef<HTMLDivElement | null>(null);
  const previewStageRef = useRef<HTMLDivElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cameraStartPromiseRef = useRef<Promise<MediaStream | null> | null>(null);
  const previewUrlsRef = useRef<Map<string, string>>(new Map());
  const capturingRef = useRef(false);

  const [cameraError, setCameraError] = useState<{
    code: CameraErrorCode;
    message: string;
  } | null>(null);
  const [startingCamera, setStartingCamera] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [shutterFlash, setShutterFlash] = useState(false);

  const [pages, setPages] = useState<ScannedPageEntry[]>([]);
  const [title, setTitle] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveProgress, setSaveProgress] = useState<string | null>(null);

  // Full preview & crop overlays
  const [previewPageId, setPreviewPageId] = useState<string | null>(null);
  const [croppingPageId, setCroppingPageId] = useState<string | null>(null);
  const [retakePageId, setRetakePageId] = useState<string | null>(null);

  useOverlayRegistration('scan-modal', show, () => {
    stopCamera();
    closeScanModal();
  });
  useOverlayRegistration(
    'scan-full-preview',
    Boolean(show && previewPageId && !croppingPageId),
    () => setPreviewPageId(null)
  );
  useOverlayRegistration(
    'scan-crop-overlay',
    Boolean(show && croppingPageId),
    () => {
      if (cropSourceUrlRef.current) {
        URL.revokeObjectURL(cropSourceUrlRef.current);
        setCropSourceUrl(null);
      }
      setCroppingPageId(null);
    }
  );

  // Crop state
  const [cropSourceUrl, setCropSourceUrl] = useState<string | null>(null);
  const cropSourceUrlRef = useRef<string | null>(null);
  cropSourceUrlRef.current = cropSourceUrl;
  const [quad, setQuad] = useState<ScanQuad>({
    tl: { x: 0.08, y: 0.08 },
    tr: { x: 0.92, y: 0.08 },
    br: { x: 0.92, y: 0.92 },
    bl: { x: 0.08, y: 0.92 },
  });
  const [draggingCorner, setDraggingCorner] = useState<keyof ScanQuad | null>(null);
  const [cropFilter, setCropFilter] = useState<ScanFilterMode>('enhance');
  const [applyingEdit, setApplyingEdit] = useState(false);

  // Smooth zoom & pan inside Full Page Preview
  const [previewZoom, setPreviewZoom] = useState(1);
  const [previewPan, setPreviewPan] = useState({ x: 0, y: 0 });
  const previewPointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStartDistRef = useRef<number | null>(null);
  const pinchStartZoomRef = useRef(1);
  const panStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const lastPreviewTapRef = useRef<number>(0);

  const revokeAllPreviewUrls = useCallback(() => {
    for (const url of previewUrlsRef.current.values()) {
      URL.revokeObjectURL(url);
    }
    previewUrlsRef.current.clear();
  }, []);

  const getOrCreateUrlForBlob = useCallback((blobId: string, blob: Blob): string => {
    const existing = previewUrlsRef.current.get(blobId);
    if (existing) return existing;
    const url = URL.createObjectURL(blob);
    previewUrlsRef.current.set(blobId, url);
    return url;
  }, []);

  const revokeUrlForBlobId = useCallback((blobId: string) => {
    const url = previewUrlsRef.current.get(blobId);
    if (url) {
      URL.revokeObjectURL(url);
      previewUrlsRef.current.delete(blobId);
    }
  }, []);

  const stopCamera = useCallback(() => {
    cameraStartPromiseRef.current = null;
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore
        }
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraReady(false);
  }, []);

  const isStreamLive = (stream: MediaStream | null): boolean => {
    if (!stream || !stream.active) return false;
    const tracks = stream.getVideoTracks();
    return tracks.some((t) => t.readyState === 'live' && t.enabled);
  };

  const attachAndPlayStream = useCallback(async (stream: MediaStream) => {
    const video = videoRef.current;
    if (!video) return;
    if (video.srcObject !== stream) {
      video.srcObject = stream;
    }
    video.muted = true;
    video.playsInline = true;
    await video.play().catch(() => undefined);
    setCameraReady(true);
  }, []);

  const startCamera = useCallback(
    async (forceReacquire = false): Promise<MediaStream | null> => {
      if (cameraStartPromiseRef.current) {
        return cameraStartPromiseRef.current;
      }

      if (!forceReacquire && isStreamLive(streamRef.current)) {
        await attachAndPlayStream(streamRef.current!);
        setCameraError(null);
        return streamRef.current;
      }

      let promise: Promise<MediaStream | null> | null = null;
      promise = (async (): Promise<MediaStream | null> => {
        stopCamera();
        setStartingCamera(true);
        setCameraError(null);

        try {
          if (!navigator.mediaDevices?.getUserMedia) {
            setCameraError(
              classifyCameraError({ name: 'NotFoundError', message: 'Camera API unavailable' })
            );
            return null;
          }
          const stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: 'environment' } },
            audio: false,
          });
          if (!useAppStore.getState().showScanModal) {
            for (const track of stream.getTracks()) {
              try {
                track.stop();
              } catch {
                // Ignore
              }
            }
            return null;
          }
          streamRef.current = stream;

          for (const track of stream.getVideoTracks()) {
            track.addEventListener('ended', () => {
              if (useAppStore.getState().showScanModal) {
                setCameraReady(false);
              }
            });
          }

          await attachAndPlayStream(stream);
          setCameraError(null);
          return stream;
        } catch (err) {
          setCameraError(classifyCameraError(err));
          return null;
        } finally {
          setStartingCamera(false);
          if (cameraStartPromiseRef.current === promise) {
            cameraStartPromiseRef.current = null;
          }
        }
      })();

      cameraStartPromiseRef.current = promise;
      return promise;
    },
    [attachAndPlayStream, stopCamera]
  );

  // Sync persisted draft whenever pages or title change (only while open)
  useEffect(() => {
    if (!show) return;
    if (pages.length === 0 && !title) return;
    writePersistedDraft({
      projectId: defaultProjectId,
      title,
      pages: pages.map(({ id, blobId, rawBlobId, width, height, filter }) => ({
        id,
        blobId,
        rawBlobId,
        width,
        height,
        filter,
      })),
    });
  }, [show, pages, title, defaultProjectId]);

  // Restore any interrupted session from IndexedDB & start single camera stream on open
  useEffect(() => {
    if (!show) {
      stopCamera();
      revokeAllPreviewUrls();
      if (cropSourceUrlRef.current) {
        URL.revokeObjectURL(cropSourceUrlRef.current);
        setCropSourceUrl(null);
      }
      setPages([]);
      setTitle('');
      setPreviewPageId(null);
      setCroppingPageId(null);
      setRetakePageId(null);
      setCameraError(null);
      setSaving(false);
      setSaveProgress(null);
      return;
    }

    let cancelled = false;

    const restoreSession = async () => {
      const draft = readPersistedDraft();
      if (!draft || draft.pages.length === 0) return;
      const restored: ScannedPageEntry[] = [];
      for (const meta of draft.pages) {
        const blob = await loadBlob(meta.blobId);
        if (!blob) continue;
        const url = getOrCreateUrlForBlob(meta.blobId, blob);
        restored.push({ ...meta, previewUrl: url });
      }
      if (!cancelled && restored.length > 0) {
        setPages(restored);
        if (draft.title) setTitle(draft.title);
      }
    };

    void restoreSession();
    void startCamera(true);

    const onVisibility = () => {
      if (document.visibilityState === 'visible' && useAppStore.getState().showScanModal) {
        const video = videoRef.current;
        if (!isStreamLive(streamRef.current)) {
          void startCamera(true);
        } else if (video && video.paused) {
          void video.play().catch(() => undefined);
        }
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibility);
      stopCamera();
    };
  }, [show, startCamera, stopCamera, revokeAllPreviewUrls, getOrCreateUrlForBlob]);

  // Ensure live preview stays playing when closing preview/crop overlays back to camera
  useEffect(() => {
    if (!show || previewPageId || croppingPageId) return;
    const video = videoRef.current;
    if (isStreamLive(streamRef.current) && video) {
      if (video.srcObject !== streamRef.current) {
        video.srcObject = streamRef.current;
      }
      if (video.paused) {
        void video.play().catch(() => undefined);
      }
    }
  }, [show, previewPageId, croppingPageId]);

  const ensureVideoLiveAndReady = async (): Promise<HTMLVideoElement | null> => {
    let stream = streamRef.current;
    if (!isStreamLive(stream)) {
      stream = await startCamera(true);
      if (!stream) return null;
    }
    const video = videoRef.current;
    if (!video) return null;
    if (video.srcObject !== stream) {
      video.srcObject = stream;
    }
    if (video.paused) {
      await video.play().catch(() => undefined);
    }

    // Wait briefly if metadata/first frame isn't ready yet
    if (!isVideoFrameReady(video)) {
      for (let i = 0; i < 15; i++) {
        await new Promise((r) => setTimeout(r, 50));
        if (isVideoFrameReady(video)) break;
      }
    }
    return isVideoFrameReady(video) ? video : null;
  };

  const commitCapturedBlob = async (
    blob: Blob,
    width: number,
    height: number
  ) => {
    const id = `scanpg-${crypto.randomUUID().slice(0, 8)}`;
    const blobId = `sn2-scan-draft-${id}`;
    const rawBlobId = `sn2-scan-raw-${id}`;
    await saveBlob(blobId, blob);
    await saveBlob(rawBlobId, blob);
    const previewUrl = getOrCreateUrlForBlob(blobId, blob);

    if (retakePageId) {
      const targetId = retakePageId;
      setRetakePageId(null);
      const oldPage = pages.find((p) => p.id === targetId);
      setPages((prev) =>
        prev.map((p) =>
          p.id === targetId
            ? { ...p, blobId, rawBlobId, width, height, filter: 'original', previewUrl }
            : p
        )
      );
      if (oldPage) {
        revokeUrlForBlobId(oldPage.blobId);
        void deleteBlobs([oldPage.blobId, oldPage.rawBlobId]);
      }
      showToast('Page retaken');
    } else {
      setPages((prev) => [
        ...prev,
        {
          id,
          blobId,
          rawBlobId,
          width,
          height,
          filter: 'original',
          previewUrl,
        },
      ]);
    }
  };

  const handleCaptureCamera = async () => {
    if (capturingRef.current || saving) return;
    capturingRef.current = true;
    try {
      const video = await ensureVideoLiveAndReady();
      if (!video) {
        showToast('Camera frame not ready — tap Retry or try again');
        if (!isStreamLive(streamRef.current)) {
          void startCamera(true);
        }
        return;
      }

      let result = await captureVideoFrameToBlob(video, SCAN_MAX_LONG_SIDE, 0.9);
      if (result?.isAllBlack) {
        for (let retry = 0; retry < 3; retry++) {
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => window.setTimeout(resolve, 45))
          );
          const nextTry = await captureVideoFrameToBlob(video, SCAN_MAX_LONG_SIDE, 0.9);
          if (nextTry) {
            result = nextTry;
            if (!nextTry.isAllBlack) break;
          }
        }
      }
      if (!result) {
        showToast('Could not read camera frame');
        return;
      }

      setShutterFlash(true);
      window.setTimeout(() => setShutterFlash(false), 140);

      await commitCapturedBlob(result.blob, result.width, result.height);

      // Immediately verify video keeps playing for consecutive shots
      requestAnimationFrame(() => {
        const v = videoRef.current;
        if (!v) return;
        if (!isStreamLive(streamRef.current)) {
          void startCamera(true);
        } else if (v.paused) {
          void v.play().catch(() => {
            void startCamera(true);
          });
        }
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Capture failed');
    } finally {
      capturingRef.current = false;
    }
  };

  const handleImageFile = async (file: File) => {
    try {
      const result = await normalizeImageFileToJpegBlob(file, SCAN_MAX_LONG_SIDE, 0.9);
      await commitCapturedBlob(result.blob, result.width, result.height);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not load image');
    }
  };

  const previewIndex = previewPageId ? pages.findIndex((p) => p.id === previewPageId) : -1;
  const previewPage = previewIndex >= 0 ? pages[previewIndex] : null;
  const croppingPage = croppingPageId ? pages.find((p) => p.id === croppingPageId) ?? null : null;

  const openFullPreview = (pageId: string) => {
    setPreviewZoom(1);
    setPreviewPan({ x: 0, y: 0 });
    setPreviewPageId(pageId);
  };

  const openCropForPage = async (page: ScannedPageEntry) => {
    const srcBlob = (await loadBlob(page.rawBlobId)) ?? (await loadBlob(page.blobId));
    if (!srcBlob) {
      showToast('Original scan data unavailable');
      return;
    }
    const workCanvas = await blobToWorkingCanvas(srcBlob, SCAN_MAX_LONG_SIDE);
    const detected = detectDocumentQuad(workCanvas);
    releaseCanvas(workCanvas);

    if (cropSourceUrl) URL.revokeObjectURL(cropSourceUrl);
    setCropSourceUrl(URL.createObjectURL(srcBlob));
    setQuad(detected);
    setCropFilter(page.filter === 'original' ? 'enhance' : page.filter);
    setCroppingPageId(page.id);
  };

  const handleApplyCrop = async () => {
    if (!croppingPage || applyingEdit) return;
    setApplyingEdit(true);
    try {
      const srcBlob =
        (await loadBlob(croppingPage.rawBlobId)) ?? (await loadBlob(croppingPage.blobId));
      if (!srcBlob) return;
      const result = await cropAndFilterBlob(
        srcBlob,
        quad,
        cropFilter,
        SCAN_MAX_LONG_SIDE,
        0.9
      );
      const nextBlobId = `sn2-scan-draft-${crypto.randomUUID().slice(0, 8)}`;
      await saveBlob(nextBlobId, result.blob);
      const nextUrl = getOrCreateUrlForBlob(nextBlobId, result.blob);
      const oldBlobId = croppingPage.blobId;

      setPages((prev) =>
        prev.map((p) =>
          p.id === croppingPage.id
            ? {
                ...p,
                blobId: nextBlobId,
                width: result.width,
                height: result.height,
                filter: cropFilter,
                previewUrl: nextUrl,
              }
            : p
        )
      );

      if (oldBlobId !== croppingPage.rawBlobId) {
        revokeUrlForBlobId(oldBlobId);
        void deleteBlob(oldBlobId);
      }

      if (cropSourceUrl) {
        URL.revokeObjectURL(cropSourceUrl);
        setCropSourceUrl(null);
      }
      setCroppingPageId(null);
      setPreviewZoom(1);
      setPreviewPan({ x: 0, y: 0 });
      showToast('Crop & filter saved');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not apply crop');
    } finally {
      setApplyingEdit(false);
    }
  };

  const handleRotatePage = async (page: ScannedPageEntry) => {
    if (applyingEdit) return;
    setApplyingEdit(true);
    try {
      const blob = await loadBlob(page.blobId);
      if (!blob) return;
      const rotated = await rotateBlob90(blob, SCAN_MAX_LONG_SIDE, 0.9);
      const nextBlobId = `sn2-scan-draft-${crypto.randomUUID().slice(0, 8)}`;
      await saveBlob(nextBlobId, rotated.blob);
      const nextUrl = getOrCreateUrlForBlob(nextBlobId, rotated.blob);
      const oldBlobId = page.blobId;

      // Also rotate rawBlobId so future crops match orientation
      const rawBlob = await loadBlob(page.rawBlobId);
      let nextRawBlobId = page.rawBlobId;
      if (rawBlob && page.rawBlobId !== page.blobId) {
        const rotatedRaw = await rotateBlob90(rawBlob, SCAN_MAX_LONG_SIDE, 0.9);
        nextRawBlobId = `sn2-scan-raw-${crypto.randomUUID().slice(0, 8)}`;
        await saveBlob(nextRawBlobId, rotatedRaw.blob);
        void deleteBlob(page.rawBlobId);
      } else {
        nextRawBlobId = nextBlobId;
      }

      setPages((prev) =>
        prev.map((p) =>
          p.id === page.id
            ? {
                ...p,
                blobId: nextBlobId,
                rawBlobId: nextRawBlobId,
                width: rotated.width,
                height: rotated.height,
                previewUrl: nextUrl,
              }
            : p
        )
      );

      if (oldBlobId !== nextRawBlobId) {
        revokeUrlForBlobId(oldBlobId);
        void deleteBlob(oldBlobId);
      }
    } catch {
      showToast('Could not rotate page');
    } finally {
      setApplyingEdit(false);
    }
  };

  const handleDeletePage = (page: ScannedPageEntry) => {
    const idx = pages.findIndex((p) => p.id === page.id);
    const remaining = pages.filter((p) => p.id !== page.id);
    setPages(remaining);
    revokeUrlForBlobId(page.blobId);
    void deleteBlobs([page.blobId, page.rawBlobId]);
    if (retakePageId === page.id) setRetakePageId(null);

    if (remaining.length === 0) {
      clearPersistedDraft();
      setPreviewPageId(null);
    } else if (previewPageId === page.id) {
      const nextIdx = Math.min(idx, remaining.length - 1);
      setPreviewPageId(remaining[nextIdx].id);
      setPreviewZoom(1);
      setPreviewPan({ x: 0, y: 0 });
    }
  };

  const handleReorderPage = (fromIndex: number, toIndex: number) => {
    if (toIndex < 0 || toIndex >= pages.length) return;
    setPages((prev) => reorderScanDrafts(prev, fromIndex, toIndex));
  };

  const handleRetakeFromPreview = (page: ScannedPageEntry) => {
    setRetakePageId(page.id);
    setPreviewPageId(null);
  };

  const clearSessionAfterSuccessfulSave = async (savedPages: ScannedPageEntry[]) => {
    clearPersistedDraft();
    const draftBlobIds = savedPages.flatMap((p) => [p.blobId, p.rawBlobId]);
    revokeAllPreviewUrls();
    setPages([]);
    setTitle('');
    setPreviewPageId(null);
    setCroppingPageId(null);
    setRetakePageId(null);
    await deleteBlobs(draftBlobIds);
  };

  const handleDoneSavePdf = async () => {
    if (saving || pages.length === 0) return;
    setSaving(true);
    setSaveProgress(`Preparing ${pages.length} ${pages.length === 1 ? 'page' : 'pages'}…`);
    try {
      const blobs: Blob[] = [];
      for (const p of pages) {
        const b = await loadBlob(p.blobId);
        if (!b) throw new Error('One or more scan pages could not be loaded from storage');
        blobs.push(b);
      }

      const pdfBlob = await buildPdfFromScanBlobs(blobs, (curr, total) => {
        setSaveProgress(`Building PDF (${curr}/${total})…`);
      });

      const snapshotPages = [...pages];
      await saveScanAsFile(
        pdfBlob,
        title.trim() || `Scan ${new Date().toLocaleDateString()}`,
        defaultProjectId,
        snapshotPages.map(() => '')
      );

      stopCamera();
      clearPersistedDraft();
      setSaveProgress(null);
      closeScanModal();
      await clearSessionAfterSuccessfulSave(snapshotPages);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to save scanned PDF');
    } finally {
      setSaving(false);
      setSaveProgress(null);
    }
  };

  const handleSavePagesToNotebook = async (targetPages: ScannedPageEntry[]) => {
    if (saving || targetPages.length === 0) return;
    setSaving(true);
    setSaveProgress('Saving photos to notebook…');
    try {
      const payload: { blob: Blob; width: number; height: number }[] = [];
      for (const p of targetPages) {
        const b = await loadBlob(p.blobId);
        if (!b) throw new Error('Scan page unavailable');
        payload.push({ blob: b, width: p.width, height: p.height });
      }

      const savingAll = targetPages.length === pages.length;
      const snapshotPages = [...pages];
      await saveScanPagesToNotebook(
        payload,
        title.trim() || `Scan Notes ${new Date(Date.now()).toLocaleDateString()}`,
        defaultProjectId
      );

      if (savingAll) {
        stopCamera();
        clearPersistedDraft();
        setSaveProgress(null);
        closeScanModal();
        await clearSessionAfterSuccessfulSave(snapshotPages);
      } else {
        showToast('Page saved to new notebook');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not save to notebook');
    } finally {
      setSaving(false);
      setSaveProgress(null);
    }
  };

  const handleClose = () => {
    stopCamera();
    closeScanModal();
  };

  const handleCornerPointerMove = (e: React.PointerEvent) => {
    if (!draggingCorner || !cropStageRef.current) return;
    const rect = cropStageRef.current.getBoundingClientRect();
    const nx = Math.max(0.02, Math.min(0.98, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0.02, Math.min(0.98, (e.clientY - rect.top) / rect.height));
    setQuad((prev) => ({
      ...prev,
      [draggingCorner]: { x: nx, y: ny },
    }));
  };

  // Full Preview zoom/pan gestures
  const clampPreviewPan = useCallback(
    (x: number, y: number, z: number) => {
      if (z <= 1.01) return { x: 0, y: 0 };
      const el = previewStageRef.current;
      const maxX = el ? (el.clientWidth * (z - 1)) / 2 : 300;
      const maxY = el ? (el.clientHeight * (z - 1)) / 2 : 400;
      return {
        x: Math.max(-maxX, Math.min(maxX, x)),
        y: Math.max(-maxY, Math.min(maxY, y)),
      };
    },
    []
  );

  const handlePreviewPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    previewPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (previewPointersRef.current.size === 2) {
      const pts = Array.from(previewPointersRef.current.values());
      pinchStartDistRef.current = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      pinchStartZoomRef.current = previewZoom;
      panStartRef.current = null;
    } else if (previewPointersRef.current.size === 1) {
      const now = Date.now();
      if (now - lastPreviewTapRef.current < 300) {
        const nextZ = previewZoom > 1.25 ? 1 : 2.5;
        setPreviewZoom(nextZ);
        if (nextZ === 1) setPreviewPan({ x: 0, y: 0 });
        lastPreviewTapRef.current = 0;
        return;
      }
      lastPreviewTapRef.current = now;
      panStartRef.current = {
        x: e.clientX,
        y: e.clientY,
        panX: previewPan.x,
        panY: previewPan.y,
      };
    }
  };

  const handlePreviewPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!previewPointersRef.current.has(e.pointerId)) return;
    previewPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (previewPointersRef.current.size === 2 && pinchStartDistRef.current) {
      const pts = Array.from(previewPointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const nextZ = Math.max(1, Math.min(4, pinchStartZoomRef.current * (dist / pinchStartDistRef.current)));
      setPreviewZoom(nextZ);
      setPreviewPan((p) => clampPreviewPan(p.x, p.y, nextZ));
    } else if (previewPointersRef.current.size === 1 && panStartRef.current && previewZoom > 1) {
      const dx = e.clientX - panStartRef.current.x;
      const dy = e.clientY - panStartRef.current.y;
      setPreviewPan(
        clampPreviewPan(panStartRef.current.panX + dx, panStartRef.current.panY + dy, previewZoom)
      );
    }
  };

  const handlePreviewPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    previewPointersRef.current.delete(e.pointerId);
    if (previewPointersRef.current.size < 2) {
      pinchStartDistRef.current = null;
    }
    if (previewPointersRef.current.size === 0) {
      panStartRef.current = null;
    }
  };

  return (
    <DocumentPortal>
      <AnimatePresence>
        {show && (
          <motion.div
            data-testid="scan-modal"
            className="fixed inset-0 z-[140] bg-black flex flex-col h-[100dvh]"
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 24 }}
            transition={{ duration: 0.2 }}
          >
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple={!retakePageId}
            className="hidden"
            onChange={async (e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = '';
              for (const f of files) {
                await handleImageFile(f);
                if (retakePageId) break;
              }
            }}
          />

          {/* Top Bar */}
          <header className="h-14 px-4 flex items-center justify-between sn-glass-strong border-x-0 border-t-0 rounded-none shrink-0 pt-safe">
            <button
              type="button"
              aria-label="Close scan"
              onClick={handleClose}
              className="min-w-[44px] min-h-[44px] -ml-2 flex items-center justify-center sn-text-muted hover:text-[var(--sn-text)]"
            >
              <X className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2">
              <h2 className="text-[16px] font-semibold">
                Document Scan
              </h2>
              <span
                data-testid="scan-page-count"
                className="px-2 py-0.5 rounded-full sn-glass-pill-active text-[12px] font-semibold tabular-nums"
              >
                {pages.length}
              </span>
            </div>
            <button
              type="button"
              data-testid="scan-done-btn"
              disabled={pages.length === 0 || saving}
              onClick={handleDoneSavePdf}
              className="min-h-[44px] px-2.5 text-[14px] font-semibold text-amber-500 disabled:opacity-40"
            >
              {saving ? 'Saving…' : 'Done'}
            </button>
          </header>

          {/* Main Stage — Live camera <video> stays mounted across whole session */}
          <div className="flex-1 min-h-0 flex flex-col items-center justify-between p-3 sm:p-4 bg-black/85 relative overflow-hidden">
            {saveProgress && (
              <div className="absolute inset-0 z-40 bg-black/80 backdrop-blur-sm flex flex-col items-center justify-center gap-3 p-6">
                <div className="w-9 h-9 rounded-full border-2 border-amber-500/30 border-t-amber-500 animate-spin" />
                <p className="text-[14px] font-medium text-white">{saveProgress}</p>
              </div>
            )}

            {/* Camera Viewfinder + Shutter Area */}
            <div className="w-full max-w-md flex-1 min-h-0 flex flex-col items-center justify-center gap-3">
              {retakePageId && (
                <div className="w-full rounded-xl bg-amber-500/15 border border-amber-500/40 px-3 py-2 flex items-center justify-between text-[12px]">
                  <span className="text-amber-100 font-medium">
                    Retaking Page {pages.findIndex((p) => p.id === retakePageId) + 1}
                  </span>
                  <button
                    type="button"
                    onClick={() => setRetakePageId(null)}
                    className="text-amber-300 font-semibold px-2 py-0.5"
                  >
                    Cancel
                  </button>
                </div>
              )}

              <div className="w-full flex-1 min-h-[220px] max-h-[54dvh] aspect-[3/4] rounded-2xl overflow-hidden bg-black border border-white/10 flex flex-col items-center justify-center relative">
                {/* Keep <video> permanently mounted so stream never loses srcObject between shots */}
                <video
                  ref={videoRef}
                  data-testid="scan-video"
                  playsInline
                  muted
                  autoPlay
                  className={`w-full h-full object-cover ${cameraError ? 'hidden' : 'block'}`}
                />

                {shutterFlash && (
                  <div className="absolute inset-0 bg-white/60 pointer-events-none transition-opacity" />
                )}

                {!cameraError && startingCamera && !cameraReady && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/60 gap-2 pointer-events-none">
                    <div className="w-7 h-7 rounded-full border-2 border-amber-500/30 border-t-amber-500 animate-spin" />
                    <span className="text-[12px] text-white/75">Starting camera…</span>
                  </div>
                )}

                {cameraError && (
                  <div
                    data-testid="scan-camera-error"
                    className="p-6 text-center space-y-3.5 max-w-xs"
                  >
                    <Sparkles className="w-8 h-8 text-amber-400 mx-auto" />
                    <p className="text-[14px] text-white/90 leading-snug">
                      {cameraError.message}
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                      <button
                        type="button"
                        data-testid="scan-retry-camera"
                        onClick={() => void startCamera(true)}
                        className="h-11 px-4 rounded-[12px] sn-glass-strong font-semibold text-[13px] inline-flex items-center gap-2"
                      >
                        <RefreshCw className="w-4 h-4 text-amber-400" />
                        Retry
                      </button>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="h-11 px-4 rounded-[12px] bg-[#D97706] text-white font-semibold text-[13px] inline-flex items-center gap-2"
                      >
                        <ImagePlus className="w-4 h-4" />
                        Choose Image
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Capture & Gallery Controls */}
              <div className="flex items-center justify-center gap-5 shrink-0">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="h-11 px-4 rounded-[14px] bg-white/10 border border-white/15 text-[13px] font-medium text-white flex items-center gap-2 active:scale-95 transition"
                >
                  <ImagePlus className="w-4 h-4 text-amber-400" />
                  Gallery
                </button>
                {!cameraError && (
                  <button
                    type="button"
                    data-testid="scan-capture-btn"
                    aria-label="Capture page"
                    onClick={() => void handleCaptureCamera()}
                    className="w-16 h-16 rounded-full bg-white border-4 border-amber-500 flex items-center justify-center text-black active:scale-95 transition shadow-lg"
                  >
                    <Camera className="w-6 h-6" />
                  </button>
                )}
                {pages.length > 0 && (
                  <button
                    type="button"
                    data-testid="scan-to-notebook-btn"
                    disabled={saving}
                    onClick={() => void handleSavePagesToNotebook(pages)}
                    className="h-11 px-3.5 rounded-[14px] bg-white/10 border border-white/15 text-[13px] font-medium text-white flex items-center gap-1.5 active:scale-95 transition"
                    title="Save scanned pages as photos in a notebook"
                  >
                    <BookOpen className="w-4 h-4 text-emerald-400" />
                    <span className="hidden xs:inline">Notebook</span>
                  </button>
                )}
              </div>
            </div>

            {/* Bottom Thumbnail Strip + Page Counter + Optional Title */}
            <div className="w-full max-w-md mt-2 space-y-2 shrink-0 pb-safe">
              {pages.length > 0 && (
                <input
                  type="text"
                  value={title ?? ''}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Scan title (optional)"
                  className="w-full h-10 rounded-[12px] bg-white/10 border border-white/15 px-3.5 text-[13px] text-white placeholder:text-white/40"
                />
              )}

              <div className="rounded-[16px] bg-white/[0.07] border border-white/[0.12] backdrop-blur-md p-2">
                <div className="flex items-center justify-between px-1 mb-1.5">
                  <span
                    data-testid="scan-strip-counter"
                    className="text-[11px] font-semibold uppercase tracking-wider text-white/65 tabular-nums"
                  >
                    {pages.length === 0
                      ? 'Captured pages appear below'
                      : `${pages.length} ${pages.length === 1 ? 'page' : 'pages'} captured — tap to edit`}
                  </span>
                  {pages.length > 0 && (
                    <span className="text-[11px] text-amber-400 font-medium tabular-nums">
                      Page {pages.length}
                    </span>
                  )}
                </div>

                <div
                  data-testid="scan-thumbnail-strip"
                  className="flex items-center gap-2 overflow-x-auto pb-0.5 min-h-[76px]"
                >
                  {pages.length === 0 ? (
                    <div className="w-full h-[72px] rounded-xl border border-dashed border-white/15 flex items-center justify-center text-[12px] text-white/65">
                      Tap shutter or Gallery to capture pages
                    </div>
                  ) : (
                    pages.map((pg, idx) => (
                      <div
                        key={pg.id}
                        data-testid={`scan-thumb-${idx}`}
                        className="relative w-14 h-[72px] rounded-xl overflow-hidden border border-white/20 shrink-0 bg-black group"
                      >
                        <button
                          type="button"
                          aria-label={`Preview page ${idx + 1}`}
                          onClick={() => openFullPreview(pg.id)}
                          className="w-full h-full block"
                        >
                          <img
                            src={pg.previewUrl}
                            alt={`Scanned page ${idx + 1}`}
                            className="w-full h-full object-cover"
                          />
                        </button>
                        <span className="absolute bottom-1 left-1 px-1.5 py-0.5 rounded bg-black/75 text-[10px] font-semibold text-white tabular-nums pointer-events-none">
                          {idx + 1}
                        </span>
                        <button
                          type="button"
                          aria-label={`Remove page ${idx + 1}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeletePage(pg);
                          }}
                          className="absolute top-1 right-1 w-5 h-5 rounded-full bg-black/80 text-white flex items-center justify-center"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Full Page Preview Overlay (Zoom & Pan, Rotate, Crop, Delete, Retake, Reorder, Save to Notebook) */}
          {previewPage && !croppingPage && (
            <div
              data-testid="scan-full-preview"
              className="fixed inset-0 z-[145] bg-black flex flex-col h-[100dvh]"
            >
              <header className="h-14 px-4 flex items-center justify-between border-b border-white/10 bg-black/80 backdrop-blur-xl shrink-0 pt-safe">
                <button
                  type="button"
                  onClick={() => setPreviewPageId(null)}
                  className="min-h-[44px] px-2 flex items-center gap-1.5 text-[14px] text-white"
                >
                  <ArrowLeft className="w-4 h-4" />
                  Camera
                </button>
                <span className="text-[14px] font-semibold text-white tabular-nums">
                  Page {previewIndex + 1} of {pages.length}
                </span>
                <button
                  type="button"
                  onClick={() => void handleSavePagesToNotebook([previewPage])}
                  className="min-h-[44px] px-2 text-[13px] font-medium text-emerald-400 flex items-center gap-1"
                  title="Save this page as a photo in a notebook"
                >
                  <BookOpen className="w-4 h-4" />
                  Notebook
                </button>
              </header>

              {/* Smooth Zoom & Pan Image Stage */}
              <div
                ref={previewStageRef}
                onPointerDown={handlePreviewPointerDown}
                onPointerMove={handlePreviewPointerMove}
                onPointerUp={handlePreviewPointerUp}
                onPointerCancel={handlePreviewPointerUp}
                className="flex-1 min-h-0 relative overflow-hidden bg-zinc-950 flex items-center justify-center touch-none select-none"
              >
                <img
                  src={previewPage.previewUrl}
                  alt={`Full preview page ${previewIndex + 1}`}
                  draggable={false}
                  style={{
                    transform: `translate3d(${previewPan.x}px, ${previewPan.y}px, 0) scale(${previewZoom})`,
                    willChange: 'transform',
                  }}
                  className="max-w-full max-h-full object-contain pointer-events-none"
                />

                {/* Zoom Controls Overlay */}
                <div className="absolute top-3 right-3 flex items-center gap-1 rounded-full bg-black/75 border border-white/15 backdrop-blur-md px-2 py-1">
                  <button
                    type="button"
                    aria-label="Zoom out preview"
                    onClick={() => {
                      const nz = Math.max(1, Number((previewZoom - 0.5).toFixed(2)));
                      setPreviewZoom(nz);
                      setPreviewPan((p) => clampPreviewPan(p.x, p.y, nz));
                    }}
                    className="w-7 h-7 rounded-full flex items-center justify-center text-white/75 hover:text-white"
                  >
                    <ZoomOut className="w-3.5 h-3.5" />
                  </button>
                  <span className="text-[11px] font-medium text-white tabular-nums px-1">
                    {Math.round(previewZoom * 100)}%
                  </span>
                  <button
                    type="button"
                    aria-label="Zoom in preview"
                    onClick={() => {
                      const nz = Math.min(4, Number((previewZoom + 0.5).toFixed(2)));
                      setPreviewZoom(nz);
                    }}
                    className="w-7 h-7 rounded-full flex items-center justify-center text-white/75 hover:text-white"
                  >
                    <ZoomIn className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Prev/Next Page Arrows */}
                {previewIndex > 0 && (
                  <button
                    type="button"
                    aria-label="Previous scanned page"
                    onClick={() => openFullPreview(pages[previewIndex - 1].id)}
                    className="absolute left-3 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/70 border border-white/15 flex items-center justify-center text-white"
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                )}
                {previewIndex < pages.length - 1 && (
                  <button
                    type="button"
                    aria-label="Next scanned page"
                    onClick={() => openFullPreview(pages[previewIndex + 1].id)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/70 border border-white/15 flex items-center justify-center text-white"
                  >
                    <ArrowRight className="w-4 h-4" />
                  </button>
                )}
              </div>

              {/* Action Toolbar */}
              <footer className="bg-black/85 border-t border-white/10 backdrop-blur-xl px-3 py-2.5 pb-safe shrink-0">
                <div className="max-w-lg mx-auto grid grid-cols-6 gap-1.5">
                  <button
                    type="button"
                    disabled={previewIndex <= 0}
                    onClick={() => handleReorderPage(previewIndex, previewIndex - 1)}
                    className="min-h-[48px] rounded-xl flex flex-col items-center justify-center gap-1 text-[11px] text-white disabled:opacity-35 hover:bg-white/10"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    <span>Move L</span>
                  </button>
                  <button
                    type="button"
                    disabled={previewIndex >= pages.length - 1}
                    onClick={() => handleReorderPage(previewIndex, previewIndex + 1)}
                    className="min-h-[48px] rounded-xl flex flex-col items-center justify-center gap-1 text-[11px] text-white disabled:opacity-35 hover:bg-white/10"
                  >
                    <ArrowRight className="w-4 h-4" />
                    <span>Move R</span>
                  </button>
                  <button
                    type="button"
                    disabled={applyingEdit}
                    onClick={() => void handleRotatePage(previewPage)}
                    className="min-h-[48px] rounded-xl flex flex-col items-center justify-center gap-1 text-[11px] text-white hover:bg-white/10"
                  >
                    <RotateCw className="w-4 h-4 text-amber-400" />
                    <span>Rotate</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void openCropForPage(previewPage)}
                    className="min-h-[48px] rounded-xl flex flex-col items-center justify-center gap-1 text-[11px] text-[#F5F5F7] hover:bg-white/[0.06]"
                  >
                    <Crop className="w-4 h-4 text-[#38BDF8]" />
                    <span>Crop</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRetakeFromPreview(previewPage)}
                    className="min-h-[48px] rounded-xl flex flex-col items-center justify-center gap-1 text-[11px] text-[#F5F5F7] hover:bg-white/[0.06]"
                  >
                    <RotateCcw className="w-4 h-4 text-[#FBBF24]" />
                    <span>Retake</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeletePage(previewPage)}
                    className="min-h-[48px] rounded-xl flex flex-col items-center justify-center gap-1 text-[11px] text-[#FB7185] hover:bg-[#FB7185]/10"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>Delete</span>
                  </button>
                </div>
              </footer>
            </div>
          )}

          {/* Crop & Filter Overlay */}
          {croppingPage && cropSourceUrl && (
            <div
              data-testid="scan-crop-overlay"
              className="fixed inset-0 z-[150] bg-black flex flex-col h-[100dvh]"
            >
              <header className="h-14 px-4 flex items-center justify-between border-b border-white/10 bg-black/80 backdrop-blur-xl shrink-0 pt-safe">
                <button
                  type="button"
                  onClick={() => {
                    if (cropSourceUrl) {
                      URL.revokeObjectURL(cropSourceUrl);
                      setCropSourceUrl(null);
                    }
                    setCroppingPageId(null);
                  }}
                  className="min-h-[44px] px-2 text-[14px] text-white/70"
                >
                  Cancel
                </button>
                <span className="text-[15px] font-semibold text-white">Crop &amp; Filter</span>
                <button
                  type="button"
                  disabled={applyingEdit}
                  onClick={() => void handleApplyCrop()}
                  className="min-h-[44px] px-2 text-[14px] font-semibold text-amber-400 flex items-center gap-1"
                >
                  <Check className="w-4 h-4" />
                  Apply
                </button>
              </header>

              <div className="flex-1 min-h-0 flex flex-col items-center justify-center p-4 gap-4 bg-zinc-950 pb-safe">
                <div
                  ref={cropStageRef}
                  onPointerMove={handleCornerPointerMove}
                  onPointerUp={() => setDraggingCorner(null)}
                  onPointerCancel={() => setDraggingCorner(null)}
                  className="relative w-full max-w-md aspect-[3/4] max-h-[65dvh] rounded-2xl overflow-hidden bg-black select-none touch-none border border-white/10"
                >
                  <img
                    src={cropSourceUrl}
                    alt="Crop frame"
                    className="w-full h-full object-contain pointer-events-none"
                  />
                  <svg
                    className="absolute inset-0 w-full h-full pointer-events-none"
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                  >
                    <polygon
                      points={`${quad.tl.x * 100},${quad.tl.y * 100} ${quad.tr.x * 100},${quad.tr.y * 100} ${quad.br.x * 100},${quad.br.y * 100} ${quad.bl.x * 100},${quad.bl.y * 100}`}
                      fill="rgba(217,119,6,0.16)"
                      stroke="#F59E0B"
                      strokeWidth="0.9"
                    />
                  </svg>
                  {(['tl', 'tr', 'br', 'bl'] as (keyof ScanQuad)[]).map((key) => (
                    <button
                      key={key}
                      type="button"
                      aria-label={`Adjust ${key} corner`}
                      onPointerDown={(e) => {
                        e.currentTarget.setPointerCapture(e.pointerId);
                        setDraggingCorner(key);
                      }}
                      style={{
                        left: `${quad[key].x * 100}%`,
                        top: `${quad[key].y * 100}%`,
                      }}
                      className="absolute -translate-x-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-amber-500 border-2 border-white shadow-lg touch-none"
                    />
                  ))}
                </div>

                {/* Filter Selector */}
                <div className="flex items-center gap-2">
                  {(
                    [
                      { id: 'original', label: 'Original' },
                      { id: 'enhance', label: 'Enhance' },
                      { id: 'bw', label: 'B&W' },
                    ] as { id: ScanFilterMode; label: string }[]
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setCropFilter(f.id)}
                      className={`h-9 px-4 rounded-full text-[13px] font-medium border transition ${
                        cropFilter === f.id
                          ? 'bg-[#D97706] text-white border-[#D97706]'
                          : 'bg-white/10 text-white/70 border-white/15'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </motion.div>
      )}
      </AnimatePresence>
    </DocumentPortal>
  );
};
