import type { Rules } from '../core/rules';
import { phaseEnthalpy } from '../core/substance';
import { settleAir, type Air } from './air';
import { type CellForces, forcedSpeed, forceFaces, sinkAir } from './forces';
import {
  type AirTie,
  type CellTies,
  createTieSums,
  gatherTies,
  relaxTies,
  type TieSums,
  tieExchange,
} from './ties';

const GRAVITY = 9.81;
// Share of a cell's volume that may leave it in one transport sub-step: below 1 no cell is
// drained past empty; a half keeps the donor-cell scheme's smearing moderate
const MAX_OUTFLOW = 0.5;
// Explicit diffusion holds up to D·dt/h² = 1/6 on a cubic grid; mass and heat diffuse together
const MAX_DIFFUSION = 1 / 12;
export const AIR_SOR = 1.7;
// Red-black sweeps of the pressure solve per step, from the last step's solution
export const AIR_PRESSURE_SWEEPS = 24;
// Transport sub-steps of a step: the step `airStableStep` allows keeps each of them under
// `MAX_OUTFLOW`; past it, `AIR_DRAIN` limits what a cell gives
export const AIR_TRANSPORT_STEPS = 4;
// The most of what it holds a cell gives in one transport sub-step: below 1, so the rounded
// shares of its six faces cannot sum past what is there
export const AIR_DRAIN = 0.999999;
const MAX_SUBSTEPS = 64;

/** A face: the cells on its negative and positive side (-1 outside the grid), and its velocity. */
type FaceVisitor = (a: number, b: number, field: Float64Array, face: number) => void;

/**
 * Every face that can carry anything: the interior faces, and the boundary faces that are open.
 * The floor never is.
 */
function forEachFace(air: Air, visit: FaceVisitor): void {
  const { nx, ny, nz, open } = air;
  const cell = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x <= nx; x++) {
        const boundary = x === 0 || x === nx;
        if (boundary && !open.sides) continue;
        visit(
          x > 0 ? cell(x - 1, y, z) : -1,
          x < nx ? cell(x, y, z) : -1,
          air.u,
          x + (nx + 1) * (y + ny * z),
        );
      }
    }
  }
  for (let z = 0; z < nz; z++) {
    for (let y = 1; y <= ny; y++) {
      if (y === ny && !open.top) continue;
      for (let x = 0; x < nx; x++) {
        visit(cell(x, y - 1, z), y < ny ? cell(x, y, z) : -1, air.v, x + nx * (y + (ny + 1) * z));
      }
    }
  }
  for (let z = 0; z <= nz; z++) {
    const boundary = z === 0 || z === nz;
    if (boundary && !open.sides) continue;
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        visit(
          z > 0 ? cell(x, y, z - 1) : -1,
          z < nz ? cell(x, y, z) : -1,
          air.w,
          x + nx * (y + ny * z),
        );
      }
    }
  }
}

