import type { FieldJob } from '@renderer/frame/fields';
import { FieldStage } from '@renderer/webGPU/renderer/compute/fields/FieldStage';
import { HeadlessCompute } from '@renderer/webGPU/renderer/compute/HeadlessCompute';
import { beforeAll, describe, expect, it } from 'vitest';
import { STANDARD_CONTENT } from '../../content/standard';
import { createAir } from '../../core/medium';
import { compileRules } from '../../core/rules';
import { createGrid } from '../../solver/grid';
import { substepSurface } from '../../surface/step';
import {
  leastLayer,
  createSurface,
  energyReceived,
  pourOnto,
  settleSurface,
  type Surface,
  totalEnergy,
  totalMass,
} from '../../surface/surface';
import { SurfaceField } from '../SurfaceField';

// The surface's kernels (run by the renderer's FieldStage as the renderer runs it) against the
// CPU reference step: the same surface taken the same sub-steps must come out the same, to what
// an f32 holds.

const rules = compileRules(STANDARD_CONTENT);
const WIDTH = 16;
const HEIGHT = 12;

let compute: HeadlessCompute;
let entity = 0;

beforeAll(async () => {
  compute = await HeadlessCompute.create(() => [new FieldStage()]);
});

function air() {
  const medium = createAir(rules.substances.length);
  medium.temperature = 298.15;
  medium.surroundings = 298.15;
  medium.speed = 1;
  return medium;
}

// A slope with a hollow, a hot pool at the top, a patch of ice and a wet film
function ground(): Surface {
  const grid = createGrid(WIDTH, HEIGHT, 0.01);
  const terrain = new Float64Array(WIDTH * HEIGHT);
  for (let i = 0; i < terrain.length; i++) {
    const x = i % WIDTH;
    const y = Math.floor(i / WIDTH);
    terrain[i] = 2e-4 * x - (x > 9 && x < 13 && y > 3 && y < 8 ? 1e-3 : 0);
  }
  const surface = createSurface(rules, {
    grid,
    substance: 'water',
    terrain,
    ground: { substance: 'stone', depth: 0.05, temperature: 288.15 },
    flow: { gravity: 9.81, viscosity: 1e-6, roughness: 0.01 },
  });
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const i = x + y * WIDTH;
      if (x >= 12 && y < 4) pourOnto(surface, i, 2e-4, 350);
      else if (x < 4 && y >= 8) pourOnto(surface, i, 1e-4, 263.15);
      else if (y === 6) pourOnto(surface, i, 4e-6, 293.15);
    }
  }
  settleSurface(rules, surface);
  return surface;
}

/** Runs the frame the field asks for. */
async function frame(field: SurfaceField, id: number): Promise<FieldJob> {
  const job = field.frame(id, air())!;
  await compute.run({ fields: [job] });
  return job;
}

/** Frames with no work until the mirror is the state the last work left. */
async function bringBack(field: SurfaceField, id: number): Promise<void> {
  for (let job = field.frame(id, air()); job; job = field.frame(id, air())) {
    await compute.run({ fields: [job] });
    await new Promise((resolve) => setTimeout(resolve));
  }
}

function expectSame(mirror: Surface, reference: Surface): void {
  const mass = totalMass(reference);
  for (let i = 0; i < mirror.mass.length; i++) {
    expect(mirror.mass[i]).toBeCloseTo(reference.mass[i], 9);
    expect(mirror.groundTemperature[i]).toBeCloseTo(reference.groundTemperature[i], 3);
    if (reference.mass[i] > 1e-7) {
      expect(mirror.temperature[i]).toBeCloseTo(reference.temperature[i], 3);
      expect(mirror.solid[i]).toBeCloseTo(reference.solid[i], 9);
    }
  }
  expect(totalMass(mirror) / mass).toBeCloseTo(1, 6);
  expect(mirror.ledger.massOut / reference.ledger.massOut).toBeCloseTo(1, 5);
  expect(mirror.ledger.convection / reference.ledger.convection).toBeCloseTo(1, 5);
  expect(mirror.ledger.radiation / reference.ledger.radiation).toBeCloseTo(1, 5);
}

