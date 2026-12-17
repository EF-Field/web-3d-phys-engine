import { Physics } from '@physics';
import { SpatialGrid } from '@ecs/core/spatial/SpatialGrid';
import { nearPairs } from './nearPairs';
import { phaseMassOf, type Body } from './body';
import type { Flame, FlameExposure } from './flame';
import type { Contact } from './contact';
import type { Fire } from './fire';
import type { Rules } from './rules';

export type Vec3 = [number, number, number];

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
  const rise = Math.sqrt(Physics.const.GRAVITY * flame.height);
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
export function flameBox(flame: Pick<Flame, 'diameter' | 'height'>, box: Box): Box {
  if (!(flame.height > 0)) return box;
  const width = Math.max(flame.diameter, box.size[0]);
  const depth = Math.max(flame.diameter, box.size[2]);
  return {
    center: [box.center[0], box.center[1] + flame.height / 2, box.center[2]],
    size: [width, box.size[1] + flame.height, depth],
  };
}

/** m from a point to the nearest of a segment. */
export function distanceToSegment(p: Vec3, a: Vec3, b: Vec3): number {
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
  // Coarse probe: a body whose every point lies further from the axis than the column is wide
  // has none of its samples in it
  const around = Math.hypot(target.size[0], target.size[1], target.size[2]) / 2;
  const washed = distanceToSegment(target.center, base, tip) <= radius + around;
  for (let i = 0; washed && i < SAMPLES; i++) {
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
  // The fire's index, and the body's among the placed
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
export function findContacts(
  rules: Rules,
  placed: readonly Placed[],
  grid?: SpatialGrid,
): PlacedContact[] {
  const settings = rules.content.contact;
  const contacts: PlacedContact[] = [];
  const boxes = placed.map((item) => item.box);
  nearPairs(
    boxes,
    settings.reach,
    settings.reach,
    (a, b) => {
      const one = placed[a].body;
      const other = placed[b].body;
      if (!(one.mass > 0) || !(other.mass > 0)) return;
      const area = touchingArea(placed[a].box, placed[b].box, settings.reach);
      if (!(area > 0)) return;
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
    },
    grid,
  );
  return contacts;
}

export interface PlacedSight {
  // Indices into the list of placed bodies
  a: number;
  b: number;
  // m²: the surface of one times the share of its radiation that falls on the other, which is
  // the same from either side
  area: number;
  // m between the two surfaces
  gap: number;
}

// Points per axis a face is sampled at, at most, to find how much of what it sends falls on
// another
const FACE_SAMPLES = 4;
// Two bodies see each other when what they exchange radiation over is at least this share of
// the smaller one's surface: less is lost in what each gives its surroundings
const SIGHT_FAINT = 1e-3;

/**
 * Share of what a point of a surface sends out that falls on a rectangle parallel to the
 * surface, `distance` away, with one corner straight over the point and sides `u` and `v`.
 */
function cornerView(u: number, v: number, distance: number): number {
  const sign = Math.sign(u) * Math.sign(v);
  if (sign === 0) return 0;
  const x = Math.abs(u);
  const y = Math.abs(v);
  const p = Math.hypot(x, distance);
  const q = Math.hypot(y, distance);
  return (sign * ((x / p) * Math.atan(y / p) + (y / q) * Math.atan(x / q))) / (2 * Math.PI);
}

/**
 * The areas findSights worked out between pairs of boxes, kept from one search to the next:
 * two bodies that have not moved or changed size see each other over the same area, and most
 * of a search's work is that area. A pair is known by its two bodies.
 */
export class SightMemo {
  private readonly ids = new WeakMap<Body, number>();
  private made = 0;
  // By pair: the two boxes the area was worked out for (12 numbers), the area, the search
  // that last asked for it
  private readonly pairs = new Map<number, Float64Array>();
  private search = 0;

  begin(): void {
    this.search++;
    // Pairs no search has asked for in a while are of bodies gone or moved apart
    if (this.search % 256 !== 0) return;
    for (const [key, entry] of this.pairs) {
      if (entry[13] < this.search - 256) this.pairs.delete(key);
    }
  }

  areaOf(a: Placed, b: Placed): number | undefined {
    const entry = this.pairs.get(this.key(a, b));
    if (!entry) return undefined;
    for (let k = 0; k < 3; k++) {
      if (
        entry[k] !== a.box.center[k] ||
        entry[3 + k] !== a.box.size[k] ||
        entry[6 + k] !== b.box.center[k] ||
        entry[9 + k] !== b.box.size[k]
      ) {
        return undefined;
      }
    }
    entry[13] = this.search;
    return entry[12];
  }

  keep(a: Placed, b: Placed, area: number): void {
    const key = this.key(a, b);
    let entry = this.pairs.get(key);
    if (!entry) this.pairs.set(key, (entry = new Float64Array(14)));
    for (let k = 0; k < 3; k++) {
      entry[k] = a.box.center[k];
      entry[3 + k] = a.box.size[k];
      entry[6 + k] = b.box.center[k];
      entry[9 + k] = b.box.size[k];
    }
    entry[12] = area;
    entry[13] = this.search;
  }

  private key(a: Placed, b: Placed): number {
    return this.id(a.body) * 0x4000000 + this.id(b.body);
  }

  private id(body: Body): number {
    let id = this.ids.get(body);
    if (id === undefined) this.ids.set(body, (id = ++this.made));
    return id;
  }
}

/**
 * Every pair of the bodies that see each other, with the area they exchange radiation over.
 * Two boxes see each other by the faces they turn to each other along the axis that separates
 * them most. A face has no more to give than its own area, and what is nearer takes it first:
 * a leaf in a heap sees the leaves next to it and not the ones behind them.
 */
export function findSights(
  placed: readonly Placed[],
  memo?: SightMemo,
  grid?: SpatialGrid,
): PlacedSight[] {
  memo?.begin();
  const found: { sight: PlacedSight; gap: number; faces: [number, number] }[] = [];
  const left = new Float64Array(placed.length * 6);
  placed.forEach(({ box }, index) => {
    for (let k = 0; k < 3; k++) {
      const face = box.size[(k + 1) % 3] * box.size[(k + 2) % 3];
      left[index * 6 + k * 2] = face;
      left[index * 6 + k * 2 + 1] = face;
    }
  });
  // No pair further apart than this exchanges more than the faint share: by the coarse probe
  // below, with the largest faces there are and the smallest surface
  let sideFace = 0;
  let topFace = 0;
  let least = Infinity;
  for (const { box, body } of placed) {
    if (!(body.mass > 0)) continue;
    const [x, y, z] = box.size;
    sideFace = Math.max(sideFace, x * y, z * y);
    topFace = Math.max(topFace, x * z);
    least = Math.min(least, body.area);
  }
  const reach = (face: number): number =>
    least > 0 ? face / Math.sqrt(Math.PI * SIGHT_FAINT * least) : Infinity;
  nearPairs(
    placed.map((item) => item.box),
    reach(sideFace),
    reach(topFace),
    (a, b) => {
      if (!(placed[a].body.mass > 0) || !(placed[b].body.mass > 0)) return;
      const one = placed[a].box;
      const other = placed[b].box;
      let axis = 0;
      let widest = -Infinity;
      for (let k = 0; k < 3; k++) {
        const gap = Math.abs(one.center[k] - other.center[k]) - (one.size[k] + other.size[k]) / 2;
        if (gap > widest) {
          widest = gap;
          axis = k;
        }
      }
      const u = (axis + 1) % 3;
      const v = (axis + 2) % 3;
      // From the smaller face: it is the one the samples cover best
      const [from, to] =
        one.size[u] * one.size[v] <= other.size[u] * other.size[v] ? [one, other] : [other, one];
      const face = from.size[u] * from.size[v];
      const facing = to.size[u] * to.size[v];
      if (!(face > 0) || !(facing > 0)) return;
      const distance = Math.max(widest, 1e-9);
      const faint = SIGHT_FAINT * Math.min(placed[a].body.area, placed[b].body.area);
      // Coarse probe: no point of a face sends another face more than its area over π d²
      if (Math.min(face, (face * facing) / (Math.PI * distance * distance)) < faint) return;
      let area = memo?.areaOf(placed[a], placed[b]);
      if (area === undefined) {
        let share = 0;
        // A face far away beside its own width sends the same from every point of it
        const samples = Math.max(
          1,
          Math.min(
            FACE_SAMPLES,
            Math.ceil((FACE_SAMPLES * Math.max(from.size[u], from.size[v])) / distance),
          ),
        );
        for (let i = 0; i < samples; i++) {
          for (let j = 0; j < samples; j++) {
            const pu = from.center[u] + ((i + 0.5) / samples - 0.5) * from.size[u];
            const pv = from.center[v] + ((j + 0.5) / samples - 0.5) * from.size[v];
            const u0 = to.center[u] - to.size[u] / 2 - pu;
            const u1 = u0 + to.size[u];
            const v0 = to.center[v] - to.size[v] / 2 - pv;
            const v1 = v0 + to.size[v];
            share +=
              cornerView(u1, v1, distance) -
              cornerView(u0, v1, distance) -
              cornerView(u1, v0, distance) +
              cornerView(u0, v0, distance);
          }
        }
        area = (face * share) / samples ** 2;
        memo?.keep(placed[a], placed[b], area);
      }
      if (!(area > 0) || area < faint) return;
      const aSide = one.center[axis] < other.center[axis] ? 1 : 0;
      found.push({
        sight: { a, b, area, gap: Math.max(widest, placed[a].gap ?? 0, placed[b].gap ?? 0) },
        gap: widest,
        faces: [a * 6 + axis * 2 + aSide, b * 6 + axis * 2 + (1 - aSide)],
      });
    },
    grid,
  );
  found.sort((x, y) => x.gap - y.gap);
  const sights: PlacedSight[] = [];
  for (const { sight, faces } of found) {
    sight.area = Math.min(sight.area, left[faces[0]], left[faces[1]]);
    if (!(sight.area > 0)) continue;
    left[faces[0]] -= sight.area;
    left[faces[1]] -= sight.area;
    sights.push(sight);
  }
  return sights;
}

// Columns along a side of the ground a scene's bodies stand on, at least, in findCatches' grid
const CATCH_COLUMNS = 64;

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
export function findCatches(
  placed: readonly Placed[],
  grid = new SpatialGrid(1, { planar: true }),
): PlacedCatch[] {
  const catches: PlacedCatch[] = [];
  const top = (box: Box) => box.center[1] + box.size[1] / 2;
  // Columns about as wide as a body's footprint, never so narrow that one wide body (a floor)
  // covers more than CATCH_COLUMNS of them along a side
  let sides = 0;
  let low = Infinity;
  let high = -Infinity;
  for (const { box } of placed) {
    sides += Math.max(box.size[0], box.size[2]);
    for (const k of [0, 2]) {
      low = Math.min(low, box.center[k] - box.size[k] / 2);
      high = Math.max(high, box.center[k] + box.size[k] / 2);
    }
  }
  const column = Math.max(sides / Math.max(placed.length, 1), (high - low) / CATCH_COLUMNS, 1e-6);
  grid.begin(column);
  placed.forEach(({ box, body }, index) => {
    if (!(body.mass > 0)) return;
    const { center: c, size } = box;
    grid.insertBox(
      index,
      c[0] - size[0] / 2,
      0,
      c[2] - size[2] / 2,
      c[0] + size[0] / 2,
      0,
      c[2] + size[2] / 2,
    );
  });
  grid.end();
  const candidates: number[] = [];
  for (let source = 0; source < placed.length; source++) {
    const over = placed[source].box;
    const footprint = over.size[0] * over.size[2];
    if (!(placed[source].body.mass > 0) || !(footprint > 0)) continue;
    candidates.length = 0;
    grid.within(
      over.center[0] - over.size[0] / 2,
      0,
      over.center[2] - over.size[2] / 2,
      over.center[0] + over.size[0] / 2,
      0,
      over.center[2] + over.size[2] / 2,
      (target) => candidates.push(target),
    );
    candidates.sort((a, b) => a - b);
    const below: { target: number; area: number }[] = [];
    for (const target of candidates) {
      const under = placed[target].box;
      if (target === source) continue;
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

// A flame reaches a body by radiation when the body takes more than this share of it
const FAINT_VIEW = 1e-4;

/**
 * Every body of `targets` a fire reaches, by gas or by radiation: `source` is the fire's index. A fire of
 * one flame does not reach the body it burns on, which its flame feeds where it burns; the
 * bodies of a fire of several are reached by the fire they stand in.
 */
export function findExposures(
  placed: readonly Placed[],
  fires: readonly Fire[],
  wind: Vec3,
  targets: readonly number[] = placed.map((_, index) => index),
): PlacedExposure[] {
  const exposures: PlacedExposure[] = [];
  fires.forEach(({ flame, box: from, members }, source) => {
    const alone = members.length === 1 ? members[0] : -1;
    const { base, tip } = flameAxis(flame, from, wind);
    const radius = Math.sqrt((from.size[0] * from.size[2]) / Math.PI);
    for (const target of targets) {
      if (target === alone || !(placed[target].body.mass > 0)) continue;
      // Coarse probe, by what flameExposure works out: no point of the axis is nearer than the
      // body's middle is to the axis, and a box shows no more outline than its three faces
      // squared and summed. A body too far for the gases whose bound falls short is not reached
      const { center, size } = placed[target].box;
      const away = distanceToSegment(center, base, tip);
      if (away > radius + Math.hypot(size[0], size[1], size[2]) / 2) {
        const outline = Math.hypot(size[1] * size[2], size[0] * size[2], size[0] * size[1]);
        const nearest = Math.max(away, radius);
        if (outline / (4 * Math.PI * nearest * nearest) <= FAINT_VIEW) continue;
      }
      const exposure = flameExposure(flame, from, placed[target].box, wind);
      if (exposure.immersed > 0 || exposure.view > FAINT_VIEW) {
        exposures.push({ source, target, ...exposure });
      }
    }
  });
  washOnce(exposures, placed.length);
  return exposures;
}

/**
 * A surface stands in one gas at a time: where the columns of several flames take in the same
 * body, each has its part of it, and the parts make up no more than the whole. The exposures are
 * all there are of their targets, of `count` placed bodies.
 */
export function washOnce(exposures: readonly PlacedExposure[], count: number): void {
  const washed = new Float64Array(count);
  for (const exposure of exposures) washed[exposure.target] += exposure.immersed;
  for (const exposure of exposures) {
    if (washed[exposure.target] > 1) exposure.immersed /= washed[exposure.target];
  }
}
