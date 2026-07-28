import { useEffect, useRef, useState } from 'react';
import { useReducedMotion } from '../hooks/useReducedMotion';

const DURATION_MS = 400;

function easeOut(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

type Props = {
  value: number;
  suffix?: string;
  className?: string;
};

/**
 * A number that counts up (or down) to its new value instead of hard-swapping —
 * animation requirement #2. Interruptible: a value change mid-tween retargets
 * from whatever is currently on screen, not from the previous target.
 */
export function AnimatedNumber({ value, suffix = '', className }: Props) {
  const [display, setDisplay] = useState(value);
  const displayRef = useRef(value);
  const reduced = useReducedMotion();

  useEffect(() => {
    if (reduced) {
      displayRef.current = value;
      setDisplay(value);
      return;
    }
    if (displayRef.current === value) return;

    const from = displayRef.current;
    const to = value;
    const start = performance.now();
    let raf = 0;

    function tick(now: number) {
      const t = Math.min(1, (now - start) / DURATION_MS);
      const next = from + (to - from) * easeOut(t);
      displayRef.current = next;
      setDisplay(Math.round(next));
      if (t < 1) raf = requestAnimationFrame(tick);
    }
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, reduced]);

  return (
    <span className={className ? `${className} tabular` : 'tabular'}>
      {display}
      {suffix}
    </span>
  );
}
