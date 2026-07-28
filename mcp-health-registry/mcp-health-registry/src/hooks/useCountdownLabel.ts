import { useEffect, useState } from 'react';

/** Formats "Xm Ys" until `targetMs`, ticking every second. Returns null once
 * expired or when there's no target. */
export function useCountdownLabel(targetMs: number | null): string | null {
  const [, tick] = useState(0);

  useEffect(() => {
    if (!targetMs) return;
    const id = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [targetMs]);

  if (!targetMs) return null;
  const remainingMs = targetMs - Date.now();
  if (remainingMs <= 0) return null;
  const totalSec = Math.ceil(remainingMs / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}m ${s}s`;
}
