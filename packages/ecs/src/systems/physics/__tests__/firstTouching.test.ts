import { vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { SpatialGrid } from '../../../core/spatial/SpatialGrid';
import { touchCell } from '../../../components/physics/PropCluster';
import { firstTouching } from '../props/PropPiles';

// The pair going through every pair in turn finds first
function byEveryPair<T extends { position: [number, number, number]; radius: number }>(
  balls: T[],
  touch: number,
) {
  for (let a = 0; a < balls.length; a++) {
    for (let b = a + 1; b < balls.length; b++) {
      if (
        vec3.distance(balls[a].position, balls[b].position) <
        balls[a].radius + balls[b].radius + touch
      )
        return [balls[a], balls[b]];
    }
  }
  return undefined;
}

describe('the first pair of clusters that touch', () => {
  it('is the one every pair in turn finds, merge after merge', () => {
    let seed = 9;
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const grid = new SpatialGrid(1);
    for (let round = 0; round < 20; round++) {
      const balls = Array.from({ length: 60 }, () => ({
        position: [next() * 20, next() * 2, next() * 20] as [number, number, number],
        radius: 0.1 + next() * (round % 4 === 0 ? 3 : 0.6),
      }));
      // Merging as clump does: the second goes, the first grows
      for (;;) {
        const expected = byEveryPair(balls, 0.05);
        grid.begin(touchCell(balls, 0.05));
        balls.forEach(({ position: p }, i) => grid.insert(i, p[0], p[1], p[2]));
        grid.end();
        const found = firstTouching(balls, 0.05, grid);
        expect(found).toEqual(expected);
        if (!found) break;
        found[0].radius = Math.cbrt(found[0].radius ** 3 + found[1].radius ** 3);
        balls.splice(balls.indexOf(found[1]), 1);
      }
    }
  });
});
