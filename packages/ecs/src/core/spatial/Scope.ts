import type { SpatialGrid } from './SpatialGrid';
import type { KeptGrid } from './KeptGrid';

/**
 * Where something acts in a step: a list of boxes, worked out once by whoever knows (the fields'
 * regions, the blades' sweeps, the wakes) and read by every pass that only has to look there. A
 * list and not the one box about them all, so that two places far apart do not take in what
 * lies between them. It bounds where things are looked for; whether a thing is acted on is the
 * pass's own test.
 */
export class Scope {
  /** Six numbers a box: its low corner, then its high one. */
  readonly bounds: number[] = [];
  /** Changes whenever the boxes do. */
  version = 0;

  /** How many boxes there are. */
  get count(): number {
    return this.bounds.length / 6;
  }

  /** Back to nowhere. */
  clear(): this {
    this.bounds.length = 0;
    this.version++;
    return this;
  }

  /** Adds a box from low to high; one turned inside out, or of no number at all, is nowhere. */
  box(lowX: number, lowY: number, lowZ: number, highX: number, highY: number, highZ: number): this {
    if (!(lowX <= highX && lowY <= highY && lowZ <= highZ)) return this;
    this.bounds.push(lowX, lowY, lowZ, highX, highY, highZ);
    this.version++;
    return this;
  }

  /** Adds the box about a sphere. */
  sphere(x: number, y: number, z: number, radius: number): this {
    return this.box(x - radius, y - radius, z - radius, x + radius, y + radius, z + radius);
  }

  /** Adds the columns over a box of the ground, from bottom to top. */
  columns(lowX: number, lowZ: number, highX: number, highZ: number): this {
    return this.box(lowX, -Infinity, lowZ, highX, Infinity, highZ);
  }
}

/**
 * What a grid holds in a scope, each once: `items[0]` up to `items[count - 1]`, cells or things,
 * one after another to go through or to pack into a table. It is what was there when it was
 * selected: a thing taken out since is still in it.
 */
export class Selection {
  items = new Int32Array(64);
  count = 0;

  push(item: number): void {
    if (this.count === this.items.length) {
      const grown = new Int32Array(2 * this.count);
      grown.set(this.items);
      this.items = grown;
    }
    this.items[this.count++] = item;
  }
}

/** A grid that can be asked what it holds in a scope. */
export type ScopedGrid = SpatialGrid | KeptGrid;
