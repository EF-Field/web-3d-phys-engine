import { Physics } from '@physics';
import type { Rules } from '../core/rules';
import { phaseEnthalpy } from '../core/substance';
import { type Air, atmosphereDensity, settleAir } from './air';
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
// Share of the atmosphere's pressure below which a cell draws air in from the cells around it at
// once: the incompressible step holds only near the atmosphere's pressure. Not its density: a hot
// cell is thin and still at the pressure around it
export const AIR_THIN = 0.9;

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

/**
 * The velocity carried along by itself (semi-Lagrangian: each face takes the velocity found
 * where the flow through it came from). Momentum is not a conserved quantity of this model;
 * the scalars are, and they are moved by flux. The air along the floor is slowed by it.
 */
function advectVelocity(air: Air, dt: number): void {
  const { nx, ny, nz, cellSize } = air;
  const step = dt / cellSize;
  const at: [number, number, number] = [0, 0, 0];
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
          const [vx, vy, vz] = Physics.Grid.Staggered.velocityAt(at, air, x, y, z);
          const carried = Physics.Grid.Staggered.sample(
            field,
            sx,
            sy,
            sz,
            x - vx * step - offset[0],
            y - vy * step - offset[1],
            z - vz * step - offset[2],
          );
          next[i + sx * (j + sy * k)] =
            rubbed && j === 0
              ? carried *
                Physics.Fluid.dragKept(
                  Physics.Fluid.wallDragRate(air.groundDrag, air.cellSize),
                  Math.hypot(vx, vz),
                  dt,
                )
              : carried;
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

/** An absorbing layer in cell units (`AirAbsorb`). */
export interface AbsorbLayer {
  sides: number;
  top: number;
  rate: number;
  round: boolean;
}

export function absorbLayer(air: Air): AbsorbLayer {
  const { depth, top, rate, round } = air.absorb;
  return {
    sides: depth / air.cellSize,
    top: (top ?? depth) / air.cellSize,
    rate,
    round: round ?? false,
  };
}

/**
 * 1/s the flow at a point (cell units) is brought to the atmosphere's: `rate` at the open
 * boundary, falling off as the square of the depth to none a layer's depth in. The nearer of
 * the sides and the top counts, each by its own depth.
 */
export function absorbRate(
  nx: number,
  ny: number,
  nz: number,
  open: Air['open'],
  layer: AbsorbLayer,
  x: number,
  y: number,
  z: number,
): number {
  let near = 0;
  if (open.sides && layer.sides > 0) {
    const depth = layer.round
      ? Math.min(nx, nz) / 2 - Math.hypot(x - nx / 2, z - nz / 2)
      : Math.min(x, nx - x, z, nz - z);
    near = Math.max(near, 1 - Math.max(depth, 0) / layer.sides);
  }
  if (open.top && layer.top > 0) near = Math.max(near, 1 - (ny - y) / layer.top);
  return layer.rate * near * near;
}

/**
 * The flow near the open boundary brought toward the atmosphere's (the wind along the ground,
 * at rest upward) by `absorbRate`, ahead of the projection, which keeps what results one the
 * air can hold.
 */
function absorb(air: Air, dt: number): void {
  const { nx, ny, nz, open, wind } = air;
  if ((!open.sides && !open.top) || !(air.absorb.depth > 0)) return;
  const layer = absorbLayer(air);
  const relax = (
    field: Float64Array,
    sx: number,
    sy: number,
    sz: number,
    offset: [number, number, number],
    toward: number,
  ) => {
    for (let k = 0; k < sz; k++) {
      for (let j = 0; j < sy; j++) {
        for (let i = 0; i < sx; i++) {
          const rate = absorbRate(
            nx,
            ny,
            nz,
            open,
            layer,
            i + offset[0],
            j + offset[1],
            k + offset[2],
          );
          if (rate === 0) continue;
          const f = i + sx * (j + sy * k);
          field[f] = toward + (field[f] - toward) * Math.exp(-rate * dt);
        }
      }
    }
  };
  relax(air.u, nx + 1, ny, nz, [0, 0.5, 0.5], wind[0]);
  relax(air.v, nx, ny + 1, nz, [0.5, 0, 0.5], 0);
  relax(air.w, nx, ny, nz + 1, [0.5, 0.5, 0], wind[2]);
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
 * m/s² buoyancy gives air of `density` among air of `around`, as the step applies it ahead of
 * its projection. Air that rises has to move the air around it out of its way: a round parcel
 * moves half the mass it displaces along with it, so it gains g·Δρ/(ρ + ρ_around/2), at most 2g
 * however thin it is. The projection, which takes the air's inertia as the same everywhere,
 * leaves 2/3 of what a round parcel is given; this is that acceleration before it does.
 */
export function buoyancy(around: number, density: number): number {
  return (3 * Physics.const.GRAVITY * (around - density)) / (2 * density + around);
}

/**
 * Buoyancy on the vertical faces, against the density of the air displaced — the atmosphere
 * outside an open grid, the air's own mean in a closed one (where it is the departure from the
 * mean that lifts).
 */
function buoy(air: Air, dt: number): void {
  const { nx, ny, nz } = air;
  let around = atmosphereDensity(air);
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
        if (density > 0) air.v[x + nx * (y + (ny + 1) * z)] += dt * buoyancy(around, density);
      }
    }
  }
}

