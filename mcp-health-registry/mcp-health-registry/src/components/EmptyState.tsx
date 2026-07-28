export function EmptyState() {
  return (
    <div className="empty-state">
      <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1" className="empty-state-icon">
        <rect x="3" y="4" width="18" height="6" rx="1.5" />
        <rect x="3" y="14" width="18" height="6" rx="1.5" />
        <circle cx="7" cy="7" r="0.6" fill="currentColor" stroke="none" />
        <circle cx="7" cy="17" r="0.6" fill="currentColor" stroke="none" />
      </svg>
      <p className="empty-state-title">No servers registered yet</p>
      <p className="empty-state-subtitle">Sign in as an owner to register the first one</p>
    </div>
  );
}
