import type { AppSettings, ThemeMode, WallpaperConfig } from '../types/models';

export const WALLPAPER_DEFAULT_DIM = 16;

export interface WallpaperPresetDef {
  id: string;
  label: string;
  url: string;
  isDarkSurface: boolean;
  dominantHex: string;
}

export interface WallpaperSolidDef {
  id: string;
  label: string;
  hex: string;
  isDarkSurface: boolean;
}

export interface WallpaperGradientDef {
  id: string;
  label: string;
  css: string;
  baseHex: string;
  isDarkSurface: boolean;
}

export const WALLPAPER_PRESETS: WallpaperPresetDef[] = [
  {
    id: 'sage-botanical',
    label: 'Sage Linen',
    url: '/src/assets/images/sage_botanical_1796458133374.jpg',
    isDarkSurface: false,
    dominantHex: '#6B9080',
  },
  {
    id: 'warm-terracotta',
    label: 'Warm Clay',
    url: '/src/assets/images/warm_terracotta_1796458134022.jpg',
    isDarkSurface: true,
    dominantHex: '#B45309',
  },
  {
    id: 'basalt-dusk',
    label: 'Basalt Dusk',
    url: '/src/assets/images/basalt_dusk_1796458134793.jpg',
    isDarkSurface: true,
    dominantHex: '#334155',
  },
  {
    id: 'alabaster-paper',
    label: 'Alabaster Sand',
    url: '/src/assets/images/alabaster_paper_1796458134622.jpg',
    isDarkSurface: false,
    dominantHex: '#D6D0C4',
  },
];

export const WALLPAPER_SOLIDS: WallpaperSolidDef[] = [
  { id: 'obsidian', label: 'Obsidian Ink', hex: '#0F1114', isDarkSurface: true },
  { id: 'espresso', label: 'Warm Espresso', hex: '#1B1613', isDarkSurface: true },
  { id: 'forest-slate', label: 'Forest Slate', hex: '#111B18', isDarkSurface: true },
  { id: 'ivory-stone', label: 'Ivory Stone', hex: '#F3EFE6', isDarkSurface: false },
  { id: 'oatmeal', label: 'Oatmeal Linen', hex: '#EBE5D9', isDarkSurface: false },
  { id: 'soft-graphite', label: 'Charcoal', hex: '#1F2329', isDarkSurface: true },
];

export const WALLPAPER_GRADIENTS: WallpaperGradientDef[] = [
  {
    id: 'sunset-clay',
    label: 'Amber & Clay',
    css: 'radial-gradient(circle at 20% 15%, #7C2D12 0%, #271510 52%, #110F10 100%)',
    baseHex: '#7C2D12',
    isDarkSurface: true,
  },
  {
    id: 'midnight-pine',
    label: 'Midnight Pine',
    css: 'radial-gradient(circle at 75% 18%, #1E3A34 0%, #10201D 52%, #0B1110 100%)',
    baseHex: '#1E3A34',
    isDarkSurface: true,
  },
  {
    id: 'deep-petrol',
    label: 'Coastal Slate',
    css: 'radial-gradient(circle at 25% 12%, #1E3A4C 0%, #111D26 55%, #0B1014 100%)',
    baseHex: '#1E3A4C',
    isDarkSurface: true,
  },
  {
    id: 'warm-dune',
    label: 'Warm Dune',
    css: 'radial-gradient(circle at 22% 16%, #F6E6D1 0%, #EAE0D2 54%, #DDD2C3 100%)',
    baseHex: '#EADBC8',
    isDarkSurface: false,
  },
  {
    id: 'sage-mist',
    label: 'Sage Mist',
    css: 'radial-gradient(circle at 78% 18%, #D9EAE0 0%, #E7EFEA 52%, #DCE5DF 100%)',
    baseHex: '#D9EAE0',
    isDarkSurface: false,
  },
  {
    id: 'pearl-silk',
    label: 'Pearl Linen',
    css: 'radial-gradient(circle at 50% 12%, #FAF8F5 0%, #EFECE6 55%, #E4E0D8 100%)',
    baseHex: '#EFECE6',
    isDarkSurface: false,
  },
];

export const DEFAULT_WALLPAPER: WallpaperConfig = {
  kind: 'coverGlow',
  dim: WALLPAPER_DEFAULT_DIM,
  blur: 0,
  autoContrast: true,
};

