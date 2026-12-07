import { create } from 'zustand';
import { PAGE_SIZES, triggerHaptic } from '../lib/constants';
import { convertDocumentFileToPdf } from '../lib/docConvert';
import { validateProjectName } from '../lib/projectValidation';
import {
  createHomeWidget,
  deleteHomeWidget,
  reorderHomeWidgets,
  resizeHomeWidget,
  updateHomeWidget,
} from '../lib/widgets';
import { normalizeAppSettings, normalizeWallpaperConfig } from '../lib/themeWallpaper';
import {
  extractPdfPageText,
  loadPdfProxy,
  renderPdfCoverThumbnail,
} from '../components/editor/pdfEngine';
import {
  createThumbnailBlob,
  db,
  DEFAULT_SETTINGS,
  deleteBlobs,
  readOriginalImageFile,
  recoverWALEntries,
  requestPersistentStorage,
  saveBlob,
  saveInstantAppearanceCache,
} from '../db/database';
import { ensureDatabaseSeeded } from '../db/seed';
import type {
  AppSettings,
  ContentFilterKind,
  HomeWidget,
  NavTab,
  PageSizeId,
  PaperColorId,
  PaperTemplateId,
  Project,
  ProjectColorId,
  ProjectIconId,
  ProjectTopic,
  StudyFile,
  StudyPage,
  ThemeMode,
  WallpaperConfig,
  WidgetKind,
  WidgetSize,
} from '../types/models';

import { DELETE_UNDO_TIMEOUT_MS } from '../lib/gestures';

const RECENT_PROJECTS_KEY = 'sn2_recent_projects';

// Module-level overlay closer stack so Zustand state only exposes numeric overlayCount
const overlayClosers: { id: string; onClose: () => void }[] = [];

export interface ToastState {
  id: string;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}

export interface ItemActionTarget {
  kind: 'project' | 'file';
  id: string;
}

export interface ConfirmDeleteTarget {
  kind: 'project' | 'file';
  id: string;
  name: string;
}

export interface RenameTarget {
  kind: 'project' | 'file';
  id: string;
  initialName: string;
}

interface PendingDeleteSnapshot {
  kind: 'project' | 'file';
  id: string;
  name: string;
  projects: Project[];
  topics: ProjectTopic[];
  files: StudyFile[];
  pages: StudyPage[];
  recentProjectIds: string[];
  candidateBlobIds: string[];
  timerId: number;
}

let pendingDeleteSnapshot: PendingDeleteSnapshot | null = null;
let activeToastTimerId: number | null = null;

async function cleanupOrphanedCandidateBlobs(candidateBlobIds: string[]): Promise<void> {
  if (candidateBlobIds.length === 0) return;
  const [remFiles, remPages] = await Promise.all([db.files.toArray(), db.pages.toArray()]);
  const inUse = new Set<string>();
  for (const rf of remFiles) {
    if (rf.pdfBlobId) inUse.add(rf.pdfBlobId);
    if (rf.originalBlobId) inUse.add(rf.originalBlobId);
    if (rf.thumbBlobId) inUse.add(rf.thumbBlobId);
    for (const om of rf.originalFileMeta ?? []) inUse.add(om.blobId);
  }
  for (const rp of remPages) {
    if (rp.pdfBlobId) inUse.add(rp.pdfBlobId);
    if (rp.bgImageBlobId) inUse.add(rp.bgImageBlobId);
    for (const el of rp.elements) {
      if (el.type === 'image') inUse.add(el.blobId);
    }
  }
  const wpBlob = (await db.settings.get('app'))?.wallpaper?.blobId;
  if (wpBlob) inUse.add(wpBlob);
  const orphaned = candidateBlobIds.filter((bid) => !inUse.has(bid));
  await deleteBlobs(orphaned);
}

async function cloneStoredBlob(blobId: string | undefined, cache: Map<string, string>): Promise<string | undefined> {
  if (!blobId) return undefined;
  const existing = cache.get(blobId);
  if (existing) return existing;
  const row = await db.blobs.get(blobId);
  if (!row) return undefined;
  const nextId = `blob-cp-${crypto.randomUUID().slice(0, 8)}`;
  await saveBlob(nextId, row.data);
  cache.set(blobId, nextId);
  return nextId;
}

