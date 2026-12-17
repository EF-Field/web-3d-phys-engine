import { Physics } from '@physics';
import { quat, vec3 } from 'gl-matrix';
import { Scope } from '../../../../../core/spatial/Scope';
import type { SpatialIndex } from '../../../../../core/spatial/SpatialIndex';
import type { Vec3 } from '../../../../../types/types';
import { type AirSource, ballDrag } from '../../../propAir';
import { BodyHold } from '../../simulation/BodyHold';
import type { PropFacts, PropSweep } from '../../facts/facts';
import { segmentDistance } from '../../facts/hull';
import { kickVelocity } from '../../facts/kick';
import { type KickInput, PropState } from '../../protocol';
import type { PropWorld } from '../../simulation/PropWorld';
import type { Arrangement } from './arrangement';
import { freedAt, letGo, type Met, struckLying } from '../shared/blows';
import type { Burst } from './burst';
import type { Cohesion } from './cohesion';
import { RESTING } from '../Flight';
import { Peel } from '../shared/Peel';
import { PropCluster } from './PropCluster';
import {
  type GatherRole,
  type Leave,
  type PropHolder,
  type PropModule,
  type PropRoles,
  type PropStep,
  sendOff,
} from '../PropModule';
import type { PropRows } from '../PropRows';
import { shovedBy, shoves } from '../shared/shove';
import { firstTouching, touchCell } from './touching';

const DOWN: Vec3 = [0, -1, 0];
// Metres a second packed plates slide over one another at. A cluster is held together only by
// what gathers it: it falls apart into what rests under it the moment its gathering ends, its
// members sliding down the heap's slope that fast; and its members close a gap in it that fast
const SLUMP = 0.6;
// Of gravity: a prop the fields and gravity together accelerate less than this is in balance
const BALANCED = 0.1;

/** What a kind of cluster is made of: where its members sit, what holds them, how they part. */
export interface ClusterParts {
  arrangement: Arrangement;
  cohesion: Cohesion;
  burst: Burst;
}

/**
 * The props gathered into clusters: where the force fields bring what they reach to rest, the
 * streams they draw in meet and stop one another, and what comes to rest there rolls on as one
 * ball of the world. Two that touch become one; one nothing gathers any more falls apart.
 */
export class Clusters implements PropModule, PropHolder, GatherRole {
  readonly state = PropState.CLUSTERED;
  /** The clusters there are. */
  readonly list: PropCluster[] = [];
  private readonly id: number;
  // Per prop: its cluster, its pose in the ball's frame, its slot there (its place in the
  // cluster's members) and where that slot lies, and the cluster whose `moving` it is listed in
  // while it makes its way to its slot
  private readonly owner: (PropCluster | undefined)[];
  private readonly local: Float32Array;
  private readonly rank: Int32Array;
  private readonly slot: Float32Array;
  private readonly movingIn: (PropCluster | undefined)[];
  // World units apart two clusters touch at, as last asked
  private touch = 0;
  // Those the fields hold in the step at hand
  private readonly held: PropCluster[] = [];
  private readonly where = new Scope();
  private readonly peel = new Peel();
  private readonly bodyHold = new BodyHold();
  private readonly impulse = vec3.create();

  /** The clusters go into `index` under `name`, their balls into `world`. */
  constructor(
    private readonly rows: PropRows,
    private readonly roles: PropRoles,
    private readonly parts: ClusterParts,
    private readonly index: SpatialIndex,
    private readonly name: string,
    private readonly world: Pick<PropWorld, 'freeBall'>,
  ) {
    const { count } = rows;
    this.id = rows.enrol(this);
    index.define(name, {
      cellSize: () => touchCell(this.list, this.touch),
      fill: (grid) => {
        this.list.forEach(({ position: p }, i) => grid.insert(i, p[0], p[1], p[2]));
      },
    });
    this.owner = new Array(count).fill(undefined);
    this.local = new Float32Array(count * 7);
    this.rank = new Int32Array(count);
    this.slot = new Float32Array(count * 3);
    this.movingIn = new Array(count).fill(undefined);
  }

