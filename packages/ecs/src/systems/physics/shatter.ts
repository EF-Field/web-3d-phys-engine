import { Physics } from '@physics';
import { mat4, quat, vec3 } from 'gl-matrix';
import type { BreakPattern } from '../../components/physics/BreakableComponent';
import type { DealtAction } from '../../components/physics/WorldActionsComponent';
import type { Vec3 } from '../../types/types';
import { arcOf } from './props/facts/facts';

/** A body's shards where its pose has them, world units. */
export interface PosedShards {
  count: number;
  centers: Float32Array;
  // How each node turns its shards from the rest pose, a quaternion a node; one for all of them
  // where the model is not posed
  turns: Float32Array;
  // How many times its rest size each is
  scales: Float32Array;
}

/**
 * The shards of `pattern` as an entity at `world` holds them, its model's nodes at `nodes` (16
 * each, model space; undefined for a model that is not posed).
 */
export function poseShards(
  { shards, fromRest }: BreakPattern,
  world: mat4,
  nodes: Float32Array | undefined,
): PosedShards {
  const { count, centers: rest } = shards;
  const centers = new Float32Array(3 * count);
  const scales = new Float32Array(count);
  // By node, worked out at the first of its shards
  const carried = new Float32Array(nodes ? fromRest.length : 16);
  const placed = carried.length / 16;
  const turns = new Float32Array(4 * placed);
  const sizes = new Float32Array(placed).fill(-1);
  for (let i = 0; i < count; i++) {
    const node = nodes ? shards.nodes[i] : 0;
    const at = 16 * node;
    if (sizes[node] < 0) {
      const m = carried.subarray(at, at + 16);
      if (nodes) {
        mat4.multiply(m, nodes.subarray(at, at + 16), fromRest.subarray(at, at + 16));
        mat4.multiply(m, world, m);
      } else {
        mat4.copy(m, world);
      }
      mat4.getRotation(turns.subarray(4 * node, 4 * node + 4), m);
      sizes[node] = Math.cbrt(Math.abs(mat4.determinant(m)));
    }
    const x = rest[3 * i];
    const y = rest[3 * i + 1];
    const z = rest[3 * i + 2];
    for (let k = 0; k < 3; k++) {
      centers[3 * i + k] =
        carried[at + k] * x +
        carried[at + 4 + k] * y +
        carried[at + 8 + k] * z +
        carried[at + 12 + k];
    }
    scales[i] = sizes[node];
  }
  return { count, centers, turns, scales };
}

const REST = quat.create();

/** A shard's rotation as it is posed, into `out`. */
export function shardRotation(
  out: quat,
  { shards }: BreakPattern,
  posed: PosedShards,
  i: number,
): quat {
  const { turns } = posed;
  const node = turns.length > 4 ? 4 * shards.nodes[i] : 0;
  quat.set(out, turns[node], turns[node + 1], turns[node + 2], turns[node + 3]);
  const r = shards.rotations;
  quat.set(REST, r[4 * i], r[4 * i + 1], r[4 * i + 2], r[4 * i + 3]);
  quat.multiply(out, out, REST);
  return quat.normalize(out, out);
}

/** A blow as it lands on a body: what it passes on, where (world units) and which way (unit). */
export interface LandedBlow extends Physics.Impact.Blow {
  point: Vec3;
  direction: Vec3;
  // The sweep strike that lands it, when one does
  strike?: number;
  // J/kg, what it throws the shards apart with, where that is not the body's own
  energy?: number;
}

type Sweep = Extract<DealtAction, { kind: 'sweep' }>;
type Kick = Extract<DealtAction, { kind: 'kick' }>;
type Hit = Extract<DealtAction, { kind: 'blow' }>;
type Blast = Extract<DealtAction, { kind: 'blast' }>;
type Shatter = Extract<DealtAction, { kind: 'shatter' }>;

/**
 * The blow a blade's sweep lands on a body of `mass` kg: where it meets the shards at its fastest
 * across itself. Undefined when it passes them by.
 */
