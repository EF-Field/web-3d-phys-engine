import { Physics } from '@physics';
import { quat, type vec3 } from 'gl-matrix';
import { KeptGrid } from '../../../../core/spatial/KeptGrid';
import { Scope } from '../../../../core/spatial/Scope';
import type { SpatialIndex } from '../../../../core/spatial/SpatialIndex';
import type { Vec3 } from '../../../../types/types';
import type { AirSource } from '../../propAir';
import type { PropSweep } from '../facts/facts';
import { kickVelocity } from '../facts/kick';
import { type KickInput, PropState } from '../protocol';
import { freedAt, letGo, type Met, struckLying } from './shared/blows';
import { shovedBy, shoves } from './shared/shove';
import { layFlat } from './shared/lie';
import { Peel } from './shared/Peel';
import {
  type Given,
  type Leave,
  type PropHolder,
  type PropModule,
  type PropRoles,
  type PropStep,
  type RestRole,
  sendOff,
} from './PropModule';
import type { PropRows } from './PropRows';

// How steep a heap stands: the most a cell's top may rise over a neighbour's, in cell widths
// (about 35°, a loose heap's angle of repose); a prop that would stand higher slides down
export const REPOSE = 0.7;
// Neighbouring cells, a step each way
const AROUND = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
] as const;

/**
 * How many of a cell's top props leave it: `top` is the cell's center at its height, `below(k)`
 * the position of its k-th prop from the top (undefined past the bottom), `propAt(k)` which prop
 * that is. 0 leaves the cell be, Infinity empties it.
 */
export type Layers = (
  top: Vec3,
  below: (k: number) => Vec3 | undefined,
  propAt: (k: number) => number,
) => number;

/**
 * The props lying in heaps: their poses frozen where they came to rest, kept in a height grid
 * over the ground. A heap is one thing to the world: a prop falling onto it stops on its top
 * (`topAt`), and what acts on it decides here which of its props leave it and how fast (`lift`).
 */
export class Heap implements PropModule, PropHolder, RestRole {
  readonly state = PropState.PILED;
  // Those heaped by the column each is counted in (its place in the heap, wherever it is drawn
  // while it settles), the highest crown first
  private readonly grid: KeptGrid;
  private readonly id: number;
  // Per prop: the height of its top
  private readonly crown: Float32Array;
  // No crown has been higher since the heaps were last empty
  private highest = -Infinity;
  // Props settling into a heap they are already counted in: each moves from where it was (`from`,
  // at `since`) to its place there (`place`) over `taking` seconds (-1: not settling), drawn on
  // its way
  private readonly from: Float32Array;
  private readonly place: Float32Array;
  private readonly since: Float32Array;
  private readonly taking: Float32Array;
  private readonly onTheirWay: number[] = [];
  private readonly where = new Scope();
  private readonly peel = new Peel();

  /** The heaps go into `index` under `name`. */
  constructor(
    private readonly rows: PropRows,
    private readonly roles: PropRoles,
    private readonly index: SpatialIndex,
    private readonly name: string,
  ) {
    const { count } = rows;
    this.id = rows.enrol(this);
    this.grid = new KeptGrid(rows.cellSize, { planar: true, ordered: true });
    index.keep(name, this.grid);
    this.crown = new Float32Array(count);
    this.from = new Float32Array(count * 7);
    this.place = new Float32Array(count * 7);
    this.since = new Float32Array(count);
    this.taking = new Float32Array(count).fill(-1);
  }

  leave(): void {
    this.index.drop(this.name);
  }

  /** How many props lie in the heaps. */
  get size(): number {
    return this.grid.count;
  }

  /** How many of them are on their way to their place there. */
  get settling(): number {
    return this.onTheirWay.filter((index) => this.settles(index)).length;
  }

  get crest(): number {
    return this.highest;
  }

  release(index: number): void {
    this.grid.remove(index);
  }

