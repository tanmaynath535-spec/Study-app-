import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { computeBottomSheetMetrics } from '../../lib/gestures';
import { useAppStore } from '../../store/useAppStore';

function useSheetViewport(open: boolean, maxRatio = 0.85) {
  const [metrics, setMetrics] = useState(() => {
    if (typeof window === 'undefined') {
      return { maxHeightPx: 640, keyboardOffsetPx: 0 };
    }
    const vv = window.visualViewport;
    return computeBottomSheetMetrics(
      vv?.height ?? window.innerHeight,
      window.innerHeight,
      vv?.offsetTop ?? 0,
      maxRatio
    );
  });

  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const update = () => {
      const vv = window.visualViewport;
      setMetrics(
        computeBottomSheetMetrics(
          vv?.height ?? window.innerHeight,
          window.innerHeight,
          vv?.offsetTop ?? 0,
          maxRatio
        )
      );
    };
    update();
    const vv = window.visualViewport;
    window.addEventListener('resize', update);
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    return () => {
      window.removeEventListener('resize', update);
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
    };
  }, [open, maxRatio]);

  return metrics;
}

export function useOverlayRegistration(id: string, open: boolean, onClose: () => void) {
  const registerOverlay = useAppStore((s) => s.registerOverlay);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    return registerOverlay(id, () => closeRef.current());
  }, [id, open, registerOverlay]);
}

interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  overlayId: string;
  ariaLabel: string;
  testId?: string;
  maxWidthClass?: string;
  maxHeightRatio?: number;
  zIndexClass?: string;
  showHandle?: boolean;
  header?: React.ReactNode;
  children: React.ReactNode;
}

export const BottomSheet: React.FC<BottomSheetProps> = ({
  open,
  onClose,
  overlayId,
  ariaLabel,
  testId,
  maxWidthClass = 'sm:max-w-lg',
  maxHeightRatio = 0.85,
  zIndexClass = 'z-[140]',
  showHandle = true,
  header,
  children,
}) => {
  useOverlayRegistration(overlayId, open, onClose);
  const { maxHeightPx, keyboardOffsetPx } = useSheetViewport(open, maxHeightRatio);

  const [dragY, setDragY] = useState(0);
  const dragRef = useRef<{ pointerId: number; startY: number } | null>(null);

  useEffect(() => {
    if (!open) setDragY(0);
  }, [open]);

  if (typeof document === 'undefined') return null;

  const handleDragStart = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement)?.closest('button, input, textarea, select, a')) return;
    dragRef.current = { pointerId: e.pointerId, startY: e.clientY };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleDragMove = (e: React.PointerEvent) => {
    if (!dragRef.current || dragRef.current.pointerId !== e.pointerId) return;
    const dy = Math.max(0, e.clientY - dragRef.current.startY);
    setDragY(dy);
  };

  const handleDragEnd = (e: React.PointerEvent) => {
    if (!dragRef.current || dragRef.current.pointerId !== e.pointerId) return;
    const dy = Math.max(0, e.clientY - dragRef.current.startY);
    dragRef.current = null;
    if (dy > 72) {
      setDragY(0);
      onClose();
    } else {
      setDragY(0);
    }
  };

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          className={`fixed inset-0 ${zIndexClass} flex items-end sm:items-center justify-center bg-black/45 dark:bg-black/65 backdrop-blur-xs sm:p-4`}
          style={{
            paddingBottom: keyboardOffsetPx > 0 ? `${keyboardOffsetPx}px` : undefined,
          }}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={ariaLabel}
            data-testid={testId}
            initial={{ y: 40, opacity: 0.96 }}
            animate={{ y: dragY, opacity: 1 }}
            exit={{ y: '100%', opacity: 0.9 }}
            transition={
              dragY > 0
                ? { duration: 0 }
                : { type: 'spring', damping: 30, stiffness: 360 }
            }
            style={{ maxHeight: `${maxHeightPx}px` }}
            className={`w-full ${maxWidthClass} sn-glass-strong rounded-t-[26px] sm:rounded-[24px] flex flex-col overflow-hidden shadow-2xl`}
          >
            {(showHandle || header) && (
              <div
                onPointerDown={handleDragStart}
                onPointerMove={handleDragMove}
                onPointerUp={handleDragEnd}
                onPointerCancel={() => {
                  dragRef.current = null;
                  setDragY(0);
                }}
                className="shrink-0 touch-none select-none"
              >
                {showHandle && (
                  <div className="pt-2.5 pb-1 flex justify-center sm:hidden">
                    <div className="w-10 h-1 bg-black/20 dark:bg-white/25 rounded-full" />
                  </div>
                )}
                {header}
              </div>
            )}

            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain pb-sheet-safe">
              {children}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
};

interface CenterDialogProps {
  open: boolean;
  onClose: () => void;
  overlayId: string;
  ariaLabel: string;
  testId?: string;
  zIndexClass?: string;
  maxWidthClass?: string;
  children: React.ReactNode;
}

export const CenterDialog: React.FC<CenterDialogProps> = ({
  open,
  onClose,
  overlayId,
  ariaLabel,
  testId,
  zIndexClass = 'z-[160]',
  maxWidthClass = 'max-w-sm',
  children,
}) => {
  useOverlayRegistration(overlayId, open, onClose);
  const { maxHeightPx, keyboardOffsetPx } = useSheetViewport(open, 0.85);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          className={`fixed inset-0 ${zIndexClass} flex items-center justify-center bg-black/50 dark:bg-black/68 backdrop-blur-xs p-4`}
          style={{
            paddingBottom: keyboardOffsetPx > 0 ? `${keyboardOffsetPx + 12}px` : undefined,
          }}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={ariaLabel}
            data-testid={testId}
            initial={{ scale: 0.96, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.96, opacity: 0 }}
            transition={{ duration: 0.14 }}
            style={{ maxHeight: `${maxHeightPx}px` }}
            className={`w-full ${maxWidthClass} rounded-[24px] sn-glass-strong overflow-y-auto overscroll-contain shadow-2xl`}
          >
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
};

export const DocumentPortal: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  if (typeof document === 'undefined') return null;
  return createPortal(children, document.body);
};