/**
 * Cell volumes a cell standing at `over` times the atmosphere's pressure gives out in a step,
 * negative for what it takes in. What leaves goes at the cell's own content, thinner with each
 * transport sub-step, so the volume that brings it down to the atmosphere's pressure is not the
 * excess `over - 1`, which would empty a cell several times over: each of the sub-steps takes
 * the same share of what is left, and together they leave 1/over of it. What comes in is at
 * its neighbours' content, and the shortfall is the measure of it.
 */
function expansionOf(over: number): number {
  if (!(over > 1)) return over - 1;
  return AIR_TRANSPORT_STEPS * (1 - over ** (-1 / AIR_TRANSPORT_STEPS));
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
          air.cellPressure[c] > 0
            ? expansionOf(air.cellPressure[c] / air.reservoir.pressure) / dt
            : 0;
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
      // The droplets of a fog ride the flow, the atmosphere's in through an open face
      if (from < 0) {
        atmosphereDrops(air, to, share);
        return;
      }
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

/** The droplets `share` m³ of the atmosphere bring into cell `to` through an open face. */
function atmosphereDrops(air: Air, to: number, share: number): void {
  const { reservoir, ledger, vapour, cells } = air;
  if (vapour < 0 || !(reservoir.condensed[vapour] > 0)) return;
  const mass = (reservoir.condensed[vapour] / reservoir.volume) * share;
  const wet = (reservoir.condensedEnthalpy / reservoir.volume) * share;
  air.condensed[vapour * cells + to] += mass;
  air.condensedEnthalpy[to] += wet;
  ledger.boundary[vapour] += mass;
  ledger.boundaryEnthalpy += wet;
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
 * same diffusivity (a Lewis number of 1). Open faces mix with the atmosphere. What conducts
 * between two cells is their halves in series, so the heat capacity it goes by is the harmonic
 * mean of theirs: an all but empty cell takes no more heat than brings it to its neighbour.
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
      if (ra > 0 && rb > 0) moved += ((reach * 2 * ra * rb) / (ra + rb)) * (ta - tb);
      if (a >= 0) air.enthalpy[a] -= moved;
      else ledger.boundaryEnthalpy += moved;
      if (b >= 0) air.enthalpy[b] += moved;
      else ledger.boundaryEnthalpy -= moved;
    });
  }
}

