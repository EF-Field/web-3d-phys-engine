import type { Vec3 } from '../../../types/types';
import type { ParticleRandom } from '../../rendering/particles/random';
import type { KickInput } from './protocol';

/**
 * The velocity `kick` gives one prop at `position`, into `out` at `offset`: the kick's own, plus
 * a part drawn uniformly from the ball `spread` times its speed across, so no two props fly
 * alike. A jolt's own falls off from its region's axis to its rim, turned outward from the axis.
 */
export function kickVelocity(
  out: { [k: number]: number },
  offset: number,
  kick: KickInput,
  random: ParticleRandom,
  position: Vec3,
): void {
  const { spread, jolt, region } = kick;
  let [vx, vy, vz] = kick.velocity;
  if (jolt && region.kind === 'cylinder') {
    const dx = position[0] - region.base[0];
    const dz = position[2] - region.base[2];
    const across = Math.hypot(dx, dz);
    const left = Math.max(0, 1 - across / region.radius);
    const speed = Math.hypot(vx, vy, vz) * left;
    const outward = across > 0 ? (jolt.outward * speed) / across : 0;
    const up = (1 - jolt.outward) * left;
    vx = vx * up + dx * outward;
    vy = vy * up;
    vz = vz * up + dz * outward;
  }
  let x = 0;
  let y = 0;
  let z = 0;
  if (spread > 0) {
    do {
      x = 2 * random.next() - 1;
      y = 2 * random.next() - 1;
      z = 2 * random.next() - 1;
    } while (x * x + y * y + z * z > 1);
    const scale = spread * Math.hypot(vx, vy, vz);
    x *= scale;
    y *= scale;
    z *= scale;
  }
  out[offset] = vx + x;
  out[offset + 1] = vy + y;
  out[offset + 2] = vz + z;
}
