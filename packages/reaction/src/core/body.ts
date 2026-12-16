import { noFlame, noPilot, type Flame, type Pilot } from './flame';
import { noPlume, type Plume } from './plume';
import type { Rules } from './rules';
import { phaseEnthalpy, stableEnthalpy } from './substance';

const PHASE_SLOTS = 3;

/** J that entered the body (negative: left it) and kg that crossed its boundary, since creation. */
export interface Ledger {
  source: number;
  convection: number;
  radiation: number;
  // Through contacts with other bodies
  conduction: number;
  // From other bodies' flames
  flame: number;
  // Current through the body, and arcs that end on it
  electric: number;
  // Evaporation and condensation
  phaseExchange: number;
  reaction: number;
  // Enthalpy of the mass that came in / went out
  inflow: number;
  outflow: number;
  // J the body's reactions gave to the surroundings instead of to the body
  released: number;
  massIn: number;
  massOut: number;
}

/**
 * What left the body and has not been handed to another carrier yet: kg by substance index and
 * the enthalpy that went with it. Whoever routes it (to a puddle, to the air) takes it from here.
 */
export interface Effluent {
  liquid: Float64Array;
  liquidEnthalpy: number;
  gas: Float64Array;
  gasEnthalpy: number;
  // Solid remains that fell apart: dust nobody collects
  solid: Float64Array;
}

/**
 * What the body and the medium passed each other besides the effluent, not yet settled with a
 * medium that keeps books of its own: J of heat the medium received, kg it gave (vapour that
 * condensed on the body, oxygen its reactions drew) and the enthalpy that came with them.
 */
export interface MediumExchange {
  heat: number;
  intake: Float64Array;
  intakeEnthalpy: number;
}

/** Rates over the last step: W into the body, kg/s. */
export interface Flows {
  source: number;
  convection: number;
  radiation: number;
  conduction: number;
  flame: number;
  electric: number;
  phaseExchange: number;
  reaction: number;
  released: number;
  evaporation: number;
  runoff: number;
  vent: number;
  // By reaction index: kg/s of reactant, and the W the reaction releases in all
  reactionRate: Float64Array;
  reactionPower: Float64Array;
  // By substance index: kg/s of gas the body gives off
  emission: Float64Array;
}

/** Where a body stands within the jump of a transition. */
export interface Plateau {
  // J it takes up, and gives off, before its temperature moves
  up: number;
  down: number;
  // J/K past either end
  above: number;
  below: number;
}

/**
 * One carrier of conserved quantities, lumped: a mass of each substance and one enthalpy, in
 * thermal equilibrium with itself. Everything below `enthalpy` is derived from the two by
 * `settle` and is never written by anything else.
 */
export interface Body {
  // kg by substance index
  masses: Float64Array;
  // J
  enthalpy: number;
  // Surface area over volume^(2/3): 6 for a cube, larger for a sheet
  shape: number;
  // m: set for a layer lying on a surface, whose area is its volume over this thickness
  thickness: number | undefined;
  // A basin keeps the liquid it holds, whatever the amount
  basin: boolean;

  // K; NaN while the body holds nothing: no matter, no temperature
  temperature: number;
  // kg by substance index * 3 + position in the substance's phases
  phaseMass: Float64Array;
  // J/K; infinite while a substance is part-way through a transition
  heatCapacity: number;
  // Set while a transition holds the temperature (`heatCapacity` is infinite)
  plateau: Plateau;
  mass: number;
  // m³ of the condensed phases, m²
  volume: number;
  area: number;
  // m²: the surface of the whole it makes where it is loose pieces lying apart, a heap, whose
  // `area` is all its pieces'; unset for one solid
  outside: number | undefined;
  // m³ of liquid the body holds, and can hold
  liquidVolume: number;
  liquidCapacity: number;
  saturation: number;
  // W/(m·K), volume-weighted over the condensed phases
  conductivity: number;
  emissivity: number;
  // 1/s
  wettingRate: number;

  // Bit mask over the rules' states
  states: number;
  // C the body carries and V it stands at, as the electric network left them
  charge: number;
  potential: number;
  flows: Flows;
  ledger: Ledger;
  flame: Flame;
  // Share of the body that is alight, 0..1. Fire takes hold of a part and spreads over the
  // rest; the alight part burns as a front (see `ReactionDef.front`)
  lit: number;
  // J the part a pilot reaches has been given beyond its share of what the whole body got:
  // how much hotter than the body's one temperature that part is
  kindling: number;
  pilot: Pilot;
  plume: Plume;
  effluent: Effluent;
  exchange: MediumExchange;
}

