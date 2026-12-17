import { Physics } from '@physics';
import { createNoise4D } from 'simplex-noise';
import { beforeAll, describe, expect, it } from 'vitest';
import { cutRows, KernelCall } from '../kernel';
import {
  boxPlane,
  FIELD_LAW,
  FIELD_SHAPE,
  fieldSource,
  fluidFly,
  gridScalar,
  gridVelocity,
  simplexNoise4,
  simplexNoise4Vector,
  spinTurn,
} from '../library';
import { loadKernels } from '../load';
import type { KernelModule } from '../module';
import { simplexTables } from '../noise';
import { Table } from '../table';
import { seeded } from './harness';

const ROWS = 1003;
const SIZE = [9, 6, 7] as const;
const [NX, NY, NZ] = SIZE;
const ORIGIN = [-2, 0.5, 3] as const;
const CELL = 0.25;

let kernels: KernelModule;
beforeAll(async () => {
  kernels = await loadKernels();
});

// Points about the grid, some outside it, in a table's `point` column
function scatter(
  table: { count: number; plane(column: 'point', k: number): Float32Array },
  random: () => number,
): void {
  table.count = ROWS;
  for (let k = 0; k < 3; k++) {
    const plane = table.plane('point', k);
    for (let row = 0; row < ROWS; row++) {
      plane[row] = ORIGIN[k] + (random() * 1.2 - 0.1) * SIZE[k] * CELL;
    }
  }
}

// A grid's values in the module's memory
function grid(values: Float32Array) {
  const block = kernels.take(values.length * 4);
  block.f32().set(values);
  return block;
}

describe('the grid kernels', () => {
  it("give a staggered grid's velocity at each point, and what lies beyond it outside", () => {
    const random = seeded(1);
    const faces = (sx: number, sy: number, sz: number) =>
      Float32Array.from({ length: sx * sy * sz }, () => random() * 8 - 4);
    const u = faces(NX + 1, NY, NZ);
    const v = faces(NX, NY + 1, NZ);
    const w = faces(NX, NY, NZ + 1);
    const table = new Table(kernels, { point: 3, air: 3 }, ROWS);
    scatter(table, random);
    const beyond = [0.5, -1, 2];
    const call = new KernelCall(kernels, gridVelocity).set({
      origin: ORIGIN,
      perCell: 1 / CELL,
      size: SIZE,
      scale: 10,
      beyond,
      u: grid(u).address,
      v: grid(v).address,
      w: grid(w).address,
      point: table.addresses('point'),
      out: table.addresses('air'),
    });
    call.run(0, table.rows);
    const expected: [number, number, number] = [0, 0, 0];
    let outside = 0;
    for (let row = 0; row < ROWS; row++) {
      const at = [0, 1, 2].map((k) => (table.plane('point', k)[row] - ORIGIN[k]) / CELL);
      const within = at.every((c, k) => c >= 0 && c <= SIZE[k]);
      if (within) {
        Physics.Grid.Staggered.velocityAt(
          expected,
          { nx: NX, ny: NY, nz: NZ, u, v, w },
          at[0],
          at[1],
          at[2],
        );
      } else {
        outside++;
      }
      for (let k = 0; k < 3; k++) {
        expect(table.plane('air', k)[row]).toBeCloseTo(within ? expected[k] * 10 : beyond[k], 3);
      }
    }
    expect(outside).toBeGreaterThan(100);
    expect(outside).toBeLessThan(ROWS - 100);
  });

  it("interpolate a field held at the cells' centers", () => {
    const random = seeded(2);
    const field = Float32Array.from({ length: NX * NY * NZ }, () => random() * 5);
    const table = new Table(kernels, { point: 3, value: 1 }, ROWS);
    scatter(table, random);
    new KernelCall(kernels, gridScalar)
      .set({
        origin: ORIGIN,
        perCell: 1 / CELL,
        size: SIZE,
        beyond: -1,
        field: grid(field).address,
        point: table.addresses('point'),
        out: table.address('value'),
      })
      .run(0, table.rows);
    for (let row = 0; row < ROWS; row++) {
      const at = [0, 1, 2].map((k) => (table.plane('point', k)[row] - ORIGIN[k]) / CELL);
      const expected = at.every((c, k) => c >= 0 && c <= SIZE[k])
        ? Physics.Grid.Staggered.sample(field, NX, NY, NZ, at[0] - 0.5, at[1] - 0.5, at[2] - 0.5)
        : -1;
      expect(table.plane('value')[row]).toBeCloseTo(expected, 4);
    }
  });
});

