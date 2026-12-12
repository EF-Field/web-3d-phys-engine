import { Physics } from '@physics';
import type { Body } from './body';
import type { Medium } from './medium';
import type { Rules } from './rules';
import { vaporPressure } from './vapor';
import { phaseEnthalpy } from './substance';

/**
 * A volume of mixed gases as a carrier: a mass of each gas and one enthalpy in a fixed volume,
 * well mixed. It is what a medium is when the medium is finite: what bodies give it stays in it,
 * and what they take from it runs out. A vapour is held as a gas below its boiling point (its
 * partial pressure is under its saturation pressure); past saturation the excess condenses out.
 */
export interface GasVolume {
  // m³
  volume: number;
  // kg by substance index; only substances with a gas phase and a molar mass
  masses: Float64Array;
  // J, each gas on its own gas line (a vapour's includes its latent heat)
  enthalpy: number;

  // Derived by settleGas. K; NaN when empty
  temperature: number;
  // Pa
  pressure: number;
  mass: number;
  // J/K
  heatCapacity: number;
  // Liquid that condensed out and has not been handed on: kg by substance index, and its J
  condensed: Float64Array;
  condensedEnthalpy: number;
}

export interface GasVolumeProps {
  volume: number;
  temperature: number;
  pressure: number;
  // Mole fractions of the dry gas, by substance id
  composition: Record<string, number>;
  // Vapours, as a share of their saturation pressure at `temperature`
  humidity?: Record<string, number>;
}

export function createGasVolume(rules: Rules, props: GasVolumeProps): GasVolume {
  const count = rules.substances.length;
  const gas: GasVolume = {
    volume: props.volume,
    masses: new Float64Array(count),
    enthalpy: 0,
    temperature: props.temperature,
    pressure: props.pressure,
    mass: 0,
    heatCapacity: 0,
    condensed: new Float64Array(count),
    condensedEnthalpy: 0,
  };
  const fill = (id: string, partial: number): void => {
    const substance = rules.substance(id);
    const molarMass = substance.def.thermo.molarMass;
    if (substance.gas < 0 || molarMass === undefined) {
      throw new Error(`gas volume: ${id} needs a gas phase and a molar mass`);
    }
    const mass =
      (partial * props.volume * molarMass) / (Physics.const.GAS_CONSTANT * props.temperature);
    gas.masses[substance.index] += mass;
    gas.enthalpy += mass * phaseEnthalpy(substance, substance.gas, props.temperature);
  };
  let vapour = 0;
  for (const [id, share] of Object.entries(props.humidity ?? {})) {
    const partial = share * vaporPressure(rules.substance(id), props.temperature, props.pressure);
    vapour += partial;
    fill(id, partial);
  }
  for (const [id, fraction] of Object.entries(props.composition)) {
    fill(id, fraction * (props.pressure - vapour));
  }
  settleGas(rules, gas);
  return gas;
}

/** Pa of one gas in the mixture. */
export function partialPressure(rules: Rules, gas: GasVolume, substance: number): number {
  const molarMass = rules.substances[substance].def.thermo.molarMass!;
  return (
    ((gas.masses[substance] / molarMass) * Physics.const.GAS_CONSTANT * gas.temperature) /
    gas.volume
  );
}

/**
 * Temperature and pressure from masses and enthalpy; then every vapour over its saturation
 * pressure gives up half of the excess as liquid. Half, because the latent heat it leaves
 * behind warms the gas and raises the saturation pressure: the approach is damped, and what is
 * still over condenses on the next call.
 */
export function settleGas(rules: Rules, gas: GasVolume): void {
  measureGas(rules, gas);
  if (!(gas.mass > 0)) return;
  let condensed = false;
  for (const substance of rules.substances) {
    if (substance.liquid < 0 || !(gas.masses[substance.index] > 0)) continue;
    const pressure = partialPressure(rules, gas, substance.index);
    const saturation = vaporPressure(substance, gas.temperature, Infinity);
    if (pressure <= saturation) continue;
    const mass = 0.5 * gas.masses[substance.index] * (1 - saturation / pressure);
    const carried = mass * phaseEnthalpy(substance, substance.liquid, gas.temperature);
    gas.masses[substance.index] -= mass;
    gas.enthalpy -= carried;
    gas.condensed[substance.index] += mass;
    gas.condensedEnthalpy += carried;
    condensed = true;
  }
  if (condensed) measureGas(rules, gas);
}

