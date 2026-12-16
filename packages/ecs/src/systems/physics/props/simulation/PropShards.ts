import { Physics } from '@physics';
import { vec3 } from 'gl-matrix';
import { Scope } from '../../../../core/spatial/Scope';
import type { Vec3 } from '../../../../types/types';
import { ParticleRandom } from '../../../rendering/particles/random';
import { BoxContacts, PLANE } from './boxContacts';
import { type PropFacts, type PropSweep, WAKE_TURBULENCE } from '../facts/facts';
import { FieldRows, type HeldBatch } from '../models/fieldRows';
import { type FlightBatch, PropFlight } from '../models/flight';
import { kickVelocity } from '../facts/kick';
import type { PropModels } from '../models/models';
import type { ShardSettings } from '../protocol';
import { STEP } from '../protocol';
import type { PropField, PropWorld } from './PropWorld';

const DOWN: Vec3 = [0, -1, 0];
const CONTACT: Physics.Contact.BoxContact = { restitution: 0.2, soft: 0.5, friction: 0.6 };
// A shard rolling on the ground loses its spin at this rate, a second⁻¹
const ROLLING = 6;
// m/s and radians a second: one on the ground slower than this, for so many seconds, lies still
const STILL_SPEED = 0.15;
const STILL_SPIN = 1.5;
const STILL_FOR = 0.2;
// Seconds of its flight a shard looks ahead for what it runs into
const AHEAD = 0.1;
// A shard goes over its last so many seconds, shrinking, and the first this share of its field's
// life in: they go one by one, not all at once
const SHRINK = 0.4;
const FIRST_GONE = 0.6;
// Of a blade's push, how far off a shard's middle it acts, in its mean half extent
const OFF_CENTER = 0.3;
const MOST_SPIN = 25;

/**
 * The shards of one broken body, structure of arrays, `awake` slots first. A slot's shard moves
 * to another when it or another falls asleep, wakes or goes.
 */
export class ShardBatch implements Physics.Contact.BoxBodies {
  // Those there are: the awake ones, then the ones lying still
  total = 0;
  awake = 0;
  age = 0;
  readonly lifetime: number;
  readonly spentStrike: number | undefined;
  readonly index: Int32Array;
  readonly position: Float64Array;
  readonly velocity: Float32Array;
  readonly rotation: Float32Array;
  readonly spin: Float32Array;
  readonly half: Float32Array;
  // The surface under each and the one ahead of it, a normal of 0 for none
  readonly under: Float32Array;
  readonly ahead: Float32Array;
  // How far each may go before it looks for surfaces again
  readonly clear: Float32Array;
  // Seconds each has lain still, and the age it is gone at
  readonly still: Float32Array;
  readonly ends: Float32Array;
  // The box they all lie in
  readonly low: [number, number, number] = [Infinity, Infinity, Infinity];
  readonly high: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  // By prop: the kilograms it has at its whole size
  readonly masses: Float32Array;
  // By prop: its slot, -1 once it is gone
  private readonly slotOf: Int32Array;

  /** The shards of `table` in a world of `unit` units a metre. */
  constructor(
    { lifetime, spentStrike, table }: ShardSettings,
    unit: number,
    random: ParticleRandom,
  ) {
    const { count } = table;
    this.lifetime = lifetime;
    this.spentStrike = spentStrike;
    this.total = count;
    this.awake = count;
    this.index = Int32Array.from({ length: count }, (_, i) => i);
    this.slotOf = this.index.slice();
    this.position = Float64Array.from(table.positions);
    this.velocity = table.velocities.slice();
    this.rotation = table.rotations.slice();
    this.spin = table.spins.slice();
    this.half = table.halfExtents.map((half) => half * unit);
    this.masses = table.masses;
    this.under = new Float32Array(PLANE * count);
    this.ahead = new Float32Array(PLANE * count);
    this.clear = new Float32Array(count);
    this.still = new Float32Array(count);
    this.ends = this.still.map(() => lifetime * (FIRST_GONE + (1 - FIRST_GONE) * random.next()));
  }

  isThere(index: number): boolean {
    return this.slotOf[index] >= 0;
  }

