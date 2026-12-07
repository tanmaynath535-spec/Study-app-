import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Calendar,
  Check,
  ChevronDown,
  Clock,
  Hourglass,
  ImagePlus,
  LayoutGrid,
  Pencil,
  Play,
  Plus,
  Pause,
  Quote,
  RotateCcw,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import { loadBlob, readOriginalImageFile, saveBlob } from '../../db/database';
import { STICKY_COLORS, triggerHaptic } from '../../lib/constants';
import { computeShortcutTargetState } from '../../lib/gestures';
import { computeCountdownDays, getWidgetGridSpanClass } from '../../lib/widgets';
import { useAppStore } from '../../store/useAppStore';
import type { HomeWidget, WidgetSize } from '../../types/models';
import { BottomSheet } from '../layout/PortalModal';

interface HomeWidgetsSectionProps {
  customiseMode: boolean;
  onToggleCustomiseMode: () => void;
}

const PhotoFrameContent: React.FC<{ widget: HomeWidget; onPickPhoto: (file: File) => void }> = ({
  widget,
  onPickPhoto,
}) => {
  const [url, setUrl] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let active = true;
    let objUrl: string | null = null;
    if (widget.photoBlobId) {
      void loadBlob(widget.photoBlobId).then((b) => {
        if (!active || !b) return;
        objUrl = URL.createObjectURL(b);
        setUrl(objUrl);
      });
    } else {
      setUrl(null);
    }
    return () => {
      active = false;
      if (objUrl) URL.revokeObjectURL(objUrl);
    };
  }, [widget.photoBlobId]);

  return (
    <div className="w-full h-full flex flex-col justify-between">
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onPickPhoto(f);
          e.target.value = '';
        }}
      />
      {url ? (
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="relative w-full h-24 rounded-[14px] overflow-hidden block group"
          title="Tap to change photo"
        >
          <img src={url} alt={widget.title || 'Photo widget'} className="w-full h-full object-cover" />
        </button>
      ) : (
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="w-full h-24 rounded-[14px] border border-dashed border-black/20 dark:border-white/25 flex flex-col items-center justify-center gap-1 sn-text-muted hover:opacity-80"
        >
          <ImagePlus className="w-5 h-5" />
          <span className="text-[11px] font-medium">Pick photo</span>
        </button>
      )}
    </div>
  );
};

