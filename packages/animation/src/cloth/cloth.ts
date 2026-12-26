import type { AnimatedModel } from '../rig';
import { nodePaths, restWorldMatrices } from '../rig';

/**
 * Bone cloth: chains of the skeleton's own bones that a solver moves on top of the animated
 * pose (hair, skirts, ribbons, tails). Every bone of a chain is a particle; a chain's root
 * particles are anchored to their animated pose, the others hang from their parent particle.
 * The rig is static data bound to a model's hierarchy; the simulation state lives with whoever
 * runs the solver.
 *
 * The particles are ordered by depth, so the particles of one depth (a level) form a contiguous
 * range: a level reads only its parent level, and a solver can move a whole level at once.
 */

export const CLOTH_SHAPE_SPHERE = 0;
export const CLOTH_SHAPE_CAPSULE = 1;
export const CLOTH_SHAPE_PLANE = 2;

// cloth.json as the cook writes it; every point is in the frame of the node it names, at rest
export interface ClothJson {
  schemaVersion: 1;
  colliders: ClothColliderJson[];
  cloths: ClothChainJson[];
}

export type ClothColliderJson =
  | { node: string; shape: 'capsule'; a: number[]; b: number[]; ra: number; rb: number }
  | { node: string; shape: 'sphere'; a: number[]; ra: number }
  | { node: string; shape: 'plane'; a: number[]; n: number[] };

export interface ClothChainJson {
  name: string;
  nodes: string[];
  parents: number[];
  radius: number[];
  gravity?: number[];
  gravityDirection: number[];
  drag?: number[];
  maxVelocity?: number;
  worldMove: number[];
  worldRotation: number[];
  maxMoveSpeed: number;
  maxRotationSpeed: number; // degrees per second
  stiffness: number[];
  clampDistance?: [number, number];
  restore?: number[];
  clampAngle?: number[]; // degrees
  averageRotation: boolean;
  collision: boolean;
  friction: number;
  colliders: number[];
  resetTeleport?: { distance: number; rotation: number };
  blendWeight: number;
  // How the chain takes the scene's wind: the share of the wind's velocity its air moves at, how
  // far gusts vary that speed (0..1), and how much all its particles gust together (1: as one)
  wind?: { influence: number; randomScale: number; synchronization: number };
  // Pairs of its nodes (indices into `nodes`) held side by side: the garment's bones across its
  // chains (weaveCloth), which may draw together but not apart
  links?: [number, number][];
}

export interface ClothChainSettings {
  name: string;
  gravityDirection: [number, number, number]; // world space, unit
  maxVelocity: number; // Infinity when unlimited
  maxMoveSpeed: number;
  maxRotationSpeed: number; // radians per second
  clampMin: number; // bone length ratio limits; [0, Infinity] when unclamped
  clampMax: number;
  friction: number;
  averageRotation: boolean;
  blendWeight: number;
  windInfluence: number; // 0 without wind data
  windRandomScale: number;
  windSynchronization: number;
  colliders: Uint32Array; // indices into ClothRig.colliders; empty without collision
}

export interface ClothColliders {
  count: number;
  node: Int32Array;
  shape: Uint8Array;
  // In the node's frame: sphere centre / capsule start / plane point
  a: Float32Array;
  // Capsule end / plane normal
  b: Float32Array;
  radiusA: Float32Array;
  radiusB: Float32Array;
}