  isAwake(index: number): boolean {
    const slot = this.slotOf[index];
    return slot >= 0 && slot < this.awake;
  }

  sleep(slot: number): void {
    this.velocity.fill(0, 3 * slot, 3 * slot + 3);
    this.spin.fill(0, 3 * slot, 3 * slot + 3);
    this.swap(slot, --this.awake);
  }

  /** Wakes the shard at `slot`: the slot it has from then on. */
  wake(slot: number): number {
    this.still[slot] = 0;
    this.clear[slot] = 0;
    if (slot < this.awake) return slot;
    this.swap(slot, this.awake);
    return this.awake++;
  }

  /** Takes the shard at `slot` out: the slot then holds another, or none past `total`. */
  remove(slot: number): void {
    this.slotOf[this.index[slot]] = -1;
    if (slot < this.awake) {
      this.swap(slot, --this.awake);
      slot = this.awake;
    }
    this.swap(slot, --this.total);
    this.slotOf[this.index[this.total]] = -1;
  }

  /** How far a shard's faces lie from its middle on the mean, world units. */
  reach(slot: number): number {
    const h = this.half;
    return Math.cbrt(h[3 * slot] * h[3 * slot + 1] * h[3 * slot + 2]);
  }

  private swap(a: number, b: number): void {
    if (a === b) return;
    swap(this.index, a, b, 1);
    this.slotOf[this.index[a]] = a;
    this.slotOf[this.index[b]] = b;
    swap(this.position, a, b, 3);
    swap(this.velocity, a, b, 3);
    swap(this.rotation, a, b, 4);
    swap(this.spin, a, b, 3);
    swap(this.half, a, b, 3);
    swap(this.under, a, b, PLANE);
    swap(this.ahead, a, b, PLANE);
    swap(this.clear, a, b, 1);
    swap(this.still, a, b, 1);
    swap(this.ends, a, b, 1);
  }
}

function swap(of: Float64Array | Float32Array | Int32Array, a: number, b: number, size: number) {
  for (let k = 0; k < size; k++) {
    const kept = of[a * size + k];
    of[a * size + k] = of[b * size + k];
    of[b * size + k] = kept;
  }
}

/**
 * The shards of the broken bodies: thousands of boxes that start out packed into the body they
 * were, which as bodies of rapier's cost far more than a step has. They go through each other and
 * the other props, and each is a box of its own otherwise: it flies in the air that moves every
 * prop (PropFlight), tumbles, meets the static world as the planes a ray finds under it and ahead
 * of it (BoxContacts), and is thrown by blades, kicks, characters and force
 * fields. One lying still costs nothing until something reaches it. Over the end of their
 * field's life they shrink away one by one.
 */
export class PropShards {
  private readonly flight: PropFlight;
  private readonly contacts: BoxContacts;
  private readonly sampler: FieldRows;
  // By slot: whether it touched a surface in the step at hand; of one lying still, whether the air
  // may move it (1) and does (2); and the air's velocity there
  private touched = new Uint8Array(0);
  private stirredSlots = new Uint8Array(0);
  private airs = new Float32Array(0);
  // The slots the air is asked at
  private slots = new Int32Array(0);
  private readonly random = new ParticleRandom(0x5a4d);
  private readonly batch: FlightBatch = {
    count: 0,
    index: new Int32Array(0),
    position: new Float64Array(0),
    velocity: new Float32Array(0),
  };
  private readonly held: HeldBatch = {
    count: 0,
    index: new Int32Array(0),
    position: new Float64Array(0),
    gained: new Float32Array(0),
    rate: new Float32Array(0),
  };
  private readonly stirred = new Scope();
  private readonly gained = new Float32Array(3);
  private readonly at: Vec3 = [0, 0, 0];
  private readonly toward: Vec3 = [0, 0, 0];
  private readonly swirl = vec3.create();
  private readonly written = new Float32Array(7);

  constructor(private readonly world: PropWorld) {
    this.flight = new PropFlight(world.kernels);
    this.contacts = new BoxContacts(world.kernels);
    this.sampler = new FieldRows(world.kernels);
  }

