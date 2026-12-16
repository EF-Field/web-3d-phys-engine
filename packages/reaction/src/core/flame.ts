import { Physics } from '@physics';
import type { Body } from './body';
import type { Medium } from './medium';
import type { Rules } from './rules';

/**
 * The flame over a body: the gas-phase burning of what the body gives off, as a thing with a
 * size and a temperature. All of it is derived from the rates of the body's last step; a body
 * that is not burning in the gas phase has a flame of zero power.
 */
export interface Flame {
  // W the gas-phase reactions release
  power: number;
  // m: the width of the fire's base
  diameter: number;
  // m above the base
  height: number;
  // K, mean over the flame; NaN when there is no flame
  temperature: number;
  // Of the flame as a radiator, 0..1
  emissivity: number;
  // W the flame gives off as radiation
  radiated: number;
}

export function noFlame(): Flame {
  return { power: 0, diameter: 0, height: 0, temperature: NaN, emissivity: 0, radiated: 0 };
}

/**
 * Something that may be hot enough to set alight what a body gives off, at part of its
 * surface: another body's flame, or a hotter body touching it, since the body's last step.
 */
export interface Pilot {
  // K; 0 when there is none
  temperature: number;
  // J it gave the body that stayed there: not a rate, since the step that spends it may be of another length than
  // the one it was given in
  heat: number;
  // Share of the body's surface it reaches
  share: number;
}

export function noPilot(): Pilot {
  return { temperature: 0, heat: 0, share: 0 };
}

/** How a body stands to another body's flame. */
export interface FlameExposure {
  // Share of the body's surface the flame's gases wash over
  immersed: number;
  // Share of the flame's radiation that falls on the body
  view: number;
}

/**
 * m² of surface the fire over a body stands on: the body's, a heap's outside, and of a heap
 * alight in part that part of it (its pieces lie apart, and the fire is where they burn).
 */
export function flameBase(body: Pick<Body, 'area' | 'outside' | 'lit'>): number {
  if (body.outside === undefined) return body.area;
  return body.outside * (body.lit > 0 ? body.lit : 1);
}

/**
 * How wide and how high a fire of `power` W stands over `base` m² of surface: the room its fuel takes to
 * find the air that burns it. The height is zero for burning too weak to stand above its own
 * base, which stays at the surface.
 */
export function flameReach(base: number, power: number): { diameter: number; height: number } {
  const diameter = Math.sqrt(base / Math.PI);
  const height = power > 0 ? 0.235 * (power / 1000) ** 0.4 - 1.02 * diameter : 0;
  return { diameter, height: Math.max(0, height) };
}

/**
 * Seconds the gas of a flame takes from its base to its tip, rising as buoyancy speeds it over
 * the base's width: how long what burns in it takes to burn. Zero for no flame.
 */
export function flameRiseTime(flame: Flame, medium: Pick<Medium, 'temperature'>): number {
  if (!(flame.height > 0)) return 0;
  const speed = Physics.Fluid.Plume.riseSpeed(
    flame.diameter,
    flame.temperature,
    medium.temperature,
  );
  return speed > 0 ? flame.height / speed : 0;
}

/** How much of a black body's radiation a flame `diameter` m across gives off: its soot's. */
export function flameEmissivity(rules: Rules, diameter: number): number {
  return -Math.expm1(-rules.content.flame.absorption * diameter);
}

/** m² of a flame's outside: the side of its column and its top. */
export function flameSurface(flame: Pick<Flame, 'diameter' | 'height'>): number {
  return Math.PI * flame.diameter * flame.height + (Math.PI * flame.diameter ** 2) / 4;
}

/**
 * Size and temperature of the body's flame from its power.
 *
 * Height is Heskestad's correlation for a fire of base diameter D: L = 0.235 Q^(2/5) - 1.02 D
 * (Q in kW, lengths in m). The base is as wide as the body looks from the side: a convex body's
 * mean projected area is a quarter of its surface, a heap's of its outside.
 *
 * The temperature is where the flame's energy balances: what the burning releases into the gas
 * leaves as the warming of the fuel and the air drawn in to burn it (the stoichiometric air
 * times `excessAir`), and as radiation from the flame's surface. A small flame has more surface
 * for its power, so it is cooler: the temperature follows from the power.
 */
export function measureFlame(rules: Rules, body: Body, medium: Medium): void {
  const { flame, flows } = body;
  let power = 0;
  let available = 0;
  let fuel = 0;
  let oxygen = 0;
  for (const reaction of rules.reactions) {
    if (reaction.def.oxygenSupply !== 'entrained') continue;
    const rate = flows.reactionRate[reaction.index];
    power += flows.reactionPower[reaction.index];
    available += flows.reactionPower[reaction.index] * (1 - reaction.def.retained);
    fuel += rate;
    oxygen += rate * reaction.oxygen;
  }
  const settings = rules.content.flame;
  const { diameter, height } = flameReach(flameBase(body), power);
  if (!(height > 0) || !(medium.oxygen > 0)) {
    flame.power = 0;
    flame.diameter = 0;
    flame.height = 0;
    flame.temperature = NaN;
    flame.emissivity = 0;
    flame.radiated = 0;
    return;
  }

  // kg of oxygen per kg of the medium, from its mole fraction
  const mixMolarMass =
    (medium.density * Physics.const.GAS_CONSTANT * medium.temperature) / medium.pressure;
  const oxygenShare = (medium.oxygen * rules.oxygen.def.thermo.molarMass!) / mixMolarMass;
  const flow = fuel + (oxygen / oxygenShare) * settings.excessAir;
  const carry = flow * medium.heatCapacity;
  const surface = flameSurface({ diameter, height });
  const emissivity = flameEmissivity(rules, diameter);
  const emission = emissivity * Physics.const.STEFAN_BOLTZMANN * surface;
  const ambient = medium.temperature;
  const cold = medium.surroundings ** 4;
  // The balance rises monotonically with temperature: bisect between the air and the
  // temperature the flame would have if it lost nothing by radiation
  let low = ambient;
  let high = ambient + available / carry;
  for (let i = 0; i < 40; i++) {
    const middle = 0.5 * (low + high);
    const leaving = carry * (middle - ambient) + emission * (middle ** 4 - cold);
    if (leaving > available) high = middle;
    else low = middle;
  }
  const temperature = 0.5 * (low + high);
  flame.power = power;
  flame.diameter = diameter;
  flame.height = height;
  flame.temperature = temperature;
  flame.emissivity = emissivity;
  flame.radiated = Math.max(0, emission * (temperature ** 4 - cold));
}
