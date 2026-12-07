import React, { useEffect, useMemo, useState } from 'react';
import { Check } from 'lucide-react';
import { PROJECT_COLORS, PROJECT_ICONS, getProjectColor, triggerHaptic } from '../../lib/constants';
import { MAX_PROJECT_NAME_LENGTH, validateProjectName } from '../../lib/projectValidation';
import { useAppStore } from '../../store/useAppStore';
import type { ProjectColorId, ProjectIconId } from '../../types/models';
import { BottomSheet } from '../layout/PortalModal';
import { SubjectIcon, renderProjectLucideIcon } from './SubjectIcon';

export const NewProjectSheet: React.FC = () => {
  const show = useAppStore((s) => s.showNewProjectSheet);
  const editingProjectId = useAppStore((s) => s.editingProjectId);
  const projects = useAppStore((s) => s.projects);
  const closeProjectSheet = useAppStore((s) => s.closeProjectSheet);
  const createProject = useAppStore((s) => s.createProject);
  const updateProject = useAppStore((s) => s.updateProject);

  const editingProject = useMemo(
    () => (editingProjectId ? projects.find((p) => p.id === editingProjectId) ?? null : null),
    [editingProjectId, projects]
  );

  const [name, setName] = useState('');
  const [color, setColor] = useState<ProjectColorId>('amber');
  const [icon, setIcon] = useState<ProjectIconId>('medkit');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!show) return;
    if (editingProject) {
      setName(editingProject.name ?? '');
      setColor(editingProject.color);
      setIcon(editingProject.icon);
    } else {
      setName('');
      setColor('amber');
      setIcon('medkit');
    }
    setSaving(false);
  }, [show, editingProject]);

  const validation = useMemo(
    () => validateProjectName(name, projects, editingProject?.id),
    [name, projects, editingProject?.id]
  );

  const handleSubmit = async () => {
    if (!validation.valid || saving) return;
    setSaving(true);
    triggerHaptic(10);
    try {
      if (editingProject) {
        await updateProject(editingProject.id, {
          name: validation.trimmed,
          color,
          icon,
        });
      } else {
        await createProject({
          name: validation.trimmed,
          color,
          icon,
        });
      }
      closeProjectSheet();
    } finally {
      setSaving(false);
    }
  };

  return (
    <BottomSheet
      open={show}
      onClose={closeProjectSheet}
      overlayId="new-project-sheet"
      ariaLabel={editingProject ? 'Edit Project' : 'New Project'}
      testId="new-project-sheet"
      maxWidthClass="sm:max-w-lg"
      header={
        <div className="flex items-center justify-between px-4 h-14 border-b border-black/10 dark:border-white/[0.1]">
          <button
            type="button"
            onClick={closeProjectSheet}
            className="min-h-[44px] px-2 text-[15px] sn-text-muted hover:opacity-80 transition"
          >
            Cancel
          </button>
          <h2 className="text-[16px] font-semibold sn-text">
            {editingProject ? 'Edit Project' : 'New Project'}
          </h2>
          <button
            type="button"
            disabled={!validation.valid || saving}
            onClick={handleSubmit}
            className="min-h-[44px] px-2 text-[15px] font-bold text-amber-600 dark:text-amber-400 disabled:opacity-35 transition"
          >
            {editingProject ? 'Save' : 'Create'}
          </button>
        </div>
      }
    >
      <div className="px-5 py-6 space-y-6">
        <div className="flex flex-col items-center justify-center pt-1">
          <SubjectIcon icon={icon} color={color} size="xl" />
          <p className="mt-3 text-[16px] font-semibold sn-text text-center truncate max-w-xs">
            {validation.trimmed || 'Untitled Project'}
          </p>
        </div>

        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label htmlFor="proj-name-input" className="text-[12px] font-medium sn-text-muted">
              Name
            </label>
            <span className="text-[12px] sn-text-subtle tabular-nums">
              {name.length}/{MAX_PROJECT_NAME_LENGTH}
            </span>
          </div>
          <input
            id="proj-name-input"
            type="text"
            maxLength={MAX_PROJECT_NAME_LENGTH}
            value={name ?? ''}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Pharmacology"
            autoFocus
            className="w-full h-12 rounded-[14px] sn-glass px-3.5 text-[15px] sn-text placeholder:opacity-45 focus:outline-none focus:ring-2 focus:ring-amber-500/50"
          />
          <p
            className={`mt-1.5 text-[12px] ${
              name.length > 0 && !validation.valid ? 'text-rose-500' : 'sn-text-subtle'
            }`}
          >
            {name.length > 0 && !validation.valid
              ? validation.error
              : 'Required · must be unique'}
          </p>
        </div>

        <div>
          <p className="text-[12px] font-medium sn-text-muted mb-2.5">Colour</p>
          <div className="grid grid-cols-4 sm:grid-cols-8 gap-3">
            {PROJECT_COLORS.map((swatch) => {
              const selected = color === swatch.id;
              return (
                <button
                  key={swatch.id}
                  type="button"
                  aria-label={swatch.label}
                  onClick={() => {
                    triggerHaptic(6);
                    setColor(swatch.id);
                  }}
                  className={`h-11 w-full rounded-full flex items-center justify-center transition active:scale-95 ${
                    selected ? 'ring-2 ring-black dark:ring-white ring-offset-2 ring-offset-transparent' : ''
                  }`}
                  style={{ backgroundColor: swatch.hex }}
                >
                  {selected && <Check className="w-4 h-4 text-black" strokeWidth={3} />}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <p className="text-[12px] font-medium sn-text-muted mb-2.5">Icon</p>
          <div className="grid grid-cols-6 gap-2.5">
            {PROJECT_ICONS.map((item) => {
              const active = icon === item.id;
              const col = getProjectColor(color);
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-label={item.label}
                  onClick={() => {
                    triggerHaptic(6);
                    setIcon(item.id);
                  }}
                  className="h-12 rounded-[14px] flex items-center justify-center border transition active:scale-95 sn-glass"
                  style={{
                    backgroundColor: active ? col.tileBg : undefined,
                    borderColor: active ? col.hex : undefined,
                  }}
                >
                  {renderProjectLucideIcon(item.id, 'w-5 h-5', active ? col.hex : 'currentColor')}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </BottomSheet>
  );
};
