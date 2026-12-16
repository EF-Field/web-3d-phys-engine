import { Physics } from '@physics';
import { heatCrossing, heldEnthalpy, phaseMassOf, type Body } from './body';
import { settleDraws, settleLinks, type Carrier, type Draw } from './channel';
import { type Flame, type FlameExposure, flameSurface } from './flame';
import type { Rules } from './rules';
import { settle, type Burning } from './step';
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
  const conductance =
    emissivity * Physics.const.STEFAN_BOLTZMANN * area * (Ta * Ta + Tb * Tb) * (Ta + Tb);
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
 * temperature for as long as the transition takes up or gives off what comes.
 */
export function conductThrough(rules: Rules, links: readonly HeatLink[], dt: number): number[] {
  if (links.length === 0) return [];
  const carriers = new Map<Body, Carrier<HeatBook>>();
  const carrierOf = (body: Body): Carrier<HeatBook> => {
    let carrier = carriers.get(body);
    if (!carrier) {
      carrier = bodyCarrier(rules, body);
      carriers.set(body, carrier);
    }
    return carrier;
  };
  // What a hotter body is to a colder one it lies against is read off the bodies as they are
  // before the heat moves
  const before = links.map((link) => [link.a.temperature, link.b.temperature]);
  const heats = settleLinks(
    links.map((link) => ({
      quantity: 'heat',
      a: carrierOf(link.a),
      b: carrierOf(link.b),
      conductance: link.conductance,
      book: link.via,
    })),
    dt,
  );
  // J that stayed in each body: one between a hotter and a colder passes heat on
  const kept = new Map<Body, number>();
  links.forEach((link, k) => {
    kept.set(link.a, (kept.get(link.a) ?? 0) + heats[k]);
    kept.set(link.b, (kept.get(link.b) ?? 0) - heats[k]);
  });
  links.forEach((link, k) => {
    const heat = heats[k];
    if (heat === 0 || !(link.share > 0)) return;
    // A hotter body is a pilot to the part of the other it touches: embers light what lies on
    // them
    const [cold, hot] = heat > 0 ? [link.a, before[k][1]] : [link.b, before[k][0]];
    if (!(cold.area > 0)) return;
    const { pilot } = cold;
    pilot.temperature = Math.max(pilot.temperature, hot);
    pilot.share = Math.max(pilot.share, Math.min(1, link.share / cold.area));
    // What came in through its contacts, as far as it stayed
    const left = Math.max(0, kept.get(cold)!);
    const held = Math.min(Math.abs(heat), left);
    pilot.heat += held;
    kept.set(cold, left - held);
  });
  return heats;
}

/** The columns of a body's books heat between carriers goes under. */
export type HeatBook = HeatLink['via'];

/**
 * A body as a carrier. Of heat its temperature is the potential, and a phase plateau holds it;
 * matter crosses its boundary with the J it holds, booked as inflow and outflow whatever the
 * channel's column.
 */
export function bodyCarrier(rules: Rules, body: Body): Carrier<HeatBook> {
  return {
    read: (quantity) => {
      if (quantity === 'heat') {
        return {
          amount: body.enthalpy,
          capacity: body.heatCapacity,
          potential: body.temperature,
          plateau: Number.isFinite(body.heatCapacity) ? undefined : body.plateau,
        };
      }
      if (quantity === 'charge') return undefined;
      const { substance, phase } = quantity;
      const amount =
        phase === undefined ? body.masses[substance] : phaseMassOf(body, substance, phase);
      return { amount, capacity: 0, potential: 0 };
    },
    give: (quantity, amount, book, dt, enthalpy = 0) => {
      if (quantity === 'charge') return;
      if (quantity === 'heat') {
        body.enthalpy += amount;
        body.ledger[book] += amount;
        body.flows[book] += amount / dt;
        return;
      }
      body.masses[quantity.substance] += amount;
      body.enthalpy += enthalpy;
      body.ledger.inflow += enthalpy;
      body.ledger.massIn += amount;
    },
    take: (quantity, amount, book, dt) => {
      if (quantity === 'charge') return 0;
      if (quantity === 'heat') {
        body.enthalpy -= amount;
        body.ledger[book] -= amount;
        body.flows[book] -= amount / dt;
        return 0;
      }
      const { substance, phase } = quantity;
      // As it is in the body as last settled: several takers within one settlement all get it
      // at the same state
      const enthalpy =
        amount *
        (phase === undefined
          ? heldEnthalpy(rules, body, substance)
          : phaseEnthalpy(rules.substances[substance], phase, body.temperature));
      body.masses[substance] -= amount;
      body.enthalpy -= enthalpy;
      body.ledger.outflow -= enthalpy;
      body.ledger.massOut += amount;
      return enthalpy;
    },
    settle: () => {
      settle(rules, body);
    },
  };
}