/** Trilinear sample of a staggered field, `p` in its own index space, clamped to it. */
function sampleField(
  field: Float64Array,
  sx: number,
  sy: number,
  sz: number,
  px: number,
  py: number,
  pz: number,
): number {
  const clamp = (value: number, size: number) => Math.min(Math.max(value, 0), size - 1);
  px = clamp(px, sx);
  py = clamp(py, sy);
  pz = clamp(pz, sz);
  const x0 = Math.min(Math.floor(px), sx - 2 < 0 ? 0 : sx - 2);
  const y0 = Math.min(Math.floor(py), sy - 2 < 0 ? 0 : sy - 2);
  const z0 = Math.min(Math.floor(pz), sz - 2 < 0 ? 0 : sz - 2);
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

/** m/s at a point given in cell units (cell (x, y, z) spans [x, x + 1) …). */
export function velocityAt(air: Air, x: number, y: number, z: number): [number, number, number] {
  const { nx, ny, nz } = air;
  return [
    sampleField(air.u, nx + 1, ny, nz, x, y - 0.5, z - 0.5),
    sampleField(air.v, nx, ny + 1, nz, x - 0.5, y, z - 0.5),
    sampleField(air.w, nx, ny, nz + 1, x - 0.5, y - 0.5, z),
  ];
}

/**
 * 1/s the ground slows the air of the lowest cells at: the shear ½·C_f·ρ·|u|·u on the floor
 * spread over the cell's height, for air moving at (vx, vz) along it. Taken implicitly, so a
 * long step stops the air at most.
 */
function groundRub(air: Air, vx: number, vz: number): number {
  return (0.5 * air.groundDrag * Math.hypot(vx, vz)) / air.cellSize;
}

/**
 * The velocity carried along by itself (semi-Lagrangian: each face takes the velocity found
 * where the flow through it came from). Momentum is not a conserved quantity of this model;
 * the scalars are, and they are moved by flux. The air along the floor is slowed by it.
 */
function advectVelocity(air: Air, dt: number): void {
  const { nx, ny, nz, cellSize } = air;
  const step = dt / cellSize;
  const trace = (
    field: Float64Array,
    sx: number,
    sy: number,
    sz: number,
    position: (i: number, j: number, k: number) => [number, number, number],
    offset: [number, number, number],
    rubbed: boolean,
  ): Float64Array => {
    const next = new Float64Array(field.length);
    for (let k = 0; k < sz; k++) {
      for (let j = 0; j < sy; j++) {
        for (let i = 0; i < sx; i++) {
          const [x, y, z] = position(i, j, k);
          const [vx, vy, vz] = velocityAt(air, x, y, z);
          const carried = sampleField(
            field,
            sx,
            sy,
            sz,
            x - vx * step - offset[0],
            y - vy * step - offset[1],
            z - vz * step - offset[2],
          );
          next[i + sx * (j + sy * k)] =
            rubbed && j === 0 ? carried / (1 + dt * groundRub(air, vx, vz)) : carried;
        }
      }
    }
    return next;
  };
  const u = trace(air.u, nx + 1, ny, nz, (i, j, k) => [i, j + 0.5, k + 0.5], [0, 0.5, 0.5], true);
  const v = trace(air.v, nx, ny + 1, nz, (i, j, k) => [i + 0.5, j, k + 0.5], [0.5, 0, 0.5], false);
  const w = trace(air.w, nx, ny, nz + 1, (i, j, k) => [i + 0.5, j + 0.5, k], [0.5, 0.5, 0], true);
  air.u.set(u);
  air.v.set(v);
  air.w.set(w);
}

/**
 * The faces nothing crosses carry nothing: the floor, and the boundary where the grid is
 * closed. An open side face carries the wind outside, which the projection then corrects.
 */
function setWalls(air: Air): void {
  const { nx, ny, nz, open, wind } = air;
  for (let z = 0; z < nz; z++) {
    for (let x = 0; x < nx; x++) {
      air.v[x + nx * (ny + 1) * z] = 0;
      if (!open.top) air.v[x + nx * (ny + (ny + 1) * z)] = 0;
    }
  }
  const side = (value: number) => (open.sides ? value : 0);
  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      air.u[(nx + 1) * (y + ny * z)] = side(wind[0]);
      air.u[nx + (nx + 1) * (y + ny * z)] = side(wind[0]);
    }
  }
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      air.w[x + nx * y] = side(wind[2]);
      air.w[x + nx * (y + ny * nz)] = side(wind[2]);
    }
  }
}

/**
 * Buoyancy on the vertical faces: the column of air over a face is pushed up by
 * g·(ρ_around − ρ)/ρ, ρ_around the density of the air it displaces — the atmosphere outside an
 * open grid, the air's own mean in a closed one (where it is the departure from the mean that
 * lifts).
 */