export interface BodyProps {
  parts: { substance: string; mass: number }[];
  // K
  temperature: number;
  // One of the two: the shape factor, or the surface area (m²) the parts have to start with
  shape?: number;
  area?: number;
  thickness?: number;
  basin?: boolean;
}

export function createBody(rules: Rules, props: BodyProps): Body {
  const count = rules.substances.length;
  const reactions = rules.reactions.length;
  const body: Body = {
    masses: new Float64Array(count),
    enthalpy: 0,
    shape: props.shape ?? 6,
    thickness: props.thickness,
    basin: props.basin ?? false,
    temperature: props.temperature,
    phaseMass: new Float64Array(count * PHASE_SLOTS),
    heatCapacity: 0,
    plateau: { up: 0, down: 0, above: 0, below: 0 },
    mass: 0,
    volume: 0,
    area: 0,
    outside: undefined,
    liquidVolume: 0,
    liquidCapacity: 0,
    saturation: 0,
    conductivity: 0,
    emissivity: 0,
    wettingRate: 0,
    states: 0,
    charge: 0,
    potential: 0,
    flows: {
      source: 0,
      convection: 0,
      conduction: 0,
      flame: 0,
      electric: 0,
      radiation: 0,
      phaseExchange: 0,
      reaction: 0,
      released: 0,
      evaporation: 0,
      runoff: 0,
      vent: 0,
      reactionRate: new Float64Array(reactions),
      reactionPower: new Float64Array(reactions),
      emission: new Float64Array(count),
    },
    ledger: {
      source: 0,
      convection: 0,
      conduction: 0,
      flame: 0,
      electric: 0,
      radiation: 0,
      phaseExchange: 0,
      reaction: 0,
      inflow: 0,
      outflow: 0,
      released: 0,
      massIn: 0,
      massOut: 0,
    },
    effluent: {
      liquid: new Float64Array(count),
      liquidEnthalpy: 0,
      gas: new Float64Array(count),
      gasEnthalpy: 0,
      solid: new Float64Array(count),
    },
    flame: noFlame(),
    lit: 0,
    kindling: 0,
    pilot: noPilot(),
    plume: noPlume(),
    exchange: { heat: 0, intake: new Float64Array(count), intakeEnthalpy: 0 },
  };
  for (const part of props.parts) {
    const substance = rules.substance(part.substance);
    body.masses[substance.index] += part.mass;
    body.enthalpy += part.mass * stableEnthalpy(substance, props.temperature);
  }
  equilibrate(rules, body);
  measure(rules, body);
  if (props.area !== undefined && body.volume > 0) {
    body.shape = props.area / Math.cbrt(body.volume) ** 2;
    measure(rules, body);
  }
  return body;
}

export function phaseMassOf(
  body: Pick<Body, 'phaseMass'>,
  substance: number,
  phase: number,
): number {
  return phase < 0 ? 0 : body.phaseMass[substance * PHASE_SLOTS + phase];
}

/** J/kg of a substance as it is in the body right now (a mix of two phases mid-transition). */
export function heldEnthalpy(rules: Rules, body: Body, substance: number): number {
  const compiled = rules.substances[substance];
  // Over the phase split of the last settle, not `masses`: mass added since then has no phase
  // yet, and counting it would thin out the enthalpy of what was there
  let mass = 0;
  let sum = 0;
  for (let phase = 0; phase < compiled.phases.length; phase++) {
    const held = phaseMassOf(body, substance, phase);
    mass += held;
    sum += held * phaseEnthalpy(compiled, phase, body.temperature);
  }
  return mass > 0 ? sum / mass : stableEnthalpy(compiled, body.temperature);
}

/**
 * Temperature and the phase split from masses and enthalpy. H(T) of the whole body is
 * piecewise linear and rising, with a jump of mass·latent heat at every transition of a
 * substance it holds; walking the transitions from the cold end finds the piece the enthalpy
 * falls on. Inside a jump the temperature is the transition's and the position in the jump is
 * the share of that substance already in the higher phase.
 */
