import { mat4, vec3 } from 'gl-matrix';
import type { AnimatedModel } from '../rig';
import { restWorldMatrices } from '../rig';
import type { RestSkinnedVertices } from './tips';

/** A limb of a body as a collider: a capsule in the rest frame of the joint that carries it. */
export interface BodyCapsule {
  joint: string;
  a: [number, number, number];
  b: [number, number, number];
  radius: number; // metres
}

// Fewer vertices than this are no limb, and a thinner one (a finger) nothing hangs against
const MIN_VERTICES = 24;
const MIN_RADIUS = 0.018;
// As many of a joint's vertices as a capsule is fitted to
const SAMPLES = 200;
const DIRECTIONS = 512;

// Directions spread evenly over a hemisphere (a Fibonacci spiral): an axis has no sign
const AXES = Array.from({ length: DIRECTIONS }, (_, i) => {
  const y = (i + 0.5) / DIRECTIONS;
  const r = Math.sqrt(1 - y * y);
  const turn = i * Math.PI * (3 - Math.sqrt(5));
  return [Math.cos(turn) * r, y, Math.sin(turn) * r];
});

interface Fit {
  axis: number[];
  from: number; // the ends, along the axis from the centre
  to: number;
  radius: number;
  error: number;
}

// The capsule about `axis` through the centre (the origin of `points`) that reaches the points'
// mean distance, and how far on average the points lie off its surface
function fitAlong(points: readonly number[][], axis: number[]): Fit {
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  const along: number[] = [];
  const across: number[] = [];
  for (const p of points) {
    const t = p[0] * axis[0] + p[1] * axis[1] + p[2] * axis[2];
    const d = Math.sqrt(Math.max(0, p[0] ** 2 + p[1] ** 2 + p[2] ** 2 - t * t));
    along.push(t);
    across.push(d);
    min = Math.min(min, t);
    max = Math.max(max, t);
    sum += d;
  }
  const radius = sum / points.length;
  const middle = (min + max) / 2;
  const from = Math.min(min + radius, middle);
  const to = Math.max(max - radius, middle);
  let error = 0;
  along.forEach((t, i) => {
    const past = t < from ? from - t : t > to ? t - to : 0;
    error += Math.abs(Math.hypot(across[i], past) - radius);
  });
  return { axis, from, to, radius, error: error / points.length };
}

/**
 * The limbs of a body as capsules, read off its skin in the rest pose: one for each joint
 * `body` names, fitted to the vertices it carries the most of. A wide flat part (a chest) comes
 * out as a capsule lying across it.
 */
export function fitBodyCapsules(
  model: AnimatedModel,
  body: (joint: string) => boolean,
  vertices: RestSkinnedVertices,
): BodyCapsule[] {
  const carried = new Map<number, number[][]>();
  vertices((nodes, weights, position) => {
    let most = 0;
    for (let k = 1; k < 4; k++) if (weights[k] > weights[most]) most = k;
    if (weights[most] <= 0) return;
    const node = nodes[most];
    let points = carried.get(node);
    if (!points) carried.set(node, (points = []));
    points.push([position[0], position[1], position[2]]);
  });

  const rest = restWorldMatrices(model);
  const inverse = mat4.create();
  const capsules: BodyCapsule[] = [];
  for (const [node, all] of carried) {
    const joint = model.nodes![node].name;
    if (!body(joint) || all.length < MIN_VERTICES) continue;
    const step = Math.max(1, all.length / SAMPLES);
    const points: number[][] = [];
    for (let i = 0; i < all.length; i += step) points.push(all[Math.floor(i)]);
    const centre = [0, 1, 2].map((k) => points.reduce((s, p) => s + p[k], 0) / points.length);
    const centred = points.map((p) => p.map((value, k) => value - centre[k]));
    let best = fitAlong(centred, AXES[0]);
    for (const axis of AXES) {
      const fit = fitAlong(centred, axis);
      if (fit.error < best.error) best = fit;
    }
    if (best.radius < MIN_RADIUS) continue;
    mat4.invert(inverse, rest.subarray(node * 16, node * 16 + 16));
    const end = (t: number): [number, number, number] => {
      const p = vec3.fromValues(
        centre[0] + best.axis[0] * t,
        centre[1] + best.axis[1] * t,
        centre[2] + best.axis[2] * t,
      );
      vec3.transformMat4(p, p, inverse);
      return [p[0], p[1], p[2]];
    };
    capsules.push({ joint, a: end(best.from), b: end(best.to), radius: best.radius });
  }
  return capsules;
}
