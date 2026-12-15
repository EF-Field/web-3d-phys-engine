import { Physics } from '@physics';
import { createGasVolume, type GasVolume, type GasVolumeProps, settleGas } from '../core/gas';
import type { Vec3 } from '../core/geometry';
import type { Rules } from '../core/rules';
import { phaseEnthalpy, type Substance } from '../core/substance';
import { vaporPressure } from '../core/vapor';
import { AirChanges } from './tiles';

// Halvings of the bracket around a cell's droplet mass: past 2^-48 of it nothing changes
const SETTLE_BISECTIONS = 48;

/** kg and J that crossed the air's boundary since creation; positive into the air. */
export interface AirLedger {
  // Net in through the open faces, by substance index, and the enthalpy that came with it
  boundary: Float64Array;
  boundaryEnthalpy: number;
  // From the bodies in it: heat, the gases they gave off less what they took, and the
  // enthalpy that came and went with those
  heat: number;
  deposited: Float64Array;
  depositedEnthalpy: number;
  // What a body asked for that the cells did not hold
  unmet: Float64Array;
  // Droplets that fell out of the air onto the ground, and their enthalpy
  fallen: Float64Array;
  fallenEnthalpy: number;
}

/**
 * The air of a scene as a carrier: a 3D grid of cubic cells, each a well-mixed volume of gases
 * (a mass of each gas and one enthalpy, the same quantities and laws as a `GasVolume`), and the
 * velocity on the faces between them. y points up; the floor is closed, the other faces open
 * to the reservoir (the open atmosphere) where `open` says so.
 *
 * Cell (x, y, z) is at `x + nx·(y + ny·z)`; a field of one value per cell per substance holds
 * substance s of cell c at `s·cells + c`. The x faces are (nx + 1)·ny·nz, face (x, y, z) the
 * west face of cell (x, y, z); y and z faces likewise.
 */
export interface Air {
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  // m
  readonly cellSize: number;
  // m, the corner of cell (0, 0, 0)
  readonly origin: Vec3;
  // How many times the grid has moved (window.ts moveOrigin): what was laid on its cells for
  // one place is to be laid again
  moves: number;
  readonly cells: number;
  // Indices of the substances the air carries: those with a gas phase and a molar mass
  readonly gases: readonly number[];
  // The one gas that condenses (its index), -1 when none does
  readonly vapour: number;
  readonly open: { readonly sides: boolean; readonly top: boolean };
  // The atmosphere outside, per m³: what flows in through an open face
  readonly reservoir: GasVolume;
  // m/s of the atmosphere outside, which open faces it blows through
  wind: Vec3;
  // m²/s, the mixing the grid is too coarse to resolve
  diffusivity: number;
  // The floor's skin friction coefficient C_f: 0.003 for a smooth floor, 0.01 for rough ground
  groundDrag: number;
  // m/s the droplets that condense out fall at: a fog's 10 µm droplets settle at about 1 cm/s
  // (Stokes), drizzle at a few dm/s
  settlingSpeed: number;
  // The layer along the open boundary where the flow is brought to the atmosphere's (m deep;
  // none at 0) and the rate (1/s) it is at the boundary itself
  absorb: AirAbsorb;

  // Conserved
  masses: Float64Array;
  enthalpy: Float64Array;
  // m/s through the faces
  u: Float64Array;
  v: Float64Array;
  w: Float64Array;
  // Pressure correction of the last step, the next one's first guess
  pressure: Float64Array;

  // Derived by `settleAir`
  temperature: Float64Array;
  // Pa the cell's gas would exert in its fixed volume
  cellPressure: Float64Array;
  // kg/m³ of the cell's gases and the droplets they bear, which weigh on them; J/K
  density: Float64Array;
  heatCapacity: Float64Array;
  // Droplets of liquid suspended in each cell: a fog. They ride the flow, fall at
  // `settlingSpeed` and evaporate again into air that is not saturated
  condensed: Float64Array;
  condensedEnthalpy: Float64Array;
  // What fell onto the ground under each column (x + nx·z; substance s at s·nx·nz + column),
  // and its J, waiting for the ground or a body there to take it
  fallen: Float64Array;
  fallenEnthalpy: Float64Array;

