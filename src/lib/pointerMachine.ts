import type { EditorTool } from '../types/models';

export type PointerState =
  | 'idle'
  | 'drawing'
  | 'dragging'
  | 'resizing'
  | 'rotating'
  | 'panning'
  | 'typing'
  | 'selectMarquee'
  | 'editingIdle';

export interface PointerMachineSnapshot {
  state: PointerState;
  activePointerId: number | null;
  touchPointerIds: number[];
}

export function createPointerMachine(): PointerMachineSnapshot {
  return {
    state: 'idle',
    activePointerId: null,
    touchPointerIds: [],
  };
}

export interface PointerRoutingOptions {
  tool: EditorTool;
  pointerType: string; // 'pen' | 'touch' | 'mouse'
  fingerDraws: boolean;
  spacePressed: boolean;
  hitTargetKind: 'none' | 'element_body' | 'handle_resize' | 'handle_rotate';
  barrelEraser: boolean;
}

/**
 * Locked items NEVER intercept pen, smartPen, eraser, or hand gestures.
 * Select/Edit can target locked items so they can be edited without switching tools.
 */
export function canHitElementWithTool(tool: EditorTool, elementLocked: boolean): boolean {
  if (tool === 'edit' || tool === 'select') return true;
  if (elementLocked) return false;
  return tool === 'text';
}

export function transitionOnPointerDown(
  current: PointerMachineSnapshot,
  pointerId: number,
  opts: PointerRoutingOptions
): {
  next: PointerMachineSnapshot;
  capture: boolean;
  action: PointerState | 'pinch_start' | 'create_text';
} {
  const isTouch = opts.pointerType === 'touch';
  const nextTouches = isTouch
    ? Array.from(new Set([...current.touchPointerIds, pointerId]))
    : current.touchPointerIds;

  if (isTouch && nextTouches.length >= 2) {
    return {
      next: { state: 'panning', activePointerId: null, touchPointerIds: nextTouches },
      capture: false,
      action: 'pinch_start',
    };
  }

  if (opts.spacePressed) {
    return {
      next: { state: 'panning', activePointerId: pointerId, touchPointerIds: nextTouches },
      capture: true,
      action: 'panning',
    };
  }

  if (opts.hitTargetKind === 'handle_rotate') {
    return {
      next: { state: 'rotating', activePointerId: pointerId, touchPointerIds: nextTouches },
      capture: true,
      action: 'rotating',
    };
  }
  if (opts.hitTargetKind === 'handle_resize') {
    return {
      next: { state: 'resizing', activePointerId: pointerId, touchPointerIds: nextTouches },
      capture: true,
      action: 'resizing',
    };
  }
  if (opts.hitTargetKind === 'element_body') {
    return {
      next: { state: 'dragging', activePointerId: pointerId, touchPointerIds: nextTouches },
      capture: true,
      action: 'dragging',
    };
  }

  if (opts.tool === 'hand') {
    return {
      next: { state: 'panning', activePointerId: pointerId, touchPointerIds: nextTouches },
      capture: true,
      action: 'panning',
    };
  }

  if (opts.tool === 'edit') {
    return {
      next: { state: 'editingIdle', activePointerId: pointerId, touchPointerIds: nextTouches },
      capture: false,
      action: 'editingIdle',
    };
  }

  if (
    isTouch &&
    !opts.fingerDraws &&
    (opts.tool === 'pen' || opts.tool === 'smartPen' || opts.tool === 'eraser')
  ) {
    return {
      next: { state: 'panning', activePointerId: pointerId, touchPointerIds: nextTouches },
      capture: true,
      action: 'panning',
    };
  }

  if (opts.tool === 'text') {
    return {
      next: { state: 'typing', activePointerId: null, touchPointerIds: nextTouches },
      capture: false,
      action: 'create_text',
    };
  }

  if (opts.tool === 'select') {
    return {
      next: { state: 'selectMarquee', activePointerId: pointerId, touchPointerIds: nextTouches },
      capture: true,
      action: 'selectMarquee',
    };
  }

  if (opts.barrelEraser || opts.tool === 'pen' || opts.tool === 'smartPen' || opts.tool === 'eraser') {
    return {
      next: { state: 'drawing', activePointerId: pointerId, touchPointerIds: nextTouches },
      capture: true,
      action: 'drawing',
    };
  }

  return {
    next: { state: 'idle', activePointerId: null, touchPointerIds: nextTouches },
    capture: false,
    action: 'idle',
  };
}

export function transitionOnPointerRelease(
  current: PointerMachineSnapshot,
  pointerId: number
): PointerMachineSnapshot {
  const remainingTouches = current.touchPointerIds.filter((id) => id !== pointerId);
  if (remainingTouches.length === 0 || current.activePointerId === pointerId) {
    return {
      state: current.state === 'typing' ? 'typing' : 'idle',
      activePointerId: null,
      touchPointerIds: remainingTouches,
    };
  }
  return {
    ...current,
    touchPointerIds: remainingTouches,
  };
}
