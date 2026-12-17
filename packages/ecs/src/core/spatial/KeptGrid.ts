import { cellHash } from './cellHash';
import type { Scope, Selection } from './Scope';

/**
 * A uniform grid that is kept from step to step: things are put, moved and taken out one at a
 * time, where a SpatialGrid is filled anew. For what is there in numbers and mostly stays where
 * it is: putting a thing where it already is costs a comparison, and a query costs what lies in
 * its scope, however much lies elsewhere.
 *
 * It holds points, a thing (a non-negative integer, as in SpatialGrid) in one cell. Cells lie in
 * blocks, found through a hash table, and a block no thing is in is passed over whole. The things
 * of a cell are a list from `first(cell)` on through `next(thing)`; in an `ordered` grid the
 * highest `rank` comes first, and of two alike the one put in later.
 *
 * A cell's number stays its own until `trim`, whether or not anything is in it, so a pass may
 * empty the cells it goes through.
 *
 * A planar grid ignores y: its cells are columns.
 */
export class KeptGrid {
  readonly planar: boolean;
  readonly cellSize: number;
  private readonly inverse: number;
  // How many bits of a cell's coordinates lie within its block, along x, y and z
  private readonly bitsX: number;
  private readonly bitsY: number;
  private readonly bitsZ: number;
  private readonly bits: number;

  // Open-addressed table from block coordinates to block number: x, y, z, block + 1 (0: free)
  private table = new Int32Array(4 * 256);
  private mask = 255;
  // Per block: its coordinates and how many things are in it; the blocks no longer in the table
  private blockX = new Int32Array(16);
  private blockY = new Int32Array(16);
  private blockZ = new Int32Array(16);
  private held = new Int32Array(16);
  private blocks = 0;
  private free: number[] = [];
  // Per cell: the ends of its list (-1: nothing in it), and the query that last visited it
  private heads: Int32Array;
  private tails: Int32Array;
  private seen: Uint32Array;
  private query = 0;

  // Per thing: its cell (-1: not in the grid), its neighbours in the cell's list, its rank
  private cellOfThing = new Int32Array(0);
  private after = new Int32Array(0);
  private before = new Int32Array(0);
  private ranks: Float32Array | undefined;

  private things = 0;
  private filled = 0;
  private changes = 0;

  constructor(cellSize: number, options: { planar?: boolean; ordered?: boolean } = {}) {
    this.cellSize = cellSize;
    this.inverse = 1 / cellSize;
    this.planar = options.planar ?? false;
    this.bitsX = this.planar ? 4 : 3;
    this.bitsY = this.planar ? 0 : 3;
    this.bitsZ = this.bitsX;
    this.bits = this.bitsX + this.bitsY + this.bitsZ;
    if (options.ordered) this.ranks = new Float32Array(0);
    const cells = this.held.length << this.bits;
    this.heads = new Int32Array(cells).fill(-1);
    this.tails = new Int32Array(cells).fill(-1);
    this.seen = new Uint32Array(cells);
  }

  /** How many things the grid holds. */
  get count(): number {
    return this.things;
  }

  /** How many cells hold anything. */
  get cells(): number {
    return this.filled;
  }

  /** Every cell's number is below this: how long an array a caller keeps per cell has to be. */
  get numbers(): number {
    return this.heads.length;
  }

  /** Changes whenever what a cell holds does. */
  get version(): number {
    return this.changes;
  }