function buoy(air: Air, dt: number): void {
  const { nx, ny, nz } = air;
  let around = air.reservoir.mass;
  if (!air.open.sides && !air.open.top) {
    around = 0;
    for (let c = 0; c < air.cells; c++) around += air.density[c];
    around /= air.cells;
  }
  for (let z = 0; z < nz; z++) {
    for (let y = 1; y <= ny; y++) {
      if (y === ny && !air.open.top) continue;
      for (let x = 0; x < nx; x++) {
        const below = air.density[x + nx * (y - 1 + ny * z)];
        const density = y < ny ? 0.5 * (below + air.density[x + nx * (y + ny * z)]) : below;
        if (density > 0) {
          air.v[x + nx * (y + (ny + 1) * z)] += (dt * GRAVITY * (around - density)) / density;
        }
      }
    }
  }
}

/**
 * Make the face velocities carry what the cells must give or take: a cell whose gas would
 * stand above the atmosphere's pressure in its volume gives the excess volume out over the step
 * (heating expands air, cooling draws it in). u = u* − ∇φ with ∇²φ = ∇·u* − S, solved by
 * red-black successive over-relaxation from the last step's φ; an open face has the atmosphere
 * (φ = 0) beyond it, the floor and closed faces carry nothing. A closed grid holds its air:
 * only the departure from the mean expansion moves it, and its pressure rises as a whole.
 */
function project(air: Air, dt: number): void {
  const { nx, ny, nz, cellSize: h, open, cells } = air;
  const phi = air.pressure;
  const closed = !open.sides && !open.top;
  const rhs = new Float64Array(cells);
  const diag = new Float64Array(cells);
  let mean = 0;
  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const c = x + nx * (y + ny * z);
        const divergence =
          (air.u[x + 1 + (nx + 1) * (y + ny * z)] -
            air.u[x + (nx + 1) * (y + ny * z)] +
            air.v[x + nx * (y + 1 + (ny + 1) * z)] -
            air.v[x + nx * (y + (ny + 1) * z)] +
            air.w[x + nx * (y + ny * (z + 1))] -
            air.w[x + nx * (y + ny * z)]) /
          h;
        const expansion =
          air.cellPressure[c] > 0 ? (air.cellPressure[c] / air.reservoir.pressure - 1) / dt : 0;
        rhs[c] = divergence - expansion;
        mean += expansion;
        let n = 0;
        n += x > 0 || open.sides ? 1 : 0;
        n += x < nx - 1 || open.sides ? 1 : 0;
        n += z > 0 || open.sides ? 1 : 0;
        n += z < nz - 1 || open.sides ? 1 : 0;
        n += y > 0 ? 1 : 0;
        n += y < ny - 1 || open.top ? 1 : 0;
        diag[c] = n;
      }
    }
  }
  if (closed) {
    mean /= cells;
    for (let c = 0; c < cells; c++) rhs[c] += mean;
  }
  if (!closed || cells > 1) {
    for (let sweep = 0; sweep < AIR_PRESSURE_SWEEPS; sweep++) {
      for (let colour = 0; colour < 2; colour++) {
        for (let z = 0; z < nz; z++) {
          for (let y = 0; y < ny; y++) {
            for (let x = (y + z + colour) & 1; x < nx; x += 2) {
              const c = x + nx * (y + ny * z);
              if (diag[c] === 0) continue;
              let sum = 0;
              if (x > 0) sum += phi[c - 1];
              if (x < nx - 1) sum += phi[c + 1];
              if (y > 0) sum += phi[c - nx];
              if (y < ny - 1) sum += phi[c + nx];
              if (z > 0) sum += phi[c - nx * ny];
              if (z < nz - 1) sum += phi[c + nx * ny];
              const solved = (sum - h * h * rhs[c]) / diag[c];
              phi[c] += AIR_SOR * (solved - phi[c]);
            }
          }
        }
      }
    }
  }
  if (closed) {
    let average = 0;
    for (let c = 0; c < cells; c++) average += phi[c];
    average /= cells;
    for (let c = 0; c < cells; c++) phi[c] -= average;
  }
  forEachFace(air, (a, b, field, face) => {
    field[face] -= ((b >= 0 ? phi[b] : 0) - (a >= 0 ? phi[a] : 0)) / h;
  });
}

