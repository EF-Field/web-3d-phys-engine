import type { Box, Vec3 } from '../core/geometry';
import type { Air } from './air';
import { airOverlap } from './coupling';
import { velocityAt } from './step';

/**
 * N·s given to the air in a box at once: a blade sweeping through it, a blast. Momentum is not
 * a conserved quantity of the air's step (see `advectVelocity`), so a push is an input the flow
 * then carries and loses, not an entry of a book.
 */
export interface Push {
  box: Box;
  impulse: Vec3;
}

/** m/s of the air at a point of the world: the grid's flow, the wind outside beyond it. */
export function airVelocityAt(air: Air, point: Vec3): Vec3 {
  const { cellSize, origin, nx, ny, nz } = air;
  const x = (point[0] - origin[0]) / cellSize;
  const y = (point[1] - origin[1]) / cellSize;
  const z = (point[2] - origin[2]) / cellSize;
  if (x < 0 || y < 0 || z < 0 || x > nx || y > ny || z > nz) return [...air.wind];
  return velocityAt(air, x, y, z);
}

/** kg/m³ of the air at a point of the world, the atmosphere's beyond the grid. */
export function airDensityAt(air: Air, point: Vec3): number {
  const { cellSize, origin, nx, ny, nz } = air;
  const x = Math.floor((point[0] - origin[0]) / cellSize);
  const y = Math.floor((point[1] - origin[1]) / cellSize);
  const z = Math.floor((point[2] - origin[2]) / cellSize);
  if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) {
    return air.reservoir.mass / air.reservoir.volume;
  }
  return air.density[x + nx * (y + ny * z)];
}

/**
 * The m/s each cell's air gains from the pushes, as a mean over the cell (axis a of cell c at
 * `a·cells + c`): a push spreads over the air of its box by mass, and a cell the box covers in
 * part gains that part. What falls beyond the grid is lost to it.
 */
export function gatherPushes(air: Air, pushes: Iterable<Push>): Float64Array {
  const { cells, cellSize } = air;
  const gained = new Float64Array(3 * cells);
  const cellVolume = cellSize ** 3;
  for (const { box, impulse } of pushes) {
    const thick: Box = {
      center: box.center,
      size: [0, 1, 2].map((k) => Math.max(box.size[k], 1e-6)) as Box['size'],
    };
    const overlap = airOverlap(air, thick);
    const volume = overlap.inside + overlap.outside;
    overlap.cells.forEach((c, i) => {
      const density = air.density[c];
      if (!(density > 0)) return;
      const share = overlap.volumes[i] / (volume * density * cellVolume);
      for (let a = 0; a < 3; a++) gained[a * cells + c] += impulse[a] * share;
    });
  }
  return gained;
}

/**
 * Put what the cells gained on the faces between them: a face moves by the mean of the two
 * cells it parts. The faces on the boundary are the walls' and the atmosphere's (`setWalls`).
 */
export function applyPushes(air: Air, gained: Float64Array): void {
  const { nx, ny, nz, cells } = air;
  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const c = x + nx * (y + ny * z);
        if (x + 1 < nx) {
          air.u[x + 1 + (nx + 1) * (y + ny * z)] += 0.5 * (gained[c] + gained[c + 1]);
        }
        if (y + 1 < ny) {
          air.v[x + nx * (y + 1 + (ny + 1) * z)] +=
            0.5 * (gained[cells + c] + gained[cells + c + nx]);
        }
        if (z + 1 < nz) {
          air.w[x + nx * (y + ny * (z + 1))] +=
            0.5 * (gained[2 * cells + c] + gained[2 * cells + c + nx * ny]);
        }
      }
    }
  }
}

/** Give the air the pushes: the next step's flow starts from them. */
export function pushAir(air: Air, pushes: Iterable<Push>): void {
  applyPushes(air, gatherPushes(air, pushes));
}
