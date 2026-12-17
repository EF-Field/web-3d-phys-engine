import { Physics } from '@physics';
import type { FieldProgram } from '@renderer/frame/fields';
import type { ParamSchema } from '@renderer/params/schema';
import type { Rules } from '../core/rules';
import { phaseEnthalpy } from '../core/substance';
import { type Air, atmosphereDensity } from '../air/air';
import {
  absorbLayer,
  AIR_DRAIN,
  AIR_PRESSURE_SWEEPS,
  AIR_SOR,
  AIR_THIN,
  AIR_TRANSPORT_STEPS,
} from '../air/step';
import { float, PHYSICS_WGSL } from './wgslConstants';

// The air grid's step as GPU kernels: the twin of `air/step.ts`, which is its reference. The
// kernels are the same for every grid; what they know of the content's gases (how many, their
// heat capacities and molar masses, the one that condenses) is generated per set of gases, so
// a program is made for an air's gases and its id names them.

const files = import.meta.glob<string>('./air.wgsl', { eager: true, import: 'default' });
const source = files['./air.wgsl'];

/**
 * Per-gas fields: kg, the kept copy, kg crossed the boundary, a frame's deposit and its share
 * per step, what one lacked.
 */
// `draw` is what the frame's bodies take, `drawRate` its share per step; `drawn` / `drawnHeat`
// sum what was taken (kg, J from the reference) until read
const PER_GAS = [
  'mass',
  'old',
  'edge',
  'add',
  'rate',
  'short',
  'draw',
  'drawRate',
  'drawn',
  'drawnHeat',
  // kg the frame's uses of the drawn oxidant make of the gas, served in full
  'use',
] as const;

/**
 * Sums since last read: what crossed the boundary and fell to the ground, J the ties gave the
 * cells and ∫(T − T_ref) dt over them, J a deposit took that the cell did not hold.
 */
export const AIR_TOTALS = [
  'edgeHeat',
  'fallen',
  'fallenHeat',
  'tieHeat',
  'tieTime',
  'shortHeat',
] as const;

const FIELDS = [
  'heat',
  'drops',
  'dropHeat',
  'oldHeat',
  'oldDrops',
  'oldDropHeat',
  'addHeat',
  'rateHeat',
  // The share of a cell's draw of the oxidant that is used up in the cell, and the J (from
  // the reference) the frame's uses give it, served in full
  'useShare',
  'useHeat',
  // m/s the frame's pushes give the cell's air by axis, and the share of its own velocity they
  // take, as means over the cell
  'pushX',
  'pushY',
  'pushZ',
  'pushTaken',
  // The magic forces on the cell (air/forces.ts): m/s² by axis, the rate it is brought toward a
  // velocity and that velocity times the rate by axis (each axis triple consecutive), the share
  // of itself it sends away per second
  'forceX',
  'forceY',
  'forceZ',
  'relax',
  'driveX',
  'driveY',
  'driveZ',
  'sink',
  // The bodies tied to each cell: ΣG (W/K) and ΣG·(T − T_ref) (W)
  'tieConductance',
  'tieWeighted',
  ...AIR_TOTALS,
  // Derived by `settle`
  'temperature',
  'pressure',
  'density',
  'capacity',
  // The faces a cell holds and the pressure solve: with the density above, the flow as one span
  'east',
  'top',
  'north',
  'west',
  'south',
  'phi',
  // The faces' kept copy
  'oldEast',
  'oldTop',
  'oldNorth',
  'oldWest',
  'oldSouth',
  // A closed grid's means
  'rhs',
  'reduce',
  // The share of its faces' sweep a cell may give
  'limit',
] as const;

export type AirFieldName = (typeof FIELDS)[number];

/** The name of gas `s`'s field of a per-gas kind (its position in the air's gas list). */
export function gasField(kind: (typeof PER_GAS)[number], s: number): string {
  return `${kind}${s}`;
}

