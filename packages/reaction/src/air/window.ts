import { type Air, atmosphereDensity } from './air';

// The grid is a window on an unbounded atmosphere, and the window can move: by whole cells
// along the ground, so the air it keeps stays where it is in the world. What the window leaves
// behind is the atmosphere's again, and what it comes to cover starts as the atmosphere: the
// same exchange as through the open sides, booked in the same place.

/**
 * Move an array of `sx`·`sy`·`sz` values (x fastest) so that place (x, y, z) holds what
 * (x + dx, y, z + dz) held; a place whose source lies beyond the array takes `fill`.
 */
export function moveCells<T extends Float64Array | Float32Array>(
  values: T,
  sx: number,
  sy: number,
  sz: number,
  dx: number,
  dz: number,
  fill: number,
): void {
  if (dx === 0 && dz === 0) return;
  const old = values.slice();
  for (let z = 0; z < sz; z++) {
    const fromZ = z + dz;
    for (let y = 0; y < sy; y++) {
      for (let x = 0; x < sx; x++) {
        const fromX = x + dx;
        const inside = fromX >= 0 && fromX < sx && fromZ >= 0 && fromZ < sz;
        values[x + sx * (y + sy * z)] = inside ? old[fromX + sx * (y + sy * fromZ)] : fill;
      }
    }
  }
}

/** Whether cell (x, z) of an `nx`·`nz` window is one it came to cover by moving (dx, dz). */
export function entered(nx: number, nz: number, x: number, z: number, dx: number, dz: number) {
  return x + dx < 0 || x + dx >= nx || z + dz < 0 || z + dz >= nz;
}

/**
 * The air's cells and faces moved by (dx, dz) cells, the cells the window came to cover filled
 * with the atmosphere, its fog included, at the wind's velocity. Returns what that brought into the air net of what it
 * left behind: kg by substance, and J. The origin and the ledger are the caller's.
 */
export function slideAir(
  air: Air,
  dx: number,
  dz: number,
): { masses: Float64Array; enthalpy: number } {
  const { nx, ny, nz, cells, reservoir } = air;
  const count = air.masses.length / cells;
  const volume = air.cellSize ** 3 / reservoir.volume;
  const net = { masses: new Float64Array(count), enthalpy: 0 };
  if (dx === 0 && dz === 0) return net;

  // What the cells left behind held: cell (x, z) is left when (x − dx, z − dz) is no cell
  let covered = 0;
  for (let z = 0; z < nz; z++) {
    for (let x = 0; x < nx; x++) {
      if (!entered(nx, nz, x, z, -dx, -dz)) continue;
      covered += ny;
      for (let y = 0; y < ny; y++) {
        const c = x + nx * (y + ny * z);
        for (let s = 0; s < count; s++) {
          net.masses[s] -= air.masses[s * cells + c] + air.condensed[s * cells + c];
        }
        net.enthalpy -= air.enthalpy[c] + air.condensedEnthalpy[c];
      }
    }
  }
  for (let s = 0; s < count; s++) {
    net.masses[s] += covered * (reservoir.masses[s] + reservoir.condensed[s]) * volume;
  }
  net.enthalpy += covered * (reservoir.enthalpy + reservoir.condensedEnthalpy) * volume;

  const perCell = (values: Float64Array, fill: number) =>
    moveCells(values, nx, ny, nz, dx, dz, fill);
  for (let s = 0; s < count; s++) {
    perCell(air.masses.subarray(s * cells, (s + 1) * cells), reservoir.masses[s] * volume);
    perCell(air.condensed.subarray(s * cells, (s + 1) * cells), reservoir.condensed[s] * volume);
  }
  perCell(air.enthalpy, reservoir.enthalpy * volume);
  perCell(air.condensedEnthalpy, reservoir.condensedEnthalpy * volume);
  perCell(air.temperature, reservoir.temperature);
  perCell(air.cellPressure, reservoir.pressure);
  perCell(air.heatCapacity, reservoir.heatCapacity * volume);
  slideFlow(air, dx, dz);
  return net;
}

/**
 * The air's flow moved by (dx, dz) cells as `slideAir` moves it: the faces' velocities, the
 * pressure correction and the density, the cells the window came to cover at the atmosphere's.
 */
export function slideFlow(air: Air, dx: number, dz: number): void {
  const { nx, ny, nz, reservoir, wind } = air;
  moveCells(air.pressure, nx, ny, nz, dx, dz, 0);
  moveCells(air.density, nx, ny, nz, dx, dz, atmosphereDensity(air));
  moveCells(air.u, nx + 1, ny, nz, dx, dz, wind[0]);
  moveCells(air.v, nx, ny + 1, nz, dx, dz, wind[1]);
  moveCells(air.w, nx, ny, nz + 1, dx, dz, wind[2]);
}

/** What fell under each column moved with the window: under one it left, it lies out there. */
export function slideFallen(air: Air, dx: number, dz: number): void {
  const { nx, nz } = air;
  const columns = nx * nz;
  for (let s = 0; s * columns < air.fallen.length; s++) {
    moveCells(air.fallen.subarray(s * columns, (s + 1) * columns), nx, 1, nz, dx, dz, 0);
  }
  moveCells(air.fallenEnthalpy, nx, 1, nz, dx, dz, 0);
}

/**
 * Move the air's window by (dx, dz) cells along the ground. The air that stays in it stays
 * where it is in the world; what crossed the window's edge either way is the boundary's in the
 * ledger. Only an air open to the atmosphere at its sides can move.
 */
export function shiftAir(air: Air, dx: number, dz: number): void {
  if (dx === 0 && dz === 0) return;
  if (!air.open.sides) throw new Error('air: a grid closed at its sides cannot move');
  const net = slideAir(air, dx, dz);
  slideFallen(air, dx, dz);
  for (let s = 0; s < net.masses.length; s++) air.ledger.boundary[s] += net.masses[s];
  air.ledger.boundaryEnthalpy += net.enthalpy;
  moveOrigin(air, dx, dz);
}

/** Moves the grid's corner by whole cells along the ground, counting the move. */
export function moveOrigin(air: Air, dx: number, dz: number): void {
  air.origin[0] += dx * air.cellSize;
  air.origin[2] += dz * air.cellSize;
  air.moves++;
}

/**
 * The whole cells the window is to move by so that `point` (m, the world's) lies within a cell
 * of the middle of its ground.
 */
export function windowShift(air: Air, point: ArrayLike<number>): [number, number] {
  const off = (axis: 0 | 2, n: number) =>
    Math.trunc((point[axis] - air.origin[axis]) / air.cellSize - n / 2);
  return [off(0, air.nx), off(2, air.nz)];
}