export function sweepBlow(
  sweep: Sweep,
  { shards }: BreakPattern,
  posed: PosedShards,
  mass: number,
  unit: number,
): LandedBlow | undefined {
  const { centers, scales, count } = posed;
  const near = vec3.create();
  const other = vec3.create();
  const p = vec3.create();
  const axis = vec3.create();
  const velocity = vec3.create();
  let best = 0;
  let landed: LandedBlow | undefined;
  for (const { before, from, to, radius, dt } of arcOf(sweep)) {
    if (!(dt > 0)) continue;
    const then0 = before.slice(0, 3);
    const then1 = before.slice(3, 6);
    vec3.subtract(axis, to, from);
    const length = vec3.length(axis);
    if (length > 0) vec3.scale(axis, axis, 1 / length);
    for (let i = 0; i < count; i++) {
      const at = 3 * i;
      vec3.set(p, centers[at], centers[at + 1], centers[at + 2]);
      Physics.Volume.closestOnTriangle(near, p, then0, then1, to);
      Physics.Volume.closestOnTriangle(other, p, then0, to, from);
      if (vec3.squaredDistance(p, other) < vec3.squaredDistance(p, near)) vec3.copy(near, other);
      const e = shards.halfExtents;
      const own = scales[i] * Math.cbrt(e[at] * e[at + 1] * e[at + 2]);
      if (vec3.distance(p, near) > radius + own) continue;
      // How far along the blade it met, and how fast the blade moved across itself there
      const s =
        length > 0
          ? Math.min(Math.max(vec3.dot(vec3.subtract(other, near, from), axis) / length, 0), 1)
          : 0;
      for (let k = 0; k < 3; k++) {
        velocity[k] = ((from[k] - then0[k]) * (1 - s) + (to[k] - then1[k]) * s) / dt;
      }
      vec3.scaleAndAdd(velocity, velocity, axis, -vec3.dot(velocity, axis));
      const speed = vec3.length(velocity);
      if (speed <= best) continue;
      best = speed;
      landed = {
        ...Physics.Impact.blow(sweep.mass, mass, speed / unit),
        point: [near[0], near[1], near[2]],
        direction: [velocity[0] / speed, velocity[1] / speed, velocity[2] / speed],
        strike: sweep.strike,
      };
    }
  }
  return landed;
}

/** The blow of a kick that gives every mass it reaches its velocity, on a body of `mass` kg. */
export function kickBlow(
  { shape, velocity: given }: Kick,
  { centers, count }: PosedShards,
  mass: number,
  unit: number,
): LandedBlow | undefined {
  const at: Vec3 = [0, 0, 0];
  const point: Vec3 = [0, 0, 0];
  let reached = 0;
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 3; k++) at[k] = centers[3 * i + k];
    if (!Physics.Volume.contains(shape, at)) continue;
    reached++;
    for (let k = 0; k < 3; k++) point[k] += at[k];
  }
  // It moves the body as a whole only where it reaches most of it
  if (2 * reached < count) return undefined;
  for (let k = 0; k < 3; k++) point[k] /= reached;
  const velocity = thrown(given, metres(point, unit), unit);
  const speed = Math.hypot(...velocity);
  if (!(speed > 0)) return undefined;
  return {
    ...Physics.Impact.blow(Infinity, mass, speed),
    point,
    direction: [velocity[0] / speed, velocity[1] / speed, velocity[2] / speed],
  };
}

// What a kick throws a mass at `point` (metres) at, m/s
function thrown(given: Kick['velocity'], point: Vec3, unit: number): Vec3 {
  if ('to' in given) {
    return Physics.Motion.lob(point, metres(given.to, unit), given.rise, Physics.const.GRAVITY);
  }
  if (!('away' in given)) return given;
  const from = metres(given.from, unit);
  const dx = point[0] - from[0];
  const dz = point[2] - from[2];
  const across = Math.hypot(dx, dz);
  const away = across > 0 ? given.away / across : 0;
  return [dx * away, given.up, dz * away];
}