  /** Puts a thing in the cell at a point, out of the one it was in; the cell's number. */
  put(thing: number, x: number, y: number, z: number, rank = 0): number {
    if (thing >= this.cellOfThing.length) this.growThings(thing + 1);
    rank = Math.fround(rank);
    const s = this.inverse;
    const ix = Math.floor(x * s);
    const iy = this.planar ? 0 : Math.floor(y * s);
    const iz = Math.floor(z * s);
    const bx = ix >> this.bitsX;
    const by = iy >> this.bitsY;
    const bz = iz >> this.bitsZ;
    const local = this.localOf(ix, iy, iz);
    const was = this.cellOfThing[thing];
    if (was >= 0) {
      const block = was >> this.bits;
      if (
        (was & ((1 << this.bits) - 1)) === local &&
        this.blockX[block] === bx &&
        this.blockY[block] === by &&
        this.blockZ[block] === bz &&
        (!this.ranks || this.ranks[thing] === rank)
      ) {
        return was;
      }
      this.remove(thing);
    }
    const block = this.blockOf(bx, by, bz, true);
    const cell = (block << this.bits) | local;
    let next = this.heads[cell];
    if (this.ranks) {
      this.ranks[thing] = rank;
      while (next >= 0 && this.ranks[next] > rank) next = this.after[next];
    }
    const previous = next < 0 ? this.tails[cell] : this.before[next];
    this.after[thing] = next;
    this.before[thing] = previous;
    if (next < 0) this.tails[cell] = thing;
    else this.before[next] = thing;
    if (previous < 0) {
      if (next < 0) this.filled++;
      this.heads[cell] = thing;
    } else {
      this.after[previous] = thing;
    }
    this.cellOfThing[thing] = cell;
    this.held[block]++;
    this.things++;
    this.changes++;
    return cell;
  }

  /** Takes a thing out, if it is in the grid. */
  remove(thing: number): void {
    const cell = this.cellOf(thing);
    if (cell < 0) return;
    const next = this.after[thing];
    const previous = this.before[thing];
    if (next < 0) this.tails[cell] = previous;
    else this.before[next] = previous;
    if (previous < 0) this.heads[cell] = next;
    else this.after[previous] = next;
    if (next < 0 && previous < 0) this.filled--;
    this.cellOfThing[thing] = -1;
    this.held[cell >> this.bits]--;
    this.things--;
    this.changes++;
  }

  /** Whether a thing is in the grid. */
  has(thing: number): boolean {
    return this.cellOf(thing) >= 0;
  }

  /** The cell a thing is in, -1 if it is not in the grid. */
  cellOf(thing: number): number {
    return thing < this.cellOfThing.length ? this.cellOfThing[thing] : -1;
  }

  /** The number of the cell at a point, -1 if nothing has been near it. */
  cellAt(x: number, y: number, z: number): number {
    const s = this.inverse;
    return this.cellAtIndex(Math.floor(x * s), Math.floor(y * s), Math.floor(z * s));
  }

  /** The number of the cell at a point, given one if it has none: for what is not in the grid. */
  cellOver(x: number, y: number, z: number): number {
    const s = this.inverse;
    const ix = Math.floor(x * s);
    const iy = this.planar ? 0 : Math.floor(y * s);
    const iz = Math.floor(z * s);
    const block = this.blockOf(ix >> this.bitsX, iy >> this.bitsY, iz >> this.bitsZ, true);
    return (block << this.bits) | this.localOf(ix, iy, iz);
  }

  /** The number of the cell at cell coordinates, -1 if nothing has been near it. */
  cellAtIndex(ix: number, iy: number, iz: number): number {
    if (this.planar) iy = 0;
    const block = this.blockOf(ix >> this.bitsX, iy >> this.bitsY, iz >> this.bitsZ, false);
    return block < 0 ? -1 : (block << this.bits) | this.localOf(ix, iy, iz);
  }

  /** The first thing of a cell (the highest ranked), -1 if it holds nothing; `cell` may be -1. */
  first(cell: number): number {
    return cell < 0 ? -1 : this.heads[cell];
  }

  /** The last thing of a cell (the lowest ranked), -1 if it holds nothing; `cell` may be -1. */
  last(cell: number): number {
    return cell < 0 ? -1 : this.tails[cell];
  }

  /** The thing after one in its cell, -1 past the last. */
  next(thing: number): number {
    return this.after[thing];
  }

  /** A cell's coordinates (cells along x, y, z), into `out`. */
  indexOf(cell: number, out: Int32Array | number[]): void {
    const block = cell >> this.bits;
    const { bitsX, bitsY, bitsZ } = this;
    out[0] = (this.blockX[block] << bitsX) | ((cell >> (bitsY + bitsZ)) & ((1 << bitsX) - 1));
    out[1] = (this.blockY[block] << bitsY) | ((cell >> bitsZ) & ((1 << bitsY) - 1));
    out[2] = (this.blockZ[block] << bitsZ) | (cell & ((1 << bitsZ) - 1));
  }

