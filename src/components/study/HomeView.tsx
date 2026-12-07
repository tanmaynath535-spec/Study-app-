import React, { useMemo, useState } from 'react';
import {
  Clock,
  FolderOpen,
  Paintbrush,
  Play,
  Plus,
  Settings,
  Sparkles,
} from 'lucide-react';
import { getProjectColor } from '../../lib/constants';
import { formatHomeHeaderDate, getTimeGreeting } from '../../lib/projectValidation';
import { useAppStore } from '../../store/useAppStore';
import type { ContentFilterKind } from '../../types/models';
import { ProjectTileButton } from '../subjects/ProjectTileButton';
import { CoverTile } from './CoverTile';
import { HomeWidgetsSection } from './HomeWidgetsSection';

const FILTER_CHIPS: { id: ContentFilterKind; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'notebook', label: 'Notebooks' },
  { id: 'pdf', label: 'PDFs' },
  { id: 'photo', label: 'Photos' },
  { id: 'scan', label: 'Scans' },
];

export const HomeView: React.FC = () => {
  const projects = useAppStore((s) => s.projects);
  const files = useAppStore((s) => s.files);
  const topics = useAppStore((s) => s.topics);
  const contentFilter = useAppStore((s) => s.contentFilter);
  const setContentFilter = useAppStore((s) => s.setContentFilter);

  const openProject = useAppStore((s) => s.openProject);
  const openFile = useAppStore((s) => s.openFile);
  const openCreateProjectSheet = useAppStore((s) => s.openCreateProjectSheet);
  const setGlobalAddSheet = useAppStore((s) => s.setGlobalAddSheet);
  const setSettingsModal = useAppStore((s) => s.setSettingsModal);
  const openCustomiseSheet = useAppStore((s) => s.openCustomiseSheet);
  const openItemMenu = useAppStore((s) => s.openItemMenu);

  const [widgetsEditMode, setWidgetsEditMode] = useState(false);

  const activeProjects = useMemo(() => projects.filter((p) => !p.archived), [projects]);
  const projectMap = useMemo(() => new Map(activeProjects.map((p) => [p.id, p])), [activeProjects]);

  const activeFiles = useMemo(() => {
    return files
      .filter((f) => !f.archived && (contentFilter === 'all' || f.kind === contentFilter))
      .sort((a, b) => (b.lastOpenedAt || b.updatedAt) - (a.lastOpenedAt || a.updatedAt));
  }, [files, contentFilter]);

  const continueFiles = useMemo(() => activeFiles.slice(0, 10), [activeFiles]);
  const recentFiles = useMemo(() => activeFiles.slice(0, 16), [activeFiles]);

  return (
    <div className="mx-auto w-full max-w-6xl px-4 sm:px-6 pt-safe">
      {/* Music-App Top Header Row: Round Avatar + Customise + Combined (+ / Settings) Glass Pill */}
      <header className="flex items-center justify-between pt-3 pb-4 gap-3">
        <div className="flex items-center gap-2.5">
          <div
            aria-hidden="true"
            className="w-10 h-10 rounded-full sn-glass flex items-center justify-center text-[13px] font-extrabold tracking-tight sn-text shrink-0"
          >
            SN
          </div>
          <button
            type="button"
            data-testid="home-customise-btn"
            onClick={() => openCustomiseSheet('wallpaper')}
            className="h-9 px-3.5 rounded-full sn-glass text-[12px] font-semibold sn-text inline-flex items-center gap-1.5 hover:opacity-90 active:scale-95 transition"
          >
            <Paintbrush className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
            Customise
          </button>
        </div>

        {/* Combined Top-Right Liquid Glass Pill (+ & Settings) */}
        <div className="rounded-full sn-glass p-1 flex items-center gap-1 shrink-0">
          <button
            type="button"
            aria-label="Quick create or import"
            onClick={() => setGlobalAddSheet(true)}
            className="w-9 h-9 rounded-full flex items-center justify-center sn-text hover:bg-black/5 dark:hover:bg-white/10 active:scale-95 transition"
          >
            <Plus className="w-4 h-4" strokeWidth={2.4} />
          </button>
          <button
            type="button"
            aria-label="Settings"
            onClick={() => setSettingsModal(true)}
            className="w-9 h-9 rounded-full flex items-center justify-center sn-text hover:bg-black/5 dark:hover:bg-white/10 active:scale-95 transition"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Greeting Header */}
      <div className="pb-4">
        <p className="text-[11px] font-bold tracking-[0.14em] uppercase sn-text-subtle">
          {formatHomeHeaderDate()}
        </p>
        <h1 className="mt-1 text-[30px] sm:text-[34px] font-extrabold tracking-tight sn-text leading-tight">
          {getTimeGreeting()}
        </h1>
      </div>

      {/* Horizontal Content-Type Filter Chips */}
      <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
        {FILTER_CHIPS.map((chip) => {
          const active = contentFilter === chip.id;
          return (
            <button
              key={chip.id}
              type="button"
              onClick={() => setContentFilter(chip.id)}
              className={`shrink-0 h-9 px-4 rounded-full text-[13px] font-semibold transition active:scale-95 ${
                active ? 'sn-glass-pill-active' : 'sn-glass sn-text-muted hover:sn-text'
              }`}
            >
              {chip.label}
            </button>
          );
        })}
      </div>

      {/* Snap-to-Grid Customisable Widgets Section */}
      <HomeWidgetsSection
        customiseMode={widgetsEditMode}
        onToggleCustomiseMode={() => setWidgetsEditMode((v) => !v)}
      />

      {/* Continue Section (Horizontal Cover Tile Carousel) */}
      <section className="mt-7">
        <div className="flex items-center gap-2.5 mb-3.5">
          <div className="w-7 h-7 rounded-full sn-glass flex items-center justify-center sn-text">
            <Play className="w-3.5 h-3.5 ml-0.5" fill="currentColor" />
          </div>
          <h2 className="text-[20px] font-bold tracking-tight sn-text">Continue</h2>
        </div>

        {continueFiles.length === 0 ? (
          <div className="rounded-[24px] sn-glass px-5 py-6 text-[13px] sn-text-muted flex items-center justify-between gap-3">
            <span>No matching files yet. Tap + to create or import study materials.</span>
            <button
              type="button"
              onClick={() => setGlobalAddSheet(true)}
              className="shrink-0 h-9 px-4 rounded-full sn-glass-pill-active text-[12px] font-semibold"
            >
              Add file
            </button>
          </div>
        ) : (
          <div className="flex items-start gap-3.5 overflow-x-auto no-scrollbar pb-1">
            {continueFiles.map((file) => (
              <CoverTile
                key={file.id}
                file={file}
                project={file.projectId ? projectMap.get(file.projectId) : null}
                size="carousel"
                onOpen={() => void openFile(file.id)}
                onLongPress={() => openItemMenu({ kind: 'file', id: file.id })}
              />
            ))}
          </div>
        )}
      </section>

      {/* Projects Section (Music-App 24px Artwork Tiles + Unboxed Titles) */}
      <section className="mt-7">
        <div className="flex items-center justify-between mb-3.5">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-full sn-glass flex items-center justify-center sn-text">
              <FolderOpen className="w-3.5 h-3.5" />
            </div>
            <h2 className="text-[20px] font-bold tracking-tight sn-text">Projects</h2>
          </div>
          <button
            type="button"
            onClick={() => openCreateProjectSheet(null)}
            className="h-8 px-3 rounded-full sn-glass text-[12px] font-semibold sn-text inline-flex items-center gap-1 hover:opacity-90 active:scale-95 transition"
          >
            <Plus className="w-3.5 h-3.5" />
            New
          </button>
        </div>

        {activeProjects.length === 0 ? (
          <div className="rounded-[24px] sn-glass p-6 text-center space-y-2">
            <Sparkles className="w-6 h-6 text-amber-600 dark:text-amber-400 mx-auto" />
            <p className="text-[14px] font-bold sn-text">Create your first project</p>
            <p className="text-[12px] sn-text-muted">Organise notebooks, PDFs, photos, and scans by subject.</p>
          </div>
        ) : (
          <div className="flex items-start gap-3.5 overflow-x-auto no-scrollbar pb-1">
            {activeProjects.map((proj) => {
              const fileCount = files.filter((f) => f.projectId === proj.id && !f.archived).length;
              const topicCount = topics.filter((t) => t.projectId === proj.id).length;
              return (
                <ProjectTileButton
                  key={proj.id}
                  project={proj}
                  topicCount={topicCount}
                  fileCount={fileCount}
                  layout="carousel"
                  onOpen={() => openProject(proj.id)}
                  onLongPress={() => openItemMenu({ kind: 'project', id: proj.id })}
                />
              );
            })}
          </div>
        )}
      </section>

      {/* Recent Files Grid (Unboxed Cover Tiles) */}
      <section className="mt-7 pb-4">
        <div className="flex items-center gap-2.5 mb-3.5">
          <div className="w-7 h-7 rounded-full sn-glass flex items-center justify-center sn-text">
            <Clock className="w-3.5 h-3.5" />
          </div>
          <h2 className="text-[20px] font-bold tracking-tight sn-text">Recent files</h2>
        </div>

        {recentFiles.length === 0 ? (
          <div className="rounded-[24px] sn-glass p-6 text-center text-[13px] sn-text-muted">
            Your notebooks, PDFs, photos, and scans will appear here.
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
            {recentFiles.map((file) => (
              <CoverTile
                key={file.id}
                file={file}
                project={file.projectId ? projectMap.get(file.projectId) : null}
                size="grid"
                onOpen={() => void openFile(file.id)}
                onLongPress={() => openItemMenu({ kind: 'file', id: file.id })}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
