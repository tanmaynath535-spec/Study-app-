import type { HomeWidget, WidgetKind, WidgetSize, WidgetTodoItem } from '../types/models';

export interface WidgetCatalogEntry {
  kind: WidgetKind;
  label: string;
  description: string;
  defaultSize: WidgetSize;
}

export const WIDGET_CATALOG: WidgetCatalogEntry[] = [
  {
    kind: 'clock',
    label: 'Clock',
    description: 'Live time and day readout',
    defaultSize: 'small',
  },
  {
    kind: 'date',
    label: 'Calendar',
    description: 'Month tile and week strip',
    defaultSize: 'small',
  },
  {
    kind: 'sticky',
    label: 'Sticky note',
    description: 'Pinned note right on Home',
    defaultSize: 'medium',
  },
  {
    kind: 'quote',
    label: 'Study quote',
    description: 'Custom quote or daily mantra',
    defaultSize: 'medium',
  },
  {
    kind: 'countdown',
    label: 'Countdown',
    description: 'Days until any custom date',
    defaultSize: 'small',
  },
  {
    kind: 'todo',
    label: 'To-do list',
    description: 'Checkable study checklist',
    defaultSize: 'medium',
  },
  {
    kind: 'photo',
    label: 'Photo frame',
    description: 'Display an uncompressed photo',
    defaultSize: 'small',
  },
  {
    kind: 'timer',
    label: 'Study timer',
    description: 'One-tap session stopwatch & countdown',
    defaultSize: 'medium',
  },
  {
    kind: 'shortcut',
    label: 'Quick open',
    description: 'Jump straight into any file',
    defaultSize: 'small',
  },
];

const DEFAULT_QUOTES = [
  { text: 'Understanding beats memorising every single time.', author: 'Study Note' },
  { text: 'Small daily reviews build effortless recall.', author: 'Study Note' },
];

export function createHomeWidget(
  kind: WidgetKind,
  order: number,
  overrides: Partial<HomeWidget> = {}
): HomeWidget {
  const id = `wgt-${Math.random().toString(36).slice(2, 10)}`;
  const cat = WIDGET_CATALOG.find((c) => c.kind === kind) ?? WIDGET_CATALOG[0];

  const base: HomeWidget = {
    id,
    kind,
    size: overrides.size ?? cat.defaultSize,
    order,
    title: overrides.title,
  };

  if (kind === 'sticky') {
    return {
      ...base,
      title: overrides.title ?? 'Pinned Note',
      text: overrides.text ?? 'Tap edit to jot down formulas, mnemonics, or key reminders.',
      colorHex: overrides.colorHex ?? '#FEF08A',
      ...overrides,
      id,
      kind,
      order,
    };
  }

  if (kind === 'quote') {
    const q = DEFAULT_QUOTES[order % DEFAULT_QUOTES.length];
    return {
      ...base,
      text: overrides.text ?? q.text,
      author: overrides.author ?? q.author,
      ...overrides,
      id,
      kind,
      order,
    };
  }

  if (kind === 'countdown') {
    const plus14 = new Date(Date.now() + 14 * 86_400_000);
    const iso = `${plus14.getFullYear()}-${String(plus14.getMonth() + 1).padStart(2, '0')}-${String(
      plus14.getDate()
    ).padStart(2, '0')}`;
    return {
      ...base,
      title: overrides.title ?? 'Clinical Practical',
      targetDate: overrides.targetDate ?? iso,
      ...overrides,
      id,
      kind,
      order,
    };
  }

  if (kind === 'todo') {
    const defaultTodos: WidgetTodoItem[] = [
      { id: `td-${Math.random().toString(36).slice(2, 8)}`, text: 'Review lecture slides', done: false },
      { id: `td-${Math.random().toString(36).slice(2, 8)}`, text: 'Annotate key diagrams', done: false },
    ];
    return {
      ...base,
      title: overrides.title ?? 'Study Checklist',
      todos: overrides.todos ?? defaultTodos,
      ...overrides,
      id,
      kind,
      order,
    };
  }

  if (kind === 'timer') {
    return {
      ...base,
      title: overrides.title ?? 'Study Sprint',
      timerMinutes: overrides.timerMinutes ?? 25,
      ...overrides,
      id,
      kind,
      order,
    };
  }

  if (kind === 'shortcut') {
    return {
      ...base,
      title: overrides.title ?? 'Quick Open',
      ...overrides,
      id,
      kind,
      order,
    };
  }

  return {
    ...base,
    ...overrides,
    id,
    kind,
    order,
  };
}

export function resizeHomeWidget(
  widgets: readonly HomeWidget[],
  widgetId: string,
  size: WidgetSize
): HomeWidget[] {
  return widgets.map((w) => (w.id === widgetId ? { ...w, size } : w));
}

export function updateHomeWidget(
  widgets: readonly HomeWidget[],
  widgetId: string,
  patch: Partial<HomeWidget>
): HomeWidget[] {
  return widgets.map((w) => (w.id === widgetId ? { ...w, ...patch, id: w.id, kind: w.kind } : w));
}

export function deleteHomeWidget(widgets: readonly HomeWidget[], widgetId: string): HomeWidget[] {
  return widgets
    .filter((w) => w.id !== widgetId)
    .map((w, idx) => ({ ...w, order: idx }));
}

export function reorderHomeWidgets(
  widgets: readonly HomeWidget[],
  fromIndex: number,
  toIndex: number
): HomeWidget[] {
  if (
    fromIndex < 0 ||
    fromIndex >= widgets.length ||
    toIndex < 0 ||
    toIndex >= widgets.length ||
    fromIndex === toIndex
  ) {
    return [...widgets];
  }
  const next = [...widgets];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next.map((w, idx) => ({ ...w, order: idx }));
}

export function computeCountdownDays(targetDate: string | undefined, nowMs = Date.now()): {
  days: number;
  label: string;
} {
  if (!targetDate) return { days: 0, label: 'Set date' };
  const targetMs = new Date(`${targetDate}T12:00:00`).getTime();
  if (!Number.isFinite(targetMs)) return { days: 0, label: 'Invalid date' };
  const nowDay = new Date(nowMs);
  nowDay.setHours(12, 0, 0, 0);
  const diff = Math.round((targetMs - nowDay.getTime()) / 86_400_000);
  if (diff === 0) return { days: 0, label: 'Today' };
  if (diff > 0) return { days: diff, label: `${diff}d left` };
  return { days: diff, label: `${Math.abs(diff)}d ago` };
}

export function getWidgetGridSpanClass(size: WidgetSize): string {
  if (size === 'large') return 'col-span-2 sm:col-span-4 min-h-[172px]';
  if (size === 'medium') return 'col-span-2 sm:col-span-2 min-h-[156px]';
  return 'col-span-1 sm:col-span-1 min-h-[144px]';
}
