import { createGasVolume, settleGas, type GasVolume, type GasVolumeProps } from '../core/gas';
import type { Vec3 } from '../core/geometry';
import type { Rules } from '../core/rules';

/** kg and J that crossed the air's boundary since creation; positive into the air. */
const SETTLE_PASSES = 10;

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
  readonly cells: number;
  // Indices of the substances the air carries: those with a gas phase and a molar mass
  readonly gases: readonly number[];
  readonly open: { readonly sides: boolean; readonly top: boolean };
  // The atmosphere outside, per m³: what flows in through an open face
  readonly reservoir: GasVolume;
  // m/s of the atmosphere outside, which open faces it blows through
  wind: Vec3;
  // m²/s, the mixing the grid is too coarse to resolve
  diffusivity: number;
  // m/s the droplets that condense out fall at: a fog's 10 µm droplets settle at about 1 cm/s
  // (Stokes), drizzle at a few dm/s
  settlingSpeed: number;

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
  // kg/m³, J/K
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
  // A gas volume of one cell, the laws of `core/gas` run on
  readonly scratch: GasVolume;
}

export interface AirProps {
  size: [number, number, number];
  cellSize: number;
  origin?: Vec3;
  open?: { sides: boolean; top: boolean };
  // The atmosphere, inside at the start and outside throughout
  atmosphere: Omit<GasVolumeProps, 'volume'>;
  wind?: Vec3;
  diffusivity?: number;
  settlingSpeed?: number;
}

export function createAirGrid(rules: Rules, props: AirProps): Air {
  const [nx, ny, nz] = props.size;
  if (![nx, ny, nz].every((n) => Number.isInteger(n) && n >= 1)) {
    throw new Error(`air: ${props.size.join(' x ')} is not a size`);
  }
  const cells = nx * ny * nz;
  const count = rules.substances.length;
  const volume = props.cellSize ** 3;
  const reservoir = createGasVolume(rules, { ...props.atmosphere, volume: 1 });
  const scratch = createGasVolume(rules, { ...props.atmosphere, volume });
  const gases = rules.substances
    .filter((s) => s.gas >= 0 && s.def.thermo.molarMass !== undefined)
    .map((s) => s.index);
  const air: Air = {
    nx,
    ny,
    nz,
    cellSize: props.cellSize,
    origin: props.origin ?? [0, 0, 0],
    cells,
    gases,
    open: props.open ?? { sides: true, top: true },
    reservoir,
    wind: props.wind ?? [0, 0, 0],
    diffusivity: props.diffusivity ?? 1e-3,
    settlingSpeed: props.settlingSpeed ?? 0.01,
    masses: new Float64Array(count * cells),
    enthalpy: new Float64Array(cells),
    u: new Float64Array((nx + 1) * ny * nz),
    v: new Float64Array(nx * (ny + 1) * nz),
    w: new Float64Array(nx * ny * (nz + 1)),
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
    scratch,
  };
  // The wind blows through the open grid from the start
  if (air.open.sides) {
    air.u.fill(air.wind[0]);
    air.w.fill(air.wind[2]);
  }
  for (let c = 0; c < cells; c++) {
    for (const s of gases) air.masses[s * cells + c] = reservoir.masses[s] * volume;
    air.enthalpy[c] = reservoir.enthalpy * volume;
  }
  settleAir(rules, air);
  return air;
}

/**
 * Temperature, pressure, density and heat capacity of every cell from its masses and enthalpy,
 * by the gas laws of `core/gas`; a vapour past its saturation condenses out into `condensed`.
 */
export function settleAir(rules: Rules, air: Air): void {
  const { scratch, cells, gases } = air;
  const volume = air.cellSize ** 3;
  for (let c = 0; c < cells; c++) {
    // The cell's droplets join its gas, and the gas laws give back what saturation leaves
    // liquid: droplets in air under saturation evaporate, and the latent heat they take cools it
    scratch.volume = volume;
    scratch.masses.fill(0);
    scratch.condensed.fill(0);
    scratch.condensedEnthalpy = 0;
    for (const s of gases) {
      scratch.masses[s] = air.masses[s * cells + c] + air.condensed[s * cells + c];
    }
    scratch.enthalpy = air.enthalpy[c] + air.condensedEnthalpy[c];
    // settleGas condenses half of the excess each call (its latent heat moves the saturation
    // point); repeated, the excess left is 2^-SETTLE_PASSES of it
    for (let pass = 0; pass < SETTLE_PASSES; pass++) settleGas(rules, scratch);
    for (const s of gases) {
      air.masses[s * cells + c] = scratch.masses[s];
      air.condensed[s * cells + c] = scratch.condensed[s];
    }
    air.enthalpy[c] = scratch.enthalpy;
    air.condensedEnthalpy[c] = scratch.condensedEnthalpy;
    air.temperature[c] = scratch.temperature;
    air.cellPressure[c] = scratch.pressure;
    air.density[c] = scratch.mass / volume;
    air.heatCapacity[c] = scratch.heatCapacity;
  }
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
