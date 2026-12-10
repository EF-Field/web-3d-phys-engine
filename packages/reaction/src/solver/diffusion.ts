import type { Grid } from './grid';

// Share of the stability bound a sub-step takes
const SAFETY = 0.9;

/**
 * Conductance of the face between two cells, from the conductance of each: the path runs
 * through half of either cell, in series. A cell that conducts nothing closes the face.
 */
export function faceConductance(a: number, b: number): number {
  const sum = a + b;
  return sum > 0 ? (2 * a * b) / sum : 0;
}

/**
 * Rate at which a conserved quantity enters each cell when it flows down the gradient of a
 * potential: `rate[i] = Σ g(i, n)·(potential[n] − potential[i])` over the four neighbours.
 * What leaves a cell through a face enters the cell across it, so the rates sum to zero.
 *
 * The potential and the quantity are kept apart because they are not always proportional: heat
 * flows down temperature, and a cell part-way through a phase change takes heat without its
 * temperature moving.
 */
export function exchangeRates(
  grid: Grid,
  potential: Float64Array,
  conductance: Float64Array,
  rate: Float64Array,
): void {
  const { width, height } = grid;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = x + y * width;
      const p = potential[i];
      const g = conductance[i];
      let sum = 0;
      if (x > 0) sum += faceConductance(g, conductance[i - 1]) * (potential[i - 1] - p);
      if (x < width - 1) sum += faceConductance(g, conductance[i + 1]) * (potential[i + 1] - p);
      if (y > 0) sum += faceConductance(g, conductance[i - width]) * (potential[i - width] - p);
      if (y < height - 1)
        sum += faceConductance(g, conductance[i + width]) * (potential[i + width] - p);
      rate[i] = sum;
    }
  }
}

/**
 * The longest explicit step of `exchangeRates` that cannot overshoot: `capacity[i]` is what a
 * cell's quantity grows by per unit of its potential, and a step longer than
 * `capacity / Σ face conductances` would carry a cell past the mean of its neighbours.
 */
export function exchangeStableStep(
  grid: Grid,
  capacity: Float64Array,
  conductance: Float64Array,
): number {
  const { width, height } = grid;
  let step = Infinity;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = x + y * width;
      const g = conductance[i];
      let sum = 0;
      if (x > 0) sum += faceConductance(g, conductance[i - 1]);
      if (x < width - 1) sum += faceConductance(g, conductance[i + 1]);
      if (y > 0) sum += faceConductance(g, conductance[i - width]);
      if (y < height - 1) sum += faceConductance(g, conductance[i + width]);
      if (sum > 0) step = Math.min(step, capacity[i] / sum);
    }
  }
  return step;
}

/** s: an explicit step of uniform diffusion is stable up to `cellSize² / (4·diffusivity)`. */
export function diffusionStableStep(grid: Grid, diffusivity: number): number {
  return diffusivity > 0 ? grid.cellSize ** 2 / (4 * diffusivity) : Infinity;
}

/**
 * One explicit step of `∂u/∂t = diffusivity·∇²u` (m²/s) from `field` into `next`. The sum of
 * the field is kept; stable while `dt <= diffusionStableStep`.
 */
export function diffuseStep(
  grid: Grid,
  field: Float64Array,
  diffusivity: number,
  dt: number,
  next: Float64Array,
): void {
  const { width, height } = grid;
  const r = (diffusivity * dt) / grid.cellSize ** 2;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = x + y * width;
      const u = field[i];
      let sum = 0;
      if (x > 0) sum += field[i - 1] - u;
      if (x < width - 1) sum += field[i + 1] - u;
      if (y > 0) sum += field[i - width] - u;
      if (y < height - 1) sum += field[i + width] - u;
      next[i] = u + r * sum;
    }
  }
}

/**
 * Diffuse `field` in place over `dt`, in as many equal explicit sub-steps as the stability
 * bound asks for. `scratch` is a second field of the same size.
 */
export function diffuse(
  grid: Grid,
  field: Float64Array,
  diffusivity: number,
  dt: number,
  scratch: Float64Array,
): number {
  if (!(dt > 0) || !(diffusivity > 0)) return 0;
  const steps = Math.ceil(dt / (SAFETY * diffusionStableStep(grid, diffusivity)));
  const h = dt / steps;
  let from = field;
  let to = scratch;
  for (let step = 0; step < steps; step++) {
    diffuseStep(grid, from, diffusivity, h, to);
    [from, to] = [to, from];
  }
  if (from !== field) field.set(from);
  return steps;
}
