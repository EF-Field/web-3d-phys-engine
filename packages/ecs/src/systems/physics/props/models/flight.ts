import { KernelCall } from '@kernels/kernel';
import { fluidFly, spinTurn } from '@kernels/library';
import type { KernelModule } from '@kernels/module';
import { Table } from '@kernels/table';
import { Physics } from '@physics';
import { vec3 } from 'gl-matrix';
import type { Vec3 } from '../../../../types/types';
import { type PropFacts, WAKE_TURBULENCE } from '../facts/facts';
import type { PropModels } from './models';
import type { PropField } from '../simulation/PropWorld';

// A batch as the flight kernel reads it
const FLIGHT_ROWS = { position: 3, velocity: 3, flow: 3, rate: 1 } as const;
// A batch of tumbles as the spin kernel reads it
const TUMBLE_ROWS = { age: 1, rate: 1, cos: 1, sin: 1 } as const;

/**
 * A field's props flying through the air, packed for one step: slot `s` of the first `count` holds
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

/**
 * A step of the flight of a field's props that fly without bodies (FlightBatch), in the air that
 * moves the bodies (PropBodies): the same air, the same drag law (flightDrag, aeroForce at full
 * drag), so a prop flies alike with or without a body of its own. Worked out a stage at a time
 * over the whole batch, each stage reading and writing a number or three a slot: which level of
 * physics each slot lies in, that level's air and its density there, the drag rate, the step.
 * No slot's result depends on another's, so any stage may be handed a run of slots on its own.
 */
export class PropFlight {
  // By slot: the air's velocity (three numbers), its density, the prop's drag rate
  private air = new Float32Array(0);
  private density = new Float64Array(0);
  private rate = new Float64Array(0);
  // The slots by the level of physics they lie in
  private simple = new Int32Array(0);
  private simulated = new Int32Array(0);

  private readonly position: Vec3 = [0, 0, 0];
  // The batch as the flight kernel reads it: each slot a row, its position from the batch's
  // first prop's, which keeps in an f32 the precision the step of a slow prop needs wherever
  // in the world the batch flies
  private readonly fly: KernelCall<typeof fluidFly.layout>;
  private rows: Table<typeof FLIGHT_ROWS>;
  private readonly spin: KernelCall<typeof spinTurn.layout>;
  private turns: Table<typeof TUMBLE_ROWS>;

  constructor(private readonly kernels: KernelModule) {
    this.fly = new KernelCall(kernels, fluidFly);
    this.rows = this.rowsFor(1);
    this.spin = new KernelCall(kernels, spinTurn);
    this.turns = this.turnsFor(1);
  }

  /** What the spins of `batch`, dying away with the time constant `decay`, have turned by. */
  turn(batch: TumbleBatch, decay: number): void {
    const { count } = batch;
    if (count === 0) return;
    if (this.turns.capacity < count) {
      this.turns.release();
      this.turns = this.turnsFor(count);
    }
    const turns = this.turns;
    turns.count = count;
    turns.plane('age').set(batch.age.subarray(0, count));
    turns.plane('rate').set(batch.rate.subarray(0, count));
    this.spin.set({ decay }).run(0, turns.rows);
    batch.cos.set(turns.plane('cos').subarray(0, count));
    batch.sin.set(turns.plane('sin').subarray(0, count));
  }

  /**
   * Moves the props of `batch`, of `field`, on by `dt` seconds in the air as the call's facts and
   * the models of its levels have it.
   */
  step(
    facts: PropFacts,
    models: PropModels,
    field: PropField,
    batch: FlightBatch,
    dt: number,
  ): void {
    this.sense(facts, models, field, batch);
    this.advance(field, batch, dt);
  }

