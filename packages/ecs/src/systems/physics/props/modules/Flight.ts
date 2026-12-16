import { Physics } from '@physics';
import { quat, vec3 } from 'gl-matrix';
import { KeptGrid } from '../../../../core/spatial/KeptGrid';
import { Scope } from '../../../../core/spatial/Scope';
import type { SpatialIndex } from '../../../../core/spatial/SpatialIndex';
import type { Vec3 } from '../../../../types/types';
import type { PropSweep } from '../facts/facts';
import type { HeldBatch } from '../models/fieldRows';
import type { FlightBatch, TumbleBatch } from '../models/flight';
import { kickVelocity } from '../facts/kick';
import { LEAF_RESTITUTION } from '../models/models';
import { type KickInput, PropState } from '../protocol';
import { struckMoving } from './shared/blows';
import { layFlat } from './shared/lie';
import type { FreeRole, Given, PropHolder, PropModule, PropRoles, PropStep } from './PropModule';
import type { PropRows } from './PropRows';

// Seconds: how long after a blow has struck a prop no other strikes it. A blade goes on through
// what it has just struck for some frames, and what it struck goes on with it
const STRUCK_IMMUNE = 0.1;
// Seconds: how fast a flying prop's tumble dies down
const SPIN_DECAY = 0.8;
// Radians a second of tumble a flying prop takes per world unit a second it leaves with,
// over the field's unit (a fast leaf tumbles)
const TUMBLE = 4;
// m/s: a prop slower than this, held in the air by the fields, has come to rest
export const RESTING = 0.1;

const byIndex = (a: number, b: number): number => a - b;

/** What moves the flying props on, all at once: the laws of the air and of a dying spin. */
export interface FlightLaws {
  /** The positions and velocities of those the air moves, `dt` seconds on, in place. */
  air: (batch: FlightBatch, dt: number) => void;
  /** Fills `cos` and `sin` of a batch whose spins die away with the time constant `decay`. */
  spin: (batch: TumbleBatch, decay: number) => void;
  /** Whether anybody may see a prop there. */
  seen: (x: number, y: number, z: number) => boolean;
}

/**
 * The props in the air without bodies: each flies in the air that moves the bodies, tumbling, or
 * on its velocity and gravity alone (`ballistic`), and goes to rest where it comes down.
 */
export class Flight implements PropModule, PropHolder, FreeRole {
  readonly state = PropState.FLYING;
  /** The flying props by the cell each is in. */
  readonly grid: KeptGrid;
  private readonly id: number;
  // Per prop: where and when it left, its spin (axis, then rate), and how high the ground it
  // left lies. A ballistic one's velocity in the rows is the one it left with
  private readonly start: Float32Array;
  private readonly spin: Float32Array;
  // Its spin's axis times the orientation it left at (quaternions): what turns it
  private readonly turn: Float32Array;
  private readonly born: Float32Array;
  private readonly floor: Float32Array;
  private readonly ballistic: Uint8Array;
  // When a blow last struck it
  private readonly struckAt: Float32Array;
  private readonly flying: number[] = [];
  private tookOff = false;
  // Per prop: whether it has an entry in `flying`, one at most, however often it flies and is
  // caught before the flight moves on (an entry whose prop no longer flies stays until then)
  private readonly listed: Uint8Array;
  private held = heldBatch(0);
  // Those the air moves, packed for a step, and where in it each of `flying` lies
  private batch = flightBatch(0);
  private tumble = tumbleBatch(0);
  private slotOf = new Int32Array(0);
  private readonly where = new Scope();

  /** The flying props go into `index` under `name`, by cells `cellSize` wide. */
  constructor(
    private readonly rows: PropRows,
    private readonly roles: PropRoles,
    private readonly index: SpatialIndex,
    private readonly name: string,
    cellSize: number,
  ) {
    const { count } = rows;
    this.id = rows.enrol(this);
    this.grid = new KeptGrid(cellSize);
    index.keep(name, this.grid);
    this.start = new Float32Array(count * 7);
    this.spin = new Float32Array(count * 4);
    this.turn = new Float32Array(count * 4);
    this.born = new Float32Array(count);
    this.floor = new Float32Array(count);
    this.ballistic = new Uint8Array(count);
    this.struckAt = new Float32Array(count).fill(-Infinity);
    this.listed = new Uint8Array(count);
  }

  leave(): void {
    this.index.drop(this.name);
  }

  /** How many props fly. */
  get size(): number {
    return this.grid.count;
  }

