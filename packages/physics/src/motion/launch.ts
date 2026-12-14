import { flyThroughAir } from '../fluid/drag';
import type { Point, Vec3 } from '../vec';

// Steps a throw through drag is flown in to aim it, and the corrections made to its aim
const STEPS = 32;
const PASSES = 16;
const STILL: Vec3 = [0, 0, 0];

/**
 * The velocity (m/s) that throws a body from `from` to `to` (metres, y up) under `gravity` m/s²,
 * crossing the ground between them at `speed` m/s on average: it takes the horizontal distance
 * over `speed` seconds to get there. Through still air of drag rate `rate` (per metre,
 * Fluid.dragRate) it is aimed by flying it (Fluid.flyThroughAir) and moving the aim by what it
 * missed by over the time, until it hits; with no drag it is the exact vacuum throw. Undefined
 * when drag keeps any throw from getting there in that time (a body too light for the distance).
 * With nothing between them along the ground it is thrown straight up at `speed`.
 */
export function launch(
  from: Point,
  to: Point,
  speed: number,
  gravity: number,
  rate = 0,
): Vec3 | undefined {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dz = to[2] - from[2];
  const across = Math.hypot(dx, dz);
  if (!(across > 0) || !(speed > 0)) return [0, Math.max(speed, 0), 0];
  const time = across / speed;
  // y(t) = vy·t − ½gt² reaches dy at t = time
  const aim: Vec3 = [dx / time, dy / time + 0.5 * gravity * time, dz / time];
  if (!(rate > 0)) return aim;
  const position: Vec3 = [0, 0, 0];
  const velocity: Vec3 = [0, 0, 0];
  const dt = time / STEPS;
  for (let pass = 0; pass < PASSES; pass++) {
    position.fill(0);
    velocity.splice(0, 3, ...aim);
    for (let i = 0; i < STEPS; i++) flyThroughAir(position, velocity, STILL, rate, gravity, dt);
    const missed = [dx - position[0], dy - position[1], dz - position[2]];
    if (Math.hypot(...missed) < 1e-3 * across) return aim;
    for (let k = 0; k < 3; k++) aim[k] += missed[k] / time;
  }
  return undefined;
}
