import type {
  FontChipId,
  PageSizeId,
  PaperColorId,
  PaperTemplateId,
  ProjectColorId,
  ProjectIconId,
} from '../types/models';

export interface ProjectColorDef {
  id: ProjectColorId;
  label: string;
  hex: string;
  tileBg: string;
  heroBg: string;
  heroBorder: string;
  textOnAccent: string;
}

export const PROJECT_COLORS: ProjectColorDef[] = [
  {
    id: 'amber',
    label: 'Warm Amber',
    hex: '#D97706',
    tileBg: 'rgba(217, 119, 6, 0.16)',
    heroBg: 'linear-gradient(135deg, rgba(217,119,6,0.22) 0%, rgba(180,83,9,0.08) 100%)',
    heroBorder: 'rgba(217, 119, 6, 0.34)',
    textOnAccent: '#140C02',
  },
  {
    id: 'coral',
    label: 'Terracotta',
    hex: '#E05A47',
    tileBg: 'rgba(224, 90, 71, 0.16)',
    heroBg: 'linear-gradient(135deg, rgba(224,90,71,0.22) 0%, rgba(190,62,46,0.08) 100%)',
    heroBorder: 'rgba(224, 90, 71, 0.34)',
    textOnAccent: '#160604',
  },
  {
    id: 'mint',
    label: 'Emerald Mint',
    hex: '#10B981',
    tileBg: 'rgba(16, 185, 129, 0.16)',
    heroBg: 'linear-gradient(135deg, rgba(16,185,129,0.22) 0%, rgba(5,150,105,0.08) 100%)',
    heroBorder: 'rgba(16, 185, 129, 0.34)',
    textOnAccent: '#04140D',
  },
  {
    id: 'sage',
    label: 'Sage Leaf',
    hex: '#6B9080',
    tileBg: 'rgba(107, 144, 128, 0.18)',
    heroBg: 'linear-gradient(135deg, rgba(107,144,128,0.24) 0%, rgba(82,121,105,0.09) 100%)',
    heroBorder: 'rgba(107, 144, 128, 0.34)',
    textOnAccent: '#07110B',
  },
  {
    id: 'sky',
    label: 'Cerulean',
    hex: '#38BDF8',
    tileBg: 'rgba(56, 189, 248, 0.16)',
    heroBg: 'linear-gradient(135deg, rgba(56,189,248,0.20) 0%, rgba(14,165,233,0.08) 100%)',
    heroBorder: 'rgba(56, 189, 248, 0.32)',
    textOnAccent: '#061014',
  },
  {
    id: 'pink',
    label: 'Rose Clay',
    hex: '#D96B84',
    tileBg: 'rgba(217, 107, 132, 0.16)',
    heroBg: 'linear-gradient(135deg, rgba(217,107,132,0.22) 0%, rgba(190,74,102,0.08) 100%)',
    heroBorder: 'rgba(217, 107, 132, 0.32)',
    textOnAccent: '#14060A',
  },
  {
    id: 'slate',
    label: 'Basalt',
    hex: '#94A3B8',
    tileBg: 'rgba(148, 163, 184, 0.16)',
    heroBg: 'linear-gradient(135deg, rgba(148,163,184,0.22) 0%, rgba(100,116,139,0.08) 100%)',
    heroBorder: 'rgba(148, 163, 184, 0.34)',
    textOnAccent: '#0B0D10',
  },
  {
    id: 'lavender',
    label: 'Warm Plum',
    hex: '#A67F8E',
    tileBg: 'rgba(166, 127, 142, 0.16)',
    heroBg: 'linear-gradient(135deg, rgba(166,127,142,0.22) 0%, rgba(130,96,110,0.08) 100%)',
    heroBorder: 'rgba(166, 127, 142, 0.32)',
    textOnAccent: '#120B0E',
  },
];

export function getProjectColor(id: ProjectColorId | string | undefined): ProjectColorDef {
  return PROJECT_COLORS.find((c) => c.id === id) ?? PROJECT_COLORS[0];
}

export const PROJECT_ICONS: { id: ProjectIconId; label: string }[] = [
  { id: 'body', label: 'Body' },
  { id: 'pulse', label: 'Pulse' },
  { id: 'medkit', label: 'Medkit' },
  { id: 'book', label: 'Book' },
  { id: 'bandage', label: 'Bandage' },
  { id: 'heart', label: 'Heart' },
  { id: 'flask', label: 'Flask' },
  { id: 'graduation', label: 'Graduation' },
  { id: 'clipboard', label: 'Clipboard' },
  { id: 'heartPulse', label: 'Heart Pulse' },
  { id: 'apple', label: 'Apple' },
  { id: 'lightbulb', label: 'Lightbulb' },
];

