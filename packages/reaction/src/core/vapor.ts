import { Physics } from '@physics';
import type { Substance } from './substance';

/**
 * Saturation vapour pressure from the boiling point and the heat of vaporization
 * (Clausius–Clapeyron with a constant latent heat), capped at the ambient pressure: past the
 * boiling point the enthalpy curve takes over.
 */
export function vaporPressure(substance: Substance, temperature: number, ambient: number): number {
  const boil = substance.def.thermo.boil!;
  const slope = (boil.latentHeat * substance.def.thermo.molarMass!) / Physics.const.GAS_CONSTANT;
  const pressure =
    Physics.const.STANDARD_PRESSURE * Math.exp(-slope * (1 / temperature - 1 / boil.temperature));
  return Math.min(pressure, ambient);
}
