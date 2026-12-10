import {
  disperse,
  equilibrate,
  heldEnthalpy,
  measure,
  phaseMassOf,
  scatter,
  shedLiquid,
  type Body,
} from './body';
import { GAS_CONSTANT, STANDARD_PRESSURE, STEFAN_BOLTZMANN } from './constants';
import { measureFlame } from './flame';
import {
  gasDensity,
  heatTransferCoefficient,
  massTransferCoefficient,
  oxygenDensity,
  type Medium,
} from './medium';
import type { Rules } from './rules';
import { nextState } from './state';
import { phaseEnthalpy, stableEnthalpy, type Substance } from './substance';

/** What crosses the system's boundary into one body: the open system's sources and sinks. */
export type Source =
  // Contact with matter held at a temperature (K), through `conductance` W per m² of the
  // body's surface per K: a flame or a hot plate when hotter than the body, a sink when colder.
  // Heat has to land on matter, so what a body takes scales with the surface it has left.
  | { kind: 'bath'; temperature: number; conductance: number }
  // kg/s of a substance at a temperature, offered to the body's surface
  | { kind: 'pour'; substance: string; rate: number; temperature: number };

// K a sub-step may move the temperature, and how many sub-steps a step may take
const MAX_TEMPERATURE_STEP = 5;
const MAX_SUBSTEPS = 256;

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

/** kg/s leaving the body's liquid of one substance as vapour; negative when vapour condenses. */
function evaporationRate(body: Body, medium: Medium, substance: Substance): number {
  const molarMass = substance.def.thermo.molarMass!;
  const surface = gasDensity(
    vaporPressure(substance, body.temperature, medium.pressure),
    molarMass,
    body.temperature,
  );
  const ambient = gasDensity(medium.vapor[substance.index], molarMass, medium.temperature);
  // Evaporation needs liquid on the surface; condensation needs only the surface
  const wetted = surface > ambient ? Math.min(1, body.saturation) : 1;
  return massTransferCoefficient(medium) * body.area * wetted * (surface - ambient);
}

function settledMass(body: Body, substance: number): number {
  let mass = 0;
  for (let phase = 0; phase < 3; phase++) mass += phaseMassOf(body, substance, phase);
  return Math.min(mass, body.masses[substance]);
}

function rateConstant(kinetics: { A: number; Ea: number }, temperature: number): number {
  return kinetics.A * Math.exp(-kinetics.Ea / (GAS_CONSTANT * temperature));
}

/** Bring the derived quantities up to date and let go of the liquid the body cannot hold. */
export function settle(rules: Rules, body: Body): number {
  equilibrate(rules, body);
  measure(rules, body);
  const shed = shedLiquid(rules, body);
  disperse(rules, body);
  return shed;
}

/**
 * Advance one body by `dt` seconds in a medium. A sub-step reads every rate off the settled
 * state at its start and commits them together; its length keeps the temperature change
 * small, and reactions deplete their reactant exponentially, so no rate can overdraw what it
 * consumes.
 */
