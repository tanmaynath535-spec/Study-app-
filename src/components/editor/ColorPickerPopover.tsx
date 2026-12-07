import React, { useCallback, useEffect, useRef, useState } from 'react';
import { INK_COLOR_SWATCHES, triggerHaptic } from '../../lib/constants';

const EXTRA_PRESETS = [
  '#EF4444',
  '#F97316',
  '#EAB308',
  '#22C55E',
  '#14B8A6',
  '#3B82F6',
  '#8B5CF6',
  '#EC4899',
  '#475569',
];

function hslToHex(h: number, s: number, l: number): string {
  const sNorm = s / 100;
  const lNorm = l / 100;
  const a = sNorm * Math.min(lNorm, 1 - lNorm);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const color = lNorm - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(255 * color)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`.toUpperCase();
}

function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return { h: 255, s: 90, l: 76 };
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    h *= 60;
  }
  return { h: Math.round(h), s: Math.round(s * 100), l: Math.round(l * 100) };
}

interface ColorPickerPopoverProps {
  color: string;
  label?: string;
  onChange: (nextHex: string) => void;
  onClose?: () => void;
}

export const ColorPickerPopover: React.FC<ColorPickerPopoverProps> = ({
  color,
  label = 'Colour',
  onChange,
  onClose,
}) => {
  const wheelRef = useRef<HTMLCanvasElement | null>(null);
  const draggingRef = useRef(false);
  const initialHsl = hexToHsl(color);
  const [hue, setHue] = useState(initialHsl.h);
  const [sat, setSat] = useState(initialHsl.s);
  const [lightness, setLightness] = useState(Math.max(12, Math.min(92, initialHsl.l || 55)));

  useEffect(() => {
    const parsed = hexToHsl(color);
    setHue(parsed.h);
    setSat(parsed.s);
    setLightness(Math.max(12, Math.min(92, parsed.l)));
  }, [color]);

  // Draw HSL wheel onto canvas
  useEffect(() => {
    const canvas = wheelRef.current;
    if (!canvas) return;
    const size = 148;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const r = (size * dpr) / 2;
    const img = ctx.createImageData(size * dpr, size * dpr);
    const data = img.data;

    for (let y = 0; y < size * dpr; y++) {
      for (let x = 0; x < size * dpr; x++) {
        const dx = x - r;
        const dy = y - r;
        const dist = Math.hypot(dx, dy);
        const idx = (y * size * dpr + x) * 4;
        if (dist <= r) {
          const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
          const h = (angle + 360) % 360;
          const s = Math.min(100, (dist / r) * 100);
          const hex = hslToHex(h, s, lightness);
          data[idx] = parseInt(hex.slice(1, 3), 16);
          data[idx + 1] = parseInt(hex.slice(3, 5), 16);
          data[idx + 2] = parseInt(hex.slice(5, 7), 16);
          data[idx + 3] = dist > r - 1.5 ? Math.round(Math.max(0, (r - dist) / 1.5) * 255) : 255;
        } else {
          data[idx + 3] = 0;
        }
      }
    }
    ctx.putImageData(img, 0, 0);
  }, [lightness]);

  const pickFromWheel = useCallback(
    (clientX: number, clientY: number) => {
      const canvas = wheelRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const r = rect.width / 2;
      const dx = clientX - (rect.left + r);
      const dy = clientY - (rect.top + r);
      const dist = Math.min(r, Math.hypot(dx, dy));
      const h = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
      const s = Math.round((dist / r) * 100);
      setHue(Math.round(h));
      setSat(s);
      onChange(hslToHex(h, s, lightness));
    },
    [lightness, onChange]
  );

  const markerAngle = (hue * Math.PI) / 180;
  const markerRadius = (sat / 100) * 66;
  const markerX = 74 + Math.cos(markerAngle) * markerRadius;
  const markerY = 74 + Math.sin(markerAngle) * markerRadius;

  const allSwatches = Array.from(new Set([...INK_COLOR_SWATCHES, ...EXTRA_PRESETS]));

  return (
    <div
      data-testid="color-picker-popover"
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      className="w-[268px] rounded-[22px] sn-glass-strong p-3.5 space-y-3"
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span
            className="w-5 h-5 rounded-full border border-black/20 dark:border-white/60 shrink-0"
            style={{ backgroundColor: color }}
          />
          <span className="text-[12px] font-semibold sn-text">{label}</span>
          <span className="text-[11px] font-mono sn-text-subtle uppercase">{color}</span>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="text-[11px] font-semibold text-amber-600 dark:text-amber-400 px-2 py-0.5 rounded-full hover:bg-black/10 dark:hover:bg-white/10"
          >
            Done
          </button>
        )}
      </div>

      {/* Custom Colour Wheel */}
      <div className="flex items-center gap-3">
        <div className="relative w-[148px] h-[148px] shrink-0 touch-none select-none">
          <canvas
            ref={wheelRef}
            data-testid="color-wheel-canvas"
            style={{ width: 148, height: 148 }}
            onPointerDown={(e) => {
              e.stopPropagation();
              draggingRef.current = true;
              e.currentTarget.setPointerCapture(e.pointerId);
              pickFromWheel(e.clientX, e.clientY);
            }}
            onPointerMove={(e) => {
              if (!draggingRef.current) return;
              pickFromWheel(e.clientX, e.clientY);
            }}
            onPointerUp={() => {
              draggingRef.current = false;
            }}
            onPointerCancel={() => {
              draggingRef.current = false;
            }}
            className="rounded-full cursor-crosshair block"
          />
          <span
            style={{
              left: markerX - 7,
              top: markerY - 7,
              backgroundColor: color,
            }}
            className="absolute w-3.5 h-3.5 rounded-full border-2 border-white shadow pointer-events-none"
          />
        </div>

        {/* Lightness + native color input */}
        <div className="flex-1 flex flex-col justify-between h-[148px] py-1">
          <div className="space-y-1.5">
            <span className="text-[11px] sn-text-muted block">Brightness</span>
            <input
              type="range"
              aria-label="Color brightness"
              min={12}
              max={92}
              value={Number.isFinite(lightness) ? lightness : 55}
              onChange={(e) => {
                const nextL = Number(e.target.value);
                setLightness(nextL);
                onChange(hslToHex(hue, sat, nextL));
              }}
              className="w-full accent-amber-600 dark:accent-amber-400"
            />
            <span className="text-[10px] sn-text-subtle tabular-nums">{lightness}%</span>
          </div>

          <label className="flex items-center justify-center gap-1.5 h-8 px-2 rounded-xl sn-glass text-[11px] font-medium sn-text cursor-pointer">
            <span>Custom</span>
            <input
              type="color"
              aria-label="Custom system color"
              value={/^#[0-9a-fA-F]{6}$/.test(color) ? color : '#D97706'}
              onChange={(e) => onChange(e.target.value.toUpperCase())}
              className="w-4 h-4 bg-transparent border-0 p-0 cursor-pointer"
            />
          </label>
        </div>
      </div>

      {/* Preset Swatches */}
      <div className="grid grid-cols-9 gap-1.5 pt-2 border-t border-black/10 dark:border-white/[0.1]">
        {allSwatches.map((swatch) => {
          const active = color.toLowerCase() === swatch.toLowerCase();
          return (
            <button
              key={swatch}
              type="button"
              aria-label={`Color ${swatch}`}
              onClick={() => {
                triggerHaptic(5);
                onChange(swatch);
              }}
              className={`w-6 h-6 rounded-full border transition ${
                active ? 'ring-2 ring-amber-500 scale-110 border-white' : 'border-black/20 dark:border-white/25'
              }`}
              style={{ backgroundColor: swatch }}
            />
          );
        })}
      </div>
    </div>
  );
};
