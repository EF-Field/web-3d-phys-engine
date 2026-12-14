import type { ReadonlyVec3, vec3 } from 'gl-matrix';
import { VON_KARMAN } from '../constants';
import type { Point } from '../vec';

// Vortex lines: the air's rotation gathered on curves, each of a circulation Γ (m²/s) and a core
// `core` thick within which it turns as a solid body. A line's velocity is the Biot–Savart law's
// with Rosenhead's core, Γ/(2π)·d/(d²+a²) at a distance d from a straight line, so its fastest
// air, Γ/(4πa), lies at its core's edge. A closed loop of one circulation carries the impulse
// ρ·Γ·A, A its vector area.

/**
 * ν_t / Γ, dimensionless: the eddy viscosity a turbulent line's core spreads by as a share of its
 * circulation. Prandtl's mixing length, ν_t = (κ·ℓ)²·|S|: the core's eddies have its radius `a`
 * for room, and the core's own shear at its edge is Γ/(4π·a²), so ν_t = κ²·Γ/(4π) whatever the
 * core's size (the form of Squire's model, ν_t ∝ Γ).
 */
export const SPREAD = VON_KARMAN ** 2 / (4 * Math.PI);

/**
 * Adds to `out` the velocity (m/s) at `point` of a straight vortex line from `from` to `to` of
 * `circulation` (m²/s, turning right-handed about from → to) and a core `core` thick.
 */
export function addSegmentVelocity(
  out: vec3,
  point: Point,
  from: Point,
  to: Point,
  circulation: number,
  core: number,
): vec3 {
  const ax = point[0] - from[0];
  const ay = point[1] - from[1];
  const az = point[2] - from[2];
  const bx = point[0] - to[0];
  const by = point[1] - to[1];
  const bz = point[2] - to[2];
  const sx = to[0] - from[0];
  const sy = to[1] - from[1];
  const sz = to[2] - from[2];
  const cx = ay * bz - az * by;
  const cy = az * bx - ax * bz;
  const cz = ax * by - ay * bx;
  const la = Math.hypot(ax, ay, az);
  const lb = Math.hypot(bx, by, bz);
  if (!(la > 0) || !(lb > 0)) return out;
  const along = (sx * ax + sy * ay + sz * az) / la - (sx * bx + sy * by + sz * bz) / lb;
  const denominator = cx * cx + cy * cy + cz * cz + core * core * (sx * sx + sy * sy + sz * sz);
  if (!(denominator > 0)) return out;
  const k = (circulation / (4 * Math.PI)) * (along / denominator);
  out[0] += k * cx;
  out[1] += k * cy;
  out[2] += k * cz;
  return out;
}

/**
 * The circulation (m²/s) of a flat loop of vector area `area` (m², right-handed about its way
 * round) that carries as much of `impulse` (N·s) as a loop of that plane can, in a fluid of
 * `density`: ρ·Γ·A = the impulse along A.
 */
export function loopCirculation(
  impulse: ReadonlyVec3,
  area: ReadonlyVec3,
  density: number,
): number {
  const squared = area[0] * area[0] + area[1] * area[1] + area[2] * area[2];
  if (!(squared > 0) || !(density > 0)) return 0;
  return (impulse[0] * area[0] + impulse[1] * area[1] + impulse[2] * area[2]) / (density * squared);
}

/**
 * The core (m) a line of `circulation` and core `core` has `seconds` on in a fluid of kinematic
 * viscosity `viscosity` (m²/s): spread by it and by its own turbulence (SPREAD), a² + 4·ν·t.
 */
export function spreadCore(
  core: number,
  circulation: number,
  viscosity: number,
  seconds: number,
): number {
  const nu = viscosity + SPREAD * Math.abs(circulation);
  return Math.sqrt(core * core + 4 * nu * seconds);
}

/** m/s, the fastest air about a line of `circulation` and core `core`: at its core's edge. */
export function peakSpeed(circulation: number, core: number): number {
  return core > 0 ? Math.abs(circulation) / (4 * Math.PI * core) : Infinity;
}

/** m from a line of `circulation` beyond which its air moves slower than `speed` (m/s). */
export function reach(circulation: number, speed: number): number {
  return speed > 0 ? Math.abs(circulation) / (2 * Math.PI * speed) : Infinity;
}

/**
 * J, the kinetic energy of the air about a vortex ring of `circulation` (m²/s), `radius` and a
 * core `core` thick, in a fluid of `density`: Kelvin's ½·ρ·Γ²·R·(ln(8R/a) − 7/4) for a core
 * turning as a solid body (Lamb, Hydrodynamics §163). It runs out as the core spreads over the
 * ring, none once the core is as wide as 8·e^(−7/4) ≈ 1.4 of its radius: the ring has fallen
 * apart into the air about it.
 */
export function ringEnergy(
  density: number,
  circulation: number,
  radius: number,
  core: number,
): number {
  if (!(radius > 0) || !(core > 0)) return 0;
  return (
    0.5 *
    density *
    circulation *
    circulation *
    radius *
    Math.max(0, Math.log((8 * radius) / core) - 7 / 4)
  );
}
