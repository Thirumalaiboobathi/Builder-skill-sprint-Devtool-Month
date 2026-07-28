import { useEffect, useState } from 'react';

const QUERY = '(prefers-reduced-motion: reduce)';

/**
 * The CSS half of reduced-motion support (see tokens.css) collapses
 * transition/animation durations to ~0. It can't do anything about
 * hand-rolled requestAnimationFrame loops (count-up, spring retargeting) —
 * those read this hook and jump straight to the final value instead.
 */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia(QUERY).matches : false,
  );

  useEffect(() => {
    const mql = window.matchMedia(QUERY);
    const handler = () => setReduced(mql.matches);
    mql.addEventListener('change', handler);
    return () => mql.removeEventListener('change', handler);
  }, []);

  return reduced;
}
