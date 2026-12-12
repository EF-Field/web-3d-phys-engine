import { quat, vec3 } from 'gl-matrix';
import type { Point, Vec3 } from '../vec';

/** A unit quaternion, x, y, z, w. */
export type Quat = [number, number, number, number];

/**
 * A solid about the origin of its own frame: a box `size` across about it; a sector of a
 * cylinder standing on it `height` tall, between `inner` and `radius` round, `angle` radians wide
 * about its forward (+z) when given; a ball `radius` round about it.
 */
export type Solid =
  | { kind: 'box'; size: Vec3 }
  | { kind: 'sector'; radius: number; inner: number; height: number; angle?: number }
  | { kind: 'ball'; radius: number };

/** A solid placed at `at` and turned by `rotation` in its compound's frame. */
export interface Part {
  at: Vec3;
  rotation: Quat;
  solid: Solid;
}

/**
 * Solids placed in a frame of their own, itself placed at `at` and turned by `rotation`: the
 * space any of them holds. What a hit's volumes on a character are, as it stands.
 */
export interface Compound {
  kind: 'compound';
  at: Vec3;
  rotation: Quat;
  parts: Part[];
}

/**
 * The space the compound fills, its solids' volumes summed: a compound whose solids overlap holds
 * less.
 */
export function measure(compound: Compound): number {
  let sum = 0;
  for (const { solid } of compound.parts) {
    switch (solid.kind) {
      case 'box':
        sum += solid.size[0] * solid.size[1] * solid.size[2];
        break;
      case 'sector':
        sum +=
          ((solid.angle ?? 2 * Math.PI) / 2) *
          (solid.radius ** 2 - solid.inner ** 2) *
          solid.height;
        break;
      case 'ball':
        sum += (4 / 3) * Math.PI * solid.radius ** 3;
        break;
    }
  }
  return sum;
}

/** Its least extent across: its thinnest solid's. */
export function thinnest(compound: Compound): number {
  let least = Infinity;
  for (const { solid } of compound.parts) {
    const across =
      solid.kind === 'box'
        ? Math.min(...solid.size)
        : solid.kind === 'sector'
          ? Math.min(solid.radius - solid.inner, solid.height)
          : 2 * solid.radius;
    least = Math.min(least, across);
  }
  return least;
}

/** The compound in another frame of the same orientation: p becomes (p − `origin`) / `unit`. */
export function rescale(compound: Compound, origin: Point, unit: number): Compound {
  return {
    kind: 'compound',
    at: [
      (compound.at[0] - origin[0]) / unit,
      (compound.at[1] - origin[1]) / unit,
      (compound.at[2] - origin[2]) / unit,
    ],
    rotation: compound.rotation,
    parts: compound.parts.map(({ at, rotation, solid }): Part => ({
      at: [at[0] / unit, at[1] / unit, at[2] / unit],
      rotation,
      solid:
        solid.kind === 'box'
          ? {
              kind: 'box',
              size: [solid.size[0] / unit, solid.size[1] / unit, solid.size[2] / unit],
            }
          : solid.kind === 'sector'
            ? {
                ...solid,
                radius: solid.radius / unit,
                inner: solid.inner / unit,
                height: solid.height / unit,
              }
            : { kind: 'ball', radius: solid.radius / unit },
    })),
  };
}

const local = vec3.create();
const turn = quat.create();

// `p` in the frame of `part` of `compound`, into `local`
function localOf(compound: Compound, part: Part, p: Point): vec3 {
  vec3.set(local, p[0] - compound.at[0], p[1] - compound.at[1], p[2] - compound.at[2]);
  quat.invert(turn, compound.rotation);
  vec3.transformQuat(local, local, turn);
  vec3.sub(local, local, part.at);
  quat.invert(turn, part.rotation);
  return vec3.transformQuat(local, local, turn);
}

function solidContains(solid: Solid, p: vec3): boolean {
  switch (solid.kind) {
    case 'box':
      return (
        Math.abs(p[0]) <= solid.size[0] / 2 &&
        Math.abs(p[1]) <= solid.size[1] / 2 &&
        Math.abs(p[2]) <= solid.size[2] / 2
      );
    case 'sector': {
      if (p[1] < 0 || p[1] > solid.height) return false;
      const round = Math.hypot(p[0], p[2]);
      if (round > solid.radius || round < solid.inner) return false;
      return solid.angle === undefined || Math.abs(Math.atan2(p[0], p[2])) <= solid.angle / 2;
    }
    case 'ball':
      return vec3.length(p) <= solid.radius;
  }
}

/** Whether `p` lies within any of the compound's solids. */
export function contains(compound: Compound, p: Point): boolean {
  return compound.parts.some((part) => solidContains(part.solid, localOf(compound, part, p)));
}

// The corners of the box a solid lies in, in its own frame
function cornersOf(solid: Solid): Vec3[] {
  const [low, high]: [Vec3, Vec3] =
    solid.kind === 'box'
      ? [
          [-solid.size[0] / 2, -solid.size[1] / 2, -solid.size[2] / 2],
          [solid.size[0] / 2, solid.size[1] / 2, solid.size[2] / 2],
        ]
      : solid.kind === 'sector'
        ? [
            [-solid.radius, 0, -solid.radius],
            [solid.radius, solid.height, solid.radius],
          ]
        : [
            [-solid.radius, -solid.radius, -solid.radius],
            [solid.radius, solid.radius, solid.radius],
          ];
  const corners: Vec3[] = [];
  for (let k = 0; k < 8; k++) {
    corners.push([k & 1 ? high[0] : low[0], k & 2 ? high[1] : low[1], k & 4 ? high[2] : low[2]]);
  }
  return corners;
}

/** The axis-aligned box the compound lies in: its low and high corners. */
export function bounds(compound: Compound): [Vec3, Vec3] {
  const low: Vec3 = [Infinity, Infinity, Infinity];
  const high: Vec3 = [-Infinity, -Infinity, -Infinity];
  const p = vec3.create();
  for (const part of compound.parts) {
    for (const corner of cornersOf(part.solid)) {
      vec3.transformQuat(p, corner, part.rotation);
      vec3.add(p, p, part.at);
      vec3.transformQuat(p, p, compound.rotation);
      vec3.add(p, p, compound.at);
      for (let k = 0; k < 3; k++) {
        low[k] = Math.min(low[k], p[k]);
        high[k] = Math.max(high[k], p[k]);
      }
    }
  }
  return [low, high];
}

/**
 * The compound with every solid grown by `by` on every side: a ball `by` across reaches into it
 * where its center lies in this one (but for corners, rims and a sector's edges, which it rounds
 * off less than they reach).
 */
export function inflate(compound: Compound, by: number): Compound {
  return {
    ...compound,
    parts: compound.parts.map((part): Part => {
      const { solid } = part;
      switch (solid.kind) {
        case 'box':
          return {
            ...part,
            solid: {
              kind: 'box',
              size: [solid.size[0] + 2 * by, solid.size[1] + 2 * by, solid.size[2] + 2 * by],
            },
          };
        case 'sector': {
          // Its foot moves down by `by` in its own frame
          const down = vec3.transformQuat(vec3.create(), [0, -by, 0], part.rotation);
          return {
            at: [part.at[0] + down[0], part.at[1] + down[1], part.at[2] + down[2]],
            rotation: part.rotation,
            solid: {
              ...solid,
              radius: solid.radius + by,
              inner: Math.max(0, solid.inner - by),
              height: solid.height + 2 * by,
            },
          };
        }
        case 'ball':
          return { ...part, solid: { kind: 'ball', radius: solid.radius + by } };
      }
    }),
  };
}
