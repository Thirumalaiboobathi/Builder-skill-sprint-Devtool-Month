import { useEffect, useRef, useState } from 'react';
import { AnimatedNumber } from './AnimatedNumber';
import type { PollOption } from '../types';

type PressState = 'idle' | 'pressed' | 'shake';

type Props = {
  option: PollOption;
  count: number;
  totalVotes: number;
  isLeader: boolean;
  status: 'open' | 'closed';
  interactive: boolean;
  pressState: PressState;
  isMyVote: boolean;
  onSelect: () => void;
};

/**
 * One option's row: label, live percentage + raw count, and (while the poll
 * is open and the caller hasn't voted yet) the click target for voting.
 *
 * Animations implemented here:
 *  1. bar width transitions with spring easing (CSS `transition`, naturally
 *     interruptible — a new width mid-flight retargets smoothly, no JS needed)
 *  3. a brief accent-glow pulse when THIS bar's count changes (detected by
 *     comparing against the previous render, not a parent-supplied flag)
 *  4. a slow breathing accent edge while this option is the leader and the
 *     poll is open — killed immediately once closed or no longer leading
 *  6. optimistic press state on click, settling into confirmed or a shake
 *     on rejection (driven by the parent's vote flow via `pressState`)
 *  7. bar desaturates toward the neutral "closed" color once the poll closes
 */
export function ResultBar({
  option,
  count,
  totalVotes,
  isLeader,
  status,
  interactive,
  pressState,
  isMyVote,
  onSelect,
}: Props) {
  const pct = totalVotes > 0 ? (count / totalVotes) * 100 : 0;
  const [pulsing, setPulsing] = useState(false);
  const prevCountRef = useRef(count);

  useEffect(() => {
    if (prevCountRef.current === count) return;
    prevCountRef.current = count;
    setPulsing(true);
    const id = window.setTimeout(() => setPulsing(false), 900);
    return () => window.clearTimeout(id);
  }, [count]);

  const closed = status === 'closed';
  const fillColor = closed ? 'var(--closed-bar)' : isLeader && totalVotes > 0 ? 'var(--accent)' : 'var(--neutral-bar)';

  const classes = [
    pulsing && !closed ? 'anim-bar-pulse' : '',
    isLeader && !closed && totalVotes > 0 ? 'anim-leader-breathe' : '',
    pressState === 'shake' ? 'anim-shake' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const Wrapper = interactive ? 'button' : 'div';

  return (
    <Wrapper
      onClick={interactive ? onSelect : undefined}
      disabled={interactive ? pressState === 'pressed' : undefined}
      className={classes}
      style={{
        display: 'block',
        width: '100%',
        textAlign: 'left',
        background: 'transparent',
        border: 'none',
        padding: 0,
        cursor: interactive ? 'pointer' : 'default',
        borderRadius: 'var(--radius)',
        opacity: pressState === 'pressed' ? 0.7 : 1,
        transition: `opacity 150ms var(--ease-out)`,
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'baseline',
          marginBottom: 'var(--space-1)',
          fontSize: 'var(--text-base)',
        }}
      >
        <span style={{ color: 'var(--text-hi)', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
          {option.label}
          {isMyVote && (
            <span style={{ fontSize: 'var(--text-xs)', color: 'var(--accent)', border: '1px solid var(--accent-dim)', borderRadius: 'var(--radius)', padding: '1px 6px' }}>
              your vote
            </span>
          )}
        </span>
        <span className="tabular" style={{ color: 'var(--text-mid)', fontSize: 'var(--text-sm)', display: 'flex', gap: 'var(--space-2)' }}>
          <AnimatedNumber value={count} /> <span style={{ color: 'var(--text-low)' }}>·</span>{' '}
          <AnimatedNumber value={Math.round(pct)} suffix="%" />
        </span>
      </div>
      <div
        style={{
          position: 'relative',
          height: 10,
          background: 'var(--ink-2)',
          borderRadius: 'var(--radius)',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            height: '100%',
            width: `${pct}%`,
            background: fillColor,
            borderRadius: 'var(--radius)',
            transition: `width var(--dur-bar) var(--ease-spring), background-color var(--dur-close) var(--ease-out)`,
          }}
        />
      </div>
    </Wrapper>
  );
}