  leave(): void {
    for (const { ball } of this.list) if (ball) this.world.freeBall(ball);
    this.index.drop(this.name);
  }

  /** How many props are in clusters. */
  get size(): number {
    let n = 0;
    for (const cluster of this.list) n += cluster.members.length;
    return n;
  }

  release(index: number): void {
    const cluster = this.owner[index];
    // One that left with others at once is out already, its slot closed with theirs
    if (!cluster) return;
    this.part(cluster, index);
    this.vacate(cluster, [this.rank[index]]);
  }

  // A member is no longer its cluster's: its slot is still to be closed (vacate)
  private part(cluster: PropCluster, index: number): void {
    const { layer, masses } = this.rows;
    this.owner[index] = undefined;
    cluster.volume = Math.max(0, cluster.volume - this.rows.volumeOf(layer[index]));
    cluster.mass = Math.max(0, cluster.mass - masses[index]);
  }

  /**
   * Starts a cluster at `center` over ground at `floor`, which props flying in for `until` seconds
   * more will join (empty till then).
   */
  gatherAt(center: Vec3, floor: number, until: number): PropCluster {
    const cluster = new PropCluster(center, floor);
    cluster.gathering = this.rows.time + until;
    this.list.push(cluster);
    return cluster;
  }

  /**
   * Puts a prop into a cluster, where it is, `position` / `rotation` (world), held in the ball's
   * frame: it takes the last slot and makes its way there (seat).
   */
  join(
    cluster: PropCluster,
    index: number,
    position: ArrayLike<number>,
    rotation: ArrayLike<number>,
  ): void {
    const { rows } = this;
    rows.give(index, 0);
    cluster.volume += rows.volumeOf(rows.layer[index]);
    cluster.mass += rows.masses[index];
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
    this.local.set(quat.multiply(quat.create(), inverse, rotation as quat), s + 3);
    rows.give(index, this.id);
    this.owner[index] = cluster;
    cluster.members.push(index);
    this.assign(cluster, index, cluster.members.length - 1, cluster.members.length);
  }

  // Gives a member slot `k` of `n`, which it then makes its way to
  private assign(cluster: PropCluster, index: number, k: number, n: number): void {
    this.rank[index] = k;
    this.parts.arrangement.slot(this.slot, index * 3, k, n, cluster.volume);
    if (this.movingIn[index] === cluster) return;
    this.movingIn[index] = cluster;
    cluster.moving.push(index);
  }

  // Closes the slots of the members at `ranks`, which have left
  private vacate(cluster: PropCluster, ranks: number[]): void {
    const { members, volume } = cluster;
    this.parts.arrangement.vacate(members, ranks, this.slot, volume, (index, k, n) =>
      this.assign(cluster, index, k, n),
    );
  }

  /**
   * Moves a cluster's members on their way to their slots (`moving`) by `dt`, each as fast as it
   * would come to rest there from a standstill under `pull` (world units a second²): no faster
   * than it can stop, so it arrives without overshooting, nor faster than packed props give way
   * to one another (`flow`, world units a second: a gap in the ball closes at that, not as a
   * fall), and round the ball's centre at the depth it is at, not through the ball. Each moved is
   * posed and told to `moved(index)`, unless the whole cluster is posed after (`moved` undefined).
   */
  seat(
    cluster: PropCluster,
    dt: number,
    pull: number,
    flow: number,
    moved: ((index: number) => void) | undefined,
  ): void {
    const { local, slot, movingIn } = this;
    const { moving } = cluster;
    let kept = 0;
    for (const index of moving) {
      if (this.owner[index] !== cluster || movingIn[index] !== cluster) {
        if (movingIn[index] === cluster) movingIn[index] = undefined;
        continue;
      }
      const s = index * 7;
      const t = index * 3;
      const dx = slot[t] - local[s];
      const dy = slot[t + 1] - local[s + 1];
      const dz = slot[t + 2] - local[s + 2];
      const far = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const step = Math.min(Math.sqrt(2 * pull * far), flow) * dt;
      if (step >= far) {
        local[s] = slot[t];
        local[s + 1] = slot[t + 1];
        local[s + 2] = slot[t + 2];
        movingIn[index] = undefined;
      } else {
        const f = step / far;
        const lx = local[s];
        const ly = local[s + 1];
        const lz = local[s + 2];
        const sx = slot[t];
        const sy = slot[t + 1];
        const sz = slot[t + 2];
        const from = Math.sqrt(lx * lx + ly * ly + lz * lz);
        const to = Math.sqrt(sx * sx + sy * sy + sz * sz);
        const x = lx + dx * f;
        const y = ly + dy * f;
        const z = lz + dz * f;
        // Round the ball, not through it: at the radius that far between its own and its slot's
        const straight = Math.sqrt(x * x + y * y + z * z);
        const out = straight > 0 ? (from + (to - from) * f) / straight : 1;
        local[s] = x * out;
        local[s + 1] = y * out;
        local[s + 2] = z * out;
        moving[kept++] = index;
      }
      if (moved) {
        this.place(cluster, index);
        moved(index);
      }
    }
    moving.length = kept;
  }

