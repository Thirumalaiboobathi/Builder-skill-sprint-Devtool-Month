import { useEffect, useState } from 'react';
import { api } from 'aws-blocks';
import { StatusPill, type Status } from './StatusPill';
import { RelativeTime } from './RelativeTime';
import { failsTone } from './ServerList';
import { EmptyState } from './EmptyState';
import type { MyServer } from '../hooks/useMyServers';

type LatestSnapshot = Awaited<ReturnType<typeof api.getLatestSnapshot>>;

function MyServerRow({ server, onDeleted }: { server: MyServer; onDeleted: () => void }) {
  const [latest, setLatest] = useState<LatestSnapshot>(null);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api.getLatestSnapshot(server.serverId).then((snapshot) => {
      if (!cancelled) setLatest(snapshot);
    });
    return () => {
      cancelled = true;
    };
  }, [server.serverId]);

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await api.deleteMyServer(server.serverId);
      onDeleted();
    } finally {
      setDeleting(false);
    }
  };

  const status: Status = latest?.lastStatus ?? 'unknown';
  const fails = latest?.consecutiveFailures ?? 0;

  return (
    <div className="server-row server-row--owned">
      <div className="server-row-status">
        <StatusPill status={status} />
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
      <div className="server-row-actions">
        {confirming ? (
          <span className="delete-confirm">
            <button type="button" className="text-button delete-confirm-yes" onClick={handleDelete} disabled={deleting}>
              Confirm
            </button>
            <button type="button" className="text-button" onClick={() => setConfirming(false)} disabled={deleting}>
              Cancel
            </button>
          </span>
        ) : (
          <button type="button" className="icon-button" aria-label={`Delete ${server.name}`} onClick={() => setConfirming(true)}>
            🗑
          </button>
        )}
      </div>
    </div>
  );
}

export function MyServersList({ servers, onChanged }: { servers: MyServer[]; onChanged: () => void }) {
  if (servers.length === 0) {
    return (
      <div className="server-list">
        <EmptyState />
      </div>
    );
  }

  return (
    <div className="server-list">
      {servers.map((s) => (
        <MyServerRow key={s.serverId} server={s} onDeleted={onChanged} />
      ))}
    </div>
  );
}
