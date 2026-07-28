import { AnimatedNumber } from './AnimatedNumber';
import type { BoardRow } from '../hooks/useStatusBoard';

type Tone = 'up' | 'degraded' | 'down' | 'neutral';

function SummaryCard({ label, value, tone, note }: { label: string; value: number | null; tone: Tone; note: string }) {
  return (
    <div className="summary-card">
      <span className="summary-card-label">{label}</span>
      {value === null ? (
        <span className={`summary-card-value mono summary-card-value--${tone}`}>—</span>
      ) : (
        <AnimatedNumber value={value} className={`summary-card-value summary-card-value--${tone}`} />
      )}
      <span className="summary-card-note">{note}</span>
    </div>
  );
}

export function SummaryStrip({ rows }: { rows: BoardRow[] }) {
  let up = 0;
  let degraded = 0;
  let down = 0;
  for (const row of rows) {
    const status = row.latest?.lastStatus ?? 'unknown';
    if (status === 'up') up++;
    else if (status === 'degraded') degraded++;
    else if (status === 'down') down++;
  }

  return (
    <div className="summary-strip">
      <SummaryCard label="Operational" value={up} tone="up" note={`of ${rows.length} servers`} />
      <SummaryCard label="Degraded" value={degraded} tone="degraded" note="soft signal — investigate" />
      <SummaryCard label="Down" value={down} tone="down" note="needs attention" />
      {/* Latency isn't in the public Latest snapshot (only individual Probe
          records carry latencyMs, and those are only reachable via the
          owner-authenticated triage tool) — shown honestly as unavailable
          rather than fabricated. */}
      <SummaryCard label="Avg latency" value={null} tone="neutral" note="not publicly exposed" />
    </div>
  );
}
