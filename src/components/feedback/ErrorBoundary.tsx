import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  readonly children: ReactNode;
  readonly onReset?: () => void;
}

interface ErrorBoundaryState {
  readonly hasError: boolean;
  readonly errorMessage: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || 'An unexpected application error occurred.',
    };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('AIRHARP ErrorBoundary caught an error:', error, info.componentStack);
  }

  private readonly handleReset = (): void => {
    this.setState({ hasError: false, errorMessage: '' });
    this.props.onReset?.();
  };

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="error-boundary-screen" role="alert">
        <section className="error-boundary-panel" aria-labelledby="error-boundary-title">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <AlertTriangle size={22} color="#ee6c6c" aria-hidden="true" />
            <h1 id="error-boundary-title" style={{ fontSize: '1.375rem' }}>
              Instrument runtime interrupted
            </h1>
          </div>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
            AIRHARP encountered an unexpected UI error. Camera frames and performance data
            stay local to your browser. You can reset the current view or reload the page.
          </p>
          <pre className="error-boundary-code">{this.state.errorMessage}</pre>
          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-primary" onClick={this.handleReset}>
              <RotateCcw size={16} aria-hidden="true" />
              Return to safe view
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                window.location.reload();
              }}
            >
              Reload application
            </button>
          </div>
        </section>
      </div>
    );
  }
}
