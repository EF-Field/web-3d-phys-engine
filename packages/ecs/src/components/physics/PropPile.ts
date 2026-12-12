import { quat, vec3 } from 'gl-matrix';
import { uniformFloat64 } from 'pure-rand/distribution/uniformFloat64';
import { mersenne } from 'pure-rand/generator/mersenne';
import type { Vec3 } from '../../types/types';
import { PropCluster, radiusOf } from './PropCluster';

const NONE = 0;
const PILED = 1;
const QUEUED = 2;
const FLYING = 3;
const CLUSTERED = 4;

// Seconds: how fast a flying prop's tumble dies down
const SPIN_DECAY = 0.8;
// Radians a second of tumble a flying prop takes per world unit a second it leaves with,
// over the field's unit (a fast leaf tumbles)
const TUMBLE = 4;
// Radians: the most a prop landing from flight leans
const LANDING_TILT = 0.3;
// How steep a heap stands: the most a cell's top may rise over a neighbour's, in cell widths
// (about 35°, a loose heap's angle of repose); a prop that would stand higher slides down
const REPOSE = 0.7;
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
 * (`release`), for the detail of a few; the rest fly together on what the lift gave them, drawn
 * but not simulated, and land in the heaps where they come down (`advance`). `ballistic` props
 * keep their velocity against no drag (a pull's throw, aimed for where it lands); the others
 * fly in the air (`Flight`).
 */
export interface LiftFlight {
  individual: number;
  ballistic?: boolean;
  // Every lifted prop flies ballistic, arriving after `arrive` seconds (or as many as it gives
  // for where the prop leaves from), and joins `into` there
  into?: PropCluster;
  arrive?: number | ((position: Vec3) => number);
}

/**
 * Moves flying prop `index`, at `position` with `velocity` (world units, a second), on by `dt`
 * seconds through the air, in place: the air's law, which the pile does not know.
 */
export type Flight = (index: number, position: Vec3, velocity: vec3, dt: number) => void;

// Seconds a prop lifted from `position` takes to reach the cluster it is bound for
function arrival(flight: LiftFlight, position: Vec3): number {
  const arrive = flight.arrive ?? 0;
  return typeof arrive === 'number' ? arrive : arrive(position);
}

// Cell coordinates are offset into 16 bits each, so a key is one exact number
const CELL_OFFSET = 32768;

interface Cell {
  // Center, world units
  x: number;
  z: number;
  // The cell's props by their crown (center height plus half a layer), lowest first
  stack: number[];
}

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
  private readonly born: Float32Array;
  private readonly floor: Float32Array;
  private readonly ballistic: Uint8Array;
  private flying: number[] = [];
  // Props settling into a heap they are already counted in: each moves from where it was (`start`,
  // since `born`) to its place there (`rest`) over `settle` seconds (-1: not settling), drawn on
  // its way (`pose`)
  private readonly rest: Float32Array;
  private readonly settle: Float32Array;
  private settlingList: number[] = [];
  // Flying props bound for a cluster, and the pile time each arrives
  private readonly bound: (PropCluster | undefined)[];
  private readonly arrive: Float32Array;
  // Clustered props: the cluster, and the pose in its frame
  private readonly owner: (PropCluster | undefined)[];
  private readonly local: Float32Array;
  /** The clusters there are. */
  readonly clusters: PropCluster[] = [];
  private time = 0;
  private readonly generator = mersenne(0x1eaf);
  // Per prop: how much it adds to its heap's height
  private readonly layer: Float32Array;
  private readonly crown: Float32Array;
  private readonly state: Uint8Array;
  private readonly cellOf: Float64Array;
  private readonly cells = new Map<number, Cell>();
  // Props leaving the heaps, oldest first, with the velocity each leaves with
  private queue: number[] = [];
  private head = 0;
  private readonly velocity: Float32Array;

  constructor(count: number, cellSize: number) {
    this.cellSize = cellSize;
    this.pose = new Float32Array(count * 7);
    this.layer = new Float32Array(count);
    this.crown = new Float32Array(count);
    this.state = new Uint8Array(count);
    this.cellOf = new Float64Array(count);
    this.velocity = new Float32Array(count * 3);
    this.start = new Float32Array(count * 7);
    this.spin = new Float32Array(count * 4);
    this.born = new Float32Array(count);
    this.floor = new Float32Array(count);
    this.ballistic = new Uint8Array(count);
    this.rest = new Float32Array(count * 7);
    this.settle = new Float32Array(count).fill(-1);
    this.bound = new Array(count).fill(undefined);
    this.arrive = new Float32Array(count);
    this.owner = new Array(count).fill(undefined);
    this.local = new Float32Array(count * 7);
  }

  /** The pile's clock, seconds. */
  get now(): number {
    return this.time;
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

  /** Props lying in the heaps, or flying, within `radius` (horizontal) of `center`. */
  countIn(center: Vec3, radius: number): number {
    let n = 0;
    this.cellsIn(center, radius, (cell) => {
      n += cell.stack.length;
    });
    this.flyingIn(center, radius, () => n++);
    return n;
  }

  // The flying props within `radius` (horizontal) of `center`
  private flyingIn(center: Vec3, radius: number, visit: (index: number) => void): void {
    for (const index of this.flying) {
      if (this.state[index] !== FLYING) continue;
      const s = index * 7;
      if (Math.hypot(this.pose[s] - center[0], this.pose[s + 2] - center[2]) <= radius)
        visit(index);
    }
  }

  /** Props lying in the heaps. */
  get size(): number {
    let n = 0;
    for (const cell of this.cells.values()) n += cell.stack.length;
    return n;
  }

  /** Props flying out of the heaps without bodies. */
  get airborne(): number {
    return this.flying.length;
  }

  /** Props on their way to their place in a heap (a cluster falling apart). */
  get settling(): number {
    return this.settlingList.filter(
      (index) => this.state[index] === PILED && this.settle[index] >= 0,
    ).length;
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
    const cell = this.cells.get(this.keyOf(x, z));
    return cell ? this.crown[cell.stack[cell.stack.length - 1]] : undefined;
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
    const key = this.keyOf(position[0], position[2]);
    let cell = this.cells.get(key);
    if (!cell) {
      const ix = Math.floor(position[0] / this.cellSize);
      const iz = Math.floor(position[2] / this.cellSize);
      cell = { x: (ix + 0.5) * this.cellSize, z: (iz + 0.5) * this.cellSize, stack: [] };
      this.cells.set(key, cell);
    }
    const stack = cell.stack;
    let at = stack.length;
    while (at > 0 && this.crown[stack[at - 1]] > this.crown[index]) at--;
    stack.splice(at, 0, index);
    this.state[index] = PILED;
    this.cellOf[index] = key;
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
      const cell = this.cells.get(this.key(ix, iz));
      if (cell) {
        ground = this.baseOf(cell);
        bottom = Math.max(bottom, this.crown[cell.stack[cell.stack.length - 1]]);
      }
      let steepest = 1;
      let to = -1;
      let surface = 0;
      for (let k = 0; k < AROUND.length; k++) {
        const [dx, dz] = AROUND[k];
        const next = this.cells.get(this.key(ix + dx, iz + dz));
        const top = next ? this.crown[next.stack[next.stack.length - 1]] : ground;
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
  private baseOf(cell: Cell): number {
    const bottom = cell.stack[0];
    return this.crown[bottom] - this.layer[bottom];
  }

  /** Forgets a prop the field puts elsewhere: out of its heap, or no longer leaving it or flying. */
  remove(index: number): void {
    if (this.state[index] === CLUSTERED) {
      const cluster = this.owner[index]!;
      cluster.members.splice(cluster.members.indexOf(index), 1);
      cluster.volume = Math.max(0, cluster.volume - this.volumeOf(this.layer[index]));
      cluster.dirty = true;
      this.owner[index] = undefined;
    }
    this.bound[index] = undefined;
    if (this.state[index] === PILED) {
      const key = this.cellOf[index];
      const cell = this.cells.get(key)!;
      cell.stack.splice(cell.stack.indexOf(index), 1);
      if (cell.stack.length === 0) this.cells.delete(key);
    }
    // A queued or flying prop's entry stays and is skipped
    this.state[index] = NONE;
  }

  /**
   * A strike on the heaps within `radius` (horizontal) of `center`: each cell's `layers(top, below)`
   * top props leave it (Infinity: all of them), each with the velocity `velocityOf` gives at its
   * position. `top` is the cell's center at its height, `below(k)` the position of its k-th prop
   * from the top (undefined past the bottom), `propAt(k)` which prop that is; `layers` returns 0
   * for a cell the strike leaves be.
   * How the lifted props leave: `flight`.
   */
  lift(
    center: Vec3,
    radius: number,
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
    const reach = radius + this.cellSize;
    let stack: number[] = [];
    const below = (k: number): Vec3 | undefined => {
      if (k >= stack.length) return undefined;
      const index = stack[stack.length - 1 - k];
      at[0] = this.pose[index * 7];
      at[1] = this.pose[index * 7 + 1];
      at[2] = this.pose[index * 7 + 2];
      return at;
    };
    const propAt = (k: number) => stack[stack.length - 1 - k];
    const visit = (cell: Cell, key: number) => {
      stack = cell.stack;
      top[0] = cell.x;
      top[1] = this.crown[stack[stack.length - 1]];
      top[2] = cell.z;
      let count = Math.min(stack.length, layers(top, below, propAt));
      if (count <= 0) return;
      // Where the column stands: the ground its props come down to unless a heap is in the way
      const ground = this.baseOf(cell);
      while (count-- > 0) {
        const index = cell.stack.pop()!;
        at[0] = this.pose[index * 7];
        at[1] = this.pose[index * 7 + 1];
        at[2] = this.pose[index * 7 + 2];
        velocityOf(this.velocity, index * 3, at, index);
        if (flight.into) {
          this.fly(index, ground, true, unit);
          this.bound[index] = flight.into;
          this.arrive[index] = this.time + arrival(flight, at);
        } else if (individual-- > 0) {
          this.state[index] = QUEUED;
          this.queue.push(index);
        } else {
          this.fly(index, ground, flight.ballistic ?? false, unit);
        }
      }
      if (cell.stack.length === 0) this.cells.delete(key);
    };
    this.cellsIn(center, reach, visit);
    // A gather catches what is still in the air too (a cluster an earlier pull let fall), thrown
    // on from where it is
    const into = flight.into;
    if (!into) return;
    this.flyingIn(center, radius, (index) => {
      if (this.bound[index] === into) return;
      const s = index * 7;
      at[0] = this.pose[s];
      at[1] = this.pose[s + 1];
      at[2] = this.pose[s + 2];
      velocityOf(this.velocity, index * 3, at, index);
      this.start.set(this.pose.subarray(s, s + 7), s);
      this.born[index] = this.time;
      this.ballistic[index] = 1;
      this.bound[index] = into;
      this.arrive[index] = this.time + arrival(flight, at);
    });
  }

  /**
   * The flying props within `radius` (horizontal) of `center` and between heights `low` and
   * `high` gain the velocity `kick` adds (world units a second, into `out` at `offset`, for the
   * prop `index` at `position`): each flies on from where it is, no longer aimed into a cluster,
   * through the air or, `ballistic`, clear of it. `gravity` (world units a second², down) gives
   * a ballistic prop's velocity now.
   */
  kickFlying(
    center: Vec3,
    radius: number,
    low: number,
    high: number,
    kick: (out: Float32Array, offset: number, position: Vec3, index: number) => void,
    ballistic: boolean,
    gravity: number,
  ): void {
    const position: Vec3 = [0, 0, 0];
    const added = new Float32Array(3);
    this.steerFlying(center, radius, low, high, gravity, (v, index) => {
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

  /**
   * The flying props in the same place as kickFlying's are held for `dt` seconds: they gain the
   * acceleration `acceleration` gives where each is (world units a second², into `out` at
   * `offset`) and their motion dies away at `rate` per second.
   */
  holdFlying(
    center: Vec3,
    radius: number,
    low: number,
    high: number,
    acceleration: (out: Float32Array, offset: number, position: Vec3) => void,
    rate: number,
    dt: number,
    gravity: number,
  ): void {
    const kept = Math.exp(-rate * dt);
    const position: Vec3 = [0, 0, 0];
    const gained = new Float32Array(3);
    this.steerFlying(center, radius, low, high, gravity, (v, index) => {
      const s = index * 7;
      position[0] = this.pose[s];
      position[1] = this.pose[s + 1];
      position[2] = this.pose[s + 2];
      acceleration(gained, 0, position);
      for (let k = 0; k < 3; k++) {
        this.velocity[v + k] = (this.velocity[v + k] + gained[k] * dt) * kept;
      }
    });
  }

  // The flying props in a place, each turned from a ballistic or bound flight into a free one
  // before `steer` changes its velocity (at `v` in `velocity`)
  private steerFlying(
    center: Vec3,
    radius: number,
    low: number,
    high: number,
    gravity: number,
    steer: (v: number, index: number) => void,
  ): void {
    this.flyingIn(center, radius, (index) => {
      const s = index * 7;
      const y = this.pose[s + 1];
      if (y < low || y > high) return;
      const v = index * 3;
      if (this.ballistic[index]) {
        this.velocity[v + 1] -= gravity * (this.time - this.born[index]);
        this.ballistic[index] = 0;
      }
      this.bound[index] = undefined;
      steer(v, index);
    });
  }

  // The cells whose centers lie within `reach` (horizontal) of `center`: a small reach looks at
  // the cells it covers, a wide one at every cell there is. `visit` may empty and delete its cell
  private cellsIn(center: Vec3, reach: number, visit: (cell: Cell, key: number) => void): void {
    const span = Math.ceil(reach / this.cellSize);
    if ((2 * span + 1) ** 2 < this.cells.size) {
      const cx = Math.floor(center[0] / this.cellSize);
      const cz = Math.floor(center[2] / this.cellSize);
      for (let ix = cx - span; ix <= cx + span; ix++) {
        for (let iz = cz - span; iz <= cz + span; iz++) {
          const key = this.key(ix, iz);
          const cell = this.cells.get(key);
          if (cell && Math.hypot(cell.x - center[0], cell.z - center[2]) <= reach) visit(cell, key);
        }
      }
      return;
    }
    for (const [key, cell] of this.cells) {
      if (Math.hypot(cell.x - center[0], cell.z - center[2]) <= reach) visit(cell, key);
    }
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
   * Takes into a cluster the flying props within `reach` of its ball, where each is, but for
   * those thrown at a cluster. How many it took.
   */
  catchFlying(cluster: PropCluster, reach: number): number {
    const c = cluster.position;
    const within = cluster.radius + reach;
    let caught = 0;
    this.flyingIn(c as unknown as Vec3, within, (index) => {
      if (this.bound[index]) return;
      const s = index * 7;
      const p = this.pose;
      if (Math.hypot(p[s] - c[0], p[s + 1] - c[1], p[s + 2] - c[2]) > within) return;
      this.join(cluster, index, p.subarray(s, s + 3), p.subarray(s + 3, s + 7), this.layer[index]);
      caught++;
    });
    return caught;
  }

  /**
   * Puts a prop into a cluster where it is, `position` / `rotation` (world), held there in the
   * ball's frame: what fills the ball is where its props arrive, so those thrown at it are aimed
   * through its volume. `layer` is the height it would add to a heap.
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
    this.state[index] = CLUSTERED;
    this.owner[index] = cluster;
    cluster.members.push(index);
    cluster.dirty = true;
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
    cluster.dirty = false;
  }

  // A member's world pose from its pose in the cluster's frame, into `pose`
  private place(cluster: PropCluster, index: number, at: vec3, turn: quat): void {
    const s = index * 7;
    vec3.transformQuat(at, this.local.subarray(s, s + 3) as vec3, cluster.rotation);
    vec3.add(at, at, cluster.position);
    quat.multiply(turn, cluster.rotation, this.local.subarray(s + 3, s + 7) as quat);
    this.pose.set(at, s);
    this.pose.set(turn, s + 3);
  }

  /**
   * Strips a cluster of the members `leaves(position, depth)` picks (`depth` how far in from the
   * ball's surface it sits), each leaving with the velocity `velocityOf` gives at its position
   * plus the ball's own (unless aimed into a cluster), as a lift's props do (`flight`); the rest are packed back into a ball.
   * How many left.
   */
  strip(
    cluster: PropCluster,
    leaves: (position: Vec3, depth: number) => boolean,
    velocityOf: (out: Float32Array, offset: number, position: Vec3, index: number) => void,
    flight: LiftFlight,
    unit: number,
  ): number {
    const radius = cluster.radius;
    let individual = flight.individual;
    const turn = quat.create();
    const at = vec3.create();
    const position: Vec3 = [0, 0, 0];
    let kept = 0;
    const members = cluster.members;
    for (let k = 0; k < members.length; k++) {
      const index = members[k];
      const s = index * 7;
      const depth = radius - Math.hypot(this.local[s], this.local[s + 1], this.local[s + 2]);
      this.place(cluster, index, at, turn);
      position[0] = at[0];
      position[1] = at[1];
      position[2] = at[2];
      if (!leaves(position, depth)) {
        members[kept++] = index;
        continue;
      }
      const v = index * 3;
      velocityOf(this.velocity, v, position, index);
      this.state[index] = NONE;
      this.owner[index] = undefined;
      cluster.volume -= this.volumeOf(this.layer[index]);
      if (flight.into) {
        // Aimed: the velocity given is the whole of it
        this.fly(index, cluster.floor, true, unit);
        this.bound[index] = flight.into;
        this.arrive[index] = this.time + arrival(flight, position);
        continue;
      }
      for (let axis = 0; axis < 3; axis++) this.velocity[v + axis] += cluster.velocity[axis];
      if (individual-- > 0) {
        this.state[index] = QUEUED;
        this.queue.push(index);
      } else {
        this.fly(index, cluster.floor, flight.ballistic ?? false, unit);
      }
    }
    const left = members.length - kept;
    members.length = kept;
    if (left > 0) this.pack(cluster);
    return left;
  }

  // Lays a cluster's members back into shells by how deep each sat, each on the shell its share
  // of the volume puts it on, so a ball that lost members anywhere is whole again
  private pack(cluster: PropCluster): void {
    const members = cluster.members;
    const depth = new Map<number, number>();
    for (const index of members) {
      const s = index * 7;
      depth.set(index, Math.hypot(this.local[s], this.local[s + 1], this.local[s + 2]));
    }
    members.sort((a, b) => depth.get(a)! - depth.get(b)!);
    let volume = 0;
    for (const index of members) {
      volume += this.volumeOf(this.layer[index]);
      const r = depth.get(index)!;
      const s = index * 7;
      const to = radiusOf(volume) / (r > 1e-9 ? r : 1);
      for (let axis = 0; axis < 3; axis++) this.local[s + axis] *= to;
    }
    cluster.volume = Math.max(0, volume);
    cluster.dirty = true;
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
    this.cellsIn(c as unknown as Vec3, radius + this.cellSize, (cell, key) => {
      const stack = cell.stack;
      while (stack.length > 0) {
        const index = stack[stack.length - 1];
        const s = index * 7;
        at[0] = this.pose[s];
        at[1] = this.pose[s + 1];
        at[2] = this.pose[s + 2];
        if (vec3.distance(at, c) > cluster.radius + this.layer[index] / 2) break;
        stack.pop();
        this.state[index] = NONE;
        this.join(cluster, index, at, this.pose.subarray(s + 3, s + 7), this.layer[index]);
        taken++;
      }
      if (stack.length === 0) this.cells.delete(key);
    });
    return taken;
  }

  /** Moves every member of `from` into `into`, where each is now; `from` is done. */
  merge(into: PropCluster, from: PropCluster): void {
    const turn = quat.create();
    const at = vec3.create();
    for (const index of [...from.members]) {
      this.place(from, index, at, turn);
      this.state[index] = NONE;
      this.owner[index] = undefined;
      this.join(into, index, at, turn, this.layer[index]);
    }
    from.members.length = 0;
    from.volume = 0;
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
      this.state[index] = NONE;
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
      this.state[index] = NONE;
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
   * for a lean, and is piled. `moved(index)` is told of each, its pose in `pose`.
   */
  advance(
    deltaTime: number,
    gravity: number,
    flight: Flight,
    moved: (index: number) => void,
  ): void {
    this.time += deltaTime;
    this.settleOn(moved);
    const q = quat.create();
    const lean = quat.create();
    const normal = vec3.create();
    const axis = vec3.create();
    const position: Vec3 = [0, 0, 0];
    const velocity = vec3.create();
    let kept = 0;
    for (const index of this.flying) {
      if (this.state[index] !== FLYING) continue;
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
        for (let k = 0; k < 3; k++) {
          position[k] = this.pose[s + k];
          velocity[k] = this.velocity[v + k];
        }
        flight(index, position, velocity, deltaTime);
        this.velocity.set(velocity, v);
        vy = velocity[1];
      }
      const r = index * 4;
      const turned = this.spin[r + 3] * SPIN_DECAY * (1 - Math.exp(-t / SPIN_DECAY));
      quat.setAxisAngle(
        q,
        vec3.set(axis, this.spin[r], this.spin[r + 1], this.spin[r + 2]),
        turned,
      );
      quat.multiply(q, q, this.start.subarray(s + 3, s + 7) as unknown as quat);
      const into = this.bound[index];
      if (into && this.time >= this.arrive[index]) {
        this.bound[index] = undefined;
        if (into.alive) {
          this.state[index] = NONE;
          this.join(into, index, position, q, this.layer[index]);
          this.place(into, index, normal, lean);
          moved(index);
          continue;
        }
      }
      const heap = this.topAt(position[0], position[2]);
      const ground = Math.max(this.floor[index], heap ?? -Infinity) + this.layer[index] / 2;
      if (vy < 0 && position[1] <= ground) {
        position[1] = ground;
        vec3.transformQuat(normal, UP, q);
        quat.rotationTo(lean, normal, normal[1] >= 0 ? UP : DOWN);
        quat.multiply(q, lean, q);
        vec3.set(axis, this.random() - 0.5, 0, this.random() - 0.5);
        quat.setAxisAngle(lean, vec3.normalize(axis, axis), LANDING_TILT * this.random());
        quat.multiply(q, lean, q);
        this.state[index] = NONE;
        this.add(index, position, q, this.layer[index]);
        moved(index);
        continue;
      }
      this.pose.set(position, s);
      this.pose.set(q, s + 3);
      moved(index);
      this.flying[kept++] = index;
    }
    this.flying.length = kept;
  }

  private fly(index: number, ground: number, ballistic: boolean, unit: number): void {
    this.bound[index] = undefined;
    const s = index * 7;
    this.start.set(this.pose.subarray(s, s + 7), s);
    this.born[index] = this.time;
    this.floor[index] = ground;
    this.ballistic[index] = ballistic ? 1 : 0;
    const v = index * 3;
    const speed = Math.hypot(this.velocity[v], this.velocity[v + 1], this.velocity[v + 2]);
    const axis = vec3.normalize(vec3.create(), [
      this.random() - 0.5,
      this.random() - 0.5,
      this.random() - 0.5,
    ]);
    this.spin.set(axis, index * 4);
    this.spin[index * 4 + 3] = (TUMBLE * speed) / unit;
    this.state[index] = FLYING;
    this.flying.push(index);
  }

  private random(): number {
    return uniformFloat64(this.generator);
  }

  private keyOf(x: number, z: number): number {
    return this.key(Math.floor(x / this.cellSize), Math.floor(z / this.cellSize));
  }

  private key(ix: number, iz: number): number {
    return (ix + CELL_OFFSET) * 65536 + (iz + CELL_OFFSET);
  }
}