  /** The cells that hold anything and that `scope`, `slack` wider every way, reaches into. */
  selectCells(scope: Scope, into: Selection, slack = 0): void {
    into.count = 0;
    this.visit(scope, slack, (cell) => into.push(cell));
  }

  /** The things of those cells: all that lie in the scope, and some up to a cell further. */
  selectThings(scope: Scope, into: Selection, slack = 0): void {
    into.count = 0;
    const { heads } = this;
    this.visit(scope, slack, (cell) => {
      for (let thing = heads[cell]; thing >= 0; thing = this.after[thing]) into.push(thing);
    });
  }

  /**
   * Gives up the blocks nothing is in once they are most of them: cell numbers held from before
   * mean nothing after it. Its owner calls it between steps.
   */
  trim(): void {
    const { held, blocks } = this;
    let empty = 0;
    for (let b = 0; b < blocks; b++) if (held[b] === 0) empty++;
    // Those given up earlier are empty too
    if (empty - this.free.length < 64 || 2 * empty < blocks) return;
    this.free.length = 0;
    for (let b = blocks - 1; b >= 0; b--) if (held[b] === 0) this.free.push(b);
    this.rebuildTable(this.mask + 1);
    this.changes++;
  }

  /** Takes everything out. */
  clear(): void {
    this.cellOfThing.fill(-1);
    this.heads.fill(-1);
    this.tails.fill(-1);
    this.held.fill(0);
    this.table.fill(0);
    this.free.length = 0;
    this.blocks = 0;
    this.things = 0;
    this.filled = 0;
    this.changes++;
  }

  // The cells holding anything in the scope's boxes, each once
  private visit(scope: Scope, slack: number, visit: (cell: number) => void): void {
    const { bounds } = scope;
    const s = this.inverse;
    const { bitsX, bitsY, bitsZ, bits, heads, seen, planar } = this;
    const several = bounds.length > 6;
    const query = several ? this.nextQuery() : 0;
    for (let b = 0; b < bounds.length; b += 6) {
      const x0 = floor32((bounds[b] - slack) * s);
      const y0 = planar ? 0 : floor32((bounds[b + 1] - slack) * s);
      const z0 = floor32((bounds[b + 2] - slack) * s);
      const x1 = floor32((bounds[b + 3] + slack) * s);
      const y1 = planar ? 0 : floor32((bounds[b + 4] + slack) * s);
      const z1 = floor32((bounds[b + 5] + slack) * s);
      const within = (block: number) => {
        if (this.held[block] === 0) return;
        const ox = this.blockX[block] << bitsX;
        const oy = this.blockY[block] << bitsY;
        const oz = this.blockZ[block] << bitsZ;
        const lastX = Math.min((1 << bitsX) - 1, x1 - ox);
        const lastY = Math.min((1 << bitsY) - 1, y1 - oy);
        const lastZ = Math.min((1 << bitsZ) - 1, z1 - oz);
        for (let x = Math.max(0, x0 - ox); x <= lastX; x++) {
          for (let y = Math.max(0, y0 - oy); y <= lastY; y++) {
            const row = (((block << bitsX) | x) << (bits - bitsX)) | (y << bitsZ);
            for (let z = Math.max(0, z0 - oz); z <= lastZ; z++) {
              const cell = row | z;
              if (heads[cell] < 0) continue;
              if (several) {
                if (seen[cell] === query) continue;
                seen[cell] = query;
              }
              visit(cell);
            }
          }
        }
      };
      const bx0 = x0 >> bitsX;
      const bx1 = x1 >> bitsX;
      const by0 = y0 >> bitsY;
      const by1 = y1 >> bitsY;
      const bz0 = z0 >> bitsZ;
      const bz1 = z1 >> bitsZ;
      // A box of more blocks than there are goes through those there are instead
      if ((bx1 - bx0 + 1) * (by1 - by0 + 1) * (bz1 - bz0 + 1) > this.blocks) {
        for (let block = 0; block < this.blocks; block++) {
          const x = this.blockX[block];
          const y = this.blockY[block];
          const z = this.blockZ[block];
          if (x >= bx0 && x <= bx1 && y >= by0 && y <= by1 && z >= bz0 && z <= bz1) within(block);
        }
        continue;
      }
      for (let x = bx0; x <= bx1; x++) {
        for (let y = by0; y <= by1; y++) {
          for (let z = bz0; z <= bz1; z++) {
            const block = this.blockOf(x, y, z, false);
            if (block >= 0) within(block);
          }
        }
      }
    }
  }

