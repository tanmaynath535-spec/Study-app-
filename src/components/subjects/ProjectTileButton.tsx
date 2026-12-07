import React from 'react';
import { RotateCcw, Star } from 'lucide-react';
import { getProjectColor } from '../../lib/constants';
import { useLongPress } from '../../hooks/useLongPress';
import type { Project } from '../../types/models';
import { SubjectIcon } from './SubjectIcon';

interface ProjectTileButtonProps {
  project: Project;
  topicCount: number;
  fileCount: number;
  layout?: 'carousel' | 'grid';
  onOpen: () => void;
  onLongPress?: () => void;
  onRestoreArchived?: () => void;
  onToggleFavorite?: () => void;
}

export const ProjectTileButton: React.FC<ProjectTileButtonProps> = ({
  project,
  topicCount,
  fileCount,
  layout = 'carousel',
  onOpen,
  onLongPress,
  onRestoreArchived,
  onToggleFavorite,
}) => {
  const col = getProjectColor(project.color);
  const { longPressProps, consumeLongPress } = useLongPress({
    onLongPress: () => onLongPress?.(),
    disabled: !onLongPress,
  });

  return (
    <div
      className={`relative group transition-all duration-200 ${
        layout === 'carousel' ? 'w-[140px] sm:w-[156px] shrink-0' : 'w-full'
      }`}
    >
      {onToggleFavorite && (
        <button
          type="button"
          data-no-long-press="true"
          aria-label={`${project.isFavorite ? 'Remove' : 'Add'} ${project.name} ${
            project.isFavorite ? 'from' : 'to'
          } favorites`}
          onClick={(e) => {
            e.stopPropagation();
            onToggleFavorite();
          }}
          className="absolute top-2.5 left-2.5 z-10 w-8 h-8 rounded-full sn-glass-strong sn-text flex items-center justify-center shadow"
        >
          <Star
            className="w-4 h-4"
            fill={project.isFavorite ? 'currentColor' : 'none'}
          />
        </button>
      )}
      <button
        type="button"
        {...longPressProps}
        onClick={() => {
          if (consumeLongPress()) return;
          onOpen();
        }}
        className="w-full text-left active:scale-[0.97] transition select-none"
      >
        <div
          className="w-full aspect-square rounded-[24px] sn-glass flex items-center justify-center relative overflow-hidden"
          style={{ backgroundImage: col.heroBg }}
        >
          <SubjectIcon icon={project.icon} color={project.color} size="xl" />
        </div>
        <p className="mt-2.5 text-[14px] font-bold sn-text truncate leading-tight">
          {project.name}
        </p>
        <p className="mt-0.5 text-[12px] sn-text-muted truncate">
          {topicCount} {topicCount === 1 ? 'topic' : 'topics'} · {fileCount}{' '}
          {fileCount === 1 ? 'file' : 'files'}
        </p>
      </button>

      {project.archived && onRestoreArchived && (
        <button
          type="button"
          data-no-long-press="true"
          aria-label={`Restore ${project.name}`}
          onClick={(e) => {
            e.stopPropagation();
            onRestoreArchived();
          }}
          className="absolute top-2.5 right-2.5 w-8 h-8 rounded-full sn-glass-strong sn-text flex items-center justify-center shadow"
        >
          <RotateCcw className="w-4 h-4" />
        </button>
      )}
    </div>
  );
};
