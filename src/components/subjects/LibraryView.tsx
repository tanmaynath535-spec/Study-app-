import React, { useMemo, useState } from 'react';
import { Files, FolderOpen, Plus, Settings } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type { ContentFilterKind } from '../../types/models';
import { CoverTile } from '../study/CoverTile';
import { ProjectTileButton } from './ProjectTileButton';

type LibraryFilter = 'active' | 'archived' | 'all';

const KIND_FILTERS: { id: ContentFilterKind; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'notebook', label: 'Notebooks' },
  { id: 'pdf', label: 'PDFs' },
  { id: 'photo', label: 'Photos' },
  { id: 'scan', label: 'Scans' },
];

export const LibraryView: React.FC = () => {
  const projects = useAppStore((s) => s.projects);
  const topics = useAppStore((s) => s.topics);
  const files = useAppStore((s) => s.files);
  const contentFilter = useAppStore((s) => s.contentFilter);
  const setContentFilter = useAppStore((s) => s.setContentFilter);

  const openProject = useAppStore((s) => s.openProject);
  const openFile = useAppStore((s) => s.openFile);
  const toggleArchiveProject = useAppStore((s) => s.toggleArchiveProject);
  const openItemMenu = useAppStore((s) => s.openItemMenu);
  const setGlobalAddSheet = useAppStore((s) => s.setGlobalAddSheet);
  const setSettingsModal = useAppStore((s) => s.setSettingsModal);

  const [filter, setFilter] = useState<LibraryFilter>('active');

  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);

  const filteredProjects = useMemo(() => {
    if (filter === 'active') return projects.filter((p) => !p.archived);
    if (filter === 'archived') return projects.filter((p) => p.archived);
    return projects;
  }, [projects, filter]);

  const filteredFiles = useMemo(() => {
    return files.filter((f) => {
      if (filter === 'active' && f.archived) return false;
      if (filter === 'archived' && !f.archived) return false;
      if (contentFilter !== 'all' && f.kind !== contentFilter) return false;
      return true;
    });
  }, [files, filter, contentFilter]);

  return (
    <div className="mx-auto w-full max-w-6xl px-4 sm:px-6 pt-safe">
      <header className="pt-3 pb-4">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-[30px] font-extrabold tracking-tight sn-text">Library</h1>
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
        </div>

        {/* Status Chips (Active / Archived / All) + Content-Type Chips */}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {(['active', 'archived', 'all'] as LibraryFilter[]).map((key) => {
            const active = filter === key;
            const label = key === 'active' ? 'Active' : key === 'archived' ? 'Archived' : 'All';
            return (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`h-9 px-4 rounded-full text-[13px] font-semibold transition active:scale-95 ${
                  active ? 'sn-glass-pill-active' : 'sn-glass sn-text-muted'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        <div className="mt-2.5 flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
          {KIND_FILTERS.map((chip) => {
            const active = contentFilter === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                onClick={() => setContentFilter(chip.id)}
                className={`shrink-0 h-8 px-3.5 rounded-full text-[12px] font-semibold transition active:scale-95 ${
                  active ? 'sn-glass-pill-active' : 'sn-glass sn-text-muted'
                }`}
              >
                {chip.label}
              </button>
            );
          })}
        </div>
      </header>

      {/* Projects Section */}
      <section className="mt-3">
        <div className="flex items-center gap-2.5 mb-3.5">
          <div className="w-7 h-7 rounded-full sn-glass flex items-center justify-center sn-text">
            <FolderOpen className="w-3.5 h-3.5" />
          </div>
          <h2 className="text-[20px] font-bold tracking-tight sn-text">Projects</h2>
        </div>

        {filteredProjects.length === 0 ? (
          <div className="rounded-[24px] sn-glass p-6 text-center">
            <p className="text-[15px] font-bold sn-text">
              {filter === 'archived' ? 'No archived projects' : 'No projects'}
            </p>
            <p className="mt-1 text-[13px] sn-text-muted">
              {filter === 'archived'
                ? 'Archived projects are kept safe here.'
                : 'Tap + to create a project.'}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
            {filteredProjects.map((proj) => {
              const fileCount = files.filter((f) => f.projectId === proj.id && !f.archived).length;
              const topicCount = topics.filter((t) => t.projectId === proj.id).length;
              return (
                <ProjectTileButton
                  key={proj.id}
                  project={proj}
                  topicCount={topicCount}
                  fileCount={fileCount}
                  layout="grid"
                  onOpen={() => openProject(proj.id)}
                  onLongPress={() => openItemMenu({ kind: 'project', id: proj.id })}
                  onRestoreArchived={() => void toggleArchiveProject(proj.id)}
                />
              );
            })}
          </div>
        )}
      </section>

      {/* Files Section */}
      <section className="mt-8 pb-4">
        <div className="flex items-center gap-2.5 mb-3.5">
          <div className="w-7 h-7 rounded-full sn-glass flex items-center justify-center sn-text">
            <Files className="w-3.5 h-3.5" />
          </div>
          <h2 className="text-[20px] font-bold tracking-tight sn-text">Files</h2>
        </div>

        {filteredFiles.length === 0 ? (
          <div className="rounded-[24px] sn-glass p-6 text-center text-[13px] sn-text-muted">
            {filter === 'archived'
              ? 'No archived files.'
              : 'No matching files yet. Tap + to create a notebook, import a PDF, photo, or scan.'}
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
            {filteredFiles.map((file) => (
              <CoverTile
                key={file.id}
                file={file}
                project={file.projectId ? projectMap.get(file.projectId) : null}
                size="grid"
                onOpen={() => void openFile(file.id)}
                onMenu={() => openItemMenu({ kind: 'file', id: file.id })}
                onLongPress={() => openItemMenu({ kind: 'file', id: file.id })}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