  private nextQuery(): number {
    this.query = (this.query + 1) >>> 0;
    if (this.query === 0) {
      this.seen.fill(0);
      this.query = 1;
    }
    return this.query;
  }

  private localOf(ix: number, iy: number, iz: number): number {
    const { bitsX, bitsY, bitsZ } = this;
    return (
      ((ix & ((1 << bitsX) - 1)) << (bitsY + bitsZ)) |
      ((iy & ((1 << bitsY) - 1)) << bitsZ) |
      (iz & ((1 << bitsZ) - 1))
    );
  }

  // The block at block coordinates, made if `make` and there is none (else -1)
  private blockOf(x: number, y: number, z: number, make: boolean): number {
    const { table, mask } = this;
    let at = cellHash(x, y, z) & mask;
    for (;;) {
      const t = at * 4;
      if (table[t + 3] === 0) break;
      if (table[t] === x && table[t + 1] === y && table[t + 2] === z) return table[t + 3] - 1;
      at = (at + 1) & mask;
    }
    if (!make) return -1;
    let block = this.free.pop();
    if (block === undefined) {
      block = this.blocks++;
      if (block === this.held.length) this.growBlocks();
    }
    this.blockX[block] = x;
    this.blockY[block] = y;
    this.blockZ[block] = z;
    this.held[block] = 0;
    this.place(at, block);
    if (4 * (this.blocks - this.free.length) > mask + 1) this.rebuildTable(2 * (mask + 1));
    return block;
  }

  private place(at: number, block: number): void {
    const t = at * 4;
    this.table[t] = this.blockX[block];
    this.table[t + 1] = this.blockY[block];
    this.table[t + 2] = this.blockZ[block];
    this.table[t + 3] = block + 1;
  }

  // A table of `capacity` slots (a power of two) holding every block not given up
  private rebuildTable(capacity: number): void {
    this.table = new Int32Array(capacity * 4);
    this.mask = capacity - 1;
    const given = new Set(this.free);
    for (let block = 0; block < this.blocks; block++) {
      if (given.has(block)) continue;
      let at = cellHash(this.blockX[block], this.blockY[block], this.blockZ[block]) & this.mask;
      while (this.table[at * 4 + 3] !== 0) at = (at + 1) & this.mask;
      this.place(at, block);
    }
  }

  private growBlocks(): void {
    const n = 2 * this.held.length;
    this.blockX = grown(this.blockX, n, 0);
    this.blockY = grown(this.blockY, n, 0);
    this.blockZ = grown(this.blockZ, n, 0);
    this.held = grown(this.held, n, 0);
    this.heads = grown(this.heads, n << this.bits, -1);
    this.tails = grown(this.tails, n << this.bits, -1);
    const seen = new Uint32Array(n << this.bits);
    seen.set(this.seen);
    this.seen = seen;
  }

  private growThings(least: number): void {
    const n = Math.max(least, 2 * this.cellOfThing.length, 64);
    this.cellOfThing = grown(this.cellOfThing, n, -1);
    this.after = grown(this.after, n, -1);
    this.before = grown(this.before, n, -1);
    if (!this.ranks) return;
    const ranks = new Float32Array(n);
    ranks.set(this.ranks);
    this.ranks = ranks;
  }
}

// A cell coordinate that stays a 32-bit number however far out it lies, with room to take a
// block's origin from it
function floor32(at: number): number {
  return Math.max(-0x3fffffff, Math.min(0x3fffffff, Math.floor(at)));
}

function grown(array: Int32Array, length: number, rest: number): Int32Array {
  const next = new Int32Array(length).fill(rest, array.length);
  next.set(array);
  return next;
}
