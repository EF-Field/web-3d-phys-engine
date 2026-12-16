import { describe, expect, it } from 'vitest';
import {
  diffuse,
  diffuseStep,
  diffusionStableStep,
  exchangeRates,
  exchangeStableStep,
  faceConductance,
} from '../diffusion';
import { cellCount, cellIndex, createGrid } from '../grid';
import { diffuseImplicit, jacobiSolve } from '../jacobi';
import {
  owedSteps,
  applyPipeFlow,
  createPipeFlow,
  flowLiquid,
  pipeStableStep,
  pipeStep,
  type PipeParams,
} from '../pipes';

const sum = (field: Float64Array): number => field.reduce((total, value) => total + value, 0);
const spread = (field: Float64Array): number =>
  field.reduce((max, value) => Math.max(max, value), -Infinity) -
  field.reduce((min, value) => Math.min(min, value), Infinity);

describe('diffusion', () => {
  const grid = createGrid(16, 12, 0.1);
  const count = cellCount(grid);

  function spike(): Float64Array {
    const field = new Float64Array(count).fill(1);
    field[cellIndex(grid, 5, 4)] = 100;
    return field;
  }

  it('keeps the total and flattens the field', () => {
    const field = spike();
    const total = sum(field);
    const steps = diffuse(grid, field, 1e-3, 4000, new Float64Array(count));
    expect(steps).toBeGreaterThan(1);
    expect(sum(field)).toBeCloseTo(total, 9);
    expect(spread(field)).toBeLessThan(1e-3);
    expect(field[0]).toBeCloseTo(total / count, 3);
  });

  it('never leaves the range it started in', () => {
    const field = spike();
    const scratch = new Float64Array(count);
    for (let i = 0; i < 50; i++) {
      diffuse(grid, field, 1e-3, 0.7, scratch);
      for (const value of field) {
        expect(value).toBeGreaterThanOrEqual(1 - 1e-12);
        expect(value).toBeLessThanOrEqual(100);
      }
    }
  });

  it('overshoots past the stated bound and not within it', () => {
    const alpha = 1e-3;
    const bound = diffusionStableStep(grid, alpha);
    const checker = new Float64Array(count);
    for (let y = 0; y < grid.height; y++) {
      for (let x = 0; x < grid.width; x++) checker[cellIndex(grid, x, y)] = (x + y) % 2;
    }
    const next = new Float64Array(count);
    diffuseStep(grid, checker, alpha, bound, next);
    expect(spread(next)).toBeLessThanOrEqual(1 + 1e-12);
    diffuseStep(grid, checker, alpha, bound * 1.5, next);
    expect(spread(next)).toBeGreaterThan(1);
  });

  it('spreads a point like the heat kernel', () => {
    const wide = createGrid(41, 41, 0.05);
    const field = new Float64Array(cellCount(wide));
    field[cellIndex(wide, 20, 20)] = 1;
    const alpha = 2e-4;
    const time = 5;
    diffuse(wide, field, alpha, time, new Float64Array(field.length));
    // Variance of a diffusing point along one axis: 2·α·t
    let variance = 0;
    for (let y = 0; y < wide.height; y++) {
      for (let x = 0; x < wide.width; x++) {
        variance += field[cellIndex(wide, x, y)] * ((x - 20) * wide.cellSize) ** 2;
      }
    }
    expect(variance).toBeCloseTo(2 * alpha * time, 6);
  });

  it('exchanges through faces in series and sums to nothing', () => {
    expect(faceConductance(2, 2)).toBe(2);
    expect(faceConductance(3, 0)).toBe(0);
    expect(faceConductance(1, 3)).toBeCloseTo(1.5, 12);

    const potential = new Float64Array(count);
    const conductance = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      potential[i] = Math.sin(i * 1.7) * 10;
      conductance[i] = 0.5 + ((i * 7) % 5);
    }
    // An insulating cell takes no part
    const wall = cellIndex(grid, 8, 6);
    conductance[wall] = 0;
    const rate = new Float64Array(count);
    exchangeRates(grid, potential, conductance, rate);
    expect(rate[wall]).toBe(0);
    expect(Math.abs(sum(rate))).toBeLessThan(1e-9);
  });

  it('states the step a varying capacity allows', () => {
    const potential = new Float64Array(count);
    const conductance = new Float64Array(count).fill(2);
    const capacity = new Float64Array(count).fill(8);
    capacity[cellIndex(grid, 3, 3)] = 1;
    const bound = exchangeStableStep(grid, capacity, conductance);
    expect(bound).toBeCloseTo(1 / 8, 12);

    // At the bound the light cell lands on the mean of its neighbours, not past it
    potential[cellIndex(grid, 3, 3)] = 10;
    const rate = new Float64Array(count);
    exchangeRates(grid, potential, conductance, rate);
    const i = cellIndex(grid, 3, 3);
    expect(potential[i] + (rate[i] * bound) / capacity[i]).toBeCloseTo(0, 12);
  });
});

