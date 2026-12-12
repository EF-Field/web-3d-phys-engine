import type { vec3 } from 'gl-matrix';

// A staggered (MAC) grid of nx·ny·nz cells: u lives on the (nx + 1)·ny·nz faces across x,
// v on the nx·(ny + 1)·nz across y, w on the nx·ny·(nz + 1) across z, each array x fastest.

/** The face velocities of a staggered grid. */
export interface Velocities {
  nx: number;
  ny: number;
  nz: number;
  u: ArrayLike<number>;
  v: ArrayLike<number>;
  w: ArrayLike<number>;
}

/** Trilinear sample of a `sx`·`sy`·`sz` field at (px, py, pz) in its own index space, clamped to it. */
export function sample(
  field: ArrayLike<number>,
  sx: number,
  sy: number,
  sz: number,
  px: number,
  py: number,
  pz: number,
): number {
  px = Math.min(Math.max(px, 0), sx - 1);
  py = Math.min(Math.max(py, 0), sy - 1);
  pz = Math.min(Math.max(pz, 0), sz - 1);
  const x0 = Math.min(Math.floor(px), Math.max(sx - 2, 0));
  const y0 = Math.min(Math.floor(py), Math.max(sy - 2, 0));
  const z0 = Math.min(Math.floor(pz), Math.max(sz - 2, 0));
  const fx = sx > 1 ? px - x0 : 0;
  const fy = sy > 1 ? py - y0 : 0;
  const fz = sz > 1 ? pz - z0 : 0;
  const x1 = Math.min(x0 + 1, sx - 1);
  const y1 = Math.min(y0 + 1, sy - 1);
  const z1 = Math.min(z0 + 1, sz - 1);
  const at = (x: number, y: number, z: number) => field[x + sx * (y + sy * z)];
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  return lerp(
    lerp(lerp(at(x0, y0, z0), at(x1, y0, z0), fx), lerp(at(x0, y1, z0), at(x1, y1, z0), fx), fy),
    lerp(lerp(at(x0, y0, z1), at(x1, y0, z1), fx), lerp(at(x0, y1, z1), at(x1, y1, z1), fx), fy),
    fz,
  );
}

/**
 * The velocity at a point given in cell units (cell (x, y, z) spans [x, x + 1) …): each
 * component interpolated from its own faces.
 */
export function velocityAt(
  out: vec3 | [number, number, number],
  grid: Velocities,
  x: number,
  y: number,
  z: number,
): vec3 | [number, number, number] {
  const { nx, ny, nz } = grid;
  out[0] = sample(grid.u, nx + 1, ny, nz, x, y - 0.5, z - 0.5);
  out[1] = sample(grid.v, nx, ny + 1, nz, x - 0.5, y, z - 0.5);
  out[2] = sample(grid.w, nx, ny, nz + 1, x - 0.5, y - 0.5, z);
  return out;
}

/**
 * The velocity at a point given in cell units, the grid's within it and `beyond` outside it: the
 * grid as a window on a still, unbounded atmosphere moving at `beyond` everywhere past it.
 */
export function velocityWithin(
  out: vec3 | [number, number, number],
  grid: Velocities,
  x: number,
  y: number,
  z: number,
  beyond: ArrayLike<number>,
): vec3 | [number, number, number] {
  if (x < 0 || y < 0 || z < 0 || x > grid.nx || y > grid.ny || z > grid.nz) {
    out[0] = beyond[0];
    out[1] = beyond[1];
    out[2] = beyond[2];
    return out;
  }
  return velocityAt(out, grid, x, y, z);
}
