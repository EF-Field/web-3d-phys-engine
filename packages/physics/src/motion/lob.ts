import type { Point, Vec3 } from '../vec';

/**
 * The velocity that lobs a body from `from` to `to` (y up) under `gravity` alone, by how high it
 * goes: its arc tops `rise` over the higher of the two. Any one unit of length throughout.
 */
export function lob(from: Point, to: Point, rise: number, gravity: number): Vec3 {
  const top = Math.max(from[1], to[1]) + rise;
  const up = Math.sqrt(2 * gravity * (top - from[1]));
  const time = up / gravity + Math.sqrt((2 * (top - to[1])) / gravity);
  if (!(time > 0)) return [0, 0, 0];
  return [(to[0] - from[0]) / time, up, (to[2] - from[2]) / time];
}