function buildUniqueCopyName(baseName: string, existingNames: string[], maxLen = 40): string {
  const cleanBase = baseName.trim() || 'Untitled';
  const taken = new Set(existingNames.map((n) => n.trim().toLowerCase()));
  for (let i = 1; i <= 50; i++) {
    const suffix = i === 1 ? ' Copy' : ` Copy ${i}`;
    const trimmedBase = cleanBase.slice(0, Math.max(1, maxLen - suffix.length)).trim();
    const candidate = `${trimmedBase}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${cleanBase.slice(0, Math.max(1, maxLen - 6))} Copy`;
}

function loadRecentProjectIds(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_PROJECTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveRecentProjectIds(ids: string[]) {
  try {
    localStorage.setItem(RECENT_PROJECTS_KEY, JSON.stringify(ids.slice(0, 8)));
  } catch {
    // ignore
  }
}

export interface PdfImportProgressState {
  fileName: string;
  currentPage: number;
  totalPages: number;
}

export type EditorClipboardItem =
  | { kind: 'text'; text: string }
  | { kind: 'image'; blob: Blob; width: number; height: number };

interface AppStoreState {
  ready: boolean;
  activeTab: NavTab;
  contentFilter: ContentFilterKind;
  openProjectId: string | null;
  openFileId: string | null;
  initialPageIndex: number;
  blurDegraded: boolean;
  overlayCount: number;

  projects: Project[];
  topics: ProjectTopic[];
  files: StudyFile[];
  settings: AppSettings;
  recentProjectIds: string[];
  clipboardItem: EditorClipboardItem | null;

  showGlobalAddSheet: boolean;
  showNewProjectSheet: boolean;
  editingProjectId: string | null;
  showNewNotebookSheet: boolean;
  newNotebookDefaultProjectId: string | null;
  showScanModal: boolean;
  scanDefaultProjectId: string | null;
  showSettingsModal: boolean;
  showCustomiseSheet: boolean;
  showWallpaperSheet: boolean;
  pdfImportProgress: PdfImportProgressState | null;
  toastMessage: string | null;
  toastState: ToastState | null;

  itemMenuTarget: ItemActionTarget | null;
  confirmDeleteTarget: ConfirmDeleteTarget | null;
  renameTarget: RenameTarget | null;
  moveTargetFileId: string | null;

  init: () => Promise<void>;
  refreshAll: () => Promise<void>;
  registerOverlay: (id: string, onClose: () => void) => () => void;
  closeTopOverlay: () => boolean;
  setActiveTab: (tab: NavTab) => void;
  setContentFilter: (filter: ContentFilterKind) => void;
  setBlurDegraded: (degraded: boolean) => void;
  openProject: (projectId: string | null) => void;
  openFile: (fileId: string, pageIndex?: number) => Promise<void>;
  closeEditor: () => Promise<void>;
  setClipboardItem: (item: EditorClipboardItem | null) => void;
  pasteItemToTargetPage: (
    targetFileId: string,
    targetPageIdOrNew: string,
    item: EditorClipboardItem
  ) => Promise<{ fileId: string; pageId: string; pageIndex: number }>;

  setGlobalAddSheet: (open: boolean) => void;
  openCreateProjectSheet: (editId?: string | null) => void;
  closeProjectSheet: () => void;
  openCreateNotebookSheet: (defaultProjectId?: string | null) => void;
  closeNotebookSheet: () => void;
  openScanModal: (defaultProjectId?: string | null) => void;
  closeScanModal: () => void;
  setSettingsModal: (open: boolean) => void;
  openCustomiseSheet: () => void;
  closeCustomiseSheet: () => void;
  openWallpaperSheet: () => void;
  closeWallpaperSheet: () => void;
  showToast: (
    msg: string,
    opts?: { actionLabel?: string; onAction?: () => void; durationMs?: number }
  ) => void;
  dismissToast: () => void;

  openItemMenu: (target: ItemActionTarget | null) => void;
  openConfirmDelete: (target: ConfirmDeleteTarget | null) => void;
  openRenameDialog: (target: RenameTarget | null) => void;
  openMoveFileSheet: (fileId: string | null) => void;

  createProject: (input: {
    name: string;
    color: ProjectColorId;
    icon: ProjectIconId;
  }) => Promise<Project>;
  updateProject: (
    id: string,
    patch: { name: string; color: ProjectColorId; icon: ProjectIconId }
  ) => Promise<void>;
  renameProject: (id: string, newName: string) => Promise<void>;
  duplicateProject: (id: string) => Promise<Project | null>;
  toggleArchiveProject: (id: string) => Promise<void>;
  toggleProjectFavorite: (id: string) => Promise<void>;
  deleteProject: (id: string) => Promise<void>;
  deleteProjectWithUndo: (id: string) => Promise<void>;
  undoPendingDelete: () => Promise<void>;
  commitPendingDelete: () => Promise<void>;

  addTopic: (projectId: string, name: string) => Promise<ProjectTopic | null>;
  deleteTopic: (topicId: string) => Promise<void>;

  createNotebook: (input: {
    title: string;
    projectId: string | null;
    topicId?: string | null;
    template: PaperTemplateId;
    paperColor: PaperColorId;
    sizeId: PageSizeId;
    openAfterCreate?: boolean;
  }) => Promise<StudyFile>;

  importDocumentFiles: (files: FileList | File[], projectId: string | null, topicId?: string | null) => Promise<void>;
  importPhotoFiles: (files: FileList | File[], projectId: string | null, topicId?: string | null) => Promise<void>;
  saveScanAsFile: (
    pdfBlob: Blob,
    title: string,
    projectId: string | null,
    ocrTexts: string[],
    topicId?: string | null
  ) => Promise<StudyFile>;
  saveScanPagesToNotebook: (
    scanPages: { blob: Blob; width: number; height: number }[],
    title: string,
    projectId: string | null,
    topicId?: string | null
  ) => Promise<StudyFile>;

  renameFile: (fileId: string, newTitle: string) => Promise<void>;
  duplicateFile: (fileId: string) => Promise<StudyFile | null>;
  moveFile: (fileId: string, targetProjectId: string | null, targetTopicId?: string | null) => Promise<void>;
  toggleArchiveFile: (fileId: string) => Promise<void>;
  deleteFile: (fileId: string) => Promise<void>;
  deleteFileWithUndo: (fileId: string) => Promise<void>;

  setThemeMode: (mode: ThemeMode) => Promise<void>;
  updateWallpaper: (patch: Partial<WallpaperConfig>) => Promise<void>;
  setWallpaperPhoto: (file: File) => Promise<void>;
  addWidget: (kind: WidgetKind, overrides?: Partial<HomeWidget>) => Promise<HomeWidget>;
  updateWidget: (id: string, patch: Partial<HomeWidget>) => Promise<void>;
  resizeWidget: (id: string, size: WidgetSize) => Promise<void>;
  reorderWidgets: (fromIndex: number, toIndex: number) => Promise<void>;
  deleteWidget: (id: string) => Promise<void>;
  dismissMiniBar: (fileId: string | null) => Promise<void>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  resetWorkspace: () => Promise<void>;
}

export const useAppStore = create<AppStoreState>((set, get) => ({
  ready: false,
  activeTab: 'home',
  contentFilter: 'all',
  openProjectId: null,
  openFileId: null,
  initialPageIndex: 0,
  blurDegraded: false,
  overlayCount: 0,

  projects: [],
  topics: [],
  files: [],
  settings: DEFAULT_SETTINGS,
  recentProjectIds: loadRecentProjectIds(),
  clipboardItem: null,

  showGlobalAddSheet: false,
  showNewProjectSheet: false,
  editingProjectId: null,
  showNewNotebookSheet: false,
  newNotebookDefaultProjectId: null,
  showScanModal: false,
  scanDefaultProjectId: null,
  showSettingsModal: false,
  showCustomiseSheet: false,
  showWallpaperSheet: false,
  pdfImportProgress: null,
  toastMessage: null,
  toastState: null,

  itemMenuTarget: null,
  confirmDeleteTarget: null,
  renameTarget: null,
  moveTargetFileId: null,

  init: async () => {
    try {
      await recoverWALEntries();
      await ensureDatabaseSeeded();
      void requestPersistentStorage();
      await get().refreshAll();
    } catch (err) {
      console.error('StudyNest Pro init warning:', err);
    } finally {
      set({ ready: true, activeTab: 'home', openProjectId: null, openFileId: null });
    }
  },

  refreshAll: async () => {
    const [projects, topics, files, settingsRow] = await Promise.all([
      db.projects.orderBy('order').toArray(),
      db.topics.orderBy('order').toArray(),
      db.files.orderBy('updatedAt').reverse().toArray(),
      db.settings.get('app'),
    ]);
    const mergedSettings = normalizeAppSettings(settingsRow, DEFAULT_SETTINGS);
    const latestColor = files.find((f) => !f.archived && f.dominantColorHex)?.dominantColorHex;
    saveInstantAppearanceCache(mergedSettings, latestColor);
    set({
      projects,
      topics,
      files,
      settings: mergedSettings,
    });
  },

  registerOverlay: (id, onClose) => {
    const idx = overlayClosers.findIndex((item) => item.id === id);
    if (idx >= 0) {
      overlayClosers[idx] = { id, onClose };
    } else {
      overlayClosers.push({ id, onClose });
    }
    set({ overlayCount: overlayClosers.length });

    return () => {
      const remIdx = overlayClosers.findIndex((item) => item.id === id);
      if (remIdx >= 0) {
        overlayClosers.splice(remIdx, 1);
      }
      set({ overlayCount: overlayClosers.length });
    };
  },

  closeTopOverlay: () => {
    const top = overlayClosers[overlayClosers.length - 1];
    if (!top) return false;
    top.onClose();
    return true;
  },

  setActiveTab: (tab) => {
    triggerHaptic(6);
    set({ activeTab: tab, openProjectId: null, openFileId: null });
  },

  setContentFilter: (filter) => {
    set({ contentFilter: filter });
  },

  setBlurDegraded: (degraded) => {
    if (get().blurDegraded !== degraded) {
      set({ blurDegraded: degraded });
    }
  },

  openProject: (projectId) => {
    triggerHaptic(8);
    if (projectId) {
      const nextRecent = [projectId, ...get().recentProjectIds.filter((id) => id !== projectId)].slice(0, 8);
      saveRecentProjectIds(nextRecent);
      set({ openProjectId: projectId, recentProjectIds: nextRecent });
    } else {
      set({ openProjectId: null });
    }
  },

  openFile: async (fileId, pageIndex) => {
    triggerHaptic(8);
    const now = Date.now();
    const file = get().files.find((f) => f.id === fileId) ?? (await db.files.get(fileId));
    let resolvedPageIndex = 0;
    if (file) {
      const maxIdx = Math.max(0, (file.pageIds?.length ?? 1) - 1);
      const rawIdx = typeof pageIndex === 'number' ? pageIndex : (file.lastPageIndex ?? 0);
      resolvedPageIndex = Math.max(0, Math.min(maxIdx, Math.floor(rawIdx)));
      await db.files.update(fileId, { lastOpenedAt: now });
      if (file.projectId) {
        const nextRecent = [
          file.projectId,
          ...get().recentProjectIds.filter((id) => id !== file.projectId),
        ].slice(0, 8);
        saveRecentProjectIds(nextRecent);
        set({ recentProjectIds: nextRecent });
      }
      if (get().settings.miniBarDismissedFileId === fileId) {
        await get().updateSettings({ miniBarDismissedFileId: null });
      }
    } else if (typeof pageIndex === 'number') {
      resolvedPageIndex = Math.max(0, Math.floor(pageIndex));
    }
    set({ openFileId: fileId, initialPageIndex: resolvedPageIndex });
    await get().refreshAll();
  },

  closeEditor: async () => {
    set({ openFileId: null, initialPageIndex: 0 });
    await get().refreshAll();
  },

  setClipboardItem: (item) => {
    set({ clipboardItem: item });
  },

  pasteItemToTargetPage: async (targetFileId, targetPageIdOrNew, item) => {
    const targetFile = await db.files.get(targetFileId);
    if (!targetFile) throw new Error('Target notebook not found');

    const now = Date.now();
    const existingPages = await db.pages.where('fileId').equals(targetFileId).toArray();
    existingPages.sort((a, b) => a.order - b.order);

    let targetPage: StudyPage;
    let isNewPage = false;
    if (targetPageIdOrNew === 'new' || existingPages.length === 0) {
      const refPage = existingPages[existingPages.length - 1];
      targetPage = {
        id: `pg-${crypto.randomUUID().slice(0, 8)}`,
        fileId: targetFileId,
        order: existingPages.length,
        width: refPage?.width ?? 816,
        height: refPage?.height ?? 1056,
        template: refPage?.template ?? targetFile.template,
        paperColor: refPage?.paperColor ?? targetFile.paperColor,
        sizeId: refPage?.sizeId ?? targetFile.sizeId,
        elements: [],
        pdfAnnotations: [],
        updatedAt: now,
      };
      isNewPage = true;
    } else {
      const found = existingPages.find((p) => p.id === targetPageIdOrNew);
      if (!found) throw new Error('Target page not found');
      targetPage = found;
    }

    const nextZ = targetPage.elements.reduce((m, el) => Math.max(m, el.zIndex), 0) + 1;
    const offsetBump = (targetPage.elements.length % 5) * 18;
    const isDarkPaper = targetPage.paperColor === 'dark' && !targetPage.pdfBlobId;

    if (item.kind === 'text') {
      const boxW = Math.min(440, Math.max(220, targetPage.width - 96));
      const estLines = Math.max(2, Math.ceil(item.text.length / 42));
      const boxH = Math.min(340, Math.max(68, estLines * 24 + 24));
      const newText = {
        id: `txt-${crypto.randomUUID().slice(0, 8)}`,
        type: 'text' as const,
        x: Math.round(Math.max(28, (targetPage.width - boxW) / 2 + offsetBump)),
        y: Math.round(Math.max(48, 84 + offsetBump * 1.5)),
        w: boxW,
        h: boxH,
        rotation: 0,
        text: item.text,
        fontChip: 'sans' as const,
        fontSize: 16,
        bold: false,
        italic: false,
        underline: false,
        align: 'left' as const,
        color: isDarkPaper ? '#F5F5F7' : '#111827',
        bgColor: isDarkPaper ? '#27272A' : '#FEF9C3',
        preset: 'body' as const,
        zIndex: nextZ,
        locked: true,
      };
      targetPage = {
        ...targetPage,
        elements: [...targetPage.elements, newText],
        updatedAt: now,
      };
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
      const newImg = {
        id: `el-img-${crypto.randomUUID().slice(0, 8)}`,
        type: 'image' as const,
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
      targetPage = {
        ...targetPage,
        elements: [...targetPage.elements, newImg],
        updatedAt: now,
      };
    }

    await db.pages.put(targetPage);
    const updatedPageIds = isNewPage
      ? [...existingPages.map((p) => p.id), targetPage.id]
      : targetFile.pageIds;
    await db.files.update(targetFileId, {
      pageIds: updatedPageIds,
      updatedAt: now,
    });
    await get().refreshAll();

    const pageIndex = updatedPageIds.indexOf(targetPage.id);
    return {
      fileId: targetFileId,
      pageId: targetPage.id,
      pageIndex: pageIndex >= 0 ? pageIndex : 0,
    };
  },

  setGlobalAddSheet: (open) => {
    if (open) triggerHaptic(8);
    set({ showGlobalAddSheet: open });
  },

  openCreateProjectSheet: (editId = null) => {
    triggerHaptic(8);
    set({
      showGlobalAddSheet: false,
      showNewProjectSheet: true,
      editingProjectId: editId,
    });
  },

  closeProjectSheet: () => set({ showNewProjectSheet: false, editingProjectId: null }),

  openCreateNotebookSheet: (defaultProjectId = null) => {
    triggerHaptic(8);
    set({
      showGlobalAddSheet: false,
      showNewNotebookSheet: true,
      newNotebookDefaultProjectId: defaultProjectId,
    });
  },

  closeNotebookSheet: () => set({ showNewNotebookSheet: false, newNotebookDefaultProjectId: null }),

  openScanModal: (defaultProjectId = null) => {
    triggerHaptic(8);
    set({
      showGlobalAddSheet: false,
      showScanModal: true,
      scanDefaultProjectId: defaultProjectId,
    });
  },

  closeScanModal: () => set({ showScanModal: false, scanDefaultProjectId: null }),

  setSettingsModal: (open) => set({ showSettingsModal: open }),

  openCustomiseSheet: () => {
    triggerHaptic(8);
    set({ showCustomiseSheet: true, showWallpaperSheet: false });
  },

  closeCustomiseSheet: () => set({ showCustomiseSheet: false }),

  openWallpaperSheet: () => {
    triggerHaptic(8);
    set({ showWallpaperSheet: true, showCustomiseSheet: false });
  },

  closeWallpaperSheet: () => set({ showWallpaperSheet: false }),

  showToast: (msg, opts) => {
    if (activeToastTimerId !== null) {
      window.clearTimeout(activeToastTimerId);
      activeToastTimerId = null;
    }
    const toastId = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const nextToast: ToastState = {
      id: toastId,
      message: msg,
      actionLabel: opts?.actionLabel,
      onAction: opts?.onAction,
    };
    set({ toastMessage: msg, toastState: nextToast });
    const ms = opts?.durationMs ?? 2600;
    activeToastTimerId = window.setTimeout(() => {
      activeToastTimerId = null;
      if (get().toastState?.id === toastId) {
        set({ toastMessage: null, toastState: null });
      }
    }, ms);
  },

  dismissToast: () => {
    if (activeToastTimerId !== null) {
      window.clearTimeout(activeToastTimerId);
      activeToastTimerId = null;
    }
    set({ toastMessage: null, toastState: null });
  },

  openItemMenu: (target) => {
    if (target) triggerHaptic(10);
    set({ itemMenuTarget: target });
  },

  openConfirmDelete: (target) => {
    if (target) triggerHaptic(10);
    set({ confirmDeleteTarget: target });
  },

  openRenameDialog: (target) => {
    set({ renameTarget: target });
  },

  openMoveFileSheet: (fileId) => {
    set({ moveTargetFileId: fileId });
  },

  createProject: async (input) => {
    const check = validateProjectName(input.name, get().projects);
    if (!check.valid) throw new Error(check.error);
    const now = Date.now();
    const project: Project = {
      id: `proj-${crypto.randomUUID().slice(0, 8)}`,
      name: check.trimmed,
      color: input.color,
      icon: input.icon,
      archived: false,
      isFavorite: false,
      order: get().projects.length,
      createdAt: now,
      updatedAt: now,
    };
    await db.projects.put(project);
    await get().refreshAll();
    get().showToast(`Created "${project.name}"`);
    return project;
  },

  updateProject: async (id, patch) => {
    const check = validateProjectName(patch.name, get().projects, id);
    if (!check.valid) throw new Error(check.error);
    await db.projects.update(id, {
      name: check.trimmed,
      color: patch.color,
      icon: patch.icon,
      updatedAt: Date.now(),
    });
    await get().refreshAll();
    get().showToast('Project updated');
  },

  renameProject: async (id, newName) => {
    const proj = get().projects.find((p) => p.id === id) ?? (await db.projects.get(id));
    if (!proj) return;
    const check = validateProjectName(newName, get().projects, id);
    if (!check.valid) {
      get().showToast(check.error || 'Invalid project name');
      return;
    }
    await db.projects.update(id, { name: check.trimmed, updatedAt: Date.now() });
    await get().refreshAll();
    get().showToast('Renamed');
  },

  duplicateProject: async (id) => {
    const orig = await db.projects.get(id);
    if (!orig) return null;
    const now = Date.now();
    const allProjs = await db.projects.toArray();
    const copyName = buildUniqueCopyName(
      orig.name,
      allProjs.map((p) => p.name),
      40
    );
    const newProjId = `proj-${crypto.randomUUID().slice(0, 8)}`;
    const newProject: Project = {
      ...orig,
      id: newProjId,
      name: copyName,
      isFavorite: false,
      order: allProjs.length,
      createdAt: now,
      updatedAt: now,
    };

    const origTopics = await db.topics.where('projectId').equals(id).toArray();
    const topicMap = new Map<string, string>();
    const newTopics: ProjectTopic[] = origTopics.map((t) => {
      const tid = `topic-${crypto.randomUUID().slice(0, 8)}`;
      topicMap.set(t.id, tid);
      return { ...t, id: tid, projectId: newProjId, createdAt: now };
    });

    const origFiles = await db.files.where('projectId').equals(id).toArray();
    const blobCache = new Map<string, string>();
    const newFiles: StudyFile[] = [];
    const newPages: StudyPage[] = [];

    for (const f of origFiles) {
      const newFileId = `file-${crypto.randomUUID().slice(0, 8)}`;
      const clonedPdfBlobId = await cloneStoredBlob(f.pdfBlobId, blobCache);
      const clonedOriginalBlobId = await cloneStoredBlob(f.originalBlobId, blobCache);
      const clonedThumbBlobId = await cloneStoredBlob(f.thumbBlobId, blobCache);
      const clonedOriginalMeta = f.originalFileMeta
        ? await Promise.all(
            f.originalFileMeta.map(async (om) => ({
              ...om,
              blobId: (await cloneStoredBlob(om.blobId, blobCache)) ?? om.blobId,
            }))
          )
        : undefined;

      const origPages = await db.pages.where('fileId').equals(f.id).toArray();
      origPages.sort((a, b) => a.order - b.order);
      const pageIdMap = new Map<string, string>();
      const clonedFilePageIds: string[] = [];

      for (const pg of origPages) {
        const newPgId = `pg-${crypto.randomUUID().slice(0, 8)}`;
        pageIdMap.set(pg.id, newPgId);
        clonedFilePageIds.push(newPgId);
        const clonedPgPdfBlobId = await cloneStoredBlob(pg.pdfBlobId, blobCache);
        const clonedPgBgBlobId = await cloneStoredBlob(pg.bgImageBlobId, blobCache);
        const clonedEls = await Promise.all(
          pg.elements.map(async (el) => {
            if (el.type === 'image') {
              const nextImgBlobId = (await cloneStoredBlob(el.blobId, blobCache)) ?? el.blobId;
              return { ...el, id: `${el.id}-cp`, blobId: nextImgBlobId };
            }
            return { ...el, id: `${el.id}-cp` };
          })
        );
        newPages.push({
          ...pg,
          id: newPgId,
          fileId: newFileId,
          pdfBlobId: clonedPgPdfBlobId,
          bgImageBlobId: clonedPgBgBlobId,
          elements: clonedEls,
          updatedAt: now,
        });
      }

      newFiles.push({
        ...f,
        id: newFileId,
        projectId: newProjId,
        topicId: f.topicId ? topicMap.get(f.topicId) ?? null : null,
        pageIds: clonedFilePageIds,
        activePageId: f.activePageId ? pageIdMap.get(f.activePageId) ?? clonedFilePageIds[0] : clonedFilePageIds[0],
        pdfBlobId: clonedPdfBlobId,
        originalBlobId: clonedOriginalBlobId,
        thumbBlobId: clonedThumbBlobId,
        originalFileMeta: clonedOriginalMeta,
        createdAt: now,
        updatedAt: now,
      });
    }

    await db.transaction('rw', [db.projects, db.topics, db.files, db.pages], async () => {
      await db.projects.put(newProject);
      if (newTopics.length) await db.topics.bulkPut(newTopics);
      if (newFiles.length) await db.files.bulkPut(newFiles);
      if (newPages.length) await db.pages.bulkPut(newPages);
    });
    await get().refreshAll();
    get().showToast(`Duplicated "${copyName}"`);
    return newProject;
  },

  toggleArchiveProject: async (id) => {
    const proj = await db.projects.get(id);
    if (!proj) return;
    const nextArchived = !proj.archived;
    await db.projects.update(id, { archived: nextArchived, updatedAt: Date.now() });
    if (nextArchived && get().openProjectId === id) {
      set({ openProjectId: null });
    }
    await get().refreshAll();
    get().showToast(nextArchived ? `Archived "${proj.name}"` : `Restored "${proj.name}"`);
  },

  toggleProjectFavorite: async (id) => {
    const project = await db.projects.get(id);
    if (!project) return;
    await db.projects.update(id, {
      isFavorite: !project.isFavorite,
      updatedAt: Date.now(),
    });
    await get().refreshAll();
  },

  commitPendingDelete: async () => {
    const snap = pendingDeleteSnapshot;
    if (!snap) return;
    window.clearTimeout(snap.timerId);
    pendingDeleteSnapshot = null;
    await cleanupOrphanedCandidateBlobs(snap.candidateBlobIds);
  },

  undoPendingDelete: async () => {
    const snap = pendingDeleteSnapshot;
    if (!snap) return;
    window.clearTimeout(snap.timerId);
    pendingDeleteSnapshot = null;
    await db.transaction('rw', [db.projects, db.topics, db.files, db.pages], async () => {
      if (snap.projects.length) await db.projects.bulkPut(snap.projects);
      if (snap.topics.length) await db.topics.bulkPut(snap.topics);
      if (snap.files.length) await db.files.bulkPut(snap.files);
      if (snap.pages.length) await db.pages.bulkPut(snap.pages);
    });
    saveRecentProjectIds(snap.recentProjectIds);
    set({ recentProjectIds: snap.recentProjectIds });
    await get().refreshAll();
    get().showToast(`Restored "${snap.name}"`);
  },

  deleteProjectWithUndo: async (id) => {
    await get().commitPendingDelete();
    const proj = await db.projects.get(id);
    if (!proj) return;
    const projTopics = await db.topics.where('projectId').equals(id).toArray();
    const projFiles = await db.files.where('projectId').equals(id).toArray();
    const projPages: StudyPage[] = [];
    const candidateBlobIds = new Set<string>();

    for (const f of projFiles) {
      if (f.pdfBlobId) candidateBlobIds.add(f.pdfBlobId);
      if (f.originalBlobId) candidateBlobIds.add(f.originalBlobId);
      if (f.thumbBlobId) candidateBlobIds.add(f.thumbBlobId);
      for (const om of f.originalFileMeta ?? []) candidateBlobIds.add(om.blobId);
      const pgs = await db.pages.where('fileId').equals(f.id).toArray();
      for (const pg of pgs) {
        projPages.push(pg);
        if (pg.pdfBlobId) candidateBlobIds.add(pg.pdfBlobId);
        if (pg.bgImageBlobId) candidateBlobIds.add(pg.bgImageBlobId);
        for (const el of pg.elements) {
          if (el.type === 'image') candidateBlobIds.add(el.blobId);
        }
      }
    }

    const prevRecent = [...get().recentProjectIds];

    await db.transaction('rw', [db.projects, db.topics, db.files, db.pages], async () => {
      for (const f of projFiles) {
        await db.pages.where('fileId').equals(f.id).delete();
      }
      await db.files.where('projectId').equals(id).delete();
      await db.topics.where('projectId').equals(id).delete();
      await db.projects.delete(id);
    });

    const deletedFileIds = new Set(projFiles.map((f) => f.id));
    const nextRecent = prevRecent.filter((pid) => pid !== id);
    saveRecentProjectIds(nextRecent);
    set({
      openProjectId: get().openProjectId === id ? null : get().openProjectId,
      openFileId: get().openFileId && deletedFileIds.has(get().openFileId!) ? null : get().openFileId,
      recentProjectIds: nextRecent,
    });
    await get().refreshAll();

    const timerId = window.setTimeout(() => {
      void get().commitPendingDelete();
    }, DELETE_UNDO_TIMEOUT_MS);

    pendingDeleteSnapshot = {
      kind: 'project',
      id,
      name: proj.name,
      projects: [proj],
      topics: projTopics,
      files: projFiles,
      pages: projPages,
      recentProjectIds: prevRecent,
      candidateBlobIds: Array.from(candidateBlobIds),
      timerId,
    };

    get().showToast(`Deleted "${proj.name}"`, {
      actionLabel: 'Undo',
      onAction: () => void get().undoPendingDelete(),
      durationMs: DELETE_UNDO_TIMEOUT_MS,
    });
  },

  deleteProject: async (id) => {
    await get().deleteProjectWithUndo(id);
  },

  addTopic: async (projectId, name) => {
    const trimmed = name.trim();
    if (!trimmed) return null;
    const existing = get().topics.filter((t) => t.projectId === projectId);
    if (existing.some((t) => t.name.toLowerCase() === trimmed.toLowerCase())) {
      get().showToast('Topic already exists');
      return null;
    }
    const topic: ProjectTopic = {
      id: `topic-${crypto.randomUUID().slice(0, 8)}`,
      projectId,
      name: trimmed,
      order: existing.length,
      createdAt: Date.now(),
    };
    await db.topics.put(topic);
    await get().refreshAll();
    return topic;
  },

  deleteTopic: async (topicId) => {
    await db.files.where('topicId').equals(topicId).modify({ topicId: null });
    await db.topics.delete(topicId);
    await get().refreshAll();
  },

  createNotebook: async (input) => {
    const now = Date.now();
    const size = PAGE_SIZES[input.sizeId] ?? PAGE_SIZES.letter;
    const fileId = `file-${crypto.randomUUID().slice(0, 8)}`;
    const pageId = `pg-${crypto.randomUUID().slice(0, 8)}`;
    const page: StudyPage = {
      id: pageId,
      fileId,
      order: 0,
      width: size.width,
      height: size.height,
      template: input.template,
      paperColor: input.paperColor,
      sizeId: input.sizeId,
      elements: [],
      pdfAnnotations: [],
      updatedAt: now,
    };
    const file: StudyFile = {
      id: fileId,
      projectId: input.projectId,
      topicId: input.topicId ?? null,
      title: input.title.trim() || 'Untitled Notebook',
      kind: 'notebook',
      archived: false,
      pageIds: [pageId],
      activePageId: pageId,
      template: input.template,
      paperColor: input.paperColor,
      sizeId: input.sizeId,
      lastOpenedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    await db.pages.put(page);
    await db.files.put(file);
    if (input.openAfterCreate !== false) {
      await get().openFile(fileId, 0);
    } else {
      await get().refreshAll();
    }
    return file;
  },

  importDocumentFiles: async (rawFiles, projectId, topicId = null) => {
    const list = Array.from(rawFiles);
    if (list.length === 0) return;

    let firstOpenedId: string | null = null;
    for (const rawFile of list) {
      try {
        set({
          pdfImportProgress: {
            fileName: rawFile.name,
            currentPage: 1,
            totalPages: 1,
          },
        });
        const {
          pdfBlob,
          cleanTitle,
          originalFormat,
          originalMimeType,
          pageMeta,
        } = await convertDocumentFileToPdf(rawFile);
        const now = Date.now();
        const fileId = `file-${crypto.randomUUID().slice(0, 8)}`;
        const blobId = `blob-pdf-${crypto.randomUUID().slice(0, 8)}`;
        await saveBlob(blobId, pdfBlob);

        let originalBlobId = blobId;
        if (originalFormat !== 'pdf') {
          originalBlobId = `blob-orig-${crypto.randomUUID().slice(0, 8)}`;
          await saveBlob(originalBlobId, rawFile);
        }

        const proxy = await loadPdfProxy(blobId);
        const numPages = proxy?.numPages ?? 1;

        // Immediately inspect Page 1 + create cover thumbnail so Page 1 opens without waiting for 100+ pages
        let p1W = 816;
        let p1H = 1056;
        let p1Text = '';
        if (proxy) {
          const p1 = await proxy.getPage(1);
          const vp1 = p1.getViewport({ scale: 1 });
          p1H = Math.max(420, Math.round((vp1.height / Math.max(1, vp1.width)) * p1W));
          try {
            const extracted1 = await extractPdfPageText(blobId, 1, p1W, p1H);
            p1Text = extracted1.fullText;
          } catch {
            // ignore non-text page
          }
        }

        let thumbBlobId: string | undefined;
        let dominantColorHex: string | undefined;
        const thumbRes = await renderPdfCoverThumbnail(blobId, 1, 360);
        if (thumbRes) {
          thumbBlobId = `blob-thumb-${crypto.randomUUID().slice(0, 8)}`;
          await saveBlob(thumbBlobId, thumbRes.thumbBlob);
          dominantColorHex = thumbRes.dominantColorHex;
        }

        const pages: StudyPage[] = [];
        const pageIds: string[] = [];
        for (let i = 1; i <= numPages; i++) {
          const pageId = `pg-${crypto.randomUUID().slice(0, 8)}`;
          pageIds.push(pageId);
          const meta = pageMeta?.[i - 1];
          pages.push({
            id: pageId,
            fileId,
            order: i - 1,
            width: p1W,
            height: p1H,
            template: 'blank',
            paperColor: 'white',
            sizeId: 'letter',
            pdfPageNumber: i,
            pdfBlobId: blobId,
            sourceSlideNumber: meta?.sourceSlideNumber,
            sourceSectionIndex: meta?.sourceSectionIndex,
            elements: [],
            pdfAnnotations: [],
            pdfTextContent: i === 1 ? p1Text : '',
            updatedAt: now,
          });
        }

        const doc: StudyFile = {
          id: fileId,
          projectId,
          topicId,
          title: cleanTitle,
          kind: 'pdf',
          archived: false,
          pageIds,
          activePageId: pageIds[0],
          pdfBlobId: blobId,
          originalBlobId,
          originalFormat,
          originalFileName: rawFile.name,
          originalMimeType,
          thumbBlobId,
          dominantColorHex,
          template: 'blank',
          paperColor: 'white',
          sizeId: 'letter',
          lastOpenedAt: now,
          createdAt: now,
          updatedAt: now,
        };

        await db.pages.bulkPut(pages);
        await db.files.put(doc);
        await get().refreshAll();

        if (!firstOpenedId) {
          firstOpenedId = fileId;
          await get().openFile(fileId, 0);
        }

        // Progressive non-blocking background indexing for pages 2..numPages
        if (proxy && numPages > 1) {
          set({
            pdfImportProgress: {
              fileName: cleanTitle,
              currentPage: 1,
              totalPages: numPages,
            },
          });
          void (async () => {
            try {
              for (let i = 2; i <= numPages; i++) {
                const pageRec = pages[i - 1];
                try {
                  const p = await proxy.getPage(i);
                  const vp = p.getViewport({ scale: 1 });
                  const w = 816;
                  const h = Math.max(420, Math.round((vp.height / Math.max(1, vp.width)) * w));
                  let text = '';
                  try {
                    const ext = await extractPdfPageText(blobId, i, w, h);
                    text = ext.fullText;
                  } catch {
                    // ignore
                  }
                  if (h !== pageRec.height || text) {
                    await db.pages.update(pageRec.id, {
                      width: w,
                      height: h,
                      pdfTextContent: text,
                    });
                  }
                } catch {
                  // keep placeholder sizing if individual page metadata lookup fails
                }
                if (i % 2 === 0 || i === numPages) {
                  set({
                    pdfImportProgress: {
                      fileName: cleanTitle,
                      currentPage: i,
                      totalPages: numPages,
                    },
                  });
                  await new Promise((r) => setTimeout(r, numPages > 10 ? 16 : 0));
                }
              }
            } finally {
              if (get().pdfImportProgress?.fileName === cleanTitle) {
                set({ pdfImportProgress: null });
              }
            }
          })();
        } else {
          set({ pdfImportProgress: null });
        }
      } catch (err) {
        set({ pdfImportProgress: null });
        get().showToast(err instanceof Error ? err.message : `Failed to import ${rawFile.name}`);
      }
    }
  },

  importPhotoFiles: async (rawFiles, projectId, topicId = null) => {
    const list = Array.from(rawFiles);
    if (list.length === 0) return;

    try {
      const now = Date.now();
      const fileId = `file-${crypto.randomUUID().slice(0, 8)}`;
      const firstTitle =
        list.length === 1
          ? list[0].name.replace(/\.[^.]+$/, '') || 'Study Photo'
          : `Study Photos (${list.length})`;

      const pages: StudyPage[] = [];
      const pageIds: string[] = [];
      const originalFileMeta: { blobId: string; width: number; height: number }[] = [];
      let thumbBlobId: string | undefined;
      let dominantColorHex: string | undefined;

      for (let idx = 0; idx < list.length; idx++) {
        const f = list[idx];
        // Store exact uncompressed original photo bytes
        const { blob, width, height, dominantColorHex: domHex } = await readOriginalImageFile(f);
        const blobId = `blob-img-${crypto.randomUUID().slice(0, 8)}`;
        await saveBlob(blobId, blob);
        originalFileMeta.push({ blobId, width, height });

        if (idx === 0) {
          dominantColorHex = domHex;
          try {
            const thumb = await createThumbnailBlob(blob, 360);
            thumbBlobId = `blob-thumb-${crypto.randomUUID().slice(0, 8)}`;
            await saveBlob(thumbBlobId, thumb.thumbBlob);
          } catch {
            // Optional list thumbnail
          }
        }

        const pageW = 816;
        const pageH = 1056;
        const fitScale = Math.min(
          (pageW - 80) / Math.max(1, width),
          (pageH - 100) / Math.max(1, height)
        );
        const imgW = Math.round(width * fitScale);
        const imgH = Math.round(height * fitScale);
        const pageId = `pg-${crypto.randomUUID().slice(0, 8)}`;
        pageIds.push(pageId);
        pages.push({
          id: pageId,
          fileId,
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
              blobId,
              x: Math.round((pageW - imgW) / 2),
              y: Math.round((pageH - imgH) / 2),
              w: imgW,
              h: imgH,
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
          pdfAnnotations: [],
          updatedAt: now,
        });
      }

      const file: StudyFile = {
        id: fileId,
        projectId,
        topicId,
        title: firstTitle,
        kind: 'photo',
        archived: false,
        pageIds,
        activePageId: pageIds[0],
        originalBlobId: originalFileMeta[0]?.blobId,
        originalFormat: 'image',
        originalFileName: list[0]?.name,
        originalMimeType: list[0]?.type || 'image/png',
        thumbBlobId,
        dominantColorHex,
        originalFileMeta,
        template: 'blank',
        paperColor: 'white',
        sizeId: 'letter',
        lastOpenedAt: now,
        createdAt: now,
        updatedAt: now,
      };

      await db.pages.bulkPut(pages);
      await db.files.put(file);
      await get().refreshAll();
      await get().openFile(fileId, 0);
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : 'Failed to import photo');
    }
  },

  saveScanAsFile: async (pdfBlob, title, projectId, ocrTexts, topicId = null) => {
    const now = Date.now();
    const fileId = `file-${crypto.randomUUID().slice(0, 8)}`;
    const blobId = `blob-scan-${crypto.randomUUID().slice(0, 8)}`;
    await saveBlob(blobId, pdfBlob);

    const proxy = await loadPdfProxy(blobId);
    const numPages = proxy?.numPages ?? Math.max(1, ocrTexts.length);
    let thumbBlobId: string | undefined;
    let dominantColorHex: string | undefined;
    const thumbRes = await renderPdfCoverThumbnail(blobId, 1, 360);
    if (thumbRes) {
      thumbBlobId = `blob-thumb-${crypto.randomUUID().slice(0, 8)}`;
      await saveBlob(thumbBlobId, thumbRes.thumbBlob);
      dominantColorHex = thumbRes.dominantColorHex;
    }

    const pages: StudyPage[] = [];
    const pageIds: string[] = [];

    for (let i = 1; i <= numPages; i++) {
      let w = 816;
      let h = 1056;
      if (proxy) {
        const p = await proxy.getPage(i);
        const vp = p.getViewport({ scale: 1 });
        h = Math.max(420, Math.round((vp.height / Math.max(1, vp.width)) * w));
      }
      const pageId = `pg-${crypto.randomUUID().slice(0, 8)}`;
      pageIds.push(pageId);
      pages.push({
        id: pageId,
        fileId,
        order: i - 1,
        width: w,
        height: h,
        template: 'blank',
        paperColor: 'white',
        sizeId: 'letter',
        pdfPageNumber: i,
        pdfBlobId: blobId,
        elements: [],
        pdfAnnotations: [],
        ocrText: ocrTexts[i - 1] ?? '',
        updatedAt: now,
      });
      if (i % 4 === 0) {
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    const file: StudyFile = {
      id: fileId,
      projectId,
      topicId,
      title: title.trim() || `Scan ${new Date(now).toLocaleDateString()}`,
      kind: 'scan',
      archived: false,
      pageIds,
      activePageId: pageIds[0],
      pdfBlobId: blobId,
      thumbBlobId,
      dominantColorHex,
      template: 'blank',
      paperColor: 'white',
      sizeId: 'letter',
      lastOpenedAt: now,
      createdAt: now,
      updatedAt: now,
    };

    await db.pages.bulkPut(pages);
    await db.files.put(file);
    await get().refreshAll();
    await get().openFile(fileId, 0);
    return file;
  },

  saveScanPagesToNotebook: async (scanPages, title, projectId, topicId = null) => {
    const now = Date.now();
    const fileId = `file-${crypto.randomUUID().slice(0, 8)}`;
    const pageW = 816;
    const pageH = 1056;
    const pages: StudyPage[] = [];
    const pageIds: string[] = [];
    let thumbBlobId: string | undefined;
    let dominantColorHex: string | undefined;

    for (let idx = 0; idx < scanPages.length; idx++) {
      const sp = scanPages[idx];
      const blobId = `blob-img-${crypto.randomUUID().slice(0, 8)}`;
      await saveBlob(blobId, sp.blob);
      if (idx === 0) {
        try {
          const thumb = await createThumbnailBlob(sp.blob, 360);
          thumbBlobId = `blob-thumb-${crypto.randomUUID().slice(0, 8)}`;
          await saveBlob(thumbBlobId, thumb.thumbBlob);
          dominantColorHex = thumb.dominantColorHex;
        } catch {
          // ignore
        }
      }

      const fitScale = Math.min(
        (pageW - 72) / Math.max(1, sp.width),
        (pageH - 96) / Math.max(1, sp.height)
      );
      const imgW = Math.max(60, Math.round(sp.width * fitScale));
      const imgH = Math.max(60, Math.round(sp.height * fitScale));
      const pageId = `pg-${crypto.randomUUID().slice(0, 8)}`;
      pageIds.push(pageId);

      pages.push({
        id: pageId,
        fileId,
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
            blobId,
            x: Math.round((pageW - imgW) / 2),
            y: Math.round((pageH - imgH) / 2),
            w: imgW,
            h: imgH,
            naturalW: sp.width,
            naturalH: sp.height,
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
      });

      if ((idx + 1) % 4 === 0) {
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    const file: StudyFile = {
      id: fileId,
      projectId,
      topicId,
      title: title.trim() || `Scan Notes ${new Date(now).toLocaleDateString()}`,
      kind: 'notebook',
      archived: false,
      pageIds,
      activePageId: pageIds[0],
      thumbBlobId,
      dominantColorHex,
      template: 'blank',
      paperColor: 'white',
      sizeId: 'letter',
      lastOpenedAt: now,
      createdAt: now,
      updatedAt: now,
    };

    await db.pages.bulkPut(pages);
    await db.files.put(file);
    await get().refreshAll();
    await get().openFile(fileId, 0);
    return file;
  },

  renameFile: async (fileId, newTitle) => {
    const trimmed = newTitle.trim();
    if (!trimmed) return;
    await db.files.update(fileId, { title: trimmed, updatedAt: Date.now() });
    await get().refreshAll();
    get().showToast('Renamed');
  },

  duplicateFile: async (fileId) => {
    const orig = await db.files.get(fileId);
    if (!orig) return null;
    const now = Date.now();
    const existingFiles = await db.files.toArray();
    const copyTitle = buildUniqueCopyName(
      orig.title,
      existingFiles.filter((f) => f.projectId === orig.projectId).map((f) => f.title),
      80
    );
    const newFileId = `file-${crypto.randomUUID().slice(0, 8)}`;
    const blobCache = new Map<string, string>();

    const clonedPdfBlobId = await cloneStoredBlob(orig.pdfBlobId, blobCache);
    const clonedOriginalBlobId = await cloneStoredBlob(orig.originalBlobId, blobCache);
    const clonedThumbBlobId = await cloneStoredBlob(orig.thumbBlobId, blobCache);
    const clonedOriginalMeta = orig.originalFileMeta
      ? await Promise.all(
          orig.originalFileMeta.map(async (om) => ({
            ...om,
            blobId: (await cloneStoredBlob(om.blobId, blobCache)) ?? om.blobId,
          }))
        )
      : undefined;

    const origPages = await db.pages.where('fileId').equals(fileId).toArray();
    origPages.sort((a, b) => a.order - b.order);
    const pageIdMap = new Map<string, string>();
    const newPageIds: string[] = [];
    const newPages: StudyPage[] = [];

    for (const pg of origPages) {
      const newPgId = `pg-${crypto.randomUUID().slice(0, 8)}`;
      pageIdMap.set(pg.id, newPgId);
      newPageIds.push(newPgId);
      const clonedPgPdfBlobId = await cloneStoredBlob(pg.pdfBlobId, blobCache);
      const clonedPgBgBlobId = await cloneStoredBlob(pg.bgImageBlobId, blobCache);
      const clonedEls = await Promise.all(
        pg.elements.map(async (el) => {
          if (el.type === 'image') {
            const nextImgBlobId = (await cloneStoredBlob(el.blobId, blobCache)) ?? el.blobId;
            return { ...el, id: `${el.id}-cp`, blobId: nextImgBlobId };
          }
          return { ...el, id: `${el.id}-cp` };
        })
      );
      newPages.push({
        ...pg,
        id: newPgId,
        fileId: newFileId,
        pdfBlobId: clonedPgPdfBlobId,
        bgImageBlobId: clonedPgBgBlobId,
        elements: clonedEls,
        updatedAt: now,
      });
    }

    const copiedFile: StudyFile = {
      ...orig,
      id: newFileId,
      title: copyTitle,
      pageIds: newPageIds,
      activePageId: orig.activePageId ? pageIdMap.get(orig.activePageId) ?? newPageIds[0] : newPageIds[0],
      pdfBlobId: clonedPdfBlobId,
      originalBlobId: clonedOriginalBlobId,
      thumbBlobId: clonedThumbBlobId,
      originalFileMeta: clonedOriginalMeta,
      lastOpenedAt: now,
      createdAt: now,
      updatedAt: now,
    };

    await db.transaction('rw', [db.files, db.pages], async () => {
      if (newPages.length) await db.pages.bulkPut(newPages);
      await db.files.put(copiedFile);
    });
    await get().refreshAll();
    get().showToast(`Duplicated "${copyTitle}"`);
    return copiedFile;
  },

  moveFile: async (fileId, targetProjectId, targetTopicId = null) => {
    await db.files.update(fileId, {
      projectId: targetProjectId,
      topicId: targetTopicId,
      updatedAt: Date.now(),
    });
    await get().refreshAll();
    get().showToast('File updated');
  },

  toggleArchiveFile: async (fileId) => {
    const f = await db.files.get(fileId);
    if (!f) return;
    await db.files.update(fileId, { archived: !f.archived, updatedAt: Date.now() });
    await get().refreshAll();
    get().showToast(f.archived ? 'Restored file' : 'Archived file');
  },

  deleteFileWithUndo: async (fileId) => {
    await get().commitPendingDelete();
    const fileRec = await db.files.get(fileId);
    if (!fileRec) return;
    const filePages = await db.pages.where('fileId').equals(fileId).toArray();
    const candidateBlobIds = new Set<string>();
    if (fileRec.pdfBlobId) candidateBlobIds.add(fileRec.pdfBlobId);
    if (fileRec.originalBlobId) candidateBlobIds.add(fileRec.originalBlobId);
    if (fileRec.thumbBlobId) candidateBlobIds.add(fileRec.thumbBlobId);
    for (const om of fileRec.originalFileMeta ?? []) candidateBlobIds.add(om.blobId);
    for (const pg of filePages) {
      if (pg.pdfBlobId) candidateBlobIds.add(pg.pdfBlobId);
      if (pg.bgImageBlobId) candidateBlobIds.add(pg.bgImageBlobId);
      for (const el of pg.elements) {
        if (el.type === 'image') candidateBlobIds.add(el.blobId);
      }
    }

    await db.transaction('rw', [db.files, db.pages], async () => {
      await db.pages.where('fileId').equals(fileId).delete();
      await db.files.delete(fileId);
    });

    if (get().openFileId === fileId) {
      set({ openFileId: null });
    }
    await get().refreshAll();

    const timerId = window.setTimeout(() => {
      void get().commitPendingDelete();
    }, DELETE_UNDO_TIMEOUT_MS);

    pendingDeleteSnapshot = {
      kind: 'file',
      id: fileId,
      name: fileRec.title,
      projects: [],
      topics: [],
      files: [fileRec],
      pages: filePages,
      recentProjectIds: [...get().recentProjectIds],
      candidateBlobIds: Array.from(candidateBlobIds),
      timerId,
    };

    get().showToast(`Deleted "${fileRec.title}"`, {
      actionLabel: 'Undo',
      onAction: () => void get().undoPendingDelete(),
      durationMs: DELETE_UNDO_TIMEOUT_MS,
    });
  },

  deleteFile: async (fileId) => {
    await get().deleteFileWithUndo(fileId);
  },

  setThemeMode: async (themeMode) => {
    await get().updateSettings({ themeMode });
  },

  updateWallpaper: async (patch) => {
    const prev = normalizeWallpaperConfig(get().settings.wallpaper);
    const nextWallpaper: WallpaperConfig = normalizeWallpaperConfig({ ...prev, ...patch });
    await get().updateSettings({ wallpaper: nextWallpaper });
  },

  setWallpaperPhoto: async (file) => {
    const { blob } = await readOriginalImageFile(file);
    const prevBlobId = get().settings.wallpaper?.blobId;
    const blobId = `blob-wp-${crypto.randomUUID().slice(0, 8)}`;
    await saveBlob(blobId, blob);
    const prev = normalizeWallpaperConfig(get().settings.wallpaper);
    await get().updateSettings({
      wallpaper: {
        ...prev,
        kind: 'photo',
        blobId,
      },
    });
    if (prevBlobId && prevBlobId !== blobId) {
      await deleteBlobs([prevBlobId]);
    }
    get().showToast('Wallpaper updated');
  },

  addWidget: async (kind, overrides) => {
    const cur = get().settings.widgets ?? [];
    const created = createHomeWidget(kind, cur.length, overrides);
    await get().updateSettings({ widgets: [...cur, created] });
    return created;
  },

  updateWidget: async (id, patch) => {
    const cur = get().settings.widgets ?? [];
    await get().updateSettings({ widgets: updateHomeWidget(cur, id, patch) });
  },

  resizeWidget: async (id, size) => {
    const cur = get().settings.widgets ?? [];
    await get().updateSettings({ widgets: resizeHomeWidget(cur, id, size) });
  },

  reorderWidgets: async (fromIndex, toIndex) => {
    const cur = get().settings.widgets ?? [];
    await get().updateSettings({ widgets: reorderHomeWidgets(cur, fromIndex, toIndex) });
  },

  deleteWidget: async (id) => {
    const cur = get().settings.widgets ?? [];
    const removed = cur.find((w) => w.id === id);
    await get().updateSettings({ widgets: deleteHomeWidget(cur, id) });
    if (removed?.photoBlobId) {
      await deleteBlobs([removed.photoBlobId]);
    }
  },

  dismissMiniBar: async (fileId) => {
    await get().updateSettings({ miniBarDismissedFileId: fileId });
  },

  updateSettings: async (patch) => {
    const merged = normalizeAppSettings({ ...get().settings, ...patch, id: 'app' }, DEFAULT_SETTINGS);
    set({ settings: merged });
    const latestColor = get().files.find((f) => !f.archived && f.dominantColorHex)?.dominantColorHex;
    saveInstantAppearanceCache(merged, latestColor);
    await db.settings.put(merged);
  },

  resetWorkspace: async () => {
    if (pendingDeleteSnapshot) {
      window.clearTimeout(pendingDeleteSnapshot.timerId);
      pendingDeleteSnapshot = null;
    }
    await db.transaction(
      'rw',
      [db.projects, db.topics, db.files, db.pages, db.blobs, db.settings],
      async () => {
        await Promise.all([
          db.projects.clear(),
          db.topics.clear(),
          db.files.clear(),
          db.pages.clear(),
          db.blobs.clear(),
          db.settings.clear(),
        ]);
      }
    );
    saveRecentProjectIds([]);
    set({
      openProjectId: null,
      openFileId: null,
      recentProjectIds: [],
      showSettingsModal: false,
      showCustomiseSheet: false,
      showWallpaperSheet: false,
      itemMenuTarget: null,
      confirmDeleteTarget: null,
      renameTarget: null,
      moveTargetFileId: null,
      activeTab: 'home',
      contentFilter: 'all',
    });
    await ensureDatabaseSeeded();
    await get().refreshAll();
    get().showToast('Workspace reset to defaults');
  },
}));