  /** Moves every field's shards on by `deltaTime` under what acts on them, and writes their poses. */
  update(facts: PropFacts, models: PropModels, deltaTime: number): void {
    for (const field of this.world.fields.values()) {
      const { shards } = field;
      if (!shards || shards.total === 0) continue;
      for (const kick of facts.kicks) this.kick(field, shards, kick);
      if (!(deltaTime > 0)) continue;
      for (const sweep of facts.sweeps) this.cut(field, shards, sweep, models);
      this.stir(facts, models, field, shards);
      const steps = Math.ceil(deltaTime / STEP - 1e-6);
      const dt = deltaTime / steps;
      for (let i = 0; i < steps; i++) {
        this.hold(facts, shards, dt);
        this.fly(facts, models, field, shards, dt);
        this.meet(field, shards, dt);
      }
      this.push(field, shards, deltaTime);
      this.settle(field, shards);
      shards.age += deltaTime;
      this.write(field, shards);
    }
  }

  // The shards a kick reaches gain its velocity
  private kick(field: PropField, shards: ShardBatch, kick: PropFacts['kicks'][number]): void {
    const [low, high] = Physics.Volume.bounds(kick.region);
    if (!overlaps(shards, low, high)) return;
    const { position, velocity } = shards;
    const { at, gained } = this;
    for (let slot = 0; slot < shards.total; slot++) {
      const a = 3 * slot;
      at[0] = position[a];
      at[1] = position[a + 1];
      at[2] = position[a + 2];
      if (!Physics.Volume.contains(kick.region, at)) continue;
      // The ground throws what rests on it, not what goes by over it
      if (kick.jolt && slot < shards.awake) continue;
      const to = this.rouse(field, shards, slot);
      kickVelocity(gained, 0, kick, this.random, at);
      for (let k = 0; k < 3; k++) velocity[3 * to + k] += gained[k];
      this.tumble(shards, to);
    }
  }

  // A blade strikes each shard it passes through once a strike, but for the strike that broke
  // their body: that one has given its momentum up
  private cut(field: PropField, shards: ShardBatch, sweep: PropSweep, models: PropModels): void {
    if (sweep.strike === shards.spentStrike) return;
    const { center, bound, radius, hits } = sweep;
    const r = bound + radius;
    const low: Vec3 = [center[0] - r, center[1] - r, center[2] - r];
    const high: Vec3 = [center[0] + r, center[1] + r, center[2] + r];
    if (!overlaps(shards, low, high)) return;
    const { position, velocity } = shards;
    const { at, gained } = this;
    for (let slot = 0; slot < shards.total; slot++) {
      const a = 3 * slot;
      at[0] = position[a];
      at[1] = position[a + 1];
      at[2] = position[a + 2];
      if (!sweep.meets(at, shards.reach(slot))) continue;
      // Bodies' handles are not negative: the two never take each other's place in `hits`
      const key = -(field.id * 2 ** 20 + shards.index[slot] + 1);
      if (hits.has(key)) continue;
      hits.add(key);
      const to = this.rouse(field, shards, slot);
      const b = 3 * to;
      gained.set(velocity.subarray(b, b + 3));
      models.at(at).strike(gained, 0, sweep, at, field.masses[shards.index[to]], field.unit);
      velocity.set(gained, b);
      this.tumble(shards, to);
    }
  }

  // Sets a shard turning as a push off its middle would, by how fast it was thrown
  private tumble(shards: ShardBatch, slot: number): void {
    const { velocity, spin } = shards;
    const a = 3 * slot;
    const speed = Math.hypot(velocity[a], velocity[a + 1], velocity[a + 2]);
    const most = Math.min(MOST_SPIN, (OFF_CENTER * speed) / shards.reach(slot));
    for (let k = 0; k < 3; k++) spin[a + k] += (2 * this.random.next() - 1) * most;
  }