describe('the surface on the GPU', () => {
  it('keeps the thinning front of a spreading film a layer or nothing', async () => {
    const id = ++entity;
    const mirror = createSurface(rules, {
      grid: createGrid(24, 8, 0.01),
      substance: 'water',
      ground: { substance: 'stone', depth: 0.05, temperature: 293.15 },
      flow: { gravity: 9.81, viscosity: 1e-6, roughness: 0.01 },
    });
    const field = new SurfaceField(rules, mirror);
    // Saturated air: the film dries nowhere, so only its own spreading thins it
    const medium = createAir(rules.substances.length);
    medium.vapor[rules.substance('water').index] = 2400;
    const run = async () => {
      const job = field.frame(id, medium);
      if (job) await compute.run({ fields: [job] });
    };
    await run();
    const least = leastLayer(mirror);
    for (let f = 0; f < 120; f++) {
      if (f < 40) {
        pourOnto(mirror, 12 + 4 * 24, 2e-5, 275.15);
        settleSurface(rules, mirror);
      }
      field.owed += 0.5;
      await run();
    }
    for (let i = 0; i < 8 && field.frame(id, medium); i++) await run();

    for (let i = 0; i < mirror.mass.length; i++) {
      expect(Number.isFinite(mirror.groundHeat[i])).toBe(true);
      expect(mirror.mass[i] === 0 || mirror.mass[i] >= least * 0.999).toBe(true);
    }
    expect(totalMass(mirror) + mirror.ledger.massOut - mirror.ledger.massIn).toBeCloseTo(0, 9);
    // Nothing dries in this air: what left, left as less than a layer
    expect(mirror.ledger.massOut).toBeGreaterThan(0);
  });
  it('flows, melts and dries as the reference does', async () => {
    const id = ++entity;
    const reference = ground();
    const mirror = ground();
    const field = new SurfaceField(rules, mirror);
    const medium = air();

    let steps = 0;
    for (let i = 0; i < 6; i++) {
      field.owed = 0.5;
      const job = await frame(field, id);
      for (let s = 0; s < job.steps; s++) {
        substepSurface(rules, reference, medium, job.params.dt as number);
      }
      steps += job.steps;
    }
    await bringBack(field, id);

    expect(steps).toBeGreaterThan(20);
    expectSame(mirror, reference);
    // The water went somewhere: the hollow filled, the film on the slope moved
    expect(reference.mass[10 + 5 * WIDTH]).toBeGreaterThan(1e-5);
  });

  it('takes what is poured on its mirror, and keeps the books through a stale copy', async () => {
    const id = ++entity;
    const reference = ground();
    const mirror = ground();
    const field = new SurfaceField(rules, mirror);
    const medium = air();
    await frame(field, id);

    const cell = 3 + 2 * WIDTH;
    for (let i = 0; i < 5; i++) {
      // Both are written before the frame that sends the change
      pourOnto(mirror, cell, 5e-5, 320);
      pourOnto(reference, cell, 5e-5, 320);
      settleSurface(rules, reference);
      field.owed = 0.2;
      const job = await frame(field, id);
      for (let s = 0; s < job.steps; s++) {
        substepSurface(rules, reference, medium, job.params.dt as number);
      }
    }
    await bringBack(field, id);
    expectSame(mirror, reference);
    const balance = (surface: Surface) => totalEnergy(surface) - energyReceived(surface);
    expect(balance(mirror) / balance(reference)).toBeCloseTo(1, 4);
  });

  it('gives a taker no water twice while the copies lag', async () => {
    const id = ++entity;
    const mirror = ground();
    const field = new SurfaceField(rules, mirror);
    // What is on the surface less what the books say came and went: it must not move
    const books = () => totalMass(mirror) + mirror.ledger.massOut - mirror.ledger.massIn;
    const start = books();
    await frame(field, id);

    // A body soaking up a third of a cell's water each frame, off whatever the mirror shows;
    // the copies come back when they come
    const cell = 13 + 1 * WIDTH;
    let taken = 0;
    for (let i = 0; i < 12; i++) {
      const sip = mirror.mass[cell] / 3;
      mirror.enthalpy[cell] -= (sip / mirror.mass[cell]) * mirror.enthalpy[cell];
      mirror.mass[cell] -= sip;
      taken += sip;
      field.owed = 0.05;
      await frame(field, id);
    }
    await bringBack(field, id);

    expect(taken).toBeGreaterThan(1e-4);
    expect(books() + taken).toBeCloseTo(start, 8);
    for (let i = 0; i < mirror.mass.length; i++) expect(mirror.mass[i]).toBeGreaterThanOrEqual(0);
  });

  it('lets a cooler draw no more heat than the water that is still there holds', async () => {
    const id = ++entity;
    const mirror = ground();
    const field = new SurfaceField(rules, mirror);
    const books = () => totalEnergy(mirror) - energyReceived(mirror);
    const start = books();
    await frame(field, id);

    // Something at -10 °C chilling the hot pool's cells hard, off whatever the mirror shows,
    // while the pool runs off down the slope
    const cold = 263.15;
    const { cp } = mirror.substance;
    let drawn = 0;
    for (let i = 0; i < 20; i++) {
      for (let y = 0; y < 4; y++) {
        for (let x = 12; x < WIDTH; x++) {
          const cell = x + y * WIDTH;
          if (!(mirror.mass[cell] > 0) || !(mirror.temperature[cell] > cold)) continue;
          const heat = 0.8 * mirror.mass[cell] * cp[1] * (mirror.temperature[cell] - cold);
          mirror.enthalpy[cell] -= heat;
          mirror.ledger.contact -= heat;
          drawn += heat;
        }
      }
      settleSurface(rules, mirror);
      field.owed = 1;
      await frame(field, id);
    }
    await bringBack(field, id);

    expect(drawn).toBeGreaterThan(100);
    expect(books()).toBeCloseTo(start, 1);
    for (let i = 0; i < mirror.mass.length; i++) {
      expect(mirror.groundTemperature[i]).toBeGreaterThan(cold - 1);
      if (mirror.mass[i] > 0) expect(mirror.temperature[i]).toBeGreaterThan(cold - 1);
    }
  });
});