export interface ClothRig {
  particleCount: number;
  // Level L is particles [levels[L], levels[L + 1]); level 0 holds the anchored roots
  levels: Uint32Array;
  node: Int32Array;
  parent: Int32Array; // particle index, -1 for an anchored particle
  cloth: Uint32Array;
  // Per particle: its child particles are children[childStart, childStart + childCount)
  childStart: Uint32Array;
  childCount: Uint32Array;
  children: Uint32Array;
  radius: Float32Array;
  gravity: Float32Array; // m/s² along the cloth's gravity direction
  drag: Float32Array; // velocity lost per 1/90 s
  restore: Float32Array; // share of the way back to the animated pose per 1/90 s
  clampAngle: Float32Array; // radians from the animated direction; negative when unclamped
  worldMove: Float32Array; // share of the character's movement the particle lags behind
  worldRotation: Float32Array;
  stiffness: Float32Array; // share of a bone length error corrected per step
  // Particle pairs held side by side (ClothChainJson.links), two per link, grouped so that no
  // two links of a group share a particle: group g is links [linkGroups[g], linkGroups[g + 1])
  links: Uint32Array;
  linkGroups: Uint32Array;
  cloths: ClothChainSettings[];
  colliders: ClothColliders;
  // How deep each particle, and the bone from its parent, already sit in each collider of its
  // chain in the model's rest pose, as authored: that overlap is the garment's shape, not a
  // contact, so the collider takes it off the radii. For the chain's k-th collider,
  // `colliderSlack[(slackStart[i] + k) * 2]` is the particle's, `+ 1` its bone's
  slackStart: Uint32Array;
  colliderSlack: Float32Array;
  // The character moving farther than this in one frame (or turning more) restarts the
  // simulation from the animated pose; Infinity when no chain asks for it
  teleportDistance: number;
  teleportRotation: number; // radians
}

const DEG = Math.PI / 180;

function readColliders(json: ClothJson, nodeOf: (path: string) => number): ClothColliders {
  const count = json.colliders.length;
  const out: ClothColliders = {
    count,
    node: new Int32Array(count),
    shape: new Uint8Array(count),
    a: new Float32Array(count * 3),
    b: new Float32Array(count * 3),
    radiusA: new Float32Array(count),
    radiusB: new Float32Array(count),
  };
  json.colliders.forEach((collider, i) => {
    out.node[i] = nodeOf(collider.node);
    out.a.set(collider.a, i * 3);
    if (collider.shape === 'capsule') {
      out.shape[i] = CLOTH_SHAPE_CAPSULE;
      out.b.set(collider.b, i * 3);
      out.radiusA[i] = collider.ra;
      out.radiusB[i] = collider.rb;
    } else if (collider.shape === 'sphere') {
      out.shape[i] = CLOTH_SHAPE_SPHERE;
      out.b.set(collider.a, i * 3);
      out.radiusA[i] = out.radiusB[i] = collider.ra;
    } else {
      out.shape[i] = CLOTH_SHAPE_PLANE;
      out.b.set(collider.n, i * 3);
    }
  });
  return out;
}

type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const lerp = (a: V3, b: V3, t: number): V3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

// Parameters (s on p0-p1, t on q0-q1) of the two segments' closest points
function closestSegmentParams(p0: V3, p1: V3, q0: V3, q1: V3): [number, number] {
  const d1 = sub(p1, p0);
  const d2 = sub(q1, q0);
  const r = sub(p0, q0);
  const a = dot(d1, d1);
  const e = dot(d2, d2);
  const f = dot(d2, r);
  if (a <= 1e-12 && e <= 1e-12) return [0, 0];
  if (a <= 1e-12) return [0, clamp01(f / e)];
  const c = dot(d1, r);
  if (e <= 1e-12) return [clamp01(-c / a), 0];
  const b = dot(d1, d2);
  const denom = a * e - b * b;
  let s = denom > 1e-12 ? clamp01((b * f - c * e) / denom) : 0;
  let t = (b * s + f) / e;
  if (t < 0) {
    t = 0;
    s = clamp01(-c / a);
  } else if (t > 1) {
    t = 1;
    s = clamp01((b - c) / a);
  }
  return [s, t];
}

