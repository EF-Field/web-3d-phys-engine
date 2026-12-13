import { SpatialGrid } from '@ecs/core/spatial/SpatialGrid';
import type { Box } from './geometry';

/**
 * The pairs (a < b, in that order) of the boxes that lie within reach of each other: those
 * whose widest gap between the two is along x or z and no more than `side`, or along y and no
 * more than `top`. Found through a grid of the boxes' middles, so what it costs goes by how
 * many boxes lie near each and not by how many there are. The grid's cells are as wide as the
 * largest box and the longer reach: one box much larger than the rest brings every box near
 * every other. `grid` is the caller's to keep between searches, which then allocate nothing for
 * it.
 */
export function nearPairs(
  boxes: readonly Box[],
  side: number,
  top: number,
  visit: (a: number, b: number) => void,
  grid = new SpatialGrid(1),
): void {
  const count = boxes.length;
  if (count < 2) return;
  const within = (a: number, b: number): boolean => {
    const one = boxes[a];
    const other = boxes[b];
    const x = Math.abs(one.center[0] - other.center[0]) - (one.size[0] + other.size[0]) / 2;
    const y = Math.abs(one.center[1] - other.center[1]) - (one.size[1] + other.size[1]) / 2;
    const z = Math.abs(one.center[2] - other.center[2]) - (one.size[2] + other.size[2]) / 2;
    return y > x && y > z ? y <= top : x <= side && z <= side;
  };
  let largest = 1e-6;
  for (const { size } of boxes) largest = Math.max(largest, size[0], size[1], size[2]);
  // Two middles are no further apart along an axis than the gap there and the largest box
  const cell = largest + Math.max(side, top);
  // Few boxes, or a reach without end: every pair is as cheap
  if (count <= 16 || !Number.isFinite(cell)) {
    for (let a = 0; a < count; a++) {
      for (let b = a + 1; b < count; b++) if (within(a, b)) visit(a, b);
    }
    return;
  }
  grid.begin(cell);
  for (let i = 0; i < count; i++) {
    const c = boxes[i].center;
    grid.insert(i, c[0], c[1], c[2]);
  }
  grid.end();
  const found: number[] = [];
  grid.pairs((a, b) => {
    if (a > b) [a, b] = [b, a];
    if (within(a, b)) found.push(a * count + b);
  });
  found.sort((one, other) => one - other);
  for (const key of found) visit(Math.floor(key / count), key % count);
}
