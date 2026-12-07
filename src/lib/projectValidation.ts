import type { AppSettings, Project, StudyFile, StudyPage } from '../types/models';

export const MAX_PROJECT_NAME_LENGTH = 40;
export const CURRENT_SCHEMA_VERSION = 3;

export function toLocalDateString(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatHomeHeaderDate(nowMs = Date.now()): string {
  return new Date(nowMs)
    .toLocaleDateString('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
    })
    .toUpperCase();
}

export function getTimeGreeting(nowMs = Date.now()): string {
  const hr = new Date(nowMs).getHours();
  if (hr < 12) return 'Good morning';
  if (hr < 18) return 'Good afternoon';
  return 'Good evening';
}

export function validateProjectName(
  raw: string,
  existingProjects: Pick<Project, 'id' | 'name'>[],
  ignoreId?: string
): { valid: boolean; trimmed: string; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, trimmed, error: 'Project name is required.' };
  }
  if (trimmed.length > MAX_PROJECT_NAME_LENGTH) {
    return { valid: false, trimmed, error: `Maximum ${MAX_PROJECT_NAME_LENGTH} characters.` };
  }
  const duplicate = existingProjects.some(
    (p) => p.id !== ignoreId && p.name.trim().toLowerCase() === trimmed.toLowerCase()
  );
  if (duplicate) {
    return { valid: false, trimmed, error: 'A project with this name already exists.' };
  }
  return { valid: true, trimmed };
}

export interface BackupPayloadShape {
  schemaVersion: number;
  exportedAt: number;
  projects: Project[];
  topics: unknown[];
  files: StudyFile[];
  pages: StudyPage[];
  settings?: Partial<AppSettings>;
}

export function validateBackupPayload(
  raw: unknown
): { ok: true; data: BackupPayloadShape } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Backup payload is not a JSON object.' };
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.schemaVersion !== 'number' || typeof obj.exportedAt !== 'number') {
    return { ok: false, error: 'Backup metadata missing schemaVersion or exportedAt.' };
  }
  if (!Array.isArray(obj.projects) || !Array.isArray(obj.files) || !Array.isArray(obj.pages)) {
    return { ok: false, error: 'Backup must contain projects, files, and pages arrays.' };
  }
  const cleanedProjects = (obj.projects as Array<Record<string, unknown>>).map((p) => {
    const copy = { ...p };
    delete copy.examDate;
    return copy as unknown as Project;
  });

  return {
    ok: true,
    data: {
      schemaVersion: obj.schemaVersion,
      exportedAt: obj.exportedAt,
      projects: cleanedProjects,
      topics: Array.isArray(obj.topics) ? obj.topics : [],
      files: obj.files as StudyFile[],
      pages: obj.pages as StudyPage[],
      settings:
        obj.settings && typeof obj.settings === 'object'
          ? (obj.settings as Partial<AppSettings>)
          : undefined,
    },
  };
}
