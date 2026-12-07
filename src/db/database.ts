import Dexie, { type Table } from 'dexie';
import { CURRENT_SCHEMA_VERSION } from '../lib/projectValidation';
import {
  DEFAULT_WALLPAPER,
  extractDominantHexFromPixels,
  getWallpaperGradient,
  getWallpaperPreset,
  getWallpaperSolid,
} from '../lib/themeWallpaper';
import type {
  AppSettings,
  Project,
  ProjectTopic,
  StoredBlob,
  StudyFile,
  StudyPage,
  ThemeMode,
  WallpaperConfig,
} from '../types/models';

export class StudyNotebookDB extends Dexie {
  projects!: Table<Project, string>;
  topics!: Table<ProjectTopic, string>;
  files!: Table<StudyFile, string>;
  pages!: Table<StudyPage, string>;
  blobs!: Table<StoredBlob, string>;
  settings!: Table<AppSettings, string>;

  constructor() {
    super('StudyNotebookAppDB');
    this.version(1).stores({
      projects: 'id, name, archived, order, updatedAt',
      topics: 'id, projectId, order',
      files: 'id, projectId, topicId, kind, archived, lastOpenedAt, updatedAt',
      pages: 'id, fileId, order, updatedAt',
      blobs: 'id, createdAt',
      activityLogs: 'dateStr',
      settings: 'id',
    });
    this.version(2).stores({
      projects: 'id, name, archived, order, updatedAt',
      topics: 'id, projectId, order',
      files: 'id, projectId, topicId, kind, archived, lastOpenedAt, updatedAt',
      pages: 'id, fileId, order, updatedAt',
      blobs: 'id, createdAt',
      activityLogs: null,
      settings: 'id',
    });
  }
}

export const db = new StudyNotebookDB();

export const DEFAULT_SETTINGS: AppSettings = {
  id: 'app',
  schemaVersion: CURRENT_SCHEMA_VERSION,
  themeMode: 'system',
  wallpaper: { ...DEFAULT_WALLPAPER },
  widgets: [],
  miniBarDismissedFileId: null,
  fingerDrawsDefault: false,
  shapeSnapEnabled: true,
  lastColor: '#D97706',
  lastPenWidth: 3,
  defaultNotebookReadingMode: 'pageTurn',
  defaultDocumentReadingMode: 'scroll',
  pageTurnDirection: 'ltr',
  pageTurnSoundEnabled: false,
  pageTurnHapticsEnabled: true,
  performanceMode: false,
};

export const INSTANT_APPEARANCE_KEY = 'sn2_instant_appearance';

export interface InstantAppearanceCache {
  themeMode: ThemeMode;
  wallpaper: WallpaperConfig;
  dominantHex?: string;
  presetUrl?: string;
  solidHex?: string;
  gradientCss?: string;
}

export function saveInstantAppearanceCache(settings: AppSettings, dominantHex?: string): void {
  try {
    const wp = settings.wallpaper ?? DEFAULT_WALLPAPER;
    const payload: InstantAppearanceCache = {
      themeMode: settings.themeMode ?? 'system',
      wallpaper: wp,
      dominantHex,
      presetUrl: wp.kind === 'preset' ? getWallpaperPreset(wp.presetId).url : undefined,
      solidHex: wp.kind === 'solid' ? getWallpaperSolid(wp.solidHex).hex : undefined,
      gradientCss: wp.kind === 'gradient' ? getWallpaperGradient(wp.gradientId).css : undefined,
    };
    localStorage.setItem(INSTANT_APPEARANCE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage unavailability
  }
}

export function readInstantAppearanceCache(): InstantAppearanceCache | null {
  try {
    const raw = localStorage.getItem(INSTANT_APPEARANCE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as InstantAppearanceCache;
  } catch {
    return null;
  }
}

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      return await navigator.storage.persist();
    }
  } catch {
    // Unsupported
  }
  return false;
}

export async function saveBlob(id: string, blob: Blob): Promise<string> {
  let storableBlob = blob;
  if (typeof File !== 'undefined' && blob instanceof File) {
    const buf = await blob.arrayBuffer();
    storableBlob = new Blob([buf], { type: blob.type || 'application/octet-stream' });
  }
  const record: StoredBlob = {
    id,
    mimeType: storableBlob.type || 'application/octet-stream',
    data: storableBlob,
    size: storableBlob.size,
    createdAt: Date.now(),
  };
  await db.blobs.put(record);
  try {
    if ('storage' in navigator && typeof navigator.storage.getDirectory === 'function') {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle('studynest-blobs', { create: true });
      const fh = await dir.getFileHandle(id, { create: true });
      const writable = await fh.createWritable();
      await writable.write(storableBlob);
      await writable.close();
    }
  } catch {
    // IndexedDB remains authoritative
  }
  return id;
}

export async function loadBlob(id: string): Promise<Blob | null> {
  const rec = await db.blobs.get(id);
  if (rec?.data) return rec.data;
  try {
    if ('storage' in navigator && typeof navigator.storage.getDirectory === 'function') {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle('studynest-blobs');
      const fh = await dir.getFileHandle(id);
      return await fh.getFile();
    }
  } catch {
    // Ignore
  }
  return null;
}

export async function deleteBlob(id: string): Promise<void> {
  try {
    await db.blobs.delete(id);
  } catch {
    // Ignore
  }
  try {
    if ('storage' in navigator && typeof navigator.storage.getDirectory === 'function') {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle('studynest-blobs');
      await dir.removeEntry(id);
    }
  } catch {
    // Ignore
  }
}

