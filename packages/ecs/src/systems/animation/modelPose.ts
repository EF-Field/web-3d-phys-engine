import type { RigNode } from '@animation/rig';
import { mat4, quat, vec3 } from 'gl-matrix';
import type { LocalPose } from './poseFromSource';

/** For each node its parent's index, -1 for a root. */
export function nodeParents(nodes: readonly RigNode[]): Int32Array {
  const parents = new Int32Array(nodes.length).fill(-1);
  nodes.forEach((node, index) => {
    for (const child of node.children) parents[child] = index;
  });
  return parents;
}

const chain: number[] = [];
const local = mat4.create();
const rotation = quat.create();
const translation = vec3.create();
const scale = vec3.create();

/**
 * The node's model-space matrix from a local pose, its ancestors composed: what a
 * layer that edits the local pose reads before SkeletonPoseSystem has composed the frame's.
 */
export function modelMatrixOf(
  out: mat4,
  pose: Partial<LocalPose>,
  parents: Int32Array,
  node: number,
): mat4 {
  chain.length = 0;
  for (let at = node; at >= 0; at = parents[at]) chain.push(at);
  mat4.identity(out);
  const t = pose.translations!;
  const r = pose.rotations!;
  const s = pose.scales!;
  for (let i = chain.length - 1; i >= 0; i--) {
    const n = chain[i];
    quat.set(rotation, r[n * 4], r[n * 4 + 1], r[n * 4 + 2], r[n * 4 + 3]);
    vec3.set(translation, t[n * 3], t[n * 3 + 1], t[n * 3 + 2]);
    vec3.set(scale, s[n * 3], s[n * 3 + 1], s[n * 3 + 2]);
    mat4.multiply(out, out, mat4.fromRotationTranslationScale(local, rotation, translation, scale));
  }
  return out;
}