  ledger: AirLedger;
  // What was changed in the cells from outside the air's own step (what the bodies and the ground
  // gave and took: `addGas`, `addHeat`), by tile: what the GPU, where it steps the air, is yet
  // to be told
  changes: AirChanges;
  // Whether droplets were laid in its cells (cloud.ts): it is drawn though the atmosphere is clear
  clouded: boolean;
  // A gas volume of one cell, the laws of `core/gas` run on
  readonly scratch: GasVolume;
}

export interface AirAbsorb {
  // m the layer is deep along the open sides
  depth: number;
  rate: number;
  // m it is deep under the open top, where the sides' depth would take too much of a low grid;
  // the sides' when left out
  top?: number;
  // The sides' layer is measured in from the circle inscribed in the grid's ground, so the flow
  // dies at the same distance from the middle every way and the corners beyond it are all layer
  round?: boolean;
}

/**
 * The absorbing layer of a grid that stands for a window on an open atmosphere: what its flow
 * carries out meets the wind beyond with little jump. A gust of 6 m/s running out leaves a
 * quarter m/s between the last face and the wind (0.6 m/s without); what remains is the outflow
 * the projection keeps for the air carried out. The rise as the square of the depth keeps the
 * layer from reflecting what comes into it. It is round: what lies in the window is at the middle
 * of it, and a flow that dies along a square leaves the square's shape in what it carried.
 */
export const WINDOW_ABSORB: AirAbsorb = { depth: 1, top: 0.5, rate: 40, round: true };

export interface AirProps {
  size: [number, number, number];
  cellSize: number;
  origin?: Vec3;
  open?: { sides: boolean; top: boolean };
  // The atmosphere, inside at the start and outside throughout
  atmosphere: Omit<GasVolumeProps, 'volume'>;
  wind?: Vec3;
  diffusivity?: number;
  groundDrag?: number;
  settlingSpeed?: number;
  absorb?: AirAbsorb;
  // The cells' conserved quantities and the flow lie in memory another thread can read: a
  // worker that steps what lies in the air (world/remote.ts) reads them there
  shared?: boolean;
}

/**
 * The atmosphere around the grid becomes another: what the open sides let in from now on. The
 * air inside is left as it is and comes to it by its flow.
 */
export function setAtmosphere(rules: Rules, air: Air, atmosphere: AirProps['atmosphere']): void {
  Object.assign(air.reservoir, atmosphereOf(rules, atmosphere));
}

/**
 * A m³ of the atmosphere, its vapour and droplets in the equilibrium a cell settles to
 * (`settleAirCells`): what fills a cell of it and what its open faces let in, so the fog it holds
 * is the fog its cells hold. `settleGas` alone condenses toward it in damped halves and may
 * stop past it, the latent heat having lifted the saturation above the vapour left.
 */
function atmosphereOf(rules: Rules, atmosphere: AirProps['atmosphere']): GasVolume {
  const gas = createGasVolume(rules, { ...atmosphere, volume: 1 });
  const water = rules.substances.find(
    (s) => s.liquid >= 0 && s.gas >= 0 && gas.masses[s.index] + gas.condensed[s.index] > 0,
  );
  if (!water) return gas;
  const v = water.index;
  const w = gas.masses[v] + gas.condensed[v];
  const enthalpy = gas.enthalpy + gas.condensedEnthalpy;
  let offset = 0;
  let capacity = 0;
  for (const substance of rules.substances) {
    const mass = gas.masses[substance.index] + (substance.index === v ? gas.condensed[v] : 0);
    if (!(mass > 0) || substance.gas < 0) continue;
    offset += mass * substance.base[substance.gas];
    capacity += mass * substance.cp[substance.gas];
  }
  const { drops, temperature } = condensation(water, w, enthalpy, offset, capacity, gas.volume);
  const wet = drops * phaseEnthalpy(water, water.liquid, temperature);
  gas.masses[v] = w - drops;
  gas.condensed[v] = drops;
  gas.condensedEnthalpy = wet;
  gas.enthalpy = enthalpy - wet;
  // Measures it; at the equilibrium nothing more condenses
  settleGas(rules, gas);
  return gas;
}