  /**
   * Reads the air each prop of `batch`, of `field`, is in, for the steps `advance` takes: the
   * air of a call is one state of it, so a call cut into steps needs it once.
   */
  sense(facts: PropFacts, models: PropModels, field: PropField, batch: FlightBatch): void {
    const { count } = batch;
    this.reserve(batch.index.length);
    const { air, density, rate, simple, simulated, position } = this;
    const eddies = facts.eddies(field.unit);

    let simpleCount = 0;
    let simulatedCount = 0;
    for (let slot = 0; slot < count; slot++) {
      const s = slot * 3;
      position[0] = batch.position[s];
      position[1] = batch.position[s + 1];
      position[2] = batch.position[s + 2];
      if (models.at(position) === models.simple) simple[simpleCount++] = slot;
      else simulated[simulatedCount++] = slot;
    }

    if (simpleCount > 0) {
      const { air: still } = models.simple;
      still.velocities(air, batch.position, simple, simpleCount, WAKE_TURBULENCE, eddies);
      still.densities(density, batch.position, simple, simpleCount);
    }
    if (simulatedCount > 0) {
      const { air: moving } = models.simulated!;
      moving.velocities(air, batch.position, simulated, simulatedCount, WAKE_TURBULENCE, eddies);
      moving.densities(density, batch.position, simulated, simulatedCount);
    }

    const { drags, struck } = field;
    for (let slot = 0; slot < count; slot++) {
      const index = batch.index[slot];
      rate[slot] = density[slot] * drags[index * 2 + (struck[index] !== 0 ? 1 : 0)];
    }
  }

  /** Moves the props of `batch` on by `dt` seconds in the air last read for it (`sense`). */
  advance({ unit }: PropField, batch: FlightBatch, dt: number): void {
    const { air, rate } = this;
    const { count } = batch;
    if (count === 0) return;
    if (this.rows.capacity < count) {
      this.rows.release();
      this.rows = this.rowsFor(count);
    }
    const rows = this.rows;
    rows.count = count;
    const ox = batch.position[0];
    const oy = batch.position[1];
    const oz = batch.position[2];
    const px = rows.plane('position', 0);
    const py = rows.plane('position', 1);
    const pz = rows.plane('position', 2);
    const vx = rows.plane('velocity', 0);
    const vy = rows.plane('velocity', 1);
    const vz = rows.plane('velocity', 2);
    const fx = rows.plane('flow', 0);
    const fy = rows.plane('flow', 1);
    const fz = rows.plane('flow', 2);
    const rates = rows.plane('rate');
    for (let slot = 0; slot < count; slot++) {
      const s = slot * 3;
      px[slot] = batch.position[s] - ox;
      py[slot] = batch.position[s + 1] - oy;
      pz[slot] = batch.position[s + 2] - oz;
      vx[slot] = batch.velocity[s];
      vy[slot] = batch.velocity[s + 1];
      vz[slot] = batch.velocity[s + 2];
      fx[slot] = air[s];
      fy[slot] = air[s + 1];
      fz[slot] = air[s + 2];
      rates[slot] = rate[slot];
    }
    this.fly.set({ gravity: Physics.const.GRAVITY * unit, dt }).run(0, rows.rows);
    for (let slot = 0; slot < count; slot++) {
      const s = slot * 3;
      batch.position[s] = ox + px[slot];
      batch.position[s + 1] = oy + py[slot];
      batch.position[s + 2] = oz + pz[slot];
      batch.velocity[s] = vx[slot];
      batch.velocity[s + 1] = vy[slot];
      batch.velocity[s + 2] = vz[slot];
    }
  }

  private rowsFor(count: number): Table<typeof FLIGHT_ROWS> {
    const rows = new Table(this.kernels, FLIGHT_ROWS, count);
    this.fly.set({
      flow: rows.addresses('flow'),
      rate: rows.address('rate'),
      position: rows.addresses('position'),
      velocity: rows.addresses('velocity'),
    });
    return rows;
  }

  private turnsFor(count: number): Table<typeof TUMBLE_ROWS> {
    const turns = new Table(this.kernels, TUMBLE_ROWS, count);
    this.spin.set({
      age: turns.address('age'),
      rate: turns.address('rate'),
      cos: turns.address('cos'),
      sin: turns.address('sin'),
    });
    return turns;
  }

  private reserve(slots: number): void {
    if (this.density.length >= slots) return;
    this.air = new Float32Array(slots * 3);
    this.density = new Float64Array(slots);
    this.rate = new Float64Array(slots);
    this.simple = new Int32Array(slots);
    this.simulated = new Int32Array(slots);
  }
}