  // Wakes the shards lying still where the air moves hard enough to slide them
  private stir(facts: PropFacts, models: PropModels, field: PropField, shards: ShardBatch): void {
    if (shards.awake === shards.total) return;
    const held = CONTACT.friction * Physics.const.GRAVITY * field.unit;
    // The lightest for its size of any shard there: what air moves it
    let lightest = 0;
    for (let slot = shards.awake; slot < shards.total; slot++) {
      lightest = Math.max(lightest, this.dragOf(field, shards.index[slot]));
    }
    const least = Math.sqrt(held / lightest);
    const { stirred, at } = this;
    if (!models.mayReach(least)) return;
    models.stirs(least, stirred.clear());
    const { position, awake, total } = shards;
    const { bounds } = stirred;
    const reached = this.reserve(total).stirredSlots;
    reached.fill(0, awake, total);
    for (let box = 0; box < bounds.length; box += 6) {
      const low = bounds.slice(box, box + 3) as Vec3;
      const high = bounds.slice(box + 3, box + 6) as Vec3;
      if (!overlaps(shards, low, high)) continue;
      for (let slot = awake; slot < total; slot++) {
        const a = 3 * slot;
        const x = position[a];
        const y = position[a + 1];
        const z = position[a + 2];
        if (x < low[0] || x > high[0] || y < low[1] || y > high[1]) continue;
        if (z >= low[2] && z <= high[2]) reached[slot] = 1;
      }
    }
    const { airs, slots } = this;
    const eddies = facts.eddies(field.unit);
    for (const model of models.simulated ? [models.simple, models.simulated] : [models.simple]) {
      let count = 0;
      for (let slot = awake; slot < total; slot++) {
        if (!reached[slot]) continue;
        for (let k = 0; k < 3; k++) at[k] = position[3 * slot + k];
        if (models.at(at) === model && model.air.mayReach(least, at)) slots[count++] = slot;
      }
      if (count === 0) continue;
      model.air.velocities(airs, position, slots, count, WAKE_TURBULENCE, eddies, this.swirl);
      for (let i = 0; i < count; i++) {
        const slot = slots[i];
        const drag = this.dragOf(field, shards.index[slot]) * squared(airs, 3 * slot);
        reached[slot] = drag > held ? 2 : 1;
      }
    }
    // Upward: one waking takes the first still slot, and what lay there the slot it leaves behind
    for (let slot = awake; slot < total; slot++) {
      if (reached[slot] === 2) this.rouse(field, shards, slot);
    }
  }

  private reserve(slots: number): this {
    if (this.touched.length < slots) {
      this.held.gained = new Float32Array(3 * slots);
      this.held.rate = new Float32Array(slots);
      this.touched = new Uint8Array(slots);
      this.stirredSlots = new Uint8Array(slots);
      this.slots = new Int32Array(slots);
      this.airs = new Float32Array(3 * slots);
    }
    return this;
  }

  private dragOf(field: PropField, index: number): number {
    return Physics.const.AIR_DENSITY * field.drags[2 * index];
  }

  // The force fields accelerate what they reach and damp its motion
  private hold(facts: PropFacts, shards: ShardBatch, dt: number): void {
    const sum = facts.field;
    if (sum.sources.length === 0) return;
    if (!sum.bounds.some(([low, high]) => overlaps(shards, low, high))) return;
    const { total, velocity } = shards;
    const { gained, rate } = this.reserve(total).held;
    const { held } = this;
    held.count = total;
    held.index = shards.index;
    held.position = shards.position;
    this.sampler.sample(sum, held);
    // Upward: one waking changes places with a still one before it, looked at already
    for (let slot = 0; slot < total; slot++) {
      const a = 3 * slot;
      if (gained[a] === 0 && gained[a + 1] === 0 && gained[a + 2] === 0) continue;
      const to = shards.wake(slot);
      const kept = Math.exp(-rate[slot] * dt);
      for (let k = 0; k < 3; k++) {
        velocity[3 * to + k] = (velocity[3 * to + k] + gained[a + k] * dt) * kept;
      }
    }
  }