export function stepBody(
  rules: Rules,
  body: Body,
  medium: Medium,
  sources: readonly Source[],
  dt: number,
): void {
  const { flows, ledger } = body;
  const start = { ...ledger };
  let runoff = 0;
  let vented = 0;
  let evaporated = 0;
  flows.conduction = 0;
  flows.flame = 0;
  flows.reactionRate.fill(0);
  flows.reactionPower.fill(0);

  let remaining = dt;
  for (let i = 0; i < MAX_SUBSTEPS && remaining > 0; i++) {
    runoff += settle(rules, body);
    if (!(body.mass > 0)) break;
    const T = body.temperature;
    // The share of the surface a body's own flame washes over is in the flame, not in the air
    const inFlame = body.flame.power > 0 ? rules.content.flame.feedback : 0;
    const exchange = heatTransferCoefficient(medium) * body.area * (1 - inFlame);
    const convection = exchange * (medium.temperature - T);
    const radiation =
      body.emissivity * STEFAN_BOLTZMANN * body.area * (medium.surroundings ** 4 - T ** 4);
    let heat = 0;
    // W/K the body's temperature relaxes through, for the sub-step length
    let coupling = exchange + 4 * body.emissivity * STEFAN_BOLTZMANN * body.area * T ** 3;
    for (const source of sources) {
      if (source.kind !== 'bath') continue;
      heat += source.conductance * body.area * (source.temperature - T);
      coupling += source.conductance * body.area;
    }
    // The body's own flame heats the share of its surface it washes over, as a hot grey gas
    // against a wall. This is the feedback that keeps a fire going, and it is a flux through a
    // surface: a flame cannot hand its fuel more than that, however much the burning releases
    let feedback = 0;
    const { flame } = body;
    if (flame.power > 0) {
      const settings = rules.content.flame;
      const washed = inFlame * body.area;
      feedback =
        washed *
        (settings.convection * (flame.temperature - T) +
          flame.emissivity *
            body.emissivity *
            STEFAN_BOLTZMANN *
            (flame.temperature ** 4 - T ** 4));
      feedback = Math.min(Math.max(feedback, 0), flame.power);
      coupling += washed * settings.convection;
    }

    // Sub-step length from the power the state implies now
    let power = convection + radiation + heat + feedback;
    for (const reaction of rules.reactions) {
      if (!reactionAllowed(reaction, body, medium)) continue;
      power +=
        rateConstant(reaction.def.kinetics, T) *
        body.masses[reaction.reactant] *
        reaction.def.heat *
        reaction.def.retained;
    }
    for (const substance of rules.substances) {
      if (substance.gas < 0 || substance.liquid < 0) continue;
      const rate = evaporationRate(body, medium, substance);
      power -= rate * substance.transitions[substance.liquid].latentHeat;
    }
    let h = remaining;
    if (Number.isFinite(body.heatCapacity)) {
      if (power !== 0)
        h = Math.min(h, (MAX_TEMPERATURE_STEP * body.heatCapacity) / Math.abs(power));
      // An explicit step of a relaxation overshoots past half its time constant
      if (coupling > 0) h = Math.min(h, (0.5 * body.heatCapacity) / coupling);
    }
    h = Math.min(remaining, Math.max(h, dt / MAX_SUBSTEPS));

    let dH = (convection + radiation + heat + feedback) * h;
    body.exchange.heat -= (convection + feedback) * h;
    ledger.flame += feedback * h;
    ledger.convection += convection * h;
    ledger.radiation += radiation * h;
    ledger.source += heat * h;

    // Evaporation and condensation
    for (const substance of rules.substances) {
      if (substance.gas < 0 || substance.liquid < 0) continue;
      const rate = evaporationRate(body, medium, substance);
      if (rate > 0) {
        const mass = Math.min(rate * h, phaseMassOf(body, substance.index, substance.liquid));
        const carried = mass * phaseEnthalpy(substance, substance.gas, T);
        body.masses[substance.index] -= mass;
        dH -= carried;
        ledger.phaseExchange -= carried;
        ledger.massOut += mass;
        body.effluent.gas[substance.index] += mass;
        body.effluent.gasEnthalpy += carried;
        evaporated += mass;
      } else if (rate < 0) {
        const available = medium.supply
          ? medium.supply[substance.index] - body.exchange.intake[substance.index]
          : Infinity;
        const mass = Math.min(-rate * h, Math.max(0, available));
        const carried = mass * phaseEnthalpy(substance, substance.gas, medium.temperature);
        body.masses[substance.index] += mass;
        dH += carried;
        ledger.phaseExchange += carried;
        ledger.massIn += mass;
        body.exchange.intake[substance.index] += mass;
        body.exchange.intakeEnthalpy += carried;
        evaporated -= mass;
      }
    }

    // Liquid offered to the surface: the body takes what its free capacity wets in this time
    let room =
      Math.max(0, body.liquidCapacity - body.liquidVolume) * -Math.expm1(-body.wettingRate * h);
    for (const source of sources) {
      if (source.kind !== 'pour' || room <= 0) continue;
      const substance = rules.substance(source.substance);
      const density = substance.def.mechanics.density.liquid;
      if (density === undefined) throw new Error(`pour: ${substance.id} has no liquid phase`);
      const volume = Math.min(room, (source.rate * h) / density);
      const mass = volume * density;
      const carried = mass * stableEnthalpy(substance, source.temperature);
      room -= volume;
      body.masses[substance.index] += mass;
      dH += carried;
      ledger.inflow += carried;
      ledger.massIn += mass;
    }

    // Reactions, each at the carrier's temperature
    const oxygen = rules.oxygen;
    const oxygenSupply =
      massTransferCoefficient(medium) *
      body.area *
      oxygenDensity(medium, oxygen.def.thermo.molarMass!) *
      h;
    for (const reaction of rules.reactions) {
      if (!reactionAllowed(reaction, body, medium)) continue;
      const { def } = reaction;
      // What was there when the sub-step began: a reaction does not feed on what another
      // made within the same sub-step, which has no temperature or phase of its own yet
      const held = settledMass(body, reaction.reactant);
      let mass = held * -Math.expm1(-rateConstant(def.kinetics, T) * h);
      if (reaction.oxygen > 0) {
        if (def.oxygenSupply !== 'entrained') mass = Math.min(mass, oxygenSupply / reaction.oxygen);
        if (medium.supply) {
          const left = medium.supply[oxygen.index] - body.exchange.intake[oxygen.index];
          mass = Math.min(mass, Math.max(0, left) / reaction.oxygen);
        }
      }
      if (!(mass > 0)) continue;
      let converted = -mass * heldEnthalpy(rules, body, reaction.reactant);
      body.masses[reaction.reactant] -= mass;
      for (const product of reaction.products) {
        const produced = mass * product.yield;
        body.masses[product.substance] += produced;
        converted += produced * stableEnthalpy(rules.substances[product.substance], T);
      }
      const released = mass * def.heat;
      const kept = released * def.retained;
      dH += converted + kept;
      ledger.reaction += converted + kept;
      ledger.released += released - kept;
      ledger.massIn += mass * reaction.oxygen;
      ledger.massOut += mass * reaction.exhaust;
      // The oxygen comes from the medium at the medium's temperature and reacts at the body's:
      // warming it is paid out of the heat the reaction gives the medium
      const drawn = mass * reaction.oxygen;
      const cold = phaseEnthalpy(oxygen, oxygen.gas, medium.temperature);
      body.exchange.intake[oxygen.index] += drawn;
      body.exchange.intakeEnthalpy += drawn * cold;
      body.exchange.heat += released - kept - drawn * (phaseEnthalpy(oxygen, oxygen.gas, T) - cold);
      if (reaction.exhaustSubstance >= 0) {
        const exhaust = rules.substances[reaction.exhaustSubstance];
        body.effluent.gas[exhaust.index] += mass * reaction.exhaust;
        body.effluent.gasEnthalpy +=
          mass * reaction.exhaust * phaseEnthalpy(exhaust, exhaust.gas, T);
      }
      flows.reactionRate[reaction.index] += mass;
      flows.reactionPower[reaction.index] += released;
    }

    // Gas the body holds drifts off into the medium
    const leaving = -Math.expm1(-h / rules.content.ventTime);
    for (const substance of rules.substances) {
      const gas = phaseMassOf(body, substance.index, substance.gas);
      if (gas === 0) continue;
      const mass = Math.min(gas * leaving, body.masses[substance.index]);
      const carried = mass * phaseEnthalpy(substance, substance.gas, T);
      body.masses[substance.index] -= mass;
      dH -= carried;
      ledger.outflow -= carried;
      ledger.massOut += mass;
      body.effluent.gas[substance.index] += mass;
      body.effluent.gasEnthalpy += carried;
      vented += mass;
    }

    body.enthalpy += dH;
    remaining -= h;
  }
  runoff += settle(rules, body);

  const elapsed = dt - remaining;
  const per = elapsed > 0 ? 1 / elapsed : 0;
  flows.source = (ledger.source - start.source) * per;
  flows.convection = (ledger.convection - start.convection) * per;
  flows.radiation = (ledger.radiation - start.radiation) * per;
  flows.phaseExchange = (ledger.phaseExchange - start.phaseExchange) * per;
  flows.reaction = (ledger.reaction - start.reaction) * per;
  flows.released = (ledger.released - start.released) * per;
  flows.evaporation = evaporated * per;
  flows.runoff = runoff * per;
  flows.vent = vented * per;
  for (let i = 0; i < flows.reactionRate.length; i++) {
    flows.reactionRate[i] *= per;
    flows.reactionPower[i] *= per;
  }
  measureFlame(rules, body, medium);
  deriveStates(rules, body);
  if (
    rules.scatterAll !== 0 &&
    !body.basin &&
    (body.states & rules.scatterAll) === rules.scatterAll &&
    (body.states & rules.scatterNone) === 0
  ) {
    scatter(rules, body);
    body.states = 0;
  }
}

