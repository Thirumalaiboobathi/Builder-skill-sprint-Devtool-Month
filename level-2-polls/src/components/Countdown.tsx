import { useEffect, useState } from 'react';

function formatRemaining(ms: number): string {
  if (ms <= 0) return '0:00';
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

/** Ticking time-remaining-until-close display, tabular numerals throughout. */
export function Countdown({ closesAt }: { closesAt: string }) {
  const target = Date.parse(closesAt);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const remaining = target - now;

  return (
    <span className="tabular" style={{ color: remaining <= 60_000 ? 'var(--danger)' : 'var(--text-mid)' }}>
      {remaining <= 0 ? 'closing…' : `closes in ${formatRemaining(remaining)}`}
    </span>
  );
}
