import React, { useEffect, useRef, useState } from 'react';
import { ImagePlus, Paintbrush, X } from 'lucide-react';
import {
  DEFAULT_WALLPAPER,
  normalizeHex,
  normalizeWallpaperConfig,
  WALLPAPER_GRADIENTS,
} from '../../lib/themeWallpaper';
import { useAppStore } from '../../store/useAppStore';
import { BottomSheet } from '../layout/PortalModal';

const isValidHexColor = (value: string): boolean =>
  /^#?(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value.trim());

export const WallpaperSheet: React.FC = () => {
  const show = useAppStore((s) => s.showWallpaperSheet);
  const settings = useAppStore((s) => s.settings);
  const closeWallpaperSheet = useAppStore((s) => s.closeWallpaperSheet);
  const updateWallpaper = useAppStore((s) => s.updateWallpaper);
  const setWallpaperPhoto = useAppStore((s) => s.setWallpaperPhoto);

  const [solidHexDraft, setSolidHexDraft] = useState('');
  const [hexInputError, setHexInputError] = useState(false);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const wp = normalizeWallpaperConfig(settings.wallpaper);
  const selectedSolidHex = normalizeHex(wp.solidHex, '#0F1114');

  useEffect(() => {
    setSolidHexDraft(selectedSolidHex);
    setHexInputError(false);
  }, [selectedSolidHex]);

  const commitSolidColor = (hex: string) => {
    const normalized = normalizeHex(hex, '#0F1114');
    setSolidHexDraft(normalized);
    setHexInputError(false);
    void updateWallpaper({ kind: 'solid', solidHex: normalized });
  };

  return (
    <BottomSheet
      open={show}
      onClose={closeWallpaperSheet}
      overlayId="wallpaper-sheet"
      ariaLabel="Wallpaper"
      testId="wallpaper-sheet"
      header={
        <div className="h-14 px-4 border-b border-black/10 dark:border-white/[0.1] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Paintbrush className="w-4 h-4 text-amber-600 dark:text-amber-400" />
            <h2 className="text-[16px] font-bold sn-text">Wallpaper</h2>
          </div>
          <button
            type="button"
            aria-label="Close wallpaper drawer"
            onClick={closeWallpaperSheet}
            className="min-w-[44px] min-h-[44px] -mr-2 flex items-center justify-center sn-text-muted hover:opacity-80"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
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
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => photoInputRef.current?.click()}
            className={`h-12 rounded-[16px] px-3 flex items-center justify-center gap-2 text-[13px] font-semibold transition ${
              wp.kind === 'photo' ? 'sn-glass-pill-active' : 'sn-glass sn-text'
            }`}
          >
            <ImagePlus className="w-4 h-4" />
            Change photo
          </button>

          <div
            className={`min-h-12 rounded-[16px] px-3 flex items-center gap-2 transition ${
              wp.kind === 'solid' ? 'sn-glass-pill-active' : 'sn-glass sn-text'
            }`}
          >
            <input
              type="color"
              aria-label="Choose solid wallpaper color"
              value={selectedSolidHex}
              onChange={(e) => commitSolidColor(e.target.value)}
              className="w-8 h-8 shrink-0 rounded-full border-0 bg-transparent p-0 cursor-pointer"
            />
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-semibold">Solid color</p>
              <input
                type="text"
                aria-label="Solid wallpaper hex color"
                aria-invalid={hexInputError}
                value={solidHexDraft}
                placeholder="#0F1114"
                onChange={(e) => {
                  setSolidHexDraft(e.target.value);
                  setHexInputError(false);
                }}
                onBlur={() => {
                  if (isValidHexColor(solidHexDraft)) {
                    commitSolidColor(solidHexDraft);
                  } else {
                    setHexInputError(true);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.currentTarget.blur();
                  }
                }}
                className="w-full bg-transparent text-[11px] sn-text-muted outline-none"
              />
            </div>
          </div>
        </div>
        {hexInputError && (
          <p className="text-[11px] text-rose-600 dark:text-rose-400" role="alert">
            Enter a 3- or 6-digit hex color.
          </p>
        )}

        <div>
          <p className="text-[12px] font-semibold sn-text-muted mb-2">Editorial gradients</p>
          <div className="grid grid-cols-3 gap-2">
            {WALLPAPER_GRADIENTS.map((gradient) => {
              const active = wp.kind === 'gradient' && wp.gradientId === gradient.id;
              return (
                <button
                  key={gradient.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() =>
                    void updateWallpaper({ kind: 'gradient', gradientId: gradient.id })
                  }
                  className={`h-14 rounded-[16px] p-2 flex items-end text-left border transition ${
                    active
                      ? 'ring-2 ring-amber-500 border-white'
                      : 'border-black/15 dark:border-white/15'
                  }`}
                  style={{ backgroundImage: gradient.css }}
                >
                  <span
                    className={`text-[11px] font-semibold leading-tight ${
                      gradient.isDarkSurface ? 'text-white' : 'text-[#111317]'
                    }`}
                  >
                    {gradient.label}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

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
      </div>
    </BottomSheet>
  );
};