const f32 = { type: 'f32', default: 0 } as const;
const i32 = { type: 'i32', default: 0 } as const;

const PARAMS = {
  nx: i32,
  ny: i32,
  nz: i32,
  steps: i32,
  // Cells the window moves by ahead of the frame (`shift`)
  shift_x: i32,
  shift_z: i32,
  open_sides: i32,
  open_top: i32,
  cell_size: f32,
  dt: f32,
  reference: f32,
  wind_x: f32,
  wind_z: f32,
  around: f32,
  settling: f32,
  diffusivity: f32,
  ground_drag: f32,
  // The absorbing layer along the open boundary: cells deep at the sides and under the top,
  // its rate (1/s) at the boundary, and whether the sides' is round
  absorb_depth: f32,
  absorb_top: f32,
  absorb_rate: f32,
  absorb_round: i32,
  reservoir_pressure: f32,
  reservoir_temperature: f32,
  reservoir_capacity: f32,
  reservoir_heat: f32,
  reservoir_drops: f32,
  reservoir_drop_heat: f32,
} satisfies ParamSchema;

// A short stable name for a text: the program's id must change with what is generated into it
function digest(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/** The air's gases as the kernels know them: by their position in `air.gases`. */
function gasesWGSL(rules: Rules, air: Air): string {
  const gases = air.gases.map((s) => rules.substances[s]);
  const count = gases.length;
  const vapour = air.gases.indexOf(air.vapour);
  const water = vapour >= 0 ? gases[vapour] : undefined;
  const list = (values: number[]) => `array<f32, ${count}>(${values.map(float).join(', ')})`;
  const boil = water?.def.thermo.boil;
  return [
    `const GASES: u32 = ${count}u;`,
    `const HAS_VAPOUR: bool = ${vapour >= 0};`,
    `const VAPOUR: u32 = ${Math.max(vapour, 0)}u;`,
    // The gas burning takes: what is drawn of it may be used up where it is taken
    `const OXIDANT: u32 = ${Math.max(air.gases.indexOf(rules.oxygen.index), 0)}u;`,
    `var<private> GAS_CP: array<f32, ${count}> = ${list(gases.map((g) => g.cp[g.gas]))};`,
    `var<private> GAS_MOLAR: array<f32, ${count}> = ${list(
      gases.map((g) => g.def.thermo.molarMass!),
    )};`,
    // The condensing gas: latent heat L(T) = LATENT_BASE + CP_STEP·T, its liquid's cp, and its
    // vapour pressure law
    `const LATENT_BASE: f32 = ${float(water ? water.base[water.gas] - water.base[water.liquid] : 0)};`,
    `const CP_STEP: f32 = ${float(water ? water.cp[water.gas] - water.cp[water.liquid] : 0)};`,
    `const CP_LIQUID: f32 = ${float(water ? water.cp[water.liquid] : 0)};`,
    `const SAT_SLOPE: f32 = ${float(
      water && boil
        ? (boil.latentHeat * water.def.thermo.molarMass!) / Physics.const.GAS_CONSTANT
        : 0,
    )};`,
    `const BOIL: f32 = ${float(boil?.temperature ?? 1)};`,
    `const VAPOUR_MOLAR: f32 = ${float(water?.def.thermo.molarMass ?? 1)};`,
    `const SOR: f32 = ${float(AIR_SOR)};`,
    `const TRANSPORT_STEPS: u32 = ${AIR_TRANSPORT_STEPS}u;`,
    `const DRAIN: f32 = ${float(AIR_DRAIN)};`,
    `const THIN: f32 = ${float(AIR_THIN)};`,
    // kg/m³ of each gas in the atmosphere outside
    'fn reservoir(s: u32) -> f32 {',
    '    switch s {',
    ...gases.map((_, s) => `        case ${s}u: { return p.reservoir${s}; }`),
    '        default: { return 0.0; }',
    '    }',
    '}',
    '',
  ].join('\n');
}

/** The program that steps `air` on the GPU. */
export function airProgram(rules: Rules, air: Air): FieldProgram {
  const constants = gasesWGSL(rules, air);
  const count = air.gases.length;
  const params: ParamSchema = {
    ...PARAMS,
    ...Object.fromEntries(Array.from({ length: count }, (_, s) => [`reservoir${s}`, f32])),
  };
  const repeat = (kernels: string[], times: number) =>
    Array.from({ length: times }, () => kernels).flat();
  return {
    id: `reaction_air_${digest(constants)}`,
    fragments: new Map([
      ['physics.wgsl', PHYSICS_WGSL],
      ['gases.wgsl', constants],
      ['air.wgsl', source],
    ]),
    fields: [
      ...PER_GAS.flatMap((kind) => Array.from({ length: count }, (_, s) => gasField(kind, s))),
      ...FIELDS,
    ],
    params,
    rearrange: ['shift'],
    begin: ['take_deposits', 'settle', 'push', 'clear_push'],
    step: [
      'deposit',
      'settle',
      'draw',
      'settle',
      'tie',
      'settle',
      'sink',
      'settle',
      'keep',
      'fill',
      'settle',
      'means',
      'buoy',
      'force',
      'keep_velocity',
      'advect',
      'absorb',
      'divergence',
      ...repeat(['relax_red', 'relax_black'], AIR_PRESSURE_SWEEPS),
      'gradient',
      'limit',
      ...repeat(['keep', 'transport'], AIR_TRANSPORT_STEPS),
      'keep',
      'rain',
      'settle',
      'keep',
      'diffuse',
      'settle',
    ],
  };
}

/** J/kg of each of the air's gases at the reference temperature, by position. */
export function gasReference(rules: Rules, air: Air, temperature: number): number[] {
  return air.gases.map((s) => {
    const substance = rules.substances[s];
    return phaseEnthalpy(substance, substance.gas, temperature);
  });
}

/** The params of a frame's steps of `dt` seconds each, enthalpy counted from `reference` K. */
export function airParams(
  air: Air,
  steps: number,
  dt: number,
  reference: number,
  references: readonly number[],
  shift: readonly [number, number] = [0, 0],
): Record<string, number> {
  const { reservoir, open, wind } = air;
  const layer = absorbLayer(air);
  let heat = reservoir.enthalpy;
  air.gases.forEach((s, k) => (heat -= reservoir.masses[s] * references[k]));
  // The atmosphere's droplets, their J counted from their gas at the reference like the cells'
  const vapour = air.gases.indexOf(air.vapour);
  const drops = vapour >= 0 ? reservoir.condensed[air.vapour] : 0;
  const dropHeat = vapour >= 0 ? reservoir.condensedEnthalpy - drops * references[vapour] : 0;
  const params: Record<string, number> = {
    nx: air.nx,
    ny: air.ny,
    nz: air.nz,
    steps,
    shift_x: shift[0],
    shift_z: shift[1],
    open_sides: open.sides ? 1 : 0,
    open_top: open.top ? 1 : 0,
    cell_size: air.cellSize,
    dt,
    reference,
    wind_x: wind[0],
    wind_z: wind[2],
    around: atmosphereDensity(air),
    settling: air.settlingSpeed,
    diffusivity: air.diffusivity,
    ground_drag: air.groundDrag,
    absorb_depth: layer.sides,
    absorb_top: layer.top,
    absorb_rate: layer.rate,
    absorb_round: layer.round ? 1 : 0,
    reservoir_pressure: reservoir.pressure,
    reservoir_temperature: reservoir.temperature,
    reservoir_capacity: reservoir.heatCapacity / reservoir.volume,
    reservoir_heat: heat / reservoir.volume,
    reservoir_drops: drops / reservoir.volume,
    reservoir_drop_heat: dropHeat / reservoir.volume,
  };
  air.gases.forEach((s, k) => (params[`reservoir${k}`] = reservoir.masses[s] / reservoir.volume));
  return params;
}
