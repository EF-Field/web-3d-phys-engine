import type { MotionImpulse } from '../../components/combat/MotionImpulsesComponent';
import type { Vec3 } from '../../types/types';

// kg/m³ of the air a move pushes: the open air's, which a place's own air departs little from
export const AIR_DENSITY = 1.2;

/**
 * What a blade gives the air it sweeps through in a step, metres and seconds: the blade ran
 * from the segment (`before`: its two ends) to (`from`, `to`), `radius` thick. The air in the
 * swept slab takes `share` of the blade's speed there, and never more than `left` N·s, what
 * the weapon still has of its own momentum to give. Undefined for a blade that did not move.
 */
export function sweepImpulse(
  before: ArrayLike<number>,
  from: ArrayLike<number>,
  to: ArrayLike<number>,
  radius: number,
  dt: number,
  share: number,
  left: number,
): Extract<MotionImpulse, { shape: 'box' }> | undefined {
  const low: Vec3 = [Infinity, Infinity, Infinity];
  const high: Vec3 = [-Infinity, -Infinity, -Infinity];
  const moved: Vec3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const ends = [before[k], before[3 + k], from[k], to[k]];
    low[k] = Math.min(...ends) - radius;
    high[k] = Math.max(...ends) + radius;
    // The blade's middle
    moved[k] = 0.5 * (from[k] + to[k]) - 0.5 * (before[k] + before[3 + k]);
  }
  const distance = Math.hypot(moved[0], moved[1], moved[2]);
  if (!(distance > 0) || !(dt > 0)) return undefined;
  const length = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
  // The slab the blade's broad side went through
  const volume = length * 2 * radius * distance;
  const speed = distance / dt;
  const given = Math.min(AIR_DENSITY * volume * speed * share, Math.max(0, left));
  if (!(given > 0)) return undefined;
  return {
    shape: 'box',
    center: [0.5 * (low[0] + high[0]), 0.5 * (low[1] + high[1]), 0.5 * (low[2] + high[2])],
    size: [high[0] - low[0], high[1] - low[1], high[2] - low[2]],
    impulse: [
      (given * moved[0]) / distance,
      (given * moved[1]) / distance,
      (given * moved[2]) / distance,
    ],
  };
}

/**
 * What a landing gives the air around it, metres: `mass` kg coming down at `speed` m/s has
 * ½·m·v² J, `share` of which sets the air within `radius` (a hemisphere of it) moving outward:
 * M·u with ½·M·u² that energy.
 */
export function slamImpulse(
  center: ArrayLike<number>,
  radius: number,
  mass: number,
  speed: number,
  share: number,
): Extract<MotionImpulse, { shape: 'ring' }> | undefined {
  const energy = 0.5 * mass * speed * speed * share;
  const air = AIR_DENSITY * (2 / 3) * Math.PI * radius ** 3;
  if (!(energy > 0) || !(air > 0)) return undefined;
  return {
    shape: 'ring',
    center: [center[0], center[1], center[2]],
    radius,
    height: radius / 2,
    impulse: Math.sqrt(2 * energy * air),
  };
}

// The share of its own speed a body leaves the air it moves through with: a bluff body's drag
const BODY_SHARE = 0.5;
// m/s: faster than this an entity was placed, not moved
const PLACED = 50;

/**
 * What a body gives the air it moves through in a step, metres: `volume` m³ standing `height`
 * tall went from `before` to `at` (its feet). The air in the room its front went through takes
 * a share of its speed. Undefined for a body that stood, or was put somewhere else.
 */
export function wakeImpulse(
  before: ArrayLike<number>,
  at: ArrayLike<number>,
  volume: number,
  height: number,
  dt: number,
): Extract<MotionImpulse, { shape: 'box' }> | undefined {
  const moved: Vec3 = [at[0] - before[0], at[1] - before[1], at[2] - before[2]];
  const distance = Math.hypot(moved[0], moved[1], moved[2]);
  if (!(distance > 0) || !(dt > 0) || !(volume > 0) || !(height > 0)) return undefined;
  const speed = distance / dt;
  if (speed > PLACED) return undefined;
  // As wide as it is deep
  const width = Math.sqrt(volume / height);
  const given = AIR_DENSITY * width * height * distance * speed * BODY_SHARE;
  return {
    shape: 'box',
    center: [
      0.5 * (at[0] + before[0]),
      0.5 * (at[1] + before[1]) + 0.5 * height,
      0.5 * (at[2] + before[2]),
    ],
    size: [width + Math.abs(moved[0]), height + Math.abs(moved[1]), width + Math.abs(moved[2])],
    impulse: [
      (given * moved[0]) / distance,
      (given * moved[1]) / distance,
      (given * moved[2]) / distance,
    ],
  };
}
