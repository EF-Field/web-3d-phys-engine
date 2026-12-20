import { useEffect, useState } from 'react';

/**
 * Re-renders the component every animation frame for as long as it is mounted: for fields that
 * show values the engine moves behind them (the orbit, a simulation's counts). Mounted only while
 * on screen, so nothing repaints what nobody looks at.
 */
export function useFrameTick(): () => void {
  const [, setTick] = useState(0);
  useEffect(() => {
    let frame = requestAnimationFrame(function tick() {
      setTick((n) => n + 1);
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  return () => setTick((n) => n + 1);
}
