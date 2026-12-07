import React from 'react';
import { RefreshCw, X } from 'lucide-react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { DocumentPortal } from './PortalModal';

export const PWAUpdateBanner: React.FC = () => {
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisterError(error) {
      console.warn('Service worker registration skipped:', error);
    },
  });

  if (!needRefresh) return null;

  return (
    <DocumentPortal>
      <div
        role="status"
        className="fixed bottom-24 right-4 z-[190] flex items-center gap-3 rounded-[18px] sn-glass-strong px-4 py-3 text-[12px] sn-text"
      >
        <span>Update ready (notes saved).</span>
        <button
          type="button"
          onClick={() => updateServiceWorker(true)}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-full sn-glass-pill-active font-semibold"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Reload
        </button>
        <button
          type="button"
          onClick={() => setNeedRefresh(false)}
          aria-label="Dismiss update"
          className="p-1 rounded-lg sn-text-muted hover:opacity-80"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </DocumentPortal>
  );
};