describe('jacobi', () => {
  const grid = createGrid(12, 10, 0.1);
  const count = cellCount(grid);

  it('takes an implicit diffusion step of any length', () => {
    const field = new Float64Array(count);
    field[cellIndex(grid, 2, 7)] = 60;
    const total = sum(field);
    const alpha = 1e-3;
    const dt = 1000 * diffusionStableStep(grid, alpha);
    const result = diffuseImplicit(
      grid,
      field,
      alpha,
      dt,
      new Float64Array(count),
      new Float64Array(count),
      1e-13,
      200000,
    );
    expect(result.change).toBeLessThanOrEqual(1e-13);
    expect(sum(field)).toBeCloseTo(total, 6);
    for (const value of field) {
      expect(value).toBeGreaterThan(0);
      expect(value).toBeLessThan(60);
    }
    expect(spread(field)).toBeLessThan(0.5);
  });

  it('agrees with the explicit solver over a short step', () => {
    const start = new Float64Array(count);
    for (let i = 0; i < count; i++) start[i] = 20 + 5 * Math.sin(i * 0.9);
    const alpha = 1e-3;
    const dt = 0.05 * diffusionStableStep(grid, alpha);
    const explicit = start.slice();
    const implicit = start.slice();
    diffuse(grid, explicit, alpha, dt, new Float64Array(count));
    diffuseImplicit(
      grid,
      implicit,
      alpha,
      dt,
      new Float64Array(count),
      new Float64Array(count),
      1e-14,
      1000,
    );
    for (let i = 0; i < count; i++) expect(implicit[i]).toBeCloseTo(explicit[i], 1);
    let worst = 0;
    for (let i = 0; i < count; i++) worst = Math.max(worst, Math.abs(implicit[i] - explicit[i]));
    // Both are first order in time: they differ by the square of the step
    expect(worst).toBeLessThan(0.05);
  });

  it('solves the system it states', () => {
    const shift = 0.3;
    const weight = 1.7;
    const x = new Float64Array(count);
    const rhs = new Float64Array(count);
    for (let i = 0; i < count; i++) rhs[i] = Math.cos(i * 0.37);
    const result = jacobiSolve(grid, x, rhs, shift, weight, new Float64Array(count), 1e-13, 100000);
    expect(result.sweeps % 2).toBe(0);
    for (let y = 0; y < grid.height; y++) {
      for (let cx = 0; cx < grid.width; cx++) {
        const i = cellIndex(grid, cx, y);
        const around = [
          cx > 0 ? i - 1 : -1,
          cx < grid.width - 1 ? i + 1 : -1,
          y > 0 ? i - grid.width : -1,
          y < grid.height - 1 ? i + grid.width : -1,
        ].filter((n) => n >= 0);
        const left =
          (shift + weight * around.length) * x[i] -
          weight * around.reduce((total, n) => total + x[n], 0);
        expect(left).toBeCloseTo(rhs[i], 9);
      }
    }
  });
});

describe('the steps of owed time', () => {
  it('leaves nothing owed once they take all of it, however it is cut', () => {
    let owed = 0;
    for (let ticks = 1; ticks <= 6; ticks++) {
      owed += 1 / 60;
      for (let cuts = 1; cuts <= 64; cuts++) {
        const cut = owedSteps(owed, owed / (cuts - 0.5), 64);
        expect(cut.steps).toBe(cuts);
        expect(cut.steps * cut.dt).toBeCloseTo(owed, 12);
        expect(cut.owed).toBe(0);
      }
    }
  });

  it('keeps owed what is past the most it may take, never less than a step', () => {
    const cut = owedSteps(0.05, 0.05 / 64.5, 64);
    expect(cut.steps).toBe(64);
    expect(cut.owed).toBeGreaterThan(0.99 * cut.dt);
    expect(owedSteps(0.05, 0, 64)).toEqual({ steps: 0, dt: 0, owed: 0.05 });
  });
});

