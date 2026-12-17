import { createBody, type Body } from './body';
import type { HeatLink } from './contact';
import type { Extent } from './geometry';
import type { Rules } from './rules';
import { settle } from './step';

// h·d/k of the outermost layer: up to here one temperature stands for a layer heated through
// its face
const SURFACE_BIOT = 0.1;
// Against a fine conduction solution, four layers put the time a surface takes to reach a
// temperature within 15 % for wood, ice and iron; two are off by a factor of three
const MAX_LAYERS = 4;

/**
 * How thick each layer of a body is, outermost first, m. A body has one temperature only where
 * heat gets through it faster than it comes in: the outermost layer is as thick as the exchange
 * at its surface allows that (`exchange`, W/(m²·K)), each one under it thicker by one ratio,
 * down to `depth` (the body's volume over its surface). A body thinner than its first layer is
 * one layer.
 */
export function layerThicknesses(depth: number, conductivity: number, exchange: number): number[] {
  const first = exchange > 0 ? (SURFACE_BIOT * conductivity) / exchange : Infinity;
  if (!(first < depth)) return [depth];
  let count = MAX_LAYERS;
  while (count > 2 && count * first > depth) count--;
  if (count === 2) return [first, depth - first];
  // first·(1 + r + … + r^(count−1)) = depth
  let low = 1;
  let high = depth / first;
  for (let i = 0; i < 60; i++) {
    const ratio = (low + high) / 2;
    let sum = 0;
    for (let k = 0; k < count; k++) sum += ratio ** k;
    if (first * sum > depth) high = ratio;
    else low = ratio;
  }
  const thicknesses: number[] = [];
  let used = 0;
  for (let k = 0; k < count - 1; k++) {
    thicknesses.push(first * low ** k);
    used += thicknesses[k];
  }
  thicknesses.push(depth - used);
  return thicknesses;
}

/** Matter held apart from any body: kg by substance index and the J it carries. */
export interface Matter {
  masses: Float64Array;
  enthalpy: number;
}

// What a body was given to take light with lies in its matter: `share` of it leaves with it
function partWithHeat(from: Body, share: number): void {
  from.pilot.heat *= 1 - share;
  from.kindling *= 1 - share;
}

/** Take `share` of everything `from` holds out of it, with the enthalpy it carries. */
export function takeMatter(from: Body, share: number): Matter {
  const matter = { masses: new Float64Array(from.masses.length), enthalpy: 0 };
  takeMatterInto(from, share, matter);
  return matter;
}

/** Take `share` of everything `from` holds out of it and add it to `into`. */
export function takeMatterInto(from: Body, share: number, into: Matter): void {
  let mass = 0;
  for (let i = 0; i < from.masses.length; i++) {
    const part = from.masses[i] * share;
    from.masses[i] -= part;
    into.masses[i] += part;
    mass += part;
  }
  const enthalpy = from.enthalpy * share;
  from.enthalpy -= enthalpy;
  into.enthalpy += enthalpy;
  partWithHeat(from, share);
  from.ledger.outflow -= enthalpy;
  from.ledger.massOut += mass;
}

/** Add `scale` times `matter` to what `to` holds. */
export function giveMatter(to: Body, matter: Matter, scale = 1): void {
  let mass = 0;
  for (let i = 0; i < matter.masses.length; i++) {
    to.masses[i] += matter.masses[i] * scale;
    mass += matter.masses[i] * scale;
  }
  to.enthalpy += matter.enthalpy * scale;
  to.ledger.inflow += matter.enthalpy * scale;
  to.ledger.massIn += mass;
}

/** Hand `share` of everything `from` holds to `to`, with the enthalpy it carries. */
export function moveMatter(from: Body, to: Body, share: number): void {
  let mass = 0;
  for (let i = 0; i < from.masses.length; i++) {
    const part = from.masses[i] * share;
    from.masses[i] -= part;
    to.masses[i] += part;
    mass += part;
  }
  const enthalpy = from.enthalpy * share;
  from.enthalpy -= enthalpy;
  to.enthalpy += enthalpy;
  partWithHeat(from, share);
  from.ledger.outflow -= enthalpy;
  to.ledger.inflow += enthalpy;
  from.ledger.massOut += mass;
  to.ledger.massIn += mass;
}

