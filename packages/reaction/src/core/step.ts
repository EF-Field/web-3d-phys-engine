import { Physics } from '@physics';
import {
  disperse,
  equilibrate,
  heatCrossing,
  heatTo,
  heldEnthalpy,
  measure,
  phaseMassOf,
  scatter,
  shedLiquid,
  type Body,
} from './body';
import { flameRiseTime, measureFlame } from './flame';
import { measurePlume } from './plume';
import { vaporPressure } from './vapor';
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
// s the alight share of a body is advanced over at most
const LIT_STEP = 0.05;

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

/**
 * A poured stream as a heat exchanger along the body's surface: the share of it that comes to
 * the body's temperature before it leaves, 1 − exp(−hA / (ṁ·cp)), and the W/K that share
 * couples the body to the stream's temperature with.
 */
function streamExchange(
  rules: Rules,
  body: Body,
  source: Extract<Source, { kind: 'pour' }>,
): { effectiveness: number; conductance: number } {
  const substance = rules.substance(source.substance);
  const capacity = source.rate * substance.cp[substance.liquid];
  if (!(capacity > 0)) return { effectiveness: 0, conductance: 0 };
  const effectiveness = -Math.expm1((-rules.content.streamFilm * body.area) / capacity);
  return { effectiveness, conductance: effectiveness * capacity };
}

function settledMass(body: Body, substance: number): number {
  let mass = 0;
  for (let phase = 0; phase < 3; phase++) mass += phaseMassOf(body, substance, phase);
  return Math.min(mass, body.masses[substance]);
}

function rateConstant(kinetics: { A: number; Ea: number }, temperature: number): number {
  return kinetics.A * Math.exp(-kinetics.Ea / (Physics.const.GAS_CONSTANT * temperature));
}

/** W/K between a body's surface and the medium flowing past it, outside its own flame. */
export function airCoupling(rules: Rules, body: Body, medium: Medium): number {
  const inFlame = body.flame.power > 0 ? rules.content.flame.feedback : 0;
  return heatTransferCoefficient(medium) * body.area * (1 - inFlame);
}

/**
 * Book `heat` J the medium's step found for a body tied to it, the medium now at `temperature`
 * K. A body takes no more than brings it to the medium's temperature: what is beyond that
 * goes back to the medium with the body's account. Returns the J the body kept.
 */
export function takeConvected(rules: Rules, body: Body, heat: number, temperature: number): number {
  if (!(body.mass > 0) || heat === 0) return 0;
  const most = heatTo(body, temperature);
  const kept = heat > 0 ? Math.min(heat, Math.max(most, 0)) : Math.max(heat, Math.min(most, 0));
  body.exchange.heat += heat - kept;
  body.enthalpy += kept;
  body.ledger.convection += kept;
  settle(rules, body);
  return kept;
}

/**
 * W/K the body's temperature relaxes through at its surface: to the medium by convection and
 * radiation, to what is held against it or poured over it, to its own flame where that washes
 * over it.
 */