function reactionAllowed(
  reaction: Rules['reactions'][number],
  body: Body,
  medium: Medium,
): boolean {
  if ((body.states & reaction.all) !== reaction.all || (body.states & reaction.none) !== 0) {
    return false;
  }
  return reaction.oxygen === 0 || medium.oxygen > 0;
}

/** Read every state's observable off the settled body and move the state mask. */
export function deriveStates(rules: Rules, body: Body): void {
  let states = body.states;
  for (const state of rules.states) {
    const value = observe(rules, body, state.observable);
    if (nextState((states & state.bit) !== 0, value, state.def)) states |= state.bit;
    else states &= ~state.bit;
  }
  body.states = states;
}

function observe(
  rules: Rules,
  body: Body,
  observable: Rules['states'][number]['observable'],
): number {
  switch (observable.kind) {
    case 'temperature':
      return body.temperature;
    case 'saturation':
      return body.saturation;
    case 'massFraction': {
      if (!(body.mass > 0)) return 0;
      let mass = 0;
      for (let i = 0; i < observable.substances.length; i++) {
        const substance = observable.substances[i];
        const phase = observable.phases[i];
        mass += phase < 0 ? body.masses[substance] : phaseMassOf(body, substance, phase);
      }
      return mass / body.mass;
    }
    case 'reactionPower':
      return body.mass > 0 ? body.flows.reactionPower[observable.reaction] / body.mass : 0;
  }
}
