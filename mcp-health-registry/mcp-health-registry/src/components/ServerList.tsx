import { StatusPill, type Status } from './StatusPill';
import { RelativeTime } from './RelativeTime';
import { EmptyState } from './EmptyState';
import { useAnimatedRows, type AnimKind } from '../hooks/useAnimatedRows';
import type { BoardRow } from '../hooks/useStatusBoard';

export function failsTone(fails: number): 'zero' | 'mid' | 'high' {
  if (fails === 0) return 'zero';
  if (fails < 5) return 'mid';
  return 'high';
}

export function ServerRow({
  server,
  latest,
  anim,
  onAnimationComplete,
}: BoardRow & { anim?: AnimKind | null; onAnimationComplete?: () => void }) {
  const status: Status = latest?.lastStatus ?? 'unknown';
  const fails = latest?.consecutiveFailures ?? 0;

  return (
    <div
      className={`server-row${anim ? ` server-row--${anim}` : ''}`}
      data-server-id={server.serverId}
      onAnimationEnd={(e) => {
        // animationend bubbles — StatusPill has its own child animation
        // (the status-changed flash) that must not be mistaken for this
        // row's own enter/exit/glow animation finishing.
        if (e.target === e.currentTarget) onAnimationComplete?.();
      }}
    >
      <div className="server-row-status">
        <StatusPill status={status} transitioning={anim === 'status-changed'} />
      </div>
      <div className="server-row-main">
        <div className="server-row-name">{server.name}</div>
        <div className="server-row-endpoint mono" title={server.endpointUrl}>
          {server.endpointUrl}
        </div>
      </div>
      <div className={`server-row-fails mono tabular server-row-fails--${failsTone(fails)}`}>
        {fails === 0 ? '—' : `${fails} fails`}
      </div>
      <div className="server-row-time">
        <RelativeTime iso={latest?.lastProbedAt} />
      </div>
    </div>
  );
}

export function ServerList({ rows }: { rows: Record<string, BoardRow> }) {
  const { display, clearAnim, removeExiting } = useAnimatedRows(rows);
  const sorted = [...display].sort((a, b) => a.server.name.localeCompare(b.server.name));

  if (sorted.length === 0) {
    return (
      <div className="server-list">
        <EmptyState />
      </div>
    );
  }

  return (
    <div className="server-list">
      {sorted.map((row) => (
        <ServerRow
          key={row.server.serverId}
          server={row.server}
          latest={row.latest}
          anim={row._anim}
          onAnimationComplete={() => (row._anim === 'exiting' ? removeExiting(row.server.serverId) : clearAnim(row.server.serverId))}
        />
      ))}
    </div>
  );
}
