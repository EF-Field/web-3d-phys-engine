import { Physics } from '@physics';
import { quat, vec3 } from 'gl-matrix';
import { uniformFloat64 } from 'pure-rand/distribution/uniformFloat64';
import { mersenne } from 'pure-rand/generator/mersenne';
import { KeptGrid } from '../../core/spatial/KeptGrid';
import { Scope } from '../../core/spatial/Scope';
import type { SpatialGrid } from '../../core/spatial/SpatialGrid';
import { SpatialIndex } from '../../core/spatial/SpatialIndex';
import type { Vec3 } from '../../types/types';
import { touchCell, PropCluster, radiusOf } from './PropCluster';

// The R2 sequence's steps (1 / g, 1 / g² for the plastic number g): the directions of a
// cluster's slots, any run of which covers the sphere evenly
const R2_U = 0.7548776662466927;
const R2_V = 0.5698402909980532;

const NONE = 0;
const PILED = 1;
const QUEUED = 2;
const FLYING = 3;
const CLUSTERED = 4;

// Seconds: how long after a blow has struck a prop no other strikes it. A blade goes on through
// what it has just struck for some frames, and what it struck goes on with it
const STRUCK_IMMUNE = 0.1;
// Seconds: how fast a flying prop's tumble dies down
const SPIN_DECAY = 0.8;
// Radians a second of tumble a flying prop takes per world unit a second it leaves with,
// over the field's unit (a fast leaf tumbles)
const TUMBLE = 4;
// Radians: the most a prop landing from flight leans
const LANDING_TILT = 0.3;
// How steep a heap stands: the most a cell's top may rise over a neighbour's, in cell widths
// (about 35°, a loose heap's angle of repose); a prop that would stand higher slides down
export const REPOSE = 0.7;
// A cluster's slots: how far from an empty one, in slot spacings, a member drops into it; how
// much further out than it, in spacings, that member lies at least; and the ranks a shell
// counts as holding at least, where the ball is too small for shells
const NEIGHBOUR = 2.5;
const OUTWARD = 0.25;
const SHELL_LEAST = 16;
// The most dent and member pairs looked at to fill each dent by the nearest
const PAIRING_MOST = 4e6;
// How many ranks on from a slot the slots near it in direction lie: the steps of the R2 sequence
// that come back to within about two slots of where they started, among as many slots as a
// sphere of that many holds. The same for every slot, the sequence being a lattice
const ACROSS = (() => {
  const steps: number[] = [];
  for (let d = 1; d < 1 << 17; d++) {
    const u = (d * R2_U) % 1;
    const v = (d * R2_V) % 1;
    const down = 2 * Math.min(u, 1 - u);
    const round = 2 * Math.PI * Math.min(v, 1 - v);
    if ((down * down + round * round) * d <= 16 * Math.PI) steps.push(d);
  }
  return steps;
})();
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
const UP: Vec3 = [0, 1, 0];
const DOWN: Vec3 = [0, -1, 0];

/**
 * How a lift's props leave: the first `individual` back into the world, each a body of its own
 * (`release`); the rest fly together on what the lift gave them, drawn but not simulated, and
 * land in the heaps where they come down (`advance`). `ballistic` props
 * keep their velocity against no drag (a ballistic kick's); the others fly in the air (`Flight`).
 */
export interface LiftFlight {
  individual: number;
  ballistic?: boolean;
}

/**
 * A pile's props flying through the air, packed for one step: slot `s` of the first `count` holds
 * prop `index[s]`, at `position` (three numbers a slot, world units) with `velocity` (three a
 * slot, world units a second). Every slot is a prop of its own, so a step may take any run of
 * slots apart from the others.
 */
export interface FlightBatch {
  count: number;
  index: Int32Array;
  position: Float64Array;
  velocity: Float32Array;
}

const byIndex = (a: number, b: number): number => a - b;

/**
 * Moves the props of `batch` on by `dt` seconds through the air, their positions and velocities
 * in place: the air's law, which the pile does not know.
 */
export type Flight = (batch: FlightBatch, dt: number) => void;

/**
 * The flying props' tumbles, a prop a slot: how long each has flown (`age`, seconds) and the
 * rate it left spinning at (`rate`, radians a second), and what its spin has turned it by since,
 * as the cosine and sine of half the angle (`cos`, `sin`).
 */
export interface TumbleBatch {
  count: number;
  age: Float32Array;
  rate: Float32Array;
  cos: Float32Array;
  sin: Float32Array;
}

/** Fills `cos` and `sin` of `batch` for a spin dying away with the time constant `decay`. */
export type Tumble = (batch: TumbleBatch, decay: number) => void;

/**
 * The flying props force fields may reach, a prop a slot: which each is and where (three numbers
 * a slot), and what the fields give it there: the acceleration it gains (`gained`, three numbers
 * a slot, world units a second²) and the rate its motion dies away at (`rate`, per second).
 */
export interface HeldBatch {
  count: number;
  index: Int32Array;
  position: Float64Array;
  gained: Float32Array;
  rate: Float32Array;
}

/** Fills `gained` and `rate` of `batch`: the fields' law, which the pile does not know. */
export type Hold = (batch: HeldBatch) => void;

/** The tumble by the formula itself, a slot at a time. */
export const tumbleBySlot: Tumble = (batch, decay) => {
  for (let slot = 0; slot < batch.count; slot++) {
    const half = (batch.rate[slot] * decay * Physics.approach(batch.age[slot], decay)) / 2;
    batch.cos[slot] = Math.cos(half);
    batch.sin[slot] = Math.sin(half);
  }
};

/**
 * The props of a field lying in heaps: out of the collision world (their bodies off), their poses
 * frozen where they came to rest, kept in a height grid over the ground. A heap is one thing to
 * the world: a prop falling onto it stops on its top (`topAt`), and a strike on it decides here
 * which of its props leave it and how fast (`lift`), handed back to the world a few at a time
 * (`release`) to fall and come to rest again.
 */
export class PropPile {
  readonly cellSize: number;
  // The height a prop adds to its heap, in its thickness: a heap of leaves is loose, not a stack
  // of sheets
  bulk = 3;
  // Per prop: its pose while out of the world, piled or flying (x, y, z, then the quaternion
  // x, y, z, w)
  readonly pose: Float32Array;
  // Flying props: where and when each left, its spin, how high the ground it left lies, whether
  // it flies without drag (`velocity` is a drifting one's velocity now, a ballistic one's as it
  // left)
  private readonly start: Float32Array;
  private readonly spin: Float32Array;
  // Its spin's axis times the orientation it left at (quaternions): what turns it in `advance`
  private readonly turn: Float32Array;
  private readonly born: Float32Array;
  // When a blow last struck it, the pile's time
  private readonly struckAt: Float32Array;
  private readonly floor: Float32Array;
  private readonly ballistic: Uint8Array;
  private flying: number[] = [];
  private tookOff = false;
  private held: HeldBatch = {
    count: 0,
    index: new Int32Array(0),
    position: new Float64Array(0),
    gained: new Float32Array(0),
    rate: new Float32Array(0),
  };
  // The flying props the air moves, packed for a step of their flight (advance), and where in
  // it each of `flying` lies
  private batch: FlightBatch = {
    count: 0,
    index: new Int32Array(0),
    position: new Float64Array(0),
    velocity: new Float32Array(0),
  };
  private slotOf = new Int32Array(0);
  private tumble: TumbleBatch = {
    count: 0,
    age: new Float32Array(0),
    rate: new Float32Array(0),
    cos: new Float32Array(0),
    sin: new Float32Array(0),
  };
  // Where the props lie and fly: the heaps by the column each prop is counted in (its place in
  // the heap, wherever it is drawn while it settles), the highest crown first, and the flying
  // props by the cell each is in
  private readonly heaps: KeptGrid;
  readonly flights: KeptGrid;
  // The index the two are populations of, and what they are called there
  private readonly index: SpatialIndex;
  private readonly lying: string;
  private readonly aloft: string;
  private readonly balls: string;
  // World units apart two clusters touch at, as last asked (clustersWithin)
  private touch = 0;
  // Where a cluster or a capsule is looked about
  private readonly about = new Scope();
  // Per prop: whether it has an entry in `flying`, one at most, however often it flies and is
  // caught before the flight moves on (an entry whose prop is no longer flying stays until then)
  private readonly listed: Uint8Array;
  // Props settling into a heap they are already counted in: each moves from where it was (`start`,
  // since `born`) to its place there (`rest`) over `settle` seconds (-1: not settling), drawn on
  // its way (`pose`)
  private readonly rest: Float32Array;
  private readonly settle: Float32Array;
  private settlingList: number[] = [];
  // Clustered props: the cluster, the pose in its frame, its slot there (its place in the
  // cluster's members) and where that slot lies in its frame, and the cluster whose `moving` it
  // is listed in while it makes its way to its slot
  private readonly owner: (PropCluster | undefined)[];
  private readonly local: Float32Array;
  private readonly rank: Int32Array;
  private readonly slot: Float32Array;
  private readonly movingIn: (PropCluster | undefined)[];
  /** The clusters there are. */
  readonly clusters: PropCluster[] = [];
  // Props that came to be something else (lying, flying, in a cluster, none of the pile's) since
  // whoever reads the list last emptied it; one may be listed more than once
  readonly restated: number[] = [];
  private time = 0;
  private readonly generator = mersenne(0x1eaf);
  // Per prop: how much it adds to its heap's height
  private readonly layer: Float32Array;
  private readonly crown: Float32Array;
  // No crown has been higher since the heaps were last empty: above it there is no heap to look for
  private crest = -Infinity;
  private readonly state: Uint8Array;
  // Props leaving the heaps, oldest first, with the velocity each leaves with
  private queue: number[] = [];
  private head = 0;
  private waiting = 0;
  private readonly velocity: Float32Array;
  // Per prop: its mass, kept by whoever sizes the props; a cluster's is its members' (join)
  private readonly mass: Float64Array;

