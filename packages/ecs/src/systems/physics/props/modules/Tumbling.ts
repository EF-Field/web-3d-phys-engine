import { Physics } from '@physics';
import { vec3 } from 'gl-matrix';
import type { Scope } from '../../../../core/spatial/Scope';
import type { Vec3 } from '../../../../types/types';
import type { PropSweep } from '../facts/facts';
import { kickVelocity } from '../facts/kick';
import { PLANE } from '../models/boxContacts';
import type { HeldBatch } from '../models/fieldRows';
import type { FlightBatch } from '../models/flight';
import { type KickInput, PropState, STEP } from '../protocol';
import type { FreeRole, PropHolder, PropModule, PropRoles, PropStep } from './PropModule';
import type { PropRows } from './PropRows';
import { firstStruck, STRUCK_IMMUNE } from './shared/blows';
import { closing, Extent, meanHalf, SOLID_CONTACT } from './shared/solid';

const DOWN: Vec3 = [0, -1, 0];
// One rolling on the ground loses its spin at this rate, a second⁻¹
const ROLLING = 6;
// m/s and radians a second: one on the ground slower than this, for so many seconds, lies still
const STILL_SPEED = 0.15;
const STILL_SPIN = 1.5;
const STILL_FOR = 0.2;
// Seconds of its flight one looks ahead for what it runs into
const AHEAD = 0.1;
// Of the push that throws one, how far off its middle it acts, in its mean half extent
const OFF_CENTER = 0.3;
const MOST_SPIN = 25;

/**
 * The props in free motion as solid boxes, without bodies: thousands at once, which as bodies of
 * rapier's would cost far more than a step has. They go through each other and the other props,
 * and each is a box of its own otherwise: it flies in the air that moves every prop (PropFlight),
 * turns, meets the static world as the planes a ray finds under it and ahead of it (BoxContacts),
 * and is thrown by blades, kicks, characters and force fields. One that has come to a stop goes
 * to rest.
 *
 * What is here is kept packed, a slot a prop, the first `count` of each column: where they are
 * and how they move is theirs while a call goes on, and in the rows as it ends.
 */
