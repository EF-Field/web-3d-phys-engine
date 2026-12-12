import type { MotionImpulse } from '../../components/combat/MotionImpulsesComponent';
import type { Vec3 } from '../../types/types';

// kg/m³ of the air a move pushes: the open air's, which a place's own air departs little from
export const AIR_DENSITY = 1.2;

/**
 * What a blade gives the air it sweeps through in a step, metres and seconds: the blade ran
 * from the segment (`before`: its two ends) to (`from`, `to`), reaching `radius` around it and
 * meeting the air `front` wide across its motion (its thickness edge first, its width flat
 * first). The air in the swept slab takes `share` of the blade's speed there, and never more
 * than `left` N·s, what the weapon still has of its own momentum to give. Undefined for a blade
 * that did not move.
 */
export function sweepImpulse(
  before: ArrayLike<number>,
  from: ArrayLike<number>,
  to: ArrayLike<number>,
  radius: number,
  front: number,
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
  // The slab the blade's front went through
  const volume = length * front * distance;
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
 * What an impact on the ground gives the air around it, metres: `energy` J sets the air within
 * `radius` (a hemisphere of it) moving outward: M·u with ½·M·u² that energy. A landing's is a
 * share of the ½·m·v² it comes down with.
 */
export function slamImpulse(
  center: ArrayLike<number>,
  radius: number,
  energy: number,
): Extract<MotionImpulse, { shape: 'ring' }> | undefined {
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

// A bluff body's drag coefficient: a standing person's, about one
const BODY_DRAG = 1;
// m/s: faster than this an entity was placed, not moved
const PLACED = 50;

/**
 * What a body gives the air it moves through in a step, metres: `volume` m³ standing `height`
 * tall went from `before` to `at` (its feet) through air moving at `air` m/s. The air takes the
 * body's drag, ½·ρ·Cd·A·|Δv|·Δv over the step, Δv the body's velocity relative to the air: air
 * already going along with the body takes nothing more, so a walk never drives the air past the
 * walker's own speed. Undefined for a body the air keeps pace with, or one put somewhere else.
 */
export function wakeImpulse(
  before: ArrayLike<number>,
  at: ArrayLike<number>,
  volume: number,
  height: number,
  dt: number,
  air: ArrayLike<number>,
): Extract<MotionImpulse, { shape: 'box' }> | undefined {
  if (!(dt > 0) || !(volume > 0) || !(height > 0)) return undefined;
  const moved: Vec3 = [at[0] - before[0], at[1] - before[1], at[2] - before[2]];
  if (Math.hypot(moved[0], moved[1], moved[2]) / dt > PLACED) return undefined;
  const relative: Vec3 = [moved[0] / dt - air[0], moved[1] / dt - air[1], moved[2] / dt - air[2]];
  const speed = Math.hypot(relative[0], relative[1], relative[2]);
  if (!(speed > 0)) return undefined;
  // As wide as it is deep
  const width = Math.sqrt(volume / height);
  const given = 0.5 * AIR_DENSITY * BODY_DRAG * width * height * speed * speed * dt;
  return {
    shape: 'box',
    center: [
      0.5 * (at[0] + before[0]),
      0.5 * (at[1] + before[1]) + 0.5 * height,
      0.5 * (at[2] + before[2]),
    ],
    size: [width + Math.abs(moved[0]), height + Math.abs(moved[1]), width + Math.abs(moved[2])],
    impulse: [
      (given * relative[0]) / speed,
      (given * relative[1]) / speed,
      (given * relative[2]) / speed,
    ],
  };
}