  /**
   * `flightCell`: how wide the cells are the flying props are kept by (world units). The pile's
   * grids go into `index`, `name` telling them from another pile's.
   */
  constructor(
    count: number,
    cellSize: number,
    mass = new Float64Array(count),
    flightCell = 4 * cellSize,
    index = new SpatialIndex(),
    name = '',
  ) {
    this.cellSize = cellSize;
    this.mass = mass;
    this.index = index;
    this.lying = `heaps:${name}`;
    this.aloft = `flights:${name}`;
    this.balls = `clusters:${name}`;
    this.heaps = new KeptGrid(cellSize, { planar: true, ordered: true });
    this.flights = new KeptGrid(flightCell);
    index.keep(this.lying, this.heaps);
    index.keep(this.aloft, this.flights);
    index.define(this.balls, {
      cellSize: () => touchCell(this.clusters, this.touch),
      fill: (grid) => {
        this.clusters.forEach(({ position: p }, i) => grid.insert(i, p[0], p[1], p[2]));
      },
    });
    this.pose = new Float32Array(count * 7);
    this.layer = new Float32Array(count);
    this.crown = new Float32Array(count);
    this.state = new Uint8Array(count);
    this.velocity = new Float32Array(count * 3);
    this.start = new Float32Array(count * 7);
    this.spin = new Float32Array(count * 4);
    this.turn = new Float32Array(count * 4);
    this.born = new Float32Array(count);
    this.struckAt = new Float32Array(count).fill(-Infinity);
    this.floor = new Float32Array(count);
    this.ballistic = new Uint8Array(count);
    this.listed = new Uint8Array(count);
    this.rest = new Float32Array(count * 7);
    this.settle = new Float32Array(count).fill(-1);
    this.owner = new Array(count).fill(undefined);
    this.local = new Float32Array(count * 7);
    this.rank = new Int32Array(count);
    this.slot = new Float32Array(count * 3);
    this.movingIn = new Array(count).fill(undefined);
  }

  /** Takes the pile's grids out of the index: its field is gone. */
  leave(): void {
    this.index.drop(this.lying);
    this.index.drop(this.aloft);
    this.index.drop(this.balls);
  }

  /**
   * The clusters by their centres, each as its place in `clusters`: any two whose surfaces are
   * less than `touch` apart lie in neighbouring cells.
   */
  clustersWithin(touch: number): SpatialGrid {
    this.touch = touch;
    // Clusters come, go and grow between two askings of a step
    this.index.moved(this.balls);
    return this.index.grid(this.balls);
  }

  /** The pile's clock, seconds. */
  get now(): number {
    return this.time;
  }

  /** Props lifted out to come back as bodies (`release`), not yet handed out. */
  get queued(): number {
    return this.waiting;
  }

  /** Props in clusters. */
  get clustered(): number {
    let n = 0;
    for (const cluster of this.clusters) n += cluster.members.length;
    return n;
  }

  /** Whether a prop is in a cluster. */
  inCluster(index: number): boolean {
    return this.state[index] === CLUSTERED;
  }

  /** The loose volume a prop of `layer` takes up: a cell's area that high. */
  volumeOf(layer: number): number {
    return this.cellSize * this.cellSize * layer;
  }

  // A prop is something else from now on: the grids hold those that lie in heaps and those that
  // fly, and nothing else
  private become(index: number, state: number): void {
    const was = this.state[index];
    if (was === state) return;
    if (was === PILED) this.heaps.remove(index);
    else if (was === FLYING) this.flights.remove(index);
    else if (was === QUEUED) this.waiting--;
    if (state === QUEUED) this.waiting++;
    this.state[index] = state;
    this.restated.push(index);
  }

  // Visits the flying props in the cells `scope` reaches into, whatever `visit` does to them
  private flyingIn(scope: Scope, visit: (index: number) => void): void {
    const { items, count } = this.index.select(this.aloft, scope);
    for (let n = 0; n < count; n++) {
      if (this.state[items[n]] === FLYING) visit(items[n]);
    }
  }

  // Visits the flying props in the cells `scope` reaches into, and when those are most of the
  // flying props, every flying prop in the order they lie in memory: for a visit that tells by
  // itself which of them it acts on, and reads enough of each that the order is what it costs
  private flyingAbout(scope: Scope, visit: (index: number) => void): void {
    const { items, count } = this.index.select(this.aloft, scope);
    if (count * 2 < this.flying.length) {
      for (let n = 0; n < count; n++) {
        if (this.state[items[n]] === FLYING) visit(items[n]);
      }
      return;
    }
    for (const index of this.flying) {
      if (this.state[index] === FLYING) visit(index);
    }
  }

  /** Props lying in the heaps. */
  get size(): number {
    return this.heaps.count;
  }

  /** Props flying out of the heaps without bodies. */
  get airborne(): number {
    return this.flights.count;
  }

  /** Props on their way to their place in a heap (a cluster falling apart). */
  get settling(): number {
    return this.settlingList.filter(
      (index) => this.state[index] === PILED && this.settle[index] >= 0,
    ).length;
  }

  /**
   * Sets a prop flying without a body from `position` / `rotation` at `velocity` (world units a
   * second), over ground at `ground`. `layer` is the height it would add to a heap.
   */
  loft(
    index: number,
    position: ArrayLike<number>,
    rotation: ArrayLike<number>,
    velocity: ArrayLike<number>,
    layer: number,
    ground: number,
    unit: number,
  ): void {
    if (this.state[index] !== NONE) this.remove(index);
    this.settle[index] = -1;
    this.pose.set(position, index * 7);
    this.pose.set(rotation, index * 7 + 3);
    this.layer[index] = layer;
    this.velocity.set(velocity, index * 3);
    this.fly(index, ground, false, unit);
  }

