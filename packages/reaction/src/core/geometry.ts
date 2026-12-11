import { phaseMassOf, type Body } from './body';
import type { Flame, FlameExposure } from './flame';
import type { Contact } from './contact';
import type { Rules } from './rules';

export type Vec3 = [number, number, number];

const GRAVITY = 9.81;
// Points per axis a body is sampled at to see how much of it stands in a flame
const SAMPLES = 3;

/** An upright box in space, in meters: where a body is and the room it takes. */
export interface Box {
  center: Vec3;
  size: Vec3;
}

/**
 * The box of a body resting with the middle of its underside at `base`, from its own volume
 * and surface: a layer is as wide as its area and as thick as it is set to be; anything else
 * is the square slab that has that volume and that surface, a cube when the surface is no
 * more than a cube's.
 */
/** How much room a body takes: of one body, or of all the layers of a thick one together. */
export type Extent = Pick<Body, 'volume' | 'area' | 'thickness'>;

export function bodyBox(body: Extent, base: Vec3): Box {
  const volume = Math.max(body.volume, 0);
  let side: number;
  let height: number;
  if (body.thickness !== undefined) {
    side = Math.sqrt(Math.max(body.area, 0));
    height = volume > 0 ? body.thickness : 0;
  } else {
    const cube = Math.cbrt(volume);
    side = cube;
    if (body.area > 6.001 * cube * cube) {
      // 2 s² + 4 V / s = A, the flat root: Newton from above it, where the cubic is convex
      side = Math.sqrt(body.area / 2);
      for (let i = 0; i < 8; i++) {
        const value = 2 * side ** 3 - body.area * side + 4 * volume;
        side -= value / (6 * side * side - body.area);
      }
    }
    height = side > 0 ? volume / (side * side) : 0;
  }
  return { center: [base[0], base[1] + height / 2, base[2]], size: [side, height, side] };
}

/**
 * m² over which two boxes touch: where they face each other along the axis that separates
 * them most, if the gap there is no more than `reach` (boxes that sink into each other a
 * little still touch).
 */
export function touchingArea(a: Box, b: Box, reach: number): number {
  let axis = 0;
  let widest = -Infinity;
  const overlap: Vec3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const gap = Math.abs(a.center[k] - b.center[k]) - (a.size[k] + b.size[k]) / 2;
    overlap[k] = Math.min(-gap, a.size[k], b.size[k]);
    if (gap > widest) {
      widest = gap;
      axis = k;
    }
  }
  if (widest > reach) return 0;
  const u = overlap[(axis + 1) % 3];
  const v = overlap[(axis + 2) % 3];
  return u > 0 && v > 0 ? u * v : 0;
}

/**
 * The flame over a body as a line in space: from the middle of the body to the tip. Wind
 * leans it: the gas rises at about sqrt(g L) and is carried sideways at the wind's speed.
 */
export function flameAxis(flame: Flame, box: Box, wind: Vec3): { base: Vec3; tip: Vec3 } {
  const rise = Math.sqrt(GRAVITY * flame.height);
  const along = Math.hypot(wind[0], wind[2]);
  const length = Math.hypot(rise, along);
  const reach = length > 0 ? flame.height / length : 0;
  return {
    base: box.center,
    tip: [
      box.center[0] + wind[0] * reach,
      box.center[1] + rise * reach,
      box.center[2] + wind[2] * reach,
    ],
  };
}

/**
 * The space a body and its flame take up: the body's box and the column of the flame over it.
 * It is where the flame draws its air and leaves its heat and gases, which a flame does along
 * its whole height and not at the fuel's surface.
 */
export function flameBox(flame: Flame, box: Box): Box {
  if (!(flame.power > 0)) return box;
  const width = Math.max(flame.diameter, box.size[0]);
  const depth = Math.max(flame.diameter, box.size[2]);
  return {
    center: [box.center[0], box.center[1] + flame.height / 2, box.center[2]],
    size: [width, box.size[1] + flame.height, depth],
  };
}

function distanceToSegment(p: Vec3, a: Vec3, b: Vec3): number {
  const ab: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ap: Vec3 = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const lengthSquared = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
  const t =
    lengthSquared > 0
      ? Math.min(1, Math.max(0, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / lengthSquared))
      : 0;
  return Math.hypot(ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t);
}

// Points of a flame's axis its radiation is taken to leave from
const AXIS_SAMPLES = 8;

/**
 * How a body stands to another body's flame, from where the two are. The flame is a column
 * as wide as the burning body around its axis: the share of the body inside it is washed by its gases.
 * Its radiation leaves the column's axis in all directions, and the body takes the share its
 * outline covers of the spheres around the points of the axis.
 */