/** The blow of what flies into a body of `mass` kg, on the first of its shards it meets. */
export function hitBlow(
  { from, to, radius, mass: striker, velocity }: Hit,
  { shards }: BreakPattern,
  { centers, scales, count }: PosedShards,
  mass: number,
): LandedBlow | undefined {
  const speed = Math.hypot(...velocity);
  if (!(speed > 0)) return undefined;
  const way: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const squared = way[0] ** 2 + way[1] ** 2 + way[2] ** 2;
  const { volumes } = shards;
  let first = Infinity;
  for (let i = 0; i < count; i++) {
    const x = centers[3 * i] - from[0];
    const y = centers[3 * i + 1] - from[1];
    const z = centers[3 * i + 2] - from[2];
    const reach = radius + 0.5 * scales[i] * Math.cbrt(volumes[i]);
    const distance = x * x + y * y + z * z;
    const along = x * way[0] + y * way[1] + z * way[2];
    // Where on its way it comes within reach of the shard and leaves it again
    let enters = distance <= reach * reach ? 0 : Infinity;
    if (enters > 0 && along > 0) {
      const inside = along * along - squared * (distance - reach * reach);
      if (inside >= 0) enters = (along - Math.sqrt(inside)) / squared;
    }
    if (enters <= 1) first = Math.min(first, enters);
  }
  if (first === Infinity) return undefined;
  return {
    ...Physics.Impact.blow(striker, mass, speed),
    point: [from[0] + first * way[0], from[1] + first * way[1], from[2] + first * way[2]],
    direction: [velocity[0] / speed, velocity[1] / speed, velocity[2] / speed],
  };
}

// Metres: how finely a body's outline toward a blast is taken
const OUTLINE = 0.1;

/** The blow of a blast's rush of air on a body of `mass` kg, by how much of it stands in its way. */
export function blastBlow(
  { shape, speed }: Blast,
  { centers, count }: PosedShards,
  mass: number,
  unit: number,
): LandedBlow | undefined {
  const { base } = shape;
  const point: Vec3 = [0, 0, 0];
  const at: Vec3 = [0, 0, 0];
  const reached: number[] = [];
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 3; k++) at[k] = centers[3 * i + k];
    if (!Physics.Volume.contains(shape, at)) continue;
    reached.push(i);
    for (let k = 0; k < 3; k++) point[k] += at[k];
  }
  if (reached.length === 0) return undefined;
  for (let k = 0; k < 3; k++) point[k] /= reached.length;
  const dx = point[0] - base[0];
  const dz = point[2] - base[2];
  const distance = Math.hypot(dx, dz);
  // About its axis the air goes every way: it carries what stands there nowhere
  if (distance < OUTLINE * unit) return undefined;
  const nx = dx / distance;
  const nz = dz / distance;
  const cell = OUTLINE * unit;
  const outline = new Set<string>();
  for (const i of reached) {
    const across = (centers[3 * i] * nz - centers[3 * i + 2] * nx) / cell;
    outline.add(`${Math.floor(across)},${Math.floor(centers[3 * i + 1] / cell)}`);
  }
  return {
    ...Physics.Impact.gust(
      outline.size * OUTLINE ** 2,
      distance / unit,
      Physics.const.AIR_DENSITY,
      speed,
      mass,
    ),
    point,
    direction: [nx, 0, nz],
  };
}

/** What shatters a body with any of it in its region: no blow, the burst of the body's own middle. */
export function shatterBlow(
  { shape, energy }: Shatter,
  { centers, count }: PosedShards,
): LandedBlow | undefined {
  const at: Vec3 = [0, 0, 0];
  const middle: Vec3 = [0, 0, 0];
  let reached = false;
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 3; k++) {
      at[k] = centers[3 * i + k];
      middle[k] += at[k] / count;
    }
    reached ||= Physics.Volume.contains(shape, at);
  }
  if (!reached) return undefined;
  return { impulse: 0, striker: Infinity, point: middle, direction: [0, 0, 0], energy };
}

const metres = ([x, y, z]: Vec3, unit: number): Vec3 => [x / unit, y / unit, z / unit];