/**
 * Move the gases and their enthalpy through the faces: each face carries the volume its
 * velocity sweeps, at the content of the cell it comes from (the atmosphere's through an open
 * face). Whatever leaves a cell enters its neighbour or is booked out of the boundary, so the
 * sums are kept to round-off. Sub-stepped so no cell gives more than `MAX_OUTFLOW` of itself.
 */
function transport(air: Air, dt: number): void {
  const { cells, gases, reservoir, ledger } = air;
  const area = air.cellSize ** 2;
  const volume = air.cellSize ** 3;
  const outflow = new Float64Array(cells);
  forEachFace(air, (a, b, field, face) => {
    const flow = field[face] * area * dt;
    if (flow > 0 && a >= 0) outflow[a] += flow;
    if (flow < 0 && b >= 0) outflow[b] -= flow;
  });
  const steps = AIR_TRANSPORT_STEPS;
  const h = dt / steps;
  // No cell gives more than it holds: where a sub-step's faces would sweep out more than the
  // cell's volume, all of them are cut by one factor (its takers share what there is)
  const limit = new Float64Array(cells);
  for (let c = 0; c < cells; c++) {
    const swept = outflow[c] / steps;
    limit[c] = swept > AIR_DRAIN * volume ? (AIR_DRAIN * volume) / swept : 1;
  }
  const masses = new Float64Array(air.masses.length);
  const enthalpy = new Float64Array(cells);
  const droplets = new Float64Array(air.condensed.length);
  const dropletEnthalpy = new Float64Array(cells);
  for (let step = 0; step < steps; step++) {
    masses.set(air.masses);
    enthalpy.set(air.enthalpy);
    droplets.set(air.condensed);
    dropletEnthalpy.set(air.condensedEnthalpy);
    forEachFace(air, (a, b, field, face) => {
      const swept = field[face] * area * h;
      if (swept === 0) return;
      const from = swept > 0 ? a : b;
      const to = swept > 0 ? b : a;
      const share = Math.abs(swept) * (from >= 0 ? limit[from] : 1);
      for (const s of gases) {
        const mass =
          from >= 0 ? (masses[s * cells + from] * share) / volume : reservoir.masses[s] * share;
        if (from >= 0) air.masses[s * cells + from] -= mass;
        else ledger.boundary[s] += mass;
        if (to >= 0) air.masses[s * cells + to] += mass;
        else ledger.boundary[s] -= mass;
      }
      const carried = from >= 0 ? (enthalpy[from] * share) / volume : reservoir.enthalpy * share;
      if (from >= 0) air.enthalpy[from] -= carried;
      else ledger.boundaryEnthalpy += carried;
      if (to >= 0) air.enthalpy[to] += carried;
      else ledger.boundaryEnthalpy -= carried;
      // The droplets of a fog ride the flow; the atmosphere brings none
      if (from < 0) return;
      for (const s of gases) {
        const mass = (droplets[s * cells + from] * share) / volume;
        if (mass === 0) continue;
        air.condensed[s * cells + from] -= mass;
        if (to >= 0) air.condensed[s * cells + to] += mass;
        else ledger.boundary[s] -= mass;
      }
      const wet = (dropletEnthalpy[from] * share) / volume;
      air.condensedEnthalpy[from] -= wet;
      if (to >= 0) air.condensedEnthalpy[to] += wet;
      else ledger.boundaryEnthalpy -= wet;
    });
  }
}

/**
 * Droplets fall through the air at `settlingSpeed`: each cell gives the cell below the share
 * of its droplets that falls out of it over the step; the lowest cells give theirs to the
 * ground, into `fallen`, for whatever lies there to take.
 */