// How far the segment p0-p1 (radii r0, r1; a point when p0 = p1) reaches into collider c,
// packed as poseClothColliders writes it; 0 when clear
function colliderDepth(
  p0: V3,
  r0: number,
  p1: V3,
  r1: number,
  shapes: Float32Array,
  c: number,
  shape: number,
): number {
  const o = c * 8;
  const a: V3 = [shapes[o], shapes[o + 1], shapes[o + 2]];
  const b: V3 = [shapes[o + 4], shapes[o + 5], shapes[o + 6]];
  if (shape === CLOTH_SHAPE_PLANE) {
    return Math.max(0, r0 - dot(sub(p0, a), b), r1 - dot(sub(p1, a), b));
  }
  const q1 = shape === CLOTH_SHAPE_CAPSULE ? b : a;
  const [s, t] = closestSegmentParams(p0, p1, a, q1);
  const away = sub(lerp(p0, p1, s), lerp(a, q1, t));
  const reach = shapes[o + 3] + (shapes[o + 7] - shapes[o + 3]) * t + r0 + (r1 - r0) * s;
  return Math.max(0, reach - Math.sqrt(dot(away, away)));
}

function restColliderSlack(rig: ClothRig, model: AnimatedModel): void {
  const rest = restWorldMatrices(model);
  const shapes = new Float32Array(rig.colliders.count * 8);
  poseClothColliders(rig, rest, shapes);
  let total = 0;
  for (let i = 0; i < rig.particleCount; i++) {
    rig.slackStart[i] = total;
    total += rig.cloths[rig.cloth[i]].colliders.length;
  }
  rig.colliderSlack = new Float32Array(total * 2);
  const at = (i: number): V3 => {
    const o = rig.node[i] * 16 + 12;
    return [rest[o], rest[o + 1], rest[o + 2]];
  };
  for (let i = 0; i < rig.particleCount; i++) {
    const p = at(i);
    const parent = rig.parent[i];
    rig.cloths[rig.cloth[i]].colliders.forEach((c, k) => {
      const shape = rig.colliders.shape[c];
      const o = (rig.slackStart[i] + k) * 2;
      const r = rig.radius[i];
      rig.colliderSlack[o] = colliderDepth(p, r, p, r, shapes, c, shape);
      if (parent >= 0) {
        rig.colliderSlack[o + 1] = colliderDepth(
          at(parent),
          rig.radius[parent],
          p,
          r,
          shapes,
          c,
          shape,
        );
      }
    });
  }
}

// The chains' links as particle pairs, greedily grouped so a group's links touch disjoint
// particles and a solver can project a whole group at once
function readLinks(
  rig: ClothRig,
  json: ClothJson,
  sources: { chain: number; local: number }[],
  sortedOf: Int32Array,
): void {
  const flatOf = new Map<string, number>();
  sources.forEach((s, flat) => flatOf.set(`${s.chain}|${s.local}`, flat));
  const pairs: [number, number][] = [];
  json.cloths.forEach((chain, c) => {
    for (const [i, j] of chain.links ?? []) {
      pairs.push([sortedOf[flatOf.get(`${c}|${i}`)!], sortedOf[flatOf.get(`${c}|${j}`)!]]);
    }
  });
  const groups: [number, number][][] = [];
  const used: Set<number>[] = [];
  for (const pair of pairs) {
    let g = used.findIndex((set) => !set.has(pair[0]) && !set.has(pair[1]));
    if (g < 0) {
      g = groups.length;
      groups.push([]);
      used.push(new Set());
    }
    groups[g].push(pair);
    used[g].add(pair[0]).add(pair[1]);
  }
  rig.links = Uint32Array.from(groups.flat(2));
  rig.linkGroups = new Uint32Array(groups.length + 1);
  groups.forEach((group, g) => (rig.linkGroups[g + 1] = rig.linkGroups[g] + group.length));
}

