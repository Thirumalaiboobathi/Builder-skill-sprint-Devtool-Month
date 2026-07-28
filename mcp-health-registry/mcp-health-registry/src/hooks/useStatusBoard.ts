import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from 'aws-blocks';
import type { ConnectionState } from '../components/ConnectionDot';

type PublicServer = Awaited<ReturnType<typeof api.listAllServers>>[number];
type LatestSnapshot = Awaited<ReturnType<typeof api.getLatestSnapshot>>;
export type BoardRow = { server: PublicServer; latest: LatestSnapshot };

/** Subscribes to the public board channel, hydrates from the canonical
 * REST snapshot, and merges live pushes by serverId. Shared by the public
 * Status Board and (implicitly, same shape) anything else that needs to
 * watch server status live. */
export function useStatusBoard() {
  const [rows, setRows] = useState<Record<string, BoardRow>>({});
  const [connection, setConnection] = useState<ConnectionState>('connecting');
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | undefined>(undefined);
  // Mirrors the keys of `rows` so onMessage can tell "known server, just
  // update its status" from "brand-new server registered after our last
  // load, we don't have its metadata yet" without reading React state
  // inside a functional updater (mutating a ref inside a setState updater
  // breaks under StrictMode's double-invoke — see AuthModal/TriageChat).
  const knownIds = useRef<Set<string>>(new Set());

  const loadCanonical = useCallback(async (): Promise<boolean> => {
    try {
      const allServers = await api.listAllServers();
      const snapshots = await Promise.all(allServers.map((s) => api.getLatestSnapshot(s.serverId)));
      const next: Record<string, BoardRow> = {};
      allServers.forEach((server, i) => {
        next[server.serverId] = { server, latest: snapshots[i] };
      });
      knownIds.current = new Set(Object.keys(next));
      setRows(next);
      setLastUpdatedAt(new Date().toISOString());
      return true;
    } catch {
      return false;
    }
  }, []);

  useEffect(() => {
    let sub: ReturnType<Awaited<ReturnType<typeof api.joinBoard>>['subscribe']> | undefined;
    let cancelled = false;

    (async () => {
      const channel = await api.joinBoard();
      sub = channel.subscribe({
        onMessage: (snapshot) => {
          if (!knownIds.current.has(snapshot.serverId)) {
            loadCanonical();
            return;
          }
          setRows((prev) => {
            const existing = prev[snapshot.serverId];
            if (!existing) return prev;
            return { ...prev, [snapshot.serverId]: { server: existing.server, latest: snapshot } };
          });
          setLastUpdatedAt(new Date().toISOString());
        },
        onDisconnect: async (reason) => {
          if (reason === 'client') return;
          setConnection('reconnecting');
          const ok = await loadCanonical();
          if (!cancelled) setConnection(ok ? 'connected' : 'disconnected');
        },
      });
      await sub.established;
      if (cancelled) return;
      setConnection('connected');
      await loadCanonical();
    })();

    return () => {
      cancelled = true;
      sub?.unsubscribe();
    };
  }, [loadCanonical]);

  return { rows, connection, lastUpdatedAt };
}
