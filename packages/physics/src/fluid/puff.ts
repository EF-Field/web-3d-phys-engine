import type { ReadonlyVec3, vec3 } from 'gl-matrix';
import type { Point } from '../vec';
import { dragKept } from './drag';

// A line puff: a tube of air, `radius` thick about a curve `length` long, thrown through still or
// moving air. Its surface draws the air around it in at ENTRAINMENT times its speed through that
// air (the entrainment hypothesis of Morton, Taylor & Turner) and speeds what it draws in up to
// its own velocity, which is the momentum it loses: the drag law with C_d·A = 2·α·S, S its side.
// The air it draws in is handed to the air around (its mass stays), and its section widens by α
// for each metre it travels through the air, so its speed falls as (r₀ / r)², v ∝ x⁻² in still
// air.

/**
 * α, the ratio of the inflow speed at a turbulent line flow's edge to its speed: measured values
 * for line plumes lie between 0.1 and 0.16 (Richardson & Hunt, J. Fluid Mech. 2022).
 */
export const ENTRAINMENT = 0.1;

/** kg of air of `density` in a tube `radius` thick about a curve `length` long. */
export function mass(density: number, radius: number, length: number): number {
  return density * Math.PI * radius * radius * length;
}

/**
 * The radius of the tube about a curve `length` long whose air of `density`, moving at `speed`,
 * carries `momentum` N·s. A tube that would be wider than it is long is a ball of air: as long as
 * it is wide, whatever the curve.
 */
export function radiusOf(momentum: number, speed: number, length: number, density: number): number {
  if (!(momentum > 0) || !(speed > 0) || !(length >= 0)) return 0;
  const volume = momentum / (speed * density * Math.PI);
  const tube = Math.sqrt(volume / length);
  return 2 * tube <= length ? tube : Math.cbrt(volume / 2);
}

/**
 * The drag rate (per metre) of a tube `radius` thick on its own air: ½·ρ·C_d·A / M with
 * C_d·A = 2α·2πrL and M = ρπr²L, 2α / r whatever its length and the air's density.
 */
export function rate(radius: number): number {
  return (2 * ENTRAINMENT) / radius;
}

/**
 * How far a tube `radius` thick moving at `speed` through still air goes, and in how many
 * seconds, before its speed falls to `endSpeed`: r grows to r·√(speed / endSpeed) along the way.
 * Zero for one already as slow.
 */
export function reach(
  radius: number,
  speed: number,
  endSpeed: number,
): { distance: number; seconds: number } {
  if (!(speed > endSpeed) || !(radius > 0) || !(endSpeed > 0)) return { distance: 0, seconds: 0 };
  const end = radius * Math.sqrt(speed / endSpeed);
  // dx/dt = v₀·r₀² / r², r = r₀ + α·x: (r³ − r₀³) = 3α·v₀·r₀²·t
  return {
    distance: (end - radius) / ENTRAINMENT,
    seconds: (end ** 3 - radius ** 3) / (3 * ENTRAINMENT * speed * radius * radius),
  };
}

/** Where a puff's step took it. */
export interface PuffStep {
  // The tube's radius after the step, m
  radius: number;
  // m it moved through the air, along its velocity relative to it
  through: number;
}

/**
 * Steps a tube `radius` thick moving at `velocity` (written over) through air moving at `flow`
 * for `dt` seconds: its speed through the air is kept by the drag law's exact step at the rate of
 * its radius at the step's start, and its radius widens by α for each metre it went through the
 * air. `moved` takes how far it went (m), the air's carrying and its own motion through it.
 */
export function step(
  velocity: vec3,
  moved: vec3,
  radius: number,
  flow: ReadonlyVec3,
  dt: number,
): PuffStep {
  const rx = velocity[0] - flow[0];
  const ry = velocity[1] - flow[1];
  const rz = velocity[2] - flow[2];
  const speed = Math.hypot(rx, ry, rz);
  const k = rate(radius);
  const kept = dragKept(k, speed, dt);
  // ∫ v₀ / (1 + k·v₀·t) dt over the step, the distance through the air
  const through = speed > 0 ? Math.log1p(k * speed * dt) / k : 0;
  const along = speed > 0 ? through / speed : 0;
  moved[0] = flow[0] * dt + rx * along;
  moved[1] = flow[1] * dt + ry * along;
  moved[2] = flow[2] * dt + rz * along;
  velocity[0] = flow[0] + rx * kept;
  velocity[1] = flow[1] + ry * kept;
  velocity[2] = flow[2] + rz * kept;
  return { radius: radius + ENTRAINMENT * through, through };
}

/**
 * The velocity a tube `radius` thick moving at `velocity` keeps after meeting a surface of unit
 * `normal` (pointing out of it) with `restitution`: the part along the normal turns back at
 * `restitution` of its speed, the rest goes on. Returns the J of the `mass` kg tube's motion
 * the meeting took; nothing for a tube moving away from the surface.
 */
export function rebound(velocity: vec3, normal: Point, mass: number, restitution: number): number {
  const into = velocity[0] * normal[0] + velocity[1] * normal[1] + velocity[2] * normal[2];
  if (!(into < 0)) return 0;
  const turn = (1 + restitution) * into;
  velocity[0] -= turn * normal[0];
  velocity[1] -= turn * normal[1];
  velocity[2] -= turn * normal[2];
  return 0.5 * mass * into * into * (1 - restitution * restitution);
}
