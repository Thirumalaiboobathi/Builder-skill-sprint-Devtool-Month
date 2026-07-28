import type { ConnectionState } from '../types';

const LABEL: Record<ConnectionState, string> = {
  connecting: 'Connecting…',
  connected: 'Live',
  reconnecting: 'Reconnecting…',
  disconnected: 'Disconnected',
};

const DOT_COLOR: Record<ConnectionState, string> = {
  connecting: 'var(--text-mid)',
  connected: 'var(--accent)',
  reconnecting: 'var(--danger)',
  disconnected: 'var(--text-low)',
};

/**
 * Small live-connection dot — animation requirement #5. A soft radiating
 * ring pulses on a ~2s loop while connected; the same ring pulses faster
 * (anxious) while reconnecting; flat and desaturated with no ring at all
 * once disconnected or still connecting for the first time.
 */
export function ConnectionIndicator({ connection }: { connection: ConnectionState }) {
  const animated = connection === 'connected' || connection === 'reconnecting';
  const ringDuration = connection === 'reconnecting' ? '700ms' : undefined;

  return (
    <div
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 'var(--space-2)',
        fontSize: 'var(--text-xs)',
        color: 'var(--text-mid)',
      }}
    >
      <span style={{ position: 'relative', width: 8, height: 8, display: 'inline-block' }}>
        {animated && (
          <span
            className="connection-ring"
            style={{
              position: 'absolute',
              inset: 0,
              borderRadius: '50%',
              border: `1px solid ${DOT_COLOR[connection]}`,
              animationDuration: ringDuration,
            }}
          />
        )}
        <span
          style={{
            position: 'absolute',
            inset: 0,
            borderRadius: '50%',
            background: DOT_COLOR[connection],
          }}
        />
      </span>
      <span>{LABEL[connection]}</span>
    </div>
  );
}
