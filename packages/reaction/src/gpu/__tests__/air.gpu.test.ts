import { airVelocityAt, pushAir, type Push } from '../../air/momentum';
import type { FieldJob } from '@renderer/frame/fields';
import { FieldStage } from '@renderer/webGPU/renderer/compute/fields/FieldStage';
import { HeadlessCompute } from '@renderer/webGPU/renderer/compute/HeadlessCompute';
import { Physics } from '@physics';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  type Air,
  type AirProps,
  airTotals,
  cellOf,
  addGas,
  addHeat,
  createAirGrid,
  settleAir,
} from '../../air/air';
import { depositIntoAir, sampleAir } from '../../air/coupling';
import { advanceAir, stepAir } from '../../air/step';
import { type AirTie, createTieSums, gatherTies, tieExchange } from '../../air/ties';
import { layCloud } from '../../air/cloud';
import { shiftAir } from '../../air/window';
import { type AirDraw, drawFromAir } from '../../air/draws';
import { STANDARD_CONTENT } from '../../content/standard';
import { createBody } from '../../core/body';
import { type Box, bodyBox, flameBox } from '../../core/geometry';
import { createAir as createMedium } from '../../core/medium';
import { compileRules } from '../../core/rules';
import { stepBody } from '../../core/step';
import { type CellForces, gatherForces } from '../../air/forces';
import { AirField } from '../AirField';

// The air grid's kernels (run by the renderer's FieldStage as the renderer runs it) against
// the CPU reference step: the same air taken the same steps must come out the same, to what an
// f32 holds.

const rules = compileRules(STANDARD_CONTENT);
const water = rules.substance('water');

let compute: HeadlessCompute;
let entity = 0;

beforeAll(async () => {
  compute = await HeadlessCompute.create(() => [new FieldStage()]);
});

function room(overrides: Partial<AirProps> = {}): Air {
  const air = createAirGrid(rules, {
    size: [6, 8, 6],
    cellSize: 0.25,
    atmosphere: {
      temperature: 293.15,
      pressure: 101325,
      composition: { nitrogen: 0.79, oxygen: 0.21 },
      humidity: { water: 0.5 },
    },
    ...overrides,
  });
  settleAir(rules, air);
  return air;
}

function heat(air: Air, cell: number, joules: number): void {
  addHeat(air, cell, joules);
  air.ledger.heat += joules;
}

/**
 * Runs the frame the field asks for, and the reference through the same steps; what the frame
 * deposits (`deposit`, given the share of it) reaches the reference as the GPU spreads it.
 */
async function frame(
  field: AirField,
  id: number,
  reference: Air,
  deposit?: (share: number) => void,
  forces?: CellForces,
): Promise<FieldJob> {
  const job = field.frame(id)!;
  await compute.run({ fields: [job] });
  if (deposit && job.steps === 0) deposit(1);
  settleAir(rules, reference);
  for (let s = 0; s < job.steps; s++) {
    if (deposit) {
      deposit(1 / job.steps);
      settleAir(rules, reference);
    }
    stepAir(rules, reference, job.params.dt as number, undefined, forces);
  }
  return job;
}

/** Frames with no work until the mirror is the state the last work left. */
async function bringBack(field: AirField, id: number): Promise<void> {
  for (let job = field.frame(id); job; job = field.frame(id)) {
    await compute.run({ fields: [job] });
    await new Promise((resolve) => setTimeout(resolve));
  }
}

function books(air: Air) {
  const now = airTotals(air);
  const { ledger } = air;
  let mass = 0;
  for (const s of air.gases) {
    mass += now.masses[s] - ledger.boundary[s] - ledger.deposited[s] + ledger.fallen[s];
  }
  const energy =
    now.enthalpy -
    ledger.boundaryEnthalpy -
    ledger.heat -
    ledger.depositedEnthalpy +
    ledger.fallenEnthalpy;
  return { mass, energy };
}

// `through` is kg that crossed the boundary both ways: what the net crossing is measured against
function expectSame(mirror: Air, reference: Air, through = 0): void {
  let fastest = 0;
  for (const field of [reference.u, reference.v, reference.w]) {
    for (const value of field) fastest = Math.max(fastest, Math.abs(value));
  }
  for (let c = 0; c < mirror.cells; c++) {
    expect(Math.abs(mirror.temperature[c] - reference.temperature[c])).toBeLessThan(0.02);
    expect(mirror.cellPressure[c] / reference.cellPressure[c]).toBeCloseTo(1, 5);
    const s = water.index * mirror.cells + c;
    expect(Math.abs(mirror.condensed[s] - reference.condensed[s])).toBeLessThan(1e-7);
  }
  for (const axis of ['u', 'v', 'w'] as const) {
    for (let i = 0; i < reference[axis].length; i++) {
      expect(Math.abs(mirror[axis][i] - reference[axis][i])).toBeLessThan(2e-3 * fastest + 1e-5);
    }
  }
  for (const s of mirror.gases) {
    const out = Math.abs(reference.ledger.boundary[s]) + through + 1e-9;
    expect(Math.abs(mirror.ledger.boundary[s] - reference.ledger.boundary[s]) / out).toBeLessThan(
      2e-3,
    );
  }
}