  /**
   * The flying props in `scope` that `near` holds, each by where it is (x, y, z) and its index,
   * leave the pile, each to be a body of its own: `enter(index, velocity)` is told of each with the velocity it flies at. `gravity` (world
   * units a second², down) gives a ballistic prop's velocity now.
   */
  embody(
    scope: Scope,
    near: (x: number, y: number, z: number, index: number) => boolean,
    gravity: number,
    enter: (index: number, velocity: vec3) => void,
  ): void {
    const velocity = vec3.create();
    const p = this.pose;
    this.flyingIn(scope, (index) => {
      const s = index * 7;
      if (!near(p[s], p[s + 1], p[s + 2], index)) return;
      const v = index * 3;
      vec3.set(velocity, this.velocity[v], this.velocity[v + 1], this.velocity[v + 2]);
      if (this.ballistic[index]) velocity[1] -= gravity * (this.time - this.born[index]);
      this.become(index, NONE);
      enter(index, velocity);
    });
  }

  /**
   * The flying props among those `free(index)` holds that an upright capsule at `center`,
   * `halfHeight` and `radius` (world units; `radius` with what a prop reaches from its own
   * center), moving at `velocity`, has come to overlap are put out of it, and what each moves into
   * it at is turned back by `restitution`: the contact of a point with a moving wall. A ballistic
   * one flies on from there through the air. `gravity` and `unit` as in advance and lift.
   */
  meetCapsule(
    center: Vec3,
    velocity: ArrayLike<number>,
    halfHeight: number,
    radius: number,
    restitution: number,
    gravity: number,
    unit: number,
    free: (index: number) => boolean,
  ): void {
    const p = this.pose;
    this.about.clear().sphere(center[0], center[1], center[2], radius);
    this.flyingIn(this.about, (index) => {
      if (!free(index)) return;
      const s = index * 7;
      const v = index * 3;
      const dx = p[s] - center[0];
      const dz = p[s + 2] - center[2];
      const along = Math.max(-halfHeight, Math.min(halfHeight, p[s + 1] - center[1]));
      const dy = p[s + 1] - center[1] - along;
      const out = Math.hypot(dx, dy, dz);
      if (out >= radius) return;
      const nx = out > 1e-9 ? dx / out : 1;
      const ny = out > 1e-9 ? dy / out : 0;
      const nz = out > 1e-9 ? dz / out : 0;
      if (this.ballistic[index]) {
        this.velocity[v + 1] -= gravity * (this.time - this.born[index]);
      }
      const push = radius - out;
      p[s] += nx * push;
      p[s + 1] += ny * push;
      p[s + 2] += nz * push;
      const closing =
        (this.velocity[v] - velocity[0]) * nx +
        (this.velocity[v + 1] - velocity[1]) * ny +
        (this.velocity[v + 2] - velocity[2]) * nz;
      if (closing < 0) {
        const turned = (1 + restitution) * closing;
        this.velocity[v] -= turned * nx;
        this.velocity[v + 1] -= turned * ny;
        this.velocity[v + 2] -= turned * nz;
      }
      this.flights.put(index, p[s], p[s + 1], p[s + 2]);
      if (this.ballistic[index]) this.launch(index, this.floor[index], false, unit);
    });
  }

  /**
   * Visits the props flying through the air (a ballistic one flies clear of it), each with where
   * its velocity is kept (`velocity` at `offset`), to read or change.
   */
  drifting(visit: (index: number, velocity: Float32Array, offset: number) => void): void {
    for (const index of this.flying) {
      if (this.state[index] !== FLYING || this.ballistic[index]) continue;
      visit(index, this.velocity, index * 3);
    }
  }

  /** Whether a prop flies out of a heap without a body. */
  flies(index: number): boolean {
    return this.state[index] === FLYING;
  }

  /** Whether a prop is out of the world because of the pile (lying in it, or leaving it). */
  holds(index: number): boolean {
    return this.state[index] !== NONE;
  }

  /** The height of the heap under (x, z), if there is one. */
  topAt(x: number, z: number): number | undefined {
    const top = this.heaps.first(this.heaps.cellAt(x, 0, z));
    return top < 0 ? undefined : this.crown[top];
  }

  /**
   * Lays a prop in the heap under its position, posed `position` / `rotation`. One that would
   * stand steeper over a neighbouring cell than a heap holds (REPOSE) slides down into it.
   */
  add(index: number, position: Vec3, rotation: ArrayLike<number>, layer: number): void {
    if (this.state[index] !== NONE) this.remove(index);
    this.settle[index] = -1;
    position = this.slide(position, layer);
    this.pose.set(position, index * 7);
    this.pose.set(rotation, index * 7 + 3);
    this.layer[index] = layer;
    this.crown[index] = position[1] + layer / 2;
    this.crest = Math.max(this.heaps.count > 0 ? this.crest : -Infinity, this.crown[index]);
    this.become(index, PILED);
    this.heaps.put(index, position[0], position[1], position[2], this.crown[index]);
  }

  // Where a prop laid at `position` comes to rest. Props take up room: in a column holding a
  // heap it lies on the heap's top (or where it is, if that is higher), never inside it. Then,
  // while it would lie more than REPOSE over a neighbouring column's top (an empty one's is the
  // ground this column stands on), it slides down the steepest way into that column
  private slide(position: Vec3, layer: number): Vec3 {
    let [x, , z] = position;
    let ground = position[1] - layer / 2;
    let bottom = ground;
    const rise = REPOSE * this.cellSize;
    for (let step = 0; step < 256; step++) {
      const ix = Math.floor(x / this.cellSize);
      const iz = Math.floor(z / this.cellSize);
      const cell = this.heaps.cellAtIndex(ix, 0, iz);
      const highest = this.heaps.first(cell);
      if (highest >= 0) {
        ground = this.baseOf(cell);
        bottom = Math.max(bottom, this.crown[highest]);
      }
      let steepest = 1;
      let to = -1;
      let surface = 0;
      for (let k = 0; k < AROUND.length; k++) {
        const [dx, dz] = AROUND[k];
        const next = this.heaps.first(this.heaps.cellAtIndex(ix + dx, 0, iz + dz));
        const top = next < 0 ? ground : this.crown[next];
        const slope = (bottom - top) / (rise * (dx !== 0 && dz !== 0 ? Math.SQRT2 : 1));
        if (slope > steepest) {
          steepest = slope;
          to = k;
          surface = top;
        }
      }
      if (to < 0) break;
      x += AROUND[to][0] * this.cellSize;
      z += AROUND[to][1] * this.cellSize;
      bottom = surface;
    }
    return [x, bottom + layer / 2, z];
  }

  // The ground a cell's heap stands on: under its lowest prop, where it lies (or will, settling)
  private baseOf(cell: number): number {
    const bottom = this.heaps.last(cell);
    return this.crown[bottom] - this.layer[bottom];
  }

  /** Forgets a prop the field puts elsewhere: out of its heap, or no longer leaving it or flying. */
  remove(index: number): void {
    if (this.state[index] === CLUSTERED) {
      const cluster = this.owner[index]!;
      cluster.volume = Math.max(0, cluster.volume - this.volumeOf(this.layer[index]));
      cluster.mass = Math.max(0, cluster.mass - this.mass[index]);
      this.owner[index] = undefined;
      this.vacate(cluster, [this.rank[index]]);
    }
    // A queued prop's entry stays and is skipped, as a flying one's is
    this.become(index, NONE);
  }