/**
 * The droplets `w` kg of water in both phases leave in `volume` m³ of air of `enthalpy` J, as
 * the root of (w − d) = m_sat(T(d)) (see `settleAir`), and the temperature they leave it at.
 * `offset` and `capacity` are Σ m·base_gas and Σ m·cp_gas with the water all vapour.
 */
function condensation(
  water: Substance,
  w: number,
  enthalpy: number,
  offset: number,
  capacity: number,
  volume: number,
): { drops: number; temperature: number } {
  const latentBase = water.base[water.gas] - water.base[water.liquid];
  const latentSlope = water.cp[water.gas] - water.cp[water.liquid];
  const saturated = (temperature: number): number =>
    (vaporPressure(water, temperature, Infinity) * water.def.thermo.molarMass! * volume) /
    (Physics.const.GAS_CONSTANT * temperature);
  const at = (drops: number) =>
    (enthalpy - offset + drops * latentBase) / (capacity - drops * latentSlope);
  let drops = 0;
  if (capacity > 0 && w - saturated(at(0)) > 0) {
    let low = 0;
    let high = w;
    for (let i = 0; i < SETTLE_BISECTIONS; i++) {
      const mid = 0.5 * (low + high);
      if (w - mid - saturated(at(mid)) > 0) low = mid;
      else high = mid;
    }
    drops = 0.5 * (low + high);
  }
  return { drops, temperature: capacity > 0 ? at(drops) : NaN };
}

export function createAirGrid(rules: Rules, props: AirProps): Air {
  const [nx, ny, nz] = props.size;
  if (![nx, ny, nz].every((n) => Number.isInteger(n) && n >= 1)) {
    throw new Error(`air: ${props.size.join(' x ')} is not a size`);
  }
  const cells = nx * ny * nz;
  const count = rules.substances.length;
  const volume = props.cellSize ** 3;
  const reservoir = atmosphereOf(rules, props.atmosphere);
  const scratch = createGasVolume(rules, { ...props.atmosphere, volume });
  const gases = rules.substances
    .filter((s) => s.gas >= 0 && s.def.thermo.molarMass !== undefined)
    .map((s) => s.index);
  const condensing = gases.filter((s) => rules.substances[s].liquid >= 0);
  if (condensing.length > 1) {
    throw new Error('air: one condensing gas is modelled, the content has several');
  }
  const values = (length: number): Float64Array =>
    props.shared
      ? new Float64Array(new SharedArrayBuffer(length * Float64Array.BYTES_PER_ELEMENT))
      : new Float64Array(length);
  const air: Air = {
    nx,
    ny,
    nz,
    cellSize: props.cellSize,
    origin: props.origin ?? [0, 0, 0],
    moves: 0,
    cells,
    gases,
    vapour: condensing.length > 0 ? condensing[0] : -1,
    open: props.open ?? { sides: true, top: true },
    reservoir,
    wind: props.wind ?? [0, 0, 0],
    diffusivity: props.diffusivity ?? 1e-3,
    groundDrag: props.groundDrag ?? 0.01,
    settlingSpeed: props.settlingSpeed ?? 0.01,
    absorb: props.absorb ?? { depth: 0, rate: 0 },
    masses: values(count * cells),
    enthalpy: values(cells),
    u: values((nx + 1) * ny * nz),
    v: values(nx * (ny + 1) * nz),
    w: values(nx * ny * (nz + 1)),
    pressure: new Float64Array(cells),
    temperature: new Float64Array(cells),
    cellPressure: new Float64Array(cells),
    density: new Float64Array(cells),
    heatCapacity: new Float64Array(cells),
    condensed: new Float64Array(count * cells),
    condensedEnthalpy: new Float64Array(cells),
    fallen: new Float64Array(count * nx * nz),
    fallenEnthalpy: new Float64Array(nx * nz),
    ledger: {
      boundary: new Float64Array(count),
      boundaryEnthalpy: 0,
      heat: 0,
      deposited: new Float64Array(count),
      depositedEnthalpy: 0,
      unmet: new Float64Array(count),
      fallen: new Float64Array(count),
      fallenEnthalpy: 0,
    },
    changes: AirChanges.create(nx, ny, nz, gases, count),
    clouded: false,
    scratch,
  };
  fillWithAtmosphere(rules, air);
  return air;
}

