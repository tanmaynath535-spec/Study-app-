import React, { useEffect, useMemo, useState } from 'react';
import { Check } from 'lucide-react';
import {
  getProjectColor,
  PAGE_SIZES,
  PAPER_COLORS,
  PAPER_TEMPLATES,
  triggerHaptic,
} from '../../lib/constants';
import { useAppStore } from '../../store/useAppStore';
import type { PageSizeId, PaperColorId, PaperTemplateId } from '../../types/models';
import { BottomSheet } from '../layout/PortalModal';

export const NewNotebookSheet: React.FC = () => {
  const show = useAppStore((s) => s.showNewNotebookSheet);
  const defaultProjectId = useAppStore((s) => s.newNotebookDefaultProjectId);
  const projects = useAppStore((s) => s.projects);
  const closeNotebookSheet = useAppStore((s) => s.closeNotebookSheet);
  const createNotebook = useAppStore((s) => s.createNotebook);

  const activeProjects = useMemo(() => projects.filter((p) => !p.archived), [projects]);

  const [title, setTitle] = useState('');
  const [projectId, setProjectId] = useState<string | null>(null);
  const [template, setTemplate] = useState<PaperTemplateId>('lined');
  const [paperColor, setPaperColor] = useState<PaperColorId>('white');
  const [sizeId, setSizeId] = useState<PageSizeId>('letter');
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (!show) return;
    setTitle('');
    setProjectId(defaultProjectId ?? null);
    setTemplate('lined');
    setPaperColor('white');
    setSizeId('letter');
    setCreating(false);
  }, [show, defaultProjectId]);

  const handleCreate = async () => {
    if (creating) return;
    setCreating(true);
    triggerHaptic(10);
    try {
      await createNotebook({
        title: title.trim() || 'Untitled Notebook',
        projectId,
        template,
        paperColor,
        sizeId,
      });
      closeNotebookSheet();
    } finally {
      setCreating(false);
    }
  };

  return (
    <BottomSheet
      open={show}
      onClose={closeNotebookSheet}
      overlayId="new-notebook-sheet"
      ariaLabel="New Notebook"
      testId="new-notebook-sheet"
      maxWidthClass="sm:max-w-lg"
      header={
        <div className="flex items-center justify-between px-4 h-14 border-b border-black/10 dark:border-white/[0.1]">
          <button
            type="button"
            onClick={closeNotebookSheet}
            className="min-h-[44px] px-2 text-[15px] sn-text-muted hover:opacity-80 transition"
          >
            Cancel
          </button>
          <h2 className="text-[16px] font-semibold sn-text">New Notebook</h2>
          <button
            type="button"
            disabled={creating}
            onClick={handleCreate}
            className="min-h-[44px] px-2 text-[15px] font-bold text-amber-600 dark:text-amber-400 transition"
          >
            Create
          </button>
        </div>
      }
    >
      <div className="px-5 py-5 space-y-6">
        {/* Title */}
        <div>
          <label htmlFor="nb-title-input" className="block text-[12px] font-medium sn-text-muted mb-1.5">
            Title
          </label>
          <input
            id="nb-title-input"
            type="text"
            value={title ?? ''}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Lecture 4 — Cardiac drugs"
            autoFocus
            className="w-full h-12 rounded-[14px] sn-glass px-3.5 text-[15px] sn-text placeholder:opacity-45 focus:outline-none focus:ring-2 focus:ring-amber-500/50"
          />
        </div>

        {/* Subject Chips */}
        <div>
          <p className="text-[12px] font-medium sn-text-muted mb-2">Subject</p>
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
            <button
              type="button"
              onClick={() => setProjectId(null)}
              className={`shrink-0 h-9 px-3.5 rounded-full text-[13px] font-medium transition ${
                projectId === null ? 'sn-glass-pill-active' : 'sn-glass sn-text-muted'
              }`}
            >
              No subject
            </button>
            {activeProjects.map((p) => {
              const selected = projectId === p.id;
              const col = getProjectColor(p.color);
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setProjectId(p.id)}
                  className={`shrink-0 h-9 px-3.5 rounded-full text-[13px] font-medium flex items-center gap-2 transition ${
                    selected ? 'sn-glass-pill-active' : 'sn-glass sn-text'
                  }`}
                >
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: col.hex }}
                  />
                  {p.name}
                </button>
              );
            })}
          </div>
        </div>

        {/* Template Thumbnails */}
        <div>
          <p className="text-[12px] font-medium sn-text-muted mb-2.5">Template</p>
          <div className="grid grid-cols-5 gap-2">
            {PAPER_TEMPLATES.map((tpl) => {
              const active = template === tpl.id;
              return (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => {
                    triggerHaptic(6);
                    setTemplate(tpl.id);
                  }}
                  className="flex flex-col items-center gap-1.5"
                >
                  <div
                    className={`w-full aspect-[3/4] rounded-[12px] border overflow-hidden relative transition ${
                      active
                        ? 'border-amber-500 ring-2 ring-amber-500/40'
                        : 'border-black/15 dark:border-white/[0.14]'
                    }`}
                    style={{
                      backgroundColor: PAPER_COLORS.find((c) => c.id === paperColor)?.bgHex ?? '#FFFFFF',
                    }}
                  >
                    {tpl.id === 'lined' && (
                      <div className="absolute inset-x-2 top-3 bottom-2 flex flex-col justify-between">
                        {Array.from({ length: 6 }).map((_, i) => (
                          <div key={i} className="h-px bg-slate-400/45" />
                        ))}
                      </div>
                    )}
                    {tpl.id === 'grid' && (
                      <div
                        className="absolute inset-0 opacity-40"
                        style={{
                          backgroundImage:
                            'linear-gradient(to right, #94a3b8 1px, transparent 1px), linear-gradient(to bottom, #94a3b8 1px, transparent 1px)',
                          backgroundSize: '10px 10px',
                        }}
                      />
                    )}
                    {tpl.id === 'dotted' && (
                      <div
                        className="absolute inset-0 opacity-60"
                        style={{
                          backgroundImage: 'radial-gradient(#94a3b8 1px, transparent 1px)',
                          backgroundSize: '8px 8px',
                        }}
                      />
                    )}
                    {tpl.id === 'cornell' && (
                      <>
                        <div className="absolute inset-y-0 left-3.5 w-px bg-rose-400/70" />
                        <div className="absolute inset-x-0 top-3.5 h-px bg-slate-400/50" />
                        <div className="absolute left-4 right-1.5 top-5 bottom-2 flex flex-col justify-between">
                          {Array.from({ length: 5 }).map((_, i) => (
                            <div key={i} className="h-px bg-slate-400/40" />
                          ))}
                        </div>
                      </>
                    )}
                  </div>
                  <span
                    className={`text-[11px] font-semibold ${
                      active ? 'text-amber-600 dark:text-amber-400' : 'sn-text-subtle'
                    }`}
                  >
                    {tpl.label}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 5 Paper Swatches */}
        <div>
          <p className="text-[12px] font-medium sn-text-muted mb-2.5">Paper colour</p>
          <div className="flex items-center gap-3">
            {PAPER_COLORS.map((p) => {
              const selected = paperColor === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-label={p.label}
                  onClick={() => {
                    triggerHaptic(6);
                    setPaperColor(p.id);
                  }}
                  className={`w-11 h-11 rounded-full border flex items-center justify-center transition active:scale-95 ${
                    selected
                      ? 'ring-2 ring-amber-500 ring-offset-2 ring-offset-transparent border-transparent'
                      : 'border-black/20 dark:border-white/25'
                  }`}
                  style={{ backgroundColor: p.bgHex }}
                >
                  {selected && (
                    <Check
                      className={`w-4 h-4 ${p.isDark ? 'text-white' : 'text-black'}`}
                      strokeWidth={3}
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Size Pills */}
        <div>
          <p className="text-[12px] font-medium sn-text-muted mb-2">Page size</p>
          <div className="grid grid-cols-3 gap-2">
            {Object.values(PAGE_SIZES).map((sz) => {
              const active = sizeId === sz.id;
              return (
                <button
                  key={sz.id}
                  type="button"
                  onClick={() => setSizeId(sz.id)}
                  className={`h-11 rounded-[12px] text-[13px] font-medium transition ${
                    active ? 'sn-glass-pill-active' : 'sn-glass sn-text-muted'
                  }`}
                >
                  {sz.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </BottomSheet>
  );
};