export function flameExposure(flame: Flame, source: Box, target: Box, wind: Vec3): FlameExposure {
  const { base, tip } = flameAxis(flame, source, wind);
  // The column stands on the whole of what burns: a disc of its footprint's area
  const radius = Math.sqrt((source.size[0] * source.size[2]) / Math.PI);
  let inside = 0;
  for (let i = 0; i < SAMPLES; i++) {
    for (let j = 0; j < SAMPLES; j++) {
      for (let k = 0; k < SAMPLES; k++) {
        const p: Vec3 = [
          target.center[0] + ((i + 0.5) / SAMPLES - 0.5) * target.size[0],
          target.center[1] + ((j + 0.5) / SAMPLES - 0.5) * target.size[1],
          target.center[2] + ((k + 0.5) / SAMPLES - 0.5) * target.size[2],
        ];
        if (distanceToSegment(p, base, tip) <= radius) inside++;
      }
    }
  }
  // The column radiates along its whole length: near it, what is low sees the foot of the
  // flame and not its middle. Each stretch of the axis sends its share in all directions
  const [sx, sy, sz] = target.size;
  let view = 0;
  for (let i = 0; i < AXIS_SAMPLES; i++) {
    const t = (i + 0.5) / AXIS_SAMPLES;
    const to: Vec3 = [
      target.center[0] - (base[0] + (tip[0] - base[0]) * t),
      target.center[1] - (base[1] + (tip[1] - base[1]) * t),
      target.center[2] - (base[2] + (tip[2] - base[2]) * t),
    ];
    const away = Math.max(Math.hypot(to[0], to[1], to[2]), 1e-9);
    const distance = Math.max(away, radius);
    // The box's outline seen along `to`: each pair of faces by how squarely it is seen
    const outline =
      (Math.abs(to[0]) * sy * sz + Math.abs(to[1]) * sx * sz + Math.abs(to[2]) * sx * sy) / away;
    view += outline / (4 * Math.PI * distance * distance) / AXIS_SAMPLES;
  }
  return {
    immersed: inside / SAMPLES ** 3,
    // A body can cover no more than the half of the sphere it is on
    view: Math.min(0.5, view),
  };
}

/** A body and the room it takes. */
export interface Placed {
  body: Body;
  box: Box;
  // m its surface stays from what it lies against: a curled leaf rests on a few points
  gap?: number;
}

export interface PlacedContact extends Contact {
  // Indices into the list of placed bodies
  a: number;
  b: number;
}

export interface PlacedExposure extends FlameExposure {
  source: number;
  target: number;
}

// W/(m·K) of the liquid a body carries on it, 0 when it is dry
function liquidConductivity(rules: Rules, body: Body): number {
  if (!(body.liquidVolume > 0)) return 0;
  for (const substance of rules.substances) {
    if (substance.liquid >= 0 && phaseMassOf(body, substance.index, 1) > 0) {
      return substance.def.transport.conductivity.liquid ?? 0;
    }
  }
  return 0;
}

/**
 * Every pair of the bodies that touch, with how much of the smaller one's surface touches.
 * The joint between two surfaces is a gap, and conducts as what fills it does: air, or the
 * liquid on either body.
 */
export function findContacts(rules: Rules, placed: readonly Placed[]): PlacedContact[] {
  const settings = rules.content.contact;
  const contacts: PlacedContact[] = [];
  for (let a = 0; a < placed.length; a++) {
    for (let b = a + 1; b < placed.length; b++) {
      const one = placed[a].body;
      const other = placed[b].body;
      if (!(one.mass > 0) || !(other.mass > 0)) continue;
      const area = touchingArea(placed[a].box, placed[b].box, settings.reach);
      if (!(area > 0)) continue;
      const gap = Math.max(placed[a].gap ?? settings.gap, placed[b].gap ?? settings.gap);
      const filling = Math.max(
        liquidConductivity(rules, one),
        liquidConductivity(rules, other),
        settings.air,
      );
      contacts.push({
        a,
        b,
        share: Math.min(1, area / Math.min(one.area, other.area)),
        conductance: filling / gap,
      });
    }
  }
  return contacts;
}

export interface PlacedCatch {
  // Indices into the list of placed bodies: what drips, and what it lands on
  source: number;
  target: number;
  // Share of the source's footprint that lies over the target, nothing else in between
  share: number;
}

/**
 * What lies under each body: liquid running off it falls straight down and lands on the
 * highest thing below each part of its footprint. A body covered by another one higher up
 * catches only what that one leaves of the footprint (by area, not by where).
 */
export function findCatches(placed: readonly Placed[]): PlacedCatch[] {
  const catches: PlacedCatch[] = [];
  const top = (box: Box) => box.center[1] + box.size[1] / 2;
  for (let source = 0; source < placed.length; source++) {
    const over = placed[source].box;
    const footprint = over.size[0] * over.size[2];
    if (!(placed[source].body.mass > 0) || !(footprint > 0)) continue;
    const below: { target: number; area: number }[] = [];
    for (let target = 0; target < placed.length; target++) {
      const under = placed[target].box;
      if (target === source || !(placed[target].body.mass > 0)) continue;
      // Lower as a whole: two bodies side by side catch nothing of each other
      if (!(top(under) < top(over)) || !(under.center[1] < over.center[1])) continue;
      const span = (k: number) =>
        Math.min(over.center[k] + over.size[k] / 2, under.center[k] + under.size[k] / 2) -
        Math.max(over.center[k] - over.size[k] / 2, under.center[k] - under.size[k] / 2);
      const x = span(0);
      const z = span(2);
      if (x > 0 && z > 0) below.push({ target, area: x * z });
    }
    below.sort((a, b) => top(placed[b.target].box) - top(placed[a.target].box));
    let left = footprint;
    for (const { target, area } of below) {
      const caught = Math.min(area, left);
      if (!(caught > 0)) break;
      catches.push({ source, target, share: caught / footprint });
      left -= caught;
    }
  }
  return catches;
}

/** Every body another body's flame reaches, by gas or by radiation. */
export function findExposures(placed: readonly Placed[], wind: Vec3): PlacedExposure[] {
  const exposures: PlacedExposure[] = [];
  for (let source = 0; source < placed.length; source++) {
    const { flame } = placed[source].body;
    if (!(flame.power > 0)) continue;
    for (let target = 0; target < placed.length; target++) {
      if (target === source || !(placed[target].body.mass > 0)) continue;
      const exposure = flameExposure(flame, placed[source].box, placed[target].box, wind);
      if (exposure.immersed > 0 || exposure.view > 1e-4) {
        exposures.push({ source, target, ...exposure });
      }
    }
  }
  return exposures;
}