  /** Poses a cluster's members where its ball now is, each told to `moved(index)`. */
  carry(cluster: PropCluster, moved: (index: number) => void): void {
    for (const index of cluster.members) {
      this.place(cluster, index);
      moved(index);
    }
    vec3.copy(cluster.posedAt, cluster.position);
    quat.copy(cluster.posedRotation, cluster.rotation);
  }

  // Poses a member where its pose in the cluster's frame has it in the world
  private place(cluster: PropCluster, index: number): void {
    const s = index * 7;
    const { local } = this;
    const { pose } = this.rows;
    const [qx, qy, qz, qw] = cluster.rotation;
    const x = local[s];
    const y = local[s + 1];
    const z = local[s + 2];
    // v + 2w(q × v) + 2 q × (q × v)
    const ux = qy * z - qz * y;
    const uy = qz * x - qx * z;
    const uz = qx * y - qy * x;
    pose[s] = x + 2 * (qw * ux + qy * uz - qz * uy) + cluster.position[0];
    pose[s + 1] = y + 2 * (qw * uy + qz * ux - qx * uz) + cluster.position[1];
    pose[s + 2] = z + 2 * (qw * uz + qx * uy - qy * ux) + cluster.position[2];
    const lx = local[s + 3];
    const ly = local[s + 4];
    const lz = local[s + 5];
    const lw = local[s + 6];
    pose[s + 3] = qx * lw + qw * lx + qy * lz - qz * ly;
    pose[s + 4] = qy * lw + qw * ly + qz * lx - qx * lz;
    pose[s + 5] = qz * lw + qw * lz + qx * ly - qy * lx;
    pose[s + 6] = qw * lw - qx * lx - qy * ly - qz * lz;
  }

  /**
   * Visits a cluster's members, each posed where it is in the world, with its place `k` among
   * them.
   */
  visit(cluster: PropCluster, each: (position: Vec3, index: number, k: number) => void): void {
    const { pose } = this.rows;
    const position: Vec3 = [0, 0, 0];
    const { members } = cluster;
    for (let k = 0; k < members.length; k++) {
      const s = members[k] * 7;
      this.place(cluster, members[k]);
      for (let n = 0; n < 3; n++) position[n] = pose[s + n];
      each(position, members[k], k);
    }
  }

  /**
   * The members `leaves(position, depth, k)` picks (`depth` how far in from the ball's surface it
   * sits, `k` its place as `visit` goes through them) leave a cluster as `leave` says, each with
   * the velocity `given` gives it and the ball's own; the rest close up. How many left.
   */
  strip(
    cluster: PropCluster,
    leaves: (position: Vec3, depth: number, k: number) => boolean,
    given: (out: Float32Array, offset: number, position: Vec3, index: number, k: number) => void,
    leave: Leave,
  ): number {
    const { local, roles } = this;
    const { velocity } = this.rows;
    const { radius } = cluster;
    const gone: number[] = [];
    this.visit(cluster, (position, index, k) => {
      const s = index * 7;
      const depth = radius - Math.hypot(local[s], local[s + 1], local[s + 2]);
      if (!leaves(position, depth, k)) return;
      gone.push(k);
      const v = index * 3;
      given(velocity, v, position, index, k);
      for (let axis = 0; axis < 3; axis++) velocity[v + axis] += cluster.velocity[axis];
      this.part(cluster, index);
      sendOff(roles, index, cluster.floor, leave);
    });
    if (gone.length > 0) this.vacate(cluster, gone);
    return gone.length;
  }