describe('the noise kernel', () => {
  it("returns the simplex-noise package's 4D noise for the same tables", () => {
    const noise = createNoise4D(seeded(7));
    const tables = simplexTables(kernels, seeded(7));
    const table = new Table(kernels, { point: 3, value: 1 }, ROWS);
    scatter(table, seeded(3));
    const frequency = 1 / 0.3;
    const offset = [31.4, 0, 47.2];
    new KernelCall(kernels, simplexNoise4)
      .set({
        frequency,
        offset,
        w: 1.7,
        perm: tables.perm.address,
        grad: tables.grad.map((block) => block.address),
        point: table.addresses('point'),
        out: table.address('value'),
      })
      .run(0, table.rows);
    let span = 0;
    for (let row = 0; row < ROWS; row++) {
      const [x, y, z] = [0, 1, 2].map((k) => table.plane('point', k)[row] * frequency + offset[k]);
      const expected = noise(x, y, z, 1.7);
      span = Math.max(span, Math.abs(expected));
      expect(table.plane('value')[row]).toBeCloseTo(expected, 3);
    }
    expect(span).toBeGreaterThan(0.5);
  });
  it('gives a vector of three noises of one function, each at its own offset', () => {
    const noise = createNoise4D(seeded(7));
    const tables = simplexTables(kernels, seeded(7));
    const table = new Table(kernels, { point: 3, value: 3 }, ROWS);
    scatter(table, seeded(5));
    const frequency = 1 / 0.3;
    const offsets = [
      [0, 0, 0],
      [31.4, 0, 0],
      [0, 47.2, 0],
    ];
    new KernelCall(kernels, simplexNoise4Vector)
      .set({
        frequency,
        offset: offsets.flat(),
        w: 2.5,
        perm: tables.perm.address,
        grad: tables.grad.map((block) => block.address),
        point: table.addresses('point'),
        out: table.addresses('value'),
      })
      .run(0, table.rows);
    for (let row = 0; row < ROWS; row++) {
      const [x, y, z] = [0, 1, 2].map((k) => table.plane('point', k)[row] * frequency);
      for (let k = 0; k < 3; k++) {
        const [ox, oy, oz] = offsets[k];
        expect(table.plane('value', k)[row]).toBeCloseTo(noise(x + ox, y + oy, z + oz, 2.5), 3);
      }
    }
  });
});