/**
 * Every cell of the air made the atmosphere's, its fog included, still but for the wind
 * through open sides, its pressure correction gone. Returns what that brought into the air net of what it
 * held: kg by substance and J, of what it held only the finite (the ledger is the caller's).
 */
export function fillWithAtmosphere(
  rules: Rules,
  air: Air,
): { masses: Float64Array; enthalpy: number } {
  const { cells, gases, reservoir } = air;
  const count = air.masses.length / cells;
  const volume = air.cellSize ** 3 / reservoir.volume;
  const net = { masses: new Float64Array(count), enthalpy: 0 };
  const held = (value: number) => (Number.isFinite(value) ? value : 0);
  for (let c = 0; c < cells; c++) {
    for (let s = 0; s < count; s++) {
      net.masses[s] -= held(air.masses[s * cells + c]) + held(air.condensed[s * cells + c]);
      air.masses[s * cells + c] = 0;
    }
    net.enthalpy -= held(air.enthalpy[c]) + held(air.condensedEnthalpy[c]);
    for (const s of gases) {
      air.masses[s * cells + c] = reservoir.masses[s] * volume;
      net.masses[s] += reservoir.masses[s] * volume;
    }
    air.enthalpy[c] = reservoir.enthalpy * volume;
    net.enthalpy += reservoir.enthalpy * volume;
  }
  air.condensed.fill(0);
  air.condensedEnthalpy.fill(0);
  // The atmosphere's droplets, a fog it holds
  if (air.vapour >= 0) {
    const drops = reservoir.condensed[air.vapour] * volume;
    const wet = reservoir.condensedEnthalpy * volume;
    air.condensed.fill(drops, air.vapour * cells, (air.vapour + 1) * cells);
    air.condensedEnthalpy.fill(wet);
    net.masses[air.vapour] += drops * cells;
    net.enthalpy += wet * cells;
  }
  air.pressure.fill(0);
  air.v.fill(0);
  // The wind blows through the open grid
  air.u.fill(air.open.sides ? air.wind[0] : 0);
  air.w.fill(air.open.sides ? air.wind[2] : 0);
  settleAir(rules, air);
  return net;
}

/**
 * Temperature, pressure, density and heat capacity of every cell from its masses and enthalpy,
 * with its vapour and its droplets in equilibrium: the droplets are what the vapour holds past
 * saturation at the temperature the cell comes to, which their latent heat moves. That makes the
 * droplet mass d the root of (w − d) = m_sat(T(d)), w the cell's water in both phases:
 *
 *   T(d) = (H − Σ m·base_gas + d·L₀) / (Σ m·cp_gas − d·Δcp)
 *
 * (every gas on its gas line, the water as all vapour; L(T) = L₀ + Δcp·T the latent heat), with
 * m_sat from the vapour pressure law of `core/vapor`. The left side falls and the right rises as d
 * grows, so the root is bracketed and halved to.
 */
export function settleAir(rules: Rules, air: Air): void {
  settleAirCells(rules, air);
}