  // Every member of a cluster leaves it
  private breakUp(
    cluster: PropCluster,
    given: (out: Float32Array, offset: number, position: Vec3, index: number) => void,
    leave: Leave,
  ): void {
    this.strip(cluster, () => true, given, leave);
  }

  /** Moves every member of `from` into `into`, where each is now; `from` is done. */
  merge(into: PropCluster, from: PropCluster): void {
    const { pose } = this.rows;
    const c = into.position;
    const members: (readonly [number, number])[] = [];
    this.visit(from, (position, index) => members.push([index, vec3.distance(position, c)]));
    // Nearest first, so the ball it goes into grows outward from its centre
    members.sort((a, b) => a[1] - b[1]);
    for (const [index] of members) {
      const s = index * 7;
      this.part(from, index);
      this.join(into, index, pose.subarray(s, s + 3), pose.subarray(s + 3, s + 7));
    }
    this.end(from);
  }

  /**
   * Lets a cluster fall apart where it lies: its members go to rest under it at once, the lowest
   * first so each lies on what went before, which in a heap holds the same volume in a cone at the
   * angle of repose. Each is drawn on its way there from its place in the ball (RestRole.bring).
   */
  collapse(cluster: PropCluster): void {
    const { pose, unit } = this.rows;
    const members = [...cluster.members];
    for (const index of members) this.place(cluster, index);
    members.sort((a, b) => pose[a * 7 + 1] - pose[b * 7 + 1]);
    for (const index of members) {
      this.part(cluster, index);
      this.roles.rest.bring(index, cluster.floor, SLUMP * unit);
    }
    this.end(cluster);
  }

  // A cluster whose members have all gone elsewhere is no more, nor its ball
  private end(cluster: PropCluster): void {
    cluster.members.length = 0;
    cluster.volume = 0;
    cluster.mass = 0;
    cluster.alive = false;
    this.list.splice(this.list.indexOf(cluster), 1);
    if (cluster.ball) this.world.freeBall(cluster.ball);
    cluster.ball = undefined;
  }

  /** The clusters a kick reaches break up, each member gaining its velocity its own way. */
  kick({ random }: PropStep, kick: KickInput): void {
    for (const cluster of [...this.list]) {
      if (!reaches(kick.region, cluster)) continue;
      this.breakUp(
        cluster,
        (out, offset, position) => kickVelocity(out, offset, kick, random, position),
        { ballistic: kick.ballistic },
      );
    }
  }

  /**
   * A blade takes out of a cluster what it passes through; with simulated physics its blow goes on
   * through the ball, as the cluster's Burst has it. What it throws out flies through open air,
   * where the blow and the air are all that move it: it needs no body.
   */
  strike(step: PropStep, sweep: PropSweep): void {
    const { field, models } = step;
    const { reach } = field;
    const bound = sweep.bound + reach + sweep.radius;
    const struck = struckLying(step, sweep, this.roles.free);
    for (const cluster of [...this.list]) {
      const { position, radius, members } = cluster;
      if (vec3.distance(position, sweep.center) >= radius + bound) continue;
      const parted =
        models.at(position).level === 'simulated'
          ? this.parts.burst.strike(
              {
                center: position,
                count: members.length,
                masses: field.masses,
                reach,
                visit: (each) => this.visit(cluster, each),
                binding: (mass) => this.parts.cohesion.binding(cluster, mass, this.rows.gravity),
              },
              sweep,
            )
          : undefined;
      if (!parted) {
        this.strip(cluster, (at) => sweep.meets(at, reach), struck, {});
        continue;
      }
      this.strip(
        cluster,
        (_, __, k) => parted.leaves(k),
        (out, offset, at, index, k) => {
          parted.velocity(out, offset, at, k);
          field.strike(index);
          this.roles.free.hit(index);
        },
        {},
      );
    }
  }