  has(index: number): boolean {
    return this.rows.in(index, this.id);
  }

  release(index: number): void {
    this.grid.remove(index);
  }

  take(index: number, ground: number, ballistic = false): void {
    this.launch(index, ground, ballistic);
    const { pose } = this.rows;
    const s = index * 7;
    this.grid.put(index, pose[s], pose[s + 1], pose[s + 2]);
    if (this.listed[index]) return;
    this.listed[index] = 1;
    this.flying.push(index);
    this.tookOff = true;
  }

  // Sets a prop off from where it is now, at its velocity
  private launch(index: number, ground: number, ballistic: boolean): void {
    const { pose: p, velocity, random, time, unit } = this.rows;
    const s = index * 7;
    this.start.set(p.subarray(s, s + 7), s);
    this.born[index] = time;
    this.floor[index] = ground;
    this.ballistic[index] = ballistic ? 1 : 0;
    const v = index * 3;
    const vx = velocity[v];
    const vy = velocity[v + 1];
    const vz = velocity[v + 2];
    const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
    let ax = random() - 0.5;
    let ay = random() - 0.5;
    let az = random() - 0.5;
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
    const bx = p[s + 3];
    const by = p[s + 4];
    const bz = p[s + 5];
    const bw = p[s + 6];
    this.turn[r] = ax * bw + ay * bz - az * by;
    this.turn[r + 1] = ay * bw + az * bx - ax * bz;
    this.turn[r + 2] = az * bw + ax * by - ay * bx;
    this.turn[r + 3] = -ax * bx - ay * by - az * bz;
    this.rows.give(index, this.id);
  }

  // What gravity has taken from a throw since it left: the rows hold the velocity it left with
  private fallen(index: number): number {
    if (!this.ballistic[index]) return 0;
    return this.rows.gravity * (this.rows.time - this.born[index]);
  }

  // Ends a throw, if a prop is on one: it flies through the air from here, its velocity its own
  private endThrow(index: number): void {
    this.rows.velocity[index * 3 + 1] -= this.fallen(index);
    this.ballistic[index] = 0;
  }

  /** How fast a prop flies now, world units a second. */
  speedOf(index: number): number {
    const { velocity } = this.rows;
    const v = index * 3;
    const x = velocity[v];
    const y = velocity[v + 1] - this.fallen(index);
    const z = velocity[v + 2];
    return Math.sqrt(x * x + y * y + z * z);
  }

  // Visits the flying props in the cells `scope` reaches into, whatever `visit` does to them
  private inScope(scope: Scope, visit: (index: number) => void): void {
    const { items, count } = this.index.select(this.name, scope);
    for (let n = 0; n < count; n++) if (this.has(items[n])) visit(items[n]);
  }

  // The same, and when those are most of the flying props, every flying prop in the order they
  // lie in memory: for a visit that tells by itself which of them it acts on, and reads enough
  // of each that the order is what it costs
  private aboutScope(scope: Scope, visit: (index: number) => void): void {
    const { items, count } = this.index.select(this.name, scope);
    if (count * 2 < this.flying.length) {
      for (let n = 0; n < count; n++) if (this.has(items[n])) visit(items[n]);
      return;
    }
    for (const index of this.flying) if (this.has(index)) visit(index);
  }

  within(scope: Scope, visit: (index: number, velocity: vec3) => void): void {
    const { velocity } = this.rows;
    const now = vec3.create();
    this.inScope(scope, (index) => {
      const v = index * 3;
      vec3.set(now, velocity[v], velocity[v + 1], velocity[v + 2]);
      now[1] -= this.fallen(index);
      visit(index, now);
    });
  }

  /**
   * Visits the props flying through the air (a ballistic one flies clear of it), each with where
   * its velocity is kept (`velocity` at `offset`), to read or change.
   */
  drifting(visit: (index: number, velocity: Float32Array, offset: number) => void): void {
    for (const index of this.flying) {
      if (!this.has(index) || this.ballistic[index]) continue;
      visit(index, this.rows.velocity, index * 3);
    }
  }

  // Where a prop is, into `out`
  private placeOf(out: Vec3, index: number): Vec3 {
    const { pose } = this.rows;
    out[0] = pose[index * 7];
    out[1] = pose[index * 7 + 1];
    out[2] = pose[index * 7 + 2];
    return out;
  }

