import { describe, expect, it } from 'vitest';
import { KeptGrid } from '../KeptGrid';
import { Scope } from '../Scope';
import { SpatialIndex } from '../SpatialIndex';

describe('the populations of an index', () => {
  it('lays one out at the width it finds for itself each time', () => {
    const index = new SpatialIndex();
    let width = 1;
    index.define('balls', { cellSize: () => width, fill: (grid) => grid.insert(0, 2.5, 0, 0) });
    expect(index.grid('balls').cellSize).toBe(1);
    width = 4;
    expect(index.grid('balls').cellSize).toBe(1);
    index.moved('balls');
    expect(index.grid('balls').cellSize).toBe(4);
    expect(index.grid('balls').occupied(0, 0, 0)).toBe(true);
  });

  it('takes in what moved of a kept one before it is searched, whoever searches', () => {
    const index = new SpatialIndex();
    const grid = new KeptGrid(1);
    const waiting = [3];
    index.keep('props', grid, () => {
      for (const thing of waiting.splice(0)) grid.put(thing, 0.5, 0.5, 0.5);
    });
    const here = new Scope().sphere(0.5, 0.5, 0.5, 0.1);
    expect(index.select('props', here).count).toBe(1);
    waiting.push(4);
    expect(index.select('props', here).count).toBe(2);
  });

  it('forgets one that is dropped, and its name may be another', () => {
    const index = new SpatialIndex();
    const here = new Scope().sphere(0.5, 0.5, 0.5, 0.1);
    const old = new KeptGrid(1);
    old.put(0, 0.5, 0.5, 0.5);
    index.keep('props', old);
    expect(index.select('props', here).count).toBe(1);
    index.drop('props');
    expect(() => index.select('props', here)).toThrow();
    index.keep('props', new KeptGrid(1));
    expect(index.select('props', here).count).toBe(0);
  });

  it('numbers the cell of a thing that is not in a kept grid as that of one that is', () => {
    const grid = new KeptGrid(1);
    const cell = grid.cellOver(-3.5, 2.5, 7.5);
    expect(cell).toBeLessThan(grid.numbers);
    expect(grid.count).toBe(0);
    expect(grid.put(0, -3.2, 2.1, 7.9)).toBe(cell);
  });
});
