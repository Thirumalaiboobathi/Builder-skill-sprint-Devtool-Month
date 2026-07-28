import { useCallback, useEffect, useState } from 'react';
import { api } from 'aws-blocks';
import { usePollResults } from '../hooks/usePollResults';
import { ConnectionIndicator } from './ConnectionIndicator';
import { Countdown } from './Countdown';
import { PollResults } from './PollResults';
import type { Poll } from '../types';

type PressPhase = 'idle' | 'pressed' | 'shake';

type VoteBanner = { kind: 'already-voted' | 'late-vote-rejected' | 'poll-closed' | 'error'; message: string };

/**
 * The per-poll view. Covers every state the spec calls out: loading,
 * connecting/connected/reconnecting/disconnected (via ConnectionIndicator,
 * driven by usePollResults), empty (inside PollResults), voted,
 * already-voted-rejected, poll-closed, and late-vote-rejected (all three
 * of the latter surface as an inline banner right next to the bars, never
 * a toast).
 */
export function PollPage({ pollId }: { pollId: string }) {
  const [poll, setPoll] = useState<Poll | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const { snapshot, connection } = usePollResults(pollId);

  const [myVote, setMyVote] = useState<string | null>(null);
  const [alreadyVotedLocked, setAlreadyVotedLocked] = useState(false);
  const [pressedOptionId, setPressedOptionId] = useState<string | null>(null);
  const [pressPhase, setPressPhase] = useState<PressPhase>('idle');
  const [banner, setBanner] = useState<VoteBanner | null>(null);

  useEffect(() => {
    let cancelled = false;
    setPoll(null);
    setLoadError(null);
    setMyVote(null);
    setAlreadyVotedLocked(false);
    setBanner(null);
    api.getPoll(pollId)
      .then((p) => { if (!cancelled) setPoll(p); })
      .catch((err) => { if (!cancelled) setLoadError(err instanceof Error ? err.message : 'Poll not found.'); });
    return () => { cancelled = true; };
  }, [pollId]);

  const status = snapshot?.status ?? poll?.status ?? 'open';
  const locked = myVote !== null || alreadyVotedLocked || status === 'closed';

  const castVote = useCallback(async (optionId: string) => {
    if (locked || pressPhase === 'pressed') return;
    setPressedOptionId(optionId);
    setPressPhase('pressed');
    setBanner(null);
    try {
      const result = await api.vote(pollId, optionId);
      if (result.outcome === 'accepted') {
        setMyVote(optionId);
        setPressPhase('idle');
        return;
      }
      setPressPhase('shake');
      if (result.outcome === 'already-voted') {
        setAlreadyVotedLocked(true);
        setBanner({ kind: 'already-voted', message: "You've already voted on this poll." });
      } else if (result.outcome === 'late-vote-rejected') {
        setBanner({ kind: 'late-vote-rejected', message: 'This poll closed just as you voted — it was not counted.' });
      } else {
        setBanner({ kind: 'poll-closed', message: 'This poll is closed.' });
      }
    } catch (err) {
      setPressPhase('shake');
      setBanner({ kind: 'error', message: err instanceof Error ? err.message : 'Failed to vote.' });
    } finally {
      window.setTimeout(() => setPressPhase((p) => (p === 'shake' ? 'idle' : p)), 320);
    }
  }, [locked, pressPhase, pollId]);

  if (loadError) {
    return <p style={{ color: 'var(--danger)' }}>{loadError}</p>;
  }
  if (!poll) {
    return <p style={{ color: 'var(--text-mid)' }}>Loading poll…</p>;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-2)' }}>
          <ConnectionIndicator connection={connection} />
          {status === 'open' && <Countdown closesAt={poll.closesAt} />}
        </div>
        <h2 style={{ fontFamily: 'var(--font-display)', fontSize: 'var(--text-2xl)', margin: 0, lineHeight: 1.25, color: 'var(--text-hi)' }}>
          {poll.question}
        </h2>
        <p className="tabular" style={{ color: 'var(--text-low)', fontSize: 'var(--text-xs)', fontFamily: 'var(--font-mono)', marginTop: 'var(--space-2)' }}>
          {poll.pollId}
        </p>
      </div>

      {banner && (
        <div
          style={{
            fontSize: 'var(--text-sm)',
            color: banner.kind === 'error' ? 'var(--danger)' : 'var(--text-mid)',
            background: 'var(--ink-1)',
            border: '1px solid var(--hairline)',
            borderRadius: 'var(--radius)',
            padding: 'var(--space-2) var(--space-3)',
          }}
        >
          {banner.message}
        </div>
      )}

      <PollResults
        poll={poll}
        snapshot={snapshot}
        interactive={!locked}
        myVote={myVote}
        pressedOptionId={pressedOptionId}
        pressPhase={pressPhase}
        onSelect={castVote}
      />
    </div>
  );
}