export function normalizeWallpaperConfig(wp?: Partial<WallpaperConfig> | null): WallpaperConfig {
  return {
    kind: wp?.kind ?? DEFAULT_WALLPAPER.kind,
    presetId: wp?.presetId,
    solidHex: wp?.solidHex,
    gradientId: wp?.gradientId,
    blobId: wp?.blobId,
    dim: typeof wp?.dim === 'number' && Number.isFinite(wp.dim) ? wp.dim : DEFAULT_WALLPAPER.dim,
    blur: typeof wp?.blur === 'number' && Number.isFinite(wp.blur) ? wp.blur : DEFAULT_WALLPAPER.blur,
    autoContrast:
      typeof wp?.autoContrast === 'boolean' ? wp.autoContrast : DEFAULT_WALLPAPER.autoContrast,
  };
}

export function normalizeAppSettings(
  row: Partial<AppSettings> | null | undefined,
  defaults: AppSettings
): AppSettings {
  const src = row ?? {};
  return {
    id: 'app',
    schemaVersion:
      typeof src.schemaVersion === 'number' && Number.isFinite(src.schemaVersion)
        ? src.schemaVersion
        : defaults.schemaVersion,
    themeMode: src.themeMode ?? defaults.themeMode,
    wallpaper: normalizeWallpaperConfig(src.wallpaper ?? defaults.wallpaper),
    widgets: Array.isArray(src.widgets) ? src.widgets : defaults.widgets ?? [],
    miniBarDismissedFileId:
      src.miniBarDismissedFileId !== undefined
        ? src.miniBarDismissedFileId
        : defaults.miniBarDismissedFileId ?? null,
    fingerDrawsDefault:
      typeof src.fingerDrawsDefault === 'boolean'
        ? src.fingerDrawsDefault
        : Boolean(defaults.fingerDrawsDefault),
    shapeSnapEnabled:
      typeof src.shapeSnapEnabled === 'boolean'
        ? src.shapeSnapEnabled
        : Boolean(defaults.shapeSnapEnabled),
    lastColor: typeof src.lastColor === 'string' && src.lastColor ? src.lastColor : defaults.lastColor,
    lastPenWidth:
      typeof src.lastPenWidth === 'number' && Number.isFinite(src.lastPenWidth)
        ? src.lastPenWidth
        : defaults.lastPenWidth,
    defaultNotebookReadingMode:
      src.defaultNotebookReadingMode === 'scroll' || src.defaultNotebookReadingMode === 'pageTurn'
        ? src.defaultNotebookReadingMode
        : defaults.defaultNotebookReadingMode ?? 'pageTurn',
    defaultDocumentReadingMode:
      src.defaultDocumentReadingMode === 'scroll' || src.defaultDocumentReadingMode === 'pageTurn'
        ? src.defaultDocumentReadingMode
        : defaults.defaultDocumentReadingMode ?? 'scroll',
    pageTurnDirection:
      src.pageTurnDirection === 'rtl' || src.pageTurnDirection === 'ltr'
        ? src.pageTurnDirection
        : defaults.pageTurnDirection ?? 'ltr',
    pageTurnSoundEnabled:
      typeof src.pageTurnSoundEnabled === 'boolean'
        ? src.pageTurnSoundEnabled
        : Boolean(defaults.pageTurnSoundEnabled),
    pageTurnHapticsEnabled:
      typeof src.pageTurnHapticsEnabled === 'boolean'
        ? src.pageTurnHapticsEnabled
        : defaults.pageTurnHapticsEnabled ?? true,
    performanceMode:
      typeof src.performanceMode === 'boolean'
        ? src.performanceMode
        : Boolean(defaults.performanceMode),
  };
}

export function resolveIsDark(themeMode: ThemeMode | undefined, osPrefersDark: boolean): boolean {
  if (themeMode === 'dark') return true;
  if (themeMode === 'light') return false;
  return osPrefersDark;
}

