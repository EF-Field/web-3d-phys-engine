// The air grid in tiles: boxes of AIR_TILE³ cells from the grid's corner, the unit in which
// what the CPU changes goes to the GPU and what the GPU holds comes back. A set of tiles is a
// bitset; what was changed in a tile is a block of values per cell, taken from a pool.

export const AIR_TILE = 8;
export const AIR_TILE_CELLS = AIR_TILE ** 3;

/** A set of tiles by index. */
export class TileSet {
  private readonly bits: Uint32Array;

  constructor(readonly size: number) {
    this.bits = new Uint32Array(Math.ceil(size / 32));
  }

  add(tile: number): void {
    this.bits[tile >>> 5] |= 1 << (tile & 31);
  }

  has(tile: number): boolean {
    return (this.bits[tile >>> 5] & (1 << (tile & 31))) !== 0;
  }

  addAll(other: TileSet): void {
    for (let i = 0; i < this.bits.length; i++) this.bits[i] |= other.bits[i];
  }

  fill(): void {
    for (let tile = 0; tile < this.size; tile++) this.add(tile);
  }

  clear(): void {
    this.bits.fill(0);
  }

  empty(): boolean {
    return this.bits.every((word) => word === 0);
  }

  list(): number[] {
    const tiles: number[] = [];
    this.bits.forEach((word, i) => {
      for (let w = word; w !== 0; w &= w - 1) tiles.push(i * 32 + (31 - Math.clz32(w & -w)));
    });
    return tiles;
  }
}

/** How a grid of nx·ny·nz cells falls into tiles. */
export class AirTiling {
  readonly tx: number;
  readonly ty: number;
  readonly tz: number;
  readonly tiles: number;

  constructor(
    readonly nx: number,
    readonly ny: number,
    readonly nz: number,
  ) {
    this.tx = Math.ceil(nx / AIR_TILE);
    this.ty = Math.ceil(ny / AIR_TILE);
    this.tz = Math.ceil(nz / AIR_TILE);
    this.tiles = this.tx * this.ty * this.tz;
  }

  tileOf(c: number): number {
    const { nx, ny } = this;
    const x = c % nx;
    const y = Math.floor(c / nx) % ny;
    const z = Math.floor(c / (nx * ny));
    return (
      Math.floor(x / AIR_TILE) +
      this.tx * (Math.floor(y / AIR_TILE) + this.ty * Math.floor(z / AIR_TILE))
    );
  }

  // The cell's place within its tile
  localOf(c: number): number {
    const { nx, ny } = this;
    const x = c % nx;
    const y = Math.floor(c / nx) % ny;
    const z = Math.floor(c / (nx * ny));
    return (x % AIR_TILE) + AIR_TILE * ((y % AIR_TILE) + AIR_TILE * (z % AIR_TILE));
  }

  /** The tile's corner cell (x, y, z). */
  corner(tile: number): [number, number, number] {
    const x = tile % this.tx;
    const y = Math.floor(tile / this.tx) % this.ty;
    const z = Math.floor(tile / (this.tx * this.ty));
    return [x * AIR_TILE, y * AIR_TILE, z * AIR_TILE];
  }

  /** The cell at place `local` of the tile with corner (x, y, z), -1 when beyond the grid. */
  cellAt(x: number, y: number, z: number, local: number): number {
    const cx = x + (local % AIR_TILE);
    const cy = y + (Math.floor(local / AIR_TILE) % AIR_TILE);
    const cz = z + Math.floor(local / (AIR_TILE * AIR_TILE));
    if (cx < 0 || cy < 0 || cz < 0 || cx >= this.nx || cy >= this.ny || cz >= this.nz) return -1;
    return cx + this.nx * (cy + this.ny * cz);
  }

  /** The tiles the cells from (x0, y0, z0) to (x1, y1, z1) (inclusive, clamped) lie in. */
  addBox(into: TileSet, lo: readonly number[], hi: readonly number[]): void {
    const limits = [this.nx, this.ny, this.nz];
    const first = lo.map((v, k) => Math.floor(Math.max(0, v) / AIR_TILE));
    const last = hi.map((v, k) => Math.floor(Math.min(limits[k] - 1, v) / AIR_TILE));
    for (let z = first[2]; z <= last[2]; z++) {
      for (let y = first[1]; y <= last[1]; y++) {
        for (let x = first[0]; x <= last[0]; x++) into.add(x + this.tx * (y + this.ty * z));
      }
    }
  }
}

