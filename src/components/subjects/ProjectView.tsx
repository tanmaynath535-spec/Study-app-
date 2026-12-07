import React, { useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  BookOpen,
  FileUp,
  ImagePlus,
  MoreHorizontal,
  Pencil,
  Plus,
  ScanLine,
  Trash2,
  X,
} from 'lucide-react';
import { getProjectColor, triggerHaptic } from '../../lib/constants';
import { useAppStore } from '../../store/useAppStore';
import type { ContentFilterKind } from '../../types/models';
import { CoverTile } from '../study/CoverTile';
import { SubjectIcon } from './SubjectIcon';

const KIND_FILTERS: { id: ContentFilterKind; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'notebook', label: 'Notebooks' },
  { id: 'pdf', label: 'PDFs' },
  { id: 'photo', label: 'Photos' },
  { id: 'scan', label: 'Scans' },
];

export const ProjectView: React.FC = () => {
  const openProjectId = useAppStore((s) => s.openProjectId);
  const projects = useAppStore((s) => s.projects);
  const topics = useAppStore((s) => s.topics);
  const files = useAppStore((s) => s.files);

  const openProject = useAppStore((s) => s.openProject);
  const openCreateProjectSheet = useAppStore((s) => s.openCreateProjectSheet);
  const toggleArchiveProject = useAppStore((s) => s.toggleArchiveProject);
  const addTopic = useAppStore((s) => s.addTopic);
  const deleteTopic = useAppStore((s) => s.deleteTopic);
  const openCreateNotebookSheet = useAppStore((s) => s.openCreateNotebookSheet);
  const importDocumentFiles = useAppStore((s) => s.importDocumentFiles);
  const importPhotoFiles = useAppStore((s) => s.importPhotoFiles);
  const openScanModal = useAppStore((s) => s.openScanModal);
  const openFile = useAppStore((s) => s.openFile);
  const openItemMenu = useAppStore((s) => s.openItemMenu);
  const openConfirmDelete = useAppStore((s) => s.openConfirmDelete);

  const [topicInput, setTopicInput] = useState('');
  const [selectedTopicId, setSelectedTopicId] = useState<string | null>(null);
  const [kindFilter, setKindFilter] = useState<ContentFilterKind>('all');
  const [showProjectMenu, setShowProjectMenu] = useState(false);

  const pdfInputRef = useRef<HTMLInputElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);

  const project = useMemo(
    () => projects.find((p) => p.id === openProjectId) ?? null,
    [projects, openProjectId]
  );

  const projectTopics = useMemo(
    () => topics.filter((t) => t.projectId === openProjectId),
    [topics, openProjectId]
  );

  const projectFiles = useMemo(() => {
    return files.filter((f) => {
      if (f.projectId !== openProjectId || f.archived) return false;
      if (selectedTopicId && f.topicId !== selectedTopicId) return false;
      if (kindFilter !== 'all' && f.kind !== kindFilter) return false;
      return true;
    });
  }, [files, openProjectId, selectedTopicId, kindFilter]);

  if (!project) return null;

  const col = getProjectColor(project.color);

  const handleAddTopic = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!topicInput.trim()) return;
    triggerHaptic(8);
    await addTopic(project.id, topicInput);
    setTopicInput('');
  };

  return (
    <div className="mx-auto w-full max-w-6xl px-4 sm:px-6 pt-safe">
      {/* Hidden file inputs */}
      <input
        ref={pdfInputRef}
        type="file"
        accept=".pdf,.txt,.md,.docx,.pptx,.xlsx,.doc,.ppt,application/pdf"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            void importDocumentFiles(e.target.files, project.id, selectedTopicId);
            e.target.value = '';
          }
        }}
      />
      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            void importPhotoFiles(e.target.files, project.id, selectedTopicId);
            e.target.value = '';
          }
        }}
      />

      {/* Top Glass Header */}
      <header className="sticky top-2 z-20 h-14 px-3 rounded-full sn-glass-strong flex items-center justify-between mt-2">
        <button
          type="button"
          aria-label="Back"
          onClick={() => openProject(null)}
          className="min-w-[44px] min-h-[44px] -ml-1 flex items-center justify-center sn-text active:scale-95 transition"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>

        <h1 className="text-[16px] font-bold sn-text truncate px-2">
          {project.name}
        </h1>

        <div className="flex items-center gap-1 relative">
          <button
            type="button"
            aria-label="Edit project"
            onClick={() => openCreateProjectSheet(project.id)}
            className="min-w-[40px] min-h-[40px] flex items-center justify-center sn-text-muted hover:sn-text active:scale-95 transition"
          >
            <Pencil className="w-4 h-4" />
          </button>
          <button
            type="button"
            aria-label="Project options"
            onClick={() => setShowProjectMenu((v) => !v)}
            className="min-w-[40px] min-h-[40px] -mr-1 flex items-center justify-center sn-text-muted hover:sn-text active:scale-95 transition"
          >
            <MoreHorizontal className="w-5 h-5" />
          </button>

          {showProjectMenu && (
            <div className="absolute right-0 top-12 w-52 rounded-[20px] sn-glass-strong p-1.5 shadow-2xl z-30">
              <button
                type="button"
                onClick={async () => {
                  setShowProjectMenu(false);
                  await toggleArchiveProject(project.id);
                }}
                className="w-full min-h-[44px] px-3 rounded-xl flex items-center gap-2.5 text-[14px] sn-text hover:bg-black/5 dark:hover:bg-white/[0.08]"
              >
                <Archive className="w-4 h-4 sn-text-muted" />
                {project.archived ? 'Restore project' : 'Archive project'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowProjectMenu(false);
                  openConfirmDelete({ kind: 'project', id: project.id, name: project.name });
                }}
                className="w-full min-h-[44px] px-3 rounded-xl flex items-center gap-2.5 text-[14px] text-rose-600 dark:text-rose-400 hover:bg-rose-500/10"
              >
                <Trash2 className="w-4 h-4" />
                Delete project
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Hero Artwork Card (No Exam Date) */}
      <section
        className="mt-4 rounded-[24px] p-5 sn-glass flex items-center gap-4"
        style={{
          backgroundImage: col.heroBg,
        }}
      >
        <SubjectIcon icon={project.icon} color={project.color} size="lg" />
        <div className="min-w-0 flex-1">
          <h2 className="text-[22px] font-extrabold sn-text truncate">{project.name}</h2>
          <p className="mt-0.5 text-[13px] sn-text-muted">
            {projectTopics.length} {projectTopics.length === 1 ? 'topic' : 'topics'} · {projectFiles.length}{' '}
            {projectFiles.length === 1 ? 'file' : 'files'}
          </p>
        </div>
      </section>

      {/* Topics section */}
      <section className="mt-5">
        <form onSubmit={handleAddTopic} className="flex items-center gap-2">
          <input
            type="text"
            value={topicInput ?? ''}
            onChange={(e) => setTopicInput(e.target.value)}
            placeholder="Add a topic, e.g. Cardiac cycle"
            className="flex-1 h-11 rounded-full sn-glass px-4 text-[14px] sn-text placeholder:opacity-50 focus:outline-none"
          />
          <button
            type="submit"
            aria-label="Add topic"
            className="w-11 h-11 shrink-0 rounded-full sn-glass-pill-active flex items-center justify-center active:scale-95 transition"
          >
            <Plus className="w-5 h-5" />
          </button>
        </form>

        {projectTopics.length > 0 && (
          <div className="mt-3 flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
            <button
              type="button"
              onClick={() => setSelectedTopicId(null)}
              className={`shrink-0 h-8 px-3.5 rounded-full text-[12px] font-semibold transition ${
                selectedTopicId === null ? 'sn-glass-pill-active' : 'sn-glass sn-text-muted'
              }`}
            >
              All topics
            </button>
            {projectTopics.map((t) => {
              const active = selectedTopicId === t.id;
              return (
                <div
                  key={t.id}
                  className={`shrink-0 h-8 pl-3.5 pr-1.5 rounded-full text-[12px] font-semibold flex items-center gap-1.5 transition ${
                    active ? 'sn-glass-pill-active' : 'sn-glass sn-text'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedTopicId(active ? null : t.id)}
                    className="h-full"
                  >
                    {t.name}
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove topic ${t.name}`}
                    onClick={() => deleteTopic(t.id)}
                    className="w-5 h-5 rounded-full flex items-center justify-center opacity-70 hover:opacity-100"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 4 Equal Action Tiles */}
      <section className="mt-5 grid grid-cols-4 gap-2.5">
        <button
          type="button"
          onClick={() => openCreateNotebookSheet(project.id)}
          className="rounded-[20px] sn-glass py-3.5 px-2 flex flex-col items-center gap-2 hover:opacity-90 active:scale-[0.97] transition"
        >
          <BookOpen className="w-5 h-5 text-amber-600 dark:text-amber-400" />
          <span className="text-[12px] font-semibold sn-text">Notebook</span>
        </button>

        <button
          type="button"
          onClick={() => pdfInputRef.current?.click()}
          className="rounded-[20px] sn-glass py-3.5 px-2 flex flex-col items-center gap-2 hover:opacity-90 active:scale-[0.97] transition"
        >
          <FileUp className="w-5 h-5 text-sky-600 dark:text-sky-400" />
          <span className="text-[12px] font-semibold sn-text">PDF</span>
        </button>

        <button
          type="button"
          onClick={() => photoInputRef.current?.click()}
          className="rounded-[20px] sn-glass py-3.5 px-2 flex flex-col items-center gap-2 hover:opacity-90 active:scale-[0.97] transition"
        >
          <ImagePlus className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
          <span className="text-[12px] font-semibold sn-text">Photos</span>
        </button>

        <button
          type="button"
          onClick={() => openScanModal(project.id)}
          className="rounded-[20px] sn-glass py-3.5 px-2 flex flex-col items-center gap-2 hover:opacity-90 active:scale-[0.97] transition"
        >
          <ScanLine className="w-5 h-5 text-rose-600 dark:text-rose-400" />
          <span className="text-[12px] font-semibold sn-text">Scan</span>
        </button>
      </section>

      {/* Content Filter Chips */}
      <div className="mt-5 flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
        {KIND_FILTERS.map((chip) => {
          const active = kindFilter === chip.id;
          return (
            <button
              key={chip.id}
              type="button"
              onClick={() => setKindFilter(chip.id)}
              className={`shrink-0 h-8 px-3.5 rounded-full text-[12px] font-semibold transition ${
                active ? 'sn-glass-pill-active' : 'sn-glass sn-text-muted'
              }`}
            >
              {chip.label}
            </button>
          );
        })}
      </div>

      {/* Files Grid */}
      <section className="mt-5 pb-4">
        <h3 className="text-[18px] font-bold sn-text mb-3">Files</h3>

        {projectFiles.length === 0 ? (
          <div className="rounded-[24px] sn-glass px-4 py-8 text-center text-[13px] sn-text-muted">
            No files yet. Create a notebook or import a PDF or photo.
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
            {projectFiles.map((file) => (
              <CoverTile
                key={file.id}
                file={file}
                project={project}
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
