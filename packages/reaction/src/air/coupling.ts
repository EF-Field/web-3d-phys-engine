import type { Body } from '../core/body';
import { sampleGas, settleGas } from '../core/gas';
import type { Box } from '../core/geometry';
import type { Medium } from '../core/medium';
import type { Rules } from '../core/rules';
import type { SurfaceOrigin } from '../surface/coupling';
import type { Surface } from '../surface/surface';
import type { Air } from './air';

/** The cells a box overlaps and the m³ of each it covers; `outside` is the m³ beyond the grid. */
export interface AirOverlap {
  cells: number[];
  volumes: number[];
  inside: number;
  outside: number;
}

export function airOverlap(air: Air, box: Box): AirOverlap {
  const { nx, ny, nz, cellSize, origin } = air;
  const found: AirOverlap = { cells: [], volumes: [], inside: 0, outside: 0 };
  const lo = [0, 1, 2].map((k) => box.center[k] - box.size[k] / 2 - origin[k]);
  const hi = [0, 1, 2].map((k) => box.center[k] + box.size[k] / 2 - origin[k]);
  const sizes = [nx, ny, nz];
  const first = lo.map((v, k) => Math.max(0, Math.floor(v / cellSize)));
  const last = hi.map((v, k) => Math.min(sizes[k] - 1, Math.floor(v / cellSize)));
  const span = (k: number, i: number) =>
    Math.min(hi[k], (i + 1) * cellSize) - Math.max(lo[k], i * cellSize);
  for (let z = first[2]; z <= last[2]; z++) {
    const dz = span(2, z);
    if (!(dz > 0)) continue;
    for (let y = first[1]; y <= last[1]; y++) {
      const dy = span(1, y);
      if (!(dy > 0)) continue;
      for (let x = first[0]; x <= last[0]; x++) {
        const dx = span(0, x);
        if (!(dx > 0)) continue;
        found.cells.push(x + nx * (y + ny * z));
        found.volumes.push(dx * dy * dz);
        found.inside += dx * dy * dz;
      }
    }
  }
  const total = box.size[0] * box.size[1] * box.size[2];
  found.outside = Math.max(0, total - found.inside);
  return found;
}

/**
 * What a body in the box sees of the air: the gas of the cells it overlaps, mixed by the share
 * of the box in each (the part beyond the grid sees the atmosphere), as a `Medium`. A box with
 * no volume (a flat layer) is widened to the cell it lies in. `supply` is what those cells hold;
 * the rest of the medium (surroundings) is left as it was.
 */
export function sampleAir(rules: Rules, air: Air, box: Box, medium: Medium): Medium {
  const { scratch, cells, gases, reservoir } = air;
  const thick: Box = {
    center: box.center,
    size: [0, 1, 2].map((k) => Math.max(box.size[k], 1e-6)) as Box['size'],
  };
  const overlap = airOverlap(air, thick);
  const volume = overlap.inside + overlap.outside;
  const cellVolume = air.cellSize ** 3;
  scratch.volume = volume;
  scratch.masses.fill(0);
  scratch.enthalpy = 0;
  for (let k = 0; k < overlap.cells.length; k++) {
    const c = overlap.cells[k];
    const share = overlap.volumes[k] / cellVolume;
    for (const s of gases) scratch.masses[s] += air.masses[s * cells + c] * share;
    scratch.enthalpy += air.enthalpy[c] * share;
  }
  for (const s of gases) scratch.masses[s] += reservoir.masses[s] * overlap.outside;
  scratch.enthalpy += reservoir.enthalpy * overlap.outside;
  // A mix of settled cells is under saturation: this only measures it
  settleGas(rules, scratch);
  sampleGas(rules, scratch, medium);
  medium.supply = overlap.outside > 0 ? undefined : Float64Array.from(scratch.masses);

  let speed = 0;
  for (const c of overlap.cells) {
    const x = c % air.nx;
    const y = Math.floor(c / air.nx) % air.ny;
    const z = Math.floor(c / (air.nx * air.ny));
    const { nx, ny } = air;
    const u = 0.5 * (air.u[x + (nx + 1) * (y + ny * z)] + air.u[x + 1 + (nx + 1) * (y + ny * z)]);
    const v = 0.5 * (air.v[x + nx * (y + (ny + 1) * z)] + air.v[x + nx * (y + 1 + (ny + 1) * z)]);
    const w = 0.5 * (air.w[x + nx * (y + ny * z)] + air.w[x + nx * (y + ny * (z + 1))]);
    speed += Math.hypot(u, v, w) * overlap.volumes[overlap.cells.indexOf(c)];
  }
  const outsideSpeed = Math.hypot(...air.wind);
  medium.speed = volume > 0 ? (speed + outsideSpeed * overlap.outside) / volume : outsideSpeed;
  return medium;
}

