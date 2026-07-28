import { useEffect, useRef, useState, useCallback } from 'react';
import { api } from 'aws-blocks';
import type { RealtimeSubscription } from '@aws-blocks/blocks';
import type { ConnectionState, ResultSnapshot } from '../types';

/**
 * Live results for one poll: joins its realtime channel and keeps a
 * revision-gated snapshot in state.
 *
 * Contract (per the Realtime block's own best practices — it is
 * fire-and-forget with no message buffering):
 *   1. subscribe FIRST
 *   2. await sub.established
 *   3. THEN load the durable snapshot from the tables (getResults) — this
 *      is what recovers anything published in the window before step 2
 *      resolved, since realtime alone would silently miss it
 *   4. apply any incoming snapshot (realtime or durable) ONLY if its
 *      revision is strictly newer than the last one applied — this is
 *      what stops a stale, out-of-order publish from clobbering fresher
 *      state
 *   5. on an unexpected disconnect, re-fetch the channel (a fresh
 *      authorization / token, not a reused stale one), resubscribe, and
 *      reload the durable snapshot again — the WebSocket is never treated
 *      as the system of record
 */
export function usePollResults(pollId: string) {
  const [snapshot, setSnapshot] = useState<ResultSnapshot | null>(null);
  const [connection, setConnection] = useState<ConnectionState>('connecting');
  const lastRevisionRef = useRef(0);

  const applySnapshot = useCallback((next: ResultSnapshot) => {
    if (next.revision <= lastRevisionRef.current) return; // stale — never overwrite newer state
    lastRevisionRef.current = next.revision;
    setSnapshot(next);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let sub: RealtimeSubscription | undefined;

    async function connect(isReconnect: boolean) {
      setConnection(isReconnect ? 'reconnecting' : 'connecting');
      try {
        // A fresh channel handle each time — never reuse one across a
        // disconnect, since its authorization token may no longer be valid.
        const channel = await api.joinPoll(pollId);
        if (cancelled) return;

        sub = channel.subscribe({
          onMessage: (snap) => {
            if (!cancelled) applySnapshot(snap);
          },
          onDisconnect: (reason) => {
            if (cancelled || reason === 'client') return; // 'client' = our own unsubscribe(), not a real drop
            connect(true);
          },
        });

        await sub.established;
        if (cancelled) return;
        setConnection('connected');

        // Realtime delivers nothing published before this subscription was
        // established — load the canonical snapshot from durable storage
        // now to backfill anything missed (first load, or the gap since
        // the last disconnect).
        const durable = await api.getResults(pollId);
        if (!cancelled) applySnapshot(durable);
      } catch {
        if (!cancelled) setConnection('disconnected');
      }
    }

    connect(false);
    return () => {
      cancelled = true;
      sub?.unsubscribe();
    };
  }, [pollId, applySnapshot]);

  return { snapshot, connection };
}
