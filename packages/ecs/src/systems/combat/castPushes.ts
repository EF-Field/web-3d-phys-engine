import { Physics } from '@physics';

// What a move gives the air, metres and seconds: the shapes a blade, a body and an impact act on
// and the momentum they give it there.

/** Momentum given to the air within a shape at once, N·s. */
export interface Push {
  shape: Physics.Volume.Shape;
  impulse: Physics.Vec3;
}

/** Momentum given outward from a cylinder's axis to its air, along the ground. */
export interface Blast {
  shape: Physics.Volume.Cylinder;
  // N·s in all, and m/s it sets the air within moving at
  impulse: number;
  speed: number;
}

/**
 * What a blade gives the air it sweeps through in a step: the blade ran from the segment
 * (`before`: its two ends) to (`from`, `to`), reaching `radius` around it and meeting the air
 * `front` wide across its motion (its thickness edge first, its width flat first). The air in
 * the swept slab takes `share` of the blade's speed there, and never more than `left` N·s, what
 * the weapon still has of its own momentum to give; it is given to the capsule about the swept
 * place. Undefined for a blade that did not move.
 */
export function sweepPush(
  before: ArrayLike<number>,
  from: ArrayLike<number>,
  to: ArrayLike<number>,
  radius: number,
  front: number,
  dt: number,
  share: number,
  left: number,
): Push | undefined {
  const moved: Physics.Vec3 = [0, 0, 0];
  const start: Physics.Vec3 = [0, 0, 0];
  const end: Physics.Vec3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    // The blade's middle
    moved[k] = 0.5 * (from[k] + to[k]) - 0.5 * (before[k] + before[3 + k]);
    start[k] = 0.5 * (before[k] + from[k]);
    end[k] = 0.5 * (before[3 + k] + to[k]);
  }
  const distance = Math.hypot(moved[0], moved[1], moved[2]);
  if (!(distance > 0) || !(dt > 0)) return undefined;
  const length = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
  // The slab the blade's front went through
  const volume = length * front * distance;
  const speed = distance / dt;
  const given = Math.min(
    Physics.Fluid.sweptMomentum(Physics.const.AIR_DENSITY, volume, speed, share),
    Math.max(0, left),
  );
  if (!(given > 0)) return undefined;
  return {
    shape: { kind: 'capsule', from: start, to: end, radius: radius + distance / 2 },
    impulse: [
      (given * moved[0]) / distance,
      (given * moved[1]) / distance,
      (given * moved[2]) / distance,
    ],
  };
}

// s: how old a blast wave is when the air takes it on. A stronger impact's wave has run further
// by then, and runs faster (Sedov–Taylor: R = (E·t²/ρ)^(1/5), both growing as E^(1/5))
const BLAST_AGE = 0.19;

/**
 * What an impact on the ground at `center` gives the air around it: `energy` J sets the air of
 * the disc around it, half as high, moving outward at u, ½·M·u² that energy. The disc is as wide
 * as the wave of that energy has run at BLAST_AGE, so a stronger impact reaches further and its
 * air runs faster.
 */
export function impactBlast(center: ArrayLike<number>, energy: number): Blast | undefined {
  if (!(energy > 0)) return undefined;
  const radius = ((energy * BLAST_AGE * BLAST_AGE) / Physics.const.AIR_DENSITY) ** 0.2;
  const shape: Physics.Volume.Cylinder = {
    kind: 'cylinder',
    base: [center[0], center[1], center[2]],
    radius,
    height: radius / 2,
  };
  const air = Physics.const.AIR_DENSITY * Physics.Volume.measure(shape);
  const speed = Math.sqrt((2 * energy) / air);
  return { shape, impulse: air * speed, speed };
}

// The ground's loose top layer, which an impact sets moving: m deep, kg/m³ (dry soil, litter)
const GROUND_LAYER = 0.02;
const GROUND_DENSITY = 1500;
// Of the ground's speed at a point, the part it moves outward from the impact with, the rest up
const JOLT_OUTWARD = 0.3;
// m: how high over the ground what lies on it reaches, for a jolt to throw it
const JOLT_REACH = 0.3;

/** The ground jolted at once about an impact: what lies on it is thrown with it. */
export interface Jolt {
  // The ground's disc, up to what rests on it
  shape: Physics.Volume.Cylinder;
  // m/s up at the impact, falling to none at the disc's rim; turned `outward` from it
  speed: number;
  outward: number;
}

/**
 * What an impact on the ground at `center` gives the ground around it: `energy` J sets its loose
 * top layer within `radius` jumping, at a speed falling linearly from the impact out to the rim,
 * whose kinetic energy is that energy (½·M·u² over the disc, weighted by the falloff squared, is
 * 1/6 of the layer's ½·M·u₀²). What lies on that ground goes up with it, however heavy: unlike
 * the air's drag, a jolt through what holds a thing up does not care for its mass.
 */
export function impactJolt(
  center: ArrayLike<number>,
  energy: number,
  radius: number,
): Jolt | undefined {
  if (!(energy > 0) || !(radius > 0)) return undefined;
  const layer = GROUND_DENSITY * Math.PI * radius * radius * GROUND_LAYER;
  return {
    shape: {
      kind: 'cylinder',
      base: [center[0], center[1] - JOLT_REACH / 2, center[2]],
      radius,
      height: JOLT_REACH * 1.5,
    },
    speed: Math.sqrt((12 * energy) / layer),
    outward: JOLT_OUTWARD,
  };
}

// m/s: faster than this an entity was placed, not moved
const PLACED = 50;

/**
 * What a body gives the air it moves through in a step: `volume` m³ standing `height` tall went
 * from `before` to `at` (its feet) through air moving at `air` m/s. The air takes the body's drag
 * (an upright one's) over the step, Δv the body's velocity relative to the air: air already
 * going along with the body takes nothing more, so a walk never drives the air past the walker's
 * own speed. It is given to the upright capsule about the place the body went through. Undefined
 * for a body the air keeps pace with, or one put somewhere else.
 */
export function wakePush(
  before: ArrayLike<number>,
  at: ArrayLike<number>,
  volume: number,
  height: number,
  dt: number,
  air: ArrayLike<number>,
): Push | undefined {
  if (!(dt > 0) || !(volume > 0) || !(height > 0)) return undefined;
  const moved: Physics.Vec3 = [at[0] - before[0], at[1] - before[1], at[2] - before[2]];
  const distance = Math.hypot(moved[0], moved[1], moved[2]);
  if (distance / dt > PLACED) return undefined;
  const relative: Physics.Vec3 = [
    moved[0] / dt - air[0],
    moved[1] / dt - air[1],
    moved[2] / dt - air[2],
  ];
  const speed = Math.hypot(relative[0], relative[1], relative[2]);
  if (!(speed > 0)) return undefined;
  // As wide as it is deep
  const width = Math.sqrt(volume / height);
  const drag = Physics.Fluid.dragForce(
    [0, 0, 0],
    Physics.const.AIR_DENSITY,
    Physics.Fluid.Upright.dragArea(width, height),
    relative,
  );
  const radius = width / 2 + distance / 2;
  const x = 0.5 * (at[0] + before[0]);
  const y = 0.5 * (at[1] + before[1]);
  const z = 0.5 * (at[2] + before[2]);
  return {
    shape: {
      kind: 'capsule',
      from: [x, y + Math.min(radius, height / 2), z],
      to: [x, y + Math.max(height - radius, height / 2), z],
      radius,
    },
    impulse: [drag[0] * dt, drag[1] * dt, drag[2] * dt],
  };
}
