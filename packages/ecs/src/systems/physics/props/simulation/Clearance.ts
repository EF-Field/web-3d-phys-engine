import type { Vec3 } from '../../../../types/types';

// Metres: how wide the cells are it is kept by
const CELL = 0.25;
// Cells kept at most: past so many it starts over
const MOST = 1 << 17;
// Cells along an axis a key tells apart
const SPAN = 1 << 17;

/**
 * How far from everything static a place is at least, kept a cell of space at a time as it is
 * asked: what looks ahead with rays need not where nothing is near enough to be met.
 */
export class Clearance {
  private readonly cells = new Map<number, number>();
  private cell = CELL;

  /** `distance`: from a point to the nearest static surface, 0 inside one, world units. */
  constructor(private readonly distance: (x: number, y: number, z: number) => number) {}

  /** The statics are others now, or a metre is `unit` world units long. */
  renew(unit = this.cell / CELL): void {
    this.cells.clear();
    this.cell = CELL * unit;
  }

  /** World units about `point` in which nothing static lies: never more than there are. */
  at(point: Vec3): number {
    const { cell, cells } = this;
    const x = Math.floor(point[0] / cell);
    const y = Math.floor(point[1] / cell);
    const z = Math.floor(point[2] / cell);
    const half = SPAN / 2;
    if (Math.abs(x) >= half || Math.abs(y) >= half || Math.abs(z) >= half) return 0;
    const key = ((x + half) * SPAN + (y + half)) * SPAN + z + half;
    let clear = cells.get(key);
    if (clear === undefined) {
      if (cells.size >= MOST) cells.clear();
      // The farthest a point of the cell lies from its middle
      const corner = (Math.sqrt(3) / 2) * cell;
      const middle = this.distance((x + 0.5) * cell, (y + 0.5) * cell, (z + 0.5) * cell);
      clear = Math.max(0, middle - corner);
      cells.set(key, clear);
    }
    return clear;
  }
}