/**
 * Bring a body's layers (outermost first; `layers[0]` is the body the world touches) to the
 * given thicknesses, adding empty layers under it or folding layers away as their number
 * changes. Matter crosses a boundary between two layers with the enthalpy it has where it
 * comes from, so nothing is made or lost; what a layer lost at its surface is made up from the
 * layer under it.
 */
export function relayer(rules: Rules, layers: Body[], thicknesses: readonly number[]): void {
  const surface = layers[0];
  while (layers.length > thicknesses.length) {
    const folded = layers.pop()!;
    if (folded.mass > 0) moveMatter(folded, layers[layers.length - 1], 1);
  }
  while (layers.length < thicknesses.length) {
    layers.push(createBody(rules, { parts: [], temperature: surface.temperature, thickness: 1 }));
  }
  let volume = 0;
  let depth = 0;
  for (const layer of layers) volume += layer.volume;
  for (const thickness of thicknesses) depth += thickness;
  // Volumes as they stand, kept up with what is moved
  const held = layers.map((layer) => layer.volume);
  for (let i = 0; i < layers.length - 1; i++) {
    const wanted = (volume * thicknesses[i]) / depth;
    if (held[i] > wanted) {
      const excess = held[i] - wanted;
      moveMatter(layers[i], layers[i + 1], excess / held[i]);
      held[i] -= excess;
      held[i + 1] += excess;
      continue;
    }
    // From the layers under it, nearest first
    for (let k = i + 1; k < layers.length && held[i] < wanted; k++) {
      if (!(held[k] > 0)) continue;
      const taken = Math.min(held[k], wanted - held[i]);
      moveMatter(layers[k], layers[i], taken / held[k]);
      held[k] -= taken;
      held[i] += taken;
    }
  }
  layers.forEach((layer, i) => {
    // A body of one layer is the body as it was: its surface follows its shape
    layer.thickness = layers.length > 1 ? thicknesses[i] : undefined;
    settle(rules, layer);
  });
}

/**
 * Keep a body's layers as the exchange at its surface (W/(m²·K)) asks: see `layerThicknesses`.
 * `layers[0]` is a body whose surface follows its shape while it is the only layer.
 */
export function layerBody(rules: Rules, layers: Body[], exchange: number): void {
  let volume = 0;
  for (const layer of layers) volume += layer.volume;
  // What conducts at the surface: the outermost layer that holds anything
  const outer = layers.find((layer) => layer.volume > 0);
  if (!outer || !(outer.conductivity > 0)) return;
  const depth = Math.cbrt(volume) / layers[0].shape;
  const thicknesses = layerThicknesses(depth, outer.conductivity, exchange);
  if (thicknesses.length === 1 && layers.length === 1) return;
  relayer(rules, layers, thicknesses);
}

/**
 * The heat links between a body's layers: from the middle of one layer to the middle of the
 * next, through the face they share.
 */
export function layerLinks(layers: readonly Body[]): HeatLink[] {
  const links: HeatLink[] = [];
  for (let i = 0; i < layers.length - 1; i++) {
    const a = layers[i];
    const b = layers[i + 1];
    if (!(a.conductivity > 0) || !(b.conductivity > 0)) continue;
    const resistance =
      (a.thickness ?? 0) / 2 / a.conductivity + (b.thickness ?? 0) / 2 / b.conductivity;
    if (!(resistance > 0)) continue;
    links.push({
      a,
      b,
      conductance: Math.min(a.area, b.area) / resistance,
      share: 0,
      via: 'conduction',
    });
  }
  return links;
}

/** The room all the layers of a body take together; its surface is the outermost layer's. */
export function wholeExtent(layers: readonly Body[]): Extent {
  if (layers.length === 1) return layers[0];
  let volume = 0;
  for (const layer of layers) volume += layer.volume;
  return { volume, area: layers[0].shape * Math.cbrt(volume) ** 2, thickness: undefined };
}

/** kg all the layers of a body hold together. */
export function wholeMass(layers: readonly Body[]): number {
  let mass = 0;
  for (const layer of layers) mass += layer.mass;
  return mass;
}
