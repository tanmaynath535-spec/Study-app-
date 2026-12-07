import { useCallback, useEffect, useRef } from 'react';
import { triggerHaptic } from '../lib/constants';
import {
  hasExceededMoveThreshold,
  LONG_PRESS_DELAY_MS,
  LONG_PRESS_MOVE_THRESHOLD_PX,
} from '../lib/gestures';

interface UseLongPressOptions {
  onLongPress: () => void;
  delayMs?: number;
  moveThresholdPx?: number;
  disabled?: boolean;
}

export function useLongPress({
  onLongPress,
  delayMs = LONG_PRESS_DELAY_MS,
  moveThresholdPx = LONG_PRESS_MOVE_THRESHOLD_PX,
  disabled = false,
}: UseLongPressOptions) {
  const timerRef = useRef<number | null>(null);
  const startRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const triggeredRef = useRef(false);
  const callbackRef = useRef(onLongPress);
  callbackRef.current = onLongPress;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    startRef.current = null;
  }, []);

  useEffect(() => clearTimer, [clearTimer]);

  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (disabled) return;
      // Only primary touch/mouse button
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      // Ignore secondary action buttons inside card (e.g. "...")
      if ((e.target as HTMLElement)?.closest('[data-no-long-press="true"]')) return;

      clearTimer();
      triggeredRef.current = false;
      startRef.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY };

      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        startRef.current = null;
        triggeredRef.current = true;
        triggerHaptic(14);
        callbackRef.current();
      }, delayMs);
    },
    [clearTimer, delayMs, disabled]
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent) => {
      const start = startRef.current;
      if (!start || start.pointerId !== e.pointerId) return;
      if (hasExceededMoveThreshold(start.x, start.y, e.clientX, e.clientY, moveThresholdPx)) {
        clearTimer();
      }
    },
    [clearTimer, moveThresholdPx]
  );

  const onPointerUp = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    startRef.current = null;
    // Keep triggeredRef true briefly so the immediate synthetic click can be swallowed
    if (triggeredRef.current) {
      window.setTimeout(() => {
        triggeredRef.current = false;
      }, 320);
    }
  }, []);

  const onPointerCancel = useCallback(() => {
    clearTimer();
    triggeredRef.current = false;
  }, [clearTimer]);

  const onContextMenu = useCallback(
    (e: React.MouseEvent) => {
      if (disabled) return;
      if ((e.target as HTMLElement)?.closest('[data-no-long-press="true"]')) return;
      e.preventDefault();
      clearTimer();
      triggeredRef.current = true;
      triggerHaptic(14);
      callbackRef.current();
      window.setTimeout(() => {
        triggeredRef.current = false;
      }, 320);
    },
    [clearTimer, disabled]
  );

  const consumeLongPress = useCallback((): boolean => {
    if (triggeredRef.current) {
      triggeredRef.current = false;
      return true;
    }
    return false;
  }, []);

  return {
    longPressProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onContextMenu,
    },
    consumeLongPress,
  };
}
