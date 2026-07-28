export type Status = 'up' | 'degraded' | 'down' | 'unknown';

const LABEL: Record<Status, string> = {
  up: 'UP',
  degraded: 'DEGRADED',
  down: 'DOWN',
  unknown: 'UNKNOWN',
};

export function StatusPill({ status, transitioning = false }: { status: Status; transitioning?: boolean }) {
  return (
    <span className={`status-pill status-pill--${status}${transitioning ? ' status-pill--transitioning' : ''}`}>
      <span className="status-pill-dot" />
      {LABEL[status]}
    </span>
  );
}