  /**
   * A strike on the heaps in `scope`: each cell's `layers(top, below)`
   * top props leave it (Infinity: all of them), each with the velocity `velocityOf` gives at its
   * position. `top` is the cell's center at its height, `below(k)` the position of its k-th prop
   * from the top (undefined past the bottom), `propAt(k)` which prop that is; `layers` returns 0
   * for a cell the strike leaves be.
   * How the lifted props leave: `flight`.
   */
  lift(
    scope: Scope,
    layers: (
      top: Vec3,
      below: (k: number) => Vec3 | undefined,
      propAt: (k: number) => number,
    ) => number,
    velocityOf: (out: Float32Array, offset: number, position: Vec3, index: number) => void,
    flight: LiftFlight,
    unit: number,
  ): void {
    let individual = flight.individual;
    const top: Vec3 = [0, 0, 0];
    const at: Vec3 = [0, 0, 0];
    const { heaps, pose } = this;
    const column = [0, 0, 0];
    // How far down its cell's list the last prop asked for lies: they are asked for in turn
    let cell = -1;
    let depth = 0;
    let found = -1;
    const propAt = (k: number): number => {
      if (found < 0 || k < depth) {
        depth = 0;
        found = heaps.first(cell);
      }
      for (; depth < k && found >= 0; depth++) found = heaps.next(found);
      return found;
    };
    const below = (k: number): Vec3 | undefined => {
      const index = propAt(k);
      if (index < 0) return undefined;
      at[0] = pose[index * 7];
      at[1] = pose[index * 7 + 1];
      at[2] = pose[index * 7 + 2];
      return at;
    };
    const { items, count } = this.index.selectCells(this.lying, scope);
    for (let n = 0; n < count; n++) {
      cell = items[n];
      found = -1;
      const highest = heaps.first(cell);
      if (highest < 0) continue;
      heaps.indexOf(cell, column);
      top[0] = (column[0] + 0.5) * this.cellSize;
      top[1] = this.crown[highest];
      top[2] = (column[2] + 0.5) * this.cellSize;
      let leaving = layers(top, below, propAt);
      if (!(leaving > 0)) continue;
      // Where the column stands: the ground its props come down to unless a heap is in the way
      const ground = this.baseOf(cell);
      for (let index = heaps.first(cell); index >= 0 && leaving-- > 0; index = heaps.first(cell)) {
        at[0] = pose[index * 7];
        at[1] = pose[index * 7 + 1];
        at[2] = pose[index * 7 + 2];
        velocityOf(this.velocity, index * 3, at, index);
        if (individual-- > 0) {
          this.become(index, QUEUED);
          this.queue.push(index);
        } else {
          this.fly(index, ground, flight.ballistic ?? false, unit);
        }
      }
    }
  }

  /**
   * The flying props within `region` (world units), which `scope` holds, gain the velocity `kick`
   * adds (world units a second, into `out` at `offset`, for the prop `index` at `position`): each flies on from where it is, through the air or,
   * `ballistic`, clear of it. `gravity` (world units a second², down) gives
   * a ballistic prop's velocity now.
   */
  kickFlying(
    scope: Scope,
    region: Physics.Volume.Shape,
    kick: (out: Float32Array, offset: number, position: Vec3, index: number) => void,
    ballistic: boolean,
    gravity: number,
  ): void {
    const position: Vec3 = [0, 0, 0];
    const added = new Float32Array(3);
    this.steerFlying(scope, region, gravity, (v, index) => {
      const s = index * 7;
      position[0] = this.pose[s];
      position[1] = this.pose[s + 1];
      position[2] = this.pose[s + 2];
      kick(added, 0, position, index);
      for (let k = 0; k < 3; k++) this.velocity[v + k] += added[k];
      if (!ballistic) return;
      this.start.set(this.pose.subarray(s, s + 7), s);
      this.born[index] = this.time;
      this.ballistic[index] = 1;
    });
  }

  /** How fast a flying prop moves now, world units a second, under `gravity` (world units a second²). */
  speedOf(index: number, gravity: number): number {
    const v = index * 3;
    // A ballistic prop's velocity now is its throw's less what gravity has taken since
    const fall = this.ballistic[index] ? gravity * (this.time - this.born[index]) : 0;
    const x = this.velocity[v];
    const y = this.velocity[v + 1] - fall;
    const z = this.velocity[v + 2];
    return Math.sqrt(x * x + y * y + z * z);
  }

  /**
   * The flying props force fields reach, which lie in `scope`, are held for `dt` seconds: each gains the acceleration
   * `sample` gives it where it is and its motion dies away at the rate `sample` gives it (HeldBatch:
   * all of them at once, for where they are when the stage begins). One it
   * gives neither flies on as it was.
   * One slower than `still` goes into the cluster `rests` names for it, if any, where it is: it
   * has come to rest in the air. `rests` is told whether something holds it there (`held`): what
   * pulls it, gravity with it, has had the time since it took off to move it at twice `still`
   * and it is slower than `still` yet, where one only just lifted is slow for want of time.
   */
  holdFlying(
    scope: Scope,
    sample: Hold,
    dt: number,
    gravity: number,
    still: number,
    rests: (
      position: Vec3,
      gained: Float32Array,
      index: number,
      held: boolean,
    ) => PropCluster | undefined,
  ): void {
    const position: Vec3 = [0, 0, 0];
    const gained = new Float32Array(3);
    const p = this.pose;
    const velocity = this.velocity;
    let held = this.heldFor(this.flights.count);
    let count = 0;
    this.flyingAbout(scope, (index) => {
      if (count === held.index.length) held = this.heldFor(2 * count);
      const s = index * 7;
      const a = count * 3;
      held.index[count++] = index;
      held.position[a] = p[s];
      held.position[a + 1] = p[s + 1];
      held.position[a + 2] = p[s + 2];
    });
    held.count = count;
    sample(held);
    for (let n = 0; n < count; n++) {
      const index = held.index[n];
      // One an earlier of them took into its cluster flies no more
      if (this.state[index] !== FLYING) continue;
      const a = n * 3;
      const rate = held.rate[n];
      gained[0] = held.gained[a];
      gained[1] = held.gained[a + 1];
      gained[2] = held.gained[a + 2];
      if (rate === 0 && gained[0] === 0 && gained[1] === 0 && gained[2] === 0) continue;
      const s = index * 7;
      const v = index * 3;
      position[0] = held.position[a];
      position[1] = held.position[a + 1];
      position[2] = held.position[a + 2];
      // A ballistic prop's velocity now is its throw's less what gravity has taken since
      const fall = this.ballistic[index] ? gravity * (this.time - this.born[index]) : 0;
      const speed = this.speedOf(index, gravity);
      // A throw rises against no drag to the height it was given, the fields' accelerations added
      // to it; once it has risen, a field takes it over and it flies freely from there
      const rising = this.ballistic[index] === 1 && velocity[v + 1] - fall > 0;
      if (this.ballistic[index] && !rising) {
        velocity[v + 1] -= fall;
        this.ballistic[index] = 0;
      }
      if (speed < still) {
        const net = Math.sqrt(
          gained[0] * gained[0] + (gained[1] - gravity) ** 2 + gained[2] * gained[2],
        );
        const held = net * (this.time - this.born[index]) > 2 * still;
        const cluster = rests(position, gained, index, held);
        if (cluster) {
          this.join(
            cluster,
            index,
            p.subarray(s, s + 3),
            p.subarray(s + 3, s + 7),
            this.layer[index],
          );
          continue;
        }
      }
      const kept = Math.exp(-rate * dt);
      if (rising) {
        // The throw changed by `dv` from here on: its line moves back by dv·t, so that where it
        // is now it stays (start + v·t − g·t²/2)
        const t = this.time - this.born[index];
        for (let k = 0; k < 3; k++) {
          const u = velocity[v + k] - (k === 1 ? fall : 0);
          const dv = (u + gained[k] * dt) * kept - u;
          velocity[v + k] += dv;
          this.start[s + k] -= dv * t;
        }
        continue;
      }
      for (let k = 0; k < 3; k++) velocity[v + k] = (velocity[v + k] + gained[k] * dt) * kept;
    }
  }

  // The batch of the props the fields may reach, with room for `count`, what it holds kept
  private heldFor(count: number): HeldBatch {
    const was = this.held;
    if (was.index.length >= count) return was;
    const room = Math.max(count, 2 * was.index.length);
    this.held = {
      count: was.count,
      index: new Int32Array(room),
      position: new Float64Array(room * 3),
      gained: new Float32Array(room * 3),
      rate: new Float32Array(room),
    };
    this.held.index.set(was.index);
    this.held.position.set(was.position);
    return this.held;
  }

  /** A blow has struck a prop: no other strikes it while it flies for STRUCK_IMMUNE. */
  hit(index: number): void {
    this.struckAt[index] = this.time;
  }