/** Where a cell lies once the grid moved by (dx, dz) cells (`moveCells`): -1 when it was left. */
export function movedCell(tiling: AirTiling, c: number, dx: number, dz: number): number {
  const { nx, ny, nz } = tiling;
  const x = (c % nx) - dx;
  const z = Math.floor(c / (nx * ny)) - dz;
  if (x < 0 || x >= nx || z < 0 || z >= nz) return -1;
  return c - dx - nx * ny * dz;
}

/**
 * What was changed in the air's cells from outside its own step: per tile, a block of `width`
 * values per cell, the kg of each gas (by position in `air.gases`) and then the J, value v of the
 * tile's cell l at v·AIR_TILE_CELLS + l. Blocks come from a pool the sets split from one another
 * share.
 */
export class AirChanges {
  readonly dirty: TileSet;
  private blocks: (Float64Array | undefined)[];

  private constructor(
    readonly tiling: AirTiling,
    readonly width: number,
    // Position in `air.gases` of each substance, -1 for one the air does not carry
    readonly gasOf: Int32Array,
    private readonly pool: Float64Array[],
  ) {
    this.dirty = new TileSet(tiling.tiles);
    this.blocks = new Array(tiling.tiles);
  }

  static create(
    nx: number,
    ny: number,
    nz: number,
    gases: readonly number[],
    substances: number,
  ): AirChanges {
    const gasOf = new Int32Array(substances).fill(-1);
    gases.forEach((s, k) => (gasOf[s] = k));
    return new AirChanges(new AirTiling(nx, ny, nz), gases.length + 1, gasOf, []);
  }

  /** Adds `value` to value `slot` (a gas's position, or `width − 1` for J) of cell `c`. */
  add(c: number, slot: number, value: number): void {
    const tile = this.tiling.tileOf(c);
    let block = this.blocks[tile];
    if (!block) {
      block = this.pool.pop() ?? new Float64Array(this.width * AIR_TILE_CELLS);
      this.blocks[tile] = block;
      this.dirty.add(tile);
    }
    block[slot * AIR_TILE_CELLS + this.tiling.localOf(c)] += value;
  }

  /** The block of a tile's changes, if it has any. */
  blockOf(tile: number): Float64Array | undefined {
    return this.blocks[tile];
  }

  /** The changes held so far as a set of their own; this one holds none after. */
  split(): AirChanges {
    const taken = new AirChanges(this.tiling, this.width, this.gasOf, this.pool);
    taken.blocks = this.blocks;
    taken.dirty.addAll(this.dirty);
    this.blocks = new Array(this.tiling.tiles);
    this.dirty.clear();
    return taken;
  }

  /** Calls `each(cell, slot, value)` for every nonzero value held. */
  forEach(each: (cell: number, slot: number, value: number) => void): void {
    for (const tile of this.dirty.list()) {
      const block = this.blocks[tile]!;
      const [x, y, z] = this.tiling.corner(tile);
      for (let local = 0; local < AIR_TILE_CELLS; local++) {
        let cell = -2;
        for (let slot = 0; slot < this.width; slot++) {
          const value = block[slot * AIR_TILE_CELLS + local];
          if (value === 0) continue;
          if (cell === -2) cell = this.tiling.cellAt(x, y, z, local);
          if (cell >= 0) each(cell, slot, value);
        }
      }
    }
  }

  /**
   * The changes moved with the grid by (dx, dz) cells (`moveCells`); those of the cells it left
   * go to `left(cell, slot, value)` and are no longer held.
   */
  move(dx: number, dz: number, left?: (cell: number, slot: number, value: number) => void): void {
    if (dx === 0 && dz === 0) return;
    const old = this.split();
    old.forEach((c, slot, value) => {
      const to = movedCell(this.tiling, c, dx, dz);
      if (to >= 0) this.add(to, slot, value);
      else left?.(c, slot, value);
    });
    old.release();
  }

  /** Every block back to the pool; holds nothing after. */
  release(): void {
    for (const tile of this.dirty.list()) {
      const block = this.blocks[tile]!;
      block.fill(0);
      this.pool.push(block);
    }
    this.blocks = new Array(this.tiling.tiles);
    this.dirty.clear();
  }
}
