import type { HoldInput } from './protocol';

/**
 * The acceleration a hold gives a prop at `position` (world units a second²), into `out` at
 * `offset`: its uniform acceleration plus its attraction toward its core, which has no way to
 * point at the core itself.
 */
export function holdAcceleration(
  out: { [k: number]: number },
  offset: number,
  hold: HoldInput,
  position: ArrayLike<number>,
): void {
  const { acceleration, attraction, core } = hold;
  const dx = core[0] - position[0];
  const dy = core[1] - position[1];
  const dz = core[2] - position[2];
  const distance = Math.hypot(dx, dy, dz);
  const toward = attraction > 0 && distance > 0 ? attraction / distance : 0;
  out[offset] = acceleration[0] + dx * toward;
  out[offset + 1] = acceleration[1] + dy * toward;
  out[offset + 2] = acceleration[2] + dz * toward;
}
