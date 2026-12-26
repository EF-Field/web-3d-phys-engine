import { vec3 } from 'gl-matrix';
import type { AnimatedModel } from '../rig';
import { restWorldMatrices } from '../rig';
import { CLOTH_SHAPE_PLANE, type ClothRig } from './cloth';
import type { RestSkinnedVertices } from './tips';

// The share of the skin beside a collider's end that is to lie no farther out of it than before
const COVERED = 0.9;

interface SkinPoint {
  from: vec3;
  to: vec3;
}

/**
 * How much thicker the colliders of a garment's cloth have to be on a body than on the one they
 * were made for: at each end of each collider (two a collider, metres, negative on a thinner
 * body), how much farther out the skin beside it is. `from` and `to` visit the same vertices of
 * `body` in the two figures; the joints it shares with the garment's `model` rest alike in both.
 */
export function clothColliderGrowth(
  model: AnimatedModel,
  { colliders }: ClothRig,
  body: AnimatedModel,
  shared: (joint: string) => boolean,
  from: RestSkinnedVertices,
  to: RestSkinnedVertices,
): Float32Array {
  // The joint of the body each collider hangs on, by name
  const parents = parentsOf(model);
  const bearers = Array.from(colliders.node, (node) => {
    let at = node;
    while (at >= 0 && !shared(model.nodes![at].name)) at = parents[at];
    return at >= 0 ? model.nodes![at].name : undefined;
  });
  const skin = skinByBearer(body, new Set(bearers), from, to);

  const rest = restWorldMatrices(model);
  const growth = new Float32Array(colliders.count * 2);
  for (let c = 0; c < colliders.count; c++) {
    const bearer = bearers[c];
    const points = bearer !== undefined && skin.get(bearer);
    if (!points || colliders.shape[c] === CLOTH_SHAPE_PLANE) continue;
    const matrix = rest.subarray(colliders.node[c] * 16, colliders.node[c] * 16 + 16);
    const placed = (ends: Float32Array) =>
      vec3.transformMat4(vec3.create(), ends.subarray(c * 3, c * 3 + 3), matrix);
    const a = placed(colliders.a);
    const axis = vec3.sub(vec3.create(), placed(colliders.b), a);
    const length2 = vec3.squaredLength(axis);
    const offset = vec3.create();
    // Where along the collider a point is, 0 to 1 between its ends, and how far from its axis
    const along = (p: vec3) =>
      length2 > 1e-12 ? vec3.dot(vec3.sub(offset, p, a), axis) / length2 : 0;
    const distance = (p: vec3, t: number) =>
      vec3.length(vec3.scaleAndAdd(offset, vec3.sub(offset, p, a), axis, -t));
    const ends: number[][] = [[], []];
    for (const point of points) {
      const t = along(point.from);
      if (t < 0 || t > 1) continue;
      const more = distance(point.to, t) - distance(point.from, t);
      if (length2 <= 1e-12) ends.forEach((end) => end.push(more));
      else ends[t < 0.5 ? 0 : 1].push(more);
    }
    ends.forEach((end, i) => {
      if (end.length === 0) return;
      end.sort((x, y) => x - y);
      growth[c * 2 + i] = end[Math.floor((end.length - 1) * COVERED)];
    });
  }
  return growth;
}

function parentsOf({ nodes = [] }: AnimatedModel): Int32Array {
  const parents = new Int32Array(nodes.length).fill(-1);
  nodes.forEach(({ children }, node) => {
    for (const child of children) parents[child] = node;
  });
  return parents;
}

// The body's vertices in both figures, by the bearer nearest above the joint that carries most
// of each
function skinByBearer(
  body: AnimatedModel,
  bearers: ReadonlySet<string | undefined>,
  from: RestSkinnedVertices,
  to: RestSkinnedVertices,
): Map<string, SkinPoint[]> {
  const parents = parentsOf(body);
  const bearerOf = body.nodes!.map((_, node) => {
    let at = node;
    while (at >= 0 && !bearers.has(body.nodes![at].name)) at = parents[at];
    return at >= 0 ? body.nodes![at].name : undefined;
  });
  const points: SkinPoint[] = [];
  const skin = new Map<string, SkinPoint[]>();
  from((nodes, weights, position) => {
    const point = { from: vec3.clone(position as vec3), to: vec3.create() };
    points.push(point);
    let most = 0;
    for (let k = 1; k < 4; k++) if (weights[k] > weights[most]) most = k;
    const bearer = weights[most] > 0 ? bearerOf[nodes[most]] : undefined;
    if (bearer === undefined) return;
    const list = skin.get(bearer);
    if (list) list.push(point);
    else skin.set(bearer, [point]);
  });
  let v = 0;
  to((_, __, position) => {
    vec3.copy(points[v++].to, position as vec3);
  });
  return skin;
}