  /**
   * The flying props in `scope` that `inside` holds are struck, but those a blow struck too
   * lately (`hit`):
   * each takes the velocity `struck` gives it (world units a second, into `out` at `offset`, for
   * the prop `index` at `position`) and flies on from where it is through the air, tumbling as a
   * prop leaving that fast does (`unit` world units a metre).
   */
  strikeFlying(
    scope: Scope,
    inside: (position: Vec3) => boolean,
    struck: (out: Float32Array, offset: number, position: Vec3, index: number) => void,
    unit: number,
  ): void {
    const position: Vec3 = [0, 0, 0];
    this.flyingIn(scope, (index) => {
      if (this.time - this.struckAt[index] < STRUCK_IMMUNE) return;
      const s = index * 7;
      position[0] = this.pose[s];
      position[1] = this.pose[s + 1];
      position[2] = this.pose[s + 2];
      if (!inside(position)) return;
      struck(this.velocity, index * 3, position, index);
      this.struckAt[index] = this.time;
      this.launch(index, this.floor[index], false, unit);
    });
  }

  // The flying props in a place, each turned from a ballistic flight into a free one before `steer` changes its velocity (at `v` in `velocity`)
  private steerFlying(
    scope: Scope,
    region: Physics.Volume.Shape,
    gravity: number,
    steer: (v: number, index: number) => void,
  ): void {
    this.flyingIn(scope, (index) => {
      const s = index * 7;
      if (!Physics.Volume.contains(region, this.pose.subarray(s, s + 3))) return;
      const v = index * 3;
      if (this.ballistic[index]) {
        this.velocity[v + 1] -= gravity * (this.time - this.born[index]);
        this.ballistic[index] = 0;
      }
      steer(v, index);
    });
  }

  /**
   * Starts a cluster at `center` over ground at `floor`, which props flying in for `until` seconds
   * more will join (empty till then).
   */
  gather(center: Vec3, floor: number, until: number): PropCluster {
    const cluster = new PropCluster(center, floor);
    cluster.gathering = this.time + until;
    this.clusters.push(cluster);
    return cluster;
  }

  /**
   * Takes into a cluster, where each is, the flying props within `reach` of its ball that land
   * on it (lands) among those `free(index)` holds, `taken(index, velocity)` told of each with the
   * velocity it came at. How many it took.
   */
  catchFlying(
    cluster: PropCluster,
    reach: number,
    gravity: number,
    still: number,
    free: (index: number) => boolean,
    taken: (index: number, velocity: vec3) => void,
  ): number {
    const c = cluster.position;
    const within = cluster.radius + reach;
    const velocity = vec3.create();
    let caught = 0;
    this.about.clear().sphere(c[0], c[1], c[2], within);
    this.flyingIn(this.about, (index) => {
      if (!free(index)) return;
      const s = index * 7;
      const p = this.pose;
      const v = index * 3;
      vec3.set(velocity, this.velocity[v], this.velocity[v + 1], this.velocity[v + 2]);
      if (this.ballistic[index]) velocity[1] -= gravity * (this.time - this.born[index]);
      if (!lands(cluster, p.subarray(s, s + 3), velocity, within, still)) return;
      taken(index, velocity);
      this.join(cluster, index, p.subarray(s, s + 3), p.subarray(s + 3, s + 7), this.layer[index]);
      caught++;
    });
    return caught;
  }

  /**
   * Puts a prop into a cluster, where it is, `position` / `rotation` (world), held in the ball's
   * frame: it takes the outermost slot, on the shell of the volume its members fill with it, and
   * makes its way there (seat). `layer` is the height it would add to a heap.
   */
  join(
    cluster: PropCluster,
    index: number,
    position: ArrayLike<number>,
    rotation: ArrayLike<number>,
    layer: number,
  ): void {
    if (this.state[index] !== NONE) this.remove(index);
    this.layer[index] = layer;
    cluster.volume += this.volumeOf(layer);
    cluster.mass += this.mass[index];
    const inverse = quat.invert(quat.create(), cluster.rotation);
    const way = vec3.set(
      vec3.create(),
      position[0] - cluster.position[0],
      position[1] - cluster.position[1],
      position[2] - cluster.position[2],
    );
    vec3.transformQuat(way, way, inverse);
    const s = index * 7;
    this.local.set(way, s);
    const turn = quat.multiply(quat.create(), inverse, rotation as quat);
    this.local.set(turn, s + 3);
    this.become(index, CLUSTERED);
    this.owner[index] = cluster;
    cluster.members.push(index);
    this.assign(cluster, index, cluster.members.length - 1, cluster.members.length);
  }

  /**
   * Gives a cluster's member `index` slot `k`: its place in the ball's frame, filled from the
   * inside out — the shell of the volume the members up to it fill, in a direction spread evenly
   * over the sphere with those before it (an R2 sequence: every run of slots covers it evenly) —
   * which it then makes its way to.
   */
  private assign(cluster: PropCluster, index: number, k: number, n: number): void {
    this.rank[index] = k;
    const r = radiusOf(((k + 0.5) / n) * cluster.volume);
    const u = (0.5 + k * R2_U) % 1;
    const v = (0.5 + k * R2_V) % 1;
    const y = 1 - 2 * u;
    const across = Math.sqrt(Math.max(0, 1 - y * y));
    const turn = 2 * Math.PI * v;
    const t = index * 3;
    this.slot[t] = r * across * Math.cos(turn);
    this.slot[t + 1] = r * y;
    this.slot[t + 2] = r * across * Math.sin(turn);
    if (this.movingIn[index] !== cluster) {
      this.movingIn[index] = cluster;
      cluster.moving.push(index);
    }
  }

  /**
   * Fills the slots of a cluster's members `ranks` that left, as what is drawn to a centre closes
   * a hole in it: the nearest member further out drops into an empty slot, the nearest beyond
   * that into the one it left, and so on out to the surface, where the members beside the hole
   * slide in likewise until it lies among the last slots, which go: the ball is whole again and
   * as much smaller, no member having moved further than to a slot near its own. A hole no
   * member lies near is filled by the nearest of the outermost left. The members drop to as many
   * as stay.
   */
  private vacate(cluster: PropCluster, ranks: number[]): void {
    const members = cluster.members;
    const total = members.length;
    const n = total - ranks.length;
    if (n > 0) {
      const slot = this.slot;
      const gone = new Uint8Array(total);
      for (const k of ranks) gone[k] = 1;
      ranks.sort((a, b) => a - b);
      // How far apart neighbouring slots lie
      const spacing = Math.cbrt(cluster.volume / n);
      const near = (NEIGHBOUR * spacing) ** 2;
      // The holes no member lies near: rank, x, y, z of each
      const dents: number[] = [];
      for (let hole of ranks) {
        let t = members[hole] * 3;
        let x = slot[t];
        let y = slot[t + 1];
        let z = slot[t + 2];
        for (;;) {
          const r = Math.hypot(x, y, z);
          // Slots a shell at this radius holds: the next one out starts as many ranks on
          const shell = (4 * Math.PI * r * r) / (spacing * spacing);
          const beyond = (r + OUTWARD * spacing) ** 2;
          let next = -1;
          let nearest = near;
          // With none further out to drop in, the hole is at the surface: one beside it slides in
          let beside = -1;
          let nearestBeside = near;
          for (const d of ACROSS) {
            const k = hole + d;
            if (k >= total || d > 2 * shell + SHELL_LEAST) break;
            if (gone[k]) continue;
            const c = members[k] * 3;
            const cx = slot[c];
            const cy = slot[c + 1];
            const cz = slot[c + 2];
            const far = (cx - x) ** 2 + (cy - y) ** 2 + (cz - z) ** 2;
            if (cx * cx + cy * cy + cz * cz < beyond) {
              if (far < nearestBeside) {
                nearestBeside = far;
                beside = k;
              }
            } else if (far < nearest) {
              nearest = far;
              next = k;
            }
          }
          if (next < 0) next = beside;
          if (next < 0) break;
          const index = members[next];
          t = index * 3;
          x = slot[t];
          y = slot[t + 1];
          z = slot[t + 2];
          members[hole] = index;
          this.assign(cluster, index, hole, n);
          gone[hole] = 0;
          gone[next] = 1;
          hole = next;
        }
        if (hole < n) dents.push(hole, x, y, z);
      }
      const left: number[] = [];
      for (let k = n; k < total; k++) if (!gone[k]) left.push(k);
      // Each dent by the nearest of the outermost left, while there are few enough to look
      const paired = (dents.length / 4) * left.length <= PAIRING_MOST;
      for (let at = 0; at < dents.length; at += 4) {
        const hole = dents[at];
        let pick = left.length - 1;
        if (paired) {
          let nearest = Infinity;
          for (let i = 0; i < left.length; i++) {
            const c = members[left[i]] * 3;
            const far =
              (slot[c] - dents[at + 1]) ** 2 +
              (slot[c + 1] - dents[at + 2]) ** 2 +
              (slot[c + 2] - dents[at + 3]) ** 2;
            if (far < nearest) {
              nearest = far;
              pick = i;
            }
          }
        }
        const index = members[left[pick]];
        left[pick] = left[left.length - 1];
        left.pop();
        members[hole] = index;
        this.assign(cluster, index, hole, n);
      }
    }
    members.length = n;
  }

