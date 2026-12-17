import { cellHash } from './cellHash';
import { type Scope, Selection } from './Scope';

/**
 * A uniform grid over space, kept sparse: things by the cell they are in, to find what is near a
 * place, how many share a cell, which pairs lie close, and to go through the cells that hold
 * anything. A thing is a non-negative integer its owner knows it by (an index, a slot), so the
 * grid holds any kind, on any thread.
 *
 * A grid is filled anew whenever what it holds has moved: `begin`, `insert` each thing (or put
 * it in every cell a volume reaches, `insertSphere` / `insertBox`), `end`. `end` sorts the
 * entries by cell (a counting sort), after which the things of cell `c` are
 * `items[offsets[c]]` up to `items[offsets[c + 1]]`, in the order they were put in. Storage is
 * typed and only grows, so filling it again allocates nothing once it has held as many.
 *
 * Cells are numbered 0 up to `cells` as they are first used: a cell's number indexes whatever a
 * caller keeps per cell beside the grid (`aggregate[cell * K + k]`).
 *
 * A planar grid ignores y: its cells are columns.
 */
export class SpatialGrid {
  private size: number;
  private inverse: number;
  readonly planar: boolean;

  // Open-addressed table from cell coordinates to cell number, SLOT numbers a slot (the
  // filling's stamp, x, y, z, cell) so that a probe reads one cache line; a slot belongs to this
  // filling when its stamp is the filling's
  private table = new Int32Array(0);
  private mask = -1;
  private filling = 0;

  // Per cell: its coordinates, then how many entries it has and where they start
  private cellX = new Int32Array(64);
  private cellY = new Int32Array(64);
  private cellZ = new Int32Array(64);
  private sizes = new Int32Array(64);
  private starts = new Int32Array(65);
  private used = 0;

  // Per entry, as put in: its cell and its thing; sorted by cell into `sorted`
  private entryCell = new Int32Array(256);
  private entryThing = new Int32Array(256);
  private sorted = new Int32Array(256);
  private entries = 0;
  // Whether some thing was put in several cells: queries then visit it once
  private spread = false;
  private open = false;

  // Per thing: the query that last visited it
  private seen = new Uint32Array(256);
  private query = 0;
  // Per cell likewise, for the queries of several boxes; and the cells a selection went through
  private seenCells = new Uint32Array(0);
  private readonly picked = new Selection();

  constructor(cellSize: number, options: { planar?: boolean } = {}) {
    this.size = cellSize;
    this.inverse = 1 / cellSize;
    this.planar = options.planar ?? false;
    this.resizeTable(1024);
  }

  /** How wide a cell is. */
  get cellSize(): number {
    return this.size;
  }

  /** How many cells hold anything. */
  get cells(): number {
    return this.used;
  }

  /** How many entries the grid holds: one per thing, or several for one put in by volume. */
  get count(): number {
    return this.entries;
  }

  /** Changes with every filling. */
  get version(): number {
    return this.filling;
  }

  /** The things of every cell, cell after cell (valid after `end`). */
  get items(): Int32Array {
    return this.sorted;
  }

  /** Where each cell's things start in `items`; `offsets[cells]` is where the last one ends. */
  get offsets(): Int32Array {
    return this.starts;
  }

  /** Starts a filling, empty, for cells `cellSize` across from here on if given. */
  begin(cellSize = this.size): void {
    this.size = cellSize;
    this.inverse = 1 / cellSize;
    this.filling = (this.filling + 1) | 0;
    if (this.filling <= 0) {
      this.table.fill(0);
      this.filling = 1;
    }
    this.used = 0;
    this.entries = 0;
    this.spread = false;
    this.open = true;
  }

  /** Puts a thing in the cell at a point; the cell's number. */
  insert(thing: number, x: number, y: number, z: number): number {
    const s = this.inverse;
    const cell = this.cellOf(
      Math.floor(x * s),
      this.planar ? 0 : Math.floor(y * s),
      Math.floor(z * s),
      true,
    );
    this.add(thing, cell);
    return cell;
  }

  /** Puts a thing in every cell a sphere's bounding box reaches into. */
  insertSphere(thing: number, x: number, y: number, z: number, radius: number): void {
    this.insertBox(thing, x - radius, y - radius, z - radius, x + radius, y + radius, z + radius);
  }

