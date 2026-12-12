import { Physics } from '@physics';
import type { vec3 } from 'gl-matrix';
import type { AirFlowField } from '../../components/physics/AirFlowComponent';

/** An AirFlowField's grid: where it lies and how many cells. */
export type AirFlowGrid = Pick<AirFlowField, 'unit' | 'origin' | 'cellSize' | 'nx' | 'ny' | 'nz'>;

/** An AirFlowField whose values may be any array. */
export type AirFlowSample = AirFlowGrid &
  Pick<AirFlowField, 'u' | 'v' | 'w' | 'density' | 'wind' | 'ambientDensity'>;

/**
 * The air's velocity at `point` (both world units): the grid's faces interpolated trilinearly,
 * the wind beyond the grid (Physics.Grid.Staggered.velocityWithin, as the reaction air reads
 * itself).
 */
export function airFlowVelocity(out: vec3, field: AirFlowSample, point: ArrayLike<number>): vec3 {
  const { unit, origin, cellSize } = field;
  Physics.Grid.Staggered.velocityWithin(
    out,
    field,
    (point[0] - origin[0]) / (cellSize * unit),
    (point[1] - origin[1]) / (cellSize * unit),
    (point[2] - origin[2]) / (cellSize * unit),
    field.wind,
  );
  out[0] *= unit;
  out[1] *= unit;
  out[2] *= unit;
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