function measureGas(rules: Rules, gas: GasVolume): void {
  let offset = 0;
  let capacity = 0;
  let mass = 0;
  let moles = 0;
  for (const substance of rules.substances) {
    const held = gas.masses[substance.index];
    if (!(held > 0)) continue;
    mass += held;
    moles += held / substance.def.thermo.molarMass!;
    offset += held * substance.base[substance.gas];
    capacity += held * substance.cp[substance.gas];
  }
  gas.mass = mass;
  gas.heatCapacity = capacity;
  if (!(capacity > 0)) {
    gas.enthalpy = 0;
    gas.temperature = NaN;
    gas.pressure = 0;
    return;
  }
  gas.temperature = (gas.enthalpy - offset) / capacity;
  gas.pressure = (moles * Physics.const.GAS_CONSTANT * gas.temperature) / gas.volume;
}

/** What a body in this gas sees of it. */
export function sampleGas(rules: Rules, gas: GasVolume, medium: Medium): void {
  medium.temperature = gas.temperature;
  medium.pressure = gas.pressure;
  medium.density = gas.mass / gas.volume;
  medium.heatCapacity = gas.mass > 0 ? gas.heatCapacity / gas.mass : 0;
  let moles = 0;
  for (const substance of rules.substances) {
    const held = gas.masses[substance.index];
    medium.vapor[substance.index] = held > 0 ? partialPressure(rules, gas, substance.index) : 0;
    if (held > 0) moles += held / substance.def.thermo.molarMass!;
  }
  const oxygen = rules.oxygen;
  medium.oxygen = moles > 0 ? gas.masses[oxygen.index] / oxygen.def.thermo.molarMass! / moles : 0;
  medium.supply = gas.masses;
}

/**
 * Settle a body's account with the gas it sits in: the gas receives the heat and the gases the
 * body gave off, and gives up what the body took.
 */
export function exchangeWithGas(body: Body, gas: GasVolume): void {
  const { effluent, exchange } = body;
  for (let i = 0; i < gas.masses.length; i++) {
    gas.masses[i] = Math.max(0, gas.masses[i] + effluent.gas[i] - exchange.intake[i]);
  }
  gas.enthalpy += effluent.gasEnthalpy + exchange.heat - exchange.intakeEnthalpy;
  effluent.gas.fill(0);
  effluent.gasEnthalpy = 0;
  exchange.intake.fill(0);
  exchange.intakeEnthalpy = 0;
  exchange.heat = 0;
}

/** Hand the liquid that condensed out of the gas to a body (the basin it rains into). */
export function drainCondensate(gas: GasVolume, to: Body): void {
  let mass = 0;
  for (let i = 0; i < gas.condensed.length; i++) {
    to.masses[i] += gas.condensed[i];
    mass += gas.condensed[i];
  }
  if (mass === 0) return;
  to.enthalpy += gas.condensedEnthalpy;
  to.ledger.inflow += gas.condensedEnthalpy;
  to.ledger.massIn += mass;
  gas.condensed.fill(0);
  gas.condensedEnthalpy = 0;
}

/**
 * Heat through the walls that hold the gas: `conductance` W/K to walls at `temperature`, over
 * `dt` seconds. Exact for the relaxation it is, so a thin gas does not overshoot.
 */
export function exchangeWithWalls(
  gas: GasVolume,
  temperature: number,
  conductance: number,
  dt: number,
): number {
  if (!(gas.heatCapacity > 0)) return 0;
  const heat =
    gas.heatCapacity *
    (temperature - gas.temperature) *
    -Math.expm1((-conductance * dt) / gas.heatCapacity);
  gas.enthalpy += heat;
  return heat;
}
