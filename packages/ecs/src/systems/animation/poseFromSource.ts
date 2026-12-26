import type { RigNode } from '@animation/rig';
import { quat, vec3 } from 'gl-matrix';

export interface LocalPose {
  translations: Float32Array;
  rotations: Float32Array;
  scales: Float32Array;
}

/** For each node of `target`, the node of `source` of the same name, or -1. */
export function nodesByName(target: readonly RigNode[], source: readonly RigNode[]): Int32Array {
  const byName = new Map<string, number>();
  source.forEach((node, index) => {
    if (!byName.has(node.name)) byName.set(node.name, index);
  });
  return Int32Array.from(target, (node) => byName.get(node.name) ?? -1);
}

// The rotation at rest of each node's parent in the model's space, the identity for a root
function parentRests(nodes: readonly RigNode[]): quat[] {
  const rests = nodes.map(() => quat.create());
  const placed = new Set(nodes.flatMap((node) => node.children));
  const stack = nodes.map((_, index) => index).filter((index) => !placed.has(index));
  while (stack.length > 0) {
    const index = stack.pop()!;
    const [x, y, z, w] = nodes[index].rotation;
    const world = quat.multiply(quat.create(), rests[index], quat.fromValues(x, y, z, w));
    for (const child of nodes[index].children) {
      quat.copy(rests[child], world);
      stack.push(child);
    }
  }
  return rests;
}

// Two frames this near are one: the cosine of half the angle between them
const SAME_FRAME = 0.99999;

/**
 * For each node of `target` mapped to `source` (`map`) the rotation from the frame its source
 * node moves in, that node's parent's at rest, to its own parent's: rigs of one skeleton can
 * have a joint's axes exported another way up. None where the two are alike.
 */
export function framesFromSource(
  target: readonly RigNode[],
  source: readonly RigNode[],
  map: Int32Array,
): (quat | undefined)[] {
  const own = parentRests(target);
  const theirs = parentRests(source);
  return Array.from(map, (j, i) => {
    if (j < 0) return undefined;
    const frame = quat.multiply(quat.create(), quat.conjugate(quat.create(), own[i]), theirs[j]);
    quat.normalize(frame, frame);
    return Math.abs(frame[3]) > SAME_FRAME ? undefined : frame;
  });
}

const motion = quat.create();
const back = quat.create();
const moved = vec3.create();
const rest = quat.create();
const posed = quat.create();

/**
 * Poses `target` with the motion `pose` makes on `source`: each mapped node (`map`, from
 * nodesByName) takes its source node's rotation from rest — taken in the parent's frame, as
 * `posed · rest⁻¹` — on its own rest rotation, and its translation and scale moved from rest
 * likewise, turned into its own parent's frame where that differs (`frames`, from
 * framesFromSource). Where the two rests agree this is the source's pose; where they differ (a twist
 * helper rolled another way, hair rooted elsewhere) the node keeps its own rest and moves as
 * the source's does. Unmapped nodes are left as they are.
 */
export function poseFromSource(
  out: LocalPose,
  target: readonly RigNode[],
  pose: LocalPose,
  source: readonly RigNode[],
  map: Int32Array,
  frames: readonly (quat | undefined)[],
): void {
  for (let i = 0; i < map.length; i++) {
    const j = map[i];
    if (j < 0) continue;
    const own = target[i];
    const theirs = source[j];
    const frame = frames[i];
    for (let a = 0; a < 3; a++) moved[a] = pose.translations[j * 3 + a] - theirs.translation[a];
    if (frame) vec3.transformQuat(moved, moved, frame);
    for (let a = 0; a < 3; a++) {
      out.translations[i * 3 + a] = own.translation[a] + moved[a];
      const restScale = theirs.scale[a];
      out.scales[i * 3 + a] =
        restScale === 0
          ? pose.scales[j * 3 + a]
          : (own.scale[a] * pose.scales[j * 3 + a]) / restScale;
    }
    quat.set(
      posed,
      pose.rotations[j * 4],
      pose.rotations[j * 4 + 1],
      pose.rotations[j * 4 + 2],
      pose.rotations[j * 4 + 3],
    );
    quat.set(rest, theirs.rotation[0], theirs.rotation[1], theirs.rotation[2], theirs.rotation[3]);
    quat.multiply(motion, posed, quat.conjugate(rest, rest));
    if (frame) {
      quat.multiply(motion, frame, motion);
      quat.multiply(motion, motion, quat.conjugate(back, frame));
    }
    quat.set(rest, own.rotation[0], own.rotation[1], own.rotation[2], own.rotation[3]);
    quat.multiply(posed, motion, rest);
    out.rotations.set(posed, i * 4);
  }
}