  /**
   * Which clusters the force fields hold: those a converging source reaches. Where the fields
   * bring what they reach to rest (their wells) there is one, started there if there is none. A
   * cluster no converging source reaches breaks up where the fields free it. The gathering is
   * renewed step by step (takeIn), so it ends the step the fields are no longer there, however
   * they went.
   */
  hold(step: PropStep): void {
    const { facts, field } = step;
    const { sources } = facts.field;
    const { held } = this;
    held.length = 0;
    const kept = this.list.filter((cluster) => cluster.anchor);
    for (const cluster of this.list) {
      cluster.pulls.length = 0;
      cluster.anchor = undefined;
    }
    if (sources.length === 0) return;
    const freed = freedAt(step, this.rows.gravity);
    for (const cluster of this.list) {
      // A ball lying on the ground where the fields do not free it is held by nothing: it is to
      // come to rest, as any ball no field reaches
      const p = cluster.position;
      if (p[1] - cluster.radius <= cluster.floor + field.reach && !freed(p)) continue;
      for (const source of sources) {
        if (Physics.Field.converges(source.law) && reaches(source.region, cluster)) {
          cluster.pulls.push(source);
        }
      }
      if (cluster.pulls.length > 0) held.push(cluster);
    }
    this.anchorAtWells(step, kept);
    for (const cluster of [...this.list]) {
      if (cluster.pulls.length > 0) continue;
      if (!sources.some((source) => reaches(source.region, cluster))) continue;
      if (freed(cluster.position)) this.breakUp(cluster, letGo, {});
    }
  }

  // A well has the cluster whose ball lies over it, the nearest of them, and one none lies over
  // gets a cluster of its own: what the fields have brought to rest there (anchor). The well stops
  // what runs into it: a ball come over it that was not there (`kept`) is stopped, as what lands on
  // its cluster (land) or runs into it (joinTouching) is
  private anchorAtWells(step: PropStep, kept: readonly PropCluster[]): void {
    const { facts, field } = step;
    const { sources, bounds } = facts.field;
    const { held } = this;
    for (const well of facts.wells(this.rows.gravity)) {
      let cluster: PropCluster | undefined;
      let nearest = Infinity;
      for (const candidate of held) {
        if (candidate.anchor) continue;
        if (!well.sources.some((i) => candidate.pulls.includes(sources[i]))) continue;
        const away = vec3.distance(candidate.position, well.at);
        if (away <= candidate.radius + field.reach && away < nearest) {
          nearest = away;
          cluster = candidate;
        }
      }
      if (!cluster) {
        let low = Infinity;
        for (const i of well.sources) low = Math.min(low, bounds[i][0][1]);
        const pulls = well.sources.map((i) => sources[i]);
        cluster = this.startHeld(step, well.at, low, pulls.filter(converging));
      }
      cluster.anchor = well.at;
      if (kept.includes(cluster)) continue;
      vec3.zero(cluster.velocity);
      cluster.ball?.setLinvel({ x: 0, y: 0, z: 0 }, true);
    }
  }

  // A cluster at `at` held by `pulls`, over the ground there, or at `low` where none lies about it
  private startHeld(
    { world }: PropStep,
    at: Vec3,
    low: number,
    pulls: Physics.Field.Source[],
  ): PropCluster {
    const ground = world.castGround(at, DOWN, at[1] - low + 4 * this.rows.unit);
    const cluster = this.gatherAt(at, ground?.point[1] ?? low, 0);
    cluster.pulls.push(...pulls);
    this.held.push(cluster);
    return cluster;
  }