  // Through the air, turning
  private fly(
    facts: PropFacts,
    models: PropModels,
    field: PropField,
    shards: ShardBatch,
    dt: number,
  ): void {
    const { batch } = this;
    batch.count = shards.awake;
    batch.index = shards.index;
    batch.position = shards.position;
    batch.velocity = shards.velocity;
    this.flight.step(facts, models, field, batch, dt);
    const { rotation, spin } = shards;
    for (let slot = 0; slot < shards.awake; slot++) {
      const q = 4 * slot;
      const s = 3 * slot;
      const x = rotation[q];
      const y = rotation[q + 1];
      const z = rotation[q + 2];
      const w = rotation[q + 3];
      const a = (spin[s] * dt) / 2;
      const b = (spin[s + 1] * dt) / 2;
      const c = (spin[s + 2] * dt) / 2;
      const nx = x + a * w + b * z - c * y;
      const ny = y + b * w + c * x - a * z;
      const nz = z + c * w + a * y - b * x;
      const nw = w - a * x - b * y - c * z;
      const unit = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
      rotation[q] = nx * unit;
      rotation[q + 1] = ny * unit;
      rotation[q + 2] = nz * unit;
      rotation[q + 3] = nw * unit;
    }
  }

  // Against the surfaces they run into
  private meet(field: PropField, shards: ShardBatch, dt: number): void {
    const { velocity, spin, clear, still, under, ahead, awake } = shards;
    const unit = field.unit;
    for (let slot = 0; slot < awake; slot++) {
      const speed = Math.sqrt(squared(velocity, 3 * slot));
      clear[slot] -= speed * dt;
      if (clear[slot] <= 0) this.look(field, shards, slot, speed, dt);
    }
    const touched = this.reserve(awake).touched.fill(0, 0, awake);
    const contact = { ...CONTACT, soft: CONTACT.soft * unit };
    this.contacts.meet(shards, under, awake, contact, touched);
    this.contacts.meet(shards, ahead, awake, contact, touched);
    const rolled = Math.exp(-ROLLING * dt);
    const stillSpeed = (STILL_SPEED * unit) ** 2;
    for (let slot = 0; slot < awake; slot++) {
      if (!touched[slot]) {
        still[slot] = 0;
        continue;
      }
      const a = 3 * slot;
      for (let k = 0; k < 3; k++) spin[a + k] *= rolled;
      const slow = squared(velocity, a) < stillSpeed && squared(spin, a) < STILL_SPIN * STILL_SPIN;
      still[slot] = slow ? still[slot] + dt : 0;
    }
  }

  // The surfaces a shard may meet before it looks again: the one under it, and the one its
  // motion takes it to
  private look(
    field: PropField,
    shards: ShardBatch,
    slot: number,
    speed: number,
    dt: number,
  ): void {
    const { position, velocity, half, under, ahead, clear } = shards;
    const a = 3 * slot;
    const size = Math.hypot(half[a], half[a + 1], half[a + 2]);
    const travel = Math.max(speed * AHEAD, size);
    clear[slot] = travel;
    const { at, toward } = this;
    for (let k = 0; k < 3; k++) at[k] = position[a + k];
    // From above it: a body's foot may have had it a little in the ground. And as far down as
    // its fall may take it
    const above = size + speed * dt;
    const fall = travel + speed * dt;
    at[1] += above;
    setPlane(under, slot, this.world.castGround(at, DOWN, above + fall + size));
    at[1] -= above;
    if (speed > 0) {
      // From where it was a step ago, which was clear of whatever it is in now
      for (let k = 0; k < 3; k++) {
        toward[k] = velocity[a + k] / speed;
        at[k] -= toward[k] * speed * dt;
      }
      setPlane(ahead, slot, this.world.castGround(at, toward, fall + speed * dt + size));
      // One surface is met once
      if (samePlane(under, ahead, slot)) setPlane(ahead, slot, undefined);
    } else {
      setPlane(ahead, slot, undefined);
    }
  }