function rain(air: Air, dt: number): void {
  const { nx, ny, nz, cells, gases, ledger } = air;
  const share = Math.min(1, (air.settlingSpeed * dt) / air.cellSize);
  if (!(share > 0)) return;
  for (let y = 0; y < ny; y++) {
    for (let z = 0; z < nz; z++) {
      for (let x = 0; x < nx; x++) {
        const c = x + nx * (y + ny * z);
        const column = x + nx * z;
        const enthalpy = air.condensedEnthalpy[c] * share;
        air.condensedEnthalpy[c] -= enthalpy;
        if (y > 0) air.condensedEnthalpy[c - nx] += enthalpy;
        else {
          air.fallenEnthalpy[column] += enthalpy;
          ledger.fallenEnthalpy += enthalpy;
        }
        for (const s of gases) {
          const mass = air.condensed[s * cells + c] * share;
          if (mass === 0) continue;
          air.condensed[s * cells + c] -= mass;
          if (y > 0) air.condensed[s * cells + c - nx] += mass;
          else {
            air.fallen[s * nx * nz + column] += mass;
            ledger.fallen[s] += mass;
          }
        }
      }
    }
  }
}

/**
 * The mixing below the grid's scale: each gas down its own concentration, carrying its
 * enthalpy at the temperature of the side it leaves, and heat down the temperature, with the
 * same diffusivity (a Lewis number of 1). Open faces mix with the atmosphere.
 */
function diffuse(rules: Rules, air: Air, dt: number): void {
  const D = air.diffusivity;
  if (!(D > 0)) return;
  const { cells, gases, reservoir, ledger, cellSize } = air;
  const volume = cellSize ** 3;
  const steps = Math.min(
    MAX_SUBSTEPS,
    Math.max(1, Math.ceil((D * dt) / (cellSize * cellSize) / MAX_DIFFUSION)),
  );
  const h = dt / steps;
  // m³ of each side's content that crosses per unit concentration difference
  const reach = (D * h * cellSize * cellSize) / cellSize;
  const masses = new Float64Array(air.masses.length);
  const temperature = new Float64Array(cells);
  const capacity = new Float64Array(cells);
  const outside = reservoir.temperature;
  for (let step = 0; step < steps; step++) {
    if (step > 0) settleAir(rules, air);
    masses.set(air.masses);
    temperature.set(air.temperature);
    capacity.set(air.heatCapacity);
    forEachFace(air, (a, b) => {
      const ta = a >= 0 ? temperature[a] : outside;
      const tb = b >= 0 ? temperature[b] : outside;
      if (!Number.isFinite(ta) || !Number.isFinite(tb)) return;
      let moved = 0;
      for (const s of gases) {
        const ca = a >= 0 ? masses[s * cells + a] / volume : reservoir.masses[s];
        const cb = b >= 0 ? masses[s * cells + b] / volume : reservoir.masses[s];
        const mass = reach * (ca - cb);
        if (mass === 0) continue;
        const substance = rules.substances[s];
        const carried = mass * phaseEnthalpy(substance, substance.gas, mass > 0 ? ta : tb);
        if (a >= 0) air.masses[s * cells + a] -= mass;
        else ledger.boundary[s] += mass;
        if (b >= 0) air.masses[s * cells + b] += mass;
        else ledger.boundary[s] -= mass;
        moved += carried;
      }
      const ra = a >= 0 ? capacity[a] / volume : reservoir.heatCapacity;
      const rb = b >= 0 ? capacity[b] / volume : reservoir.heatCapacity;
      moved += reach * 0.5 * (ra + rb) * (ta - tb);
      if (a >= 0) air.enthalpy[a] -= moved;
      else ledger.boundaryEnthalpy += moved;
      if (b >= 0) air.enthalpy[b] += moved;
      else ledger.boundaryEnthalpy -= moved;
    });
  }
}

/**
 * The fastest buoyancy can speed the air up, m/s²: g·|ρ_around − ρ|/ρ at the cell where it is
 * largest.
 */
function buoyancyBound(air: Air): number {
  let around = air.reservoir.mass / air.reservoir.volume;
  if (!air.open.sides && !air.open.top) {
    around = 0;
    for (let c = 0; c < air.cells; c++) around += air.density[c];
    around /= air.cells;
  }
  let most = 0;
  for (let c = 0; c < air.cells; c++) {
    const density = air.density[c];
    if (density > 0) most = Math.max(most, Math.abs(around - density) / density);
  }
  return GRAVITY * most;
}

