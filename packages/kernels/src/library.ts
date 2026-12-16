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

/**
 * A spin of `rate` radians a second dying away with the time constant `decay`, `age` seconds on,
 * for each row: it has turned its body by rate · decay · Physics.approach(age, decay), and the
 * cosine and sine of half that angle (a quaternion's) go into `cos` and `sin`.
 */
export const spinTurn = defineKernel('spin_turn', {
  decay: 'f32',
  age: 'address',
  rate: 'address',
  cos: 'address',
  sin: 'address',
});

/** What a field source's region is (`shape` of `fieldSource`), and its law (`law`). */
export const FIELD_SHAPE = { sphere: 0, cylinder: 1, capsule: 2, box: 3 } as const;
export const FIELD_LAW = { uniform: 0, constant: 1, inverseSquare: 2 } as const;

/**
 * One source of a field (Physics.Field.Source) added to each row it reaches: its acceleration
 * at the row's `point` to `gained`, its `damping` to `rate`; a row outside its region keeps what
 * it had, so a field is a call a source over planes that start at zero (Physics.Field.sample).
 * `low` and `high` are the region's bounds. The region is a sphere (`a` its center), an upright
 * cylinder (`a` its base, `b[1]` its height), a capsule (from `a` to `b`) or a box (`a` its
 * center, `b` half its size); the law uniform (`at` the acceleration) or radial from `at`.
 */
export const fieldSource = defineKernel('field_source', {
  low: ['f32', 3],
  high: ['f32', 3],
  shape: 'i32',
  a: ['f32', 3],
  b: ['f32', 3],
  radius: 'f32',
  law: 'i32',
  at: ['f32', 3],
  strength: 'f32',
  core: 'f32',
  damping: 'f32',
  point: ['address', 3],
  gained: ['address', 3],
  rate: 'address',
});

/**
 * Physics.Contact.boxOnPlane for each row: a box of half extents `half` and `rotation` (x, y, z,
 * w), its middle `distance` over the plane of unit `normal`. Its `velocity` and `spin` are
 * changed in place, and `out` is how far along the normal it is to be put back out: 0 where the
 * two do not touch. `held` and `passes` are Physics.Contact's BOX_HELD and BOX_PASSES.
 */
export const boxPlane = defineKernel('contact_box_plane', {
  restitution: 'f32',
  soft: 'f32',
  friction: 'f32',
  held: 'f32',
  passes: 'i32',
  normal: ['address', 3],
  distance: 'address',
  half: ['address', 3],
  rotation: ['address', 4],
  velocity: ['address', 3],
  spin: ['address', 3],
  out: 'address',
});