/** The fastest buoyancy can speed the air up, m/s²: at the cell where it is largest. */
function buoyancyBound(air: Air): number {
  let around = atmosphereDensity(air);
  if (!air.open.sides && !air.open.top) {
    around = 0;
    for (let c = 0; c < air.cells; c++) around += air.density[c];
    around /= air.cells;
  }
  let most = 0;
  for (let c = 0; c < air.cells; c++) {
    const density = air.density[c];
    if (density > 0) most = Math.max(most, Math.abs(buoyancy(around, density)));
  }
  return most;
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
  // A flow that is no number has no stable step (every comparison below would read it as still)
  if (!Number.isFinite(fastest)) return NaN;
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
 * A cell whose pressure has fallen below AIR_THIN of the atmosphere's is filled back toward it
 * at once from the cells around it: each giver at a higher pressure gives, at its own content, at
 * most a sixth of what would bring the two halfway to each other (the atmosphere through an open
 * face, without bound), so no giver falls below what it fills and the sums are kept. What a cell
 * lacks is reckoned as air of the atmosphere's. The pressure left is the step's projection's,
 * which turns it into the inflow it would have been. Returns whether any cell was thin.
 */
function fillVoids(air: Air): boolean {
  const { cells, gases, reservoir, ledger } = air;
  const volume = air.cellSize ** 3;
  const floor = AIR_THIN * reservoir.pressure;
  const atmosphere = reservoir.mass / reservoir.volume;
  const held = new Float64Array(cells);
  let thin = false;
  for (let c = 0; c < cells; c++) {
    for (const s of gases) held[c] += air.masses[s * cells + c];
    if (air.cellPressure[c] < floor) thin = true;
  }
  if (!thin) return false;
  const masses = air.masses.slice();
  const enthalpy = air.enthalpy.slice();
  const droplets = air.condensed.slice();
  const dropletEnthalpy = air.condensedEnthalpy.slice();
  // A cell lacks at most all the air of the floor
  const pressure = air.cellPressure.map((value) => Math.max(0, value));
  const move = (from: number, to: number) => {
    if (!(pressure[to] < floor)) return;
    const deficit = ((floor - pressure[to]) / reservoir.pressure) * atmosphere * volume;
    // A giver gives at most what would bring the two halfway to each other: it never falls
    // below the cell it fills
    const excess =
      from >= 0
        ? pressure[from] > pressure[to]
          ? (held[from] * (pressure[from] - pressure[to])) / (2 * pressure[from])
          : 0
        : Infinity;
    if (!(excess > 0)) return;
    const moved = Math.min(deficit, excess) / 6;
    if (from < 0) {
      for (const s of gases) {
        const mass = (reservoir.masses[s] / reservoir.mass) * moved;
        air.masses[s * cells + to] += mass;
        ledger.boundary[s] += mass;
      }
      const carried = (reservoir.enthalpy / reservoir.mass) * moved;
      air.enthalpy[to] += carried;
      ledger.boundaryEnthalpy += carried;
      atmosphereDrops(air, to, (moved / reservoir.mass) * reservoir.volume);
      return;
    }
    const share = moved / held[from];
    for (const s of gases) {
      const i = s * cells;
      const mass = masses[i + from] * share;
      air.masses[i + from] -= mass;
      air.masses[i + to] += mass;
      const drops = droplets[i + from] * share;
      air.condensed[i + from] -= drops;
      air.condensed[i + to] += drops;
    }
    const carried = enthalpy[from] * share;
    air.enthalpy[from] -= carried;
    air.enthalpy[to] += carried;
    const wet = dropletEnthalpy[from] * share;
    air.condensedEnthalpy[from] -= wet;
    air.condensedEnthalpy[to] += wet;
  };
  forEachFace(air, (a, b) => {
    if (a >= 0) move(b, a);
    if (b >= 0) move(a, b);
  });
  return true;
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
  // Once the cells have given what they give, before the flow reads their densities: buoyancy's
  // lift is for air at the atmosphere's pressure, not for a cell all but empty
  if (fillVoids(air)) settleAir(rules, air);
  buoy(air, dt);
  if (forces) forceFaces(air, forces, dt);
  advectVelocity(air, dt);
  absorb(air, dt);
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
