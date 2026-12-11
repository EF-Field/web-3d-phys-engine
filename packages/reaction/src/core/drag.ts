import type { Vec3 } from './geometry';

/**
 * N a medium moving at `relative` m/s past a body puts on it: ½·ρ·C_d·A·|u|·u, with A the m²
 * the body shows the flow. It is the medium's force, not a body force: it follows what the
 * flow is relative to the body and is gone once the body moves with it.
 */
export function dragForce(
  density: number,
  area: number,
  coefficient: number,
  relative: Vec3,
): Vec3 {
  const speed = Math.hypot(relative[0], relative[1], relative[2]);
  const scale = 0.5 * density * coefficient * area * speed;
  return [scale * relative[0], scale * relative[1], scale * relative[2]];
}

/**
 * N·s a body gives the medium it sweeps through: the mass of the medium in the swept volume
 * times the body's velocity, times `share` (how much of its own speed the body leaves the
 * medium with; C_d / 2 of the drag law).
 */
export function sweepImpulse(density: number, volume: number, velocity: Vec3, share: number): Vec3 {
  const scale = density * volume * share;
  return [scale * velocity[0], scale * velocity[1], scale * velocity[2]];
}
