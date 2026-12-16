import { type ReadonlyVec3, vec3 } from 'gl-matrix';
import type { SpatialGrid } from '../../../../../core/spatial/SpatialGrid';

/**
 * How wide the cells of a grid are for balls that touch, their surfaces less than `touch` apart,
 * to have their centres in neighbouring cells of it, whatever two they are.
 */
export function touchCell(balls: readonly { radius: number }[], touch: number): number {
  let widest = 0;
  for (const { radius } of balls) widest = Math.max(widest, radius);
  return 2 * widest + touch || 1;
}

/**
 * The first pair of balls, in the order of `balls`, whose surfaces are less than `touch` apart:
 * the pair one finds going through every pair in turn, found through `grid`, which holds each as
 * its place in `balls`, its cells at least touchCell wide.
 */
export function firstTouching<T extends { position: ReadonlyVec3; radius: number }>(
  balls: readonly T[],
  touch: number,
  grid: SpatialGrid,
): [T, T] | undefined {
  const n = balls.length;
  if (n < 2) return undefined;
  let first = Infinity;
  grid.pairs((a, b) => {
    const key = a < b ? a * n + b : b * n + a;
    if (key >= first) return;
    const one = balls[a];
    const other = balls[b];
    if (vec3.distance(one.position, other.position) < one.radius + other.radius + touch) {
      first = key;
    }
  });
  if (first === Infinity) return undefined;
  return [balls[Math.floor(first / n)], balls[first % n]];
}