/**
 * Settle a body's account with the air around it (the mirror of `exchangeWithGas`): the cells
 * its box overlaps receive the heat it gave the medium and the gases it gave off, by their
 * share of the box, and give up what it took, each in proportion to what it holds of it. The
 * part of the box beyond the grid settles with the atmosphere, which keeps no books. Then the
 * body's account is zero. With `spread`, the cells and the share each gets are those instead of
 * the box's.
 */
export function depositIntoAir(
  air: Air,
  box: Box,
  body: Body,
  spread?: { cells: readonly number[]; weights: readonly number[] },
): void {
  const { effluent, exchange } = body;
  const { cells, gases, ledger } = air;
  const overlap = airOverlap(air, box);
  const total = overlap.inside + overlap.outside;
  // A body with no volume of its own lies within one cell
  const inside = total > 0 ? overlap.inside / total : 1;
  if (overlap.cells.length === 0) {
    const centre = airOverlap(air, { center: box.center, size: [1e-6, 1e-6, 1e-6] });
    overlap.cells = centre.cells;
    overlap.volumes = centre.volumes;
    overlap.inside = centre.inside;
  }
  let weights = overlap.volumes.map((v) => v / overlap.inside);
  // A flame gives its heat and its gases where it took its oxygen: a cell it found little in
  // burnt little
  if (spread && spread.cells.length > 0) {
    overlap.cells = [...spread.cells];
    weights = [...spread.weights];
  }
  if (overlap.cells.length > 0 && inside > 0) {
    const heat = (exchange.heat + effluent.gasEnthalpy) * inside;
    ledger.heat += exchange.heat * inside;
    ledger.depositedEnthalpy += effluent.gasEnthalpy * inside;
    overlap.cells.forEach((c, k) => {
      air.enthalpy[c] += heat * weights[k];
    });
    // kg taken out of each overlapped cell: the intake's enthalpy leaves from where its mass did
    const takenFrom = new Float64Array(overlap.cells.length);
    for (const s of gases) {
      const given = effluent.gas[s] * inside;
      if (given > 0) {
        ledger.deposited[s] += given;
        overlap.cells.forEach((c, k) => {
          air.masses[s * cells + c] += given * weights[k];
        });
      }
      const wanted = exchange.intake[s] * inside;
      if (!(wanted > 0)) continue;
      let held = 0;
      for (const c of overlap.cells) held += air.masses[s * cells + c];
      const taken = Math.min(wanted, held);
      ledger.unmet[s] += wanted - taken;
      ledger.deposited[s] -= taken;
      if (held > 0) {
        overlap.cells.forEach((c, k) => {
          const part = (taken * air.masses[s * cells + c]) / held;
          air.masses[s * cells + c] -= part;
          takenFrom[k] += part;
        });
      }
    }
    let taken = 0;
    for (const part of takenFrom) taken += part;
    if (taken > 0) {
      const enthalpy = exchange.intakeEnthalpy * inside;
      ledger.depositedEnthalpy -= enthalpy;
      overlap.cells.forEach((c, k) => {
        air.enthalpy[c] -= (enthalpy * takenFrom[k]) / taken;
      });
    }
  }
  effluent.gas.fill(0);
  effluent.gasEnthalpy = 0;
  exchange.intake.fill(0);
  exchange.intakeEnthalpy = 0;
  exchange.heat = 0;
}

