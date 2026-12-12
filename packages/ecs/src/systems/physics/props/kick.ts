import type { ParticleRandom } from '../../rendering/particles/random';
import type { KickInput } from './protocol';

/**
 * The velocity `kick` gives one prop, into `out` at `offset`: the kick's own, plus a part drawn
 * uniformly from the ball `spread` times its speed across, so no two props fly alike.
 */
export function kickVelocity(
  out: { [k: number]: number },
  offset: number,
  kick: KickInput,
  random: ParticleRandom,
): void {
  const { velocity, spread } = kick;
  let x = 0;
  let y = 0;
  let z = 0;
  if (spread > 0) {
    do {
      x = 2 * random.next() - 1;
      y = 2 * random.next() - 1;
      z = 2 * random.next() - 1;
    } while (x * x + y * y + z * z > 1);
    const scale = spread * Math.hypot(velocity[0], velocity[1], velocity[2]);
    x *= scale;
    y *= scale;
    z *= scale;
  }
  out[offset] = velocity[0] + x;
  out[offset + 1] = velocity[1] + y;
  out[offset + 2] = velocity[2] + z;
}