  /** Puts a thing in every cell a box from low to high reaches into. */
  insertBox(
    thing: number,
    lowX: number,
    lowY: number,
    lowZ: number,
    highX: number,
    highY: number,
    highZ: number,
  ): void {
    const s = this.inverse;
    const x0 = Math.floor(lowX * s);
    const x1 = Math.floor(highX * s);
    const y0 = this.planar ? 0 : Math.floor(lowY * s);
    const y1 = this.planar ? 0 : Math.floor(highY * s);
    const z0 = Math.floor(lowZ * s);
    const z1 = Math.floor(highZ * s);
    if (x1 > x0 || y1 > y0 || z1 > z0) this.spread = true;
    for (let ix = x0; ix <= x1; ix++) {
      for (let iy = y0; iy <= y1; iy++) {
        for (let iz = z0; iz <= z1; iz++) this.add(thing, this.cellOf(ix, iy, iz, true));
      }
    }
  }

  /** Ends a filling: the entries are sorted by cell, and the grid answers queries. */
  end(): void {
    const used = this.used;
    const starts = this.starts;
    let at = 0;
    for (let c = 0; c < used; c++) {
      starts[c] = at;
      at += this.sizes[c];
    }
    starts[used] = at;
    // `sizes` becomes each cell's write cursor, counted back down to zero
    const cells = this.entryCell;
    const things = this.entryThing;
    const sorted = this.sorted;
    for (let e = 0; e < this.entries; e++) {
      const c = cells[e];
      sorted[starts[c + 1] - this.sizes[c]--] = things[e];
    }
    this.open = false;
  }

  /**
   * Fills the grid with `count` things, thing `i` at `positions[i * stride + offset]` (x, y, z
   * there and after).
   */
  build(count: number, positions: ArrayLike<number>, stride = 3, offset = 0): void {
    this.begin();
    for (let i = 0, p = offset; i < count; i++, p += stride) {
      this.insert(i, positions[p], positions[p + 1], positions[p + 2]);
    }
    this.end();
  }

  /**
   * Fills the grid from a finer one, `factor` of its cells to one of this grid's along each
   * axis: no position is looked at again. The cell size becomes the finer one's times `factor`.
   */
  coarsen(fine: SpatialGrid, factor: number): void {
    if (fine.open) throw new Error('SpatialGrid.coarsen: the finer grid is still being filled');
    if (fine.planar !== this.planar) throw new Error('SpatialGrid.coarsen: planar mismatch');
    this.begin(fine.size * factor);
    this.spread = fine.spread;
    for (let c = 0; c < fine.used; c++) {
      const cell = this.cellOf(
        Math.floor(fine.cellX[c] / factor),
        Math.floor(fine.cellY[c] / factor),
        Math.floor(fine.cellZ[c] / factor),
        true,
      );
      for (let e = fine.starts[c]; e < fine.starts[c + 1]; e++) this.add(fine.sorted[e], cell);
    }
    this.end();
  }

  /** The number of the cell at a point, -1 if it holds nothing. */
  cellAt(x: number, y: number, z: number): number {
    const s = this.inverse;
    return this.cellOf(
      Math.floor(x * s),
      this.planar ? 0 : Math.floor(y * s),
      Math.floor(z * s),
      false,
    );
  }

  /** The number of the cell at cell coordinates, -1 if it holds nothing. */
  cellAtIndex(ix: number, iy: number, iz: number): number {
    return this.cellOf(ix, this.planar ? 0 : iy, iz, false);
  }

  /** Whether the cell at a point holds anything. */
  occupied(x: number, y: number, z: number): boolean {
    return this.cellAt(x, y, z) >= 0;
  }

  /** How many entries a cell holds. */
  countOf(cell: number): number {
    return this.starts[cell + 1] - this.starts[cell];
  }

  /** A cell's coordinates (cells along x, y, z), into `out`. */
  indexOf(cell: number, out: Int32Array | number[]): void {
    out[0] = this.cellX[cell];
    out[1] = this.cellY[cell];
    out[2] = this.cellZ[cell];
  }

  /** Visits the things of a cell. */
  each(cell: number, visit: (thing: number) => void): void {
    const sorted = this.sorted;
    for (let e = this.starts[cell], last = this.starts[cell + 1]; e < last; e++) visit(sorted[e]);
  }

