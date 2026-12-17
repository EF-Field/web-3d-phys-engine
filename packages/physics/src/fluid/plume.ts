import { GRAVITY } from '../constants';

/**
 * m/s a gas at `temperature` K rises at over a source `width` m across in a fluid at `ambient`
 * K: the speed buoyancy gives it over the source's width, w = sqrt(g·D·ΔT/T). Zero for a gas no
 * warmer than what is around it.
 */
export function riseSpeed(width: number, temperature: number, ambient: number): number {
  const lift = Math.max(0, (temperature - ambient) / ambient);
  return Math.sqrt(GRAVITY * width * lift);
}