  /**
   * Moves a cluster's members on their way to their slots (`moving`) by `dt`, each as fast as it
   * would come to rest there from a standstill under `pull` (world units a second²): no faster
   * than it can stop, so it arrives without overshooting, nor faster than packed props give way
   * to one another (`flow`, world units a second: a gap in the ball closes at that, not as a
   * fall), and round the ball's centre at the depth it is at, not through the ball. Each moved is posed and told to
   * `moved(index)`, unless the whole cluster is posed after (`moved` undefined).
   */
  seat(
    cluster: PropCluster,
    dt: number,
    pull: number,
    flow: number,
    moved: ((index: number) => void) | undefined,
  ): void {
    const turn = quat.create();
    const at = vec3.create();
    let kept = 0;
    const moving = cluster.moving;
    for (const index of moving) {
      if (this.owner[index] !== cluster || this.movingIn[index] !== cluster) {
        if (this.movingIn[index] === cluster) this.movingIn[index] = undefined;
        continue;
      }
      const s = index * 7;
      const t = index * 3;
      const dx = this.slot[t] - this.local[s];
      const dy = this.slot[t + 1] - this.local[s + 1];
      const dz = this.slot[t + 2] - this.local[s + 2];
      const far = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const step = Math.min(Math.sqrt(2 * pull * far), flow) * dt;
      if (step >= far) {
        this.local[s] = this.slot[t];
        this.local[s + 1] = this.slot[t + 1];
        this.local[s + 2] = this.slot[t + 2];
        this.movingIn[index] = undefined;
      } else {
        const f = step / far;
        const lx = this.local[s];
        const ly = this.local[s + 1];
        const lz = this.local[s + 2];
        const sx = this.slot[t];
        const sy = this.slot[t + 1];
        const sz = this.slot[t + 2];
        const from = Math.sqrt(lx * lx + ly * ly + lz * lz);
        const to = Math.sqrt(sx * sx + sy * sy + sz * sz);
        const x = lx + dx * f;
        const y = ly + dy * f;
        const z = lz + dz * f;
        // Round the ball, not through it: at the radius that far between its own and its slot's
        const straight = Math.sqrt(x * x + y * y + z * z);
        const out = straight > 0 ? (from + (to - from) * f) / straight : 1;
        this.local[s] = x * out;
        this.local[s + 1] = y * out;
        this.local[s + 2] = z * out;
        moving[kept++] = index;
      }
      if (moved) {
        this.place(cluster, index, at, turn);
        moved(index);
      }
    }
    moving.length = kept;
  }

  /**
   * Poses a cluster's members where its ball now is (`cluster.position` / `rotation`): each in
   * `pose`, told to `moved(index)`.
   */
  carry(cluster: PropCluster, moved: (index: number) => void): void {
    const turn = quat.create();
    const at = vec3.create();
    for (const index of cluster.members) {
      this.place(cluster, index, at, turn);
      moved(index);
    }
    vec3.copy(cluster.posedAt, cluster.position);
    quat.copy(cluster.posedRotation, cluster.rotation);
  }

  // A member's world pose from its pose in the cluster's frame, into `pose`
  private place(cluster: PropCluster, index: number, at: vec3, turn: quat): void {
    const s = index * 7;
    const local = this.local;
    const pose = this.pose;
    const [qx, qy, qz, qw] = cluster.rotation;
    const x = local[s];
    const y = local[s + 1];
    const z = local[s + 2];
    // v + 2w(q × v) + 2 q × (q × v)
    const ux = qy * z - qz * y;
    const uy = qz * x - qx * z;
    const uz = qx * y - qy * x;
    at[0] = x + 2 * (qw * ux + qy * uz - qz * uy) + cluster.position[0];
    at[1] = y + 2 * (qw * uy + qz * ux - qx * uz) + cluster.position[1];
    at[2] = z + 2 * (qw * uz + qx * uy - qy * ux) + cluster.position[2];
    const lx = local[s + 3];
    const ly = local[s + 4];
    const lz = local[s + 5];
    const lw = local[s + 6];
    turn[0] = qx * lw + qw * lx + qy * lz - qz * ly;
    turn[1] = qy * lw + qw * ly + qz * lx - qx * lz;
    turn[2] = qz * lw + qw * lz + qx * ly - qy * lx;
    turn[3] = qw * lw - qx * lx - qy * ly - qz * lz;
    pose[s] = at[0];
    pose[s + 1] = at[1];
    pose[s + 2] = at[2];
    pose[s + 3] = turn[0];
    pose[s + 4] = turn[1];
    pose[s + 5] = turn[2];
    pose[s + 6] = turn[3];
  }

  /**
   * Visits a cluster's members in the order `strip` goes through them, each with where it is in
   * the world and its place `k` in that order.
   */
  visit(cluster: PropCluster, each: (position: Vec3, index: number, k: number) => void): void {
    const turn = quat.create();
    const at = vec3.create();
    const position: Vec3 = [0, 0, 0];
    const members = cluster.members;
    for (let k = 0; k < members.length; k++) {
      this.place(cluster, members[k], at, turn);
      position[0] = at[0];
      position[1] = at[1];
      position[2] = at[2];
      each(position, members[k], k);
    }
  }

  /**
   * Strips a cluster of the members `leaves(position, depth, k)` picks (`depth` how far in from
   * the ball's surface it sits, `k` its place among the members as `visit` goes through them),
   * each leaving with the velocity `velocityOf` gives at its position
   * plus the ball's own, as a lift's props do (`flight`); the outermost of the rest move into the
   * slots they left (vacate).
   * How many left.
   */
  strip(
    cluster: PropCluster,
    leaves: (position: Vec3, depth: number, k: number) => boolean,
    velocityOf: (
      out: Float32Array,
      offset: number,
      position: Vec3,
      index: number,
      k: number,
    ) => void,
    flight: LiftFlight,
    unit: number,
  ): number {
    const radius = cluster.radius;
    let individual = flight.individual;
    const turn = quat.create();
    const at = vec3.create();
    const position: Vec3 = [0, 0, 0];
    const gone: number[] = [];
    const members = cluster.members;
    for (let k = 0; k < members.length; k++) {
      const index = members[k];
      const s = index * 7;
      const depth = radius - Math.hypot(this.local[s], this.local[s + 1], this.local[s + 2]);
      this.place(cluster, index, at, turn);
      position[0] = at[0];
      position[1] = at[1];
      position[2] = at[2];
      if (!leaves(position, depth, k)) continue;
      gone.push(k);
      const v = index * 3;
      velocityOf(this.velocity, v, position, index, k);
      this.become(index, NONE);
      this.owner[index] = undefined;
      cluster.volume -= this.volumeOf(this.layer[index]);
      cluster.mass = Math.max(0, cluster.mass - this.mass[index]);
      for (let axis = 0; axis < 3; axis++) this.velocity[v + axis] += cluster.velocity[axis];
      if (individual-- > 0) {
        this.become(index, QUEUED);
        this.queue.push(index);
      } else {
        this.fly(index, cluster.floor, flight.ballistic ?? false, unit);
      }
    }
    if (gone.length > 0) this.vacate(cluster, gone);
    return gone.length;
  }

