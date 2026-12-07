export function ErrorBanner({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="banner banner-error" role="alert">
      <span>{message}</span>
      {onRetry && (
        <button type="button" className="btn btn-secondary btn-small" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}

export function InfoBanner({ children }: { children: React.ReactNode }) {
  return (
    <div className="banner banner-info" role="status">
      {children}
    </div>
  );
}

export function Loading({ text }: { text: string }) {
  return (
    <div className="card loading" role="status">
      <span className="spinner" aria-hidden="true" /> {text}
    </div>
  );
}

export const formatDateTime = (iso: string | null): string => (iso ? new Date(iso).toLocaleString() : '—');
export const formatDate = (iso: string): string => new Date(iso).toLocaleDateString();
