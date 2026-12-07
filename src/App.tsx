import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Home, Play, RotateCcw, Search, Settings, X } from 'lucide-react';
import { NotebookEditor } from './components/editor/NotebookEditor';
import { ScanModal } from './components/editor/ScanModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { GlobalAddSheet } from './components/layout/GlobalAddSheet';
import { GlobalBackgroundLayer } from './components/layout/GlobalBackgroundLayer';
import { GlobalItemOverlays } from './components/layout/GlobalItemOverlays';
import { DocumentPortal } from './components/layout/PortalModal';
import { PWAUpdateBanner } from './components/layout/PWAUpdateBanner';
import { HomeCustomiseSheet } from './components/study/HomeCustomiseSheet';
import { HomeView } from './components/study/HomeView';
import { SearchView } from './components/study/SearchView';
import { SettingsModal } from './components/study/SettingsModal';
import { LibraryView } from './components/subjects/LibraryView';
import { NewNotebookSheet } from './components/subjects/NewNotebookSheet';
import { NewProjectSheet } from './components/subjects/NewProjectSheet';
import { ProjectView } from './components/subjects/ProjectView';
import { loadBlob } from './db/database';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import { useAppStore } from './store/useAppStore';

export default function App() {
  const ready = useAppStore((s) => s.ready);
  const activeTab = useAppStore((s) => s.activeTab);
  const openProjectId = useAppStore((s) => s.openProjectId);
  const openFileId = useAppStore((s) => s.openFileId);
  const files = useAppStore((s) => s.files);
  const settings = useAppStore((s) => s.settings);

  const showScanModal = useAppStore((s) => s.showScanModal);
  const showSettingsModal = useAppStore((s) => s.showSettingsModal);
  const showCustomiseSheet = useAppStore((s) => s.showCustomiseSheet);
  const showGlobalAddSheet = useAppStore((s) => s.showGlobalAddSheet);
  const showNewProjectSheet = useAppStore((s) => s.showNewProjectSheet);
  const showNewNotebookSheet = useAppStore((s) => s.showNewNotebookSheet);
  const overlayCount = useAppStore((s) => s.overlayCount);
  const pdfImportProgress = useAppStore((s) => s.pdfImportProgress);
  const toastState = useAppStore((s) => s.toastState);
  const dismissToast = useAppStore((s) => s.dismissToast);

  const init = useAppStore((s) => s.init);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const setGlobalAddSheet = useAppStore((s) => s.setGlobalAddSheet);
  const openProject = useAppStore((s) => s.openProject);
  const openFile = useAppStore((s) => s.openFile);
  const closeEditor = useAppStore((s) => s.closeEditor);
  const closeScanModal = useAppStore((s) => s.closeScanModal);
  const setSettingsModal = useAppStore((s) => s.setSettingsModal);
  const closeCustomiseSheet = useAppStore((s) => s.closeCustomiseSheet);
  const closeProjectSheet = useAppStore((s) => s.closeProjectSheet);
  const closeNotebookSheet = useAppStore((s) => s.closeNotebookSheet);
  const dismissMiniBar = useAppStore((s) => s.dismissMiniBar);

  const isOnline = useOnlineStatus();
  const prevDepthRef = useRef(0);
  const handlingPopRef = useRef(false);

  const mainScrollRef = useRef<HTMLDivElement | null>(null);
  const lastScrollTopRef = useRef(0);
  const scrollRafRef = useRef<number | null>(null);
  const [navCompacted, setNavCompacted] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  // Horizontal swipe-to-dismiss state for floating "Continue" mini bar
  const [miniSwipeOffset, setMiniSwipeOffset] = useState(0);
  const miniSwipeRef = useRef<{ pointerId: number; startX: number; moved: boolean } | null>(null);
  const [miniThumbUrl, setMiniThumbUrl] = useState<string | null>(null);

  useEffect(() => {
    void init();
  }, [init]);

  // Detect software keyboard via visualViewport so bottom chrome stays clear
  useEffect(() => {
    if (typeof window === 'undefined' || !window.visualViewport) return;
    const vv = window.visualViewport;
    const checkKb = () => {
      setKeyboardOpen(vv.height < window.innerHeight * 0.72);
    };
    vv.addEventListener('resize', checkKb);
    return () => vv.removeEventListener('resize', checkKb);
  }, []);

  // Reset scroll position & restore full nav when switching views/projects
  useEffect(() => {
    lastScrollTopRef.current = 0;
    setNavCompacted(false);
    if (mainScrollRef.current) {
      mainScrollRef.current.scrollTop = 0;
    }
  }, [activeTab, openProjectId]);

  const handleMainScroll = useCallback(() => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const el = mainScrollRef.current;
      if (!el) return;
      const st = el.scrollTop;
      const prev = lastScrollTopRef.current;
      lastScrollTopRef.current = st;
      const nearBottom = st + el.clientHeight >= el.scrollHeight - 40;
      if (nearBottom || st <= 24) {
        setNavCompacted(false);
      } else if (st > 52 && st - prev > 4) {
        setNavCompacted(true);
      } else if (prev - st > 6) {
        setNavCompacted(false);
      }
    });
  }, []);

  // Most recent non-archived file for the floating "Continue where you left off" mini bar
  const lastFile = useMemo(() => {
    const active = files.filter((f) => !f.archived);
    if (active.length === 0) return null;
    return [...active].sort(
      (a, b) => (b.lastOpenedAt || b.updatedAt) - (a.lastOpenedAt || a.updatedAt)
    )[0];
  }, [files]);

  useEffect(() => {
    let active = true;
    let url: string | null = null;
    if (lastFile?.thumbBlobId) {
      void loadBlob(lastFile.thumbBlobId).then((blob) => {
        if (!active || !blob) return;
        url = URL.createObjectURL(blob);
        setMiniThumbUrl(url);
      });
    } else {
      setMiniThumbUrl(null);
    }
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [lastFile?.thumbBlobId]);

  // Synchronize hardware/browser back gesture and Escape key with open layers & portals
  const currentDepth =
    (openProjectId ? 1 : 0) +
    (openFileId ? 1 : 0) +
    Math.max(
      overlayCount,
      (showGlobalAddSheet ? 1 : 0) +
        (showNewProjectSheet ? 1 : 0) +
        (showNewNotebookSheet ? 1 : 0) +
        (showSettingsModal ? 1 : 0) +
        (showCustomiseSheet ? 1 : 0) +
        (showScanModal ? 1 : 0)
    );

  useEffect(() => {
    if (handlingPopRef.current) {
      handlingPopRef.current = false;
      prevDepthRef.current = currentDepth;
      return;
    }
    if (currentDepth > prevDepthRef.current) {
      try {
        window.history.pushState({ snLayer: currentDepth }, '');
      } catch {
        // Ignore history restrictions
      }
    }
    prevDepthRef.current = currentDepth;
  }, [currentDepth]);

  useEffect(() => {
    const closeTopLayer = (): boolean => {
      const st = useAppStore.getState();
      if (st.closeTopOverlay()) {
        return true;
      }
      if (st.showScanModal) {
        st.closeScanModal();
        return true;
      }
      if (st.showCustomiseSheet) {
        st.closeCustomiseSheet();
        return true;
      }
      if (st.showSettingsModal) {
        st.setSettingsModal(false);
        return true;
      }
      if (st.showNewNotebookSheet) {
        st.closeNotebookSheet();
        return true;
      }
      if (st.showNewProjectSheet) {
        st.closeProjectSheet();
        return true;
      }
      if (st.showGlobalAddSheet) {
        st.setGlobalAddSheet(false);
        return true;
      }
      if (st.openFileId) {
        void st.closeEditor();
        return true;
      }
      if (st.openProjectId) {
        st.openProject(null);
        return true;
      }
      return false;
    };

    const onPopState = () => {
      handlingPopRef.current = true;
      closeTopLayer();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        const st = useAppStore.getState();
        if (st.overlayCount > 0) {
          closeTopLayer();
          return;
        }
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        if (st.openFileId) return;
        closeTopLayer();
      }
    };

    window.addEventListener('popstate', onPopState);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  if (!ready) {
    return (
      <div className="min-h-dvh relative flex items-center justify-center">
        <GlobalBackgroundLayer />
        <div className="relative z-10 w-8 h-8 rounded-full border-2 border-black/15 dark:border-white/20 border-t-amber-600 dark:border-t-amber-400 animate-spin" />
      </div>
    );
  }

  const showMiniBar =
    !openFileId &&
    !keyboardOpen &&
    !navCompacted &&
    Boolean(lastFile) &&
    settings.miniBarDismissedFileId !== lastFile?.id;

  const bottomPaddingCss = !openFileId
    ? showMiniBar
      ? 'calc(188px + env(safe-area-inset-bottom))'
      : 'calc(126px + env(safe-area-inset-bottom))'
    : undefined;

  return (
    <ErrorBoundary>
      <div className="h-[100dvh] relative overflow-hidden flex flex-col sn-text bg-transparent">
        <GlobalBackgroundLayer />
        <PWAUpdateBanner />

        {!isOnline && (
          <DocumentPortal>
            <div className="fixed top-3 left-1/2 -translate-x-1/2 z-[195] rounded-full sn-glass-strong px-3 py-1 text-[11px] font-medium sn-text-muted pointer-events-none">
              Offline — Local workspace active
            </div>
          </DocumentPortal>
        )}

        {/* Single Scroll Container — hidden behind full-screen Editor so Home/Library never bleed through while global wallpaper stays visible */}
        {!openFileId && (
          <div
            ref={mainScrollRef}
            data-testid="main-scroll-container"
            onScroll={handleMainScroll}
            className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain relative z-10"
          >
            <main style={{ paddingBottom: bottomPaddingCss }}>
              {openProjectId ? (
                <ErrorBoundary
                  variant="screen"
                  screenName="Project"
                  resetKey={openProjectId}
                  onReset={() => openProject(null)}
                >
                  <ProjectView />
                </ErrorBoundary>
              ) : activeTab === 'home' ? (
                <ErrorBoundary variant="screen" screenName="Home" resetKey={activeTab}>
                  <HomeView />
                </ErrorBoundary>
              ) : activeTab === 'library' ? (
                <ErrorBoundary variant="screen" screenName="Library" resetKey={activeTab}>
                  <LibraryView />
                </ErrorBoundary>
              ) : activeTab === 'search' ? (
                <ErrorBoundary variant="screen" screenName="Search" resetKey={activeTab}>
                  <SearchView />
                </ErrorBoundary>
              ) : null}
            </main>
          </div>
        )}

        {/* Floating Continue Mini Bar + Pill Nav + Separate Round "+" Button */}
        {!openFileId && !keyboardOpen && (
          <div
            data-testid="bottom-chrome"
            aria-hidden={overlayCount > 0}
            style={{ bottom: 'max(12px, env(safe-area-inset-bottom))' }}
            className={`fixed left-0 right-0 z-30 px-4 pointer-events-none flex flex-col items-center gap-2 transition-all duration-200 ${
              overlayCount > 0
                ? 'opacity-0 translate-y-3 invisible [&_*]:!pointer-events-none'
                : 'opacity-100 translate-y-0 visible'
            }`}
          >
            {/* Swipe-dismissible Continue where you left off mini bar */}
            {showMiniBar && lastFile && (
              <div
                data-testid="continue-mini-bar"
                style={{
                  transform: `translate3d(${miniSwipeOffset}px, 0, 0)`,
                  opacity: Math.max(0.35, 1 - Math.abs(miniSwipeOffset) / 140),
                }}
                onPointerDown={(e) => {
                  if ((e.target as HTMLElement).closest('button[data-dismiss]')) return;
                  miniSwipeRef.current = {
                    pointerId: e.pointerId,
                    startX: e.clientX,
                    moved: false,
                  };
                }}
                onPointerMove={(e) => {
                  const s = miniSwipeRef.current;
                  if (!s || s.pointerId !== e.pointerId) return;
                  const dx = e.clientX - s.startX;
                  if (Math.abs(dx) > 6) s.moved = true;
                  if (s.moved) setMiniSwipeOffset(dx);
                }}
                onPointerUp={(e) => {
                  const s = miniSwipeRef.current;
                  if (!s || s.pointerId !== e.pointerId) return;
                  const dx = e.clientX - s.startX;
                  miniSwipeRef.current = null;
                  if (Math.abs(dx) > 64) {
                    setMiniSwipeOffset(0);
                    void dismissMiniBar(lastFile.id);
                  } else {
                    setMiniSwipeOffset(0);
                    if (!s.moved) {
                      void openFile(lastFile.id);
                    }
                  }
                }}
                onPointerCancel={() => {
                  miniSwipeRef.current = null;
                  setMiniSwipeOffset(0);
                }}
                className="pointer-events-auto w-full max-w-md rounded-[20px] sn-glass-strong px-2.5 py-2 flex items-center gap-2.5 cursor-pointer select-none transition-transform duration-150 touch-pan-y"
              >
                <div className="w-10 h-10 rounded-[12px] overflow-hidden shrink-0 sn-glass flex items-center justify-center">
                  {miniThumbUrl ? (
                    <img src={miniThumbUrl} alt="" className="w-full h-full object-cover" />
                  ) : (
                    <BookOpen className="w-4 h-4 sn-text-muted" />
                  )}
                </div>
                <div
                  onClick={() => void openFile(lastFile.id)}
                  className="min-w-0 flex-1 text-left"
                >
                  <p className="text-[13px] font-bold sn-text truncate leading-tight">
                    {lastFile.title}
                  </p>
                  <p className="text-[11px] sn-text-muted truncate">
                    Continue where you left off{typeof lastFile.lastPageIndex === 'number' && lastFile.lastPageIndex > 0 ? ` · Page ${lastFile.lastPageIndex + 1}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label={`Continue ${lastFile.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void openFile(lastFile.id);
                  }}
                  className="w-8 h-8 rounded-full sn-glass-pill-active flex items-center justify-center shrink-0 active:scale-95 transition"
                >
                  <Play className="w-3.5 h-3.5 ml-0.5" fill="currentColor" />
                </button>
                <button
                  type="button"
                  data-dismiss="true"
                  aria-label="Dismiss continue bar"
                  onClick={(e) => {
                    e.stopPropagation();
                    void dismissMiniBar(lastFile.id);
                  }}
                  className="w-7 h-7 rounded-full flex items-center justify-center sn-text-subtle hover:sn-text shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Floating Glass Pill Nav + Search and Settings Buttons */}
            <div className="w-full max-w-md flex items-center justify-center gap-2.5">
              <nav
                aria-label="Primary navigation"
                data-compacted={navCompacted ? 'true' : 'false'}
                className={`pointer-events-auto flex-1 rounded-full sn-glass-strong grid grid-cols-2 p-1 transition-all duration-200 ${
                  navCompacted ? 'h-11' : 'h-14'
                }`}
              >
                {(
                  [
                    { id: 'home', label: 'Home', Icon: Home },
                    { id: 'library', label: 'Library', Icon: BookOpen },
                  ] as const
                ).map(({ id, label, Icon }) => {
                  const active = activeTab === id && !openProjectId;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setActiveTab(id)}
                      className={`h-full rounded-full flex items-center justify-center gap-1.5 transition active:scale-95 ${
                        active ? 'sn-glass-pill-active' : 'sn-text-muted hover:sn-text'
                      }`}
                    >
                      <Icon className={navCompacted ? 'w-4 h-4' : 'w-[18px] h-[18px]'} />
                      <span
                        className={`font-semibold tracking-tight ${
                          navCompacted ? 'text-[11px]' : 'text-[12px]'
                        }`}
                      >
                        {label}
                      </span>
                    </button>
                  );
                })}
              </nav>

              <button
                type="button"
                data-testid="floating-search-btn"
                aria-label="Search"
                onClick={() => setActiveTab('search')}
                className={`pointer-events-auto rounded-full sn-glass-strong sn-text flex items-center justify-center shrink-0 active:scale-95 transition-all duration-200 ${
                  navCompacted ? 'w-11 h-11' : 'w-14 h-14'
                } ${activeTab === 'search' ? 'sn-glass-pill-active' : ''}`}
              >
                <Search className={navCompacted ? 'w-5 h-5' : 'w-6 h-6'} />
              </button>

              <button
                type="button"
                data-testid="floating-settings-btn"
                aria-label="Settings"
                onClick={() => setSettingsModal(true)}
                className={`pointer-events-auto rounded-full sn-glass-strong sn-text flex items-center justify-center shrink-0 active:scale-95 transition-all duration-200 ${
                  navCompacted ? 'w-11 h-11' : 'w-14 h-14'
                }`}
              >
                <Settings className={navCompacted ? 'w-5 h-5' : 'w-6 h-6'} />
              </button>
            </div>
          </div>
        )}

        {/* Full-Screen Unified Notebook & PDF Editor */}
        {openFileId && (
          <ErrorBoundary
            variant="screen"
            screenName="Editor"
            resetKey={openFileId}
            onReset={() => void closeEditor()}
          >
            <NotebookEditor />
          </ErrorBoundary>
        )}

        {/* Sheets & Modals — each wrapped in its own ErrorBoundary */}
        <ErrorBoundary
          variant="screen"
          screenName="Create Sheet"
          resetKey={showGlobalAddSheet}
          onReset={() => setGlobalAddSheet(false)}
        >
          <GlobalAddSheet />
        </ErrorBoundary>
        <ErrorBoundary
          variant="screen"
          screenName="Project Sheet"
          resetKey={showNewProjectSheet}
          onReset={closeProjectSheet}
        >
          <NewProjectSheet />
        </ErrorBoundary>
        <ErrorBoundary
          variant="screen"
          screenName="Notebook Sheet"
          resetKey={showNewNotebookSheet}
          onReset={closeNotebookSheet}
        >
          <NewNotebookSheet />
        </ErrorBoundary>
        <ErrorBoundary
          variant="screen"
          screenName="Scanner"
          resetKey={showScanModal}
          onReset={closeScanModal}
        >
          <ScanModal />
        </ErrorBoundary>
        <ErrorBoundary
          variant="screen"
          screenName="Settings"
          resetKey={showSettingsModal}
          onReset={() => setSettingsModal(false)}
        >
          <SettingsModal />
        </ErrorBoundary>
        <ErrorBoundary
          variant="screen"
          screenName="Customise Home"
          resetKey={showCustomiseSheet}
          onReset={closeCustomiseSheet}
        >
          <HomeCustomiseSheet />
        </ErrorBoundary>
        <ErrorBoundary variant="screen" screenName="Item Actions">
          <GlobalItemOverlays />
        </ErrorBoundary>

        {/* Top-Level Portal for Progress Pill & Interactive Undo Toast */}
        <DocumentPortal>
          {pdfImportProgress && (
            <div
              data-testid="pdf-indexing-pill"
              className="fixed top-[68px] left-1/2 -translate-x-1/2 z-[200] rounded-full sn-glass-strong px-4 py-2 flex items-center gap-2.5 shadow-2xl pointer-events-none max-w-[90vw]"
            >
              <div className="w-4 h-4 rounded-full border-2 border-black/15 dark:border-white/25 border-t-amber-600 dark:border-t-amber-400 animate-spin shrink-0" />
              <span className="text-[12px] font-semibold sn-text truncate max-w-[160px]">
                {pdfImportProgress.fileName}
              </span>
              <span className="text-[11px] sn-text-muted tabular-nums shrink-0">
                Indexing {pdfImportProgress.currentPage}/{pdfImportProgress.totalPages}
              </span>
            </div>
          )}

          {toastState && (
            <div
              role="status"
              data-testid="app-toast"
              className="fixed top-14 left-1/2 -translate-x-1/2 z-[210] rounded-full sn-glass-strong px-4 py-2 text-[13px] font-semibold sn-text shadow-2xl flex items-center gap-3 max-w-[92vw] pointer-events-auto"
            >
              <span className="truncate">{toastState.message}</span>
              {toastState.actionLabel && toastState.onAction && (
                <button
                  type="button"
                  data-testid="toast-action-btn"
                  onClick={() => {
                    const act = toastState.onAction;
                    dismissToast();
                    act?.();
                  }}
                  className="shrink-0 h-7 px-3 rounded-full sn-glass-pill-active text-[12px] font-bold inline-flex items-center gap-1 active:scale-95 transition"
                >
                  <RotateCcw className="w-3 h-3" />
                  {toastState.actionLabel}
                </button>
              )}
            </div>
          )}
        </DocumentPortal>
      </div>
    </ErrorBoundary>
  );
}
