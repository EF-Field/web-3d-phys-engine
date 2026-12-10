import { GAS_CONSTANT, STANDARD_PRESSURE } from './constants';
import type { Substance } from './substance';

/**
 * Saturation vapour pressure from the boiling point and the heat of vaporization
 * (Clausius–Clapeyron with a constant latent heat), capped at the ambient pressure: past the
 * boiling point the enthalpy curve takes over.
 */
export function vaporPressure(substance: Substance, temperature: number, ambient: number): number {
  const boil = substance.def.thermo.boil!;
  const slope = (boil.latentHeat * substance.def.thermo.molarMass!) / GAS_CONSTANT;
  const pressure = STANDARD_PRESSURE * Math.exp(-slope * (1 / temperature - 1 / boil.temperature));
  return Math.min(pressure, ambient);
}