export function normalizeHex(hex: string | undefined, fallback = '#D97706'): string {
  if (!hex || typeof hex !== 'string') return fallback;
  const trimmed = hex.trim();
  const match = trimmed.match(/^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
  if (!match) return fallback;
  const raw = match[1];
  if (raw.length === 3) {
    return `#${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}`.toUpperCase();
  }
  return `#${raw}`.toUpperCase();
}

export function hexToRgbTuple(hex: string): [number, number, number] {
  const clean = normalizeHex(hex).slice(1);
  const n = parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function hexLuminance(hex: string): number {
  const [r, g, b] = hexToRgbTuple(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Samples average rich chromatic color from RGBA pixels (avoiding pure black/white extremes)
 * to create the music-app ambient cover glow.
 */
export function extractDominantHexFromPixels(rgba: Uint8ClampedArray): string {
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let weightSum = 0;

  for (let i = 0; i < rgba.length; i += 16) {
    const a = rgba[i + 3];
    if (a < 120) continue;
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const sat = max === 0 ? 0 : (max - min) / max;
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    // Favor saturated mid-tones so white paper or dark text doesn't wash out cover color
    const weight = (luma > 25 && luma < 240 ? 1 : 0.2) * (0.35 + sat * 2.4);
    rSum += r * weight;
    gSum += g * weight;
    bSum += b * weight;
    weightSum += weight;
  }

  if (weightSum <= 0.01) return '#D97706';
  const r = Math.min(255, Math.max(0, Math.round(rSum / weightSum)));
  const g = Math.min(255, Math.max(0, Math.round(gSum / weightSum)));
  const b = Math.min(255, Math.max(0, Math.round(bSum / weightSum)));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`.toUpperCase();
}

export function computeCoverGlowBackground(accentHex: string, isDark: boolean): string {
  const [r, g, b] = hexToRgbTuple(accentHex);
  if (isDark) {
    return [
      `radial-gradient(95% 46% at 50% -4%, rgba(${r}, ${g}, ${b}, 0.34) 0%, rgba(${r}, ${g}, ${b}, 0.11) 46%, rgba(12, 14, 17, 0) 78%)`,
      `radial-gradient(85% 40% at 50% 106%, rgba(${r}, ${g}, ${b}, 0.22) 0%, rgba(12, 14, 17, 0) 72%)`,
      `linear-gradient(180deg, #111317 0%, #0C0E11 55%, #0A0C0F 100%)`,
    ].join(', ');
  }
  return [
    `radial-gradient(95% 46% at 50% -4%, rgba(${r}, ${g}, ${b}, 0.24) 0%, rgba(${r}, ${g}, ${b}, 0.08) 48%, rgba(246, 244, 239, 0) 78%)`,
    `radial-gradient(85% 40% at 50% 106%, rgba(${r}, ${g}, ${b}, 0.16) 0%, rgba(246, 244, 239, 0) 72%)`,
    `linear-gradient(180deg, #F8F6F1 0%, #F2EFE9 55%, #ECE8DF 100%)`,
  ].join(', ');
}

/**
 * Computes auto-contrast scrim opacity in [0, 0.85] on top of wallpaper
 * so text in the active light/dark theme stays crisp (>= 4.5:1) regardless of wallpaper brightness.
 */
export function computeContrastScrimOpacity(
  wallpaper: WallpaperConfig,
  isDark: boolean,
  wallpaperIsLight = false
): number {
  const manualDim = Math.min(80, Math.max(0, Number(wallpaper.dim) || 0)) / 100;
  if (!wallpaper.autoContrast) return manualDim;
  if (isDark) {
    const floor = wallpaper.kind === 'coverGlow' ? 0.08 : wallpaperIsLight ? 0.56 : 0.32;
    return Math.min(0.84, Math.max(manualDim, floor));
  }
  const floor = wallpaper.kind === 'coverGlow' ? 0.05 : wallpaperIsLight ? 0.16 : 0.44;
  return Math.min(0.82, Math.max(manualDim, floor));
}

export function shouldDegradeBlurForFps(avgFps: number): boolean {
  return Number.isFinite(avgFps) && avgFps > 0 && avgFps < 36;
}

export function getWallpaperPreset(presetId: string | undefined): WallpaperPresetDef {
  return WALLPAPER_PRESETS.find((p) => p.id === presetId) ?? WALLPAPER_PRESETS[0];
}

export function getWallpaperSolid(hex: string | undefined): WallpaperSolidDef {
  const norm = normalizeHex(hex, WALLPAPER_SOLIDS[0].hex);
  return WALLPAPER_SOLIDS.find((s) => s.hex.toUpperCase() === norm) ?? WALLPAPER_SOLIDS[0];
}

export function getWallpaperGradient(gradientId: string | undefined): WallpaperGradientDef {
  return WALLPAPER_GRADIENTS.find((g) => g.id === gradientId) ?? WALLPAPER_GRADIENTS[0];
}
