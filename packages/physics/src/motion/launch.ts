import { SPEED_OF_SOUND } from '../constants';
import { flyThroughAir } from '../fluid/drag';
import type { Point, Vec3 } from '../vec';

// Steps a throw through drag is flown in to aim it, and the corrections made to its aim
const STEPS = 32;
const PASSES = 24;
const STILL: Vec3 = [0, 0, 0];

/**
 * The velocity (m/s) that throws a body from `from` to `to` (metres, y up) under `gravity` m/s²,
 * crossing the ground between them at `speed` m/s on average: it takes the horizontal distance
 * over `speed` seconds to get there. Through still air of drag rate `rate` (per metre,
 * Fluid.dragRate) it is aimed by flying it (Fluid.flyThroughAir) and correcting the aim by what
 * it missed by (Newton's method), until it hits; with no drag it is the exact vacuum throw.
 * Undefined when only a throw faster than sound would get there in that time (a body too light
 * for the distance), where the drag is no longer Fluid's either. With nothing between them along
 * the ground it is thrown straight up at `speed`.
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
  // The aim along the ground and up. y(t) = vy·t − ½gt² reaches dy at t = time
  let along = speed;
  let up = dy / time + 0.5 * gravity * time;
  if (rate > 0) {
    const position: Vec3 = [0, 0, 0];
    const velocity: Vec3 = [0, 0, 0];
    const dt = time / STEPS;
    // Where a throw has got to at `time`, along the ground and up
    const fly = (vx: number, vy: number): [number, number] => {
      position.fill(0);
      velocity.splice(0, 3, vx, vy, 0);
      for (let i = 0; i < STEPS; i++) flyThroughAir(position, velocity, STILL, rate, gravity, dt);
      return [position[0], position[1]];
    };
    let hit = false;
    for (let pass = 0; pass < PASSES && !hit; pass++) {
      const [x, y] = fly(along, up);
      const missedX = across - x;
      const missedY = dy - y;
      hit = Math.hypot(missedX, missedY) < 1e-3 * across;
      if (hit) break;
      const step = 1e-4 * Math.hypot(along, up);
      const [xa, ya] = fly(along + step, up);
      const [xu, yu] = fly(along, up + step);
      const a = (xa - x) / step;
      const b = (xu - x) / step;
      const c = (ya - y) / step;
      const d = (yu - y) / step;
      const determinant = a * d - b * c;
      along += (d * missedX - b * missedY) / determinant;
      up += (a * missedY - c * missedX) / determinant;
      if (!(Math.hypot(along, up) < SPEED_OF_SOUND)) return undefined;
    }
    if (!hit) return undefined;
  }
  return [(along * dx) / across, up, (along * dz) / across];
}
