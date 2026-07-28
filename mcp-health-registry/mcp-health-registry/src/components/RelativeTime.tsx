import { useEffect, useState } from 'react';

const REFRESH_MS = 30_000;

export function formatRelativeTime(iso: string | undefined): string {
  if (!iso) return 'never';
  const ms = Date.now() - new Date(iso).getTime();
  if (ms < 0) return 'just now';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}

export function RelativeTime({ iso }: { iso: string | undefined }) {
  const [, tick] = useState(0);

  useEffect(() => {
    const id = window.setInterval(() => tick((n) => n + 1), REFRESH_MS);
    return () => window.clearInterval(id);
  }, []);

  return <span className="mono tabular">{formatRelativeTime(iso)}</span>;
}
