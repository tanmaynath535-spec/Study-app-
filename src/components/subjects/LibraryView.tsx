import React, { useMemo } from 'react';
import { FolderOpen, Plus, Search } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { CoverTile } from '../study/CoverTile';
import { ProjectTileButton } from './ProjectTileButton';

export const LibraryView: React.FC = () => {
  const projects = useAppStore((s) => s.projects);
  const topics = useAppStore((s) => s.topics);
  const files = useAppStore((s) => s.files);

  const openProject = useAppStore((s) => s.openProject);
  const openFile = useAppStore((s) => s.openFile);
  const toggleProjectFavorite = useAppStore((s) => s.toggleProjectFavorite);
  const toggleArchiveProject = useAppStore((s) => s.toggleArchiveProject);
  const openItemMenu = useAppStore((s) => s.openItemMenu);
  const setGlobalAddSheet = useAppStore((s) => s.setGlobalAddSheet);
  const setActiveTab = useAppStore((s) => s.setActiveTab);

  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const activeFiles = useMemo(
    () => files.filter((f) => !f.archived && f.projectId === null),
    [files]
  );

  return (
    <div className="mx-auto w-full max-w-6xl px-4 sm:px-6 pt-safe">
      <header className="pt-3 pb-4">
        <h1 className="text-[30px] font-extrabold tracking-tight sn-text">Library</h1>
      </header>

      {/* Projects Section */}
      <section className="mt-3">
        <div className="flex items-center justify-between mb-3.5">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-full sn-glass flex items-center justify-center sn-text">
              <FolderOpen className="w-3.5 h-3.5" />
            </div>
            <h2 className="text-[20px] font-bold tracking-tight sn-text">Projects</h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="Search"
              onClick={() => setActiveTab('search')}
              className="w-9 h-9 rounded-full sn-glass flex items-center justify-center sn-text hover:opacity-90 active:scale-95 transition"
            >
              <Search className="w-4 h-4" />
            </button>
            <button
              type="button"
              aria-label="Create or import"
              onClick={() => setGlobalAddSheet(true)}
              className="w-9 h-9 rounded-full sn-glass flex items-center justify-center sn-text hover:opacity-90 active:scale-95 transition"
            >
              <Plus className="w-4 h-4" strokeWidth={2.4} />
            </button>
          </div>
        </div>

        {projects.length === 0 ? (
          <div className="rounded-[24px] sn-glass p-6 text-center">
            <p className="text-[15px] font-bold sn-text">
              No projects
            </p>
            <p className="mt-1 text-[13px] sn-text-muted">
              Tap + to create a project.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
            {projects.map((proj) => {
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
                  onToggleFavorite={() => void toggleProjectFavorite(proj.id)}
                />
              );
            })}
          </div>
        )}
      </section>

      {activeFiles.length > 0 && (
        <section className="mt-8 pb-4">
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
            {activeFiles.map((file) => (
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
        </section>
      )}

    </div>
  );
};
