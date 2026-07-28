import { useEffect, useRef, useState } from 'react';
import { useReducedMotion } from './useReducedMotion';
import type { BoardRow } from './useStatusBoard';

export type AnimKind = 'entering' | 'exiting' | 'status-changed' | 'refreshed';
export type AnimatedRow = BoardRow & { _anim: AnimKind | null };

/** Diffs successive `rows` snapshots into a display list carrying a
 * per-row animation hint: 'entering' for a server seen for the first
 * time, 'status-changed' when lastStatus flips, 'refreshed' when the
 * same status just got a new probe, 'exiting' for a server that
 * disappeared (kept rendered until its exit animation's onAnimationEnd
 * fires). Timing is driven entirely by CSS animationend, not timers —
 * no duration bookkeeping to leak or get out of sync with the stylesheet. */
export function useAnimatedRows(rows: Record<string, BoardRow>) {
  const reducedMotion = useReducedMotion();
  const [display, setDisplay] = useState<AnimatedRow[]>([]);
  const prevRowsRef = useRef<Record<string, BoardRow>>({});

  useEffect(() => {
    const prev = prevRowsRef.current;

    setDisplay((current) => {
      const byId = new Map(current.map((r) => [r.server.serverId, r]));
      const result: AnimatedRow[] = [];

      for (const [id, row] of Object.entries(rows)) {
        const prevRow = prev[id];
        let anim: AnimKind | null = null;
        if (!prevRow) {
          anim = 'entering';
        } else if (prevRow.latest?.lastStatus !== row.latest?.lastStatus) {
          anim = 'status-changed';
        } else if (prevRow.latest?.updatedAt !== row.latest?.updatedAt) {
          anim = 'refreshed';
        }
        result.push({ ...row, _anim: reducedMotion ? null : anim });
      }

      // Rows present before but gone now — keep rendering with an exit
      // animation until removeExiting() drops them for real.
      if (!reducedMotion) {
        for (const [id, prevRow] of Object.entries(prev)) {
          if (rows[id]) continue;
          const existing = byId.get(id);
          result.push(existing?._anim === 'exiting' ? existing : { ...prevRow, _anim: 'exiting' });
        }
      }

      return result;
    });

    prevRowsRef.current = rows;
  }, [rows, reducedMotion]);

  const clearAnim = (serverId: string) => {
    setDisplay((current) => current.map((r) => (r.server.serverId === serverId && r._anim !== 'exiting' ? { ...r, _anim: null } : r)));
  };

  const removeExiting = (serverId: string) => {
    setDisplay((current) => current.filter((r) => r.server.serverId !== serverId));
  };

  return { display, clearAnim, removeExiting };
}