describe('the flight kernel', () => {
  // Bodies thrown through moving air, some with no drag at all
  function thrown() {
    const random = seeded(4);
    const table = new Table(kernels, { position: 3, velocity: 3, flow: 3, rate: 1 }, ROWS);
    table.count = ROWS;
    for (let row = 0; row < ROWS; row++) {
      for (let k = 0; k < 3; k++) {
        table.plane('position', k)[row] = random() * 20 - 10;
        table.plane('velocity', k)[row] = random() * 30 - 15;
        table.plane('flow', k)[row] = random() * 6 - 3;
      }
      table.plane('rate')[row] = row % 7 === 0 ? 0 : 0.5 + random() * 12;
    }
    const call = new KernelCall(kernels, fluidFly).set({
      gravity: 9.81,
      dt: 1 / 60,
      flow: table.addresses('flow'),
      rate: table.address('rate'),
      position: table.addresses('position'),
      velocity: table.addresses('velocity'),
    });
    return { table, call };
  }

  it('moves each body as Physics.Fluid.flyThroughAir does', () => {
    const { table, call } = thrown();
    const read = (column: 'position' | 'velocity' | 'flow', row: number) =>
      [0, 1, 2].map((k) => table.plane(column, k)[row]) as [number, number, number];
    const expected: { position: number[]; velocity: number[] }[] = [];
    for (let row = 0; row < ROWS; row++) {
      const position = read('position', row);
      const velocity = Float64Array.from(read('velocity', row));
      Physics.Fluid.flyThroughAir(
        position,
        velocity as never,
        read('flow', row),
        table.plane('rate')[row],
        9.81,
        1 / 60,
      );
      expected.push({ position, velocity: [...velocity] });
    }
    call.run(0, table.rows);
    for (let row = 0; row < ROWS; row++) {
      for (let k = 0; k < 3; k++) {
        expect(table.plane('position', k)[row]).toBeCloseTo(expected[row].position[k], 4);
        expect(table.plane('velocity', k)[row]).toBeCloseTo(expected[row].velocity[k], 4);
      }
    }
  });

  it('gives the same whether the rows are worked on at once or a run at a time', () => {
    const whole = thrown();
    const cut = thrown();
    whole.call.run(0, whole.table.rows);
    const runs = cutRows(cut.table.rows, 5, kernels.quad);
    expect(runs).toHaveLength(5);
    expect(runs[0][0]).toBe(0);
    expect(runs[4][1]).toBe(cut.table.rows);
    for (const [from, to] of runs.reverse()) cut.call.run(from, to);
    for (const column of ['position', 'velocity'] as const) {
      for (let k = 0; k < 3; k++) {
        expect([...cut.table.plane(column, k)]).toEqual([...whole.table.plane(column, k)]);
      }
    }
  });
});

describe('the contact kernel', () => {
  const CONTACT = { restitution: 0.2, soft: 0.5, friction: 0.6 };
  const COLUMNS = {
    normal: 3,
    distance: 1,
    half: 3,
    rotation: 4,
    velocity: 3,
    spin: 3,
    out: 1,
  } as const;

  // Boxes about planes of every lie, each in, across or clear of its own
  function setUp() {
    const random = seeded(5);
    const signed = () => 2 * random() - 1;
    const unit = (length: number) => {
      const of = Array.from({ length }, signed);
      const size = Math.hypot(...of);
      return of.map((value) => value / size);
    };
    const bodies = {
      position: new Float64Array(3 * ROWS),
      velocity: new Float32Array(3 * ROWS),
      rotation: new Float32Array(4 * ROWS),
      spin: new Float32Array(3 * ROWS),
      half: new Float32Array(3 * ROWS),
    };
    const normals: number[][] = [];
    const table = new Table(kernels, COLUMNS, ROWS);
    table.count = ROWS;
    for (let row = 0; row < ROWS; row++) {
      const normal = row % 3 === 0 ? [0, 1, 0] : unit(3);
      const distance = 0.12 * random() - 0.02;
      normals.push(normal);
      for (let k = 0; k < 3; k++) {
        bodies.position[3 * row + k] = normal[k] * distance;
        bodies.velocity[3 * row + k] = 3 * signed();
        bodies.spin[3 * row + k] = 10 * signed();
        bodies.half[3 * row + k] = 0.02 + 0.06 * random();
        table.plane('normal', k)[row] = normal[k];
        table.plane('velocity', k)[row] = bodies.velocity[3 * row + k];
        table.plane('spin', k)[row] = bodies.spin[3 * row + k];
        table.plane('half', k)[row] = bodies.half[3 * row + k];
      }
      table.plane('distance')[row] = distance;
      unit(4).forEach((value, k) => {
        bodies.rotation[4 * row + k] = value;
        table.plane('rotation', k)[row] = value;
      });
    }
    const call = new KernelCall(kernels, boxPlane).set({
      ...CONTACT,
      held: Physics.Contact.BOX_HELD,
      passes: Physics.Contact.BOX_PASSES,
      normal: table.addresses('normal'),
      distance: table.address('distance'),
      half: table.addresses('half'),
      rotation: table.addresses('rotation'),
      velocity: table.addresses('velocity'),
      spin: table.addresses('spin'),
      out: table.address('out'),
    });
    return { bodies, normals, table, call };
  }

  it('holds each box against its plane as the formula does', () => {
    const { bodies, normals, table, call } = setUp();
    call.run(0, table.rows);
    let touched = 0;
    for (let row = 0; row < ROWS; row++) {
      const [nx, ny, nz] = normals[row];
      const before = bodies.position.slice(3 * row, 3 * row + 3);
      const touches = Physics.Contact.boxOnPlane(bodies, row, nx, ny, nz, 0, CONTACT);
      const out = table.plane('out')[row];
      expect(out > 0).toBe(touches);
      if (touches) touched++;
      for (let k = 0; k < 3; k++) {
        expect(before[k] + normals[row][k] * out).toBeCloseTo(bodies.position[3 * row + k], 5);
        expect(table.plane('velocity', k)[row]).toBeCloseTo(bodies.velocity[3 * row + k], 3);
        expect(table.plane('spin', k)[row]).toBeCloseTo(bodies.spin[3 * row + k], 1);
      }
    }
    expect(touched).toBeGreaterThan(ROWS / 4);
    expect(touched).toBeLessThan(ROWS);
  });

  it('gives the same numbers a run of rows at a time, however many quads it takes at once', () => {
    const whole = setUp();
    whole.call.run(0, whole.table.rows);
    const cut = setUp();
    for (const [from, to] of cutRows(cut.table.rows, 7, kernels.quad)) cut.call.run(from, to);
    for (const column of ['velocity', 'spin'] as const) {
      for (let k = 0; k < 3; k++) {
        expect([...cut.table.plane(column, k).subarray(0, ROWS)]).toEqual([
          ...whole.table.plane(column, k).subarray(0, ROWS),
        ]);
      }
    }
  });
});