  /**
   * Takes into a cluster the heaps' props its ball has rolled over: in each column under it, from
   * the top down while they lie inside the ball. How many it took.
   */
  take(cluster: PropCluster): number {
    const radius = cluster.radius;
    const c = cluster.position;
    let taken = 0;
    const at: Vec3 = [0, 0, 0];
    this.about.clear().sphere(c[0], c[1], c[2], radius + this.cellSize);
    const { items, count } = this.index.selectCells(this.lying, this.about);
    for (let n = 0; n < count; n++) {
      for (let index = this.heaps.first(items[n]); index >= 0;) {
        const s = index * 7;
        at[0] = this.pose[s];
        at[1] = this.pose[s + 1];
        at[2] = this.pose[s + 2];
        if (vec3.distance(at, c) > cluster.radius + this.layer[index] / 2) break;
        this.join(cluster, index, at, this.pose.subarray(s + 3, s + 7), this.layer[index]);
        taken++;
        index = this.heaps.first(items[n]);
      }
    }
    return taken;
  }

  /** Moves every member of `from` into `into`, where each is now; `from` is done. */
  merge(into: PropCluster, from: PropCluster): void {
    const turn = quat.create();
    const at = vec3.create();
    const c = into.position;
    const far = (index: number) => {
      this.place(from, index, at, turn);
      return vec3.distance(at, c);
    };
    // Nearest first, so the ball it goes into grows outward from its centre
    const members = from.members.map((index) => [index, far(index)] as const);
    members.sort((a, b) => a[1] - b[1]);
    for (const [index] of members) {
      this.place(from, index, at, turn);
      this.become(index, NONE);
      this.owner[index] = undefined;
      this.join(into, index, at, turn, this.layer[index]);
    }
    from.members.length = 0;
    from.volume = 0;
    from.mass = 0;
    this.dissolve(from);
  }

  /**
   * Lets a cluster fall apart where it lies: its members go into the heaps under it at once, the
   * lowest first so each lies on what went before, which then hold the same volume in a cone at
   * the angle of repose. Each is drawn on its way there from its place in the ball: falling
   * under `gravity` to its height, and moving across at `flow` (world units a second², a second)
   * as far as the heap's slope took it. Infinite ones put it there at once.
   */
  collapse(cluster: PropCluster, flow: number, gravity: number): void {
    const turn = quat.create();
    const at = vec3.create();
    const lean = quat.create();
    const normal = vec3.create();
    const axis = vec3.create();
    const members = [...cluster.members];
    for (const index of members) this.place(cluster, index, at, turn);
    members.sort((a, b) => this.pose[a * 7 + 1] - this.pose[b * 7 + 1]);
    for (const index of members) {
      const s = index * 7;
      this.start.set(this.pose.subarray(s, s + 7), s);
      this.owner[index] = undefined;
      this.become(index, NONE);
      // Laid down flat but for a lean, on the ground under it or the heap there
      const q = this.pose.subarray(s + 3, s + 7) as unknown as quat;
      vec3.transformQuat(normal, UP, q);
      quat.rotationTo(lean, normal, normal[1] >= 0 ? UP : DOWN);
      quat.multiply(turn, lean, q);
      vec3.set(axis, this.random() - 0.5, 0, this.random() - 0.5);
      quat.setAxisAngle(lean, vec3.normalize(axis, axis), LANDING_TILT * this.random());
      quat.multiply(turn, lean, turn);
      const layer = this.layer[index];
      this.add(index, [this.pose[s], cluster.floor + layer / 2, this.pose[s + 2]], turn, layer);
      // `add` posed it in its place: that is where it settles to, from where it was
      this.rest.set(this.pose.subarray(s, s + 7), s);
      this.pose.set(this.start.subarray(s, s + 7), s);
      const drop = Math.max(0, this.start[s + 1] - this.rest[s + 1]);
      const across = Math.hypot(this.rest[s] - this.start[s], this.rest[s + 2] - this.start[s + 2]);
      this.settle[index] = Math.sqrt((2 * drop) / gravity) + across / flow || 0;
      this.born[index] = this.time;
      this.settlingList.push(index);
    }
    cluster.members.length = 0;
    cluster.volume = 0;
    cluster.mass = 0;
    this.dissolve(cluster);
  }

  // Moves the settling props on to the pile's time: down as a fall goes (the square of the share
  // of its time gone), across easing in and out, turning to how it lies; one there is done. A prop
  // that left its heap meanwhile (lifted, taken into a cluster) is no longer settling
  private settleOn(moved: (index: number) => void): void {
    const turn = quat.create();
    let kept = 0;
    for (const index of this.settlingList) {
      if (this.state[index] !== PILED || this.settle[index] < 0) continue;
      const s = index * 7;
      const share =
        this.settle[index] > 0 ? (this.time - this.born[index]) / this.settle[index] : 1;
      if (share >= 1) {
        this.pose.set(this.rest.subarray(s, s + 7), s);
        this.settle[index] = -1;
        moved(index);
        continue;
      }
      const across = share * share * (3 - 2 * share);
      const down = share * share;
      this.pose[s] = this.start[s] + (this.rest[s] - this.start[s]) * across;
      this.pose[s + 1] = this.start[s + 1] + (this.rest[s + 1] - this.start[s + 1]) * down;
      this.pose[s + 2] = this.start[s + 2] + (this.rest[s + 2] - this.start[s + 2]) * across;
      quat.slerp(
        turn,
        this.start.subarray(s + 3, s + 7) as unknown as quat,
        this.rest.subarray(s + 3, s + 7) as unknown as quat,
        across,
      );
      this.pose.set(turn, s + 3);
      moved(index);
      this.settlingList[kept++] = index;
    }
    this.settlingList.length = kept;
  }

  /** Ends a cluster: its members (if any are left) drop where they are. */
  dissolve(cluster: PropCluster): void {
    if (!cluster.alive) return;
    if (cluster.members.length > 0) {
      this.collapse(cluster, Infinity, Infinity);
      return;
    }
    cluster.alive = false;
    this.clusters.splice(this.clusters.indexOf(cluster), 1);
  }

  /**
   * Hands out up to `budget` props leaving the heaps, oldest first: `leave(index, velocity, offset)`
   * puts each back in the world.
   */
  release(
    budget: number,
    leave: (index: number, velocity: Float32Array, offset: number) => void,
  ): void {
    while (budget > 0 && this.head < this.queue.length) {
      const index = this.queue[this.head++];
      if (this.state[index] !== QUEUED) continue;
      this.become(index, NONE);
      leave(index, this.velocity, index * 3);
      budget--;
    }
    if (this.head === this.queue.length) {
      this.queue = [];
      this.head = 0;
    }
  }

