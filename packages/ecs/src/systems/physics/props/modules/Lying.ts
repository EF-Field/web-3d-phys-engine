import { Physics } from '@physics';
import { vec3 } from 'gl-matrix';
import { Scope } from '../../../../core/spatial/Scope';
import type { Vec3 } from '../../../../types/types';
import { type PropSweep, WAKE_TURBULENCE } from '../facts/facts';
import { kickVelocity } from '../facts/kick';
import type { HeldBatch } from '../models/fieldRows';
import { type KickInput, PropState } from '../protocol';
import type { PropHolder, PropModule, PropRoles, PropStep, RestRole } from './PropModule';
import type { PropRows } from './PropRows';
import { firstStruck } from './shared/blows';
import { closing, Extent, meanHalf, SOLID_CONTACT } from './shared/solid';

/**
 * The props lying each where it stopped, alone or over one another as they happen to: they make
 * no heap and hold nothing up. One costs nothing until something reaches it, and then it is free
 * again.
 */
export class Lying implements PropModule, PropHolder, RestRole {
  readonly state = PropState.ASLEEP;
  readonly crest = -Infinity;
  private readonly id: number;
  // By slot, the first `count`: which prop it is, and where
  private count = 0;
  private readonly index: Int32Array;
  private readonly position: Float64Array;
  // By prop: its slot
  private readonly slotOf: Int32Array;
  // Where they lie, or lay: it shrinks only once none does
  private readonly extent = new Extent();
  // The slots the air is asked at, whether each is one already, and the air's velocity there
  private slots = new Int32Array(0);
  private listed = new Uint8Array(0);
  private airs = new Float32Array(0);
  private readonly held: HeldBatch;
  private readonly stirred = new Scope();
  private readonly at: Vec3 = [0, 0, 0];