  /**
   * What flies within the region gains the kick's velocity and flies on from where it is, through
   * the air or, `ballistic`, clear of it.
   */
  kick({ random }: PropStep, kick: KickInput): void {
    // The ground throws what rests on it, not what flies over it
    if (kick.jolt) return;
    const { region, ballistic } = kick;
    const { pose, velocity, time } = this.rows;
    const [low, high] = Physics.Volume.bounds(region);
    const scope = this.where.clear().box(low[0], low[1], low[2], high[0], high[1], high[2]);
    const position: Vec3 = [0, 0, 0];
    const added = new Float32Array(3);
    this.inScope(scope, (index) => {
      if (!Physics.Volume.contains(region, this.placeOf(position, index))) return;
      this.endThrow(index);
      kickVelocity(added, 0, kick, random, position);
      for (let k = 0; k < 3; k++) velocity[index * 3 + k] += added[k];
      if (!ballistic) return;
      const s = index * 7;
      this.start.set(pose.subarray(s, s + 7), s);
      this.born[index] = time;
      this.ballistic[index] = 1;
    });
  }

  hit(index: number): void {
    this.struckAt[index] = this.rows.time;
  }

  strike(step: PropStep, sweep: PropSweep): void {
    const { reach } = step.field;
    const { center, bound, radius } = sweep;
    this.strikeIn(
      this.where.clear().sphere(center[0], center[1], center[2], bound + reach + radius),
      (position) => sweep.meets(position, reach),
      struckMoving(step, sweep),
    );
  }

  /**
   * The flying props in `scope` that `inside` holds are struck, but those a blow struck too
   * lately (`hit`): each takes the velocity `struck` gives it and flies on from where it is
   * through the air, tumbling as a prop leaving that fast does.
   */
  strikeIn(scope: Scope, inside: (position: Vec3) => boolean, struck: Given): void {
    const position: Vec3 = [0, 0, 0];
    this.inScope(scope, (index) => {
      if (this.rows.time - this.struckAt[index] < STRUCK_IMMUNE) return;
      if (!inside(this.placeOf(position, index))) return;
      struck(this.rows.velocity, index * 3, position, index);
      this.hit(index);
      this.launch(index, this.floor[index], false);
    });
  }

