import type { Grid } from './grid';

/**
 * One Jacobi sweep of the grid system
 *
 *   (shift + weight·n_i)·x_i − weight·Σ x_n = rhs_i
 *
 * where the sum runs over the `n_i` neighbours a cell has (the closed edge drops the missing
 * ones from both terms). Every cell is solved for with its neighbours held at their previous
 * values. `shift = 1, weight = diffusivity·dt/cellSize²` is an implicit diffusion step;
 * `shift = 0, weight = 1` is a Poisson equation with `rhs = cellSize²·source`.
 *
 * Returns the largest change of any cell. With `shift > 0` the system is strictly diagonally
 * dominant and the sweeps converge, each shrinking the error by at least
 * `4·weight / (shift + 4·weight)`.
 */
export function jacobiSweep(
  grid: Grid,
  x: Float64Array,
  rhs: Float64Array,
  shift: number,
  weight: number,
  next: Float64Array,
): number {
  const { width, height } = grid;
  let change = 0;
  for (let cy = 0; cy < height; cy++) {
    for (let cx = 0; cx < width; cx++) {
      const i = cx + cy * width;
      let sum = 0;
      let neighbours = 0;
      if (cx > 0) {
        sum += x[i - 1];
        neighbours++;
      }
      if (cx < width - 1) {
        sum += x[i + 1];
        neighbours++;
      }
      if (cy > 0) {
        sum += x[i - width];
        neighbours++;
      }
      if (cy < height - 1) {
        sum += x[i + width];
        neighbours++;
      }
      const value = (rhs[i] + weight * sum) / (shift + weight * neighbours);
      change = Math.max(change, Math.abs(value - x[i]));
      next[i] = value;
    }
  }
  return change;
}

export interface JacobiResult {
  sweeps: number;
  // Largest change of any cell in the last sweep
  change: number;
}

/**
 * Sweep until no cell moves by more than `tolerance`, or `maxSweeps` were made. The solution
 * is refined in place in `x`, starting from what it holds; `scratch` is a field of the same
 * size.
 */
export function jacobiSolve(
  grid: Grid,
  x: Float64Array,
  rhs: Float64Array,
  shift: number,
  weight: number,
  scratch: Float64Array,
  tolerance: number,
  maxSweeps: number,
): JacobiResult {
  let sweeps = 0;
  let change = Infinity;
  // In pairs, so the result ends up in `x`
  while (sweeps < maxSweeps && change > tolerance) {
    jacobiSweep(grid, x, rhs, shift, weight, scratch);
    change = jacobiSweep(grid, scratch, rhs, shift, weight, x);
    sweeps += 2;
  }
  return { sweeps, change };
}

/**
 * Diffuse `field` in place over `dt` by one implicit (backward Euler) step, solved by Jacobi
 * sweeps: stable for any `dt`. The sum of the field is kept as closely as the solve has
 * converged. `rhs` and `scratch` are fields of the same size.
 */
export function diffuseImplicit(
  grid: Grid,
  field: Float64Array,
  diffusivity: number,
  dt: number,
  rhs: Float64Array,
  scratch: Float64Array,
  tolerance: number,
  maxSweeps: number,
): JacobiResult {
  rhs.set(field);
  const weight = (diffusivity * dt) / grid.cellSize ** 2;
  return jacobiSolve(grid, field, rhs, 1, weight, scratch, tolerance, maxSweeps);
}