  /**
   * Visits the cells a box from low to high reaches into. A box that reaches into more cells
   * than the grid holds goes through the cells there are instead.
   */
  cellsWithin(
    lowX: number,
    lowY: number,
    lowZ: number,
    highX: number,
    highY: number,
    highZ: number,
    visit: (cell: number) => void,
  ): void {
    const s = this.inverse;
    const x0 = Math.floor(lowX * s);
    const x1 = Math.floor(highX * s);
    const y0 = this.planar ? 0 : Math.floor(lowY * s);
    const y1 = this.planar ? 0 : Math.floor(highY * s);
    const z0 = Math.floor(lowZ * s);
    const z1 = Math.floor(highZ * s);
    if (x1 < x0 || y1 < y0 || z1 < z0) return;
    if ((x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1) > this.used) {
      for (let c = 0; c < this.used; c++) {
        const ix = this.cellX[c];
        const iy = this.cellY[c];
        const iz = this.cellZ[c];
        if (ix >= x0 && ix <= x1 && iy >= y0 && iy <= y1 && iz >= z0 && iz <= z1) visit(c);
      }
      return;
    }
    for (let ix = x0; ix <= x1; ix++) {
      for (let iy = y0; iy <= y1; iy++) {
        for (let iz = z0; iz <= z1; iz++) {
          const cell = this.cellOf(ix, iy, iz, false);
          if (cell >= 0) visit(cell);
        }
      }
    }
  }

  /**
   * Visits the things of every cell a box from low to high reaches into, each once: all that lie
   * within it, and some that lie up to a cell further.
   */
  within(
    lowX: number,
    lowY: number,
    lowZ: number,
    highX: number,
    highY: number,
    highZ: number,
    visit: (thing: number) => void,
  ): void {
    const sorted = this.sorted;
    const starts = this.starts;
    if (!this.spread) {
      this.cellsWithin(lowX, lowY, lowZ, highX, highY, highZ, (cell) => {
        for (let e = starts[cell], last = starts[cell + 1]; e < last; e++) visit(sorted[e]);
      });
      return;
    }
    const seen = this.seen;
    const query = this.nextQuery();
    this.cellsWithin(lowX, lowY, lowZ, highX, highY, highZ, (cell) => {
      for (let e = starts[cell], last = starts[cell + 1]; e < last; e++) {
        const thing = sorted[e];
        if (seen[thing] === query) continue;
        seen[thing] = query;
        visit(thing);
      }
    });
  }

  /**
   * Visits, each once, the things of every cell a sphere's bounding box reaches into: all that
   * lie within it, and some that lie up to a cell further.
   */
  around(x: number, y: number, z: number, radius: number, visit: (thing: number) => void): void {
    this.within(x - radius, y - radius, z - radius, x + radius, y + radius, z + radius, visit);
  }

  /** The cells that `scope`, `slack` wider every way, reaches into, each once. */
  selectCells(scope: Scope, into: Selection, slack = 0): void {
    into.count = 0;
    const { bounds } = scope;
    const several = bounds.length > 6;
    if (several && this.seenCells.length < this.used) {
      this.seenCells = new Uint32Array(this.sizes.length);
    }
    const seen = this.seenCells;
    const query = several ? this.nextQuery() : 0;
    for (let b = 0; b < bounds.length; b += 6) {
      this.cellsWithin(
        bounds[b] - slack,
        bounds[b + 1] - slack,
        bounds[b + 2] - slack,
        bounds[b + 3] + slack,
        bounds[b + 4] + slack,
        bounds[b + 5] + slack,
        (cell) => {
          if (several) {
            if (seen[cell] === query) return;
            seen[cell] = query;
          }
          into.push(cell);
        },
      );
    }
  }

  /** The things of those cells, each once: all that lie in the scope, and some a cell further. */
  selectThings(scope: Scope, into: Selection, slack = 0): void {
    this.selectCells(scope, this.picked, slack);
    into.count = 0;
    const { sorted, starts, seen, picked } = this;
    const query = this.nextQuery();
    for (let k = 0; k < picked.count; k++) {
      const cell = picked.items[k];
      for (let e = starts[cell], last = starts[cell + 1]; e < last; e++) {
        const thing = sorted[e];
        if (this.spread) {
          if (seen[thing] === query) continue;
          seen[thing] = query;
        }
        into.push(thing);
      }
    }
  }

  /**
   * Visits every pair of things in the same cell or in two cells that touch (by a face, an edge
   * or a corner), each pair once: with cells at least as wide as a reach, every pair that lies
   * within the reach of each other is among them. Meant for a grid of points; a thing put in
   * by volume meets another once for every pair of cells they share.
   */
  pairs(visit: (a: number, b: number) => void): void {
    const sorted = this.sorted;
    const starts = this.starts;
    const forward = this.planar ? PLANAR_FORWARD : FORWARD;
    for (let c = 0; c < this.used; c++) {
      const first = starts[c];
      const last = starts[c + 1];
      for (let i = first; i < last; i++) {
        for (let j = i + 1; j < last; j++) visit(sorted[i], sorted[j]);
      }
      const ix = this.cellX[c];
      const iy = this.cellY[c];
      const iz = this.cellZ[c];
      for (let n = 0; n < forward.length; n += 3) {
        const other = this.cellOf(ix + forward[n], iy + forward[n + 1], iz + forward[n + 2], false);
        if (other < 0) continue;
        const otherLast = starts[other + 1];
        for (let i = first; i < last; i++) {
          const a = sorted[i];
          for (let j = starts[other]; j < otherLast; j++) visit(a, sorted[j]);
        }
      }
    }
  }

