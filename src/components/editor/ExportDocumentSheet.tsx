import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Download,
  Eye,
  FileArchive,
  FileText,
  FolderDown,
  Loader2,
  Share2,
  Sparkles,
  X,
} from 'lucide-react';
import {
  exportStudyFile,
  generateExportPreviewPages,
  getExportCapability,
  saveBlobToUserDevice,
  type ExportFormatChoice,
  type ExportPreviewPageItem,
  type ExportQuality,
} from '../../lib/nativeExport';
import { useAppStore } from '../../store/useAppStore';
import type { StudyFile, StudyPage } from '../../types/models';
import { ErrorBoundary } from '../ErrorBoundary';
import { BottomSheet } from '../layout/PortalModal';

interface ExportDocumentSheetProps {
  open: boolean;
  file: StudyFile | null;
  pages: StudyPage[];
  initialTryShare?: boolean;
  onBeforeExport?: () => Promise<void>;
  onClose: () => void;
}

const QUALITY_OPTIONS: { id: ExportQuality; label: string; desc: string }[] = [
  { id: 'high', label: 'High', desc: 'Original resolution & maximum clarity' },
  { id: 'standard', label: 'Standard', desc: 'Sharp print quality, balanced file size' },
  { id: 'compressed', label: 'Compact', desc: 'Smaller size for fast sharing' },
];