const TimerWidgetContent: React.FC<{ widget: HomeWidget }> = ({ widget }) => {
  const totalSec = Math.max(60, (widget.timerMinutes ?? 25) * 60);
  const [remaining, setRemaining] = useState(totalSec);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    setRemaining(Math.max(60, (widget.timerMinutes ?? 25) * 60));
    setRunning(false);
  }, [widget.timerMinutes]);

  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => {
      setRemaining((prev) => {
        if (prev <= 1) {
          setRunning(false);
          triggerHaptic(20);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [running]);

  const mins = String(Math.floor(remaining / 60)).padStart(2, '0');
  const secs = String(remaining % 60).padStart(2, '0');

  return (
    <div className="flex items-center justify-between gap-2 mt-2">
      <div>
        <p className="text-[28px] font-bold tracking-tight sn-text tabular-nums leading-none">
          {mins}:{secs}
        </p>
        <p className="text-[11px] sn-text-muted mt-1">{widget.title || 'Study Sprint'}</p>
      </div>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          aria-label={running ? 'Pause study timer' : 'Start study timer'}
          onClick={() => setRunning((r) => !r)}
          className="w-9 h-9 rounded-full sn-glass-pill-active flex items-center justify-center active:scale-95 transition"
        >
          {running ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
        </button>
        <button
          type="button"
          aria-label="Reset study timer"
          onClick={() => {
            setRunning(false);
            setRemaining(totalSec);
          }}
          className="w-9 h-9 rounded-full sn-glass sn-text flex items-center justify-center active:scale-95 transition"
        >
          <RotateCcw className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};

export const HomeWidgetsSection: React.FC<HomeWidgetsSectionProps> = ({
  customiseMode,
  onToggleCustomiseMode,
}) => {
  const widgets = useAppStore((s) => s.settings.widgets ?? []);
  const files = useAppStore((s) => s.files);
  const openFile = useAppStore((s) => s.openFile);
  const openCustomiseSheet = useAppStore((s) => s.openCustomiseSheet);
  const updateWidget = useAppStore((s) => s.updateWidget);
  const resizeWidget = useAppStore((s) => s.resizeWidget);
  const reorderWidgets = useAppStore((s) => s.reorderWidgets);
  const deleteWidget = useAppStore((s) => s.deleteWidget);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [editingWidget, setEditingWidget] = useState<HomeWidget | null>(null);
  const [linkedFileMenuOpen, setLinkedFileMenuOpen] = useState(false);
  const [todoDraftById, setTodoDraftById] = useState<Record<string, string>>({});
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  useEffect(() => {
    if (!editingWidget) setLinkedFileMenuOpen(false);
  }, [editingWidget]);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const sorted = [...widgets].sort((a, b) => a.order - b.order);
  const activeFiles = files.filter((f) => !f.archived);

  const nowDate = new Date(nowMs);
  const timeStr = nowDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const dayName = nowDate.toLocaleDateString('en-US', { weekday: 'short' });
  const monthStr = nowDate.toLocaleDateString('en-US', { month: 'short' });
  const dayNum = nowDate.getDate();

  return (
    <section className="mt-7" data-testid="home-widgets-section">
      <div className="flex items-center justify-between mb-3.5">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-full sn-glass flex items-center justify-center sn-text">
            <LayoutGrid className="w-3.5 h-3.5" />
          </div>
          <h2 className="text-[20px] font-bold tracking-tight sn-text">Widgets</h2>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => openCustomiseSheet('widgets')}
            className="h-8 px-3 rounded-full sn-glass text-[12px] font-semibold sn-text flex items-center gap-1 hover:opacity-90"
          >
            <Plus className="w-3.5 h-3.5" />
            Add widget
          </button>
          {widgets.length > 0 && (
            <button
              type="button"
              onClick={onToggleCustomiseMode}
              className={`h-8 px-3 rounded-full text-[12px] font-semibold transition ${
                customiseMode ? 'sn-glass-pill-active' : 'sn-glass sn-text-muted'
              }`}
            >
              {customiseMode ? 'Done' : 'Arrange'}
            </button>
          )}
        </div>
      </div>

      {sorted.length === 0 ? (
        <div className="rounded-[24px] sn-glass p-6 text-center space-y-2.5">
          <p className="text-[14px] font-semibold sn-text">No Home widgets yet</p>
          <p className="text-[12px] sn-text-muted">
            Pin a Clock, Countdown, To-do list, Study timer, Sticky note, or Quick-open shortcut.
          </p>
          <button
            type="button"
            onClick={() => openCustomiseSheet('widgets')}
            className="h-9 px-4 rounded-full sn-glass-pill-active text-[12px] font-semibold"
          >
            Add your first widget
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {sorted.map((w, idx) => {
            const spanCls = getWidgetGridSpanClass(w.size);
            const isSticky = w.kind === 'sticky';

            return (
              <div
                key={w.id}
                data-testid={`home-widget-${w.kind}`}
                draggable={customiseMode}
                onDragStart={() => setDragIndex(idx)}
                onDragOver={(e) => {
                  if (customiseMode) e.preventDefault();
                }}
                onDrop={() => {
                  if (dragIndex !== null && dragIndex !== idx) {
                    void reorderWidgets(dragIndex, idx);
                  }
                  setDragIndex(null);
                }}
                style={
                  isSticky
                    ? { backgroundColor: w.colorHex ?? '#FEF08A', color: '#141518' }
                    : undefined
                }
                className={`${spanCls} rounded-[24px] p-4 flex flex-col justify-between relative transition ${
                  isSticky ? 'shadow-lg border border-black/10' : 'sn-glass'
                } ${customiseMode ? 'ring-1 ring-amber-500/45' : ''}`}
              >
                {/* Header + Quick Edit */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {w.kind === 'clock' && <Clock className="w-3.5 h-3.5 sn-text-muted shrink-0" />}
                    {w.kind === 'date' && <Calendar className="w-3.5 h-3.5 sn-text-muted shrink-0" />}
                    {w.kind === 'sticky' && <StickyNote className="w-3.5 h-3.5 opacity-70 shrink-0" />}
                    {w.kind === 'quote' && <Quote className="w-3.5 h-3.5 sn-text-muted shrink-0" />}
                    {w.kind === 'countdown' && <Hourglass className="w-3.5 h-3.5 sn-text-muted shrink-0" />}
                    {w.kind === 'shortcut' && <BookOpen className="w-3.5 h-3.5 sn-text-muted shrink-0" />}
                    <span
                      className={`text-[11px] font-semibold uppercase tracking-wider truncate ${
                        isSticky ? 'opacity-70' : 'sn-text-subtle'
                      }`}
                    >
                      {w.kind === 'sticky' || w.kind === 'countdown' || w.kind === 'todo'
                        ? w.title || w.kind
                        : w.kind}
                    </span>
                  </div>

                  {customiseMode && (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        aria-label={`Edit ${w.kind} widget`}
                        onClick={() => setEditingWidget(w)}
                        className="w-6 h-6 rounded-full bg-black/15 dark:bg-white/15 flex items-center justify-center"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete ${w.kind} widget`}
                        onClick={() => void deleteWidget(w.id)}
                        className="w-6 h-6 rounded-full bg-rose-500/20 text-rose-600 dark:text-rose-400 flex items-center justify-center"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  )}
                </div>

                {/* Widget Body */}
                <div className="flex-1 flex flex-col justify-center my-1.5">
                  {w.kind === 'clock' && (
                    <div>
                      <p className="text-[28px] font-extrabold tracking-tight sn-text tabular-nums leading-none">
                        {timeStr}
                      </p>
                      <p className="text-[12px] sn-text-muted mt-1">{dayName}, {monthStr} {dayNum}</p>
                    </div>
                  )}

                  {w.kind === 'date' && (
                    <div className="flex items-baseline justify-between">
                      <div>
                        <p className="text-[11px] font-bold uppercase text-amber-600 dark:text-amber-400">
                          {monthStr}
                        </p>
                        <p className="text-[32px] font-extrabold tracking-tight sn-text tabular-nums leading-none">
                          {dayNum}
                        </p>
                      </div>
                      <span className="text-[13px] font-semibold sn-text-muted">{dayName}</span>
                    </div>
                  )}

                  {w.kind === 'sticky' && (
                    <button
                      type="button"
                      onClick={() => setEditingWidget(w)}
                      className="text-left w-full"
                    >
                      <p className="text-[13px] leading-snug font-medium text-[#141518] line-clamp-4 whitespace-pre-wrap">
                        {w.text}
                      </p>
                    </button>
                  )}

                  {w.kind === 'quote' && (
                    <button
                      type="button"
                      onClick={() => setEditingWidget(w)}
                      className="text-left w-full"
                    >
                      <p className="text-[13px] italic sn-text line-clamp-3 leading-snug">
                        “{w.text}”
                      </p>
                      {w.author && (
                        <p className="mt-1 text-[11px] sn-text-muted font-medium">— {w.author}</p>
                      )}
                    </button>
                  )}

                  {w.kind === 'countdown' && (() => {
                    const info = computeCountdownDays(w.targetDate, nowMs);
                    return (
                      <button
                        type="button"
                        onClick={() => setEditingWidget(w)}
                        className="text-left w-full"
                      >
                        <p className="text-[24px] font-extrabold tracking-tight sn-text tabular-nums leading-tight">
                          {info.label}
                        </p>
                        <p className="text-[11px] sn-text-muted truncate mt-0.5">
                          {w.targetDate || 'Tap to pick date'}
                        </p>
                      </button>
                    );
                  })()}

                  {w.kind === 'todo' && (
                    <div className="space-y-1.5">
                      {(w.todos ?? []).slice(0, 4).map((td) => (
                        <button
                          key={td.id}
                          type="button"
                          onClick={() => {
                            const nextTodos = (w.todos ?? []).map((item) =>
                              item.id === td.id ? { ...item, done: !item.done } : item
                            );
                            void updateWidget(w.id, { todos: nextTodos });
                          }}
                          className="w-full flex items-center gap-2 text-left"
                        >
                          <span
                            className={`w-4 h-4 rounded-md border flex items-center justify-center shrink-0 ${
                              td.done
                                ? 'sn-glass-pill-active border-transparent'
                                : 'border-black/25 dark:border-white/30'
                            }`}
                          >
                            {td.done && <Check className="w-3 h-3" strokeWidth={3} />}
                          </span>
                          <span
                            className={`text-[12px] truncate ${
                              td.done ? 'line-through sn-text-subtle' : 'sn-text'
                            }`}
                          >
                            {td.text}
                          </span>
                        </button>
                      ))}
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          const txt = (todoDraftById[w.id] ?? '').trim();
                          if (!txt) return;
                          const next = [
                            ...(w.todos ?? []),
                            { id: `td-${Date.now().toString(36)}`, text: txt, done: false },
                          ];
                          setTodoDraftById((m) => ({ ...m, [w.id]: '' }));
                          void updateWidget(w.id, { todos: next });
                        }}
                        className="flex items-center gap-1 pt-0.5"
                      >
                        <input
                          type="text"
                          value={todoDraftById[w.id] ?? ''}
                          onChange={(e) =>
                            setTodoDraftById((m) => ({ ...m, [w.id]: e.target.value }))
                          }
                          placeholder="Add task…"
                          className="flex-1 min-w-0 h-7 px-2 rounded-lg bg-black/5 dark:bg-white/10 text-[11px] sn-text placeholder:opacity-50 focus:outline-none"
                        />
                        <button
                          type="submit"
                          aria-label="Add todo item"
                          className="w-7 h-7 rounded-lg sn-glass flex items-center justify-center shrink-0"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </form>
                    </div>
                  )}

                  {w.kind === 'photo' && (
                    <PhotoFrameContent
                      widget={w}
                      onPickPhoto={async (file) => {
                        const { blob } = await readOriginalImageFile(file);
                        const blobId = `blob-wgt-${crypto.randomUUID().slice(0, 8)}`;
                        await saveBlob(blobId, blob);
                        await updateWidget(w.id, { photoBlobId: blobId });
                      }}
                    />
                  )}

                  {w.kind === 'timer' && <TimerWidgetContent widget={w} />}

                  {w.kind === 'shortcut' && (() => {
                    const resolved = computeShortcutTargetState(w.shortcutFileId, activeFiles);
                    if (resolved.file) {
                      return (
                        <button
                          type="button"
                          onClick={() => void openFile(resolved.file!.id)}
                          className="text-left w-full"
                        >
                          <p className="text-[14px] font-bold sn-text truncate">
                            {resolved.file.title}
                          </p>
                          <p className="text-[11px] sn-text-muted mt-0.5">
                            Tap to open {resolved.file.kind}
                          </p>
                        </button>
                      );
                    }
                    return (
                      <button
                        type="button"
                        onClick={() => setEditingWidget(w)}
                        className="text-left w-full"
                      >
                        <p className="text-[13px] font-semibold sn-text">
                          {resolved.status === 'missing' ? 'Linked file removed' : 'Choose file'}
                        </p>
                        <p className="text-[11px] sn-text-muted mt-0.5">
                          Tap to link a notebook or PDF
                        </p>
                      </button>
                    );
                  })()}
                </div>

                {/* Customise Resize + Snap-Order Footer */}
                {customiseMode && (
                  <div className="flex items-center justify-between gap-1 pt-2 border-t border-black/10 dark:border-white/10">
                    <div className="flex items-center gap-1">
                      {(['small', 'medium', 'large'] as WidgetSize[]).map((sz) => (
                        <button
                          key={sz}
                          type="button"
                          onClick={() => void resizeWidget(w.id, sz)}
                          className={`px-1.5 h-5 rounded text-[10px] font-bold uppercase ${
                            w.size === sz
                              ? 'bg-black text-white dark:bg-white dark:text-black'
                              : 'bg-black/10 dark:bg-white/15 opacity-75'
                          }`}
                        >
                          {sz[0]}
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        disabled={idx === 0}
                        aria-label="Move widget earlier"
                        onClick={() => void reorderWidgets(idx, idx - 1)}
                        className="w-6 h-5 rounded flex items-center justify-center disabled:opacity-30"
                      >
                        <ArrowLeft className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === sorted.length - 1}
                        aria-label="Move widget later"
                        onClick={() => void reorderWidgets(idx, idx + 1)}
                        className="w-6 h-5 rounded flex items-center justify-center disabled:opacity-30"
                      >
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Top-Level Portal Widget Editor Sheet */}
      <BottomSheet
        open={Boolean(editingWidget)}
        onClose={() => setEditingWidget(null)}
        overlayId="edit-widget-sheet"
        ariaLabel={editingWidget ? `Edit ${editingWidget.kind} widget` : 'Edit widget'}
        testId="edit-widget-sheet"
        header={
          editingWidget && (
            <div className="px-5 pt-2 pb-3 flex items-center justify-between border-b border-black/10 dark:border-white/[0.1]">
              <h3 className="text-[16px] font-bold sn-text capitalize">
                Edit {editingWidget.kind} widget
              </h3>
              <button
                type="button"
                aria-label="Close widget editor"
                onClick={() => setEditingWidget(null)}
                className="w-9 h-9 rounded-full sn-glass flex items-center justify-center sn-text-muted hover:sn-text"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )
        }
      >
        {editingWidget && (
          <div className="p-5 space-y-4">
            {(editingWidget.kind === 'sticky' ||
              editingWidget.kind === 'countdown' ||
              editingWidget.kind === 'todo' ||
              editingWidget.kind === 'timer' ||
              editingWidget.kind === 'shortcut') && (
              <div>
                <label className="text-[12px] font-medium sn-text-muted block mb-1">Title</label>
                <input
                  type="text"
                  value={editingWidget.title ?? ''}
                  onChange={(e) => {
                    const val = e.target.value;
                    setEditingWidget({ ...editingWidget, title: val });
                    void updateWidget(editingWidget.id, { title: val });
                  }}
                  placeholder={editingWidget.kind === 'shortcut' ? 'Shortcut label' : undefined}
                  className="w-full h-11 rounded-xl sn-glass px-3 text-[14px] sn-text focus:outline-none focus:ring-2 focus:ring-amber-500/50"
                />
              </div>
            )}

            {(editingWidget.kind === 'sticky' || editingWidget.kind === 'quote') && (
              <div>
                <label className="text-[12px] font-medium sn-text-muted block mb-1">
                  {editingWidget.kind === 'quote' ? 'Quote text' : 'Note'}
                </label>
                <textarea
                  rows={3}
                  value={editingWidget.text ?? ''}
                  onChange={(e) => {
                    const val = e.target.value;
                    setEditingWidget({ ...editingWidget, text: val });
                    void updateWidget(editingWidget.id, { text: val });
                  }}
                  className="w-full rounded-xl sn-glass p-3 text-[14px] sn-text focus:outline-none focus:ring-2 focus:ring-amber-500/50"
                />
              </div>
            )}

            {editingWidget.kind === 'quote' && (
              <div>
                <label className="text-[12px] font-medium sn-text-muted block mb-1">Author</label>
                <input
                  type="text"
                  value={editingWidget.author ?? ''}
                  onChange={(e) => {
                    const val = e.target.value;
                    setEditingWidget({ ...editingWidget, author: val });
                    void updateWidget(editingWidget.id, { author: val });
                  }}
                  className="w-full h-11 rounded-xl sn-glass px-3 text-[14px] sn-text focus:outline-none focus:ring-2 focus:ring-amber-500/50"
                />
              </div>
            )}

            {editingWidget.kind === 'sticky' && (
              <div>
                <p className="text-[12px] font-medium sn-text-muted mb-2">Sticky colour</p>
                <div className="flex items-center gap-2.5">
                  {STICKY_COLORS.map((c) => (
                    <button
                      key={c.hex}
                      type="button"
                      aria-label={c.label}
                      onClick={() => {
                        setEditingWidget({ ...editingWidget, colorHex: c.hex });
                        void updateWidget(editingWidget.id, { colorHex: c.hex });
                      }}
                      className={`w-9 h-9 rounded-full border ${
                        editingWidget.colorHex === c.hex ? 'ring-2 ring-amber-500 border-white' : 'border-black/20'
                      }`}
                      style={{ backgroundColor: c.hex }}
                    />
                  ))}
                </div>
              </div>
            )}

            {editingWidget.kind === 'countdown' && (
              <div>
                <label className="text-[12px] font-medium sn-text-muted block mb-1">Target date</label>
                <input
                  type="date"
                  value={editingWidget.targetDate ?? ''}
                  onChange={(e) => {
                    const val = e.target.value;
                    setEditingWidget({ ...editingWidget, targetDate: val });
                    void updateWidget(editingWidget.id, { targetDate: val });
                  }}
                  className="w-full h-11 rounded-xl sn-glass px-3 text-[14px] sn-text focus:outline-none focus:ring-2 focus:ring-amber-500/50"
                />
              </div>
            )}

            {editingWidget.kind === 'timer' && (
              <div>
                <label className="text-[12px] font-medium sn-text-muted block mb-1">
                  Minutes ({editingWidget.timerMinutes ?? 25}m)
                </label>
                <input
                  type="range"
                  min={5}
                  max={90}
                  step={5}
                  value={editingWidget.timerMinutes ?? 25}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    setEditingWidget({ ...editingWidget, timerMinutes: val });
                    void updateWidget(editingWidget.id, { timerMinutes: val });
                  }}
                  className="w-full accent-amber-600 dark:accent-amber-400"
                />
              </div>
            )}

            {editingWidget.kind === 'shortcut' && (() => {
              const selectedFile = activeFiles.find((f) => f.id === editingWidget.shortcutFileId);
              const currentLabel = selectedFile
                ? `${selectedFile.title} (${selectedFile.kind})`
                : editingWidget.shortcutFileId
                  ? 'Linked file removed — select another'
                  : 'Latest opened file';
              return (
                <div className="space-y-2">
                  <label className="text-[12px] font-medium sn-text-muted block">Linked file</label>
                  <button
                    type="button"
                    data-testid="shortcut-linked-file-picker"
                    aria-expanded={linkedFileMenuOpen}
                    onClick={() => setLinkedFileMenuOpen((v) => !v)}
                    className="w-full h-11 rounded-xl sn-glass px-3 text-[14px] sn-text flex items-center justify-between gap-2 text-left"
                  >
                    <span className="truncate">{currentLabel}</span>
                    <ChevronDown
                      className={`w-4 h-4 sn-text-muted shrink-0 transition-transform ${
                        linkedFileMenuOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>

                  {linkedFileMenuOpen && (
                    <div
                      role="listbox"
                      aria-label="Linked file options"
                      className="rounded-2xl sn-glass p-1.5 max-h-52 overflow-y-auto overscroll-contain space-y-1"
                    >
                      <button
                        type="button"
                        role="option"
                        aria-selected={!editingWidget.shortcutFileId}
                        onClick={() => {
                          setEditingWidget({ ...editingWidget, shortcutFileId: '' });
                          void updateWidget(editingWidget.id, { shortcutFileId: '' });
                          setLinkedFileMenuOpen(false);
                        }}
                        className={`w-full min-h-[42px] px-3 rounded-xl flex items-center justify-between text-left text-[13px] transition ${
                          !editingWidget.shortcutFileId
                            ? 'sn-glass-pill-active font-semibold'
                            : 'sn-text hover:bg-black/5 dark:hover:bg-white/[0.08]'
                        }`}
                      >
                        <span>Latest opened file</span>
                        {!editingWidget.shortcutFileId && <Check className="w-4 h-4 shrink-0" />}
                      </button>

                      {activeFiles.map((f) => {
                        const selected = editingWidget.shortcutFileId === f.id;
                        return (
                          <button
                            key={f.id}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            onClick={() => {
                              setEditingWidget({ ...editingWidget, shortcutFileId: f.id });
                              void updateWidget(editingWidget.id, { shortcutFileId: f.id });
                              setLinkedFileMenuOpen(false);
                            }}
                            className={`w-full min-h-[42px] px-3 rounded-xl flex items-center justify-between gap-2 text-left text-[13px] transition ${
                              selected
                                ? 'sn-glass-pill-active font-semibold'
                                : 'sn-text hover:bg-black/5 dark:hover:bg-white/[0.08]'
                            }`}
                          >
                            <span className="truncate">
                              {f.title} <span className="opacity-65">({f.kind})</span>
                            </span>
                            {selected && <Check className="w-4 h-4 shrink-0" />}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })()}

            <button
              type="button"
              onClick={() => setEditingWidget(null)}
              className="w-full h-11 rounded-full sn-glass-pill-active text-[14px] font-semibold"
            >
              Done
            </button>
          </div>
        )}
      </BottomSheet>
    </section>
  );
};
