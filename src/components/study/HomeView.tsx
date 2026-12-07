import React, { useMemo, useState } from 'react';
import {
  FolderOpen,
  Plus,
  Sparkles,
  Star,
} from 'lucide-react';
import { formatHomeHeaderDate, getTimeGreeting } from '../../lib/projectValidation';
import { useAppStore } from '../../store/useAppStore';
import { ProjectTileButton } from '../subjects/ProjectTileButton';
import { HomeWidgetsSection } from './HomeWidgetsSection';

export const HomeView: React.FC = () => {
  const projects = useAppStore((s) => s.projects);
  const files = useAppStore((s) => s.files);
  const topics = useAppStore((s) => s.topics);
  const openProject = useAppStore((s) => s.openProject);
  const openCreateProjectSheet = useAppStore((s) => s.openCreateProjectSheet);
  const toggleProjectFavorite = useAppStore((s) => s.toggleProjectFavorite);
  const openItemMenu = useAppStore((s) => s.openItemMenu);

  const [widgetsEditMode, setWidgetsEditMode] = useState(false);

  const activeProjects = useMemo(() => projects.filter((p) => !p.archived), [projects]);
  const favoriteProjects = useMemo(
    () => activeProjects.filter((project) => project.isFavorite),
    [activeProjects]
  );

  return (
    <div className="mx-auto w-full max-w-6xl px-4 sm:px-6 pt-safe">
      {/* Greeting Header */}
      <div className="pb-4">
        <p className="text-[11px] font-bold tracking-[0.14em] uppercase sn-text-subtle">
          {formatHomeHeaderDate()}
        </p>
        <h1 className="mt-1 text-[30px] sm:text-[34px] font-extrabold tracking-tight sn-text leading-tight">
          {getTimeGreeting()}
        </h1>
      </div>

      {/* Snap-to-Grid Customisable Widgets Section */}
      <HomeWidgetsSection
        customiseMode={widgetsEditMode}
        onToggleCustomiseMode={() => setWidgetsEditMode((v) => !v)}
      />

      {/* Favorite Projects */}
      <section className="mt-7">
        <div className="flex items-center gap-2.5 mb-3.5">
          <div className="w-7 h-7 rounded-full sn-glass flex items-center justify-center sn-text">
            <Star className="w-3.5 h-3.5" fill="currentColor" />
          </div>
          <h2 className="text-[20px] font-bold tracking-tight sn-text">Favorite projects</h2>
        </div>

        {favoriteProjects.length === 0 ? (
          <div className="rounded-[24px] sn-glass p-6 text-center text-[13px] sn-text-muted">
            Star a project in Library to add it here.
          </div>
        ) : (
          <div className="flex items-start gap-3.5 overflow-x-auto no-scrollbar pb-1">
            {favoriteProjects.map((proj) => (
              <ProjectTileButton
                key={proj.id}
                project={proj}
                topicCount={topics.filter((t) => t.projectId === proj.id).length}
                fileCount={files.filter((f) => f.projectId === proj.id && !f.archived).length}
                layout="carousel"
                onOpen={() => openProject(proj.id)}
                onLongPress={() => openItemMenu({ kind: 'project', id: proj.id })}
                onToggleFavorite={() => void toggleProjectFavorite(proj.id)}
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
                  onToggleFavorite={() => void toggleProjectFavorite(proj.id)}
                />
              );
            })}
          </div>
        )}
      </section>

    </div>
  );
};
