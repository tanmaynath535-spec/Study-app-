export interface HistoryStack<T> {
  past: T[];
  present: T;
  future: T[];
  limit: number;
}

export function createHistory<T>(initial: T, limit = 60): HistoryStack<T> {
  return {
    past: [],
    present: initial,
    future: [],
    limit,
  };
}

export function pushHistory<T>(stack: HistoryStack<T>, next: T): HistoryStack<T> {
  const past = [...stack.past, stack.present];
  if (past.length > stack.limit) {
    past.shift();
  }
  return {
    past,
    present: next,
    future: [],
    limit: stack.limit,
  };
}

export function undoHistory<T>(stack: HistoryStack<T>): HistoryStack<T> {
  if (stack.past.length === 0) return stack;
  const previous = stack.past[stack.past.length - 1];
  const past = stack.past.slice(0, -1);
  return {
    past,
    present: previous,
    future: [stack.present, ...stack.future].slice(0, stack.limit),
    limit: stack.limit,
  };
}

export function redoHistory<T>(stack: HistoryStack<T>): HistoryStack<T> {
  if (stack.future.length === 0) return stack;
  const next = stack.future[0];
  const future = stack.future.slice(1);
  return {
    past: [...stack.past, stack.present].slice(-stack.limit),
    present: next,
    future,
    limit: stack.limit,
  };
}

export function canUndo<T>(stack: HistoryStack<T>): boolean {
  return stack.past.length > 0;
}

export function canRedo<T>(stack: HistoryStack<T>): boolean {
  return stack.future.length > 0;
}
