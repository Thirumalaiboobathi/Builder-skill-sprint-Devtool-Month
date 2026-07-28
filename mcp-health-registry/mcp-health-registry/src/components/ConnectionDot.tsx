export type ConnectionState = 'connected' | 'connecting' | 'reconnecting' | 'disconnected';

const LABEL: Record<ConnectionState, string> = {
  connected: 'Live',
  connecting: 'Connecting…',
  reconnecting: 'Reconnecting…',
  disconnected: 'Offline',
};

export function ConnectionDot({ state }: { state: ConnectionState }) {
  return (
    <span className="connection-indicator">
      <span className={`connection-dot connection-dot--${state}`} />
      <span className="connection-label mono">{LABEL[state]}</span>
    </span>
  );
}