export class Tumbling
  implements PropModule, PropHolder, FreeRole, Physics.Contact.BoxBodies, FlightBatch
{
  readonly state = PropState.MOVING;
  private readonly id: number;
  count = 0;
  readonly index: Int32Array;
  readonly position: Float64Array;
  readonly velocity: Float32Array;
  readonly rotation: Float32Array;
  readonly spin: Float32Array;
  readonly half: Float32Array;
  // The surface under each and the one ahead of it, a normal of 0 for none
  private readonly under: Float32Array;
  private readonly ahead: Float32Array;
  // How far each may go before it looks for surfaces again, among the statics as they were at
  // `staticsSeen` (PropWorld)
  private readonly clear: Float32Array;
  private staticsSeen = 0;
  // Its speed as the step at hand began
  private readonly speedWas: Float32Array;
  // Seconds each has lain still, and whether it touched a surface in the step at hand
  private readonly still: Float32Array;
  private readonly touched: Uint8Array;
  // Every column with how many numbers a slot has in it
  private readonly columns: readonly (readonly [Float64Array | Float32Array, number])[];
  // By prop: its slot, and when what it was with was struck by a blow that set it free (hit)
  private readonly slotOf: Int32Array;
  private readonly struckAt: Float32Array;
  // About them as the last call left them, and those that came since
  private readonly extent = new Extent();
  private readonly held: HeldBatch;
  private readonly at: Vec3 = [0, 0, 0];
  private readonly toward: Vec3 = [0, 0, 0];
  private readonly gained = new Float32Array(3);

  constructor(
    private readonly rows: PropRows,
    private readonly roles: PropRoles,
  ) {
    const { count } = rows;
    this.id = rows.enrol(this);
    this.index = new Int32Array(count);
    this.position = new Float64Array(3 * count);
    this.velocity = new Float32Array(3 * count);
    this.rotation = new Float32Array(4 * count);
    this.spin = new Float32Array(3 * count);
    this.half = new Float32Array(3 * count);
    this.under = new Float32Array(PLANE * count);
    this.ahead = new Float32Array(PLANE * count);
    this.clear = new Float32Array(count);
    this.speedWas = new Float32Array(count);
    this.still = new Float32Array(count);
    this.touched = new Uint8Array(count);
    this.columns = [
      [this.position, 3],
      [this.velocity, 3],
      [this.rotation, 4],
      [this.spin, 3],
      [this.half, 3],
      [this.under, PLANE],
      [this.ahead, PLANE],
      [this.clear, 1],
      [this.still, 1],
    ];
    this.slotOf = new Int32Array(count);
    this.struckAt = new Float32Array(count).fill(-Infinity);
    this.held = {
      count: 0,
      index: this.index,
      position: this.position,
      gained: new Float32Array(0),
      rate: new Float32Array(0),
    };
  }

  get size(): number {
    return this.count;
  }

  /** Without a spin of its own one turns as a push off its middle would have it, by its speed. */
  take(index: number, _ground: number, _ballistic?: boolean, spin?: ArrayLike<number>): void {
    const { rows } = this;
    const slot = rows.in(index, this.id) ? this.slotOf[index] : this.count++;
    this.index[slot] = index;
    this.slotOf[index] = slot;
    for (let k = 0; k < 3; k++) {
      this.position[3 * slot + k] = rows.pose[7 * index + k];
      this.velocity[3 * slot + k] = rows.velocity[3 * index + k];
      this.half[3 * slot + k] = rows.halves[3 * index + k];
      this.spin[3 * slot + k] = spin ? spin[k] : 0;
    }
    for (let k = 0; k < 4; k++) this.rotation[4 * slot + k] = rows.pose[7 * index + 3 + k];
    this.stir(slot);
    if (!spin) this.tumble(slot);
    this.extent.add(this.position, 3 * slot);
    rows.give(index, this.id);
  }

  // The last takes its place
  release(index: number): void {
    const slot = this.slotOf[index];
    const last = --this.count;
    if (slot === last) return;
    this.index[slot] = this.index[last];
    this.slotOf[this.index[slot]] = slot;
    for (const [column, size] of this.columns) {
      column.copyWithin(size * slot, size * last, size * last + size);
    }
  }

  resized(index: number): void {
    this.half.set(this.rows.halves.subarray(3 * index, 3 * index + 3), 3 * this.slotOf[index]);
  }

  hit(index: number): void {
    this.struckAt[index] = this.rows.time;
  }

  within({ bounds }: Scope, visit: (index: number, velocity: vec3) => void): void {
    const { position, velocity } = this;
    const now = vec3.create();
    const inside = (a: number) => {
      for (let box = 0; box < bounds.length; box += 6) {
        let k = 0;
        while (
          k < 3 &&
          position[a + k] >= bounds[box + k] &&
          position[a + k] <= bounds[box + 3 + k]
        )
          k++;
        if (k === 3) return true;
      }
      return false;
    };
    // From the last down, whatever `visit` does to the one it is told of
    for (let slot = this.count - 1; slot >= 0; slot--) {
      const a = 3 * slot;
      if (!inside(a)) continue;
      vec3.set(now, velocity[a], velocity[a + 1], velocity[a + 2]);
      visit(this.index[slot], now);
    }
  }

  // Something has moved one: it lies still no more, and looks for surfaces anew
  private stir(slot: number): void {
    this.still[slot] = 0;
    this.clear[slot] = 0;
  }

  // Sets one turning as a push off its middle would, by how fast it was thrown
  private tumble(slot: number): void {
    const { velocity, spin, half } = this;
    const speed = Math.sqrt(squared(velocity, 3 * slot));
    if (speed === 0) return;
    const most = Math.min(MOST_SPIN, (OFF_CENTER * speed) / meanHalf(half, slot));
    for (let k = 0; k < 3; k++) spin[3 * slot + k] += (2 * this.rows.random() - 1) * most;
  }

  private placeOf(slot: number): Vec3 {
    const { at, position } = this;
    for (let k = 0; k < 3; k++) at[k] = position[3 * slot + k];
    return at;
  }

  /** Those in the region gain the kick's velocity. */
  kick({ random }: PropStep, kick: KickInput): void {
    // The ground throws what rests on it, not what goes by over it
    if (kick.jolt) return;
    const [low, high] = Physics.Volume.bounds(kick.region);
    if (!this.extent.meets(low, high)) return;
    const { velocity, gained } = this;
    for (let slot = 0; slot < this.count; slot++) {
      const at = this.placeOf(slot);
      if (!Physics.Volume.contains(kick.region, at)) continue;
      this.stir(slot);
      kickVelocity(gained, 0, kick, random, at);
      for (let k = 0; k < 3; k++) velocity[3 * slot + k] += gained[k];
      this.tumble(slot);
    }
  }

  strike({ models, field }: PropStep, sweep: PropSweep): void {
    const { center, bound, radius } = sweep;
    if (!this.extent.meetsAbout(center, bound + radius)) return;
    const { velocity, struckAt, rows } = this;
    for (let slot = 0; slot < this.count; slot++) {
      const at = this.placeOf(slot);
      const index = this.index[slot];
      if (!sweep.meets(at, meanHalf(this.half, slot))) continue;
      if (rows.time - struckAt[index] < STRUCK_IMMUNE) continue;
      if (!firstStruck(sweep, field, index)) continue;
      this.stir(slot);
      models.at(at).strike(velocity, 3 * slot, sweep, at, field.masses[index], field.unit);
      this.tumble(slot);
    }
  }

  move(step: PropStep): void {
    if (this.count === 0) return;
    const { dt, facts, models, field, flight } = step;
    flight.sense(facts, models, field, this);
    // A box turns and is met by walls too fast for a call's time at once
    const steps = Math.ceil(dt / STEP - 1e-6);
    for (let i = 0; i < steps; i++) {
      this.draw(step, dt / steps);
      this.fly(step, dt / steps);
      this.meet(step, dt / steps);
    }
    this.carry(step);
  }

  // The force fields accelerate what they reach and damp its motion
  private draw({ facts, sampler }: PropStep, dt: number): void {
    const { held, velocity, count, extent } = this;
    const sum = facts.field;
    if (sum.sources.length === 0) return;
    if (!sum.bounds.some(([low, high]) => extent.meets(low, high))) return;
    if (held.rate.length < count) {
      held.gained = new Float32Array(3 * this.index.length);
      held.rate = new Float32Array(this.index.length);
    }
    held.count = count;
    sampler.sample(sum, held);
    const { gained, rate } = held;
    for (let slot = 0; slot < count; slot++) {
      const a = 3 * slot;
      if (gained[a] === 0 && gained[a + 1] === 0 && gained[a + 2] === 0) continue;
      this.stir(slot);
      const kept = Math.exp(-rate[slot] * dt);
      for (let k = 0; k < 3; k++) velocity[a + k] = (velocity[a + k] + gained[a + k] * dt) * kept;
    }
  }

  // Through the air, turning
  private fly({ field, flight }: PropStep, dt: number): void {
    const { rotation, spin, velocity, speedWas } = this;
    for (let slot = 0; slot < this.count; slot++) {
      speedWas[slot] = Math.sqrt(squared(velocity, 3 * slot));
    }
    flight.advance(field, this, dt);
    for (let slot = 0; slot < this.count; slot++) {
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
  private meet(step: PropStep, dt: number): void {
    const { velocity, spin, clear, speedWas, still, under, ahead, touched, count } = this;
    const { unit } = this.rows;
    if (this.staticsSeen !== step.world.staticsSeen) {
      this.staticsSeen = step.world.staticsSeen;
      clear.fill(0, 0, count);
    }
    for (let slot = 0; slot < count; slot++) {
      const speed = Math.sqrt(squared(velocity, 3 * slot));
      // The air slows a light one much within a step: it went no faster than at either end of it
      const went = Math.max(speed, speedWas[slot]) * dt;
      clear[slot] -= went;
      if (clear[slot] <= 0) this.look(step, slot, speed, went);
    }
    touched.fill(0, 0, count);
    const contact = { ...SOLID_CONTACT, soft: SOLID_CONTACT.soft * unit };
    step.contacts.meet(this, under, count, contact, touched);
    step.contacts.meet(this, ahead, count, contact, touched);
    const rolled = Math.exp(-ROLLING * dt);
    const stillSpeed = (STILL_SPEED * unit) ** 2;
    for (let slot = 0; slot < count; slot++) {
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

  // The surfaces one may meet before it looks again: the one under it, and the one its motion
  // takes it to. It moves at `speed`, and the step at hand took it no farther than `went`
  private look({ world }: PropStep, slot: number, speed: number, went: number): void {
    const { velocity, half, under, ahead, clear, toward } = this;
    const a = 3 * slot;
    const size = Math.hypot(half[a], half[a + 1], half[a + 2]);
    const at = this.placeOf(slot);
    const free = world.clearOf(at) - size;
    if (free > size) {
      clear[slot] = free;
      setPlane(under, slot, undefined);
      setPlane(ahead, slot, undefined);
      return;
    }
    const travel = Math.max(speed * AHEAD, size);
    clear[slot] = travel;
    // From above it: what threw it may have had it a little in the ground. And as far down as
    // its fall may take it
    const above = size + went;
    const fall = travel + went;
    at[1] += above;
    setPlane(under, slot, world.castGround(at, DOWN, above + fall + size));
    at[1] -= above;
    if (speed > 0) {
      // From where it was a step ago, which was clear of whatever it is in now
      for (let k = 0; k < 3; k++) {
        toward[k] = velocity[a + k] / speed;
        at[k] -= toward[k] * went;
      }
      setPlane(ahead, slot, world.castGround(at, toward, fall + went + size));
      // One surface is met once
      if (samePlane(under, ahead, slot)) setPlane(ahead, slot, undefined);
    } else {
      setPlane(ahead, slot, undefined);
    }
  }

  // A character carries along those it walks into
  private carry({ world, dt }: PropStep): void {
    const { position, velocity, half } = this;
    const normal: [number, number] = [0, 0];
    world.walkers(dt, (walker) => {
      for (let slot = 0; slot < this.count; slot++) {
        const a = 3 * slot;
        const reach = meanHalf(half, slot);
        const speed = closing(walker, position, a, reach, velocity[a], velocity[a + 2], normal);
        if (speed === 0) continue;
        this.stir(slot);
        velocity[a] += speed * normal[0];
        velocity[a + 2] += speed * normal[1];
      }
    });
  }

  // Those that have lain still go to rest, and the rows have where the others are
  gather({ posed }: PropStep): void {
    const { rows, index, position, velocity, rotation, extent } = this;
    for (let slot = this.count - 1; slot >= 0; slot--) {
      if (this.still[slot] < STILL_FOR) continue;
      const prop = index[slot];
      this.roles.rest.lay(prop, this.placeOf(slot), rotation.slice(4 * slot, 4 * slot + 4));
      posed(prop);
    }
    extent.clear();
    for (let slot = 0; slot < this.count; slot++) {
      const prop = index[slot];
      const s = 7 * prop;
      const a = 3 * slot;
      for (let k = 0; k < 3; k++) rows.pose[s + k] = position[a + k];
      for (let k = 0; k < 4; k++) rows.pose[s + 3 + k] = rotation[4 * slot + k];
      for (let k = 0; k < 3; k++) rows.velocity[3 * prop + k] = velocity[a + k];
      extent.add(position, a);
      posed(prop);
    }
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