describe('the module', () => {
  it('reads each kernel by as many words of params as the kernel is declared with', () => {
    expect(() => new KernelCall(kernels, gridVelocity)).not.toThrow();
    expect(() => new KernelCall(kernels, gridScalar)).not.toThrow();
    expect(() => new KernelCall(kernels, simplexNoise4)).not.toThrow();
    expect(() => new KernelCall(kernels, simplexNoise4Vector)).not.toThrow();
    expect(() => new KernelCall(kernels, fluidFly)).not.toThrow();
    expect(() => new KernelCall(kernels, boxPlane)).not.toThrow();
    expect(() => new KernelCall(kernels, { name: 'fluid_fly', layout: { dt: 'f32' } })).toThrow(
      /declared with 1 words/,
    );
  });

  it('keeps a table through its memory growing', () => {
    const table = new Table(kernels, { value: 1 }, 10);
    expect(table.capacity).toBe(12);
    table.plane('value')[9] = 42;
    const before = kernels.memory.buffer.byteLength;
    kernels.take(before + 65536);
    expect(kernels.memory.buffer.byteLength).toBeGreaterThan(before);
    expect(table.plane('value')[9]).toBe(42);
  });

  it('works on whole quads only', () => {
    const { quad } = kernels;
    expect(kernels.quads(1)).toBe(quad);
    expect(kernels.quads(quad)).toBe(quad);
    expect(() => kernels.run('fluid_fly', 0, 0, quad + 1)).toThrow(/whole quads/);
    expect(cutRows(2 * quad, 8, quad)).toEqual([
      [0, quad],
      [quad, 2 * quad],
    ]);
  });
});

describe('the spin kernel', () => {
  it('turns each body as far as a spin dying away has, as half-angle cosine and sine', () => {
    const random = seeded(5);
    const decay = 0.8;
    const table = new Table(kernels, { age: 1, rate: 1, cos: 1, sin: 1 }, ROWS);
    table.count = ROWS;
    for (let row = 0; row < ROWS; row++) {
      table.plane('age')[row] = row % 11 === 0 ? 0 : random() * 20;
      table.plane('rate')[row] = random() * 60 - 30;
    }
    new KernelCall(kernels, spinTurn)
      .set({
        decay,
        age: table.address('age'),
        rate: table.address('rate'),
        cos: table.address('cos'),
        sin: table.address('sin'),
      })
      .run(0, table.rows);
    for (let row = 0; row < ROWS; row++) {
      const age = table.plane('age')[row];
      const half = (table.plane('rate')[row] * decay * Physics.approach(age, decay)) / 2;
      expect(table.plane('cos')[row]).toBeCloseTo(Math.cos(half), 5);
      expect(table.plane('sin')[row]).toBeCloseTo(Math.sin(half), 5);
    }
  });
});

