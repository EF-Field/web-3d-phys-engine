import { phaseMassOf, type Body } from '../core/body';
import type { Contact } from '../core/contact';
import type { Extent } from '../core/geometry';
import type { Rules } from '../core/rules';
import type { PerPhase } from '../core/substance';

// F/m
export const VACUUM_PERMITTIVITY = 8.8541878128e-12;

/** How charge moves through matter and through the air between it. */
export interface ElectricContent {
  // S/m by substance id, of the condensed phases; a substance or phase not listed insulates
  conductivity: Record<string, PerPhase>;
  // S/m² across the interface where two bodies touch, besides their bulk
  contactConductance: number;
  // V/m at which air between two conductors breaks down
  breakdownField: number;
  // S of an arc channel while it burns
  arcConductance: number;
  // A below which an arc cannot keep its channel hot and goes out
  arcCurrent: number;
  // Share of an arc's heat that goes into the two electrodes; the rest heats the air and leaves
  // as light
  electrodeShare: number;
}

/**
 * S/m of a body: its condensed phases' conductivities weighted by their volume, which is the
 * conduction of the phases laid side by side. It is the upper bound for a mix, and the right one
 * when the conducting phase runs through the body: the water in wet wood, a film on a stone.
 */
export function bodyConductivity(rules: Rules, content: ElectricContent, body: Body): number {
  return body.volume > 0 ? bodyConduction(rules, content, body) / body.volume : 0;
}

/**
 * S·m: each condensed phase's volume times its conductivity, summed. Over a body's volume it is
 * the body's conductivity; parts in parallel add.
 */
export function bodyConduction(rules: Rules, content: ElectricContent, body: Body): number {
  if (!(body.volume > 0)) return 0;
  let conduction = 0;
  for (const substance of rules.substances) {
    const table = content.conductivity[substance.id];
    if (!table || !(body.masses[substance.index] > 0)) continue;
    for (let phase = 0; phase < substance.phases.length; phase++) {
      const name = substance.phases[phase];
      if (name === 'gas') continue;
      const mass = phaseMassOf(body, substance.index, phase);
      if (!(mass > 0)) continue;
      conduction += (mass / substance.def.mechanics.density[name]!) * (table[name] ?? 0);
    }
  }
  return conduction;
}

/**
 * S/m of a body cut into layers (outermost first), as one conductor: the layers in parallel, a
 * current along the body finding the wet skin of a dry stick as it would the same water
 * spread through it. The same parallel upper bound as within one body.
 */
export function layersConductivity(
  rules: Rules,
  content: ElectricContent,
  layers: readonly Body[],
): number {
  let conduction = 0;
  let volume = 0;
  for (const layer of layers) {
    conduction += bodyConduction(rules, content, layer);
    volume += Math.max(layer.volume, 0);
  }
  return volume > 0 ? conduction / volume : 0;
}

/**
 * F of a body standing alone: the self-capacitance of the sphere of its volume, 4πε₀r. A body
 * near the ground or other conductors holds more (by tens of percent at a radius's distance).
 */
export function bodyCapacitance(body: Pick<Extent, 'volume'>): number {
  const volume = Math.max(body.volume, 0);
  return 4 * Math.PI * VACUUM_PERMITTIVITY * Math.cbrt((3 * volume) / (4 * Math.PI));
}

/** S between two touching bodies, and the share of the heat it makes that lands in `a`. */
export interface ElectricContact {
  conductance: number;
  shareA: number;
}

/**
 * Each body's resistance from its bulk to the touching face and the interface, in series, laid
 * out as `contactConductance` (core/contact) lays out heat: a lumped body's way from its middle
 * to a face is its volume over its surface. The current's heat lands where the resistance is,
 * the interface's half on each side.
 */
export function electricContact(
  content: ElectricContent,
  a: Extent,
  conductivityA: number,
  b: Extent,
  conductivityB: number,
  contact: Pick<Contact, 'share'>,
): ElectricContact {
  const area = contact.share * Math.min(a.area, b.area);
  if (!(area > 0) || !(conductivityA > 0) || !(conductivityB > 0)) {
    return { conductance: 0, shareA: 0.5 };
  }
  const resistanceA = a.volume / a.area / conductivityA / area;
  const resistanceB = b.volume / b.area / conductivityB / area;
  const interfaceResistance = 1 / (content.contactConductance * area);
  const total = resistanceA + resistanceB + interfaceResistance;
  return { conductance: 1 / total, shareA: (resistanceA + interfaceResistance / 2) / total };
}

/**
 * S along a layer `length` m in the direction of the current, `width` m across it and
 * `thickness` m deep: a film of water between two surface cells, or between a cell and a body
 * standing in it.
 */
export function layerConductance(
  conductivity: number,
  thickness: number,
  width: number,
  length: number,
): number {
  return length > 0 ? (conductivity * thickness * width) / length : 0;
}
