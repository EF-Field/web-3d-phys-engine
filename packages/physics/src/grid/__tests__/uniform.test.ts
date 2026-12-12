import { describe, expect, it } from 'vitest';
import { Physics } from '../../index';

const { covered } = Physics.Grid.Uniform;
const grid = { origin: [0, 0, 0], cellSize: 0.5, nx: 16, ny: 8, nz: 16 };

function total(shape: Physics.Volume.Shape) {
  let sum = 0;
  const cells = new Map<number, number>();
  const coverage = covered(grid, shape, (cell, volume) => {
    sum += volume;
    cells.set(cell, volume);
  });
  return { sum, cells, coverage };
}

describe('a shape over a grid', () => {
  it('gives a box exactly the volume of each cell it overlaps', () => {
    const { sum, cells, coverage } = total({
      kind: 'box',
      center: [1, 1, 1],
      size: [0.5, 0.5, 0.5],
    });
    expect(sum).toBeCloseTo(0.125, 12);
    expect(coverage.outside).toBeCloseTo(0, 12);
    // Centered on a corner of eight cells, an eighth of it in each
    expect(cells.size).toBe(8);
    for (const volume of cells.values()) expect(volume).toBeCloseTo(0.125 / 8, 12);
  });

  it('gives a round shape cells round about its axis, not a square of them', () => {
    const disc: Physics.Volume.Shape = {
      kind: 'cylinder',
      base: [4, 0, 4],
      radius: 3,
      height: 0.5,
    };
    const { sum, cells } = total(disc);
    expect(sum / Physics.Volume.measure(disc)).toBeCloseTo(1, 1);
    // The cells at the corners of its bounds are outside it
    const corner = 2 + 16 * (0 + 8 * 2);
    expect(cells.has(corner)).toBe(false);
  });

  it('finds a shape thinner than its cells', () => {
    const blade: Physics.Volume.Shape = {
      kind: 'capsule',
      from: [1.1, 1.1, 1.1],
      to: [2.9, 1.1, 1.1],
      radius: 0.04,
    };
    const { sum } = total(blade);
    expect(sum / Physics.Volume.measure(blade)).toBeGreaterThan(0.5);
    expect(sum / Physics.Volume.measure(blade)).toBeLessThan(2);
  });

  it('counts what lies beyond the grid as outside', () => {
    const { sum, coverage } = total({ kind: 'box', center: [0, 1, 1], size: [1, 1, 1] });
    expect(sum).toBeCloseTo(0.5, 12);
    expect(coverage.outside).toBeCloseTo(0.5, 12);
  });
});
