import { phaseMassOf, type Body } from './body';
import { STEFAN_BOLTZMANN } from './constants';
import type { FlameExposure } from './flame';
import type { Rules } from './rules';
import { settleNetwork, type NetworkLink, type PotentialNetwork } from '../solver/network';
import { settle } from './step';
import { phaseEnthalpy } from './substance';

/** Two bodies touching. */
export interface Contact {
  // Share of the smaller body's surface that touches the other: a cube resting on a face, 1/6
  share: number;
  // W/(m²·K) across the interface itself: how well the two surfaces meet. Infinity for a
  // perfect joint; a dry rough contact is a few hundred, a wetted or pressed one thousands
  conductance: number;
}

/**
 * W/K between the two bodies' temperatures: each body's own resistance from its bulk to the
 * touching face, and the interface, in series. A lumped body has one temperature, so the way
 * from its bulk to a face is taken as its volume over its surface.
 */
export function contactConductance(a: Body, b: Body, contact: Contact): number {
  if (!(a.mass > 0) || !(b.mass > 0)) return 0;
  if (!(a.conductivity > 0) || !(b.conductivity > 0)) return 0;
  const area = contact.share * Math.min(a.area, b.area);
  const resistance =
    a.volume / a.area / a.conductivity +
    b.volume / b.area / b.conductivity +
    1 / contact.conductance;
  return area / resistance;
}

/**
 * What an electric network's step left with a body: the J its current and arcs turned to heat
 * in it over `dt` seconds, and the charge and potential it ends at.
 */
export function electrify(
  body: Body,
  heat: number,
  charge: number,
  potential: number,
  dt: number,
): void {
  body.enthalpy += heat;
  body.ledger.electric += heat;
  body.flows.electric += heat / dt;
  body.charge = charge;
  body.potential = potential;
}

/** Two bodies and how they touch. */
export interface Touching extends Contact {
  a: Body;
  b: Body;
}

/**
 * Conduct heat between two touching bodies for `dt` seconds; returns the J that went into `a`.
 */
export function conduct(rules: Rules, a: Body, b: Body, contact: Contact, dt: number): number {
  return conductAmong(rules, [{ ...contact, a, b }], dt)[0];
}

/** Two bodies heat conducts between. */
export interface HeatLink {
  a: Body;
  b: Body;
  // W/K between the two bodies' temperatures
  conductance: number;
  // Share of the colder body's surface the hotter one lies against: where it is a pilot
  share: number;
  // How the heat crosses, for the bodies' books
  via: 'conduction' | 'radiation';
}

/**
 * The heat link of two bodies that see each other over `area` m² (the surface of one times the
 * share of its radiation that falls on the other, the same from either side); undefined where
 * nothing is exchanged. Radiation goes with the difference of T⁴, which over a step is a
 * conductance at the two temperatures the step starts from. Two grey surfaces facing each
 * other pass on what either one lets through.
 */
export function radiantLink(a: Body, b: Body, area: number): HeatLink | undefined {
  if (!(area > 0) || !(a.mass > 0) || !(b.mass > 0)) return undefined;
  if (!(a.emissivity > 0) || !(b.emissivity > 0)) return undefined;
  const emissivity = 1 / (1 / a.emissivity + 1 / b.emissivity - 1);
  const Ta = a.temperature;
  const Tb = b.temperature;
  const conductance = emissivity * STEFAN_BOLTZMANN * area * (Ta * Ta + Tb * Tb) * (Ta + Tb);
  return { a, b, conductance, share: 0, via: 'radiation' };
}

/** The heat link of a contact; undefined where nothing conducts. */
export function contactLink(contact: Touching): HeatLink | undefined {
  const { a, b } = contact;
  const conductance = contactConductance(a, b, contact);
  if (conductance === 0) return undefined;
  return {
    a,
    b,
    conductance,
    share: contact.share * Math.min(a.area, b.area),
    via: 'conduction',
  };
}

/**
 * Conduct heat through every contact at once for `dt` seconds; returns the J that went into
 * each contact's `a`.
 */
export function conductAmong(rules: Rules, contacts: readonly Touching[], dt: number): number[] {
  const links: HeatLink[] = [];
  const linked: number[] = [];
  contacts.forEach((contact, index) => {
    const link = contactLink(contact);
    if (!link) return;
    links.push(link);
    linked.push(index);
  });
  const heats = contacts.map(() => 0);
  conductThrough(rules, links, dt).forEach((heat, k) => {
    heats[linked[k]] = heat;
  });
  return heats;
}

/**
 * Conduct heat through every link at once for `dt` seconds; returns the J that went into each
 * link's `a`. Bodies that are linked settle together: a body between two others passes heat on
 * within the step, and a link far faster than the step leaves its two bodies at one temperature
 * rather than swinging past each other (`settleNetwork`). A body on a phase plateau holds its
 * temperature over the step: its heat capacity is infinite.
 */
