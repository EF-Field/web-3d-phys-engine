import { defineKernel } from './kernel';

// The kernels the module holds, each with its params as `crate/src` reads them. A point is three
// planes (x, y, z); a grid lies with its corner at `origin`, `perCell` cells to a unit of the
// points' space.

/**
 * The velocity of a staggered grid at each row's point (Physics.Grid.Staggered.velocityWithin),
 * times `scale`, into `out`; `beyond` (as it is, not scaled) at a point outside the grid. `u`,
 * `v`, `w` are its faces, x fastest: (nx + 1)·ny·nz, nx·(ny + 1)·nz and nx·ny·(nz + 1) values.
 */
export const gridVelocity = defineKernel('grid_velocity', {
  origin: ['f32', 3],
  perCell: 'f32',
  size: ['i32', 3],
  scale: 'f32',
  beyond: ['f32', 3],
  u: 'address',
  v: 'address',
  w: 'address',
  point: ['address', 3],
  out: ['address', 3],
});

/**
 * A field of one value a cell (nx·ny·nz, x fastest), held at the cells' centers, interpolated
 * at each row's point (Physics.Grid.Staggered.sample half a cell back) into `out`; `beyond` at
 * a point outside the grid.
 */
export const gridScalar = defineKernel('grid_scalar', {
  origin: ['f32', 3],
  perCell: 'f32',
  size: ['i32', 3],
  beyond: 'f32',
  field: 'address',
  point: ['address', 3],
  out: 'address',
});

/**
 * 4D simplex noise (the `simplex-noise` package's `noise4D`, given the tables of one of its
 * noise functions: `noise.ts`) at each row's point times `frequency` plus `offset`, at `w` in
 * the fourth dimension, into `out`.
 */
export const simplexNoise4 = defineKernel('noise_simplex4', {
  frequency: 'f32',
  offset: ['f32', 3],
  w: 'f32',
  perm: 'address',
  grad: ['address', 4],
  point: ['address', 3],
  out: 'address',
});

/**
 * A vector of three noises of one function (`simplexNoise4`) at each row's point: component k
 * at the point times `frequency` plus `offset[k]` (nine numbers, an offset after another), at
 * `w` in the fourth dimension, into `out[k]`.
 */
export const simplexNoise4Vector = defineKernel('noise_simplex4_vector', {
  frequency: 'f32',
  offset: ['f32', 9],
  w: 'f32',
  perm: 'address',
  grad: ['address', 4],
  point: ['address', 3],
  out: ['address', 3],
});

/**
 * Physics.Fluid.flyThroughAir for each row: its `position` and `velocity` moved on by `dt`
 * under `gravity` (down) and the drag of the fluid moving at `flow` past it, drag rate `rate`.
 */
export const fluidFly = defineKernel('fluid_fly', {
  gravity: 'f32',
  dt: 'f32',
  flow: ['address', 3],
  rate: 'address',
  position: ['address', 3],
  velocity: ['address', 3],
});
