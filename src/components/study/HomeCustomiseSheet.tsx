import React from 'react';
import { LayoutGrid, Plus, X } from 'lucide-react';
import { WIDGET_CATALOG } from '../../lib/widgets';
import { useAppStore } from '../../store/useAppStore';
import { BottomSheet } from '../layout/PortalModal';

export const HomeCustomiseSheet: React.FC = () => {
  const show = useAppStore((s) => s.showCustomiseSheet);
  const closeCustomiseSheet = useAppStore((s) => s.closeCustomiseSheet);
  const addWidget = useAppStore((s) => s.addWidget);
  const showToast = useAppStore((s) => s.showToast);

  return (
    <BottomSheet
      open={show}
      onClose={closeCustomiseSheet}
      overlayId="home-customise-sheet"
      ariaLabel="Add home widget"
      testId="home-customise-sheet"
      header={
        <div className="h-14 px-4 border-b border-black/10 dark:border-white/[0.1] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <LayoutGrid className="w-4 h-4 text-amber-600 dark:text-amber-400" />
            <h2 className="text-[16px] font-bold sn-text">Add widget</h2>
          </div>
          <button
            type="button"
            aria-label="Close add widget drawer"
            onClick={closeCustomiseSheet}
            className="min-w-[44px] min-h-[44px] -mr-2 flex items-center justify-center sn-text-muted hover:opacity-80"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      }
    >
      <div className="px-4 py-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pb-4">
          {WIDGET_CATALOG.map((entry) => (
            <button
              key={entry.kind}
              type="button"
              onClick={async () => {
                await addWidget(entry.kind);
                showToast(`Added ${entry.label} widget`);
                closeCustomiseSheet();
              }}
              className="rounded-[18px] sn-glass p-3.5 text-left flex items-center justify-between gap-3 hover:opacity-90 active:scale-[0.98] transition"
            >
              <div className="min-w-0">
                <p className="text-[14px] font-bold sn-text">{entry.label}</p>
                <p className="text-[11px] sn-text-muted mt-0.5">{entry.description}</p>
              </div>
              <span className="w-8 h-8 rounded-full sn-glass-pill-active flex items-center justify-center shrink-0">
                <Plus className="w-4 h-4" />
              </span>
            </button>
          ))}
        </div>
      </div>
    </BottomSheet>
  );
};