  // A character carries along the shards it walks into
  private push(field: PropField, shards: ShardBatch, deltaTime: number): void {
    this.world.capsules((from, to, halfHeight, radius) => {
      const most = halfHeight + radius;
      const low: Vec3 = [to[0] - radius, to[1] - most, to[2] - radius];
      const high: Vec3 = [to[0] + radius, to[1] + most, to[2] + radius];
      if (!overlaps(shards, low, high)) return;
      const { position, velocity } = shards;
      const vx = (to[0] - from[0]) / deltaTime;
      const vz = (to[2] - from[2]) / deltaTime;
      for (let slot = 0; slot < shards.total; slot++) {
        const a = 3 * slot;
        if (Math.abs(position[a + 1] - to[1]) > most) continue;
        const dx = position[a] - to[0];
        const dz = position[a + 2] - to[2];
        const within = radius + shards.reach(slot);
        const distance = Math.hypot(dx, dz);
        if (distance >= within || distance === 0) continue;
        const nx = dx / distance;
        const nz = dz / distance;
        const closing = (vx - velocity[a]) * nx + (vz - velocity[a + 2]) * nz;
        if (!(closing > 0)) continue;
        const b = 3 * this.rouse(field, shards, slot);
        velocity[b] += closing * nx;
        velocity[b + 2] += closing * nz;
      }
    });
  }

  private rouse(field: PropField, shards: ShardBatch, slot: number): number {
    if (slot >= shards.awake) field.rebodied.push(shards.index[slot]);
    return shards.wake(slot);
  }

  private settle(field: PropField, shards: ShardBatch): void {
    // Its last pose is written with it asleep already: the write below goes by the awake
    for (let slot = shards.awake - 1; slot >= 0; slot--) {
      if (shards.still[slot] < STILL_FOR) continue;
      const index = shards.index[slot];
      this.pose(field, shards, slot);
      shards.sleep(slot);
      field.rebodied.push(index);
    }
  }

  // The poses of those that moved or shrank, and the box they all lie in
  private write(field: PropField, shards: ShardBatch): void {
    const { age, ends, index, position, low, high } = shards;
    if (age > FIRST_GONE * shards.lifetime - SHRINK) {
      for (let slot = shards.total - 1; slot >= 0; slot--) {
        const left = (ends[slot] - age) / SHRINK;
        if (left >= 1) continue;
        const prop = index[slot];
        if (left > 0) {
          const by = left / field.drawnAt(prop);
          for (let k = 0; k < 3; k++) shards.half[3 * slot + k] *= by;
          field.shrink(prop, left);
          if (slot >= shards.awake) this.pose(field, shards, slot);
          continue;
        }
        field.clear(prop);
        field.rebodied.push(prop);
        shards.remove(slot);
      }
    }
    low.fill(Infinity);
    high.fill(-Infinity);
    for (let slot = 0; slot < shards.total; slot++) {
      for (let k = 0; k < 3; k++) {
        const at = position[3 * slot + k];
        if (at < low[k]) low[k] = at;
        if (at > high[k]) high[k] = at;
      }
      if (slot < shards.awake) this.pose(field, shards, slot);
    }
  }

  private pose(field: PropField, { index, position, rotation }: ShardBatch, slot: number): void {
    const { written } = this;
    for (let k = 0; k < 3; k++) written[k] = position[3 * slot + k];
    for (let k = 0; k < 4; k++) written[3 + k] = rotation[4 * slot + k];
    field.write(index[slot], written, 0);
  }
}

// The squared length of the three numbers at `at`
function squared(of: Float32Array, at: number): number {
  return of[at] * of[at] + of[at + 1] * of[at + 1] + of[at + 2] * of[at + 2];
}

// Whether the two planes at `slot` are one, to a thousandth of a world unit
function samePlane(a: Float32Array, b: Float32Array, slot: number): boolean {
  const p = PLANE * slot;
  for (let k = 0; k < PLANE; k++) if (Math.abs(a[p + k] - b[p + k]) > 1e-3) return false;
  return true;
}

function setPlane(
  planes: Float32Array,
  slot: number,
  hit: { point: Vec3; normal: Vec3 } | undefined,
): void {
  const p = PLANE * slot;
  if (!hit) {
    planes.fill(0, p, p + PLANE);
    return;
  }
  const { point, normal } = hit;
  planes.set(normal, p);
  planes[p + 3] = point[0] * normal[0] + point[1] * normal[1] + point[2] * normal[2];
}

function overlaps({ low, high }: ShardBatch, from: ArrayLike<number>, to: ArrayLike<number>) {
  for (let k = 0; k < 3; k++) if (low[k] > to[k] || high[k] < from[k]) return false;
  return true;
}
