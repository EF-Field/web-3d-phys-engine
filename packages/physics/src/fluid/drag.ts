import type { ReadonlyVec3, vec3 } from 'gl-matrix';

// The quadratic drag law, F = ½·ρ·C_d·A·|u|·u, and its integration over a step. A shape gives
// the law its C_d·A (box, plate, sphere, upright); nothing here knows a shape. Units are any
// consistent set: SI unless a caller scales lengths, in which case the rate is per its length.

/**
 * N a fluid of `density` (kg/m³) moving at `relative` (m/s, the fluid's velocity less the
 * body's) puts on a body of `dragArea` (C_d·A, m²): along the flow, so it is gone once the body
 * moves with the fluid.
 */
export function dragForce(
  out: vec3,
  density: number,
  dragArea: number,
  relative: ReadonlyVec3,
): vec3 {
  const speed = Math.hypot(relative[0], relative[1], relative[2]);
  const scale = 0.5 * density * dragArea * speed;
  out[0] = scale * relative[0];
  out[1] = scale * relative[1];
  out[2] = scale * relative[2];
  return out;
}

/**
 * The drag rate k of a body of `mass` kg and `dragArea` m² in a fluid of `density`: its
 * acceleration is −k·|v_rel|·v_rel, so k is per metre.
 */
export function dragRate(density: number, dragArea: number, mass: number): number {
  return (0.5 * density * dragArea) / mass;
}

/**
 * The share of its speed through the fluid a body keeps over `dt` under drag alone,
 * a = −rate·|v|·v, starting at `speed`: the exact solution, 1 / (1 + rate·speed·dt). Taken this
 * way a step of any length brings the body at most to the fluid's velocity, never past it.
 */
export function dragKept(rate: number, speed: number, dt: number): number {
  return 1 / (1 + rate * speed * dt);
}

/**
 * The impulse the fluid moving at `flow` gives a body of `mass` moving at `velocity` over `dt`,
 * drag rate `rate` (dragRate): what dragKept takes off its relative speed.
 */
export function dragImpulse(
  out: vec3,
  mass: number,
  velocity: ReadonlyVec3,
  flow: ReadonlyVec3,
  rate: number,
  dt: number,
): vec3 {
  const rx = flow[0] - velocity[0];
  const ry = flow[1] - velocity[1];
  const rz = flow[2] - velocity[2];
  const taken = mass * (1 - dragKept(rate, Math.hypot(rx, ry, rz), dt));
  out[0] = rx * taken;
  out[1] = ry * taken;
  out[2] = rz * taken;
  return out;
}

/**
 * Moves a body at `position` on by `dt` under `gravity` (down) and the drag of the fluid moving
 * at `flow` past it, drag rate `rate`: the fluid's force and nothing apart from it, so a body
 * thrown through still air loses its speed to it, and one in moving air is carried at the air's
 * velocity. The drag part is solved exactly over the step (dragKept, and the distance it
 * carries the body, ln(1 + rate·|v_rel|·dt) / rate).
 */
export function flyThroughAir(
  position: vec3 | [number, number, number],
  velocity: vec3,
  flow: ReadonlyVec3,
  rate: number,
  gravity: number,
  dt: number,
): void {
  // Gravity in two halves about the drag, so the fall it settles into is terminalSpeed at any step
  velocity[1] -= 0.5 * gravity * dt;
  const rx = velocity[0] - flow[0];
  const ry = velocity[1] - flow[1];
  const rz = velocity[2] - flow[2];
  const speed = Math.hypot(rx, ry, rz);
  const kept = dragKept(rate, speed, dt);
  // Seconds of the relative motion at its starting speed the step's distance is worth
  const carried = rate * speed > 0 ? -Math.log(kept) / (rate * speed) : dt;
  position[0] += flow[0] * dt + rx * carried;
  position[1] += flow[1] * dt + ry * carried;
  position[2] += flow[2] * dt + rz * carried;
  velocity[0] = flow[0] + rx * kept;
  velocity[1] = flow[1] + ry * kept;
  velocity[2] = flow[2] + rz * kept;
  velocity[1] -= 0.5 * gravity * dt;
}

/** The speed a body of drag rate `rate` falls at through still fluid under `gravity`: √(g / k). */
export function terminalSpeed(rate: number, gravity: number): number {
  return Math.sqrt(gravity / rate);
}
