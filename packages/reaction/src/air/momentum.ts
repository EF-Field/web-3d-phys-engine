import { Physics } from '@physics';
import type { Vec3 } from '../core/geometry';
import { type Air, atmosphereDensity } from './air';

/**
 * What is done to the air within a shape at once. N·s given to it, spread over its air by mass: a
 * blade sweeping through it, a kick (`impulse`, along a direction), or a blast running out from a
 * cylinder's axis along the ground (`outward`, in all). Or a body's drag on it: it loses the share
 * `taken` of its velocity relative to the body's, `toward` (m/s). A drag is not given as the
 * momentum it comes to, which hangs on the velocity the air has when it is applied: the giver
 * knows that only from a copy some frames old, and a push against a wind no longer there is wind
 * of its own, which the next would be pushed against. Momentum is not a conserved quantity of the air's
 * step (see `advectVelocity`), so a push is an input the flow then carries and loses, not an
 * entry of a book.
 */
export type Push =
  | { shape: Physics.Volume.Shape; impulse: Vec3 }
  | { shape: Physics.Volume.Cylinder; outward: number }
  | { shape: Physics.Volume.Shape; toward: Vec3; taken: number };

/**
 * The pushes as each cell's air takes them, one after another: it loses the share `taken` of its
 * own velocity and gains `gained` m/s (axis a of cell c at `a·cells + c`), means over the cell.
 */
export interface CellPushes {
  gained: Float64Array;
  taken: Float64Array;
}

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
    return atmosphereDensity(air);
  }
  return air.density[x + nx * (y + ny * z)];
}

/**
 * What the pushes do to each cell's air: a push spreads over the air of its shape by mass, a
 * cell holding part of the shape gaining that part, an outward one along the ground away from
 * the axis; a drag acts on the part of the cell its shape covers. What falls beyond the grid is
 * lost to it.
 */
export function gatherPushes(air: Air, pushes: Iterable<Push>): CellPushes {
  const { cells, cellSize } = air;
  const gained = new Float64Array(3 * cells);
  const taken = new Float64Array(cells);
  const cellVolume = cellSize ** 3;
  for (const push of pushes) {
    const parts: { cell: number; volume: number; x: number; z: number }[] = [];
    const { outside } = Physics.Grid.Uniform.covered(air, push.shape, (cell, volume, at) => {
      parts.push({ cell, volume, x: at[0], z: at[2] });
    });
    if ('toward' in push) {
      for (const { cell, volume } of parts) {
        const part = (push.taken * volume) / cellVolume;
        taken[cell] += part * (1 - taken[cell]);
        for (let a = 0; a < 3; a++) {
          gained[a * cells + cell] += part * (push.toward[a] - gained[a * cells + cell]);
        }
      }
      continue;
    }
    // A cell's part of the momentum is its air's part of the shape's mass, so every cell the
    // shape covers whole gains the same velocity, however thin its air
    let mass = outside * atmosphereDensity(air);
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
  return { gained, taken };
}

/**
 * Put the pushes on the faces between the cells: a face takes the mean of the two cells it
 * parts. The faces on the boundary are the walls' and the atmosphere's (`setWalls`).
 */
export function applyPushes(air: Air, { gained, taken }: CellPushes): void {
  const { nx, ny, nz, cells } = air;
  const apply = (field: Float64Array, face: number, a: number, b: number, axis: number) => {
    field[face] +=
      0.5 * (gained[axis * cells + a] + gained[axis * cells + b]) -
      0.5 * (taken[a] + taken[b]) * field[face];
  };
  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const c = x + nx * (y + ny * z);
        if (x + 1 < nx) apply(air.u, x + 1 + (nx + 1) * (y + ny * z), c, c + 1, 0);
        if (y + 1 < ny) apply(air.v, x + nx * (y + 1 + (ny + 1) * z), c, c + nx, 1);
        if (z + 1 < nz) apply(air.w, x + nx * (y + ny * (z + 1)), c, c + nx * ny, 2);
      }
    }
  }
}

/** Give the air the pushes: the next step's flow starts from them. */
export function pushAir(air: Air, pushes: Iterable<Push>): void {
  applyPushes(air, gatherPushes(air, pushes));
}
