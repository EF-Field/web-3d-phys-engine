import { Physics } from '@physics';
import { uniformFloat64 } from 'pure-rand/distribution/uniformFloat64';
import { mersenne } from 'pure-rand/generator/mersenne';
import type { PropHolder } from './PropModule';

/** What a field's modules share the same numbers of. */
export interface PropRowsSettings {
  // World units: how wide the column is a prop takes up where it lies with others
  cellSize: number;
  // The height a prop adds to others it lies with, in its thickness: a heap of leaves is loose,
  // not a stack of sheets
  bulk: number;
  // World units a metre
  unit: number;
  // Per prop: its thickness, world units, at its scale
  thickness: (index: number) => number;
  // Per prop: its mass, kept by whoever sizes the props
  masses: Float64Array;
}

/**
 * What every module of a field reads of its props while they have no bodies: where each is, how
 * it moves and which module it is in. A prop is in one module at most, and goes from one to
 * another here only (`give`).
 */
export class PropRows {
  readonly cellSize: number;
  bulk: number;
  readonly unit: number;
  // World units a second², down
  readonly gravity: number;
  // Per prop: x, y, z, then the quaternion x, y, z, w
  readonly pose: Float32Array;
  readonly velocity: Float32Array;
  readonly masses: Float64Array;
  // Per prop: how much it adds to the height of others it lies with, as it last came to the modules
  readonly layer: Float32Array;
  // Props given to another module, or to none, since whoever reads the list last emptied it; one
  // may be listed more than once
  readonly restated: number[] = [];
  // The modules' clock, seconds
  time = 0;
  private readonly thickness: (index: number) => number;
  // The modules props are in, by the number each is known by here; 0 is none
  private readonly holders: (PropHolder | undefined)[] = [undefined];
  private readonly holder: Uint8Array;
  private readonly generator = mersenne(0x1eaf);

  constructor(
    readonly count: number,
    { cellSize, bulk, unit, thickness, masses }: PropRowsSettings,
  ) {
    this.cellSize = cellSize;
    this.bulk = bulk;
    this.unit = unit;
    this.gravity = Physics.const.GRAVITY * unit;
    this.thickness = thickness;
    this.masses = masses;
    this.pose = new Float32Array(count * 7);
    this.velocity = new Float32Array(count * 3);
    this.layer = new Float32Array(count);
    this.holder = new Uint8Array(count);
  }

  /** The number `holder`'s props are known by from here on. */
  enrol(holder: PropHolder): number {
    return this.holders.push(holder) - 1;
  }

  /** Whether a prop is in the module of number `id`. */
  in(index: number, id: number): boolean {
    return this.holder[index] === id;
  }

  /** The module a prop is in: none while it is the world's, or nowhere. */
  holderOf(index: number): PropHolder | undefined {
    return this.holders[this.holder[index]];
  }

  /** Puts a prop into the module of number `id` (0: into none), out of the one it was in. */
  give(index: number, id: number): void {
    const was = this.holder[index];
    if (was === id) return;
    this.holders[was]?.release(index);
    this.holder[index] = id;
    this.restated.push(index);
  }

  /** Takes in a prop from outside the modules: its pose, its velocity and the room it takes. */
  enter(
    index: number,
    position: ArrayLike<number>,
    rotation: ArrayLike<number>,
    velocity?: ArrayLike<number>,
  ): void {
    this.give(index, 0);
    this.pose.set(position, index * 7);
    this.pose.set(rotation, index * 7 + 3);
    this.layer[index] = this.layerOf(index);
    if (velocity) this.velocity.set(velocity, index * 3);
  }

  /** The height a prop adds to others it lies with, at its scale now. */
  layerOf(index: number): number {
    return this.thickness(index) * this.bulk;
  }

  /** The room a prop of `layer` takes up among others, world units³. */
  volumeOf(layer: number): number {
    return this.cellSize * this.cellSize * layer;
  }

  readonly random = (): number => uniformFloat64(this.generator);
}