describe('the air on the GPU', () => {
  it('lifts a plume out of an open room as the reference does', async () => {
    const id = ++entity;
    const reference = room();
    const mirror = room();
    const cell = cellOf(mirror, 3, 0, 3);
    heat(reference, cell, 4000);
    heat(mirror, cell, 4000);
    settleAir(rules, reference);
    settleAir(rules, mirror);
    const field = new AirField(rules, mirror);
    field.watchAll = true;

    let steps = 0;
    for (let i = 0; i < 12; i++) {
      field.owed = 0.1;
      steps += (await frame(field, id, reference)).steps;
    }
    await bringBack(field, id);

    expect(steps).toBeGreaterThan(10);
    // The air over the heated cell rises
    expect(mirror.v[3 + 6 * (2 + 9 * 3)]).toBeGreaterThan(0.1);
    expectSame(mirror, reference);
    const { mass, energy } = books(mirror);
    const start = books(room());
    expect(Math.abs(mass - start.mass)).toBeLessThan(1e-6);
    expect(Math.abs(energy - start.energy)).toBeLessThan(2);
  });

  it('draws air into an attractor and moves it as the forces say, as the reference does', async () => {
    const id = ++entity;
    const open = { open: { sides: true, top: true } };
    const reference = room(open);
    const mirror = room(open);
    const field = new AirField(rules, mirror);
    field.watchAll = true;
    const forces = gatherForces(mirror, [
      { kind: 'attract', center: [0.75, 0, 0.75], radius: 0.8, height: 0.5, speed: 1.5 },
      {
        kind: 'accelerate',
        shape: { kind: 'cylinder', base: [1.1, 0.5, 0.4], radius: 0.3, height: 0.8 },
        acceleration: [0, 6, 2],
      },
      { kind: 'damp', shape: { kind: 'sphere', center: [0.4, 1.4, 1.1], radius: 0.5 }, rate: 5 },
    ])!;
    field.setForces(forces);
    for (let i = 0; i < 8; i++) {
      field.owed = 0.04;
      await frame(field, id, reference, undefined, forces);
    }
    field.setForces(undefined);
    await bringBack(field, id);

    // Air comes in toward the attractor along the floor
    expect(mirror.u[1 + 7 * (0 + 8 * 3)]).toBeGreaterThan(0.2);
    // What came in through the sides about balances what the attractor sent out
    expectSame(mirror, reference, 1e-4);
    const { mass } = books(mirror);
    expect(Math.abs(mass - books(room(open)).mass)).toBeLessThan(1e-5);
  });

  it('carries a push on as the reference does', async () => {
    const id = ++entity;
    const reference = room();
    const mirror = room();
    const field = new AirField(rules, mirror);
    field.watchAll = true;
    field.owed = 0.05;
    await frame(field, id, reference);

    const push: Push = {
      shape: { kind: 'box', center: [0.75, 1, 0.75], size: [0.3, 0.4, 0.3] },
      impulse: [0.4, 0.1, 0],
    };
    pushAir(reference, [push]);
    field.addPushes([push]);
    for (let i = 0; i < 8; i++) {
      field.owed = 0.05;
      await frame(field, id, reference);
    }
    await bringBack(field, id);

    // The pushed air moves on, and air comes back beside it to fill in behind
    expect(mirror.u[3 + 7 * (4 + 8 * 3)]).toBeGreaterThan(0.2);
    let fastest = 0;
    for (const value of reference.u) fastest = Math.max(fastest, Math.abs(value));
    for (const axis of ['u', 'v', 'w'] as const) {
      for (let i = 0; i < reference[axis].length; i++) {
        expect(Math.abs(mirror[axis][i] - reference[axis][i])).toBeLessThan(2e-3 * fastest);
      }
    }
    for (let c = 0; c < mirror.cells; c++) {
      expect(Math.abs(mirror.temperature[c] - reference.temperature[c])).toBeLessThan(0.02);
    }
  });

  it('takes a body’s drag on the flow it has, as the reference does', async () => {
    const id = ++entity;
    const reference = room();
    const mirror = room();
    const field = new AirField(rules, mirror);
    field.watchAll = true;
    field.owed = 0.05;
    await frame(field, id, reference);

    const shape = {
      kind: 'box' as const,
      center: [0.75, 1, 0.75] as [number, number, number],
      size: [0.6, 0.8, 0.6] as [number, number, number],
    };
    for (let i = 0; i < 6; i++) {
      // A gust, then a body standing in it, each drag sized on a wind as strong as the gust was
      const push: Push =
        i === 0 ? { shape, impulse: [2, 0.3, 0] } : { shape, toward: [0, 0, 0.5], taken: 0.7 };
      pushAir(reference, [push]);
      field.addPushes([push]);
      field.owed = 0.02;
      await frame(field, id, reference);
    }
    await bringBack(field, id);

    let fastest = 0;
    for (const value of reference.u) fastest = Math.max(fastest, Math.abs(value));
    for (const axis of ['u', 'v', 'w'] as const) {
      for (let i = 0; i < reference[axis].length; i++) {
        expect(Math.abs(mirror[axis][i] - reference[axis][i])).toBeLessThan(
          2e-3 * Math.max(fastest, 0.5),
        );
      }
    }
  });

  it('fills a place blown empty as the reference does, without making air or a gale', async () => {
    const id = ++entity;
    const open = { open: { sides: true, top: true } };
    const empty = (air: Air) => {
      for (let c = 0; c < air.cells; c++) {
        const x = c % 6;
        const y = Math.floor(c / 6) % 8;
        const z = Math.floor(c / 48);
        if (x < 1 || x > 4 || y < 1 || y > 4 || z < 1 || z > 4) continue;
        for (const s of air.gases) air.masses[s * air.cells + c] *= 1e-15;
        air.enthalpy[c] *= 1e-15;
        air.condensedEnthalpy[c] *= 1e-15;
      }
      settleAir(rules, air);
      return air;
    };
    const mirror = empty(room(open));
    const whole = mirror.cells * 1.2 * 0.25 ** 3;
    const field = new AirField(rules, mirror);
    field.watchAll = true;
    for (let i = 0; i < 30; i++) {
      field.owed += 1 / 30;
      const job = field.frame(id);
      if (job) await compute.run({ fields: [job] });
      await new Promise((resolve) => setTimeout(resolve));
      for (const values of [mirror.u, mirror.v, mirror.w]) {
        for (const value of values) expect(Math.abs(value)).toBeLessThan(60);
      }
    }
    await bringBack(field, id);
    const held = airTotals(mirror).masses.reduce((sum, mass) => sum + mass, 0);
    expect(held / whole).toBeGreaterThan(0.9);
    expect(held / whole).toBeLessThan(1.05);
  });

  it('brings a gust to the wind in the layer along the open boundary as the reference does', async () => {
    const id = ++entity;
    const windy: Partial<AirProps> = {
      open: { sides: true, top: true },
      wind: [0.5, 0, 0],
      absorb: { depth: 0.5, top: 0.25, rate: 40, round: true },
    };
    const reference = room(windy);
    const mirror = room(windy);
    const field = new AirField(rules, mirror);
    field.watchAll = true;
    field.owed = 0.05;
    await frame(field, id, reference);

    const push: Push = {
      shape: { kind: 'box', center: [1, 1, 0.75], size: [0.5, 0.4, 0.3] },
      impulse: [0.6, 0, 0],
    };
    pushAir(reference, [push]);
    field.addPushes([push]);
    for (let i = 0; i < 8; i++) {
      field.owed = 0.05;
      await frame(field, id, reference);
    }
    await bringBack(field, id);

    let fastest = 0;
    for (const value of reference.u) fastest = Math.max(fastest, Math.abs(value));
    for (const axis of ['u', 'v', 'w'] as const) {
      for (let i = 0; i < reference[axis].length; i++) {
        expect(Math.abs(mirror[axis][i] - reference[axis][i])).toBeLessThan(2e-3 * fastest);
      }
    }
  });

  it('moves its window as the reference does, through copies that come back late', async () => {
    const id = ++entity;
    const reference = room();
    const mirror = room();
    const start = books(mirror);
    const field = new AirField(rules, mirror);
    field.watchAll = true;
    const push: Push = {
      shape: { kind: 'box', center: [0.45, 0.4, 0.7], size: [0.5, 0.5, 0.5] },
      impulse: [0.05, 0.01, 0.03],
    };
    const warm = cellOf(mirror, 3, 1, 2);
    heat(reference, warm, 600);
    heat(mirror, warm, 600);
    settleAir(rules, reference);
    settleAir(rules, mirror);
    const moves: Record<number, [number, number]> = {
      3: [1, 0],
      4: [0, -1],
      7: [-2, 1],
      8: [1, 1],
    };
    const hottest = (air: Air) => air.temperature.indexOf(Math.max(...air.temperature));
    const late: (() => void)[] = [];
    for (let i = 0; i < 12; i++) {
      if (i === 0) {
        pushAir(reference, [push]);
        field.addPushes([push]);
      }
      // Heat the mirror takes two moves ahead of the copy that will first hold it
      const given = i === 6 ? 3000 : 0;
      const into = cellOf(mirror, 4, 2, 3);
      if (given > 0) heat(mirror, into, given);
      const move = moves[i];
      if (move) {
        shiftAir(reference, move[0], move[1]);
        field.shift(move[0], move[1]);
        expect(mirror.origin).toEqual(reference.origin);
      }
      field.owed = 0.02;
      const job = field.frame(id)!;
      if (job.readback) {
        const { done } = job.readback;
        job.readback.done = (copy) => {
          late.push(() => done(copy));
        };
      }
      await compute.run({ fields: [job] });
      settleAir(rules, reference);
      for (let k = 0; k < job.steps; k++) {
        if (given > 0) {
          heat(reference, into, given / job.steps);
          settleAir(rules, reference);
        }
        stepAir(rules, reference, job.params.dt as number);
      }
      await new Promise((resolve) => setTimeout(resolve));
      if (i % 3 !== 2) continue;
      // A copy taken before the moves since is read where its cells lie now, under the changes
      // sent since, moved with them
      late.shift()?.();
      expect(hottest(mirror)).toBe(hottest(reference));
      for (const receive of late.splice(0)) receive();
      expect(hottest(mirror)).toBe(hottest(reference));
    }
    for (const receive of late.splice(0)) receive();
    await bringBack(field, id);

    let fastest = 0;
    for (const value of reference.u) fastest = Math.max(fastest, Math.abs(value));
    expect(fastest).toBeGreaterThan(0.05);
    expectSame(mirror, reference, 0.05);
    const { mass, energy } = books(mirror);
    expect(Math.abs(mass - start.mass)).toBeLessThan(1e-5);
    expect(Math.abs(energy - start.energy)).toBeLessThan(5);
  });

  it('steps a hard push as finely as its flow asks, through copies that come back late', async () => {
    const id = ++entity;
    const small = { size: [12, 8, 4] as [number, number, number], cellSize: 0.035 };
    const reference = room(small);
    const mirror = room(small);
    const field = new AirField(rules, mirror);
    field.watchAll = true;
    const push: Push = {
      shape: { kind: 'box', center: [0.21, 0.03, 0.07], size: [0.06, 0.04, 0.12] },
      impulse: [0.05, 0, 0],
    };
    // m/s along the floor, the fastest over the row through the push
    const low = (air: Air) => {
      let most = 0;
      for (let x = 0.02; x < 0.4; x += 0.0175) {
        most = Math.max(most, Math.abs(airVelocityAt(air, [x, 0.003, 0.07])[0]));
      }
      return most;
    };
    const late: (() => void)[] = [];
    let finest = Infinity;
    for (let i = 0; i < 30; i++) {
      if (i === 5) {
        pushAir(reference, [push]);
        field.addPushes([push]);
      }
      advanceAir(rules, reference, 1 / 60);
      field.owed += 1 / 60;
      const job = field.frame(id);
      // The push is the GPU's to balance: the mirror shows none of it as it was given
      if (i === 5) expect(low(mirror)).toBeLessThan(1e-3);
      if (job?.readback) {
        const { done } = job.readback;
        job.readback.done = (copy) => {
          late.push(() => done(copy));
        };
      }
      if (job) {
        await compute.run({ fields: [job] });
        if (job.steps > 0) finest = Math.min(finest, job.params.dt as number);
      }
      await new Promise((resolve) => setTimeout(resolve));
      if (i % 3 === 0) for (const receive of late.splice(0)) receive();
    }
    for (const receive of late.splice(0)) receive();
    await bringBack(field, id);

    // A sixtieth of a second in one step would carry the push out of the grid at once
    expect(finest).toBeLessThan(2e-3);
    expect(low(reference)).toBeGreaterThan(0.5);
    expect(low(mirror) / low(reference)).toBeGreaterThan(0.7);
    expect(low(mirror) / low(reference)).toBeLessThan(1.4);
  });

  it.each([NaN, Infinity])(
    'starts over once as the atmosphere once a face is %d, and steps on',
    async (bad) => {
      const id = ++entity;
      const open = { open: { sides: true, top: true } };
      const mirror = room(open);
      const field = new AirField(rules, mirror);
      const errors: string[] = [];
      const error = console.error;
      console.error = (message: string) => errors.push(message);
      // Beside the face that goes bad: u[40] parts cells 4 and 5 of the row y 5, z 0
      const at: [number, number, number] = [1.25, 1.375, 0.125];
      let standing: Push | undefined;
      try {
        for (let i = 0; i < 6; i++) {
          // A face past what f32 holds, as a copy of a step that blew up brings it
          if (i === 2) mirror.u[40] = bad;
          // A body standing in the flow the copy shows, its drag dealt a frame later
          if (standing) field.addPushes([standing]);
          const speed = Math.hypot(...airVelocityAt(mirror, at));
          const taken = 1 - Physics.Fluid.dragKept(3, speed, 1 / 15);
          standing =
            speed > 0
              ? { shape: { kind: 'sphere', center: at, radius: 0.3 }, toward: [0, 0, 0], taken }
              : undefined;
          field.owed += 0.02;
          const job = field.frame(id);
          if (job) await compute.run({ fields: [job] });
          await new Promise((resolve) => setTimeout(resolve));
        }
        await bringBack(field, id);
      } finally {
        console.error = error;
      }

      expect(errors.filter((message) => message.startsWith('[air]'))).toHaveLength(1);
      for (const values of [mirror.u, mirror.v, mirror.w, mirror.density, mirror.masses]) {
        expect(values.every(Number.isFinite)).toBe(true);
      }
      const { mass } = books(mirror);
      expect(Math.abs(mass - books(room(open)).mass)).toBeLessThan(1e-5);
    },
  );

  it('tells no body what it got of an air that went non-finite', async () => {
    const id = ++entity;
    const mirror = room({ open: { sides: true, top: true } });
    const field = new AirField<string>(rules, mirror);
    const cell = cellOf(mirror, 2, 3, 2);
    const ties = new Map([['body', { cells: [cell], conductances: [0.1], temperature: 400 }]]);
    const exchanged: number[] = [];
    const errors: string[] = [];
    const error = console.error;
    console.error = (message: string) => errors.push(message);
    try {
      for (let i = 0; i < 8; i++) {
        field.setTies(ties);
        if (i === 3) addHeat(mirror, cell, NaN);
        field.owed += 0.02;
        const job = field.frame(id);
        if (job) await compute.run({ fields: [job] });
        await new Promise((resolve) => setTimeout(resolve));
        exchanged.push(...field.takeExchanged().values());
      }
      field.setTies(new Map());
      await bringBack(field, id);
    } finally {
      console.error = error;
    }
    expect(errors.filter((message) => message.startsWith('[air]'))).toHaveLength(1);
    expect(exchanged.length).toBeGreaterThan(0);
    expect(exchanged.every(Number.isFinite)).toBe(true);
    expect(mirror.enthalpy.every(Number.isFinite)).toBe(true);
  });

  it('takes no step of the rounding left of a time it has stepped', async () => {
    // Three ticks cut into 19: 19 of them summed fall short of the three by 7e-18 s
    const owed = 1 / 60 + 1 / 60 + 1 / 60;
    const blast = (outward: number): Push => ({
      shape: { kind: 'cylinder', base: [1, 0, 1], radius: 0.6, height: 0.5 },
      outward,
    });
    const open = { open: { sides: true, top: true } };
    let outward = 0;
    let steps = 0;
    while (steps < 19) {
      outward += 0.1;
      const probe = new AirField(rules, room(open));
      probe.addPushes([blast(outward)]);
      probe.owed = owed;
      steps = probe.frame(0)!.steps;
    }
    expect(steps).toBe(19);

    const id = ++entity;
    const mirror = room(open);
    const field = new AirField(rules, mirror);
    let fastest = 0;
    for (let i = 0; i < 6; i++) {
      if (i === 0) field.addPushes([blast(outward)]);
      // The second frame is drawn before another tick
      if (i !== 1) field.owed += owed;
      const job = field.frame(id);
      if (job) await compute.run({ fields: [job] });
      await new Promise((resolve) => setTimeout(resolve));
      for (const flow of [mirror.u, mirror.v, mirror.w]) {
        for (const speed of flow) fastest = Math.max(fastest, Math.abs(speed));
      }
    }
    await bringBack(field, id);
    expect(fastest).toBeGreaterThan(0);
    expect(fastest).toBeLessThan(100);
  });

  it('gives up no more heat than a cell holds, and books what it did not', async () => {
    const id = ++entity;
    const open = { open: { sides: true, top: true } };
    const mirror = room(open);
    const field = new AirField(rules, mirror);
    field.watchAll = true;
    const start = books(mirror).energy;
    // A body's take worked out on a copy that held far more than the cell does by now
    const c = cellOf(mirror, 3, 2, 3);
    heat(mirror, c, -1e6);
    for (let i = 0; i < 6; i++) {
      field.owed += 1 / 60;
      const job = field.frame(id);
      if (job) await compute.run({ fields: [job] });
      await new Promise((resolve) => setTimeout(resolve));
    }
    await bringBack(field, id);

    let fastest = 0;
    for (const values of [mirror.u, mirror.v, mirror.w]) {
      for (const value of values) fastest = Math.max(fastest, Math.abs(value));
    }
    expect(fastest).toBeLessThan(5);
    for (let k = 0; k < mirror.cells; k++) expect(mirror.temperature[k]).toBeGreaterThan(0);
    expect(Math.abs(books(mirror).energy - start) / 1e6).toBeLessThan(1e-3);
  });

  it('raises a heated closed box as a whole and keeps its books', async () => {
    const id = ++entity;
    const closed = { open: { sides: false, top: false } };
    const reference = room(closed);
    const mirror = room(closed);
    const start = books(mirror);
    const field = new AirField(rules, mirror);
    field.watchAll = true;
    await frame(field, id, reference);

    const cell = cellOf(mirror, 1, 0, 4);
    for (let i = 0; i < 10; i++) {
      heat(mirror, cell, 300);
      field.owed = 0.1;
      await frame(field, id, reference, (share) => heat(reference, cell, 300 * share));
    }
    await bringBack(field, id);

    expectSame(mirror, reference);
    const { mass, energy } = books(mirror);
    expect(Math.abs(mass - start.mass)).toBeLessThan(1e-6);
    expect(Math.abs(energy - start.energy)).toBeLessThan(2);
    let pressure = 0;
    for (let c = 0; c < mirror.cells; c++) pressure += mirror.cellPressure[c] / mirror.cells;
    expect(pressure).toBeGreaterThan(101325 + 50);
  });

  it.each([
    { name: 'the cells around it', open: false, at: [3, 3, 3] },
    { name: 'the atmosphere at an open corner', open: true, at: [0, 7, 0] },
  ])('fills a cell all but emptied from $name, as the reference does', async ({ open, at }) => {
    const id = ++entity;
    const sides = { open: { sides: open, top: open } };
    const reference = room(sides);
    const mirror = room(sides);
    const field = new AirField(rules, mirror);
    field.watchAll = true;
    await frame(field, id, reference);
    const cell = cellOf(mirror, at[0], at[1], at[2]);
    for (const air of [mirror, reference]) {
      for (const s of air.gases) {
        const taken = 0.95 * air.masses[s * air.cells + cell];
        addGas(air, cell, s, -taken);
        air.ledger.deposited[s] -= taken;
      }
      const heat = 0.95 * air.enthalpy[cell];
      addHeat(air, cell, -heat);
      air.ledger.depositedEnthalpy -= heat;
      settleAir(rules, air);
    }
    const start = books(mirror);
    expect(mirror.cellPressure[cell]).toBeLessThan(0.1 * 101325);
    field.owed = 0.02;
    await frame(field, id, reference);
    await bringBack(field, id);

    expectSame(mirror, reference, 1e-4);
    expect(mirror.cellPressure[cell]).toBeGreaterThan(0.45 * 101325);
    expect(Math.abs(books(mirror).mass - start.mass)).toBeLessThan(1e-6);
    // Filled from around it before the step, the cell's buoyancy is not a vacuum's (left empty,
    // the flow it starts runs past 2 m/s)
    let fastest = 0;
    for (const axis of ['u', 'v', 'w'] as const) {
      for (const value of mirror[axis]) fastest = Math.max(fastest, Math.abs(value));
    }
    expect(fastest).toBeLessThan(1.5);
  });

  it('lets a fog fall to the floor as the reference does', async () => {
    const id = ++entity;
    const still = { open: { sides: false, top: false }, settlingSpeed: 0.5, diffusivity: 0 };
    const reference = room(still);
    const mirror = room(still);
    for (const air of [reference, mirror]) {
      const added = airTotals(air);
      for (let c = 0; c < air.cells; c++) air.masses[water.index * air.cells + c] *= 2;
      settleAir(rules, air);
      air.ledger.deposited[water.index] +=
        airTotals(air).masses[water.index] - added.masses[water.index];
      air.ledger.depositedEnthalpy += airTotals(air).enthalpy - added.enthalpy;
    }
    const start = books(mirror);
    const field = new AirField(rules, mirror);
    field.watchAll = true;
    for (let i = 0; i < 10; i++) {
      field.owed = 0.2;
      await frame(field, id, reference);
    }
    await bringBack(field, id);

    expect(reference.ledger.fallen[water.index]).toBeGreaterThan(0);
    expect(mirror.ledger.fallen[water.index] / reference.ledger.fallen[water.index]).toBeCloseTo(
      1,
      4,
    );
    expectSame(mirror, reference);
    const { mass, energy } = books(mirror);
    expect(Math.abs(mass - start.mass)).toBeLessThan(1e-6);
    expect(Math.abs(energy - start.energy)).toBeLessThan(2);
  });

  it('blows the atmosphere’s fog in and carries it with its window as the reference does', async () => {
    const id = ++entity;
    const foggy: Partial<AirProps> = {
      open: { sides: true, top: true },
      wind: [0.4, 0, 0.2],
      settlingSpeed: 0.01,
      atmosphere: {
        temperature: 293.15,
        pressure: 101325,
        composition: { nitrogen: 0.79, oxygen: 0.21 },
        humidity: { water: 1.03 },
      },
    };
    const reference = room(foggy);
    const mirror = room(foggy);
    const cells = mirror.cells;
    const fog = (air: Air) =>
      air.condensed.subarray(water.index * cells, (water.index + 1) * cells);
    expect(Math.min(...fog(mirror))).toBeGreaterThan(0);
    const start = books(mirror);
    const field = new AirField(rules, mirror);
    field.watchAll = true;
    const push: Push = {
      shape: { kind: 'box', center: [0.75, 0.5, 0.75], size: [0.5, 0.5, 0.5] },
      impulse: [0.08, 0.02, -0.04],
    };
    pushAir(reference, [push]);
    field.addPushes([push]);
    for (let i = 0; i < 10; i++) {
      if (i === 4) {
        shiftAir(reference, -2, 1);
        field.shift(-2, 1);
      }
      field.owed = 0.05;
      await frame(field, id, reference);
    }
    await bringBack(field, id);

    expectSame(mirror, reference, 0.05);
    // What the wind blew in and the window came to cover is as foggy as the air around
    expect(Math.min(...fog(mirror))).toBeGreaterThan(0.5 * Math.max(...fog(mirror)));
    const { mass, energy } = books(mirror);
    expect(Math.abs(mass - start.mass)).toBeLessThan(1e-5);
    expect(Math.abs(energy - start.energy)).toBeLessThan(5);
  });

  it('carries a cloud laid in its mirror as the reference does', async () => {
    const id = ++entity;
    const damp: Partial<AirProps> = {
      open: { sides: true, top: true },
      atmosphere: {
        temperature: 293.15,
        pressure: 101325,
        composition: { nitrogen: 0.79, oxygen: 0.21 },
        humidity: { water: 1 },
      },
    };
    const reference = room(damp);
    const mirror = room(damp);
    const cells = mirror.cells;
    const drops = (air: Air) =>
      air.condensed
        .subarray(water.index * cells, (water.index + 1) * cells)
        .reduce((sum, mass) => sum + mass, 0);
    const field = new AirField(rules, mirror);
    field.watchAll = true;
    await frame(field, id, reference);
    const cloud = {
      puffs: [{ center: [0.75, 0.5, 0.75] as [number, number, number], radius: 0.4 }],
      water: 0.006,
      weight: 0.002,
    };
    const laid = layCloud(rules, reference, cloud);
    layCloud(rules, mirror, cloud);
    const push: Push = {
      shape: { kind: 'box', center: [0.75, 0.5, 0.75], size: [0.5, 0.5, 0.5] },
      impulse: [0.04, 0, 0],
    };
    pushAir(reference, [push]);
    field.addPushes([push]);
    for (let i = 0; i < 6; i++) {
      field.owed = 0.05;
      await frame(field, id, reference);
    }
    await bringBack(field, id);

    expectSame(mirror, reference, 0.05);
    expect(drops(mirror) / laid).toBeGreaterThan(0.7);
    expect(Math.abs(drops(mirror) - drops(reference)) / laid).toBeLessThan(0.03);
  });

  it('takes what a body gives and takes through its mirror, through stale copies', async () => {
    const id = ++entity;
    const mirror = room();
    const start = books(mirror);
    const field = new AirField(rules, mirror);
    field.watchAll = true;
    await compute.run({ fields: [field.frame(id)!] });

    // A fire off whatever the mirror shows: burning oxygen into smoke and heat each frame
    const oxygen = rules.substance('oxygen').index;
    const smoke = rules.substance('smoke').index;
    const cell = cellOf(mirror, 2, 0, 3);
    let burnt = 0;
    for (let i = 0; i < 15; i++) {
      const taken = Math.min(2e-5, mirror.masses[oxygen * mirror.cells + cell]);
      addGas(mirror, cell, oxygen, -taken);
      addGas(mirror, cell, smoke, 2 * taken);
      mirror.ledger.deposited[oxygen] -= taken;
      mirror.ledger.deposited[smoke] += 2 * taken;
      heat(mirror, cell, 200);
      burnt += taken;
      field.owed = 0.05;
      await compute.run({ fields: [field.frame(id)!] });
    }
    await bringBack(field, id);

    expect(burnt).toBeGreaterThan(1e-4);
    let smokeHeld = 0;
    for (let c = 0; c < mirror.cells; c++) smokeHeld += mirror.masses[smoke * mirror.cells + c];
    expect(smokeHeld - mirror.ledger.boundary[smoke]).toBeCloseTo(2 * burnt, 8);
    const { mass, energy } = books(mirror);
    expect(Math.abs(mass - start.mass)).toBeLessThan(1e-6);
    expect(Math.abs(energy - start.energy)).toBeLessThan(2);
  });

  it('stays air while a heap of leaves burns in cells it empties of oxygen', async () => {
    const id = ++entity;
    // Cells small against the fire: a frame of it uses up the oxygen of the cells it burns in
    // and heats them by hundreds of K, and the mirror the leaves act on is frames behind
    const mirror = room({ size: [12, 8, 4], cellSize: 0.035 });
    const field = new AirField(rules, mirror);
    field.watchAll = true;
    const leaves = Array.from({ length: 7 }, () =>
      createBody(rules, {
        parts: [{ substance: 'wood', mass: 1e-3 }],
        temperature: 293.15,
        area: 5e-3,
      }),
    );
    const medium = createMedium(rules.substances.length);
    const lit = [{ kind: 'bath' as const, temperature: 973.15, conductance: 60 }];
    const dt = 1 / 60;
    let burned = false;
    for (let i = 0; i < 1000; i++) {
      leaves.forEach((leaf, k) => {
        const box = bodyBox(leaf, [0.21, 0.002 * k, 0.07]);
        stepBody(rules, leaf, sampleAir(rules, mirror, box, medium), lit, dt);
        burned ||= leaf.flame.power > 0;
        depositIntoAir(mirror, flameBox(leaf.flame, box), leaf);
      });
      field.owed += dt;
      const job = field.frame(id);
      if (job) await compute.run({ fields: [job] });
      await new Promise((resolve) => setTimeout(resolve));
    }
    expect(burned).toBe(true);
    for (const leaf of leaves) expect(leaf.mass).toBeLessThan(0.5e-3);
    for (let c = 0; c < mirror.cells; c++) {
      expect(mirror.temperature[c]).toBeGreaterThan(280);
      expect(mirror.temperature[c]).toBeLessThan(2500);
    }
    for (const mass of mirror.masses) expect(mass).toBeGreaterThanOrEqual(0);
  });

  it('gives no more out of a cell than it holds, on a step far past the stable one', async () => {
    const id = ++entity;
    const gale = { wind: [12, 0, 0] as [number, number, number] };
    const reference = room(gale);
    const mirror = room(gale);
    const start = books(mirror);
    const field = new AirField(rules, mirror);
    field.watchAll = true;
    await compute.run({ fields: [field.frame(id)!] });

    // Four times the step the gale allows: each sub-step's faces sweep twice a cell's volume
    const dt = 0.1;
    field.owed = dt;
    const asked = field.frame(id)!;
    const job = { ...asked, steps: 1, params: { ...asked.params, steps: 1, dt } };
    await compute.run({ fields: [job] });
    settleAir(rules, reference);
    stepAir(rules, reference, dt);
    await bringBack(field, id);

    for (const air of [mirror, reference]) {
      for (const value of air.masses) expect(value).toBeGreaterThanOrEqual(0);
    }
    expectSame(mirror, reference);
    const { mass, energy } = books(mirror);
    expect(Math.abs(mass - start.mass)).toBeLessThan(1e-6);
    expect(Math.abs(energy - start.energy)).toBeLessThan(2);
  });

  it('solves a stiff tie as the reference does, and gives each body what its cells gave', async () => {
    const id = ++entity;
    const small = { size: [4, 4, 4] as [number, number, number], cellSize: 0.035 };
    const reference = room(small);
    const mirror = room(small);
    const field = new AirField<string>(rules, mirror);
    field.watchAll = true;
    await compute.run({ fields: [field.frame(id)!] });
    // Two bodies in the middle cells, ≈ 0.1 W/K into cells of ≈ 0.05 J/K: τ ≈ 0.5 s
    const a = cellOf(mirror, 1, 1, 1);
    const b = cellOf(mirror, 2, 1, 1);
    const ties = new Map<string, AirTie>([
      ['hot', { cells: [a, b], conductances: [0.08, 0.04], temperature: 973.15 }],
      ['cool', { cells: [b], conductances: [0.05], temperature: 283.15 }],
    ]);
    field.setTies(ties);
    const tied = { cells: gatherTies(reference, ties.values()), sums: createTieSums(reference) };
    for (let i = 0; i < 10; i++) {
      field.owed = 0.1;
      const job = field.frame(id)!;
      await compute.run({ fields: [job] });
      settleAir(rules, reference);
      for (let s = 0; s < job.steps; s++) stepAir(rules, reference, job.params.dt as number, tied);
    }
    await bringBack(field, id);

    expectSame(mirror, reference);
    const got = field.takeExchanged();
    const expected = tieExchange(ties, tied.sums, reference.cells);
    for (const key of ['hot', 'cool']) {
      expect(got.get(key)! / expected.get(key)!).toBeCloseTo(1, 2);
    }
  });

  it('keeps a stiff tie bounded and its books whole through stale copies', async () => {
    const id = ++entity;
    const mirror = room({ size: [4, 4, 4], cellSize: 0.035 });
    const start = books(mirror);
    const field = new AirField<string>(rules, mirror);
    field.watchAll = true;
    const cell = cellOf(mirror, 1, 1, 1);
    // A body heavier than its cell, booked from what comes back, frames behind the GPU
    const capacity = 2;
    let temperature = 973.15;
    let got = 0;
    for (let i = 0; i < 240; i++) {
      field.setTies(new Map([['body', { cells: [cell], conductances: [0.1], temperature }]]));
      field.owed += 1 / 60;
      const job = field.frame(id);
      if (job) await compute.run({ fields: [job] });
      if (i % 3 === 0) await new Promise((resolve) => setTimeout(resolve));
      for (const into of field.takeExchanged().values()) {
        got += into;
        temperature += into / capacity;
      }
      for (const t of mirror.temperature) {
        expect(t).toBeGreaterThan(285);
        expect(t).toBeLessThan(980);
      }
    }
    field.setTies(new Map());
    await bringBack(field, id);
    for (const into of field.takeExchanged().values()) got += into;
    expect(got).toBeLessThan(-1);
    expect(temperature).toBeLessThan(973.15);
    const { energy } = books(mirror);
    expect(Math.abs(energy - start.energy)).toBeLessThan(0.05 * Math.abs(got));
    expect(Math.abs(mirror.ledger.heat + got)).toBeLessThan(0.05 * Math.abs(got));
  });

  it('draws gas out of the cells as the reference does, at the cells’ own state', async () => {
    const id = ++entity;
    const small = { size: [4, 4, 4] as [number, number, number], cellSize: 0.035 };
    const reference = room(small);
    const mirror = room(small);
    const oxygen = rules.substance('oxygen');
    const start = books(mirror);
    const field = new AirField<string>(rules, mirror);
    field.watchAll = true;
    await compute.run({ fields: [field.frame(id)!] });
    const a = cellOf(mirror, 1, 1, 1);
    const b = cellOf(mirror, 2, 1, 1);
    // A hot cell the mirror does not know of yet, and a flame drawing more oxygen than b holds
    heat(mirror, a, 20);
    heat(reference, a, 20);
    const held = reference.masses[oxygen.index * reference.cells + b];
    const per = (kg: [number, number]) =>
      new Map<string, AirDraw>([
        ['flame', { cells: [a, b], masses: new Map([[oxygen.index, kg]]) }],
        ['char', { cells: [b], masses: new Map([[oxygen.index, [kg[1]]]]) }],
      ]);
    const expected = new Map<string, { mass: number; enthalpy: number }>();
    for (let i = 0; i < 6; i++) {
      field.addDraws(per([1e-6, held / 4]));
      field.owed = 0.05;
      const job = field.frame(id)!;
      await compute.run({ fields: [job] });
      settleAir(rules, reference);
      const share = 1 / Math.max(1, job.steps);
      for (let s = 0; s < Math.max(1, job.steps); s++) {
        const got = drawFromAir(rules, reference, per([1e-6 * share, (held / 4) * share]));
        for (const [key, d] of got) {
          const e = expected.get(key) ?? { mass: 0, enthalpy: 0 };
          e.mass += d.masses.get(oxygen.index)!;
          e.enthalpy += d.enthalpy;
          expected.set(key, e);
        }
        if (job.steps > 0) stepAir(rules, reference, job.params.dt as number);
      }
    }
    await bringBack(field, id);

    expectSame(mirror, reference);
    const drawn = field.takeDrawn();
    for (const key of ['flame', 'char']) {
      const got = drawn.get(key)!;
      const want = expected.get(key)!;
      expect(got.masses.get(oxygen.index)! / want.mass).toBeCloseTo(1, 3);
      expect(got.enthalpy / want.enthalpy).toBeCloseTo(1, 3);
    }
    const { mass, energy } = books(mirror);
    expect(Math.abs(mass - start.mass)).toBeLessThan(1e-9);
    expect(Math.abs(energy - start.energy)).toBeLessThan(0.05);
  });

  it('burns the oxygen a flame draws where it is taken, as far as each cell gives it', async () => {
    const id = ++entity;
    const small = { size: [4, 4, 4] as [number, number, number], cellSize: 0.035 };
    const reference = room(small);
    const mirror = room(small);
    const oxygen = rules.substance('oxygen');
    const smoke = rules.substance('smoke');
    const start = books(mirror);
    const field = new AirField<string>(rules, mirror);
    field.watchAll = true;
    await compute.run({ fields: [field.frame(id)!] });
    const a = cellOf(mirror, 1, 1, 1);
    const b = cellOf(mirror, 2, 1, 1);
    const held = reference.masses[oxygen.index * reference.cells + b];
    // Per kg of oxygen 1.3e7 J and 1.5 kg of smoke at 1200 K; b is asked for more than it has
    const per = (kg: [number, number]) =>
      new Map<string, AirDraw>([
        [
          'flame',
          {
            cells: [a, b],
            masses: new Map([[oxygen.index, kg]]),
            use: {
              substance: oxygen.index,
              heat: kg.map((mass) => mass * 1.3e7),
              gases: new Map([
                [
                  smoke.index,
                  {
                    mass: kg.map((mass) => mass * 1.5),
                    enthalpy: kg.map((mass) => mass * 1.5 * smoke.cp[smoke.gas] * 1200),
                  },
                ],
              ]),
            },
          },
        ],
      ]);
    let expected = 0;
    let asked = 0;
    for (let i = 0; i < 6; i++) {
      field.addDraws(per([1e-6, held / 4]));
      asked += 1e-6 + held / 4;
      field.owed = 0.05;
      const job = field.frame(id)!;
      await compute.run({ fields: [job] });
      settleAir(rules, reference);
      const share = 1 / Math.max(1, job.steps);
      for (let s = 0; s < Math.max(1, job.steps); s++) {
        const got = drawFromAir(rules, reference, per([1e-6 * share, (held / 4) * share]));
        expected += got.get('flame')!.masses.get(oxygen.index)!;
        if (job.steps > 0) stepAir(rules, reference, job.params.dt as number);
      }
    }
    await bringBack(field, id);

    expectSame(mirror, reference);
    const got = field.takeDrawn().get('flame')!;
    expect(expected).toBeLessThan(asked);
    expect(got.masses.get(oxygen.index)! / expected).toBeCloseTo(1, 3);
    expect(got.asked.get(oxygen.index)! / asked).toBeCloseTo(1, 9);
    expect(got.draws).toBe(6);
    // What is used up where it is leaves nothing to carry off
    expect(got.enthalpy).toBe(0);
    expect(mirror.ledger.unmet[oxygen.index]).toBe(0);
    const { mass, energy } = books(mirror);
    expect(Math.abs(mass - start.mass)).toBeLessThan(1e-9);
    expect(Math.abs(energy - start.energy)).toBeLessThan(0.5);
  });

  it('keeps the books and the flow of the whole grid with the gases and heat of the watched tiles alone', async () => {
    // Three by three tiles: the heat goes in and is read in the first, the flow carries it on
    const props: Partial<AirProps> = { size: [20, 8, 18], open: { sides: true, top: true } };
    const cell = cellOf(room(props), 3, 1, 4);
    const watched: Box = { center: [1, 0.5, 1], size: [1.5, 1, 1.5] };
    const push: Push = {
      shape: { kind: 'box', center: [1, 0.5, 1.1], size: [0.75, 0.5, 0.75] },
      impulse: [0.4, 0.05, 0.2],
    };
    const moves: Record<number, [number, number]> = { 4: [1, 0], 7: [-1, 1] };
    // The same frames, through copies that come back late, read whole and read in part
    const run = async (whole: boolean) => {
      const id = ++entity;
      const air = room(props);
      const start = books(air);
      const field = new AirField(rules, air);
      field.watchAll = whole;
      const late: (() => void)[] = [];
      let held = true;
      const send = async () => {
        const job = field.frame(id);
        if (!job) return false;
        if (job.readback) {
          const { done } = job.readback;
          job.readback.done = (copy) => {
            if (held) late.push(() => done(copy));
            else done(copy);
          };
        }
        await compute.run({ fields: [job] });
        await new Promise((resolve) => setTimeout(resolve));
        return true;
      };
      for (let i = 0; i < 12; i++) {
        if (i === 0) field.addPushes([push]);
        if (moves[i]) field.shift(...moves[i]);
        if (i < 8) heat(air, cell, 300);
        field.watch(watched);
        field.owed = 0.03;
        await send();
        if (i % 3 === 2) for (const receive of late.splice(0)) receive();
      }
      held = false;
      for (const receive of late.splice(0)) receive();
      field.watch(watched);
      while (await send()) field.watch(watched);
      return { air, start };
    };
    const whole = await run(true);
    const part = await run(false);

    // The unwatched tiles come back as f32 sums of some 6 kg and 2 MJ each: the books close
    // to a few units in the last place of those, over the 54 kg and 16 MJ of the grid
    for (const { air, start } of [whole, part]) {
      const { mass, energy } = books(air);
      expect(Math.abs(mass - start.mass)).toBeLessThan(1e-5);
      expect(Math.abs(energy - start.energy)).toBeLessThan(3);
    }
    for (const axis of ['u', 'v', 'w', 'density'] as const) {
      for (let i = 0; i < whole.air[axis].length; i++) {
        expect(part.air[axis][i]).toBe(whole.air[axis][i]);
      }
    }
    const { tiling } = part.air.changes;
    const tile = tiling.tileOf(cell);
    for (let c = 0; c < part.air.cells; c++) {
      if (tiling.tileOf(c) !== tile) continue;
      expect(Math.abs(part.air.temperature[c] - whole.air.temperature[c])).toBeLessThan(1e-3);
    }
    expect(part.air.temperature[cell] - 293.15).toBeGreaterThan(0.5);
  });
});
