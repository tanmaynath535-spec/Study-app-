import React, { useRef, useState } from 'react';
import { BookOpen, Download, Monitor, Moon, Paintbrush, RotateCcw, ScrollText, Smartphone, Sun, Upload, X } from 'lucide-react';
import { exportFullBackupZip, importFullBackupZip } from '../../db/backup';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { useAppStore } from '../../store/useAppStore';
import type { PageTurnDirection, ReadingMode, ThemeMode } from '../../types/models';
import { BottomSheet } from '../layout/PortalModal';

export const SettingsModal: React.FC = () => {
  const show = useAppStore((s) => s.showSettingsModal);
  const settings = useAppStore((s) => s.settings);
  const setSettingsModal = useAppStore((s) => s.setSettingsModal);
  const setThemeMode = useAppStore((s) => s.setThemeMode);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const openCustomiseSheet = useAppStore((s) => s.openCustomiseSheet);
  const refreshAll = useAppStore((s) => s.refreshAll);
  const resetWorkspace = useAppStore((s) => s.resetWorkspace);
  const showToast = useAppStore((s) => s.showToast);

  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [busy, setBusy] = useState(false);
  const backupInputRef = useRef<HTMLInputElement | null>(null);

  const handleExportBackup = async () => {
    setBusy(true);
    try {
      const zip = await exportFullBackupZip();
      const url = URL.createObjectURL(zip);
      const a = document.createElement('a');
      a.href = url;
      a.download = `studynest-backup-${new Date().toISOString().slice(0, 10)}.zip`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 2500);
      await refreshAll();
      showToast('Backup ZIP exported');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Backup export failed');
    } finally {
      setBusy(false);
    }
  };

  const handleImportBackup = async (file: File) => {
    setBusy(true);
    try {
      const res = await importFullBackupZip(file);
      await refreshAll();
      showToast(`Imported ${res.importedProjects} projects, ${res.importedFiles} files`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Backup import failed');
    } finally {
      setBusy(false);
    }
  };

  const themeOptions: { id: ThemeMode; label: string; Icon: typeof Sun }[] = [
    { id: 'system', label: 'System', Icon: Monitor },
    { id: 'light', label: 'Light', Icon: Sun },
    { id: 'dark', label: 'Dark', Icon: Moon },
  ];

  return (
    <BottomSheet
      open={show}
      onClose={() => setSettingsModal(false)}
      overlayId="settings-modal"
      ariaLabel="Settings"
      testId="settings-modal"
      header={
        <div className="flex items-center justify-between px-5 pt-2 pb-3 border-b border-black/10 dark:border-white/[0.1]">
          <h2 className="text-[18px] font-bold sn-text">Settings</h2>
          <button
            type="button"
            aria-label="Close settings"
            onClick={() => setSettingsModal(false)}
            className="min-w-[44px] min-h-[44px] -mr-2 flex items-center justify-center sn-text-muted hover:opacity-80"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      }
    >
      <input
        ref={backupInputRef}
        type="file"
        accept=".zip"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleImportBackup(file);
          e.target.value = '';
        }}
      />

      <div className="p-5 space-y-4">
              {/* Theme Mode Toggle */}
              <div className="rounded-[18px] sn-glass p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-[14px] font-semibold sn-text">Appearance</p>
                    <p className="text-[12px] sn-text-muted">Matches OS setting or picks Light / Dark</p>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {themeOptions.map(({ id, label, Icon }) => {
                    const active = (settings.themeMode ?? 'system') === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => void setThemeMode(id)}
                        className={`h-10 rounded-full text-[13px] font-semibold flex items-center justify-center gap-1.5 transition ${
                          active ? 'sn-glass-pill-active' : 'sn-glass sn-text-muted'
                        }`}
                      >
                        <Icon className="w-4 h-4" />
                        {label}
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSettingsModal(false);
                    openCustomiseSheet('wallpaper');
                  }}
                  className="w-full h-10 rounded-full sn-glass text-[13px] font-medium sn-text flex items-center justify-center gap-2 hover:opacity-90"
                >
                  <Paintbrush className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                  Wallpaper &amp; Home Widgets
                </button>
              </div>

              {/* Reading & Page Turn Preferences */}
              <div className="rounded-[18px] sn-glass p-4 space-y-3.5" data-testid="settings-reading-section">
                <div>
                  <p className="text-[14px] font-semibold sn-text">Reading &amp; Page Turn</p>
                  <p className="text-[12px] sn-text-muted">
                    Default mode for new files (each file remembers its own choice)
                  </p>
                </div>

                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-medium sn-text">Notebooks</span>
                    <div className="grid grid-cols-2 gap-1.5 w-48">
                      {(
                        [
                          { id: 'pageTurn', label: 'Page turn', Icon: BookOpen },
                          { id: 'scroll', label: 'Scroll', Icon: ScrollText },
                        ] as { id: ReadingMode; label: string; Icon: typeof BookOpen }[]
                      ).map(({ id, label, Icon }) => {
                        const active = (settings.defaultNotebookReadingMode ?? 'pageTurn') === id;
                        return (
                          <button
                            key={id}
                            type="button"
                            aria-pressed={active}
                            data-testid={`settings-nb-mode-${id}`}
                            onClick={() => updateSettings({ defaultNotebookReadingMode: id })}
                            className={`h-8 px-2 rounded-full text-[12px] font-semibold flex items-center justify-center gap-1 transition ${
                              active ? 'sn-glass-pill-active' : 'sn-glass sn-text-muted'
                            }`}
                          >
                            <Icon className="w-3.5 h-3.5" />
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-medium sn-text">PDF &amp; Docs</span>
                    <div className="grid grid-cols-2 gap-1.5 w-48">
                      {(
                        [
                          { id: 'scroll', label: 'Scroll', Icon: ScrollText },
                          { id: 'pageTurn', label: 'Page turn', Icon: BookOpen },
                        ] as { id: ReadingMode; label: string; Icon: typeof BookOpen }[]
                      ).map(({ id, label, Icon }) => {
                        const active = (settings.defaultDocumentReadingMode ?? 'scroll') === id;
                        return (
                          <button
                            key={id}
                            type="button"
                            aria-pressed={active}
                            data-testid={`settings-doc-mode-${id}`}
                            onClick={() => updateSettings({ defaultDocumentReadingMode: id })}
                            className={`h-8 px-2 rounded-full text-[12px] font-semibold flex items-center justify-center gap-1 transition ${
                              active ? 'sn-glass-pill-active' : 'sn-glass sn-text-muted'
                            }`}
                          >
                            <Icon className="w-3.5 h-3.5" />
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-medium sn-text">Turn direction</span>
                    <div className="grid grid-cols-2 gap-1.5 w-48">
                      {(
                        [
                          { id: 'ltr', label: 'Left to Right' },
                          { id: 'rtl', label: 'Right to Left' },
                        ] as { id: PageTurnDirection; label: string }[]
                      ).map(({ id, label }) => {
                        const active = (settings.pageTurnDirection ?? 'ltr') === id;
                        return (
                          <button
                            key={id}
                            type="button"
                            aria-pressed={active}
                            data-testid={`settings-turn-dir-${id}`}
                            onClick={() => updateSettings({ pageTurnDirection: id })}
                            className={`h-8 px-2 rounded-full text-[11px] font-semibold flex items-center justify-center transition ${
                              active ? 'sn-glass-pill-active' : 'sn-glass sn-text-muted'
                            }`}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                <div className="divide-y divide-black/8 dark:divide-white/[0.08] pt-1 border-t border-black/8 dark:border-white/[0.08]">
                  <label className="flex items-center justify-between py-2.5 cursor-pointer">
                    <div>
                      <p className="text-[13px] font-medium sn-text">Soft paper turn sound</p>
                      <p className="text-[11px] sn-text-muted">Subtle paper rustle when flipping pages</p>
                    </div>
                    <input
                      type="checkbox"
                      data-testid="settings-turn-sound-toggle"
                      checked={Boolean(settings.pageTurnSoundEnabled)}
                      onChange={(e) => updateSettings({ pageTurnSoundEnabled: e.target.checked })}
                      className="w-5 h-5 accent-amber-600 dark:accent-amber-400"
                    />
                  </label>

                  <label className="flex items-center justify-between py-2.5 cursor-pointer">
                    <div>
                      <p className="text-[13px] font-medium sn-text">Haptic tick on page turn</p>
                      <p className="text-[11px] sn-text-muted">Gentle pulse as each page lands</p>
                    </div>
                    <input
                      type="checkbox"
                      data-testid="settings-turn-haptics-toggle"
                      checked={settings.pageTurnHapticsEnabled !== false}
                      onChange={(e) => updateSettings({ pageTurnHapticsEnabled: e.target.checked })}
                      className="w-5 h-5 accent-amber-600 dark:accent-amber-400"
                    />
                  </label>

                  <label className="flex items-center justify-between pt-2.5 cursor-pointer">
                    <div>
                      <p className="text-[13px] font-medium sn-text">Performance mode</p>
                      <p className="text-[11px] sn-text-muted">
                        Uses lighter slide transitions instead of 3D page curl
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      data-testid="settings-performance-mode-toggle"
                      checked={Boolean(settings.performanceMode)}
                      onChange={(e) => updateSettings({ performanceMode: e.target.checked })}
                      className="w-5 h-5 accent-amber-600 dark:accent-amber-400"
                    />
                  </label>
                </div>
              </div>

              {/* Editor Input Preferences */}
              <div className="rounded-[18px] sn-glass divide-y divide-black/8 dark:divide-white/[0.08]">
                <label className="flex items-center justify-between p-4 cursor-pointer">
                  <div>
                    <p className="text-[14px] font-medium sn-text">Finger draws by default</p>
                    <p className="text-[12px] sn-text-muted">
                      Off keeps fingers panning when using a stylus
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(settings.fingerDrawsDefault)}
                    onChange={(e) => updateSettings({ fingerDrawsDefault: e.target.checked })}
                    className="w-5 h-5 accent-amber-600 dark:accent-amber-400"
                  />
                </label>

                <label className="flex items-center justify-between p-4 cursor-pointer">
                  <div>
                    <p className="text-[14px] font-medium sn-text">Smart pen shape snap</p>
                    <p className="text-[12px] sn-text-muted">
                      Hold at stroke end to snap lines &amp; circles
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(settings.shapeSnapEnabled)}
                    onChange={(e) => updateSettings({ shapeSnapEnabled: e.target.checked })}
                    className="w-5 h-5 accent-amber-600 dark:accent-amber-400"
                  />
                </label>
              </div>

              {/* Install PWA */}
              {!isInstalled && (isInstallable || isIOS) && (
                <div className="rounded-[18px] sn-glass p-4">
                  {isInstallable ? (
                    <button
                      type="button"
                      onClick={() => void install()}
                      className="w-full h-11 rounded-full sn-glass-pill-active font-semibold text-[14px] flex items-center justify-center gap-2"
                    >
                      <Smartphone className="w-4 h-4" />
                      Install StudyNest Pro
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => setShowIOSGuide((v) => !v)}
                        className="w-full h-11 rounded-full sn-glass sn-text font-medium text-[14px] flex items-center justify-center gap-2"
                      >
                        <Smartphone className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                        Install on iPhone / iPad
                      </button>
                      {showIOSGuide && (
                        <p className="mt-2.5 text-[12px] sn-text-muted leading-relaxed">
                          Tap Share in Safari toolbar, then select Add to Home Screen for full offline access.
                        </p>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* Local-first ZIP Backup */}
              <div className="rounded-[18px] sn-glass p-4 space-y-2.5">
                <p className="text-[13px] font-semibold sn-text">On-device Backup</p>
                <p className="text-[12px] sn-text-muted">
                  All projects, notebooks, PDFs, photos, wallpaper and widgets stay on this device. Export a ZIP backup anytime.
                </p>
                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleExportBackup}
                    className="h-11 rounded-[14px] sn-glass text-[13px] font-semibold sn-text flex items-center justify-center gap-2 active:scale-95 transition"
                  >
                    <Download className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                    Export ZIP
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => backupInputRef.current?.click()}
                    className="h-11 rounded-[14px] sn-glass text-[13px] font-semibold sn-text flex items-center justify-center gap-2 active:scale-95 transition"
                  >
                    <Upload className="w-4 h-4 text-sky-600 dark:text-sky-400" />
                    Restore ZIP
                  </button>
                </div>
              </div>

              {/* Reset */}
              <div className="rounded-[18px] sn-glass p-4">
                {!confirmReset ? (
                  <button
                    type="button"
                    onClick={() => setConfirmReset(true)}
                    className="w-full h-11 rounded-[14px] border border-rose-500/35 text-rose-600 dark:text-rose-400 text-[13px] font-semibold flex items-center justify-center gap-2 hover:bg-rose-500/10"
                  >
                    <RotateCcw className="w-4 h-4" />
                    Reset local workspace
                  </button>
                ) : (
                  <div className="space-y-2">
                    <p className="text-[12px] text-rose-600 dark:text-rose-400 text-center font-medium">
                      This erases all local notebooks, PDFs, and projects on this device.
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setConfirmReset(false)}
                        className="h-10 rounded-[12px] sn-glass text-[13px] sn-text"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmReset(false);
                          void resetWorkspace();
                        }}
                        className="h-10 rounded-[12px] bg-rose-500 text-white font-semibold text-[13px]"
                      >
                        Confirm Reset
                      </button>
                    </div>
                  </div>
                )}
              </div>
      </div>
    </BottomSheet>
  );
};