export function equilibrate(rules: Rules, body: Body): void {
  const { masses, phaseMass } = body;
  const { substances } = rules;
  phaseMass.fill(0);

  let offset = 0;
  let capacity = 0;
  let total = 0;
  for (const substance of substances) {
    const mass = masses[substance.index];
    if (!(mass > 0)) continue;
    total += mass;
    offset += mass * substance.base[0];
    capacity += mass * substance.cp[0];
    phaseMass[substance.index * PHASE_SLOTS] = mass;
  }
  body.mass = total;
  if (!(capacity > 0)) {
    // What rounding left behind when the last of the mass went
    body.ledger.outflow -= body.enthalpy;
    body.enthalpy = 0;
    body.temperature = NaN;
    body.heatCapacity = 0;
    return;
  }

  for (const transition of rules.transitions) {
    const mass = masses[transition.substance];
    if (!(mass > 0)) continue;
    const before = offset + capacity * transition.temperature;
    if (body.enthalpy <= before) break;

    const substance = substances[transition.substance];
    const slot = transition.substance * PHASE_SLOTS;
    let phase = 0;
    while (phaseMass[slot + phase] === 0) phase++;
    const jump = mass * transition.latentHeat;
    if (body.enthalpy < before + jump) {
      const share = (body.enthalpy - before) / jump;
      phaseMass[slot + phase] = mass * (1 - share);
      phaseMass[slot + phase + 1] = mass * share;
      body.temperature = transition.temperature;
      body.heatCapacity = Infinity;
      const { plateau } = body;
      plateau.down = body.enthalpy - before;
      plateau.up = jump - plateau.down;
      plateau.below = capacity;
      plateau.above = capacity + mass * (substance.cp[phase + 1] - substance.cp[phase]);
      return;
    }
    phaseMass[slot + phase] = 0;
    phaseMass[slot + phase + 1] = mass;
    offset += mass * (substance.base[phase + 1] - substance.base[phase]);
    capacity += mass * (substance.cp[phase + 1] - substance.cp[phase]);
  }
  body.temperature = (body.enthalpy - offset) / capacity;
  body.heatCapacity = capacity;
}

/** J that bring the body from where it is to `temperature`; negative to cool it there. */
export function heatTo(body: Body, temperature: number): number {
  const difference = temperature - body.temperature;
  if (Number.isFinite(body.heatCapacity)) return body.heatCapacity * difference;
  const { plateau } = body;
  if (difference > 0) return plateau.up + plateau.above * difference;
  return difference < 0 ? plateau.below * difference - plateau.down : 0;
}

/**
 * J that cross a body's surface in `dt` seconds, starting at `power` W, where what it exchanges
 * with pulls on its temperature with `pull` W/K: the body closes on it and does not go past it,
 * however little of it there is. A transition holds the temperature, and the power, for as long
 * as its heat lasts.
 */
export function heatCrossing(body: Body, power: number, pull: number, dt: number): number {
  let { heatCapacity } = body;
  let held = 0;
  if (!Number.isFinite(heatCapacity)) {
    const { plateau } = body;
    held = (power > 0 ? plateau.up : plateau.down) / Math.abs(power);
    if (!(held < dt)) return power * dt;
    heatCapacity = power > 0 ? plateau.above : plateau.below;
  }
  const times = (pull * (dt - held)) / heatCapacity;
  const share = times > 1e-9 ? -Math.expm1(-times) / times : 1;
  return power * (held + share * (dt - held));
}

/** Size, surface and liquid holding from the phase split. */
export function measure(rules: Rules, body: Body): void {
  const { content } = rules;
  let volume = 0;
  let liquidVolume = 0;
  let condensed = 0;
  let emissivity = 0;
  let conduction = 0;
  let soak = 0;
  let soakRate = 0;
  for (const substance of rules.substances) {
    if (!(body.masses[substance.index] > 0)) continue;
    const { density } = substance.def.mechanics;
    const { surface } = substance.def;
    for (let phase = 0; phase < substance.phases.length; phase++) {
      const name = substance.phases[phase];
      const mass = phaseMassOf(body, substance.index, phase);
      if (name === 'gas' || mass === 0) continue;
      const phaseVolume = mass / density[name]!;
      volume += phaseVolume;
      conduction += phaseVolume * (substance.def.transport.conductivity[name] ?? 0);
      condensed += mass;
      emissivity += mass * surface.emissivity;
      if (name === 'liquid') {
        liquidVolume += phaseVolume;
      } else if (surface.absorbency) {
        const capacity = mass * surface.absorbency;
        soak += capacity;
        soakRate += capacity * (surface.wettingRate ?? content.filmWettingRate);
      }
    }
  }
  body.volume = volume;
  body.area =
    body.thickness !== undefined ? volume / body.thickness : body.shape * Math.cbrt(volume) ** 2;
  const film = body.area * content.filmThickness;
  body.liquidVolume = liquidVolume;
  body.liquidCapacity = film + soak;
  body.saturation = body.liquidCapacity > 0 ? liquidVolume / body.liquidCapacity : 0;
  body.emissivity = condensed > 0 ? emissivity / condensed : 0;
  body.conductivity = volume > 0 ? conduction / volume : 0;
  body.wettingRate =
    body.liquidCapacity > 0 ? (film * content.filmWettingRate + soakRate) / body.liquidCapacity : 0;
}

