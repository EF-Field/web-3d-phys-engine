import { describe, expect, it } from 'vitest';
import { SpatialGrid } from '../SpatialGrid';
import { SpatialIndex } from '../SpatialIndex';

// A fixed scatter of points, the same on every run
function scatter(count: number, extent: number, seed = 1): Float32Array {
  const out = new Float32Array(count * 3);
  let s = seed;
  for (let i = 0; i < out.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] = (s / 2 ** 32 - 0.5) * extent;
  }
  return out;
}

function collect(run: (visit: (thing: number) => void) => void): number[] {
  const seen: number[] = [];
  run((thing) => seen.push(thing));
  return seen.sort((a, b) => a - b);
}

describe('spatial grid', () => {
  it('keeps things by cell, numbering the cells as they are first used', () => {
    const grid = new SpatialGrid(1);
    grid.begin();
    expect(grid.insert(7, 0.2, 0.2, 0.2)).toBe(0);
    expect(grid.insert(8, 0.9, 0.1, 0.5)).toBe(0);
    expect(grid.insert(9, -0.1, 0.2, 0.2)).toBe(1);
    grid.end();
    expect(grid.cells).toBe(2);
    expect(grid.countOf(0)).toBe(2);
    expect(grid.cellAt(0.5, 0.5, 0.5)).toBe(0);
    expect(grid.cellAt(5, 5, 5)).toBe(-1);
    expect(grid.occupied(-0.5, 0.5, 0.5)).toBe(true);
    expect(collect((visit) => grid.each(0, visit))).toEqual([7, 8]);
    // In the order they were put in
    expect(Array.from(grid.items.subarray(grid.offsets[0], grid.offsets[1]))).toEqual([7, 8]);
    const at = [0, 0, 0];
    grid.indexOf(1, at);
    expect(at).toEqual([-1, 0, 0]);
  });

  it('finds everything within a box or sphere, across cells and the origin', () => {
    const positions = scatter(2000, 20);
    const grid = new SpatialGrid(0.7);
    grid.build(2000, positions);
    for (const [x, y, z, r] of [
      [0, 0, 0, 1.3],
      [-4.1, 2.2, 7.9, 3],
      [9, -9, 9, 0.2],
      [0, 0, 0, 40],
    ]) {
      const found = new Set(collect((visit) => grid.around(x, y, z, r, visit)));
      for (let i = 0; i < 2000; i++) {
        const d = Math.hypot(
          positions[i * 3] - x,
          positions[i * 3 + 1] - y,
          positions[i * 3 + 2] - z,
        );
        if (d <= r) expect(found.has(i)).toBe(true);
      }
    }
  });

  it('visits a thing put in by volume once per query', () => {
    const grid = new SpatialGrid(1);
    grid.begin();
    grid.insertSphere(3, 0, 0, 0, 1.5);
    grid.insert(4, 0.5, 0.5, 0.5);
    grid.end();
    expect(grid.cells).toBe(64);
    expect(grid.occupied(1.2, -1.2, 0.9)).toBe(true);
    expect(collect((visit) => grid.around(0, 0, 0, 3, visit))).toEqual([3, 4]);
    expect(collect((visit) => grid.around(0, 0, 0, 3, visit))).toEqual([3, 4]);
  });

  it('a planar grid keeps columns', () => {
    const grid = new SpatialGrid(1, { planar: true });
    grid.begin();
    grid.insert(1, 0.5, -100, 0.5);
    grid.insert(2, 0.5, 100, 0.5);
    grid.insert(3, 1.5, 0, 0.5);
    grid.end();
    expect(grid.cells).toBe(2);
    expect(grid.cellAt(0.5, 3, 0.5)).toBe(0);
    expect(collect((visit) => grid.within(0, 0, 0, 0.9, 0, 0.9, visit))).toEqual([1, 2]);
  });

  it('finds every close pair once', () => {
    for (const planar of [false, true]) {
      const n = 800;
      const reach = 0.9;
      const positions = scatter(n, 12, 7);
      const grid = new SpatialGrid(reach, { planar });
      grid.build(n, positions);
      const found = new Set<number>();
      grid.pairs((a, b) => {
        const key = Math.min(a, b) * n + Math.max(a, b);
        expect(found.has(key)).toBe(false);
        found.add(key);
      });
      for (let a = 0; a < n; a++) {
        for (let b = a + 1; b < n; b++) {
          const dx = positions[a * 3] - positions[b * 3];
          const dy = planar ? 0 : positions[a * 3 + 1] - positions[b * 3 + 1];
          const dz = positions[a * 3 + 2] - positions[b * 3 + 2];
          if (Math.hypot(dx, dy, dz) <= reach) expect(found.has(a * n + b)).toBe(true);
        }
      }
    }
  });

  it('a coarser grid derived from a finer one is the one built from the points', () => {
    const positions = scatter(3000, 30, 3);
    const fine = new SpatialGrid(0.25);
    fine.build(3000, positions);
    const derived = new SpatialGrid(1);
    derived.coarsen(fine, 4);
    const built = new SpatialGrid(1);
    built.build(3000, positions);
    expect(derived.cellSize).toBe(1);
    expect(derived.cells).toBe(built.cells);
    for (let i = 0; i < 3000; i += 17) {
      const [x, y, z] = positions.subarray(i * 3, i * 3 + 3);
      expect(collect((visit) => derived.each(derived.cellAt(x, y, z), visit))).toEqual(
        collect((visit) => built.each(built.cellAt(x, y, z), visit)),
      );
    }
  });

  it('is refilled in place, with more cells than its table first held', () => {
    const grid = new SpatialGrid(0.1);
    for (const count of [10, 20000, 5]) {
      const positions = scatter(count, 50, count);
      grid.build(count, positions);
      expect(grid.count).toBe(count);
      let total = 0;
      for (let c = 0; c < grid.cells; c++) total += grid.countOf(c);
      expect(total).toBe(count);
      const [x, y, z] = positions.subarray(0, 3);
      expect(collect((visit) => grid.each(grid.cellAt(x, y, z), visit))).toContain(0);
    }
  });
});

describe('spatial index', () => {
  it('lays a population out once per move, and derives coarser grids from it', () => {
    const positions = scatter(100, 10);
    let fills = 0;
    const index = new SpatialIndex();
    index.define('leaves', {
      cellSize: 0.5,
      fill: (grid) => {
        fills++;
        for (let i = 0; i < 100; i++) {
          grid.insert(i, positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
        }
      },
    });
    index.derive('leaves-wide', 'leaves', 4);
    expect(index.grid('leaves-wide').cellSize).toBe(2);
    expect(index.grid('leaves').count).toBe(100);
    expect(fills).toBe(1);
    index.moved('leaves');
    index.grid('leaves-wide');
    index.grid('leaves');
    expect(fills).toBe(2);
    index.step();
    index.grid('leaves');
    expect(fills).toBe(3);
    expect(() => index.grid('stones')).toThrow();
  });
});
