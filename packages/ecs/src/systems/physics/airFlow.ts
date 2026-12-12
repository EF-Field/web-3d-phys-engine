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

/**
 * How fast the flow of a field may move about each of its cells, for many points in one state
 * of it: world units a second that no velocity airFlowVelocity gives at a point in the cell
 * exceeds, each of its components being a weighted mean of the faces about the cell. A cell's is
 * worked out the first time a point in it asks; `renew` takes the flow's next state.
 */
export class FlowPeaks {
  private field: AirFlowSample | undefined;
  private peak = new Float32Array(0);
  private known = new Uint8Array(0);

  renew(field: AirFlowSample): void {
    this.field = field;
    const cells = field.nx * field.ny * field.nz;
    if (this.peak.length !== cells) {
      this.peak = new Float32Array(cells);
      this.known = new Uint8Array(cells);
    } else {
      this.known.fill(0);
    }
  }

  /** The most the flow moves at in the cell `point` lies in: the wind beyond the grid. */
  at(point: ArrayLike<number>): number {
    const field = this.field!;
    const { unit, origin, nx, ny, nz } = field;
    const h = field.cellSize * unit;
    const x = (point[0] - origin[0]) / h;
    const y = (point[1] - origin[1]) / h;
    const z = (point[2] - origin[2]) / h;
    if (x < 0 || y < 0 || z < 0 || x > nx || y > ny || z > nz) {
      return Math.hypot(field.wind[0], field.wind[1], field.wind[2]) * unit;
    }
    const i = Math.min(Math.floor(x), nx - 1);
    const j = Math.min(Math.floor(y), ny - 1);
    const k = Math.min(Math.floor(z), nz - 1);
    const index = i + nx * (j + ny * k);
    if (!this.known[index]) {
      this.peak[index] = this.cell(i, j, k) * unit;
      this.known[index] = 1;
    }
    return this.peak[index];
  }

  // The faces a point in cell (i, j, k) is interpolated from (Physics.Grid.Staggered.velocityAt):
  // of each component, its own two faces across the cell, a cell either way along the others
  private cell(i: number, j: number, k: number): number {
    const { nx, ny, nz, u, v, w } = this.field!;
    return Math.hypot(
      largest(u, nx + 1, ny, nz, i, i + 1, j - 1, j + 1, k - 1, k + 1),
      largest(v, nx, ny + 1, nz, i - 1, i + 1, j, j + 1, k - 1, k + 1),
      largest(w, nx, ny, nz + 1, i - 1, i + 1, j - 1, j + 1, k, k + 1),
    );
  }
}

// The largest magnitude of a `sx`·`sy`·`sz` field over the index box given, clamped to it
function largest(
  values: ArrayLike<number>,
  sx: number,
  sy: number,
  sz: number,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number,
): number {
  let most = 0;
  for (let z = Math.max(z0, 0); z <= Math.min(z1, sz - 1); z++) {
    for (let y = Math.max(y0, 0); y <= Math.min(y1, sy - 1); y++) {
      const row = sx * (y + sy * z);
      for (let x = Math.max(x0, 0); x <= Math.min(x1, sx - 1); x++) {
        most = Math.max(most, Math.abs(values[x + row]));
      }
    }
  }
  return most;
}
