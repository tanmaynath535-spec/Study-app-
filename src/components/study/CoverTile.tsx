import React, { useEffect, useState } from 'react';
import { BookOpen, Camera, FileText, MoreHorizontal, ScanLine } from 'lucide-react';
import { loadBlob } from '../../db/database';
import { useLongPress } from '../../hooks/useLongPress';
import { getPaperColor, getProjectColor } from '../../lib/constants';
import { SubjectIcon } from '../subjects/SubjectIcon';
import type { Project, StudyFile } from '../../types/models';

interface CoverTileProps {
  file: StudyFile;
  project?: Project | null;
  onOpen: () => void;
  onMenu?: () => void;
  onLongPress?: () => void;
  size?: 'carousel' | 'grid';
}

export const CoverTile: React.FC<CoverTileProps> = ({
  file,
  project,
  onOpen,
  onMenu,
  onLongPress,
  size = 'carousel',
}) => {
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);
  const longPressCallback = onLongPress ?? onMenu;
  const { longPressProps, consumeLongPress } = useLongPress({
    onLongPress: () => longPressCallback?.(),
    disabled: !longPressCallback,
  });

  useEffect(() => {
    let active = true;
    let url: string | null = null;
    if (file.thumbBlobId) {
      void loadBlob(file.thumbBlobId).then((blob) => {
        if (!active || !blob) return;
        url = URL.createObjectURL(blob);
        setThumbUrl(url);
      });
    } else {
      setThumbUrl(null);
    }
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [file.thumbBlobId]);

  const projCol = getProjectColor(project?.color);
  const paper = getPaperColor(file.paperColor);
  const kindLabel =
    file.kind === 'pdf'
      ? 'PDF'
      : file.kind === 'photo'
        ? 'Photo'
        : file.kind === 'scan'
          ? 'Scan'
          : 'Notebook';

  const subtitle = `${projCol && project ? project.name : kindLabel} · ${file.pageIds.length} ${
    file.pageIds.length === 1 ? 'pg' : 'pgs'
  }`;

  return (
    <div
      className={`group relative shrink-0 ${
        size === 'carousel' ? 'w-[148px] sm:w-[164px]' : 'w-full'
      }`}
    >
      <button
        type="button"
        {...longPressProps}
        onClick={() => {
          if (consumeLongPress()) return;
          onOpen();
        }}
        className="w-full text-left focus:outline-none active:scale-[0.97] transition select-none"
      >
        <div
          className="relative w-full aspect-[4/4.6] rounded-[24px] overflow-hidden sn-glass flex items-center justify-center shadow-lg"
          style={
            !thumbUrl && file.kind === 'notebook'
              ? {
                  backgroundColor: paper.bgHex,
                }
              : !thumbUrl && file.dominantColorHex
                ? {
                    background: `linear-gradient(145deg, ${file.dominantColorHex}33 0%, rgba(20,22,28,0.65) 100%)`,
                  }
                : undefined
          }
        >
          {thumbUrl ? (
            <img
              src={thumbUrl}
              alt={file.title}
              loading="lazy"
              className="w-full h-full object-cover"
            />
          ) : file.kind === 'notebook' ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center p-3">
              {file.template === 'lined' && (
                <div className="absolute inset-x-4 top-5 bottom-5 flex flex-col justify-between opacity-55">
                  {Array.from({ length: 7 }).map((_, i) => (
                    <div key={i} className="h-px" style={{ backgroundColor: paper.lineHex }} />
                  ))}
                </div>
              )}
              {file.template === 'grid' && (
                <div
                  className="absolute inset-0 opacity-45"
                  style={{
                    backgroundImage: `linear-gradient(to right, ${paper.lineHex} 1px, transparent 1px), linear-gradient(to bottom, ${paper.lineHex} 1px, transparent 1px)`,
                    backgroundSize: '14px 14px',
                  }}
                />
              )}
              {file.template === 'dotted' && (
                <div
                  className="absolute inset-0 opacity-65"
                  style={{
                    backgroundImage: `radial-gradient(${paper.lineHex} 1.2px, transparent 1.2px)`,
                    backgroundSize: '12px 12px',
                  }}
                />
              )}
              {file.template === 'cornell' && (
                <>
                  <div className="absolute inset-y-0 left-7 w-px bg-rose-400/70" />
                  <div className="absolute inset-x-0 top-6 h-px" style={{ backgroundColor: paper.lineHex }} />
                </>
              )}
              <div
                className="relative z-10 w-12 h-12 rounded-2xl flex items-center justify-center shadow-sm"
                style={{
                  backgroundColor: project ? projCol.tileBg : 'rgba(217, 119, 6, 0.16)',
                  border: `1px solid ${project ? projCol.heroBorder : 'rgba(217, 119, 6, 0.32)'}`,
                }}
              >
                {project ? (
                  <SubjectIcon icon={project.icon} color={project.color} size="sm" />
                ) : (
                  <BookOpen className="w-5 h-5 text-amber-600" />
                )}
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-2 sn-text-muted">
              {file.kind === 'pdf' ? (
                <FileText className="w-9 h-9 opacity-80" />
              ) : file.kind === 'photo' ? (
                <Camera className="w-9 h-9 opacity-80" />
              ) : (
                <ScanLine className="w-9 h-9 opacity-80" />
              )}
            </div>
          )}

          {/* Subtle kind badge */}
          <span className="absolute left-2.5 bottom-2.5 px-2 py-0.5 rounded-full bg-black/60 text-white text-[10px] font-semibold tracking-wide backdrop-blur-md">
            {kindLabel}
          </span>
        </div>

        <p className="mt-2.5 text-[14px] font-bold sn-text truncate leading-tight">
          {file.title}
        </p>
        <p className="mt-0.5 text-[12px] sn-text-muted truncate">{subtitle}</p>
      </button>

      {onMenu && (
        <button
          type="button"
          data-no-long-press="true"
          aria-label={`More actions for ${file.title}`}
          onClick={(e) => {
            e.stopPropagation();
            onMenu();
          }}
          className="absolute top-2.5 right-2.5 w-8 h-8 rounded-full bg-black/50 text-white backdrop-blur-md flex items-center justify-center opacity-90 hover:opacity-100 active:scale-95 transition"
        >
          <MoreHorizontal className="w-4 h-4" />
        </button>
      )}
    </div>
  );
};
