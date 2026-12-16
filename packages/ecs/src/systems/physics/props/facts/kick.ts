import { Physics } from '@physics';
import type { Vec3 } from '../../../../types/types';
import type { ParticleRandom } from '../../../rendering/particles/random';
import type { AwayInput, KickInput } from '../protocol';

/**
 * The velocity `kick` gives one prop at `position`, into `out` at `offset`: the kick's own, or
 * its throw's from there (LobInput, AwayInput), plus a part drawn uniformly from the ball `spread` times its
 * speed across, so no two props fly alike. A jolt's is turned, `outward` of its speed, away from where it set off along the ground.
 */
export function kickVelocity(
  out: { [k: number]: number },
  offset: number,
  kick: KickInput,
  random: ParticleRandom,
  position: Vec3,
): void {
  const { spread, jolt } = kick;
  const given = kick.velocity;
  let [vx, vy, vz] =
    'to' in given
      ? Physics.Motion.lob(position, given.to, given.rise, given.gravity)
      : 'away' in given
        ? awayFrom(given, position)
        : given;
  if (jolt) {
    const dx = position[0] - jolt.center[0];
    const dz = position[2] - jolt.center[2];
    const across = Math.hypot(dx, dz);
    const outward = across > 0 ? (jolt.outward * Math.hypot(vx, vy, vz)) / across : 0;
    const own = 1 - jolt.outward;
    vx = vx * own + dx * outward;
    vy = vy * own;
    vz = vz * own + dz * outward;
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

function awayFrom({ from, away, up }: AwayInput, position: Vec3): Vec3 {
  const dx = position[0] - from[0];
  const dz = position[2] - from[2];
  const across = Math.hypot(dx, dz);
  return across > 0 ? [(dx * away) / across, up, (dz * away) / across] : [0, up, 0];
}