  topAt(x: number, z: number): number | undefined {
    const top = this.grid.first(this.grid.cellAt(x, 0, z));
    return top < 0 ? undefined : this.crown[top];
  }

  /**
   * One that would stand steeper over a neighbouring cell than a heap holds (REPOSE) slides down
   * into it.
   */
  lay(index: number, position: Vec3, rotation: ArrayLike<number>): void {
    const { rows } = this;
    rows.give(index, 0);
    this.taking[index] = -1;
    const layer = rows.layer[index];
    position = this.slide(position, layer);
    rows.pose.set(position, index * 7);
    rows.pose.set(rotation, index * 7 + 3);
    this.crown[index] = position[1] + layer / 2;
    this.highest = Math.max(this.grid.count > 0 ? this.highest : -Infinity, this.crown[index]);
    rows.give(index, this.id);
    this.grid.put(index, position[0], position[1], position[2], this.crown[index]);
  }

  // Where a prop laid at `position` comes to rest. Props take up room: in a column holding a
  // heap it lies on the heap's top (or where it is, if that is higher), never inside it. Then,
  // while it would lie more than REPOSE over a neighbouring column's top (an empty one's is the
  // ground this column stands on), it slides down the steepest way into that column
  private slide(position: Vec3, layer: number): Vec3 {
    const { cellSize } = this.rows;
    const { grid } = this;
    let [x, , z] = position;
    let ground = position[1] - layer / 2;
    let bottom = ground;
    const rise = REPOSE * cellSize;
    for (let step = 0; step < 256; step++) {
      const ix = Math.floor(x / cellSize);
      const iz = Math.floor(z / cellSize);
      const cell = grid.cellAtIndex(ix, 0, iz);
      const highest = grid.first(cell);
      if (highest >= 0) {
        ground = this.baseOf(cell);
        bottom = Math.max(bottom, this.crown[highest]);
      }
      let steepest = 1;
      let to = -1;
      let surface = 0;
      for (let k = 0; k < AROUND.length; k++) {
        const [dx, dz] = AROUND[k];
        const next = grid.first(grid.cellAtIndex(ix + dx, 0, iz + dz));
        const top = next < 0 ? ground : this.crown[next];
        const slope = (bottom - top) / (rise * (dx !== 0 && dz !== 0 ? Math.SQRT2 : 1));
        if (slope > steepest) {
          steepest = slope;
          to = k;
          surface = top;
        }
      }
      if (to < 0) break;
      x += AROUND[to][0] * cellSize;
      z += AROUND[to][1] * cellSize;
      bottom = surface;
    }
    return [x, bottom + layer / 2, z];
  }

  // The ground a cell's heap stands on: under its lowest prop, where it lies (or will, settling)
  private baseOf(cell: number): number {
    const bottom = this.grid.last(cell);
    return this.crown[bottom] - this.rows.layer[bottom];
  }

  bring(index: number, ground: number, flow: number): void {
    const { rows, from, place } = this;
    const { pose, gravity } = rows;
    const s = index * 7;
    from.set(pose.subarray(s, s + 7), s);
    const q = quat.clone(pose.subarray(s + 3, s + 7) as unknown as quat);
    layFlat(q, rows.random);
    this.lay(index, [pose[s], ground + rows.layer[index] / 2, pose[s + 2]], q);
    // `lay` posed it in its place: that is where it settles to, from where it was
    place.set(pose.subarray(s, s + 7), s);
    pose.set(from.subarray(s, s + 7), s);
    const drop = Math.max(0, from[s + 1] - place[s + 1]);
    const across = Math.hypot(place[s] - from[s], place[s + 2] - from[s + 2]);
    this.taking[index] = Math.sqrt((2 * drop) / gravity) + across / flow || 0;
    this.since[index] = rows.time;
    this.onTheirWay.push(index);
  }