export function conductThrough(rules: Rules, links: readonly HeatLink[], dt: number): number[] {
  if (links.length === 0) return [];
  const nodes = new Map<Body, number>();
  const bodies: Body[] = [];
  const wires: NetworkLink[] = links.map((link) => {
    for (const body of [link.a, link.b]) {
      if (nodes.has(body)) continue;
      nodes.set(body, bodies.length);
      bodies.push(body);
    }
    return { a: nodes.get(link.a)!, b: nodes.get(link.b)!, conductance: link.conductance };
  });
  const network: PotentialNetwork = {
    amount: new Float64Array(bodies.length),
    capacity: new Float64Array(bodies.length),
    held: new Float64Array(bodies.length).fill(NaN),
  };
  bodies.forEach((body, node) => {
    if (Number.isFinite(body.heatCapacity)) {
      network.capacity[node] = body.heatCapacity;
      network.amount[node] = body.heatCapacity * body.temperature;
    } else {
      network.held[node] = body.temperature;
    }
  });
  const { flow } = settleNetwork(network, wires, dt);
  const heats = links.map((link, k) => {
    const { a, b } = link;
    const heat = -flow[k] * dt;
    if (heat === 0) return 0;
    // A hotter body is a pilot to the part of the other it touches: embers light what lies on
    // them
    const [hot, cold] = heat > 0 ? [b, a] : [a, b];
    if (link.share > 0 && cold.area > 0) {
      const { pilot } = cold;
      pilot.temperature = Math.max(pilot.temperature, hot.temperature);
      pilot.power += Math.abs(heat) / dt;
      pilot.share = Math.max(pilot.share, Math.min(1, link.share / cold.area));
    }
    a.enthalpy += heat;
    b.enthalpy -= heat;
    a.ledger[link.via] += heat;
    b.ledger[link.via] -= heat;
    a.flows[link.via] += heat / dt;
    b.flows[link.via] -= heat / dt;
    return heat;
  });
  for (const body of bodies) settle(rules, body);
  return heats;
}

/**
 * Liquid passing between two touching bodies over `dt` seconds; returns the kg that went into
 * `a`. What draws liquid is unfilled holding: it goes from the fuller body to the emptier,
 * toward the same saturation in both, as fast as the receiver takes liquid up through the
 * share of its surface that touches (its wetting rate is for a surface supplied all over). A
 * basin's liquid stands free: it gives as if full and draws nothing.
 */
export function wick(rules: Rules, a: Body, b: Body, contact: Contact, dt: number): number {
  if (!(a.mass > 0) || !(b.mass > 0)) return 0;
  const fullness = (body: Body): number => (body.basin ? 1 : body.saturation);
  const into = fullness(b) > fullness(a) ? a : b;
  const from = into === a ? b : a;
  if (into.basin || !(from.liquidVolume > 0) || !(into.liquidCapacity > 0)) return 0;
  // Where the two would rest: a basin fills the other, two holders share out what they hold
  const rest = from.basin
    ? 1
    : (from.liquidVolume + into.liquidVolume) / (from.liquidCapacity + into.liquidCapacity);
  const wanted = (rest - into.saturation) * into.liquidCapacity;
  if (!(wanted > 0)) return 0;
  const touching = (contact.share * Math.min(a.area, b.area)) / into.area;
  const taken = Math.min(
    wanted * -Math.expm1(-into.wettingRate * touching * dt),
    from.liquidVolume,
  );
  const share = taken / from.liquidVolume;
  let moved = 0;
  for (const substance of rules.substances) {
    if (substance.liquid < 0) continue;
    const liquid = phaseMassOf(from, substance.index, substance.liquid);
    if (liquid === 0) continue;
    const mass = liquid * share;
    const enthalpy = mass * phaseEnthalpy(substance, substance.liquid, from.temperature);
    from.masses[substance.index] -= mass;
    from.enthalpy -= enthalpy;
    from.ledger.outflow -= enthalpy;
    into.masses[substance.index] += mass;
    into.enthalpy += enthalpy;
    into.ledger.inflow += enthalpy;
    moved += mass;
  }
  from.ledger.massOut += moved;
  into.ledger.massIn += moved;
  settle(rules, from);
  settle(rules, into);
  return into === a ? moved : -moved;
}

/**
 * Heat a body takes from another body's flame over `dt` seconds: from the flame's gases where
 * they wash over it, and from the flame's radiation where it falls on it. It is heat the flame
 * would otherwise have given the air, and no more than the flame has. Returns the J taken.
 */
export function exposeToFlame(
  rules: Rules,
  source: Body,
  target: Body,
  exposure: FlameExposure,
  dt: number,
): number {
  const { flame } = source;
  if (!(flame.power > 0) || !(target.mass > 0)) return 0;
  const washed = rules.content.flame.convection * exposure.immersed * target.area;
  const difference = flame.temperature - target.temperature;
  // The body relaxes toward the flame's temperature; exact, so a thin leaf does not overshoot
  const convected = Number.isFinite(target.heatCapacity)
    ? target.heatCapacity * difference * -Math.expm1((-washed * dt) / target.heatCapacity)
    : washed * difference * dt;
  const radiated = exposure.view * flame.radiated * target.emissivity * dt;
  const heat = Math.min(convected + radiated, flame.power * dt);
  target.enthalpy += heat;
  target.ledger.flame += heat;
  target.flows.flame += heat / dt;
  if (exposure.immersed > 0) {
    const { pilot } = target;
    pilot.temperature = Math.max(pilot.temperature, flame.temperature);
    pilot.power += heat / dt;
    pilot.share = Math.max(pilot.share, exposure.immersed);
  }
  source.exchange.heat -= heat;
  settle(rules, target);
  return heat;
}
