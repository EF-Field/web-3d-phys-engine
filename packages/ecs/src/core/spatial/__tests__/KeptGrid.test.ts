import { describe, expect, it } from 'vitest';
import { KeptGrid } from '../KeptGrid';
import { Scope, Selection } from '../Scope';
import { SpatialGrid } from '../SpatialGrid';
import { SpatialIndex } from '../SpatialIndex';

function dice(seed: number): () => number {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const sorted = (selection: Selection) =>
  Array.from(selection.items.subarray(0, selection.count)).sort((a, b) => a - b);

// The things whose cell a box of the scope reaches into, found by looking at every one
function byEveryThing(
  places: Map<number, [number, number, number]>,
  scope: Scope,
  size: number,
  planar: boolean,
): number[] {
  const found: number[] = [];
  const { bounds } = scope;
  for (const [thing, at] of places) {
    for (let b = 0; b < bounds.length; b += 6) {
      const inside = [0, 1, 2].every((k) => {
        if (planar && k === 1) return true;
        const cell = Math.floor(at[k] / size);
        return (
          cell >= Math.floor(bounds[b + k] / size) && cell <= Math.floor(bounds[b + 3 + k] / size)
        );
      });
      if (!inside) continue;
      found.push(thing);
      break;
    }
  }
  return found.sort((a, b) => a - b);
}

describe('kept grid', () => {
  for (const planar of [true, false]) {
    it(`holds what is in a scope, however things came and went (${planar ? 'columns' : 'cells'})`, () => {
      const next = dice(planar ? 3 : 4);
      const at = (): [number, number, number] => [
        (next() - 0.5) * 60,
        (next() - 0.5) * 10,
        (next() - 0.5) * 60,
      ];
      // A power of two: the grid's own division and the test's agree on every edge
      const size = 0.5;
      const grid = new KeptGrid(size, { planar });
      const places = new Map<number, [number, number, number]>();
      const things = new Selection();
      const cells = new Selection();
      const scope = new Scope();
      for (let round = 0; round < 60; round++) {
        // Emptied now and then, so that blocks are given up and taken again
        const leave = round % 12 === 11 ? 1 : 0.3;
        for (let k = 0; k < 400; k++) {
          const thing = Math.floor(next() * 3000);
          const p = at();
          places.set(thing, p);
          grid.put(thing, ...p);
        }
        for (const thing of [...places.keys()]) {
          if (next() >= leave) continue;
          places.delete(thing);
          grid.remove(thing);
        }
        grid.trim();
        expect(grid.count).toBe(places.size);
        scope.clear();
        const boxes = round % 4;
        for (let b = 0; b < boxes; b++) {
          const [x, y, z] = at();
          scope.sphere(x, y, z, next() * (b === 0 ? 30 : 4));
        }
        if (round % 7 === 0) scope.columns(-5, -5, 5, 5);
        if (round % 13 === 0) {
          scope.box(-Infinity, -Infinity, -Infinity, Infinity, Infinity, Infinity);
        }
        grid.selectThings(scope, things);
        expect(sorted(things)).toEqual(byEveryThing(places, scope, size, planar));
        grid.selectCells(scope, cells);
        const through: number[] = [];
        for (const cell of sorted(cells)) {
          for (let t = grid.first(cell); t >= 0; t = grid.next(t)) through.push(t);
        }
        expect(through.sort((a, b) => a - b)).toEqual(sorted(things));
        expect(new Set(sorted(cells)).size).toBe(cells.count);
      }
    });
  }

  it('keeps a cell in order of rank, the later of two alike first', () => {
    const grid = new KeptGrid(1, { planar: true, ordered: true });
    const cell = grid.put(1, 0.5, 0, 0.5, 2);
    grid.put(2, 0.5, 0, 0.5, 5);
    grid.put(3, 0.5, 0, 0.5, 2);
    grid.put(4, 0.5, 0, 0.5, 0.1);
    const list = () => {
      const out: number[] = [];
      for (let t = grid.first(cell); t >= 0; t = grid.next(t)) out.push(t);
      return out;
    };
    expect(list()).toEqual([2, 3, 1, 4]);
    expect(grid.last(cell)).toBe(4);
    grid.remove(4);
    expect(grid.last(cell)).toBe(1);
    grid.put(1, 0.5, 0, 0.5, 9);
    expect(list()).toEqual([1, 2, 3]);
    expect(grid.cellAt(0.1, 7, 0.9)).toBe(cell);
    const at = [0, 0, 0];
    const far = grid.put(5, -40.5, 3, 33.2);
    grid.indexOf(far, at);
    expect(at).toEqual([-41, 0, 33]);
  });

  it('changes nothing for a thing put where it is', () => {
    const grid = new KeptGrid(1);
    const cell = grid.put(1, 0.2, 0.2, 0.2);
    const { version } = grid;
    expect(grid.put(1, 0.8, 0.8, 0.8)).toBe(cell);
    expect(grid.version).toBe(version);
    grid.put(1, 1.2, 0.8, 0.8);
    expect(grid.version).not.toBe(version);
    expect(grid.cells).toBe(1);
  });
});

describe('selecting what lies in a scope', () => {
  it('takes each thing of a grid filled anew once, over boxes that overlap', () => {
    const grid = new SpatialGrid(1);
    grid.begin();
    grid.insertSphere(3, 0, 0, 0, 1.5);
    grid.insert(4, 0.5, 0.5, 0.5);
    grid.insert(5, 20, 0, 0);
    grid.end();
    const scope = new Scope().sphere(0, 0, 0, 1).sphere(0.5, 0, 0, 2);
    const into = new Selection();
    grid.selectThings(scope, into);
    expect(sorted(into)).toEqual([3, 4]);
    grid.selectCells(scope, into);
    expect(new Set(sorted(into)).size).toBe(into.count);
  });

  it('selects the same scope of a population once until either changes', () => {
    const index = new SpatialIndex();
    const grid = new KeptGrid(1, { planar: true });
    index.keep('heaps', grid);
    grid.put(1, 0, 0, 0);
    const scope = new Scope().sphere(0, 0, 0, 2);
    const first = index.select('heaps', scope);
    expect(sorted(first)).toEqual([1]);
    // Untouched since: what its reader did to it is still there
    first.count = 0;
    expect(index.select('heaps', scope).count).toBe(0);
    grid.put(2, 1, 0, 1);
    expect(sorted(index.select('heaps', scope))).toEqual([1, 2]);
    scope.clear().sphere(50, 0, 0, 1);
    expect(index.select('heaps', scope).count).toBe(0);
    expect(() => index.keep('heaps', grid)).toThrow();
  });

  it('misses nothing of a population laid out late', () => {
    const next = dice(8);
    const n = 300;
    const x = Float64Array.from({ length: n }, () => next() * 40);
    const speed = Float64Array.from({ length: n }, () => (next() - 0.5) * 2);
    let fills = 0;
    let since = 0;
    const index = new SpatialIndex();
    index.define('walkers', {
      cellSize: 0.5,
      every: 4,
      drift: () => since * 1,
      fill: (grid) => {
        fills++;
        since = 0;
        for (let i = 0; i < n; i++) grid.insert(i, x[i], 0, 0);
      },
    });
    index.derive('walkers-wide', 'walkers', 4);
    const scope = new Scope();
    for (let step = 0; step < 20; step++) {
      index.step();
      for (let i = 0; i < n; i++) x[i] += speed[i];
      since++;
      const at = next() * 40;
      scope.clear().sphere(at, 0, 0, 3);
      for (const name of ['walkers', 'walkers-wide']) {
        const found = new Set(sorted(index.select(name, scope)));
        for (let i = 0; i < n; i++) if (Math.abs(x[i] - at) <= 3) expect(found.has(i)).toBe(true);
      }
    }
    expect(fills).toBe(5);
    expect(() => index.define('late', { cellSize: 1, every: 2, fill: () => undefined })).toThrow();
  });
});