  /**
   * What has come to rest in the air is the stuff of a cluster: a prop the fields hold there
   * against gravity, or one of those they have drawn together until they lie packed and hold one
   * another (`propped`: props lifted off a heap lie packed too, and are slow only because they
   * have just started). It goes into the cluster whose ball it lies against, or is the first of
   * one there.
   */
  settle(
    step: PropStep,
    index: number,
    position: Vec3,
    rotation: ArrayLike<number>,
    pulled: Float32Array,
    propped: boolean,
  ): boolean {
    const { facts, field } = step;
    const { gravity } = this.rows;
    const pressed = propped && field.packed[index] === 1;
    const net = Math.hypot(pulled[0], pulled[1] - gravity, pulled[2]);
    if (!pressed && net > BALANCED * gravity) return false;
    let cluster = this.held.find(
      (candidate) => vec3.distance(candidate.position, position) <= candidate.radius + field.reach,
    );
    if (!cluster) {
      const sum = facts.field;
      const pulls = sum.sources.filter(
        (source, i) => converging(source) && Physics.Field.reaches(sum, i, position),
      );
      if (pulls.length === 0) return false;
      let low = Infinity;
      for (const bounds of sum.bounds) low = Math.min(low, bounds[0][1]);
      cluster = this.startHeld(step, position, low, pulls);
    }
    this.join(cluster, index, position, rotation);
    return true;
  }

  /** What lands on the clusters the fields hold goes into them, and the fields move the balls. */
  takeIn(step: PropStep): void {
    const { facts, world, dt } = step;
    for (const cluster of this.held) {
      cluster.gathering = Math.max(cluster.gathering, this.rows.time + dt);
      this.land(step, cluster, true);
    }
    const lead = world.lead(dt);
    for (const { ball, held, forced } of this.list) {
      if (!ball) continue;
      ball.resetForces(false);
      this.bodyHold.hold(ball, facts.field, lead, dt, held, forced, 0);
    }
  }

  holdOn(facts: PropFacts, lead: number): void {
    for (const { ball, forced } of this.list) {
      if (ball && !ball.isSleeping()) this.bodyHold.again(ball, facts.field, lead, forced, 0);
    }
  }

  // What comes to rest on a cluster's ball goes into the cluster where it is (lands): the field's
  // props with bodies that touch it and, `flying`, those flying without, but those a blow still
  // carries (PropWorld.carried), which fly on through. A packed ball stops what runs into it
  // dead, so each brings the ball its momentum, and the ball goes on at the velocity the two
  // share. What lands on the cluster over a well (anchor) the well has stopped: it brings its
  // mass and no momentum.
  private land({ world, field }: PropStep, cluster: PropCluster, flying: boolean): void {
    const { rows } = this;
    const [x, y, z] = cluster.position;
    const within = cluster.radius + field.reach;
    const still = RESTING * rows.unit;
    const momentum = vec3.create();
    let landed = 0;
    const held = cluster.mass;
    const take = (
      index: number,
      position: ArrayLike<number>,
      rotation: ArrayLike<number>,
      velocity: ArrayLike<number>,
    ) => {
      const mass = rows.masses[index];
      landed += mass;
      if (!cluster.anchor) for (let k = 0; k < 3; k++) momentum[k] += mass * velocity[k];
      this.join(cluster, index, position, rotation);
    };
    for (const index of world.propsOf(field, [x, y, z], new world.rapier.Ball(within))) {
      if (field.struck[index] !== 0) continue;
      const body = field.bodies[index]!;
      const t = body.translation();
      const v = body.linvel();
      const position = [t.x, t.y, t.z];
      const velocity = [v.x, v.y, v.z];
      if (!lands(cluster, position, velocity, within, still)) continue;
      const r = body.rotation();
      const rotation = [r.x, r.y, r.z, r.w];
      rows.enter(index, position, rotation);
      take(index, position, rotation, velocity);
      world.leave(field, index);
    }
    if (flying) {
      // The ball grows as it takes them in: what landing on it is stays what it was
      const reach = cluster.radius + field.reach;
      this.roles.free.within(this.where.clear().sphere(x, y, z, reach), (index, velocity) => {
        if (field.struck[index] !== 0) return;
        const s = index * 7;
        const position = rows.pose.subarray(s, s + 3);
        if (!lands(cluster, position, velocity, reach, still)) return;
        take(index, position, rows.pose.subarray(s + 3, s + 7), velocity);
      });
    }
    if (landed === 0) return;
    shareMomentum(cluster, held, momentum, landed);
  }