/**
 * Liquid over what the body can hold leaves it at the body's temperature, which keeps the
 * equilibrium where it was. Returns the kg that left.
 */
export function shedLiquid(rules: Rules, body: Body): number {
  const excess = body.liquidVolume - body.liquidCapacity;
  if (body.basin || !(excess > 0)) return 0;
  const share = excess / body.liquidVolume;
  let shed = 0;
  for (const substance of rules.substances) {
    const liquid = phaseMassOf(body, substance.index, substance.liquid);
    if (liquid === 0) continue;
    const mass = liquid * share;
    const enthalpy = mass * phaseEnthalpy(substance, substance.liquid, body.temperature);
    body.masses[substance.index] -= mass;
    body.phaseMass[substance.index * PHASE_SLOTS + substance.liquid] -= mass;
    body.enthalpy -= enthalpy;
    body.ledger.outflow -= enthalpy;
    body.effluent.liquid[substance.index] += mass;
    body.effluent.liquidEnthalpy += enthalpy;
    shed += mass;
  }
  body.mass -= shed;
  body.ledger.massOut += shed;
  measure(rules, body);
  return shed;
}

/**
 * Hand `share` of the liquid `from` has shed to `to`, with the enthalpy it carries. Returns
 * the kg handed over; what `to` cannot hold of it, it sheds in its own next step.
 */
export function drainLiquid(from: Body, to: Body, share = 1): number {
  const { effluent } = from;
  let mass = 0;
  for (let i = 0; i < effluent.liquid.length; i++) {
    const part = effluent.liquid[i] * share;
    to.masses[i] += part;
    effluent.liquid[i] -= part;
    mass += part;
  }
  if (mass === 0) return 0;
  const enthalpy = effluent.liquidEnthalpy * share;
  to.enthalpy += enthalpy;
  to.ledger.inflow += enthalpy;
  to.ledger.massIn += mass;
  effluent.liquidEnthalpy -= enthalpy;
  return mass;
}

/**
 * A body down to a trace stops being one: what is left goes off as gas where the substance has
 * a gas phase and falls as residue where it has not, and the body is empty.
 */
export function disperse(rules: Rules, body: Body): void {
  // A basin is a place, not an amount: its first drop is no reason to empty it
  if (body.basin) return;
  let held = 0;
  for (const mass of body.masses) held += mass;
  if (held > 0 && held < rules.content.traceMass) scatter(rules, body);
}

/**
 * The body falls apart: its gases go off as gas, its liquids run off, its solids are dust, and
 * it holds nothing. The heat goes with the gas if there is any, else with the liquid; dust takes its own away.
 */
export function scatter(rules: Rules, body: Body): void {
  let held = 0;
  for (const mass of body.masses) held += mass;
  if (!(held > 0)) return;
  const { effluent } = body;
  let gas = 0;
  let liquid = 0;
  for (const substance of rules.substances) {
    const mass = body.masses[substance.index];
    if (!(mass > 0)) continue;
    if (substance.gas >= 0) {
      effluent.gas[substance.index] += mass;
      gas += mass;
    } else if (substance.liquid >= 0 && phaseMassOf(body, substance.index, substance.liquid) > 0) {
      effluent.liquid[substance.index] += mass;
      liquid += mass;
    } else {
      effluent.solid[substance.index] += mass;
    }
    body.masses[substance.index] = 0;
  }
  if (gas > 0) effluent.gasEnthalpy += body.enthalpy;
  else if (liquid > 0) effluent.liquidEnthalpy += body.enthalpy;
  body.ledger.outflow -= body.enthalpy;
  body.ledger.massOut += held;
  body.enthalpy = 0;
  equilibrate(rules, body);
  measure(rules, body);
}