/** `settleAir` for the cells of `only`, every cell when it is left out. */
export function settleAirCells(rules: Rules, air: Air, only?: ArrayLike<number>): void {
  const { cells, gases, vapour } = air;
  const volume = air.cellSize ** 3;
  const water = vapour >= 0 ? rules.substances[vapour] : undefined;
  const count = only ? only.length : cells;
  for (let j = 0; j < count; j++) {
    const c = only ? only[j] : j;
    let offset = 0;
    let capacity = 0;
    let total = 0;
    let moles = 0;
    for (const s of gases) {
      const substance = rules.substances[s];
      let mass = air.masses[s * cells + c];
      if (s === vapour) mass += air.condensed[s * cells + c];
      offset += mass * substance.base[substance.gas];
      capacity += mass * substance.cp[substance.gas];
      total += mass;
      moles += mass / substance.def.thermo.molarMass!;
    }
    const enthalpy = air.enthalpy[c] + air.condensedEnthalpy[c];
    let drops = 0;
    let temperature = capacity > 0 ? (enthalpy - offset) / capacity : NaN;
    if (water) {
      const w = air.masses[vapour * cells + c] + air.condensed[vapour * cells + c];
      ({ drops, temperature } = condensation(water, w, enthalpy, offset, capacity, volume));
      air.masses[vapour * cells + c] = w - drops;
      air.condensed[vapour * cells + c] = drops;
    }
    const wet = water && drops > 0 ? drops * phaseEnthalpy(water, water.liquid, temperature) : 0;
    air.condensedEnthalpy[c] = wet;
    air.enthalpy[c] = enthalpy - wet;
    air.temperature[c] = temperature;
    const gasMoles = water ? moles - drops / water.def.thermo.molarMass! : moles;
    air.cellPressure[c] =
      capacity > 0 ? (gasMoles * Physics.const.GAS_CONSTANT * temperature) / volume : 0;
    air.density[c] = total / volume;
    air.heatCapacity[c] = water ? capacity - drops * water.cp[water.gas] : capacity;
  }
}

/** kg/m³ of the atmosphere outside, its droplets included. */
export function atmosphereDensity({ reservoir, vapour }: Air): number {
  const drops = vapour >= 0 ? reservoir.condensed[vapour] : 0;
  return (reservoir.mass + drops) / reservoir.volume;
}

/** kg of gas `s` into cell `c` (out when negative), from outside the air's own step. */
export function addGas(air: Air, c: number, s: number, mass: number): void {
  air.masses[s * air.cells + c] += mass;
  air.changes.add(c, air.changes.gasOf[s], mass);
}

/**
 * A change as AirChanges holds it (value `slot` of cell `c`: a gas by its position in
 * `air.gases`, or the J in the last slot), made to the air from outside its own step.
 */
export function addChange(air: Air, c: number, slot: number, value: number): void {
  if (slot === air.changes.width - 1) air.enthalpy[c] += value;
  else air.masses[air.gases[slot] * air.cells + c] += value;
  air.changes.add(c, slot, value);
}

/** J into cell `c` (out when negative), from outside the air's own step. */
export function addHeat(air: Air, c: number, joules: number): void {
  air.enthalpy[c] += joules;
  air.changes.add(c, air.changes.width - 1, joules);
}

export function cellOf(air: Air, x: number, y: number, z: number): number {
  return x + air.nx * (y + air.ny * z);
}

/** kg of each substance, and J, in the air and in what condensed out of it. */
export function airTotals(air: Air): { masses: Float64Array; enthalpy: number } {
  const count = air.masses.length / air.cells;
  const masses = new Float64Array(count);
  let enthalpy = 0;
  for (let s = 0; s < count; s++) {
    for (let c = 0; c < air.cells; c++) {
      masses[s] += air.masses[s * air.cells + c] + air.condensed[s * air.cells + c];
    }
  }
  for (let c = 0; c < air.cells; c++) enthalpy += air.enthalpy[c] + air.condensedEnthalpy[c];
  return { masses, enthalpy };
}
