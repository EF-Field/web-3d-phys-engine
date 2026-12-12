import { describe, expect, it } from 'vitest';
import { Physics } from '../../index';

const { sample, velocityAt } = Physics.Grid.Staggered;

describe('a staggered grid', () => {
  // 2·1·1 cells: u on the 3 faces across x
  const grid = {
    nx: 2,
    ny: 1,
    nz: 1,
    u: [0, 2, 4],
    v: [1, 1, 1, 1],
    w: [0, 0, 0, 0],
  };

  it('interpolates each component between its own faces', () => {
    const v = velocityAt([0, 0, 0], grid, 0.5, 0.5, 0.5);
    expect(v[0]).toBeCloseTo(1, 12);
    expect(v[1]).toBeCloseTo(1, 12);
    expect(v[2]).toBeCloseTo(0, 12);
  });

  it('holds the edge value beyond the field', () => {
    expect(sample(grid.u, 3, 1, 1, 9, 0, 0)).toBe(4);
    expect(sample(grid.u, 3, 1, 1, -9, 0, 0)).toBe(0);
  });
});
