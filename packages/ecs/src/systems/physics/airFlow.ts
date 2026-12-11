import type { vec3 } from 'gl-matrix';
import type { AirFlowField } from '../../components/physics/AirFlowComponent';

/** An AirFlowField's grid: where it lies and how many cells. */
export type AirFlowGrid = Pick<AirFlowField, 'unit' | 'origin' | 'cellSize' | 'nx' | 'ny' | 'nz'>;

/** An AirFlowField whose values may be any array. */
export type AirFlowSample = AirFlowGrid &
  Pick<AirFlowField, 'u' | 'v' | 'w' | 'density' | 'wind' | 'ambientDensity'>;

/**
 * The air's velocity at `point` (both world units): the grid's faces interpolated
 * trilinearly, the wind beyond the grid. The scheme is the reaction engine's (`velocityAt`):
 * the two agree to the value, which a test across both packages holds them to.
 */
export function airFlowVelocity(out: vec3, field: AirFlowSample, point: ArrayLike<number>): vec3 {
  const { unit, origin, cellSize, nx, ny, nz } = field;
  const x = (point[0] - origin[0]) / (cellSize * unit);
  const y = (point[1] - origin[1]) / (cellSize * unit);
  const z = (point[2] - origin[2]) / (cellSize * unit);
  if (x < 0 || y < 0 || z < 0 || x > nx || y > ny || z > nz) {
    out[0] = field.wind[0] * unit;
    out[1] = field.wind[1] * unit;
    out[2] = field.wind[2] * unit;
    return out;
  }
  out[0] = sampleFaces(field.u, nx + 1, ny, nz, x, y - 0.5, z - 0.5) * unit;
  out[1] = sampleFaces(field.v, nx, ny + 1, nz, x - 0.5, y, z - 0.5) * unit;
  out[2] = sampleFaces(field.w, nx, ny, nz + 1, x - 0.5, y - 0.5, z) * unit;
  return out;
}

/** kg/m³ of the air at `point` (world units): its cell's, the ambient beyond the grid. */
export function airFlowDensity(field: AirFlowSample, point: ArrayLike<number>): number {
  const { unit, origin, cellSize, nx, ny, nz } = field;
  const x = Math.floor((point[0] - origin[0]) / (cellSize * unit));
  const y = Math.floor((point[1] - origin[1]) / (cellSize * unit));
  const z = Math.floor((point[2] - origin[2]) / (cellSize * unit));
  if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return field.ambientDensity;
  return field.density[x + nx * (y + ny * z)];
}

function sampleFaces(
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