  /**
   * Moves the flying props on to the pile's time plus `deltaTime`: a ballistic one along its
   * throw under `gravity` (world units a second², down), the others through the air (`flight`).
   * One that comes down onto the ground it left or onto a heap lands there, laid down flat but
   * for a lean, and is piled. `moved(index)` is told of each, its pose in `pose`. One that
   * `seen` says nobody can see is not turned: its tumble is a function of how long it has flown,
   * so the turn it has when it is seen again, or lands, is the one it would have had.
   */
  advance(
    deltaTime: number,
    gravity: number,
    flight: Flight,
    moved: (index: number) => void,
    seen: (x: number, y: number, z: number) => boolean = () => true,
    tumble: Tumble = tumbleBySlot,
  ): void {
    this.time += deltaTime;
    this.settleOn(moved);
    // The props still flying, in the order they took off, and of them those the air moves, packed
    let flying = 0;
    for (const index of this.flying) {
      if (this.state[index] !== FLYING) {
        this.listed[index] = 0;
        continue;
      }
      this.flying[flying++] = index;
    }
    this.flying.length = flying;
    if (this.tookOff) {
      this.flying.sort(byIndex);
      this.tookOff = false;
    }
    const batch = this.batchOf(flying);
    const slots = this.slotOf;
    const turned = this.tumble;
    let drifting = 0;
    for (let i = 0; i < flying; i++) {
      const index = this.flying[i];
      turned.age[i] = this.time - this.born[index];
      turned.rate[i] = this.spin[index * 4 + 3];
      if (this.ballistic[index]) continue;
      const s = index * 7;
      const v = index * 3;
      const b = drifting * 3;
      batch.index[drifting] = index;
      batch.position[b] = this.pose[s];
      batch.position[b + 1] = this.pose[s + 1];
      batch.position[b + 2] = this.pose[s + 2];
      batch.velocity[b] = this.velocity[v];
      batch.velocity[b + 1] = this.velocity[v + 1];
      batch.velocity[b + 2] = this.velocity[v + 2];
      slots[i] = drifting++;
    }
    batch.count = drifting;
    if (drifting > 0) flight(batch, deltaTime);
    turned.count = flying;
    tumble(turned, SPIN_DECAY);
    for (let b = 0; b < drifting; b++) {
      const v = batch.index[b] * 3;
      this.velocity[v] = batch.velocity[b * 3];
      this.velocity[v + 1] = batch.velocity[b * 3 + 1];
      this.velocity[v + 2] = batch.velocity[b * 3 + 2];
    }
    // Each where it has come to, turned by its tumble; landing changes the heaps the next lands on
    const q = quat.create();
    const lean = quat.create();
    const normal = vec3.create();
    const axis = vec3.create();
    const position: Vec3 = [0, 0, 0];
    let kept = 0;
    for (let i = 0; i < flying; i++) {
      const index = this.flying[i];
      const t = this.time - this.born[index];
      const s = index * 7;
      const v = index * 3;
      let vy: number;
      if (this.ballistic[index]) {
        for (let k = 0; k < 3; k++) {
          position[k] = this.start[s + k] + this.velocity[v + k] * t;
        }
        position[1] -= 0.5 * gravity * t * t;
        vy = this.velocity[v + 1] - gravity * t;
      } else {
        const b = slots[i] * 3;
        position[0] = batch.position[b];
        position[1] = batch.position[b + 1];
        position[2] = batch.position[b + 2];
        vy = this.velocity[v + 1];
      }
      // Only one coming down lands, on the ground it left or on the heap under it
      const ground =
        vy < 0
          ? Math.max(
              this.floor[index],
              position[1] > this.crest + this.layer[index]
                ? -Infinity
                : (this.topAt(position[0], position[2]) ?? -Infinity),
            ) +
            this.layer[index] / 2
          : -Infinity;
      const lands = position[1] <= ground;
      const turns = lands || seen(position[0], position[1], position[2]);
      if (turns) {
        // A turn by θ about an axis a, from q: cos(θ/2)·q + sin(θ/2)·(a·q)
        const r = index * 4;
        const c = turned.cos[i];
        const n = turned.sin[i];
        q[0] = c * this.start[s + 3] + n * this.turn[r];
        q[1] = c * this.start[s + 4] + n * this.turn[r + 1];
        q[2] = c * this.start[s + 5] + n * this.turn[r + 2];
        q[3] = c * this.start[s + 6] + n * this.turn[r + 3];
      }
      if (lands) {
        position[1] = ground;
        vec3.transformQuat(normal, UP, q);
        quat.rotationTo(lean, normal, normal[1] >= 0 ? UP : DOWN);
        quat.multiply(q, lean, q);
        vec3.set(axis, this.random() - 0.5, 0, this.random() - 0.5);
        quat.setAxisAngle(lean, vec3.normalize(axis, axis), LANDING_TILT * this.random());
        quat.multiply(q, lean, q);
        this.become(index, NONE);
        this.listed[index] = 0;
        this.add(index, position, q, this.layer[index]);
        moved(index);
        continue;
      }
      this.pose[s] = position[0];
      this.pose[s + 1] = position[1];
      this.pose[s + 2] = position[2];
      if (turns) {
        this.pose[s + 3] = q[0];
        this.pose[s + 4] = q[1];
        this.pose[s + 5] = q[2];
        this.pose[s + 6] = q[3];
      }
      this.flights.put(index, position[0], position[1], position[2]);
      moved(index);
      this.flying[kept++] = index;
    }
    this.flying.length = kept;
    this.heaps.trim();
    this.flights.trim();
  }

  // The flight batch and the slot of each flying prop in it, with room for `count` props
  private batchOf(count: number): FlightBatch {
    if (this.batch.index.length < count) {
      const room = Math.max(count, 2 * this.batch.index.length);
      this.batch = {
        count: 0,
        index: new Int32Array(room),
        position: new Float64Array(room * 3),
        velocity: new Float32Array(room * 3),
      };
      this.slotOf = new Int32Array(room);
      this.tumble = {
        count: 0,
        age: new Float32Array(room),
        rate: new Float32Array(room),
        cos: new Float32Array(room),
        sin: new Float32Array(room),
      };
    }
    return this.batch;
  }

  private fly(index: number, ground: number, ballistic: boolean, unit: number): void {
    this.launch(index, ground, ballistic, unit);
    const s = index * 7;
    this.flights.put(index, this.pose[s], this.pose[s + 1], this.pose[s + 2]);
    if (this.listed[index]) return;
    this.listed[index] = 1;
    this.flying.push(index);
    this.tookOff = true;
  }

  // Sets prop `index` flying from where it is now, at its velocity
  private launch(index: number, ground: number, ballistic: boolean, unit: number): void {
    const s = index * 7;
    this.start.set(this.pose.subarray(s, s + 7), s);
    this.born[index] = this.time;
    this.floor[index] = ground;
    this.ballistic[index] = ballistic ? 1 : 0;
    const v = index * 3;
    const vx = this.velocity[v];
    const vy = this.velocity[v + 1];
    const vz = this.velocity[v + 2];
    const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
    let ax = this.random() - 0.5;
    let ay = this.random() - 0.5;
    let az = this.random() - 0.5;
    const length = Math.sqrt(ax * ax + ay * ay + az * az);
    if (length > 0) {
      ax /= length;
      ay /= length;
      az /= length;
    }
    const r = index * 4;
    this.spin[r] = ax;
    this.spin[r + 1] = ay;
    this.spin[r + 2] = az;
    this.spin[r + 3] = (TUMBLE * speed) / unit;
    // The axis as a quaternion times the pose's: what the tumble turns the pose toward
    const p = this.pose;
    const bx = p[s + 3];
    const by = p[s + 4];
    const bz = p[s + 5];
    const bw = p[s + 6];
    this.turn[r] = ax * bw + ay * bz - az * by;
    this.turn[r + 1] = ay * bw + az * bx - ax * bz;
    this.turn[r + 2] = az * bw + ax * by - ay * bx;
    this.turn[r + 3] = -ax * bx - ay * by - az * bz;
    this.become(index, FLYING);
  }

  private random(): number {
    return uniformFloat64(this.generator);
  }
}

/**
 * Whether a prop at `position` moving at `velocity` (world units) comes to rest on a cluster's
 * ball, `within` of its center being touching it: one moving into the ball, which a packed ball
 * stops dead, or one lying against it slower than `still`. One moving out of it flies free.
 */
export function lands(
  cluster: PropCluster,
  position: ArrayLike<number>,
  velocity: ArrayLike<number>,
  within: number,
  still: number,
): boolean {
  const c = cluster.position;
  const way: Vec3 = [position[0] - c[0], position[1] - c[1], position[2] - c[2]];
  const out = Math.hypot(way[0], way[1], way[2]);
  if (out > within) return false;
  const relative: Vec3 = [
    velocity[0] - cluster.velocity[0],
    velocity[1] - cluster.velocity[1],
    velocity[2] - cluster.velocity[2],
  ];
  if (out < 1e-9) return true;
  const leaving = (relative[0] * way[0] + relative[1] * way[1] + relative[2] * way[2]) / out;
  return leaving <= 0 || Math.hypot(relative[0], relative[1], relative[2]) < still;
}
