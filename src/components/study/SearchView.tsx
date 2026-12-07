import React, { useEffect, useMemo, useState } from 'react';
import { BookOpen, FileText, Folder, Hash, Plus, Search as SearchIcon, Settings, X } from 'lucide-react';
import { db } from '../../db/database';
import { searchEverything } from '../../lib/searchIndex';
import { useAppStore } from '../../store/useAppStore';
import type { ContentFilterKind, StudyPage } from '../../types/models';

const KIND_FILTERS: { id: ContentFilterKind; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'notebook', label: 'Notebooks' },
  { id: 'pdf', label: 'PDFs' },
  { id: 'photo', label: 'Photos' },
  { id: 'scan', label: 'Scans' },
];

export const SearchView: React.FC = () => {
  const projects = useAppStore((s) => s.projects);
  const topics = useAppStore((s) => s.topics);
  const files = useAppStore((s) => s.files);
  const contentFilter = useAppStore((s) => s.contentFilter);
  const setContentFilter = useAppStore((s) => s.setContentFilter);
  const openProject = useAppStore((s) => s.openProject);
  const openFile = useAppStore((s) => s.openFile);
  const setGlobalAddSheet = useAppStore((s) => s.setGlobalAddSheet);
  const setSettingsModal = useAppStore((s) => s.setSettingsModal);

  const [query, setQuery] = useState('');
  const [pages, setPages] = useState<StudyPage[]>([]);

  useEffect(() => {
    let active = true;
    db.pages.toArray().then((all) => {
      if (active) setPages(all);
    });
    return () => {
      active = false;
    };
  }, [files, projects, topics]);

  const filteredFiles = useMemo(() => {
    if (contentFilter === 'all') return files;
    return files.filter((f) => f.kind === contentFilter);
  }, [files, contentFilter]);

  const results = useMemo(
    () => searchEverything(query, projects, topics, filteredFiles, pages),
    [query, projects, topics, filteredFiles, pages]
  );

  return (
    <div className="mx-auto w-full max-w-4xl px-4 sm:px-6 pt-safe">
      <header className="pt-3 pb-4">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-[30px] font-extrabold tracking-tight sn-text">Search</h1>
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

        <div className="mt-3 relative">
          <SearchIcon className="w-4 h-4 sn-text-subtle absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Projects, topics, PDFs, notes..."
            className="w-full h-12 rounded-full sn-glass pl-11 pr-10 text-[15px] sn-text placeholder:opacity-50 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => setQuery('')}
              className="w-8 h-8 rounded-full flex items-center justify-center sn-text-muted hover:sn-text absolute right-2 top-1/2 -translate-y-1/2"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="mt-3 flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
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

      {!query.trim() ? (
        <div className="mt-10 rounded-[24px] sn-glass px-6 py-10 text-center max-w-md mx-auto">
          <div className="w-12 h-12 rounded-2xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center mx-auto mb-3.5">
            <SearchIcon className="w-6 h-6" />
          </div>
          <h2 className="text-[17px] font-bold sn-text">Search everything</h2>
          <p className="mt-1.5 text-[13px] sn-text-muted leading-relaxed">
            Find projects, topics, PDFs, typed notes, highlights, and scanned text.
          </p>
        </div>
      ) : results.length === 0 ? (
        <div className="mt-8 rounded-[24px] sn-glass px-6 py-8 text-center">
          <p className="text-[15px] font-bold sn-text">No matches for “{query}”</p>
          <p className="mt-1 text-[13px] sn-text-muted">
            Try another keyword, project name, or scanned note phrase.
          </p>
        </div>
      ) : (
        <div className="mt-2 space-y-2.5 pb-4">
          {results.map((hit) => (
            <button
              key={hit.id}
              type="button"
              onClick={() => {
                if (hit.fileId) {
                  void openFile(hit.fileId, hit.pageIndex ?? 0);
                } else if (hit.projectId) {
                  openProject(hit.projectId);
                }
              }}
              className="w-full rounded-[20px] sn-glass p-3.5 flex items-start gap-3 text-left hover:opacity-90 active:scale-[0.99] transition"
            >
              <div className="w-10 h-10 rounded-xl bg-amber-500/15 flex items-center justify-center text-amber-600 dark:text-amber-400 shrink-0 mt-0.5">
                {hit.kind === 'project' ? (
                  <Folder className="w-4 h-4" />
                ) : hit.kind === 'topic' ? (
                  <Hash className="w-4 h-4" />
                ) : hit.kind === 'file' ? (
                  <BookOpen className="w-4 h-4" />
                ) : (
                  <FileText className="w-4 h-4" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-[14px] font-bold sn-text truncate">{hit.title}</p>
                <p className="text-[12px] text-amber-600 dark:text-amber-400 font-medium truncate">
                  {hit.subtitle}
                </p>
                {hit.snippet && (
                  <p className="mt-1 text-[12px] sn-text-muted line-clamp-2">{hit.snippet}</p>
                )}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