describe('the field kernel', () => {
  it('adds up what the sources that reach each point give it, as Physics.Field.sample does', () => {
    const random = seeded(9);
    const sum = Physics.Field.sum([
      {
        region: { kind: 'sphere', center: [1, 2, -1], radius: 3 },
        law: { kind: 'radial', strength: -40, core: 0.5 },
        at: [1, 2, -1],
        damping: 2,
      },
      {
        region: { kind: 'cylinder', base: [-2, -1, 0], radius: 2.5, height: 4 },
        law: { kind: 'uniform', acceleration: [0, 12, -3] },
        at: [0, 0, 0],
        damping: 0,
      },
      {
        region: { kind: 'capsule', from: [-3, 0, -3], to: [2, 3, 1], radius: 1.5 },
        law: { kind: 'radial', strength: 25, core: 1, falloff: 'inverseSquare' },
        at: [0, 1, -1],
        damping: 0.5,
      },
      {
        region: { kind: 'box', center: [2, 0, 2], size: [4, 3, 5] },
        law: { kind: 'radial', strength: 9, core: 0 },
        at: [2, 0, 2],
        damping: 1,
      },
    ]);
    const table = new Table(kernels, { point: 3, gained: 3, rate: 1 }, ROWS);
    table.count = ROWS;
    for (let row = 0; row < ROWS; row++) {
      for (let k = 0; k < 3; k++) table.plane('point', k)[row] = random() * 9 - 4.5;
    }
    // A point on a radial source itself
    for (let k = 0; k < 3; k++) table.plane('point', k)[7] = [2, 0, 2][k];
    const call = new KernelCall(kernels, fieldSource).set({
      point: table.addresses('point'),
      gained: table.addresses('gained'),
      rate: table.address('rate'),
    });
    sum.sources.forEach(({ region, law, at, damping }, i) => {
      const [low, high] = sum.bounds[i];
      call.set({ low, high, damping });
      if (region.kind === 'sphere') {
        call.set({ shape: FIELD_SHAPE.sphere, a: region.center, radius: region.radius });
      } else if (region.kind === 'cylinder') {
        call.set({
          shape: FIELD_SHAPE.cylinder,
          a: region.base,
          b: [0, region.height, 0],
          radius: region.radius,
        });
      } else if (region.kind === 'capsule') {
        call.set({
          shape: FIELD_SHAPE.capsule,
          a: region.from,
          b: region.to,
          radius: region.radius,
        });
      } else if (region.kind === 'box') {
        call.set({ shape: FIELD_SHAPE.box, a: region.center, b: region.size.map((s) => s / 2) });
      }
      if (law.kind === 'uniform') call.set({ law: FIELD_LAW.uniform, at: law.acceleration });
      else {
        call.set({
          law: law.falloff === 'inverseSquare' ? FIELD_LAW.inverseSquare : FIELD_LAW.constant,
          at,
          strength: law.strength,
          core: law.core,
        });
      }
      call.run(0, table.rows);
    });
    const expected = [0, 0, 0];
    let reached = 0;
    for (let row = 0; row < ROWS; row++) {
      const point = [0, 1, 2].map((k) => table.plane('point', k)[row]);
      const rate = Physics.Field.sample(expected, 0, sum, point);
      if (rate > 0 || expected.some((value) => value !== 0)) reached++;
      for (let k = 0; k < 3; k++) {
        expect(table.plane('gained', k)[row]).toBeCloseTo(expected[k], 3);
      }
      expect(table.plane('rate')[row]).toBeCloseTo(rate, 5);
    }
    expect(reached).toBeGreaterThan(ROWS / 4);
  });
});