export async function deleteBlobs(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  try {
    await db.blobs.bulkDelete(ids);
  } catch {
    // Ignore
  }
  try {
    if ('storage' in navigator && typeof navigator.storage.getDirectory === 'function') {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle('studynest-blobs');
      for (const id of ids) {
        await dir.removeEntry(id).catch(() => undefined);
      }
    }
  } catch {
    // Ignore
  }
}

export function dataUrlToBlob(dataUrl: string, fallbackMime = 'image/png'): Blob {
  const commaIdx = dataUrl.indexOf(',');
  const header = dataUrl.slice(0, commaIdx);
  const mimeMatch = header.match(/data:([^;]+)/);
  const mime = mimeMatch?.[1] || fallbackMime;
  const b64 = dataUrl.slice(commaIdx + 1);
  const binStr = atob(b64);
  const len = binStr.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

export async function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType = 'image/png',
  quality?: number
): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        const dataUrl = canvas.toDataURL(mimeType, quality);
        resolve(dataUrlToBlob(dataUrl, mimeType));
      } catch (err) {
        reject(err instanceof Error ? err : new Error('Canvas export failed'));
      }
    }, 2500);

    try {
      canvas.toBlob(
        (b) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          if (b && b.size > 0) {
            resolve(b);
          } else {
            try {
              const dataUrl = canvas.toDataURL(mimeType, quality);
              resolve(dataUrlToBlob(dataUrl, mimeType));
            } catch (err) {
              reject(err instanceof Error ? err : new Error('Canvas toBlob returned empty'));
            }
          }
        },
        mimeType,
        quality
      );
    } catch {
      if (!settled) {
        settled = true;
        window.clearTimeout(timer);
        try {
          const dataUrl = canvas.toDataURL(mimeType, quality);
          resolve(dataUrlToBlob(dataUrl, mimeType));
        } catch (err) {
          reject(err instanceof Error ? err : new Error('Canvas export failed'));
        }
      }
    }
  });
}

/**
 * Reads an image file's natural dimensions and returns a standalone immutable Blob
 * containing the exact original uploaded bytes without any re-encoding or compression.
 */
export async function readOriginalImageFile(
  file: Blob
): Promise<{ blob: Blob; width: number; height: number; dominantColorHex: string }> {
  const bitmap = await createImageBitmap(file);
  const width = Math.max(1, bitmap.width);
  const height = Math.max(1, bitmap.height);

  let dominantColorHex = '#D97706';
  const sampleCanvas = document.createElement('canvas');
  sampleCanvas.width = 24;
  sampleCanvas.height = 24;
  try {
    const ctx = sampleCanvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(bitmap, 0, 0, 24, 24);
      const imgData = ctx.getImageData(0, 0, 24, 24);
      dominantColorHex = extractDominantHexFromPixels(imgData.data);
    }
  } catch {
    // Keep default accent hex
  } finally {
    sampleCanvas.width = 0;
    sampleCanvas.height = 0;
    bitmap.close();
  }

  let ownedBlob = file;
  if (typeof File !== 'undefined' && file instanceof File) {
    const buf = await file.arrayBuffer();
    ownedBlob = new Blob([buf], { type: file.type || 'application/octet-stream' });
  }
  return { blob: ownedBlob, width, height, dominantColorHex };
}

/**
 * Generates a small thumbnail ONLY for list & carousel cover previews (never replaces original files).
 */
export async function createThumbnailBlob(
  file: Blob,
  maxDimension = 360
): Promise<{ thumbBlob: Blob; width: number; height: number; dominantColorHex: string }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  let dominantColorHex = '#D97706';
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return { thumbBlob: file, width, height, dominantColorHex };
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'medium';
    ctx.drawImage(bitmap, 0, 0, width, height);
    try {
      const sample = ctx.getImageData(0, 0, width, height);
      dominantColorHex = extractDominantHexFromPixels(sample.data);
    } catch {
      // ignore
    }
    const thumbBlob = await canvasToBlob(canvas, 'image/jpeg', 0.82).catch(() => file);
    return { thumbBlob, width, height, dominantColorHex };
  } finally {
    bitmap.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}

export function getPageThumbnailBlobId(pageId: string): string {
  return `thumb-pg-${pageId}`;
}

export async function savePageThumbnailBlob(pageId: string, blob: Blob): Promise<void> {
  try {
    await db.blobs.put({
      id: getPageThumbnailBlobId(pageId),
      mimeType: blob.type || 'image/jpeg',
      data: blob,
      size: blob.size,
      createdAt: Date.now(),
    });
  } catch {
    // Best effort thumbnail cache
  }
}

export async function loadPageThumbnailBlob(pageId: string): Promise<Blob | null> {
  try {
    const rec = await db.blobs.get(getPageThumbnailBlobId(pageId));
    return rec?.data ?? null;
  } catch {
    return null;
  }
}

const WAL_PREFIX = 'sn2_wal_page_';

export function writePageWAL(page: StudyPage): void {
  try {
    localStorage.setItem(`${WAL_PREFIX}${page.id}`, JSON.stringify(page));
  } catch {
    // Ignore quota issues
  }
}

export function clearPageWAL(pageId: string): void {
  try {
    localStorage.removeItem(`${WAL_PREFIX}${pageId}`);
  } catch {
    // Ignore
  }
}

export async function recoverWALEntries(): Promise<number> {
  let recovered = 0;
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(WAL_PREFIX)) keys.push(k);
    }
    for (const key of keys) {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const walPage = JSON.parse(raw) as StudyPage;
      const existing = await db.pages.get(walPage.id);
      if (!existing || walPage.updatedAt > existing.updatedAt) {
        await db.pages.put(walPage);
        recovered++;
      }
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore malformed WAL
  }
  return recovered;
}
