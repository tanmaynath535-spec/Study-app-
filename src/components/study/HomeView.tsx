import React, { useMemo, useState } from 'react';
import {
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
      <div className="pt-4 pb-4">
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

    </div>
  );
};
