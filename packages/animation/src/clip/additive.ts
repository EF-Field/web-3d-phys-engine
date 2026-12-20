import { quat, vec3 } from 'gl-matrix';
import { MUSCLES, MUSCLE_COUNT, type HumanoidRoot } from '../humanoid/humanoid';
import type { RigNode } from '../rig';
import type { AnimationClip } from './types';

/**
 * The pose a clip is played against when a layer adds it (Unity's additive reference pose,
 * baked into the clip at import; hgrp-cook clip-glb writeReferenceExtras): an additive
 * layer adds the clip's difference from it. Values are in the spaces the clip's own samples
 * are in — node channels in the model's local frames, the humanoid body as the clip's muscle
 * and root curves.
 */
export interface AdditiveReference {
  // Per node a channel of the clip keys: its local transform in the reference pose
  nodes: Map<number, { translation: vec3; rotation: quat; scale: vec3 }>;
  // Per MUSCLES index; NaN where the reference has no value
  muscles?: Float64Array;
  // The body transform relative to the root motion, as sampleHumanoidRoot gives a clip's
  body?: HumanoidRoot;
}

interface PairJson {
  translation: number[];
  rotation: number[];
}

interface AdditiveReferenceJson {
  nodes?: { node: string; translation: number[]; rotation: number[]; scale: number[] }[];
  muscles?: Record<string, number>;
  root?: PairJson;
  motion?: PairJson;
}

/**
 * Read `extras.HGRP_additiveReference` of an animation; `nodeAt` resolves a node path on the
 * model the clip plays on. Undefined for a clip without one: no layer plays it additively.
 */
export function readAdditiveReferenceExtras(
  extras: unknown,
  nodeAt: (path: string) => number | undefined,
): AdditiveReference | undefined {
  const json = (extras as { HGRP_additiveReference?: AdditiveReferenceJson } | undefined)
    ?.HGRP_additiveReference;
  if (!json) return undefined;
  const nodes: AdditiveReference['nodes'] = new Map();
  for (const entry of json.nodes ?? []) {
    const node = nodeAt(entry.node);
    if (node === undefined) continue;
    nodes.set(node, {
      translation: vec3.fromValues(
        entry.translation[0],
        entry.translation[1],
        entry.translation[2],
      ),
      rotation: quat.normalize(
        quat.create(),
        quat.fromValues(entry.rotation[0], entry.rotation[1], entry.rotation[2], entry.rotation[3]),
      ),
      scale: vec3.fromValues(entry.scale[0], entry.scale[1], entry.scale[2]),
    });
  }
  const reference: AdditiveReference = { nodes };
  if (json.muscles) {
    const muscles = new Float64Array(MUSCLE_COUNT).fill(Number.NaN);
    MUSCLES.forEach((name, m) => {
      const value = json.muscles![name];
      if (value !== undefined) muscles[m] = value;
    });
    reference.muscles = muscles;
  }
  if (json.root) reference.body = bodyOf(json.root, json.motion);
  return reference;
}

/**
 * A clip authored as a difference from the skeleton's rest pose (UE's `ABPT_RefPose` additive
 * base): the reference of each node a channel keys is the node's rest transform.
 */
export function restPoseReference(
  nodes: readonly RigNode[],
  clip: Pick<AnimationClip, 'channels'>,
): AdditiveReference {
  const reference: AdditiveReference = { nodes: new Map() };
  for (const { node } of clip.channels) {
    if (reference.nodes.has(node)) continue;
    const rest = nodes[node];
    reference.nodes.set(node, {
      translation: vec3.fromValues(...rest.translation),
      rotation: quat.normalize(quat.create(), quat.fromValues(...rest.rotation)),
      scale: vec3.fromValues(...rest.scale),
    });
  }
  return reference;
}

// The body relative to the root motion, motion⁻¹ · root (sampleHumanoidRoot's rule)
function bodyOf(root: PairJson, motion: PairJson | undefined): HumanoidRoot {
  const translation = vec3.fromValues(
    root.translation[0],
    root.translation[1],
    root.translation[2],
  );
  const rotation = quat.normalize(
    quat.create(),
    quat.fromValues(root.rotation[0], root.rotation[1], root.rotation[2], root.rotation[3]),
  );
  if (!motion) return { translation, rotation };
  const inverse = quat.invert(
    quat.create(),
    quat.normalize(
      quat.create(),
      quat.fromValues(
        motion.rotation[0],
        motion.rotation[1],
        motion.rotation[2],
        motion.rotation[3],
      ),
    ),
  );
  vec3.subtract(
    translation,
    translation,
    vec3.fromValues(motion.translation[0], motion.translation[1], motion.translation[2]),
  );
  vec3.transformQuat(translation, translation, inverse);
  quat.multiply(rotation, inverse, rotation);
  return { translation, rotation };
}