  private nextQuery(): number {
    this.query = (this.query + 1) >>> 0;
    if (this.query === 0) {
      this.seen.fill(0);
      this.seenCells.fill(0);
      this.query = 1;
    }
    return this.query;
  }

  private add(thing: number, cell: number): void {
    const e = this.entries;
    if (e === this.entryCell.length) {
      this.entryCell = grown(this.entryCell, 2 * e);
      this.entryThing = grown(this.entryThing, 2 * e);
      this.sorted = grown(this.sorted, 2 * e);
    }
    if (thing >= this.seen.length) {
      this.seen = grownStamps(this.seen, Math.max(2 * this.seen.length, thing + 1));
    }
    this.entryCell[e] = cell;
    this.entryThing[e] = thing;
    this.entries = e + 1;
    this.sizes[cell]++;
  }

  // The cell at cell coordinates, made if `make` and it holds nothing yet (else -1)
  private cellOf(ix: number, iy: number, iz: number, make: boolean): number {
    const mask = this.mask;
    const stamp = this.filling;
    const table = this.table;
    let at = cellHash(ix, iy, iz) & mask;
    for (;;) {
      const t = at * SLOT;
      if (table[t] !== stamp) break;
      if (table[t + 1] === ix && table[t + 2] === iy && table[t + 3] === iz) return table[t + 4];
      at = (at + 1) & mask;
    }
    if (!make) return -1;
    const cell = this.used;
    if (cell === this.sizes.length) this.growCells();
    this.cellX[cell] = ix;
    this.cellY[cell] = iy;
    this.cellZ[cell] = iz;
    this.sizes[cell] = 0;
    this.used = cell + 1;
    this.place(at, ix, iy, iz, cell);
    // At most a quarter full: most lookups (a cell's neighbours) miss, and a miss ends at the
    // first free slot
    if (4 * this.used > mask + 1) this.resizeTable(2 * (mask + 1));
    return cell;
  }

  private growCells(): void {
    const n = 2 * this.sizes.length;
    this.cellX = grown(this.cellX, n);
    this.cellY = grown(this.cellY, n);
    this.cellZ = grown(this.cellZ, n);
    this.sizes = grown(this.sizes, n);
    this.starts = grown(this.starts, n + 1);
  }

  // A table of `capacity` slots (a power of two), holding the cells of this filling
  private resizeTable(capacity: number): void {
    this.table = new Int32Array(capacity * SLOT);
    this.mask = capacity - 1;
    const stamp = this.filling;
    for (let c = 0; c < this.used; c++) {
      const ix = this.cellX[c];
      const iy = this.cellY[c];
      const iz = this.cellZ[c];
      let at = cellHash(ix, iy, iz) & this.mask;
      while (this.table[at * SLOT] === stamp) at = (at + 1) & this.mask;
      this.place(at, ix, iy, iz, c);
    }
  }

  private place(at: number, ix: number, iy: number, iz: number, cell: number): void {
    const t = at * SLOT;
    this.table[t] = this.filling;
    this.table[t + 1] = ix;
    this.table[t + 2] = iy;
    this.table[t + 3] = iz;
    this.table[t + 4] = cell;
  }
}

const SLOT = 5;

// Half of the 26 cells around one (and, planar, of the 8): with the cell itself, a pair of
// touching cells is visited from exactly one of the two
const FORWARD = (() => {
  const out: number[] = [];
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (dx > 0 || (dx === 0 && (dy > 0 || (dy === 0 && dz > 0)))) out.push(dx, dy, dz);
      }
    }
  }
  return Int32Array.from(out);
})();
const PLANAR_FORWARD = Int32Array.from([1, 0, -1, 1, 0, 0, 1, 0, 1, 0, 0, 1]);

function grown(array: Int32Array, length: number): Int32Array {
  const next = new Int32Array(length);
  next.set(array);
  return next;
}

function grownStamps(array: Uint32Array, length: number): Uint32Array {
  const next = new Uint32Array(length);
  next.set(array);
  return next;
}