/** Build a model's cloth rig from cloth.json; the model must carry its node hierarchy. */
export function readClothRig(model: AnimatedModel, json: ClothJson): ClothRig {
  if (!model.nodes || !model.roots)
    throw new Error('readClothRig: the model carries no node hierarchy');
  const paths = nodePaths(model.nodes, model.roots);
  // A derived node (weaveCloth's) sits outside the hierarchy: the chains name it by name
  for (const d of model.derivedNodes ?? []) paths.set(model.nodes[d.node].name, d.node);
  const nodeOf = (path: string) => {
    const node = paths.get(path);
    if (node === undefined) throw new Error(`readClothRig: no node ${path} on the model`);
    return node;
  };

  // Flatten every chain's particles, then order them by depth (stable: chain order within a level)
  interface Source {
    chain: number;
    local: number;
    node: number;
    parent: number; // flattened index
    depth: number;
  }
  const sources: Source[] = [];
  json.cloths.forEach((chain, c) => {
    const base = sources.length;
    // The chains may list a particle before its parent
    const depth: number[] = [];
    const depthOf = (i: number, seen = 0): number => {
      if (seen > chain.nodes.length) throw new Error(`readClothRig: ${chain.name} has a cycle`);
      const parent = chain.parents[i];
      return (depth[i] ??= parent < 0 ? 0 : depthOf(parent, seen + 1) + 1);
    };
    chain.nodes.forEach((path, i) => {
      const parent = chain.parents[i];
      depthOf(i);
      sources.push({
        chain: c,
        local: i,
        node: nodeOf(path),
        parent: parent < 0 ? -1 : base + parent,
        depth: depth[i],
      });
    });
  });
  const order = sources
    .map((_, i) => i)
    .sort((x, y) => sources[x].depth - sources[y].depth || x - y);
  const sortedOf = new Int32Array(sources.length);
  order.forEach((flat, sorted) => (sortedOf[flat] = sorted));

  const n = sources.length;
  const maxDepth = n > 0 ? sources[order[n - 1]].depth : -1;
  const levels = new Uint32Array(maxDepth + 2);
  for (const s of sources) levels[s.depth + 1]++;
  for (let l = 1; l < levels.length; l++) levels[l] += levels[l - 1];

  const rig: ClothRig = {
    particleCount: n,
    levels,
    node: new Int32Array(n),
    parent: new Int32Array(n),
    cloth: new Uint32Array(n),
    childStart: new Uint32Array(n),
    childCount: new Uint32Array(n),
    children: new Uint32Array(Math.max(0, n - (levels[1] ?? 0))),
    radius: new Float32Array(n),
    gravity: new Float32Array(n),
    drag: new Float32Array(n),
    restore: new Float32Array(n),
    clampAngle: new Float32Array(n),
    worldMove: new Float32Array(n),
    worldRotation: new Float32Array(n),
    stiffness: new Float32Array(n),
    links: new Uint32Array(0),
    linkGroups: new Uint32Array(1),
    cloths: [],
    colliders: readColliders(json, nodeOf),
    slackStart: new Uint32Array(n),
    colliderSlack: new Float32Array(0),
    teleportDistance: Infinity,
    teleportRotation: Infinity,
  };

  order.forEach((flat, i) => {
    const s = sources[flat];
    const chain = json.cloths[s.chain];
    rig.node[i] = s.node;
    rig.parent[i] = s.parent < 0 ? -1 : sortedOf[s.parent];
    rig.cloth[i] = s.chain;
    rig.radius[i] = chain.radius[s.local];
    rig.gravity[i] = chain.gravity?.[s.local] ?? 0;
    rig.drag[i] = chain.drag?.[s.local] ?? 0;
    rig.restore[i] = chain.restore?.[s.local] ?? 0;
    rig.clampAngle[i] = chain.clampAngle ? chain.clampAngle[s.local] * DEG : -1;
    rig.worldMove[i] = chain.worldMove[s.local];
    rig.worldRotation[i] = chain.worldRotation[s.local];
    rig.stiffness[i] = chain.stiffness[s.local];
  });

  // Children grouped per parent, in particle order
  for (let i = 0; i < n; i++) if (rig.parent[i] >= 0) rig.childCount[rig.parent[i]]++;
  for (let i = 1; i < n; i++) rig.childStart[i] = rig.childStart[i - 1] + rig.childCount[i - 1];
  const filled = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const p = rig.parent[i];
    if (p >= 0) rig.children[rig.childStart[p] + filled[p]++] = i;
  }

  readLinks(rig, json, sources, sortedOf);

  rig.cloths = json.cloths.map((chain) => {
    const g = chain.gravityDirection;
    const length = Math.hypot(g[0], g[1], g[2]) || 1;
    if (chain.resetTeleport) {
      rig.teleportDistance = Math.min(rig.teleportDistance, chain.resetTeleport.distance);
      rig.teleportRotation = Math.min(rig.teleportRotation, chain.resetTeleport.rotation * DEG);
    }
    return {
      name: chain.name,
      gravityDirection: [g[0] / length, g[1] / length, g[2] / length],
      maxVelocity: chain.maxVelocity ?? Infinity,
      maxMoveSpeed: chain.maxMoveSpeed,
      maxRotationSpeed: chain.maxRotationSpeed * DEG,
      clampMin: chain.clampDistance?.[0] ?? 0,
      clampMax: chain.clampDistance?.[1] ?? Infinity,
      friction: chain.friction,
      averageRotation: chain.averageRotation,
      blendWeight: chain.blendWeight,
      windInfluence: chain.wind?.influence ?? 0,
      windRandomScale: chain.wind?.randomScale ?? 0,
      windSynchronization: chain.wind?.synchronization ?? 0,
      colliders: Uint32Array.from(chain.collision ? chain.colliders : []),
    };
  });
  restColliderSlack(rig, model);
  return rig;
}

