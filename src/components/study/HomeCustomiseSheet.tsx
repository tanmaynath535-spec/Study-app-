import React, { useRef, useState } from 'react';
import { Check, ImagePlus, LayoutGrid, Paintbrush, Plus, Sparkles, X } from 'lucide-react';
import {
  DEFAULT_WALLPAPER,
  normalizeWallpaperConfig,
  WALLPAPER_GRADIENTS,
  WALLPAPER_PRESETS,
  WALLPAPER_SOLIDS,
} from '../../lib/themeWallpaper';
import { WIDGET_CATALOG } from '../../lib/widgets';
import { useAppStore } from '../../store/useAppStore';
import { BottomSheet } from '../layout/PortalModal';

export const HomeCustomiseSheet: React.FC = () => {
  const show = useAppStore((s) => s.showCustomiseSheet);
  const initialTab = useAppStore((s) => s.customiseInitialTab);
  const settings = useAppStore((s) => s.settings);
  const closeCustomiseSheet = useAppStore((s) => s.closeCustomiseSheet);
  const updateWallpaper = useAppStore((s) => s.updateWallpaper);
  const setWallpaperPhoto = useAppStore((s) => s.setWallpaperPhoto);
  const addWidget = useAppStore((s) => s.addWidget);
  const showToast = useAppStore((s) => s.showToast);

  const [tab, setTab] = useState<'wallpaper' | 'widgets'>(initialTab);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const wp = normalizeWallpaperConfig(settings.wallpaper);

  React.useEffect(() => {
    if (show) setTab(initialTab);
  }, [show, initialTab]);

  return (
    <BottomSheet
      open={show}
      onClose={closeCustomiseSheet}
      overlayId="home-customise-sheet"
      ariaLabel="Customise Home"
      testId="home-customise-sheet"
      header={
        <>
          <div className="h-14 px-4 border-b border-black/10 dark:border-white/[0.1] flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Paintbrush className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              <h2 className="text-[16px] font-bold sn-text">Customise Home</h2>
            </div>
            <button
              type="button"
              aria-label="Close customise drawer"
              onClick={closeCustomiseSheet}
              className="min-w-[44px] min-h-[44px] -mr-2 flex items-center justify-center sn-text-muted hover:opacity-80"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="px-4 pt-3 pb-2">
            <div className="grid grid-cols-2 gap-2 p-1 rounded-full sn-glass">
              <button
                type="button"
                onClick={() => setTab('wallpaper')}
                className={`h-9 rounded-full text-[13px] font-semibold flex items-center justify-center gap-1.5 transition ${
                  tab === 'wallpaper' ? 'sn-glass-pill-active' : 'sn-text-muted'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                Wallpaper
              </button>
              <button
                type="button"
                onClick={() => setTab('widgets')}
                className={`h-9 rounded-full text-[13px] font-semibold flex items-center justify-center gap-1.5 transition ${
                  tab === 'widgets' ? 'sn-glass-pill-active' : 'sn-text-muted'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                Add widget
              </button>
            </div>
          </div>
        </>
      }
    >
      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void setWallpaperPhoto(file);
          e.target.value = '';
        }}
      />

      <div className="px-4 py-3 space-y-5">
              {tab === 'wallpaper' ? (
                <>
                  {/* Mode / Photo upload */}
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => void updateWallpaper({ kind: 'coverGlow' })}
                      className={`h-12 rounded-[16px] px-3 flex items-center justify-between text-[13px] font-semibold transition ${
                        wp.kind === 'coverGlow' ? 'sn-glass-pill-active' : 'sn-glass sn-text'
                      }`}
                    >
                      <span>Cover glow (Auto)</span>
                      {wp.kind === 'coverGlow' && <Check className="w-4 h-4" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => photoInputRef.current?.click()}
                      className={`h-12 rounded-[16px] px-3 flex items-center justify-center gap-2 text-[13px] font-semibold transition ${
                        wp.kind === 'photo' ? 'sn-glass-pill-active' : 'sn-glass sn-text'
                      }`}
                    >
                      <ImagePlus className="w-4 h-4" />
                      Phone photo
                    </button>
                  </div>

                  {/* Built-in Wallpaper Presets */}
                  <div>
                    <p className="text-[12px] font-semibold sn-text-muted mb-2">Built-in presets</p>
                    <div className="grid grid-cols-4 gap-2.5">
                      {WALLPAPER_PRESETS.map((preset) => {
                        const active = wp.kind === 'preset' && wp.presetId === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() =>
                              void updateWallpaper({ kind: 'preset', presetId: preset.id })
                            }
                            className="text-center space-y-1"
                          >
                            <div
                              className={`w-full aspect-[3/4] rounded-[16px] overflow-hidden border transition ${
                                active ? 'ring-2 ring-amber-500 border-white' : 'border-black/15 dark:border-white/15'
                              }`}
                            >
                              <img
                                src={preset.url}
                                alt={preset.label}
                                className="w-full h-full object-cover"
                              />
                            </div>
                            <span className="text-[11px] font-medium sn-text-muted block truncate">
                              {preset.label}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Gradients */}
                  <div>
                    <p className="text-[12px] font-semibold sn-text-muted mb-2">Editorial gradients</p>
                    <div className="grid grid-cols-3 gap-2">
                      {WALLPAPER_GRADIENTS.map((g) => {
                        const active = wp.kind === 'gradient' && wp.gradientId === g.id;
                        return (
                          <button
                            key={g.id}
                            type="button"
                            onClick={() =>
                              void updateWallpaper({ kind: 'gradient', gradientId: g.id })
                            }
                            className={`h-14 rounded-[16px] p-2 flex items-end text-left border transition ${
                              active ? 'ring-2 ring-amber-500 border-white' : 'border-black/15 dark:border-white/15'
                            }`}
                            style={{ backgroundImage: g.css }}
                          >
                            <span
                              className={`text-[11px] font-semibold leading-tight ${
                                g.isDarkSurface ? 'text-white' : 'text-[#111317]'
                              }`}
                            >
                              {g.label}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Solid Swatches */}
                  <div>
                    <p className="text-[12px] font-semibold sn-text-muted mb-2">Solid colours</p>
                    <div className="grid grid-cols-6 gap-2.5">
                      {WALLPAPER_SOLIDS.map((s) => {
                        const active =
                          wp.kind === 'solid' &&
                          wp.solidHex?.toUpperCase() === s.hex.toUpperCase();
                        return (
                          <button
                            key={s.id}
                            type="button"
                            aria-label={s.label}
                            onClick={() => void updateWallpaper({ kind: 'solid', solidHex: s.hex })}
                            className={`h-11 rounded-2xl border flex items-center justify-center transition ${
                              active ? 'ring-2 ring-amber-500 border-white' : 'border-black/15 dark:border-white/20'
                            }`}
                            style={{ backgroundColor: s.hex }}
                          >
                            {active && (
                              <Check
                                className={`w-4 h-4 ${s.isDarkSurface ? 'text-white' : 'text-black'}`}
                                strokeWidth={3}
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Dim, Blur, Auto contrast */}
                  <div className="rounded-[20px] sn-glass p-4 space-y-4">
                    <div>
                      <div className="flex items-center justify-between text-[12px] font-semibold sn-text mb-1">
                        <span>Background dim</span>
                        <span className="tabular-nums sn-text-muted">{wp.dim}%</span>
                      </div>
                      <input
                        type="range"
                        aria-label="Wallpaper dim"
                        min={0}
                        max={80}
                        value={wp.dim ?? DEFAULT_WALLPAPER.dim}
                        onChange={(e) => void updateWallpaper({ dim: Number(e.target.value) })}
                        className="w-full accent-amber-600 dark:accent-amber-400"
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between text-[12px] font-semibold sn-text mb-1">
                        <span>Background blur</span>
                        <span className="tabular-nums sn-text-muted">{wp.blur}px</span>
                      </div>
                      <input
                        type="range"
                        aria-label="Wallpaper blur"
                        min={0}
                        max={28}
                        value={wp.blur ?? DEFAULT_WALLPAPER.blur}
                        onChange={(e) => void updateWallpaper({ blur: Number(e.target.value) })}
                        className="w-full accent-amber-600 dark:accent-amber-400"
                      />
                    </div>

                    <label className="flex items-center justify-between cursor-pointer pt-1">
                      <div>
                        <p className="text-[13px] font-semibold sn-text">Auto contrast</p>
                        <p className="text-[11px] sn-text-muted">
                          Keeps all headings &amp; glass text crisp on any wallpaper
                        </p>
                      </div>
                      <input
                        type="checkbox"
                        checked={Boolean(wp.autoContrast)}
                        onChange={(e) => void updateWallpaper({ autoContrast: e.target.checked })}
                        className="w-5 h-5 accent-amber-600 dark:accent-amber-400"
                      />
                    </label>
                  </div>
                </>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pb-4">
                  {WIDGET_CATALOG.map((entry) => (
                    <button
                      key={entry.kind}
                      type="button"
                      onClick={async () => {
                        await addWidget(entry.kind);
                        showToast(`Added ${entry.label} widget`);
                        closeCustomiseSheet();
                      }}
                      className="rounded-[18px] sn-glass p-3.5 text-left flex items-center justify-between gap-3 hover:opacity-90 active:scale-[0.98] transition"
                    >
                      <div className="min-w-0">
                        <p className="text-[14px] font-bold sn-text">{entry.label}</p>
                        <p className="text-[11px] sn-text-muted mt-0.5">{entry.description}</p>
                      </div>
                      <span className="w-8 h-8 rounded-full sn-glass-pill-active flex items-center justify-center shrink-0">
                        <Plus className="w-4 h-4" />
                      </span>
                    </button>
                  ))}
                </div>
              )}
      </div>
    </BottomSheet>
  );
};