/**
 * s: the step the velocity field allows the semi-Lagrangian trace, the flux sub-steps (no cell
 * giving more than `MAX_OUTFLOW` of itself in each of `AIR_TRANSPORT_STEPS`) and the explicit
 * mixing. `lead` is how many seconds the air has run on past the state these velocities are of
 * (a mirror read back from the GPU): the bound takes the fastest the buoyancy can have sped any
 * face up since. `gain` is the most (m/s) any face has been pushed by beyond what they show.
 */
export function airStableStep(air: Air, lead = 0, gain = 0): number {
  const { nx, ny, nz, cellSize } = air;
  const growth = lead > 0 ? buoyancyBound(air) * lead : 0;
  let fastest = 0;
  for (const field of [air.u, air.v, air.w]) {
    for (let i = 0; i < field.length; i++) fastest = Math.max(fastest, Math.abs(field[i]));
  }
  fastest += growth + gain;
  // Each cell's outflow rate, bounded by the speeds of all six of its faces
  let draining = 0;
  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const sum =
          Math.abs(air.u[x + (nx + 1) * (y + ny * z)]) +
          Math.abs(air.u[x + 1 + (nx + 1) * (y + ny * z)]) +
          Math.abs(air.v[x + nx * (y + (ny + 1) * z)]) +
          Math.abs(air.v[x + nx * (y + 1 + (ny + 1) * z)]) +
          Math.abs(air.w[x + nx * (y + ny * z)]) +
          Math.abs(air.w[x + nx * (y + ny * (z + 1))]);
        draining = Math.max(draining, (sum + 6 * (growth + gain)) / cellSize);
      }
    }
  }
  const limits = [
    fastest > 0 ? (2 * cellSize) / fastest : Infinity,
    draining > 0 ? (AIR_TRANSPORT_STEPS * MAX_OUTFLOW) / draining : Infinity,
    air.diffusivity > 0 ? (MAX_DIFFUSION * cellSize * cellSize) / air.diffusivity : Infinity,
  ];
  return Math.min(...limits);
}

/**
 * Advance the air by `dt` seconds: buoyancy, the velocity carried along, the projection that
 * makes it carry each cell's expansion, the gases and heat moved by the flow and by mixing,
 * and the gas laws (and condensation) on what results.
 */
export function stepAir(
  rules: Rules,
  air: Air,
  dt: number,
  ties?: { cells: CellTies; sums: TieSums },
  forces?: CellForces,
): void {
  if (ties) {
    relaxTies(air, ties.cells, dt, ties.sums);
    settleAir(rules, air);
  }
  if (forces) {
    sinkAir(air, forces, dt);
    settleAir(rules, air);
  }
  buoy(air, dt);
  if (forces) forceFaces(air, forces, dt);
  advectVelocity(air, dt);
  setWalls(air);
  project(air, dt);
  transport(air, dt);
  rain(air, dt);
  settleAir(rules, air);
  diffuse(rules, air, dt);
  settleAir(rules, air);
}

/**
 * Advance the air by `dt` seconds in as many equal steps as its velocities allow, after bodies
 * and surfaces have written into its cells, the bodies tied to it (`ties`) exchanging heat with
 * its cells every step and the magic forces (`forces`, air/forces.ts) acting through it.
 * Returns the J that went into each tied body.
 */
export function advanceAir<K>(
  rules: Rules,
  air: Air,
  dt: number,
  ties?: ReadonlyMap<K, AirTie>,
  forces?: CellForces,
): Map<K, number> {
  settleAir(rules, air);
  const gain = forces ? forcedSpeed(air, forces, dt) : 0;
  const steps = Math.max(1, Math.ceil(dt / airStableStep(air, 0, gain)));
  const tied =
    ties && ties.size > 0
      ? { cells: gatherTies(air, ties.values()), sums: createTieSums(air) }
      : undefined;
  for (let i = 0; i < steps; i++) stepAir(rules, air, dt / steps, tied, forces);
  return tied ? tieExchange(ties!, tied.sums, air.cells) : new Map();
}