  /**
   * The force fields hold what they reach: each prop gains their acceleration where it is and its
   * motion dies away at their damping. One slower than RESTING is offered to the clusters
   * (GatherRole).
   */
  hold(step: PropStep): void {
    const { facts, field, world, sampler, dt } = step;
    if (facts.field.sources.length === 0) return;
    // What a blow carries slows, or is let go, wherever it flies, within the fields or not
    for (const index of field.thrown) {
      if (this.has(index)) world.carried(field, index, this.speedOf(index));
    }
    const held = this.batchIn(facts.held);
    sampler.sample(facts.field, held);
    for (let n = 0; n < held.count; n++) {
      if (field.struck[held.index[n]] === 0) continue;
      held.gained.fill(0, n * 3, n * 3 + 3);
      held.rate[n] = 0;
    }
    const { pose, velocity, gravity, time } = this.rows;
    const still = RESTING * this.rows.unit;
    const position: Vec3 = [0, 0, 0];
    const gained = new Float32Array(3);
    for (let n = 0; n < held.count; n++) {
      const index = held.index[n];
      // One an earlier of them took into its cluster flies no more
      if (!this.has(index)) continue;
      const a = n * 3;
      const rate = held.rate[n];
      for (let k = 0; k < 3; k++) gained[k] = held.gained[a + k];
      if (rate === 0 && gained[0] === 0 && gained[1] === 0 && gained[2] === 0) continue;
      const s = index * 7;
      const v = index * 3;
      for (let k = 0; k < 3; k++) position[k] = held.position[a + k];
      const fall = this.fallen(index);
      const speed = this.speedOf(index);
      // A throw rises against no drag to the height it was given, the fields' accelerations added
      // to it; once it has risen, a field takes it over and it flies freely from there
      const rising = this.ballistic[index] === 1 && velocity[v + 1] - fall > 0;
      if (!rising) this.endThrow(index);
      if (speed < still) {
        // Whether something holds it there: what pulls it, gravity with it, has had the time since
        // it took off to move it at twice `still` and it is slower than that yet, where one only
        // just lifted is slow for want of time
        const net = Math.sqrt(
          gained[0] * gained[0] + (gained[1] - gravity) ** 2 + gained[2] * gained[2],
        );
        const propped = net * (time - this.born[index]) > 2 * still;
        const rotation = pose.subarray(s + 3, s + 7);
        if (this.roles.clusters?.settle(step, index, position, rotation, gained, propped)) continue;
      }
      const kept = Math.exp(-rate * dt);
      if (rising) {
        // The throw changed by `dv` from here on: its line moves back by dv·t, so that where it
        // is now it stays (start + v·t − g·t²/2)
        const t = time - this.born[index];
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

  // The flying props the fields may reach, where they are
  private batchIn(scope: Scope): HeldBatch {
    const { pose } = this.rows;
    if (this.held.index.length < this.grid.count) {
      this.held = heldBatch(Math.max(this.grid.count, 2 * this.held.index.length));
    }
    const { held } = this;
    let count = 0;
    this.aboutScope(scope, (index) => {
      const s = index * 7;
      const a = count * 3;
      held.index[count++] = index;
      held.position[a] = pose[s];
      held.position[a + 1] = pose[s + 1];
      held.position[a + 2] = pose[s + 2];
    });
    held.count = count;
    return held;
  }

  move(step: PropStep): void {
    const { facts, models, field, flight, dt } = step;
    this.advance(
      dt,
      {
        air: (batch, seconds) => flight.step(facts, models, field, batch, seconds),
        spin: (batch, decay) => flight.turn(batch, decay),
        seen: (x, y, z) => facts.sees(x, y, z, field.unit),
      },
      step.posed,
    );
    this.meetCapsules(step);
  }

  /**
   * Moves the flying props `dt` seconds on to the rows' time: a ballistic one along its throw,
   * the others through the air. One that comes down onto the ground it left or onto what rests
   * there lies down flat but for a lean, at rest. `moved` is told of each. One nobody can see is
   * not turned: its tumble is a function of how long it has flown, so the turn it has when it is
   * seen again, or lands, is the one it would have had.
   */
  advance(dt: number, laws: FlightLaws, moved: (index: number) => void): void {
    const { rows, flying } = this;
    const { pose, velocity, layer, gravity, time } = rows;
    const { rest } = this.roles;
    const count = this.listFlying();
    if (this.slotOf.length < count) this.grow(Math.max(count, 2 * this.slotOf.length));
    const { batch, tumble, slotOf: slots } = this;
    let drifting = 0;
    for (let i = 0; i < count; i++) {
      const index = flying[i];
      tumble.age[i] = time - this.born[index];
      tumble.rate[i] = this.spin[index * 4 + 3];
      if (this.ballistic[index]) continue;
      const s = index * 7;
      const v = index * 3;
      const b = drifting * 3;
      batch.index[drifting] = index;
      batch.position[b] = pose[s];
      batch.position[b + 1] = pose[s + 1];
      batch.position[b + 2] = pose[s + 2];
      batch.velocity[b] = velocity[v];
      batch.velocity[b + 1] = velocity[v + 1];
      batch.velocity[b + 2] = velocity[v + 2];
      slots[i] = drifting++;
    }
    batch.count = drifting;
    if (drifting > 0) laws.air(batch, dt);
    tumble.count = count;
    laws.spin(tumble, SPIN_DECAY);
    for (let b = 0; b < drifting; b++) {
      const v = batch.index[b] * 3;
      velocity[v] = batch.velocity[b * 3];
      velocity[v + 1] = batch.velocity[b * 3 + 1];
      velocity[v + 2] = batch.velocity[b * 3 + 2];
    }
    // Each where it has come to, turned by its tumble; landing changes what the next lands on
    const q = quat.create();
    const position: Vec3 = [0, 0, 0];
    let kept = 0;
    for (let i = 0; i < count; i++) {
      const index = flying[i];
      const s = index * 7;
      const v = index * 3;
      let vy: number;
      if (this.ballistic[index]) {
        const t = time - this.born[index];
        for (let k = 0; k < 3; k++) position[k] = this.start[s + k] + velocity[v + k] * t;
        position[1] -= 0.5 * gravity * t * t;
        vy = velocity[v + 1] - gravity * t;
      } else {
        const b = slots[i] * 3;
        position[0] = batch.position[b];
        position[1] = batch.position[b + 1];
        position[2] = batch.position[b + 2];
        vy = velocity[v + 1];
      }
      // Only one coming down lands, on the ground it left or on what rests under it
      const ground =
        vy < 0
          ? Math.max(
              this.floor[index],
              position[1] > rest.crest + layer[index]
                ? -Infinity
                : (rest.topAt(position[0], position[2]) ?? -Infinity),
            ) +
            layer[index] / 2
          : -Infinity;
      const lands = position[1] <= ground;
      const turns = lands || laws.seen(position[0], position[1], position[2]);
      if (turns) {
        // A turn by θ about an axis a, from q: cos(θ/2)·q + sin(θ/2)·(a·q)
        const r = index * 4;
        const c = tumble.cos[i];
        const n = tumble.sin[i];
        q[0] = c * this.start[s + 3] + n * this.turn[r];
        q[1] = c * this.start[s + 4] + n * this.turn[r + 1];
        q[2] = c * this.start[s + 5] + n * this.turn[r + 2];
        q[3] = c * this.start[s + 6] + n * this.turn[r + 3];
      }
      if (lands) {
        position[1] = ground;
        layFlat(q, rows.random);
        this.listed[index] = 0;
        rest.lay(index, position, q);
        moved(index);
        continue;
      }
      pose[s] = position[0];
      pose[s + 1] = position[1];
      pose[s + 2] = position[2];
      if (turns) {
        pose[s + 3] = q[0];
        pose[s + 4] = q[1];
        pose[s + 5] = q[2];
        pose[s + 6] = q[3];
      }
      this.grid.put(index, position[0], position[1], position[2]);
      moved(index);
      flying[kept++] = index;
    }
    flying.length = kept;
    this.grid.trim();
  }

  // Drops what no longer flies from `flying`, in the order the props lie in memory: how many do
  private listFlying(): number {
    const { flying } = this;
    let count = 0;
    for (const index of flying) {
      if (this.has(index)) flying[count++] = index;
      else this.listed[index] = 0;
    }
    flying.length = count;
    if (this.tookOff) {
      flying.sort(byIndex);
      this.tookOff = false;
    }
    return count;
  }

  private grow(room: number): void {
    this.batch = flightBatch(room);
    this.tumble = tumbleBatch(room);
    this.slotOf = new Int32Array(room);
  }

  // A character stands in the way of what flies as its capsule, but of what a blow still carries
  private meetCapsules({ world, field, dt }: PropStep): void {
    const velocity: Vec3 = [0, 0, 0];
    const free = (index: number) => field.struck[index] === 0;
    world.capsules((from, to, halfHeight, radius) => {
      for (let k = 0; k < 3; k++) velocity[k] = (to[k] - from[k]) / dt;
      const reach = radius + field.reach / 2;
      this.meetCapsule(to, velocity, halfHeight, reach, LEAF_RESTITUTION, free);
    });
  }

  /**
   * The flying props among those `free` holds that an upright capsule at `center`, `halfHeight`
   * and `radius` (world units; `radius` with what a prop reaches from its own center), moving at
   * `velocity`, has come to overlap are put out of it, and what each moves into it at is turned
   * back by `restitution`: the contact of a point with a moving wall. A ballistic one flies on
   * from there through the air.
   */
  meetCapsule(
    center: Vec3,
    velocity: ArrayLike<number>,
    halfHeight: number,
    radius: number,
    restitution: number,
    free: (index: number) => boolean,
  ): void {
    const { pose: p, velocity: own } = this.rows;
    this.inScope(this.where.clear().sphere(center[0], center[1], center[2], radius), (index) => {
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
      const thrown = this.ballistic[index] === 1;
      this.endThrow(index);
      const push = radius - out;
      p[s] += nx * push;
      p[s + 1] += ny * push;
      p[s + 2] += nz * push;
      const closing =
        (own[v] - velocity[0]) * nx +
        (own[v + 1] - velocity[1]) * ny +
        (own[v + 2] - velocity[2]) * nz;
      if (closing < 0) {
        const turned = (1 + restitution) * closing;
        own[v] -= turned * nx;
        own[v + 1] -= turned * ny;
        own[v + 2] -= turned * nz;
      }
      this.grid.put(index, p[s], p[s + 1], p[s + 2]);
      if (thrown) this.launch(index, this.floor[index], false);
    });
  }
}

function flightBatch(room: number): FlightBatch {
  return {
    count: 0,
    index: new Int32Array(room),
    position: new Float64Array(room * 3),
    velocity: new Float32Array(room * 3),
  };
}

function tumbleBatch(room: number): TumbleBatch {
  return {
    count: 0,
    age: new Float32Array(room),
    rate: new Float32Array(room),
    cos: new Float32Array(room),
    sin: new Float32Array(room),
  };
}

function heldBatch(room: number): HeldBatch {
  return {
    count: 0,
    index: new Int32Array(room),
    position: new Float64Array(room * 3),
    gained: new Float32Array(room * 3),
    rate: new Float32Array(room),
  };
}