  /** The air drags the clusters' balls and peels their outer shells. */
  wind(step: PropStep): void {
    const { peel, impulse, rows } = this;
    if (!peel.begin(step)) return;
    const { field, models, dt } = step;
    const { unit } = rows;
    const typical = field.props[0];
    const layer = 2 * field.kinds[typical.kind].halfExtents[1] * unit * rows.bulk;
    for (const cluster of [...this.list]) {
      const { position, ball, radius } = cluster;
      if (ball) {
        peel.windAt(position);
        const v = ball.linvel();
        ballDrag(
          impulse,
          radius,
          ball.mass(),
          vec3.fromValues(v.x, v.y, v.z),
          peel.air,
          unit,
          dt,
          models.at(position).air.density(position),
        );
        ball.applyImpulse({ x: impulse[0], y: impulse[1], z: impulse[2] }, true);
      }
      // A shell of the typical prop lying as a typical one does, the air at the ball's center
      const shell = peel.of(0, position, 1);
      const shells = Math.ceil(radius / layer);
      const depth = peel.count((k) => (k < shells ? shell.time : undefined)) * layer;
      if (depth <= 0) continue;
      this.strip(
        cluster,
        (_, inward) => inward < depth,
        (out, offset) => {
          out[offset] = 0;
          out[offset + 1] = shell.speed * unit;
          out[offset + 2] = 0;
        },
        {},
      );
    }
  }

  /** What a body part passing knocks out of a ball needs no body, as a blade's cut. */
  shove(step: PropStep, wake: AirSource): void {
    const moved: Met = shoves(step, wake);
    const given = shovedBy(step, wake);
    for (const cluster of [...this.list]) {
      const { position, radius } = cluster;
      if (vec3.distance(position, wake.center) >= radius + wake.radius) continue;
      this.strip(cluster, moved, given, {});
    }
  }

  /**
   * Each ball is made or resized to its volume and read back, taking in the bodies and the props
   * at rest it meets; those that touch become one; one nothing gathers any more falls apart.
   * Members on their way to their slots move on, drawn by what holds the ball; members are posed
   * when the ball moved or they did.
   */
  gather(step: PropStep): void {
    const { field, posed, dt } = step;
    const { time, gravity, unit } = this.rows;
    // Where each ball was a step ago
    const came = new Map<PropCluster, vec3>();
    for (const cluster of [...this.list]) {
      const gathering = time <= cluster.gathering;
      if (cluster.members.length === 0 && !gathering) {
        this.end(cluster);
        continue;
      }
      came.set(cluster, vec3.clone(cluster.position));
      this.readBall(step, cluster);
      this.land(step, cluster, false);
      this.roles.rest.under(
        cluster.position,
        () => cluster.radius,
        (index) => {
          const { pose } = this.rows;
          const s = index * 7;
          this.join(cluster, index, pose.subarray(s, s + 3), pose.subarray(s + 3, s + 7));
        },
      );
      if (!gathering) this.collapse(cluster);
    }
    this.joinTouching(field.reach, came);
    // A ball comes to rest to within far less than can be seen before it sleeps: its members are
    // posed again once it is a prop's thickness from where they were drawn
    for (const cluster of this.list) {
      const whole = cluster.drift > field.thinnest;
      const pull = this.parts.cohesion.pull(cluster, gravity);
      this.seat(cluster, dt, pull, SLUMP * unit, whole ? undefined : posed);
      if (whole) this.carry(cluster, posed);
    }
  }