/**
 * Give the cells a box overlaps kg of one gas and J, by their share of the box: what a surface
 * under the air evaporated and the heat it gave. A negative mass is taken, from each cell in
 * proportion to what it holds and no more than they hold together. The part of the box beyond
 * the grid settles with the atmosphere. Returns the kg the cells gained.
 */
export function giveToAir(
  air: Air,
  box: Box,
  substance: number,
  mass: number,
  enthalpy: number,
): number {
  const { cells, ledger } = air;
  const overlap = airOverlap(air, box);
  const total = overlap.inside + overlap.outside;
  if (overlap.cells.length === 0 || !(total > 0)) return 0;
  const inside = overlap.inside / total;
  const carried = air.gases.includes(substance);
  let gained = 0;
  if (carried && mass > 0) {
    gained = mass * inside;
    overlap.cells.forEach((c, k) => {
      air.masses[substance * cells + c] += (gained * overlap.volumes[k]) / overlap.inside;
    });
  } else if (carried && mass < 0) {
    let held = 0;
    for (const c of overlap.cells) held += air.masses[substance * cells + c];
    const taken = Math.min(-mass * inside, held);
    ledger.unmet[substance] += -mass * inside - taken;
    if (held > 0) {
      for (const c of overlap.cells) {
        air.masses[substance * cells + c] -= (taken * air.masses[substance * cells + c]) / held;
      }
    }
    gained = -taken;
  }
  ledger.deposited[substance] += gained;
  ledger.depositedEnthalpy += enthalpy * inside;
  overlap.cells.forEach((c, k) => {
    air.enthalpy[c] += (enthalpy * inside * overlap.volumes[k]) / overlap.inside;
  });
  return gained;
}

/**
 * Hand what fell out of the air to the ground surface under it: each column's droplets of the
 * surface's substance land on the surface cell under the column's middle, with their enthalpy.
 * Returns the kg handed over. What falls beyond the surface, or is of another substance, stays
 * in `fallen`.
 */
export function drainFallen(air: Air, surface: Surface, origin: SurfaceOrigin): number {
  const { nx, nz, cellSize, gases } = air;
  const columns = nx * nz;
  const s = surface.substance.index;
  if (!gases.includes(s)) return 0;
  const { width, height } = surface.grid;
  let handed = 0;
  for (let z = 0; z < nz; z++) {
    for (let x = 0; x < nx; x++) {
      const column = x + nx * z;
      const mass = air.fallen[s * columns + column];
      if (!(mass > 0)) continue;
      const gx = Math.floor(
        (air.origin[0] + (x + 0.5) * cellSize - origin[0]) / surface.grid.cellSize,
      );
      const gz = Math.floor(
        (air.origin[2] + (z + 0.5) * cellSize - origin[2]) / surface.grid.cellSize,
      );
      if (gx < 0 || gz < 0 || gx >= width || gz >= height) continue;
      // The column's enthalpy belongs to all it holds; the surface's substance takes its share
      let held = 0;
      for (const g of gases) held += air.fallen[g * columns + column];
      const enthalpy = (air.fallenEnthalpy[column] * mass) / held;
      const cell = gx + gz * width;
      surface.mass[cell] += mass;
      surface.enthalpy[cell] += enthalpy;
      surface.ledger.inflow += enthalpy;
      surface.ledger.massIn += mass;
      air.fallen[s * columns + column] = 0;
      air.fallenEnthalpy[column] -= enthalpy;
      handed += mass;
    }
  }
  return handed;
}