  // Whether a prop is still settling: one that left its heap meanwhile is not
  private settles(index: number): boolean {
    return this.rows.in(index, this.id) && this.taking[index] >= 0;
  }

  /**
   * Moves the settling props on to the rows' time: down as a fall goes (the square of the share
   * of its time gone), across easing in and out, turning to how it lies. `moved` is told of each.
   */
  settleOn(moved: (index: number) => void): void {
    const { from, place, onTheirWay } = this;
    const { pose, time } = this.rows;
    const turn = quat.create();
    let kept = 0;
    for (const index of onTheirWay) {
      if (!this.settles(index)) continue;
      const s = index * 7;
      const share = this.taking[index] > 0 ? (time - this.since[index]) / this.taking[index] : 1;
      if (share >= 1) {
        pose.set(place.subarray(s, s + 7), s);
        this.taking[index] = -1;
        moved(index);
        continue;
      }
      const across = share * share * (3 - 2 * share);
      const down = share * share;
      pose[s] = from[s] + (place[s] - from[s]) * across;
      pose[s + 1] = from[s + 1] + (place[s + 1] - from[s + 1]) * down;
      pose[s + 2] = from[s + 2] + (place[s + 2] - from[s + 2]) * across;
      quat.slerp(
        turn,
        from.subarray(s + 3, s + 7) as unknown as quat,
        place.subarray(s + 3, s + 7) as unknown as quat,
        across,
      );
      pose.set(turn, s + 3);
      moved(index);
      onTheirWay[kept++] = index;
    }
    onTheirWay.length = kept;
  }

  /**
   * What acts on the heaps in `scope`: each cell's `layers` top props leave it, each at the
   * velocity `given` gives it where it lies, as `leave` says.
   */
  lift(scope: Scope, layers: Layers, given: Given, leave: Leave): void {
    const { grid } = this;
    const { pose, velocity, cellSize } = this.rows;
    const top: Vec3 = [0, 0, 0];
    const at: Vec3 = [0, 0, 0];
    const column = [0, 0, 0];
    // How far down its cell's list the last prop asked for lies: they are asked for in turn
    let cell = -1;
    let depth = 0;
    let found = -1;
    const propAt = (k: number): number => {
      if (found < 0 || k < depth) {
        depth = 0;
        found = grid.first(cell);
      }
      for (; depth < k && found >= 0; depth++) found = grid.next(found);
      return found;
    };
    const place = (index: number): Vec3 => {
      at[0] = pose[index * 7];
      at[1] = pose[index * 7 + 1];
      at[2] = pose[index * 7 + 2];
      return at;
    };
    const below = (k: number): Vec3 | undefined => {
      const index = propAt(k);
      return index < 0 ? undefined : place(index);
    };
    const { items, count } = this.index.selectCells(this.name, scope);
    for (let n = 0; n < count; n++) {
      cell = items[n];
      found = -1;
      const highest = grid.first(cell);
      if (highest < 0) continue;
      grid.indexOf(cell, column);
      top[0] = (column[0] + 0.5) * cellSize;
      top[1] = this.crown[highest];
      top[2] = (column[2] + 0.5) * cellSize;
      let leaving = layers(top, below, propAt);
      if (!(leaving > 0)) continue;
      // Where the column stands: the ground its props come down to unless a heap is in the way
      const ground = this.baseOf(cell);
      for (let index = grid.first(cell); index >= 0 && leaving-- > 0; index = grid.first(cell)) {
        given(velocity, index * 3, place(index), index);
        sendOff(this.roles, index, ground, leave);
      }
    }
  }