  constructor(
    private readonly rows: PropRows,
    private readonly roles: PropRoles,
  ) {
    const { count } = rows;
    this.id = rows.enrol(this);
    this.index = new Int32Array(count);
    this.position = new Float64Array(3 * count);
    this.slotOf = new Int32Array(count);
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

  topAt(): undefined {
    return undefined;
  }

  lay(index: number, position: Vec3, rotation: ArrayLike<number>): void {
    const { rows } = this;
    rows.pose.set(position, 7 * index);
    rows.pose.set(rotation, 7 * index + 3);
    rows.velocity.fill(0, 3 * index, 3 * index + 3);
    if (!rows.in(index, this.id)) {
      this.index[this.count] = index;
      this.slotOf[index] = this.count++;
      rows.give(index, this.id);
    }
    const a = 3 * this.slotOf[index];
    this.position.set(position, a);
    this.extent.add(position, 0);
  }

  // There is nothing to lie on but the ground it falls to
  bring(index: number, ground: number): void {
    this.rows.velocity.fill(0, 3 * index, 3 * index + 3);
    this.roles.free.take(index, ground);
  }

  under(center: Vec3 | vec3, radius: () => number, take: (index: number) => void): void {
    const { index, position } = this;
    const near: number[] = [];
    const inside = (a: number, r: number) =>
      (position[a] - center[0]) ** 2 +
        (position[a + 1] - center[1]) ** 2 +
        (position[a + 2] - center[2]) ** 2 <
      r * r;
    const reach = radius();
    for (let slot = 0; slot < this.count; slot++) {
      if (inside(3 * slot, reach)) near.push(index[slot]);
    }
    near.sort((a, b) => this.rows.pose[7 * b + 1] - this.rows.pose[7 * a + 1]);
    for (const prop of near) if (inside(3 * this.slotOf[prop], radius())) take(prop);
  }

  // The last takes its place: going through them from the last down, taking any out is safe
  release(index: number): void {
    const slot = this.slotOf[index];
    const last = --this.count;
    if (slot !== last) {
      this.index[slot] = this.index[last];
      this.slotOf[this.index[slot]] = slot;
      this.position.copyWithin(3 * slot, 3 * last, 3 * last + 3);
    }
    if (last === 0) this.extent.clear();
  }

  // Sets one free at the velocity the rows hold
  private free(index: number): void {
    const bottom = this.rows.pose[7 * index + 1] - this.rows.halves[3 * index + 1];
    this.roles.free.take(index, bottom);
  }

  private freeAtRest(slot: number): void {
    this.free(this.index[slot]);
  }

  private placeOf(slot: number): Vec3 {
    const { at, position } = this;
    for (let k = 0; k < 3; k++) at[k] = position[3 * slot + k];
    return at;
  }

  kick({ random }: PropStep, kick: KickInput): void {
    const [low, high] = Physics.Volume.bounds(kick.region);
    if (!this.extent.meets(low, high)) return;
    for (let slot = this.count - 1; slot >= 0; slot--) {
      const at = this.placeOf(slot);
      if (!Physics.Volume.contains(kick.region, at)) continue;
      const index = this.index[slot];
      kickVelocity(this.rows.velocity, 3 * index, kick, random, at);
      this.free(index);
    }
  }

  strike({ models, field }: PropStep, sweep: PropSweep): void {
    const { center, bound, radius } = sweep;
    if (!this.extent.meetsAbout(center, bound + radius)) return;
    const { halves, velocity } = this.rows;
    for (let slot = this.count - 1; slot >= 0; slot--) {
      const at = this.placeOf(slot);
      const index = this.index[slot];
      if (!sweep.meets(at, meanHalf(halves, index))) continue;
      if (!firstStruck(sweep, field, index)) continue;
      models.at(at).strike(velocity, 3 * index, sweep, at, field.masses[index], field.unit);
      this.free(index);
    }
  }

  // What the force fields reach they free
  hold({ facts, sampler }: PropStep): void {
    const { held, count, extent } = this;
    const sum = facts.field;
    if (count === 0 || sum.sources.length === 0) return;
    if (!sum.bounds.some(([low, high]) => extent.meets(low, high))) return;
    if (held.rate.length < count) {
      held.gained = new Float32Array(3 * this.index.length);
      held.rate = new Float32Array(this.index.length);
    }
    held.count = count;
    sampler.sample(sum, held);
    const { gained } = held;
    for (let slot = count - 1; slot >= 0; slot--) {
      const a = 3 * slot;
      if (gained[a] === 0 && gained[a + 1] === 0 && gained[a + 2] === 0) continue;
      this.freeAtRest(slot);
    }
  }

  // The air frees those it drags harder than the ground holds them
  wind({ facts, models, field }: PropStep): void {
    const { count, position, stirred, rows } = this;
    if (count === 0) return;
    const held = SOLID_CONTACT.friction * rows.gravity;
    const dragOf = (slot: number) => Physics.const.AIR_DENSITY * field.drags[2 * this.index[slot]];
    // The lightest for its size of them all: what air moves any
    let lightest = 0;
    for (let slot = 0; slot < count; slot++) lightest = Math.max(lightest, dragOf(slot));
    const least = Math.sqrt(held / lightest);
    if (!models.mayReach(least)) return;
    models.stirs(least, stirred.clear());
    if (this.slots.length < count) {
      this.slots = new Int32Array(this.index.length);
      this.listed = new Uint8Array(this.index.length);
      this.airs = new Float32Array(3 * this.index.length);
    }
    const { slots, listed, airs } = this;
    listed.fill(0, 0, count);
    const { bounds } = stirred;
    for (let box = 0; box < bounds.length; box += 6) {
      const low = bounds.slice(box, box + 3);
      const high = bounds.slice(box + 3, box + 6);
      if (!this.extent.meets(low, high)) continue;
      for (let slot = 0; slot < count; slot++) {
        const a = 3 * slot;
        const x = position[a];
        const y = position[a + 1];
        const z = position[a + 2];
        if (x < low[0] || x > high[0] || y < low[1] || y > high[1]) continue;
        if (z >= low[2] && z <= high[2]) listed[slot] = 1;
      }
    }
    const eddies = facts.eddies(rows.unit);
    for (const model of models.simulated ? [models.simple, models.simulated] : [models.simple]) {
      let asked = 0;
      for (let slot = 0; slot < count; slot++) {
        if (listed[slot] !== 1) continue;
        const at = this.placeOf(slot);
        if (models.at(at) === model && model.air.mayReach(least, at)) slots[asked++] = slot;
      }
      if (asked === 0) continue;
      model.air.velocities(airs, position, slots, asked, WAKE_TURBULENCE, eddies);
      for (let i = 0; i < asked; i++) {
        const a = 3 * slots[i];
        const squared = airs[a] ** 2 + airs[a + 1] ** 2 + airs[a + 2] ** 2;
        if (dragOf(slots[i]) * squared > held) listed[slots[i]] = 2;
      }
    }
    for (let slot = count - 1; slot >= 0; slot--) if (listed[slot] === 2) this.freeAtRest(slot);
  }

  // What a character walks into is free to be carried along by it
  exchange({ world, dt }: PropStep): void {
    const normal: [number, number] = [0, 0];
    world.walkers(dt, (walker) => {
      if (!this.extent.meetsAbout(walker.center, Math.max(walker.most, walker.radius))) return;
      for (let slot = this.count - 1; slot >= 0; slot--) {
        const reach = meanHalf(this.rows.halves, this.index[slot]);
        if (closing(walker, this.position, 3 * slot, reach, 0, 0, normal) > 0) {
          this.freeAtRest(slot);
        }
      }
    });
  }
}
