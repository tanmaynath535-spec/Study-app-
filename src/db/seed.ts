import { db, DEFAULT_SETTINGS, saveInstantAppearanceCache } from './database';
import type { Project } from '../types/models';

export async function ensureDatabaseSeeded(): Promise<void> {
  const existingSettings = await db.settings.get('app');
  if (!existingSettings) {
    await db.settings.put(DEFAULT_SETTINGS);
    saveInstantAppearanceCache(DEFAULT_SETTINGS);
  } else {
    const mergedSettings = {
      ...DEFAULT_SETTINGS,
      ...existingSettings,
      id: 'app' as const,
      schemaVersion: DEFAULT_SETTINGS.schemaVersion,
      themeMode: existingSettings.themeMode ?? DEFAULT_SETTINGS.themeMode,
      wallpaper: existingSettings.wallpaper ?? DEFAULT_SETTINGS.wallpaper,
      widgets: Array.isArray(existingSettings.widgets) ? existingSettings.widgets : [],
    };
    await db.settings.put(mergedSettings);
    saveInstantAppearanceCache(mergedSettings);
  }

  // Strip legacy examDate from any previously stored projects
  const allProjects = await db.projects.toArray();
  const dirtyProjects = allProjects.filter((p) => 'examDate' in (p as unknown as Record<string, unknown>));
  if (dirtyProjects.length > 0) {
    await db.projects.bulkPut(
      dirtyProjects.map((p) => {
        const clone = { ...(p as unknown as Record<string, unknown>) };
        delete clone.examDate;
        return clone as unknown as Project;
      })
    );
  }

  const projectCount = allProjects.length;
  if (projectCount > 0) return;

  const now = Date.now();
  const starterProjects: Project[] = [
    {
      id: 'proj-anatomy',
      name: 'Anatomy',
      color: 'coral',
      icon: 'body',
      archived: false,
      order: 0,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'proj-physiology',
      name: 'Physiology',
      color: 'sky',
      icon: 'pulse',
      archived: false,
      order: 1,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'proj-pharmacology',
      name: 'Pharmacology',
      color: 'lavender',
      icon: 'medkit',
      archived: false,
      order: 2,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'proj-fundamentals',
      name: 'Fundamentals',
      color: 'mint',
      icon: 'book',
      archived: false,
      order: 3,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'proj-medsurg',
      name: 'Medical-Surgical',
      color: 'amber',
      icon: 'bandage',
      archived: false,
      order: 4,
      createdAt: now,
      updatedAt: now,
    },
  ];

  await db.projects.bulkPut(starterProjects);
}
