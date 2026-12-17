import { Physics } from '@physics';
import type { Vec3 } from '../core/geometry';
import type { Rules } from '../core/rules';
import { phaseEnthalpy } from '../core/substance';
import { vaporPressure } from '../core/vapor';
import { addGas, addHeat, type Air, atmosphereDensity } from './air';

export interface Cloud {
  // m: the balls it is made of, overlapping ones counted once
  puffs: readonly { center: Vec3; radius: number }[];
  // kg/m³ of droplets in it
  water: number;
  // kg/m³ it is heavier than the atmosphere around, its droplets included: what it sinks by
  // (rises by, when negative)
  weight: number;
}

// K about the atmosphere's the cloud's temperature is sought within
const TEMPERATURE_REACH = 60;
const BISECTIONS = 50;

/**
 * Lays a cloud in the air: within its puffs the atmosphere's air gives way to air saturated with
 * vapour that bears the cloud's droplets, at the atmosphere's pressure and at the temperature at
 * which the whole weighs `weight` more than the atmosphere — a cloud floats by being warmer than
 * the air around it. From there it is the air's like any other: carried, pushed, mixed, warmed
 * off. It lasts in an atmosphere near saturation; a dry one takes its droplets up. Returns the kg
 * of droplets laid; nothing in an air without a gas that condenses.
 */
export function layCloud(rules: Rules, air: Air, cloud: Cloud): number {
  if (air.vapour < 0 || !(cloud.water > 0)) return 0;
  const share = new Map<number, number>();
  const volume = air.cellSize ** 3;
  for (const { center, radius } of cloud.puffs) {
    Physics.Grid.Uniform.covered(air, { kind: 'sphere', center, radius }, (cell, held) => {
      share.set(cell, Math.max(share.get(cell) ?? 0, Math.min(1, held / volume)));
    });
  }
  if (share.size === 0) return 0;
  const change = cloudAir(rules, air, cloud);
  const { ledger } = air;
  let laid = 0;
  for (const [cell, part] of share) {
    const size = part * volume;
    for (const s of air.gases) {
      const mass = change.masses[s] * size;
      if (mass === 0) continue;
      addGas(air, cell, s, mass);
      ledger.deposited[s] += mass;
    }
    addHeat(air, cell, change.enthalpy * size);
    ledger.depositedEnthalpy += change.enthalpy * size;
    laid += cloud.water * size;
  }
  air.clouded = true;
  return laid;
}

// What a m³ of the atmosphere gains on becoming a m³ of the cloud: kg by substance, and J
function cloudAir(
  rules: Rules,
  air: Air,
  { water: drops, weight }: Cloud,
): { masses: Float64Array; enthalpy: number } {
  const { reservoir, vapour, gases } = air;
  const water = rules.substances[vapour];
  const dry = gases.filter((s) => s !== vapour);
  const molar = (s: number) => rules.substances[s].def.thermo.molarMass!;
  const dryMoles = dry.reduce((sum, s) => sum + reservoir.masses[s] / molar(s), 0);
  const at = (temperature: number) => {
    const masses = new Float64Array(reservoir.masses.length);
    const perPascal = 1 / (Physics.const.GAS_CONSTANT * temperature);
    const saturation = vaporPressure(water, temperature, Infinity);
    const moles = (reservoir.pressure - saturation) * perPascal;
    for (const s of dry) masses[s] = (moles * reservoir.masses[s]) / dryMoles;
    masses[vapour] = saturation * perPascal * molar(vapour);
    return masses;
  };
  const target = atmosphereDensity(air) + weight - drops;
  // Warmer saturated air is lighter
  let low = reservoir.temperature - TEMPERATURE_REACH;
  let high = reservoir.temperature + TEMPERATURE_REACH;
  for (let i = 0; i < BISECTIONS; i++) {
    const mid = 0.5 * (low + high);
    if (at(mid).reduce((sum, mass) => sum + mass, 0) > target) low = mid;
    else high = mid;
  }
  const temperature = 0.5 * (low + high);
  const masses = at(temperature);
  let enthalpy =
    drops * phaseEnthalpy(water, water.liquid, temperature) -
    (reservoir.enthalpy + reservoir.condensedEnthalpy) / reservoir.volume;
  for (const s of gases) {
    enthalpy +=
      masses[s] * phaseEnthalpy(rules.substances[s], rules.substances[s].gas, temperature);
    masses[s] -= (reservoir.masses[s] + reservoir.condensed[s]) / reservoir.volume;
  }
  masses[vapour] += drops;
  return { masses, enthalpy };
}