  // A cluster's ball, made or resized to its volume, read back into the cluster
  private readBall({ world, field }: PropStep, cluster: PropCluster): void {
    const { unit } = this.rows;
    const { position, floor } = cluster;
    // A cluster with no members yet still has a ball: the fields gathering it carry it to where
    // they carry everything else, which with several fields at once is none of their sources
    const radius = cluster.radius > 0 ? cluster.radius : field.reach / 2;
    const mass = massOf(cluster);
    if (!cluster.ball) {
      const y = Math.max(position[1], floor + radius);
      cluster.ball = world.createBall([position[0], y, position[2]], radius, mass, unit);
      // The collider holds its radius as a float32, and is compared as one: a resize wakes the ball
    } else if (cluster.ball.collider(0).radius() !== Math.fround(radius)) {
      world.resizeBall(cluster.ball, radius, mass);
    }
    const { ball } = cluster;
    // A ball grown into the ground stands on it
    const t = ball.translation();
    if (t.y < floor + radius) ball.setTranslation({ x: t.x, y: floor + radius, z: t.z }, true);
    const at = ball.translation();
    const r = ball.rotation();
    const v = ball.linvel();
    vec3.set(position, at.x, at.y, at.z);
    quat.set(cluster.rotation, r.x, r.y, r.z, r.w);
    vec3.set(cluster.velocity, v.x, v.y, v.z);
    const ground = world.castGround([at.x, at.y, at.z], DOWN, radius + 4 * unit);
    if (ground) cluster.floor = ground.point[1];
  }

  // Clusters that touch become one, a pair at a time. Touching is what it is for a prop on a ball
  // (land): their balls keep each other a contact's width apart. `came`: where each was a step ago
  private joinTouching(touch: number, came: ReadonlyMap<PropCluster, vec3>): void {
    for (;;) {
      const pair = this.firstTouching(touch);
      if (!pair) break;
      this.unite(pair[0], pair[1]);
    }
    // A ball whose way over the step went through a well ran into it, however far the step
    // carried it past
    for (const kept of [...this.list]) {
      const well = kept.anchor;
      if (!kept.alive || !well) continue;
      for (const [free, from] of came) {
        if (!free.alive || free.anchor) continue;
        if (segmentDistance(well, from, free.position) < free.radius + touch)
          this.unite(kept, free);
      }
    }
  }

  // The first two clusters whose surfaces are less than `touch` apart
  private firstTouching(touch: number): [PropCluster, PropCluster] | undefined {
    if (this.list.length < 2) return undefined;
    this.touch = touch;
    // Clusters come, go and grow between two askings of a step
    this.index.moved(this.name);
    return firstTouching(this.list, touch, this.index.grid(this.name));
  }

  // The smaller of two goes into the larger, or either into one that lies over a well (anchor),
  // and it goes on at the velocity the two share
  private unite(one: PropCluster, other: PropCluster): void {
    const kept = other.anchor || (!one.anchor && other.volume > one.volume) ? other : one;
    const gone = kept === one ? other : one;
    const brought = massOf(gone);
    // The well has stopped what runs into its cluster: it brings no momentum
    const momentum = kept.anchor ? [0, 0, 0] : Array.from(gone.velocity, (v) => brought * v);
    shareMomentum(kept, massOf(kept), momentum, brought);
    this.merge(kept, gone);
  }
}

function massOf(cluster: PropCluster): number {
  return Math.max(cluster.mass, 1e-6);
}

// A cluster of mass `held` goes on at the velocity it shares with `brought` kilograms of `momentum`
function shareMomentum(
  { velocity: v, ball }: PropCluster,
  held: number,
  momentum: ArrayLike<number>,
  brought: number,
): void {
  for (let k = 0; k < 3; k++) v[k] = (held * v[k] + momentum[k]) / (held + brought);
  ball?.setLinvel({ x: v[0], y: v[1], z: v[2] }, true);
}

const converging = (source: Physics.Field.Source): boolean => Physics.Field.converges(source.law);

// Whether a cluster's ball reaches into a region
function reaches(region: Physics.Volume.Shape, { position, radius }: PropCluster): boolean {
  return Physics.Volume.contains(Physics.Volume.inflate(region, radius), position);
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
