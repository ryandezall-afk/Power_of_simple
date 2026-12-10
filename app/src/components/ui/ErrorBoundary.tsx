import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
  componentStack: string | null;
  copied: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    error: null,
    componentStack: null,
    copied: false,
  };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    this.setState({ componentStack: info.componentStack ?? null });
    console.error('[Power of Simple] Uncaught UI error:', error, info.componentStack);
  }

  private handleReload = (): void => {
    window.location.reload();
  };

  private handleCopyDetails = async (): Promise<void> => {
    const { error, componentStack } = this.state;
    const details = [
      `Error: ${error?.name || 'Error'}: ${error?.message || 'Unknown error'}`,
      error?.stack ? `\nStack:\n${error.stack}` : '',
      componentStack ? `\nComponent Stack:${componentStack}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      await navigator.clipboard.writeText(details);
      this.setState({ copied: true });
      window.setTimeout(() => this.setState({ copied: false }), 2500);
    } catch {
      // Clipboard API may be unavailable in restricted contexts
    }
  };

  render(): ReactNode {
    if (!this.state.error) {
      return this.props.children;
    }

    return (
      <div className="min-h-screen bg-[#0B0D19] text-slate-100 flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-2xl border border-white/10 bg-white/5 backdrop-blur-xl p-6 shadow-2xl space-y-4">
          <div className="space-y-1">
            <h1 className="text-lg font-semibold text-white">Something went wrong</h1>
            <p className="text-sm text-slate-300">
              Power of Simple hit an unexpected rendering error. Reloading the app usually resolves this.
            </p>
          </div>
          <div className="rounded-xl bg-black/40 border border-white/10 p-3 text-xs font-mono text-rose-300 break-words max-h-36 overflow-auto">
            {this.state.error.message || 'Unknown application error'}
          </div>
          <div className="flex items-center gap-3 pt-1">
            <button
              type="button"
              onClick={this.handleReload}
              className="flex-1 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-sm py-2.5 px-4 transition-colors cursor-pointer"
            >
              Reload App
            </button>
            <button
              type="button"
              onClick={this.handleCopyDetails}
              className="rounded-xl border border-white/15 bg-white/5 hover:bg-white/10 text-slate-200 font-medium text-sm py-2.5 px-4 transition-colors cursor-pointer"
            >
              {this.state.copied ? 'Copied!' : 'Copy Details'}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