export const PAPER_TEMPLATES: { id: PaperTemplateId; label: string }[] = [
  { id: 'blank', label: 'Blank' },
  { id: 'lined', label: 'Lined' },
  { id: 'grid', label: 'Grid' },
  { id: 'dotted', label: 'Dotted' },
  { id: 'cornell', label: 'Cornell' },
];

export const PAPER_COLORS: {
  id: PaperColorId;
  label: string;
  bgHex: string;
  lineHex: string;
  isDark: boolean;
}[] = [
  { id: 'white', label: 'White', bgHex: '#FFFFFF', lineHex: '#DCE0EC', isDark: false },
  { id: 'warm', label: 'Warm White', bgHex: '#FAF7F0', lineHex: '#E4DEC9', isDark: false },
  { id: 'cream', label: 'Cream', bgHex: '#F5EBD6', lineHex: '#DECFA8', isDark: false },
  { id: 'lightGrey', label: 'Light Grey', bgHex: '#E5E7EB', lineHex: '#CBD0D8', isDark: false },
  { id: 'dark', label: 'Dark', bgHex: '#181A20', lineHex: '#2C303A', isDark: true },
];

export function getPaperColor(id: PaperColorId | undefined) {
  return PAPER_COLORS.find((p) => p.id === id) ?? PAPER_COLORS[0];
}

export const PAGE_SIZES: Record<PageSizeId, { id: PageSizeId; label: string; width: number; height: number }> = {
  a4: { id: 'a4', label: 'A4', width: 794, height: 1123 },
  letter: { id: 'letter', label: 'Letter', width: 816, height: 1056 },
  square: { id: 'square', label: 'Square', width: 900, height: 900 },
};

export interface FontChipDef {
  id: FontChipId;
  label: string;
  cssFamily: string;
  letterSpacing?: string;
  defaultBold?: boolean;
}

export const FONT_CHIPS: FontChipDef[] = [
  { id: 'sans', label: 'Sans', cssFamily: "'Plus Jakarta Sans', 'Inter', system-ui, sans-serif" },
  { id: 'serif', label: 'Serif', cssFamily: "'Lora', Georgia, serif" },
  { id: 'mono', label: 'Mono', cssFamily: "'JetBrains Mono', ui-monospace, monospace" },
  { id: 'handwriting', label: 'Handwriting', cssFamily: "'Caveat', cursive" },
  {
    id: 'boldDisplay',
    label: 'Bold Display',
    cssFamily: "'Plus Jakarta Sans', system-ui, sans-serif",
    letterSpacing: '-0.025em',
    defaultBold: true,
  },
  { id: 'comic', label: 'Comic', cssFamily: "'Comic Sans MS', 'Chalkboard SE', 'Caveat', cursive" },
  { id: 'rounded', label: 'Rounded', cssFamily: "ui-rounded, 'SF Pro Rounded', system-ui, sans-serif" },
  { id: 'elegant', label: 'Elegant', cssFamily: "'Lora', 'Palatino Linotype', Georgia, serif", letterSpacing: '0.02em' },
  { id: 'typewriter', label: 'Typewriter', cssFamily: "'JetBrains Mono', 'Courier New', monospace", letterSpacing: '0.01em' },
];

export function getFontChip(id: FontChipId | undefined): FontChipDef {
  return FONT_CHIPS.find((f) => f.id === id) ?? FONT_CHIPS[0];
}

export const INK_COLOR_SWATCHES = [
  '#111827',
  '#FFFFFF',
  '#D97706',
  '#E05A47',
  '#10B981',
  '#0EA5E9',
  '#F59E0B',
  '#6B9080',
  '#64748B',
];

export const TEXT_COLOR_SWATCHES = [
  '#111827',
  '#FFFFFF',
  '#D97706',
  '#E05A47',
  '#10B981',
  '#0EA5E9',
  '#F59E0B',
  '#6B9080',
  '#64748B',
];

export const TEXT_BG_SWATCHES = [
  'transparent',
  '#FEF08A',
  '#E7E5E4',
  '#D1FAE5',
  '#FFEDD5',
];

export const STICKY_COLORS = [
  { label: 'Butter', hex: '#FEF08A' },
  { label: 'Sage', hex: '#D1FAE5' },
  { label: 'Sand', hex: '#F3EFE6' },
  { label: 'Peach', hex: '#FED7AA' },
  { label: 'Mist', hex: '#E0F2FE' },
];

export function triggerHaptic(durationMs = 8): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(durationMs);
    }
  } catch {
    // Ignore unsupported vibration environments
  }
}