/**
 * Liquid passing between touching bodies over `dt` seconds; returns the kg that went into each
 * contact's `a`. What draws liquid is unfilled holding: it goes from the fuller body to the
 * emptier, toward the same saturation in both, as fast as the receiver takes liquid up through
 * the share of its surface that touches (its wetting rate is for a surface supplied all over).
 * A basin's liquid stands free: it gives as if full and draws nothing. The receivers draw on
 * the givers: one that several draw on gives no more than it holds, and one that draws on
 * several takes no more than it has room for.
 */
export function wickAmong(rules: Rules, contacts: readonly Touching[], dt: number): number[] {
  const fullness = (body: Body): number => (body.basin ? 1 : body.saturation);
  // m³ each contact's receiver would take up through it, alone
  const wicks: { index: number; into: Body; from: Body; volume: number }[] = [];
  const asked = new Map<Body, number>();
  contacts.forEach((contact, index) => {
    const { a, b } = contact;
    if (!(a.mass > 0) || !(b.mass > 0)) return;
    const into = fullness(b) > fullness(a) ? a : b;
    const from = into === a ? b : a;
    if (into.basin || !(from.liquidVolume > 0) || !(into.liquidCapacity > 0)) return;
    // Where the two would rest: a basin fills the other, two holders share out what they hold
    const rest = from.basin
      ? 1
      : (from.liquidVolume + into.liquidVolume) / (from.liquidCapacity + into.liquidCapacity);
    const wanted = (rest - into.saturation) * into.liquidCapacity;
    if (!(wanted > 0)) return;
    const touching = (contact.share * Math.min(a.area, b.area)) / into.area;
    const volume = wanted * -Math.expm1(-into.wettingRate * touching * dt);
    wicks.push({ index, into, from, volume });
    asked.set(into, (asked.get(into) ?? 0) + volume);
  });
  const moved = contacts.map(() => 0);
  if (wicks.length === 0) return moved;
  const carriers = new Map<Body, Carrier<HeatBook>>();
  const carrierOf = (body: Body): Carrier<HeatBook> => {
    let carrier = carriers.get(body);
    if (!carrier) carriers.set(body, (carrier = bodyCarrier(rules, body)));
    return carrier;
  };
  const draws: Draw<HeatBook>[] = [];
  const drawn: { index: number; toward: number }[] = [];
  for (const { index, into, from, volume } of wicks) {
    const room = Math.max(0, into.liquidCapacity - into.liquidVolume);
    const share = (volume * Math.min(1, room / asked.get(into)!)) / from.liquidVolume;
    for (const substance of rules.substances) {
      if (substance.liquid < 0) continue;
      const liquid = phaseMassOf(from, substance.index, substance.liquid);
      if (liquid === 0) continue;
      draws.push({
        quantity: { substance: substance.index, phase: substance.liquid },
        by: carrierOf(into),
        from: [{ carrier: carrierOf(from), share: 1 }],
        wanted: liquid * share,
        tier: 0,
        book: 'conduction',
      });
      drawn.push({ index, toward: into === contacts[index].a ? 1 : -1 });
    }
  }
  settleDraws(draws, dt).forEach((granted, k) => {
    const { index, toward } = drawn[k];
    moved[index] += toward * granted.amount;
  });
  return moved;
}

/** Liquid passing between two touching bodies alone; returns the kg that went into `a`. */
export function wick(rules: Rules, a: Body, b: Body, contact: Contact, dt: number): number {
  return wickAmong(rules, [{ ...contact, a, b }], dt)[0];
}

/** A burning body as what its flame's heat is taken from. */
export interface FlameSource {
  body: Body;
  burning?: Burning;
}

// The factor on a fire's flames below which it is written out
const SPENT = 1e-6;

/**
 * The heat the flames of one fire have to give over a step, while the bodies about it take of it
 * one after another (`exposeToFire`). Each taking comes off every flame by what it has, so it is
 * kept as one factor on them all and written back to the flames at the end (`close`): what a
 * body costs does not go by how many burn in the fire.
 */
export class FireHeat {
  // J each flame had as the step began, and has over `factor`
  private readonly had: Float64Array;
  private readonly held: Float64Array;
  private readonly indices = new Map<Body, number>();
  private factor = 1;
  // J in all, over `factor`
  private whole = 0;

