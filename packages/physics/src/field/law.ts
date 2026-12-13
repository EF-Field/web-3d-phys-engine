import type { Point, Vec3 } from '../vec';

/**
 * How a field accelerates what it reaches, per unit mass like gravity:
 * - `uniform`: `acceleration` everywhere, a plane field (gravity, a lift);
 * - `radial`: along the line from its source, outward for a positive `strength`, inward (an
 *   attractor) for a negative one. Within `core` of the source it grows from nothing in
 *   proportion to the distance, as inside a ball of even density, so what it draws in comes to
 *   rest about the source instead of crossing it; beyond, it keeps its full strength
 *   (`constant`) or falls off as the inverse square of the distance (`inverseSquare`, which needs
 *   a core).
 * Accelerations in length units a second², lengths in the units of the points it is evaluated at.
 */
export type Law =
  | { kind: 'uniform'; acceleration: Vec3 }
  | { kind: 'radial'; strength: number; core: number; falloff?: 'constant' | 'inverseSquare' };

/** The acceleration `law`, sourced at `source`, gives at `p`, into `out` at `offset`. */
export function accelerationAt(
  out: { [index: number]: number },
  offset: number,
  law: Law,
  source: Point,
  p: Point,
): void {
  if (law.kind === 'uniform') {
    out[offset] = law.acceleration[0];
    out[offset + 1] = law.acceleration[1];
    out[offset + 2] = law.acceleration[2];
    return;
  }
  const dx = p[0] - source[0];
  const dy = p[1] - source[1];
  const dz = p[2] - source[2];
  const distance = Math.hypot(dx, dy, dz);
  const scale = distance > 0 ? magnitude(law, distance) / distance : 0;
  out[offset] = dx * scale;
  out[offset + 1] = dy * scale;
  out[offset + 2] = dz * scale;
}

// The signed strength of a radial law `distance` from its source
function magnitude(law: Extract<Law, { kind: 'radial' }>, distance: number): number {
  const { strength, core } = law;
  if (distance < core) return (strength * distance) / core;
  return law.falloff === 'inverseSquare' ? strength * (core / distance) ** 2 : strength;
}

/**
 * The potential of `law`, sourced at `source`, at `p`, per unit mass: its acceleration is the
 * potential's downward slope. A radial law's is 0 at its source and continuous across its core.
 */
export function potentialOf(law: Law, source: Point, p: Point): number {
  if (law.kind === 'uniform') {
    const [x, y, z] = law.acceleration;
    return -(x * p[0] + y * p[1] + z * p[2]);
  }
  const { strength, core } = law;
  const distance = Math.hypot(p[0] - source[0], p[1] - source[1], p[2] - source[2]);
  if (distance < core) return (-strength * distance * distance) / (2 * core);
  return law.falloff === 'inverseSquare'
    ? (strength * core * core) / distance - 1.5 * strength * core
    : -strength * distance + 0.5 * strength * core;
}

/**
 * How far from its source `law` still accelerates by `floor` or more: beyond, it is as good as
 * not there. A law that does not fall off never gets there.
 */
export function reach(law: Law, floor: number): number {
  if (law.kind !== 'radial' || law.falloff !== 'inverseSquare') return Infinity;
  const strength = Math.abs(law.strength);
  return strength > floor ? law.core * Math.sqrt(strength / floor) : 0;
}

/**
 * The part of its full strength `law`, sourced at `source`, has at `p`, 0 to 1: what else a
 * source does (its damping) thins out with its pull. All of it within the core, where the pull
 * itself goes to nothing.
 */
export function fade(law: Law, source: Point, p: Point): number {
  if (law.kind !== 'radial' || law.falloff !== 'inverseSquare') return 1;
  const distance = Math.hypot(p[0] - source[0], p[1] - source[1], p[2] - source[2]);
  return distance > law.core ? (law.core / distance) ** 2 : 1;
}

/**
 * The rate, 1/s, that stills what the core of `law` holds as fast as it can be stilled without
 * swinging through: within the core of a law that draws inward a mass is on a spring, the pull
 * growing with the distance, and this is its critical damping, twice the spring's angular
 * frequency. 0 for a law with no such core.
 */
export function critical(law: Law): number {
  if (law.kind !== 'radial' || law.strength >= 0 || !(law.core > 0)) return 0;
  return 2 * Math.sqrt(-law.strength / law.core);
}

/** Whether `law` draws what it reaches together, toward one point. */
export function converges(law: Law): boolean {
  return law.kind === 'radial' && law.strength < 0;
}

/** The law in units `unit` times smaller: its accelerations and lengths times `unit`. */
export function scaled(law: Law, unit: number): Law {
  if (law.kind === 'uniform') {
    const [x, y, z] = law.acceleration;
    return { kind: 'uniform', acceleration: [x * unit, y * unit, z * unit] };
  }
  return { ...law, strength: law.strength * unit, core: law.core * unit };
}
