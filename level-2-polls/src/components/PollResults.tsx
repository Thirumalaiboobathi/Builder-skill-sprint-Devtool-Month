import { ResultBar } from './ResultBar';
import type { Poll, ResultSnapshot } from '../types';

type PressState = 'idle' | 'pressed' | 'shake';

type Props = {
  poll: Poll;
  snapshot: ResultSnapshot | null;
  interactive: boolean;
  myVote: string | null;
  pressedOptionId: string | null;
  pressPhase: PressState;
  onSelect: (optionId: string) => void;
};

/**
 * Results section: revision (small, monospaced — makes the concurrency
 * story visible during a demo), the designed empty state, and the option
 * bars. The "CLOSED" marker crossfades in as its own element (animation #7)
 * rather than the status just flipping a label in place.
 */
export function PollResults({ poll, snapshot, interactive, myVote, pressedOptionId, pressPhase, onSelect }: Props) {
  const status = snapshot?.status ?? poll.status;
  const counts = snapshot?.counts ?? {};
  const totalVotes = snapshot?.totalVotes ?? 0;
  const revision = snapshot?.revision ?? poll.revision;
  const closed = status === 'closed';

  const leaderOptionId = totalVotes > 0
    ? poll.options.reduce((best, opt) => ((counts[opt.optionId] ?? 0) > (counts[best.optionId] ?? 0) ? opt : best)).optionId
    : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span
          style={{
            fontSize: 'var(--text-xs)',
            color: closed ? 'var(--text-mid)' : 'var(--accent)',
            border: `1px solid ${closed ? 'var(--hairline)' : 'var(--accent-dim)'}`,
            borderRadius: 'var(--radius)',
            padding: '2px 8px',
            opacity: closed ? 1 : 1,
            transition: `color var(--dur-close) var(--ease-out), border-color var(--dur-close) var(--ease-out)`,
          }}
        >
          {closed ? 'CLOSED' : `${totalVotes} vote${totalVotes === 1 ? '' : 's'}`}
        </span>
        <span className="tabular" style={{ fontSize: 'var(--text-xs)', color: 'var(--text-low)', fontFamily: 'var(--font-mono)' }}>
          rev {revision}
        </span>
      </div>

      {totalVotes === 0 ? (
        <p style={{ color: 'var(--text-mid)', fontSize: 'var(--text-sm)', fontStyle: 'italic' }}>
          No votes yet — be the first to weigh in.
        </p>
      ) : null}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        {poll.options.map((option) => (
          <ResultBar
            key={option.optionId}
            option={option}
            count={counts[option.optionId] ?? 0}
            totalVotes={totalVotes}
            isLeader={option.optionId === leaderOptionId}
            status={status}
            interactive={interactive && !closed}
            pressState={pressedOptionId === option.optionId ? pressPhase : 'idle'}
            isMyVote={myVote === option.optionId}
            onSelect={() => onSelect(option.optionId)}
          />
        ))}
      </div>
    </div>
  );
}