export function surfaceCoupling(
  rules: Rules,
  body: Body,
  medium: Medium,
  sources: readonly Source[],
): number {
  const inFlame = body.flame.power > 0 ? rules.content.flame.feedback : 0;
  let coupling =
    heatTransferCoefficient(medium) * body.area * (1 - inFlame) +
    4 *
      body.emissivity *
      Physics.const.STEFAN_BOLTZMANN *
      body.area *
      medium.open *
      body.temperature ** 3 +
    inFlame * body.area * rules.content.flame.convection;
  for (const source of sources) {
    coupling +=
      source.kind === 'bath'
        ? source.conductance * body.area
        : streamExchange(rules, body, source).conductance;
  }
  return coupling;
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
 * Burns in a body what the air served of what it asked for (`granted`). It was asked of the body
 * as it stood: where the body's layers are cut anew, this comes first, or the heat that stays in
 * a thick layer's burning would all go into what is left of a thin one.
 */
export function burnGranted(rules: Rules, body: Body, burning: Burning): void {
  if (burning.granted.length === 0) return;
  for (const burn of burning.granted) {
    const reaction = rules.reactions[burn.reaction];
    burning.reserved[reaction.reactant] -= burn.mass;
    const mass = Math.min(burn.mass, body.masses[reaction.reactant]);
    if (!(mass > 0)) continue;
    body.enthalpy += react(rules, body, reaction, mass, body.temperature, 0);
    burning.rising[reaction.index] += mass;
  }
  burning.granted.length = 0;
  for (let s = 0; s < burning.reserved.length; s++) {
    if (!(burning.reserved[s] > 1e-15)) burning.reserved[s] = 0;
  }
  settle(rules, body);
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
  burning?: Burning,
): void {
  const { flows, ledger } = body;
  const start = { ...ledger };
  let runoff = 0;
  let vented = 0;
  let evaporated = 0;
  flows.conduction = 0;
  flows.flame = 0;
  flows.electric = 0;
  flows.reactionRate.fill(0);
  flows.reactionPower.fill(0);
  flows.emission.fill(0);
  if (burning) {
    // What the air served of what was asked has left the body as gas; the air has its share
    // of it already. It burns as it rises through the flame, and an answer may cover several
    // steps come at once: what is granted shows as the body's burning over the longer of the
    // two, not within the step its answer came in. A flame is the gas in it, so its power
    // and what it can give its fuel do not stop for a step the air served nothing in
    if (burning.answered > 0) burning.covered = burning.answered;
    burning.answered = 0;
    burnGranted(rules, body, burning);
    const over = Math.max(burning.covered, flameRiseTime(body.flame, medium));
    const shown = over > dt ? dt / over : 1;
    burning.flame = 0;
    for (const reaction of rules.reactions) {
      const mass = burning.rising[reaction.index] * shown;
      if (!(mass > 0)) continue;
      burning.rising[reaction.index] -= mass;
      const released = mass * reaction.def.heat;
      if (reaction.exhaustSubstance >= 0) {
        flows.emission[reaction.exhaustSubstance] += mass * reaction.exhaust;
      }
      flows.reactionRate[reaction.index] += mass;
      flows.reactionPower[reaction.index] += released;
      burning.flame += released * (1 - reaction.def.retained);
    }
  }

  // What can set the body's gases alight, and what lights its surface: its own flame, another
  // body's flame it stands in, a source hotter than the front
  const exposed = body.pilot;
  let hottestSource = 0;
  for (const source of sources) {
    if (source.kind === 'bath') hottestSource = Math.max(hottestSource, source.temperature);
  }
  const pilotTemperature = Math.max(
    body.flame.power > 0 ? body.flame.temperature : 0,
    exposed.temperature,
    hottestSource,
  );

  // J a pilot gave that are there to be spent: what the air or another body has had of it since,
  // the body no longer holds over what it would at the temperature of its surroundings. (Not of
  // the air: a gust leaves that far colder for a moment, and the body's own warmth is no pilot's)
  const spare = Math.min(exposed.heat, Math.max(0, -heatTo(body, medium.surroundings)));

  let remaining = dt;
  for (let i = 0; i < MAX_SUBSTEPS && remaining > 0; i++) {
    runoff += settle(rules, body);
    if (!(body.mass > 0)) break;
    const T = body.temperature;
    // The share of the surface a body's own flame washes over is in the flame, not in the air
    const inFlame = body.flame.power > 0 ? rules.content.flame.feedback : 0;
    const exchange = heatTransferCoefficient(medium) * body.area * (1 - inFlame);
    let convection = medium.tied ? 0 : exchange * (medium.temperature - T);
    let radiation =
      body.emissivity *
      Physics.const.STEFAN_BOLTZMANN *
      body.area *
      medium.open *
      (medium.surroundings ** 4 - T ** 4);
    let heat = 0;
    // W/K, each exchange over the difference it runs down
    let pull =
      (medium.tied ? 0 : exchange) +
      body.emissivity *
        Physics.const.STEFAN_BOLTZMANN *
        body.area *
        medium.open *
        (medium.surroundings ** 2 + T ** 2) *
        (medium.surroundings + T);
    // For the sub-step length
    const coupling = surfaceCoupling(rules, body, medium, sources);
    for (const source of sources) {
      if (source.kind !== 'bath') continue;
      heat += source.conductance * body.area * (source.temperature - T);
      pull += source.conductance * body.area;
    }
    // The body's own flame heats the share of its surface it washes over, as a hot grey gas
    // against a wall. This is the feedback that keeps a fire going, and it is a flux through a
    // surface: a flame cannot hand its fuel more than that, however much the burning releases
    let feedback = 0;
    const { flame } = body;
    if (flame.power > 0) {
      const settings = rules.content.flame;
      // A heap's flame stands over its outside, not around each of its pieces
      const washed = inFlame * (body.outside ?? body.area);
      feedback =
        washed *
        (settings.convection * (flame.temperature - T) +
          flame.emissivity *
            body.emissivity *
            Physics.const.STEFAN_BOLTZMANN *
            (flame.temperature ** 4 - T ** 4));
      feedback = Math.min(Math.max(feedback, 0), flame.power);
      // No more than this step's burning has given off and nothing else has taken
      if (burning) feedback = Math.min(feedback, burning.flame / remaining);
      if (feedback > 0) pull += feedback / (flame.temperature - T);
    }

    // Fire takes hold of a body part by part. What a source or another's flame reaches is
    // heated evenly, and hotter than the body's one temperature says when it is only a part:
    // it catches all at once, when it has been given what brings it to the front's
    // temperature; from there the body's own flame creeps over the rest, as fast as
    // its heat brings the fuel ahead of it up to that temperature. The alight part burns as a
    // front, fed by the heat that falls on it
    const front = frontOf(rules, body);
    let frontPower = 0;
    if (front && pilotTemperature > front.temperature) {
      const span = Math.min(remaining, LIT_STEP);
      // Where the body is soaked through, liquid stands at its surface: no front holds there
      const dry = Math.max(0, 1 - body.saturation);
      const lit = Math.min(body.lit, dry);
      let reached = 0;
      let reaching = 0;
      if (heat > 0 && hottestSource > front.temperature) {
        reached = 1;
        reaching += heat;
      }
      if (exposed.share > 0) {
        reached = Math.max(reached, exposed.share);
        reaching += spare / dt;
      }
      const alight = reached > 0 ? Math.min(1, lit / reached) : 1;
      frontPower = lit * feedback + alight * reaching;
      let next = lit;
      if (front.cost > 0) {
        next += ((1 - lit) * feedback * span) / front.cost;
        if (reached > lit) {
          const part = reached - lit;
          body.kindling += (1 - alight) * reaching * span * (1 - part);
          if (body.kindling >= part * front.cost) next = Math.max(next, reached);
        }
      } else {
        next = 1;
      }
      if (next >= reached) body.kindling = 0;
      body.lit = Math.min(dry, next);
    } else {
      body.kindling = 0;
    }

    // Sub-step length from the power the state implies now
    let power = convection + radiation + heat + feedback;
    for (const reaction of rules.reactions) {
      if (!reactionAllowed(reaction, body, medium)) continue;
      const rate =
        reaction.def.oxygenSupply === 'surface'
          ? surfaceRate(rules, reaction, body, medium, T)
          : rateConstant(reaction.def.kinetics, T) * body.masses[reaction.reactant];
      power += rate * reaction.def.heat * reaction.def.retained;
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
    } else if (power !== 0) {
      // To the end of the transition, where the temperature moves again
      h = Math.min(h, (power > 0 ? body.plateau.up : body.plateau.down) / Math.abs(power));
    }
    // The alight share is advanced over no more than this at a time
    if (frontPower > 0 || body.lit > 0 || body.kindling > 0) h = Math.min(h, LIT_STEP);
    h = Math.min(remaining, Math.max(h, dt / MAX_SUBSTEPS));

    // A body too thin for its shortest sub-step closes on what it faces within it
    const arriving = convection + radiation + heat + feedback;
    if (arriving !== 0) {
      const share = heatCrossing(body, arriving, pull, h) / (arriving * h);
      convection *= share;
      radiation *= share;
      heat *= share;
      feedback *= share;
      frontPower *= share;
    }

    let dH = (convection + radiation + heat + feedback) * h;
    // What the flame gives its fuel comes out of the flame: where the air settles the burning
    // itself, out of what the burning gives it
    body.exchange.heat -= convection * h;
    if (burning) {
      burning.fed += feedback * h;
      burning.flame = Math.max(0, burning.flame - feedback * h);
    } else body.exchange.heat -= feedback * h;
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
        flows.emission[substance.index] += mass;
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

    // Liquid poured on the surface. The body holds what its free capacity wets in this time;
    // the rest runs over it as a stream that exchanges heat on the way: the share of it that
    // comes to the body's temperature is the body's for this sub-step (it warms, or boils,
    // and what is not held is shed as the body's liquid), the rest runs off as it came
    let room =
      Math.max(0, body.liquidCapacity - body.liquidVolume) * -Math.expm1(-body.wettingRate * h);
    for (const source of sources) {
      if (source.kind !== 'pour') continue;
      const substance = rules.substance(source.substance);
      const density = substance.def.mechanics.density.liquid;
      if (density === undefined) throw new Error(`pour: ${substance.id} has no liquid phase`);
      const offered = source.rate * h;
      const held = Math.min(room * density, offered);
      room -= held / density;
      const { effectiveness } = streamExchange(rules, body, source);
      const mass = held + (offered - held) * effectiveness;
      const enthalpy = stableEnthalpy(substance, source.temperature);
      body.masses[substance.index] += mass;
      dH += mass * enthalpy;
      ledger.inflow += mass * enthalpy;
      ledger.massIn += mass;
      const past = offered - mass;
      body.effluent.liquid[substance.index] += past;
      body.effluent.liquidEnthalpy += past * enthalpy;
      runoff += past;
    }

    // Reactions, each at the carrier's temperature
    const oxygen = rules.oxygen;
    for (const reaction of rules.reactions) {
      if (!reactionAllowed(reaction, body, medium)) continue;
      const { def } = reaction;
      // What was there when the sub-step began: a reaction does not feed on what another
      // made within the same sub-step, which has no temperature or phase of its own yet
      const held = Math.max(
        0,
        settledMass(body, reaction.reactant) - (burning?.reserved[reaction.reactant] ?? 0),
      );
      // A gas burns at the temperature of what lights it; a solid at the carrier's, and in
      // the alight part as fast as the heat arriving feeds its front
      const gasPhase = def.oxygenSupply === 'entrained';
      const at = gasPhase ? Math.max(T, pilotTemperature) : T;
      const atSurface = def.oxygenSupply === 'surface';
      let mass = atSurface
        ? Math.min(held, surfaceRate(rules, reaction, body, medium, T) * h)
        : held * -Math.expm1(-rateConstant(def.kinetics, at) * h);
      if (front && reaction === front.reaction && frontPower > 0) {
        const perKg = front.cost / body.masses[reaction.reactant] - def.heat * def.retained;
        if (perKg > 0) mass = Math.min(held, mass + (frontPower * h) / perKg);
      }
      if (burning && reaction.oxygen > 0) {
        // What needs oxygen is asked of the air and burns as far as the air serves it
        if (mass > 0) {
          burning.asked.push({ reaction: reaction.index, mass, temperature: T });
          burning.reserved[reaction.reactant] += mass;
        }
        continue;
      }
      if (reaction.oxygen > 0 && medium.supply) {
        const left = medium.supply[oxygen.index] - body.exchange.intake[oxygen.index];
        mass = Math.min(mass, Math.max(0, left) / reaction.oxygen);
      }
      if (!(mass > 0)) continue;
      dH += react(rules, body, reaction, mass, T);
      // The oxygen comes from the medium at the medium's temperature and reacts at the body's:
      // warming it is paid out of the heat the reaction gives the medium
      const drawn = mass * reaction.oxygen;
      const cold = phaseEnthalpy(oxygen, oxygen.gas, medium.temperature);
      body.exchange.intake[oxygen.index] += drawn;
      body.exchange.intakeEnthalpy += drawn * cold;
      body.exchange.heat +=
        mass * def.heat * (1 - def.retained) -
        drawn * (phaseEnthalpy(oxygen, oxygen.gas, T) - cold);
      if (reaction.exhaustSubstance >= 0) {
        const exhaust = rules.substances[reaction.exhaustSubstance];
        body.effluent.gas[exhaust.index] += mass * reaction.exhaust;
        body.effluent.gasEnthalpy +=
          mass * reaction.exhaust * phaseEnthalpy(exhaust, exhaust.gas, T);
      }
    }

    // Gas the body holds drifts off into the medium
    const leaving = -Math.expm1(-h / rules.content.ventTime);
    for (const substance of rules.substances) {
      // What is asked of the air to burn waits for the answer
      const gas =
        phaseMassOf(body, substance.index, substance.gas) -
        (burning?.reserved[substance.index] ?? 0);
      if (!(gas > 0)) continue;
      const mass = Math.min(gas * leaving, body.masses[substance.index]);
      const carried = mass * phaseEnthalpy(substance, substance.gas, T);
      body.masses[substance.index] -= mass;
      dH -= carried;
      ledger.outflow -= carried;
      ledger.massOut += mass;
      body.effluent.gas[substance.index] += mass;
      body.effluent.gasEnthalpy += carried;
      flows.emission[substance.index] += mass;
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
  for (let i = 0; i < flows.emission.length; i++) flows.emission[i] *= per;
  measureFlame(rules, body, medium);
  // Nothing stays alight without a flame of its own or another's to keep it so
  if (!(body.flame.power > 0) && !(pilotTemperature > 0)) body.lit = 0;
  exposed.temperature = 0;
  exposed.heat = 0;
  exposed.share = 0;
  measurePlume(rules, body, medium);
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

/**
 * kg/s of its reactant a reaction at the body's surface takes at temperature `T`. Oxygen has
 * to cross the air's boundary layer and then react at the surface, one after the other: cold,
 * the surface is what holds it up; glowing, the air is. It goes by the surface, so a thick
 * body's ember burns no slower for the reactant being counted in a thin outer layer.
 */
function surfaceRate(
  rules: Rules,
  reaction: Rules['reactions'][number],
  body: Body,
  medium: Medium,
  T: number,
): number {
  const through = massTransferCoefficient(medium);
  const taken = rateConstant(reaction.def.kinetics, T);
  if (!(through > 0) || !(taken > 0)) return 0;
  const oxygen = oxygenDensity(medium, rules.oxygen.def.thermo.molarMass!);
  return (body.area * oxygen) / (1 / through + 1 / taken) / reaction.oxygen;
}

/**
 * Turn `mass` of a reaction's reactant into its products at temperature `T`. Returns the J the
 * body's enthalpy changes by: what the products hold more than the reactant did, and the share
 * of the reaction's heat that stays in the body.
 */
function convert(
  rules: Rules,
  body: Body,
  reaction: Rules['reactions'][number],
  mass: number,
  T: number,
): number {
  let converted = -mass * heldEnthalpy(rules, body, reaction.reactant);
  body.masses[reaction.reactant] -= mass;
  for (const product of reaction.products) {
    const produced = mass * product.yield;
    body.masses[product.substance] += produced;
    converted += produced * stableEnthalpy(rules.substances[product.substance], T);
  }
  const change = converted + mass * reaction.def.heat * reaction.def.retained;
  body.ledger.reaction += change;
  return change;
}

/**
 * `mass` of a reaction's reactant reacts in the body at temperature `T`: the conversion, the
 * books and the rates (`share` of it counts for this step's rates: the rest happened over
 * earlier steps). Returns the J the body's enthalpy changes by. What passes between the
 * reaction and the medium (its oxygen, the gas it makes, the heat it gives off) is the caller's
 * to settle.
 */
function react(
  rules: Rules,
  body: Body,
  reaction: Rules['reactions'][number],
  mass: number,
  T: number,
  share = 1,
): number {
  const { flows, ledger } = body;
  const released = mass * reaction.def.heat;
  const change = convert(rules, body, reaction, mass, T);
  ledger.released += released * (1 - reaction.def.retained);
  ledger.massIn += mass * reaction.oxygen;
  ledger.massOut += mass * reaction.exhaust;
  if (reaction.exhaustSubstance >= 0) {
    flows.emission[reaction.exhaustSubstance] += mass * reaction.exhaust * share;
  }
  flows.reactionRate[reaction.index] += mass * share;
  flows.reactionPower[reaction.index] += released * share;
  return change;
}

/** kg of a reaction's reactant to burn, and the K it was asked at. */
export interface Burn {
  reaction: number;
  mass: number;
  temperature: number;
}

/**
 * A body's burning where the air it takes oxygen from keeps books of its own: the step asks
 * for what would burn (`asked`) and burns what an earlier asking was served (`granted`), and
 * the reactant asked for is held back from everything else meanwhile (`reserved`, kg by
 * substance).
 */
export interface Burning {
  granted: Burn[];
  asked: Burn[];
  reserved: Float64Array;
  // J the flame has given its fuel and what stands in it that no burning has been charged
  // with yet, and J this step's burning gave off that the flame can still give
  fed: number;
  flame: number;
  // Seconds of asking the air has answered since the last step: what `granted` covers
  answered: number;
  // Seconds of asking the last answer covered
  covered: number;
  // kg by reaction index that has burnt and has yet to show as the body's burning
  rising: Float64Array;
}

/**
 * What burning `burn` takes of the air and gives it: kg of oxygen, J of heat, and of the gas
 * it makes the kg and the J (absolute enthalpy) they hold. The oxygen is counted from zero
 * enthalpy: what it held where it was taken stays there.
 */
export function burnYield(
  rules: Rules,
  burn: Burn,
): { oxygen: number; heat: number; gas: number; mass: number; enthalpy: number } {
  const reaction = rules.reactions[burn.reaction];
  const { def } = reaction;
  const oxygen = rules.oxygen;
  const drawn = burn.mass * reaction.oxygen;
  const heat =
    burn.mass * def.heat * (1 - def.retained) -
    drawn * phaseEnthalpy(oxygen, oxygen.gas, burn.temperature);
  const gas = reaction.exhaustSubstance;
  const mass = gas >= 0 ? burn.mass * reaction.exhaust : 0;
  const enthalpy =
    gas >= 0
      ? mass * phaseEnthalpy(rules.substances[gas], rules.substances[gas].gas, burn.temperature)
      : 0;
  return { oxygen: drawn, heat, gas, mass, enthalpy };
}

// Sub-steps a layer under a surface may take in a step
const MAX_INSIDE_STEPS = 32;

/**
 * Advance a layer under a body's surface by `dt` seconds. Nothing reaches it but heat, through
 * its links, so only the reactions that need no oxygen run, each at the layer's own
 * temperature: wood under a charred surface goes on breaking down. The gas it makes leaves
 * through `surface`, which takes it with the enthalpy it has: there it meets the air, and the
 * flame.
 */
export function stepInside(rules: Rules, layer: Body, surface: Body, dt: number): void {
  const { flows, ledger } = layer;
  flows.conduction = 0;
  flows.reaction = 0;
  flows.reactionRate.fill(0);
  flows.reactionPower.fill(0);
  flows.emission.fill(0);
  if (!(layer.mass > 0)) return;
  const reacted = ledger.reaction;
  let remaining = dt;
  for (let i = 0; i < MAX_INSIDE_STEPS && remaining > 0; i++) {
    equilibrate(rules, layer);
    const T = layer.temperature;
    let power = 0;
    for (const reaction of rules.reactions) {
      if (!runsInside(reaction, layer)) continue;
      power +=
        rateConstant(reaction.def.kinetics, T) *
        layer.masses[reaction.reactant] *
        reaction.def.heat *
        reaction.def.retained;
    }
    if (power === 0) break;
    let h = remaining;
    if (Number.isFinite(layer.heatCapacity)) {
      h = Math.min(h, (MAX_TEMPERATURE_STEP * layer.heatCapacity) / Math.abs(power));
    }
    h = Math.min(remaining, Math.max(h, dt / MAX_INSIDE_STEPS));
    let dH = 0;
    for (const reaction of rules.reactions) {
      if (!runsInside(reaction, layer)) continue;
      const held = settledMass(layer, reaction.reactant);
      const mass = held * -Math.expm1(-rateConstant(reaction.def.kinetics, T) * h);
      if (!(mass > 0)) continue;
      dH += convert(rules, layer, reaction, mass, T);
      flows.reactionRate[reaction.index] += mass / dt;
      flows.reactionPower[reaction.index] += (mass * reaction.def.heat) / dt;
    }
    layer.enthalpy += dH;
    remaining -= h;
  }
  equilibrate(rules, layer);
  const T = layer.temperature;
  for (const substance of rules.substances) {
    const gas = Math.min(
      phaseMassOf(layer, substance.index, substance.gas),
      layer.masses[substance.index],
    );
    if (!(gas > 0)) continue;
    const carried = gas * phaseEnthalpy(substance, substance.gas, T);
    layer.masses[substance.index] -= gas;
    layer.enthalpy -= carried;
    layer.ledger.outflow -= carried;
    layer.ledger.massOut += gas;
    surface.masses[substance.index] += gas;
    surface.enthalpy += carried;
    surface.ledger.inflow += carried;
    surface.ledger.massIn += gas;
    flows.emission[substance.index] += gas / dt;
  }
  flows.reaction = (ledger.reaction - reacted) / dt;
  equilibrate(rules, layer);
  measure(rules, layer);
}

function runsInside(reaction: Rules['reactions'][number], layer: Body): boolean {
  return (
    reaction.oxygen === 0 &&
    layer.masses[reaction.reactant] > 0 &&
    (layer.states & reaction.all) === reaction.all &&
    (layer.states & reaction.none) === 0
  );
}

interface Front {
  reaction: Rules['reactions'][number];
  // K
  temperature: number;
  // J to bring everything the body holds from where it is to the front's temperature: its
  // moisture has to boil off on the way
  cost: number;
}

/** The reaction that burns as a front in this body, if it holds any of its reactant. */
function frontOf(rules: Rules, body: Body): Front | undefined {
  for (const reaction of rules.reactions) {
    const temperature = reaction.def.front;
    if (temperature === undefined || !(body.masses[reaction.reactant] > 0)) continue;
    let cost = 0;
    for (const substance of rules.substances) {
      const mass = settledMass(body, substance.index);
      if (mass === 0) continue;
      cost +=
        mass *
        (stableEnthalpy(substance, temperature) - heldEnthalpy(rules, body, substance.index));
    }
    return { reaction, temperature, cost: Math.max(0, cost) };
  }
  return undefined;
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
    case 'flamePower':
      return body.mass > 0 ? body.flame.power / body.mass : 0;
    case 'potential':
      return Math.abs(body.potential);
  }
}
