import React from 'react';
import { exportFullBackupZip } from '../db/backup';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  variant?: 'app' | 'screen' | 'inline';
  screenName?: string;
  label?: string;
  resetKey?: string | number | boolean | null;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected workspace error',
    };
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  componentDidCatch(error: Error) {
    console.error(
      `StudyNest Pro ErrorBoundary (${this.props.screenName || this.props.label || 'app'}) caught:`,
      error
    );
  }

  handleReloadScreen = () => {
    this.setState({ hasError: false, errorMessage: '' });
    this.props.onReset?.();
  };

  handleExportSafeBackup = async () => {
    try {
      const blob = await exportFullBackupZip();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `studynest-recovery-${new Date().toISOString().slice(0, 10)}.zip`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 2500);
    } catch (e) {
      console.error('Emergency backup failed:', e);
    }
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const displayName = this.props.screenName || this.props.label || 'view';

    if (this.props.variant === 'inline') {
      return (
        <div
          role="alert"
          className="w-full min-h-[180px] rounded-2xl sn-glass-strong p-5 flex items-center justify-center"
        >
          <button
            type="button"
            onClick={this.handleReloadScreen}
            className="text-center space-y-2 active:scale-[0.98] transition"
          >
            <p className="text-[14px] font-semibold sn-text">
              Something went wrong, tap to retry
            </p>
            <span className="inline-flex items-center justify-center px-3.5 py-1.5 rounded-full sn-glass-pill-active text-[12px] font-semibold">
              Retry {displayName}
            </span>
          </button>
        </div>
      );
    }

    if (this.props.variant === 'screen') {
      return (
        <div
          role="alert"
          className="min-h-[60dvh] w-full flex items-center justify-center p-6"
        >
          <button
            type="button"
            onClick={this.handleReloadScreen}
            className="max-w-sm w-full rounded-[24px] sn-glass-strong p-6 text-center space-y-3 active:scale-[0.98] transition"
          >
            <p className="text-[16px] font-semibold sn-text">
              Something went wrong, tap to retry
            </p>
            <p className="text-[12px] sn-text-muted">
              Your notes and files remain saved on this device.
            </p>
            <span className="inline-flex items-center justify-center px-4 py-2 rounded-full sn-glass-pill-active text-[13px] font-semibold">
              Retry {displayName}
            </span>
          </button>
        </div>
      );
    }

    return (
      <div className="min-h-[100dvh] bg-transparent sn-text flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-[24px] sn-glass-strong p-6 space-y-4">
          <h1 className="text-xl font-bold">Your notes are safe</h1>
          <p className="text-[13px] sn-text-muted">
            StudyNest Pro encountered an unexpected error, but your projects, notebooks, and PDFs remain safely saved locally.
          </p>
          <p className="text-xs font-mono bg-black/20 dark:bg-black/50 border border-black/10 dark:border-white/10 p-3 rounded-xl break-words text-rose-500">
            {this.state.errorMessage}
          </p>
          <div className="flex flex-wrap gap-3 pt-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2.5 rounded-full sn-glass-pill-active text-sm font-semibold min-h-[44px]"
            >
              Reload App
            </button>
            <button
              type="button"
              onClick={this.handleExportSafeBackup}
              className="px-4 py-2.5 rounded-full sn-glass text-sm font-medium min-h-[44px]"
            >
              Export Backup ZIP
            </button>
          </div>
        </div>
      </div>
    );
  }
}
