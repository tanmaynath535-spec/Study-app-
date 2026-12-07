export interface ParsedColor {
  /** Normalized 0..1 RGB */
  r: number;
  g: number;
  b: number;
  /** Normalized 0..1 Alpha */
  a: number;
  /** Byte 0..255 values */
  r255: number;
  g255: number;
  b255: number;
}

const NAMED_COLORS: Record<string, string> = {
  white: '#ffffff',
  black: '#000000',
  red: '#ef4444',
  green: '#22c55e',
  blue: '#3b82f6',
  yellow: '#facc15',
  amber: '#f59e0b',
  orange: '#f97316',
  purple: '#a855f7',
  pink: '#ec4899',
  gray: '#6b7280',
  grey: '#6b7280',
  silver: '#d1d5db',
  navy: '#1e3a8a',
  teal: '#14b8a6',
  cyan: '#06b6d4',
};

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function clamp255(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(255, Math.round(n)));
}

/**
 * Strict CSS color parser returning null for invalid, 'none', or 'transparent' (alpha <= 0) colors.
 * Prevents NaN propagation into pdf-lib's rgb() which otherwise renders solid black.
 */
export function parseCssColor(raw: string | undefined | null): ParsedColor | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === 'transparent' || trimmed === 'none') {
    return null;
  }

  const mapped = NAMED_COLORS[trimmed] ?? trimmed;

  if (mapped.startsWith('#')) {
    const hex = mapped.slice(1);
    let r255 = 0;
    let g255 = 0;
    let b255 = 0;
    let a = 1;

    if (hex.length === 3 || hex.length === 4) {
      r255 = parseInt(hex[0] + hex[0], 16);
      g255 = parseInt(hex[1] + hex[1], 16);
      b255 = parseInt(hex[2] + hex[2], 16);
      if (hex.length === 4) {
        a = parseInt(hex[3] + hex[3], 16) / 255;
      }
    } else if (hex.length === 6 || hex.length === 8) {
      r255 = parseInt(hex.slice(0, 2), 16);
      g255 = parseInt(hex.slice(2, 4), 16);
      b255 = parseInt(hex.slice(4, 6), 16);
      if (hex.length === 8) {
        a = parseInt(hex.slice(6, 8), 16) / 255;
      }
    } else {
      return null;
    }

    if ([r255, g255, b255, a].some((v) => !Number.isFinite(v))) {
      return null;
    }
    if (a <= 0.001) return null;

    return {
      r: clamp01(r255 / 255),
      g: clamp01(g255 / 255),
      b: clamp01(b255 / 255),
      a: clamp01(a),
      r255: clamp255(r255),
      g255: clamp255(g255),
      b255: clamp255(b255),
    };
  }

  const rgbMatch = mapped.match(
    /^rgba?\(\s*([0-9.+-]+%?)\s*[,\s]\s*([0-9.+-]+%?)\s*[,\s]\s*([0-9.+-]+%?)(?:\s*[,/]\s*([0-9.+-]+%?))?\s*\)$/
  );
  if (rgbMatch) {
    const parseChannel = (token: string): number => {
      if (token.endsWith('%')) {
        return clamp255((parseFloat(token.slice(0, -1)) / 100) * 255);
      }
      return clamp255(parseFloat(token));
    };
    const r255 = parseChannel(rgbMatch[1]);
    const g255 = parseChannel(rgbMatch[2]);
    const b255 = parseChannel(rgbMatch[3]);
    let a = 1;
    if (rgbMatch[4] !== undefined) {
      const aRaw = rgbMatch[4];
      a = aRaw.endsWith('%') ? parseFloat(aRaw.slice(0, -1)) / 100 : parseFloat(aRaw);
    }
    if (!Number.isFinite(a) || a <= 0.001) return null;
    return {
      r: clamp01(r255 / 255),
      g: clamp01(g255 / 255),
      b: clamp01(b255 / 255),
      a: clamp01(a),
      r255,
      g255,
      b255,
    };
  }

  return null;
}

export function isTransparentColor(raw: string | undefined | null): boolean {
  return parseCssColor(raw) === null;
}

export function colorToPdfRgb(
  raw: string | undefined | null,
  fallbackHex = '#FACC15'
): { r: number; g: number; b: number; a: number; valid: boolean } {
  const parsed = parseCssColor(raw);
  if (parsed) {
    return { r: parsed.r, g: parsed.g, b: parsed.b, a: parsed.a, valid: true };
  }
  const fb = parseCssColor(fallbackHex) ?? {
    r: 0.98,
    g: 0.8,
    b: 0.08,
    a: 1,
    r255: 250,
    g255: 204,
    b255: 21,
  };
  return { r: fb.r, g: fb.g, b: fb.b, a: fb.a, valid: false };
}
