import { Physics } from '@physics';
import { GAS_CONSTANT, STANDARD_PRESSURE } from './constants';

/**
 * The medium a carrier sits in, sampled where the carrier is: the state of the matter that
 * fills the space around it. Everything the medium does to a carrier goes through a contact
 * law below.
 */
export interface Medium {
  // K
  temperature: number;
  // K: what the carrier's surface exchanges radiation with (walls, ground, sky); a gas is
  // nearly transparent to it
  surroundings: number;
  // Share of the carrier's surface that sees the surroundings. The rest faces other carriers,
  // and exchanges radiation with them through links
  open: number;
  // Share of the carrier's surface the medium reaches freely. The medium in a narrow gap
  // between two carriers stands still: it carries little heat, vapour or oxygen
  access: number;
  // The medium settles the heat its flow exchanges with the carrier's surface in its own step
  // (`air/ties.ts`): the carrier's step leaves convection out, and is told what it got
  tied: boolean;
  // Pa
  pressure: number;
  // m/s, relative to the carrier
  speed: number;
  // kg/m³ and J/(kg·K) of the medium itself
  density: number;
  heatCapacity: number;
  // Mole fraction of oxygen
  oxygen: number;
  // Pa, partial pressure of each substance's vapour, by substance index
  vapor: Float64Array;
  // kg of each substance the medium has to give; absent when it is boundless (open air)
  supply: Float64Array | undefined;
}

export function createAir(substanceCount: number): Medium {
  return {
    temperature: 293.15,
    surroundings: 293.15,
    open: 1,
    access: 1,
    tied: false,
    pressure: STANDARD_PRESSURE,
    speed: 0,
    density: Physics.Fluid.AIR_DENSITY,
    heatCapacity: 1005,
    oxygen: 0.21,
    vapor: new Float64Array(substanceCount),
    supply: undefined,
  };
}

/**
 * W/(m²·K) between a surface and moving air (Jürges' flat-plate correlation): still air
 * carries heat by natural convection, wind adds to it linearly.
 */
export function heatTransferCoefficient(medium: Medium): number {
  return (5.7 + 3.8 * medium.speed) * medium.access;
}

/**
 * m/s: the same boundary layer carries vapour and oxygen as carries heat (Lewis analogy with a
 * Lewis number of 1), so the mass transfer coefficient follows from the heat transfer one.
 */
export function massTransferCoefficient(medium: Medium): number {
  return heatTransferCoefficient(medium) / (medium.density * medium.heatCapacity);
}

/** kg/m³ of a gas of `molarMass` at partial pressure `pressure` (ideal gas). */
export function gasDensity(pressure: number, molarMass: number, temperature: number): number {
  return (pressure * molarMass) / (GAS_CONSTANT * temperature);
}

/**
 * Share of free exchange with the medium that is left to a surface facing another one `gap`
 * meters away. The medium next to a surface stands still over a boundary layer, as thick as
 * its conductivity over its heat transfer coefficient: a gap much narrower than that is all
 * standing medium, and what crosses the boundary layer has the gap to share.
 */
export function gapAccess(medium: Medium, conductivity: number, gap: number): number {
  const layer = conductivity / heatTransferCoefficient(medium);
  return gap / (gap + layer);
}

export function oxygenDensity(medium: Medium, molarMass: number): number {
  return gasDensity(medium.oxygen * medium.pressure, molarMass, medium.temperature);
}
