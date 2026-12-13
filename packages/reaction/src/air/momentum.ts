import { Physics } from '@physics';
import type { Vec3 } from '../core/geometry';
import type { Air } from './air';

/**
 * N·s given to the air within a shape at once, spread over its air by mass: a blade sweeping
 * through it, a kick (`impulse`, along a direction), or a blast running out from a cylinder's
 * axis along the ground (`outward`, in all). Momentum is not a conserved quantity of the air's
 * step (see `advectVelocity`), so a push is an input the flow then carries and loses, not an
 * entry of a book.
 */
export type Push =
  | { shape: Physics.Volume.Shape; impulse: Vec3 }
  | { shape: Physics.Volume.Cylinder; outward: number };

/** m/s of the air at a point of the world: the grid's flow, the wind beyond it. */
export function airVelocityAt(air: Air, point: Vec3): Vec3 {
  const { cellSize, origin } = air;
  const out: Vec3 = [0, 0, 0];
  Physics.Grid.Staggered.velocityWithin(
    out,
    air,
    (point[0] - origin[0]) / cellSize,
    (point[1] - origin[1]) / cellSize,
    (point[2] - origin[2]) / cellSize,
    air.wind,
  );
  return out;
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
 * `a·cells + c`): a push spreads over the air of its shape by mass, a cell holding part of the
 * shape gaining that part, an outward one along the ground away from the axis. What falls beyond
 * the grid is lost to it.
 */
export function gatherPushes(air: Air, pushes: Iterable<Push>): Float64Array {
  const { cells, cellSize } = air;
  const gained = new Float64Array(3 * cells);
  const cellVolume = cellSize ** 3;
  for (const push of pushes) {
    const parts: { cell: number; volume: number; x: number; z: number }[] = [];
    const { outside } = Physics.Grid.Uniform.covered(air, push.shape, (cell, volume, at) => {
      parts.push({ cell, volume, x: at[0], z: at[2] });
    });
    // A cell's part of the momentum is its air's part of the shape's mass, so every cell the
    // shape covers whole gains the same velocity, however thin its air
    let mass = outside * (air.reservoir.mass / air.reservoir.volume);
    for (const part of parts) mass += Math.max(air.density[part.cell], 0) * part.volume;
    if (!(mass > 0)) continue;
    for (const part of parts) {
      const share = part.volume / (mass * cellVolume);
      const c = part.cell;
      if ('impulse' in push) {
        for (let a = 0; a < 3; a++) gained[a * cells + c] += push.impulse[a] * share;
        continue;
      }
      const dx = part.x - push.shape.base[0];
      const dz = part.z - push.shape.base[2];
      const r = Math.hypot(dx, dz);
      if (!(r > 0)) continue;
      gained[c] += (push.outward * share * dx) / r;
      gained[2 * cells + c] += (push.outward * share * dz) / r;
    }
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