  constructor(
    private readonly sources: readonly FlameSource[],
    dt: number,
  ) {
    this.had = new Float64Array(sources.length);
    sources.forEach(({ body, burning }, index) => {
      this.had[index] = burning ? burning.flame : body.flame.power * dt;
      this.whole += this.had[index];
      this.indices.set(body, index);
    });
    this.held = this.had.slice();
  }

  /** J the flames have. */
  get all(): number {
    return this.whole * this.factor;
  }

  /** J the flames other than the one `body` burns with have. */
  beside(body?: Body): number {
    const own = body && this.indices.get(body);
    if (own === undefined) return this.all;
    // All but one may be spent, and what is left then rounds to either side of nothing
    return this.sources.length > 1 ? Math.max(0, this.whole - this.held[own]) * this.factor : 0;
  }

  /**
   * Takes `heat` of the flames other than the one `body` burns with: no more than they have.
   * Less than nothing from a body hotter than the fire, which heats it.
   */
  take(heat: number, body?: Body): void {
    const budget = this.beside(body);
    if (heat === 0 || !(budget > 0)) return;
    const own = body && this.indices.get(body);
    const kept = own === undefined ? 0 : this.held[own] * this.factor;
    const left = Math.max(0, 1 - heat / budget);
    this.factor *= left;
    if (this.factor < SPENT) {
      // Next to nothing is left to keep a factor on: the flames are written out with it
      for (let i = 0; i < this.held.length; i++) this.held[i] *= this.factor;
      this.factor = 1;
    }
    this.whole = (budget * left + kept) / this.factor;
    if (own !== undefined) this.held[own] = kept / this.factor;
  }

  /** Takes off each flame what was taken of it. */
  close(): void {
    this.sources.forEach(({ body, burning }, index) => {
      const taken = this.had[index] - this.held[index] * this.factor;
      if (burning) {
        burning.flame = Math.max(0, burning.flame - taken);
        burning.fed += taken;
      } else {
        body.exchange.heat -= taken;
      }
    });
  }
}

/**
 * Heat a body takes over `dt` seconds from the fire `flame` that the flames of `sources` (or the
 * heat they have left to give this step) stand in: from the fire's gases where they wash over it, and from its radiation where it falls on
 * it. It is heat the flames would otherwise have given the air, and no more than they have,
 * taken of each by what it has. A body that burns in the fire takes of the others' flames: its
 * own feeds it where it burns. Returns the J taken.
 */
export function exposeToFire(
  rules: Rules,
  flame: Flame,
  sources: readonly FlameSource[] | FireHeat,
  target: Body,
  exposure: FlameExposure,
  dt: number,
): number {
  if (!(flame.power > 0) || !(target.mass > 0)) return 0;
  const fire = sources instanceof FireHeat ? sources : new FireHeat(sources, dt);
  const whole = fire.all;
  const budget = fire.beside(target);
  if (!(budget > 0)) return 0;
  const washed = rules.content.flame.convection * exposure.immersed * target.area;
  const difference = flame.temperature - target.temperature;
  // The share of the flame's radiation that falls on the body, as from the flame's axis. Close
  // by that says more than a flame can give: no surface takes more per m² than the flame's own
  // surface sends out, on the half of it that faces the flame. And the body sends its own
  // radiation back into the flame: one as hot as the flame takes nothing from it
  const surface = flameSurface(flame);
  const facing = (target.outside ?? target.area) / 2;
  const reaching = Math.min(
    exposure.view * flame.radiated,
    surface > 0 ? (flame.radiated / surface) * facing : 0,
  );
  const net = Math.max(0, 1 - (target.temperature / flame.temperature) ** 4);
  // The body relaxes toward the flame's temperature, so a thin leaf does not overshoot
  const power = washed * difference + reaching * target.emissivity * net;
  const crossing =
    power === 0 ? 0 : heatCrossing(target, power, difference > 0 ? power / difference : washed, dt);
  const heat = Math.min((crossing * budget) / whole, budget);
  if (exposure.immersed > 0) {
    const { pilot } = target;
    pilot.temperature = Math.max(pilot.temperature, flame.temperature);
    pilot.heat += heat;
    pilot.share = Math.max(pilot.share, exposure.immersed);
  }
  fire.take(heat, target);
  if (fire !== sources) fire.close();
  giveFlameHeat(rules, target, heat, dt);
  return heat;
}

/** Gives a body `heat` J of a fire's over `dt` seconds. */
export function giveFlameHeat(rules: Rules, target: Body, heat: number, dt: number): void {
  target.enthalpy += heat;
  target.ledger.flame += heat;
  target.flows.flame += heat / dt;
  settle(rules, target);
}