/** Bind cloth.json to a model: `model.cloth` from then on. */
export function attachClothRig(model: AnimatedModel, json: unknown): ClothRig {
  const rig = readClothRig(model, json as ClothJson);
  model.cloth = rig;
  return rig;
}

/** Each particle's model-space matrix in `world` (16 per node), into `out` (16 per particle). */
export function poseClothParticles(
  rig: ClothRig,
  world: ArrayLike<number>,
  out: Float32Array,
): void {
  for (let i = 0; i < rig.particleCount; i++) {
    const from = rig.node[i] * 16;
    for (let k = 0; k < 16; k++) out[i * 16 + k] = world[from + k];
  }
}

/**
 * The colliders where `world` (16 per node) puts their nodes, into `out`, 8 per collider:
 * a.xyz, its radius, b.xyz, its radius — a plane's point, 0, its unit normal, 0.
 */
export function poseClothColliders(
  rig: ClothRig,
  world: ArrayLike<number>,
  out: Float32Array,
  growth?: Float32Array,
): void {
  const { colliders } = rig;
  for (let c = 0; c < colliders.count; c++) {
    const m = colliders.node[c] * 16;
    const o = c * 8;
    const ax = colliders.a[c * 3];
    const ay = colliders.a[c * 3 + 1];
    const az = colliders.a[c * 3 + 2];
    const bx = colliders.b[c * 3];
    const by = colliders.b[c * 3 + 1];
    const bz = colliders.b[c * 3 + 2];
    const w = colliders.shape[c] === CLOTH_SHAPE_PLANE ? 0 : 1;
    for (let r = 0; r < 3; r++) {
      out[o + r] =
        world[m + r] * ax + world[m + 4 + r] * ay + world[m + 8 + r] * az + world[m + 12 + r];
      out[o + 4 + r] =
        world[m + r] * bx + world[m + 4 + r] * by + world[m + 8 + r] * bz + w * world[m + 12 + r];
    }
    if (w === 0) {
      const length = Math.hypot(out[o + 4], out[o + 5], out[o + 6]) || 1;
      out[o + 4] /= length;
      out[o + 5] /= length;
      out[o + 6] /= length;
    }
    out[o + 3] = Math.max(0, colliders.radiusA[c] + (growth?.[c * 2] ?? 0));
    out[o + 7] = Math.max(0, colliders.radiusB[c] + (growth?.[c * 2 + 1] ?? 0));
  }
}

/**
 * The cloth particles a skin binds as joints: pairs (particle, joint index in `joints`), the
 * entries of its palette the simulation replaces.
 */
export function clothSkinEntries(rig: ClothRig, joints: readonly number[]): Uint32Array {
  const jointOf = new Map<number, number>();
  joints.forEach((node, j) => jointOf.set(node, j));
  const pairs: number[] = [];
  for (let i = 0; i < rig.particleCount; i++) {
    const joint = jointOf.get(rig.node[i]);
    if (joint !== undefined) pairs.push(i, joint);
  }
  return Uint32Array.from(pairs);
}