  under(center: Vec3 | vec3, radius: () => number, take: (index: number) => void): void {
    const { grid } = this;
    const { pose, layer, cellSize } = this.rows;
    this.where.clear().sphere(center[0], center[1], center[2], radius() + cellSize);
    const { items, count } = this.index.selectCells(this.name, this.where);
    for (let n = 0; n < count; n++) {
      for (let index = grid.first(items[n]); index >= 0; index = grid.first(items[n])) {
        const s = index * 7;
        const x = pose[s] - center[0];
        const y = pose[s + 1] - center[1];
        const z = pose[s + 2] - center[2];
        if (Math.sqrt(x * x + y * y + z * z) > radius() + layer[index] / 2) break;
        take(index);
      }
    }
  }

  /** Every heap within the region lifts whole, as deep as the region reaches. */
  kick({ random }: PropStep, kick: KickInput): void {
    this.liftWithin(
      kick.region,
      () => true,
      (out, offset, position) => kickVelocity(out, offset, kick, random, position),
      { ballistic: kick.ballistic },
    );
  }

  /** The blade takes each column's props above the deepest it reaches. */
  strike(step: PropStep, sweep: PropSweep): void {
    const { reach } = step.field;
    const { center, bound, radius } = sweep;
    // What it throws off a heap skims the ground it lay on, which a body answers
    this.lift(
      this.where.clear().sphere(center[0], center[1], center[2], bound + reach + radius),
      downTo((position) => sweep.meets(position, reach)),
      struckLying(step, sweep, this.roles.free),
      { body: true },
    );
  }

  /**
   * Where the force fields free what rests (PropModel.frees) the heaps lift whole: a body force
   * reaches the bottom of a heap as much as its top.
   */
  hold(step: PropStep): void {
    const lifts = freedAt(step, this.rows.gravity);
    for (const source of step.facts.field.sources) {
      this.liftWithin(source.region, lifts, letGo, {});
    }
  }

  /**
   * The air over the heaps peels their top props off (Peel). A column loses its props one after
   * another, each once the one above it is clear. What leaves flies in that air from the speed
   * up the peel gave it.
   */
  wind(step: PropStep): void {
    const { peel } = this;
    if (!peel.begin(step)) return;
    const { models } = step;
    const { unit } = this.rows;
    // Only the heaps under air that may be that fast are looked at: the rest lie still
    models.stirs(peel.least, this.where.clear());
    this.lift(
      this.where,
      (top, below, propAt) =>
        models.at(top).air.mayReach(peel.least, top)
          ? peel.count((k) => {
              const position = k === 0 ? top : below(k);
              return position && peel.of(propAt(k), position).time;
            })
          : 0,
      (out, offset, position, index) => {
        out[offset] = 0;
        out[offset + 1] = peel.of(index, position).speed * unit;
        out[offset + 2] = 0;
      },
      {},
    );
  }

  /** What a body part passing knocks out goes with everything above it in its column. */
  shove(step: PropStep, wake: AirSource): void {
    const { center, radius } = wake;
    this.lift(
      this.where.clear().sphere(center[0], center[1], center[2], radius),
      downTo(shoves(step, wake)),
      shovedBy(step, wake),
      { body: true },
    );
  }

  move({ posed }: PropStep): void {
    this.grid.trim();
    this.settleOn(posed);
  }

  // Every heap in a region whose top `lifts` lifts, from its top down to as deep as the region
  // reaches
  private liftWithin(region: Physics.Volume.Shape, lifts: Met, given: Given, leave: Leave): void {
    const [low, high] = Physics.Volume.bounds(region);
    this.lift(
      this.where.clear().box(low[0], low[1], low[2], high[0], high[1], high[2]),
      (top, below) => {
        if (!lifts(top)) return 0;
        let k = 0;
        for (let p = below(0); p && Physics.Volume.contains(region, p); p = below(++k));
        return k;
      },
      given,
      leave,
    );
  }
}

/** A column's props down to the deepest `met` holds: those above it lie on it. */
export function downTo(met: Met): Layers {
  return (_, below) => {
    let deepest = -1;
    for (let k = 0, p = below(0); p; p = below(++k)) {
      if (met(p)) deepest = k;
    }
    return deepest + 1;
  };
}
