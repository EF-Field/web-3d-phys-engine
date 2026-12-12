import { Physics } from '@physics';
import type { FieldProgram } from '@renderer/frame/fields';
import type { ParamSchema } from '@renderer/params/schema';
import {
  gasDensity,
  heatTransferCoefficient,
  massTransferCoefficient,
  type Medium,
} from '../core/medium';
import type { Rules } from '../core/rules';
import { phaseEnthalpy } from '../core/substance';
import { leastLayer, type Surface } from '../surface/surface';
import { PHYSICS_WGSL } from './wgslConstants';

// The ground surface's step as GPU kernels: the twin of `surface/step.ts`, which is its
// reference. The renderer runs it as a field simulation (its FieldProgram contract) over the
// fields named below.

// The kernels, inlined by the wgsl loader
const files = import.meta.glob<string>('./surface.wgsl', { eager: true, import: 'default' });
const source = files['./surface.wgsl'];

/** kg and J of the layer, J of the ground slab: what the surface conserves. */
const CONSERVED = ['mass', 'heat', 'ground'] as const;
/**
 * What the owner did to the conserved fields on its copy, taken up and zeroed by the `deposit`
 * kernel: the changes, and the J/kg the copy's layer went from and came to.
 */
export const SURFACE_DEPOSITS = ['addMass', 'addHeat', 'addGround', 'from', 'toward'] as const;
/**
 * What crossed the surface's boundary, summed per cell since last read: the ledger's entries
 * and what the air is owed (`short`: kg a deposit took that were no longer there).
 */
export const SURFACE_TOTALS = [
  'convected',
  'radiated',
  'groundTaken',
  'vapor',
  'vaporHeat',
  'intake',
  'intakeHeat',
  'short',
] as const;

export const SURFACE_FIELDS = [
  ...CONSERVED,
  'terrain',
  // Derived by the `settle` kernel
  'temperature',
  'liquid',
  'solid',
  'coverage',
  'groundTemperature',
  // The flow through each cell's east and north faces
  'east',
  'north',
  'volumeEast',
  'volumeNorth',
  'supply',
  ...SURFACE_DEPOSITS,
  ...SURFACE_TOTALS,
] as const;

export type SurfaceFieldName = (typeof SURFACE_FIELDS)[number];

const f32 = { type: 'f32', default: 0 } as const;
const i32 = { type: 'i32', default: 0 } as const;

const PARAMS = {
  width: i32,
  height: i32,
  cell_size: f32,
  dt: f32,
  film: f32,
  trace: f32,
  least: f32,
  density_liquid: f32,
  density_solid: f32,
  cp_solid: f32,
  cp_liquid: f32,
  cp_gas: f32,
  melt: f32,
  fusion: f32,
  boil: f32,
  vaporization: f32,
  conductivity_liquid: f32,
  conductivity_solid: f32,
  emissivity: f32,
  ground_capacity: f32,
  ground_conductivity: f32,
  ground_depth: f32,
  gravity: f32,
  viscosity: f32,
  roughness: f32,
  air_temperature: f32,
  surroundings: f32,
  pressure: f32,
  vapor_density: f32,
  convection: f32,
  transfer: f32,
  vapor_slope: f32,
  molar_over_r: f32,
} satisfies ParamSchema;

export const SURFACE_PROGRAM: FieldProgram = {
  id: 'reaction_surface',
  fragments: new Map([
    ['physics.wgsl', PHYSICS_WGSL],
    ['surface.wgsl', source],
  ]),
  fields: SURFACE_FIELDS,
  params: PARAMS,
  begin: ['deposit', 'settle'],
  step: ['faces', 'supply', 'scale', 'move_liquid', 'settle', 'exchange', 'settle'],
};

/**
 * The reference the kernels count from: J/kg of the layer's liquid at its melting point, and
 * the temperature (K) the ground's heat is counted from. The kernels know one shape of
 * substance, one that freezes and boils.
 */
export function surfaceReference(surface: Surface): { enthalpy: number; temperature: number } {
  const { substance } = surface;
  if (substance.phases.join() !== 'solid,liquid,gas') {
    throw new Error(`surface kernels: ${substance.id} is not a solid, a liquid and a gas`);
  }
  const temperature = substance.transitions[0].temperature;
  return { enthalpy: phaseEnthalpy(substance, substance.liquid, temperature), temperature };
}

/** The params of a frame's steps of `dt` seconds each under `medium`. */
export function surfaceParams(
  rules: Rules,
  surface: Surface,
  medium: Medium,
  dt: number,
): Record<keyof typeof PARAMS, number> {
  const { substance, ground, grid, flowParams } = surface;
  const [melt, boil] = substance.transitions;
  const { density } = substance.def.mechanics;
  const { conductivity } = substance.def.transport;
  const molarMass = substance.def.thermo.molarMass!;
  return {
    width: grid.width,
    height: grid.height,
    cell_size: grid.cellSize,
    dt,
    film: rules.content.filmThickness,
    trace: rules.content.traceMass,
    least: leastLayer(surface),
    density_liquid: density.liquid!,
    density_solid: density.solid!,
    cp_solid: substance.cp[0],
    cp_liquid: substance.cp[1],
    cp_gas: substance.cp[2],
    melt: melt.temperature,
    fusion: melt.latentHeat,
    boil: boil.temperature,
    vaporization: boil.latentHeat,
    conductivity_liquid: conductivity.liquid ?? 0,
    conductivity_solid: conductivity.solid ?? 0,
    emissivity: substance.def.surface.emissivity,
    ground_capacity: ground.capacity,
    ground_conductivity: ground.conductivity,
    ground_depth: ground.depth,
    gravity: flowParams.gravity,
    viscosity: flowParams.viscosity,
    roughness: flowParams.roughness,
    air_temperature: medium.temperature,
    surroundings: medium.surroundings,
    pressure: medium.pressure,
    vapor_density: gasDensity(medium.vapor[substance.index], molarMass, medium.temperature),
    convection: heatTransferCoefficient(medium),
    transfer: massTransferCoefficient(medium),
    vapor_slope: (boil.latentHeat * molarMass) / Physics.const.GAS_CONSTANT,
    molar_over_r: molarMass / Physics.const.GAS_CONSTANT,
  };
}