describe('virtual pipes', () => {
  // Water at 20 °C; the bed's roughness is an order of magnitude, not a measured value
  const params: PipeParams = { gravity: 9.81, viscosity: 1e-6, roughness: 0.01 };

  it('levels a mound of water on a flat bed', () => {
    const grid = createGrid(8, 8, 0.1);
    const count = cellCount(grid);
    const bed = new Float64Array(count);
    const depth = new Float64Array(count).fill(0.005);
    depth[cellIndex(grid, 2, 5)] = 0.05;
    depth[cellIndex(grid, 3, 5)] = 0.03;
    const total = sum(depth);
    const flow = createPipeFlow(grid);
    const scratch = new Float64Array(count);
    // A step that is no multiple of the stable sub-step: the sub-steps must stay even, or the
    // short one at the end of each step pumps the shortest waves and the surface never rests
    for (let i = 0; i < 1200; i++) {
      const steps = flowLiquid(grid, bed, depth, flow, params, 1, scratch);
      expect(steps).toBeGreaterThan(1);
    }
    expect(Math.abs(sum(depth) - total) / total).toBeLessThan(1e-12);
    expect(spread(depth)).toBeLessThan(1e-9);
  });

  it('conserves volume and never goes negative while it sloshes', () => {
    const grid = createGrid(10, 6, 0.1);
    const count = cellCount(grid);
    const bed = new Float64Array(count);
    for (let i = 0; i < count; i++) bed[i] = 0.01 * Math.sin(i * 2.3) ** 2;
    const depth = new Float64Array(count);
    depth[cellIndex(grid, 0, 0)] = 0.2;
    depth[cellIndex(grid, 9, 5)] = 0.001;
    const total = sum(depth);
    const flow = createPipeFlow(grid);
    const scratch = new Float64Array(count);
    for (let i = 0; i < 2000; i++) {
      flowLiquid(grid, bed, depth, flow, params, 1 / 60, scratch);
      for (const value of depth) expect(value).toBeGreaterThanOrEqual(0);
    }
    expect(Math.abs(sum(depth) - total) / total).toBeLessThan(1e-12);
  });

  it('runs downhill and pools against the low edge', () => {
    const grid = createGrid(12, 4, 0.1);
    const count = cellCount(grid);
    const bed = new Float64Array(count);
    for (let y = 0; y < grid.height; y++) {
      for (let x = 0; x < grid.width; x++) bed[cellIndex(grid, x, y)] = 0.02 * (11 - x);
    }
    const depth = new Float64Array(count);
    for (let y = 0; y < grid.height; y++) depth[cellIndex(grid, 1, y)] = 0.05;
    const total = sum(depth);
    const flow = createPipeFlow(grid);
    const scratch = new Float64Array(count);

    const centre = (): number => {
      let moment = 0;
      for (let y = 0; y < grid.height; y++) {
        for (let x = 0; x < grid.width; x++) moment += x * depth[cellIndex(grid, x, y)];
      }
      return moment / sum(depth);
    };
    flowLiquid(grid, bed, depth, flow, params, 0.5, scratch);
    const early = centre();
    expect(early).toBeGreaterThan(1);
    for (let i = 0; i < 120; i++) flowLiquid(grid, bed, depth, flow, params, 1, scratch);
    expect(sum(depth)).toBeCloseTo(total, 14);
    expect(centre()).toBeGreaterThan(early);
    // It ends in the lowest cells, level, but for the film still creeping down the slope
    let low = 0;
    for (let y = 0; y < grid.height; y++) {
      for (let x = 9; x < grid.width; x++) low += depth[cellIndex(grid, x, y)];
    }
    expect(low / total).toBeGreaterThan(0.95);
    const surface = (x: number): number =>
      bed[cellIndex(grid, x, 0)] + depth[cellIndex(grid, x, 0)];
    expect(depth[cellIndex(grid, 1, 0)]).toBeLessThan(2e-4);
    expect(Math.abs(surface(11) - surface(10))).toBeLessThan(1e-4);
  });

  it('holds water behind a sill higher than its surface', () => {
    const grid = createGrid(5, 1, 0.1);
    const bed = Float64Array.from([0, 0, 0.05, 0, 0]);
    const depth = Float64Array.from([0.03, 0.03, 0, 0, 0]);
    const flow = createPipeFlow(grid);
    flowLiquid(grid, bed, depth, flow, params, 30, new Float64Array(5));
    expect(depth[2] + depth[3] + depth[4]).toBe(0);
    expect(depth[0]).toBeCloseTo(0.03, 12);
  });

  it('creeps as a thin film at the steady viscous velocity', () => {
    const grid = createGrid(2, 1, 0.1);
    const film = 2e-4;
    const drop = 1e-5;
    const bed = Float64Array.from([drop, 0]);
    const depth = Float64Array.from([film, film]);
    const flow = createPipeFlow(grid);
    pipeStep(grid, bed, depth, flow, params, 0.5);
    const hydraulic = film;
    const steady =
      (params.gravity * hydraulic ** 2 * (drop / grid.cellSize)) / (3 * params.viscosity);
    expect(flow.east[0]).toBeGreaterThan(0.9 * steady);
    expect(flow.east[0]).toBeLessThanOrEqual(steady);
  });

  it('moves through a face exactly what leaves one cell and enters the other', () => {
    const grid = createGrid(3, 1, 0.1);
    const bed = new Float64Array(3);
    const depth = Float64Array.from([0.04, 0.01, 0]);
    const flow = createPipeFlow(grid);
    const dt = 0.5 * pipeStableStep(grid, depth, params.gravity);
    pipeStep(grid, bed, depth, flow, params, dt);
    const next = new Float64Array(3);
    applyPipeFlow(grid, depth, flow, next);
    const area = grid.cellSize ** 2;
    expect(flow.volumeEast[0]).toBeGreaterThan(0);
    expect((depth[0] - next[0]) * area).toBeCloseTo(flow.volumeEast[0], 15);
    expect((next[2] - depth[2]) * area).toBeCloseTo(flow.volumeEast[1], 15);
  });
});
