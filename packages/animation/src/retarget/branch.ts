import { mat3, quat, vec3 } from 'gl-matrix';
import type { AnimationClip, AnimationSampler } from '../clip/types';
import { facialPoseOf } from '../facial/facial';
import { quatAt, vec3At } from '../math';
import { type AnimatedModel, nodePaths } from '../rig';

/** The skeleton a clip was baked on: what its file holds of the model it came from. */
export type ClipSkeleton = Required<Pick<AnimatedModel, 'nodes' | 'roots'>>;

/** One of the two models a branch is refitted between: its skeleton, and its face rig if it has one. */
export type BranchModel = Pick<AnimatedModel, 'nodes' | 'roots' | 'facial'>;

export interface NeutralNode {
  translation: vec3;
  rotation: quat;
  scale: vec3;
  // The model-space orientation of the parent and of the node itself
  parentWorld: quat;
  world: quat;
}

/**
 * Re-expresses the channels `clip` has below the node named `branch` (a head: the face, the ears,
 * the hair) from the model it was baked on to the one it plays on, in place.
 *
 * Such a channel holds a joint's local transform outright, so taken as it is it puts the joint
 * where the source's build has it, in the axes the source's rig gave it: a jaw lands centimetres
 * off the target's and turned a quarter round. What carries over is how far the joint goes from
 * its model's neutral pose, taken along the model's axes, which lie alike in both at rest.
 *
 * The neutral pose is the face rig's, and the rest pose for a joint outside it: a face's rest is
 * the bind its meshes were skinned in, which some rigs keep centimetres off the pose the clips are
 * authored around. Each channel's change is constant in time, so the refitted keys play exactly as
 * any others and cost nothing more.
 */
export function refitClipBranch(
  clip: AnimationClip,
  source: BranchModel,
  target: BranchModel,
  branch: string,
): void {
  const sourcePaths = nodePaths(source.nodes ?? [], source.roots ?? []);
  const from = neutralPose(source);
  const to = neutralPose(target);
  const refits = new Map<number, BranchRefit>();
  for (const [path, node] of nodePaths(target.nodes ?? [], target.roots ?? [])) {
    if (!path.split('/').slice(0, -1).includes(branch)) continue;
    const sourceNode = sourcePaths.get(path);
    if (sourceNode !== undefined) refits.set(node, branchRefit(from[sourceNode], to[node]));
  }

  // Channels may share a sampler, which each joint changes its own way
  clip.channels = clip.channels.map((channel) => {
    const refit = refits.get(channel.node);
    if (!refit || channel.path === 'weights') return channel;
    const sampler = refitSampler(clip.samplers[channel.sampler], channel.path, refit);
    return { ...channel, sampler: clip.samplers.push(sampler) - 1 };
  });
  for (const [node, pose] of clip.additiveReference?.nodes ?? []) {
    const refit = refits.get(node);
    if (!refit) continue;
    refitTranslation(refit, pose.translation, true);
    refitRotation(refit, pose.rotation);
    refitScale(refit, pose.scale);
  }
}

export interface BranchRefit {
  from: NeutralNode;
  to: NeutralNode;
  // Source parent's axes -> target parent's
  turn: quat;
  // rotation' = pre · rotation · post
  pre: quat;
  post: quat;
  // How much of the scale along each source axis (column) falls on each target axis (row)
  scaleShare: mat3;
}

export function branchRefit(from: NeutralNode, to: NeutralNode): BranchRefit {
  const turn = quat.multiply(
    quat.create(),
    quat.conjugate(quat.create(), to.parentWorld),
    from.parentWorld,
  );
  // q' = turn · (q · q₀⁻¹) · turn⁻¹ · q₀'
  const post = quat.multiply(
    quat.create(),
    quat.conjugate(quat.create(), from.rotation),
    quat.multiply(quat.create(), quat.conjugate(quat.create(), turn), to.rotation),
  );
  const own = quat.multiply(quat.create(), quat.conjugate(quat.create(), to.world), from.world);
  const scaleShare = mat3.fromQuat(mat3.create(), own);
  for (let i = 0; i < 9; i++) scaleShare[i] *= scaleShare[i];
  return { from, to, turn, pre: turn, post, scaleShare };
}

export function refitTranslation(refit: BranchRefit, value: vec3, isPoint: boolean): void {
  if (isPoint) vec3.subtract(value, value, refit.from.translation);
  vec3.transformQuat(value, value, refit.turn);
  if (isPoint) vec3.add(value, value, refit.to.translation);
}

export function refitRotation(refit: BranchRefit, value: quat): void {
  quat.multiply(value, refit.pre, value);
  quat.multiply(value, value, refit.post);
}

export function refitScale(refit: BranchRefit, value: vec3): void {
  vec3.divide(value, value, refit.from.scale);
  vec3.transformMat3(value, value, refit.scaleShare);
  vec3.multiply(value, value, refit.to.scale);
}

function refitSampler(
  sampler: AnimationSampler,
  path: 'translation' | 'rotation' | 'scale',
  refit: BranchRefit,
): AnimationSampler {
  const output = new Float32Array(sampler.output.length);
  const size = path === 'rotation' ? 4 : 3;
  const v = vec3.create();
  const q = quat.create();
  for (let i = 0; i < output.length; i += size) {
    if (path === 'rotation') {
      refitRotation(refit, quatAt(q, sampler.output, i));
      output.set(q, i);
      continue;
    }
    vec3At(v, sampler.output, i);
    // A cubic key is in-tangent, value, out-tangent, and a tangent only turns
    const isPoint = sampler.interpolation !== 'CUBICSPLINE' || (i / size) % 3 === 1;
    if (path === 'translation') refitTranslation(refit, v, isPoint);
    else refitScale(refit, v);
    output.set(v, i);
  }
  return { ...sampler, output };
}

export function neutralPose(model: BranchModel): NeutralNode[] {
  const nodes = model.nodes ?? [];
  const pose = nodes.map(({ translation, rotation, scale }): NeutralNode => ({
    translation: vec3.clone(translation),
    rotation: quat.normalize(quat.create(), rotation),
    scale: vec3.clone(scale),
    parentWorld: quat.create(),
    world: quat.create(),
  }));
  if (model.facial) {
    for (const [node, face] of facialPoseOf(model.facial)) Object.assign(pose[node], face);
  }
  const visit = (index: number, parent: quat) => {
    const node = pose[index];
    quat.copy(node.parentWorld, parent);
    quat.multiply(node.world, parent, node.rotation);
    for (const child of nodes[index].children) visit(child, node.world);
  };
  for (const root of model.roots ?? []) visit(root, quat.create());
  return pose;
}