export const ExportDocumentSheet: React.FC<ExportDocumentSheetProps> = ({
  open,
  file,
  pages,
  initialTryShare = false,
  onBeforeExport,
  onClose,
}) => {
  const showToast = useAppStore((s) => s.showToast);

  const cap = useMemo(() => (file ? getExportCapability(file) : null), [file]);

  const [formatChoice, setFormatChoice] = useState<ExportFormatChoice>('original');
  const [quality, setQuality] = useState<ExportQuality>('high');
  const [busy, setBusy] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [progressStage, setProgressStage] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [previews, setPreviews] = useState<ExportPreviewPageItem[]>([]);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [selectedPreviewIdx, setSelectedPreviewIdx] = useState<number | null>(null);
  const previewUrlsRef = useRef<string[]>([]);

  useEffect(() => {
    if (open && cap) {
      setFormatChoice(cap.defaultChoice);
      setQuality('high');
      setBusy(false);
      setProgressPct(0);
      setProgressStage('');
      setErrorMsg(null);
      setSelectedPreviewIdx(null);
    }
  }, [open, cap]);

  // Generate actual Export Preview pages whenever the sheet opens or quality changes
  useEffect(() => {
    const revokeCurrent = () => {
      for (const u of previewUrlsRef.current) {
        URL.revokeObjectURL(u);
      }
      previewUrlsRef.current = [];
    };

    if (!open || !file || pages.length === 0) {
      revokeCurrent();
      setPreviews([]);
      return;
    }

    let cancelled = false;
    setPreviewLoading(true);

    const timer = window.setTimeout(() => {
      void generateExportPreviewPages(file, pages, quality, 6)
        .then((items) => {
          if (cancelled) {
            for (const it of items) URL.revokeObjectURL(it.url);
            return;
          }
          revokeCurrent();
          previewUrlsRef.current = items.map((it) => it.url);
          setPreviews(items);
          setPreviewLoading(false);
        })
        .catch(() => {
          if (!cancelled) {
            setPreviewLoading(false);
          }
        });
    }, 120);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      revokeCurrent();
    };
  }, [open, file, pages, quality]);

  if (!file || !cap) return null;

  const formatOptions: {
    id: ExportFormatChoice;
    title: string;
    subtitle: string;
    Icon: React.FC<{ className?: string }>;
  }[] = cap.isLegacyOrSpreadsheet
    ? [
        {
          id: 'pdf',
          title: 'PDF with all edits (recommended)',
          subtitle: 'Looks identical with handwriting, highlights & inserted pages',
          Icon: FileText,
        },
        {
          id: 'original_plus_pdf',
          title: `Original ${cap.originalExtension} + separate annotations PDF`,
          subtitle: 'ZIP containing your untouched original file plus annotated PDF',
          Icon: FileArchive,
        },
        {
          id: 'images_zip',
          title: 'Images (ZIP)',
          subtitle: `${pages.length} ${pages.length === 1 ? 'page' : 'pages'} rendered as PNG/JPEG`,
          Icon: FileArchive,
        },
      ]
    : [
        ...(cap.originalFormat !== 'notebook' && cap.originalFormat !== 'scan'
          ? [
              {
                id: 'original' as const,
                title: `Same as original (${cap.originalFormatLabel})`,
                subtitle:
                  cap.originalFormat === 'docx'
                    ? 'Preserves Word styles, themes & tables with edits + new pages'
                    : cap.originalFormat === 'pptx'
                      ? 'Preserves PowerPoint deck theme & layouts with edits + slides'
                      : cap.originalFormat === 'pdf'
                        ? 'Vector PDF preserving text, diagrams & all edits'
                        : 'Keeps original quality & format',
                Icon: Sparkles,
              },
            ]
          : []),
        ...(cap.originalFormat !== 'pdf'
          ? [
              {
                id: 'pdf' as const,
                title: 'PDF (.pdf)',
                subtitle: 'Universal vector PDF with all ink, text, shapes & inserted pages',
                Icon: FileText,
              },
            ]
          : []),
        {
          id: 'images_zip' as const,
          title: 'Images (ZIP)',
          subtitle: `${pages.length} ${pages.length === 1 ? 'page' : 'pages'} rendered as high-res images`,
          Icon: FileArchive,
        },
      ];

  const handleRunExport = async (mode: 'download' | 'share') => {
    if (busy) return;
    setBusy(true);
    setErrorMsg(null);
    setProgressPct(5);
    setProgressStage('Saving recent edits…');

    try {
      if (onBeforeExport) await onBeforeExport();
      const result = await exportStudyFile({
        file,
        pages,
        formatChoice,
        quality,
        onProgress: (pct, stage) => {
          setProgressPct(pct);
          setProgressStage(stage);
        },
      });

      if (result.verification?.warningMessage) {
        showToast(result.verification.warningMessage);
      }

      if (mode === 'share' && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        try {
          const shareFile = new File([result.blob], result.filename, { type: result.mimeType });
          if (!navigator.canShare || navigator.canShare({ files: [shareFile] })) {
            await navigator.share({ title: file.title, files: [shareFile] });
            showToast(`Shared ${result.filename}`);
            onClose();
            return;
          }
        } catch (shareErr) {
          if (shareErr instanceof Error && shareErr.name === 'AbortError') {
            setBusy(false);
            return;
          }
        }
      }

      const saveState = await saveBlobToUserDevice(result.blob, result.filename);
      if (saveState === 'cancelled') {
        setBusy(false);
        return;
      }
      showToast(
        saveState === 'saved'
          ? `Saved ${result.filename} to Files`
          : `Exported ${result.filename}`
      );
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Export failed');
      setBusy(false);
    }
  };

  const hasPreviewWarning = previews.some((p) => p.hasBlackWarning);
  const enlargedPreview =
    selectedPreviewIdx !== null ? previews[selectedPreviewIdx] ?? null : null;

  return (
    <BottomSheet
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      overlayId="export-document-sheet"
      ariaLabel="Export Document"
      testId="export-document-sheet"
      zIndexClass="z-[150]"
      maxWidthClass="sm:max-w-lg"
      header={
        <div className="h-14 px-4 border-b border-black/10 dark:border-white/[0.1] flex items-center justify-between">
          <button
            type="button"
            disabled={busy}
            aria-label="Close export sheet"
            onClick={onClose}
            className="min-w-[44px] min-h-[44px] -ml-2 flex items-center justify-center sn-text-muted hover:opacity-80 disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
          <div className="text-center min-w-0 px-2">
            <h2 className="text-[16px] font-semibold sn-text truncate">Export &amp; Share</h2>
            <p className="text-[11px] sn-text-muted truncate">
              {file.title} · {pages.length} {pages.length === 1 ? 'page' : 'pages'}
            </p>
          </div>
          <div className="w-10" />
        </div>
      }
    >
      <ErrorBoundary variant="inline" label="Export preview">
        <div className="p-4 space-y-4">
          {cap.warningMessage && (
            <div
              data-testid="export-format-warning"
              className="rounded-[18px] bg-amber-500/15 border border-amber-500/35 p-3.5 flex items-start gap-3"
            >
              <AlertTriangle className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
              <p className="text-[12px] leading-relaxed sn-text">{cap.warningMessage}</p>
            </div>
          )}

          {/* Export Preview Strip */}
          <div data-testid="export-preview-section" className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-[11px] font-semibold uppercase tracking-wider sn-text-subtle flex items-center gap-1.5">
                <Eye className="w-3.5 h-3.5" />
                Export Preview
              </p>
              {previewLoading ? (
                <span className="text-[11px] sn-text-muted flex items-center gap-1">
                  <Loader2 className="w-3 h-3 animate-spin" /> Rendering…
                </span>
              ) : previews.length > 0 ? (
                <span
                  data-testid="export-preview-status"
                  className={`text-[11px] font-medium flex items-center gap-1 ${
                    hasPreviewWarning
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-emerald-600 dark:text-emerald-400'
                  }`}
                >
                  {hasPreviewWarning ? (
                    <>
                      <AlertTriangle className="w-3 h-3" /> Check pages
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-3 h-3" /> Looks clean
                    </>
                  )}
                </span>
              ) : null}
            </div>

            {enlargedPreview ? (
              <div className="rounded-[18px] sn-glass p-2.5 space-y-2">
                <div className="flex items-center justify-between px-1">
                  <span className="text-[12px] font-semibold sn-text">
                    Page {enlargedPreview.pageNumber} preview
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedPreviewIdx(null)}
                    className="h-7 px-2.5 rounded-full sn-glass text-[11px] font-medium sn-text"
                  >
                    Back to strip
                  </button>
                </div>
                <div className="rounded-xl overflow-hidden bg-white border border-black/10 max-h-60 flex items-center justify-center">
                  <img
                    src={enlargedPreview.url}
                    alt={`Export preview page ${enlargedPreview.pageNumber}`}
                    className="max-h-60 w-auto object-contain"
                  />
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar">
                {previewLoading && previews.length === 0 ? (
                  <div className="w-full h-24 rounded-2xl sn-glass flex items-center justify-center text-[12px] sn-text-muted gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" /> Generating preview…
                  </div>
                ) : (
                  previews.map((item, idx) => (
                    <button
                      key={item.pageIndex}
                      type="button"
                      data-testid={`export-preview-thumb-${item.pageNumber}`}
                      onClick={() => setSelectedPreviewIdx(idx)}
                      className="shrink-0 w-20 rounded-xl overflow-hidden border border-black/15 dark:border-white/20 bg-white shadow-sm hover:scale-[1.03] transition text-left"
                      title={`Inspect page ${item.pageNumber}`}
                    >
                      <div className="h-24 w-full bg-white flex items-center justify-center overflow-hidden">
                        <img
                          src={item.url}
                          alt={`Preview page ${item.pageNumber}`}
                          className="w-full h-full object-contain"
                        />
                      </div>
                      <div className="px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 bg-slate-100 flex items-center justify-between">
                        <span>P.{item.pageNumber}</span>
                        {item.hasBlackWarning && (
                          <AlertTriangle className="w-2.5 h-2.5 text-amber-600" />
                        )}
                      </div>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>

          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider sn-text-subtle mb-2">
              Format
            </p>
            <div className="space-y-2">
              {formatOptions.map(({ id, title, subtitle, Icon }) => {
                const active = formatChoice === id;
                return (
                  <button
                    key={id}
                    type="button"
                    disabled={busy}
                    data-testid={`export-format-${id}`}
                    onClick={() => setFormatChoice(id)}
                    className={`w-full min-h-[58px] px-3.5 py-2.5 rounded-[18px] flex items-center gap-3 text-left transition ${
                      active ? 'sn-glass-pill-active ring-1 ring-amber-500' : 'sn-glass sn-text hover:bg-black/5 dark:hover:bg-white/[0.08]'
                    }`}
                  >
                    <div className="w-9 h-9 rounded-xl bg-amber-500/15 flex items-center justify-center text-amber-600 dark:text-amber-400 shrink-0">
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-[14px] font-semibold truncate">{title}</p>
                      <p className="text-[11px] opacity-75 truncate">{subtitle}</p>
                    </div>
                    {active && <Check className="w-4 h-4 text-amber-500 shrink-0" />}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider sn-text-subtle mb-2">
              Quality
            </p>
            <div className="grid grid-cols-3 gap-2">
              {QUALITY_OPTIONS.map((q) => {
                const active = quality === q.id;
                return (
                  <button
                    key={q.id}
                    type="button"
                    disabled={busy}
                    data-testid={`export-quality-${q.id}`}
                    onClick={() => setQuality(q.id)}
                    className={`rounded-[16px] py-2.5 px-2 text-center transition ${
                      active ? 'sn-glass-pill-active ring-1 ring-amber-500' : 'sn-glass sn-text'
                    }`}
                  >
                    <p className="text-[13px] font-semibold">{q.label}</p>
                    <p className="text-[10px] opacity-75 line-clamp-1 mt-0.5">{q.desc}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {busy && (
            <div data-testid="export-progress-box" className="rounded-[18px] sn-glass p-3.5 space-y-2">
              <div className="flex items-center justify-between text-[12px] sn-text font-medium">
                <span>{progressStage || 'Exporting…'}</span>
                <span className="tabular-nums">{progressPct}%</span>
              </div>
              <div className="h-2 rounded-full bg-black/10 dark:bg-white/15 overflow-hidden">
                <div
                  className="h-full bg-amber-500 transition-all duration-150"
                  style={{ width: `${Math.max(4, progressPct)}%` }}
                />
              </div>
            </div>
          )}

          {errorMsg && (
            <p className="text-[12px] text-rose-500 px-1">{errorMsg}</p>
          )}

          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              disabled={busy}
              data-testid="export-confirm-download"
              onClick={() => void handleRunExport(initialTryShare ? 'share' : 'download')}
              className="h-12 rounded-2xl bg-amber-500 text-slate-950 font-bold text-[14px] flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {initialTryShare ? <Share2 className="w-4 h-4" /> : <Download className="w-4 h-4" />}
              {initialTryShare ? 'Export & Share' : 'Save / Download'}
            </button>

            <button
              type="button"
              disabled={busy}
              data-testid="export-confirm-secondary"
              onClick={() => void handleRunExport(initialTryShare ? 'download' : 'share')}
              className="h-12 rounded-2xl sn-glass sn-text font-semibold text-[14px] flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {initialTryShare ? <FolderDown className="w-4 h-4" /> : <Share2 className="w-4 h-4" />}
              {initialTryShare ? 'Save to Files' : 'Share'}
            </button>
          </div>
        </div>
      </ErrorBoundary>
    </BottomSheet>
  );
};
