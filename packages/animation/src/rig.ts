import { mat4, quat, vec3 } from 'gl-matrix';
import type { AnimationClip } from './clip/types';
import type { ClothRig } from './cloth/cloth';
import type { FacialRig } from './facial/facial';
import type { HumanoidModelBinding } from './humanoid/binding';
import type { PoseProxy } from './retarget/transfer';

/**
 * A model as animation sees it: the node hierarchy it poses, the clips that play on it, the
 * humanoid and face rigs bound to it, and the morph targets of its meshes. A loaded model
 * carries these among its other data (the renderer's GLTFModel).
 */
export interface AnimatedModel {
  // The scene graph, present only when the document is skinned or animated: posing needs the
  // node hierarchy alive, whereas a static model has its transforms flattened into instances.
  nodes?: RigNode[];
  roots?: number[]; // default-scene root node indices
  animations?: AnimationClip[];
  // The character's Unity Avatar bound to this hierarchy (attachHumanoidRig), which lets a
  // humanoid clip's muscle curves be solved into this skeleton's joints at play time.
  humanoid?: HumanoidModelBinding;
  // The character's face rig bound to this hierarchy (attachFacialRig): the resting emotion,
  // the blink, and the ctrl offsets a face clip's weights drive.
  facial?: FacialRig;
  // The character's bone cloth bound to this hierarchy (attachClothRig): the chains a solver
  // moves over the animated pose, and the colliders they keep out of.
  cloth?: ClothRig;
  // Another model this one is posed through (a model of another build standing in for a
  // character): its clips play on `proxy.source`, whose pose the transfer carries onto this
  // hierarchy every frame
  proxy?: PoseProxy;
  // Nodes outside the hierarchy whose model-space matrix is a blend of two hierarchy nodes'
  // (composeDerivedNodes), after the hierarchy is composed: bones a rig adds between the
  // authored ones, which skins bind like any joint
  derivedNodes?: DerivedNode[];
  meshes: readonly AnimatedMesh[];
  // The mesh-carrying nodes of the default scene, flattened
  instances: readonly AnimatedMeshInstance[];
}

export interface AnimatedMesh {
  // Morph targets (only on a mesh that has them): the default weights and the targets' names
  weights?: Float32Array;
  targetNames?: string[];
}

export interface AnimatedMeshInstance {
  meshIndex: number;
  // The node referencing the mesh, as an index into `nodes`
  node: number;
}

// A node keeps its local transform as TRS rather than a matrix: animation channels drive
// translation/rotation/scale independently, and a matrix would have to be decomposed back.
export interface RigNode {
  name: string;
  translation: [number, number, number];
  rotation: [number, number, number, number]; // quaternion xyzw
  scale: [number, number, number];
  children: number[]; // child node indices
}

/** A node placed `t` of the way from node `a`'s model-space matrix to node `b`'s. */
export interface DerivedNode {
  node: number;
  a: number;
  b: number;
  t: number;
}

const blendScratch = {
  ta: vec3.create(),
  tb: vec3.create(),
  sa: vec3.create(),
  sb: vec3.create(),
  ra: quat.create(),
  rb: quat.create(),
  ma: mat4.create(),
  mb: mat4.create(),
};

/**
 * `t` of the way from matrix `a` to matrix `b`: translation and scale interpolated, rotation
 * slerped, so the blend of two rigid frames stays a rigid frame.
 */
export function blendMatrices(out: mat4, a: mat4, b: mat4, t: number): mat4 {
  const s = blendScratch;
  mat4.getTranslation(s.ta, a);
  mat4.getTranslation(s.tb, b);
  mat4.getScaling(s.sa, a);
  mat4.getScaling(s.sb, b);
  mat4.getRotation(s.ra, a);
  mat4.getRotation(s.rb, b);
  vec3.lerp(s.ta, s.ta, s.tb, t);
  vec3.lerp(s.sa, s.sa, s.sb, t);
  quat.slerp(s.ra, s.ra, s.rb, t);
  return mat4.fromRotationTranslationScale(out, s.ra, s.ta, s.sa);
}

/** The model's derived nodes' matrices in `world` (16 per node), from their sources'. */
export function composeDerivedNodes(model: AnimatedModel, world: Float32Array): void {
  const s = blendScratch;
  for (const d of model.derivedNodes ?? []) {
    mat4.copy(s.ma, world.subarray(d.a * 16, d.a * 16 + 16));
    mat4.copy(s.mb, world.subarray(d.b * 16, d.b * 16 + 16));
    world.set(blendMatrices(s.ma, s.ma, s.mb, d.t), d.node * 16);
  }
}

/** The model a model's clips play on: the one it is posed through, else itself. */
export function posingModelOf(model: AnimatedModel): AnimatedModel {
  return model.proxy?.source ?? model;
}

/** Every node's model-space matrix in the model's rest pose (its nodes' own TRS), 16 per node. */
export function restWorldMatrices(model: AnimatedModel): Float32Array {
  const nodes = model.nodes ?? [];
  const out = new Float32Array(nodes.length * 16);
  const local = mat4.create();
  const visit = (index: number, parent: mat4 | undefined) => {
    const n = nodes[index];
    mat4.fromRotationTranslationScale(local, n.rotation, n.translation, n.scale);
    const world = out.subarray(index * 16, index * 16 + 16) as unknown as mat4;
    if (parent) mat4.multiply(world, parent, local);
    else mat4.copy(world, local);
    for (const child of n.children) visit(child, world);
  };
  for (const root of model.roots ?? []) visit(root, undefined);
  composeDerivedNodes(model, out);
  return out;
}

// Path -> node index for every node below the model's scene roots ("Bip001/Bip001_Pelvis").
export function nodePaths(
  nodes: readonly RigNode[],
  roots: readonly number[],
): Map<string, number> {
  const paths = new Map<string, number>();
  const visit = (index: number, prefix: string) => {
    for (const child of nodes[index].children) {
      const path = prefix ? `${prefix}/${nodes[child].name}` : nodes[child].name;
      paths.set(path, child);
      visit(child, path);
    }
  };
  for (const root of roots) {
    visit(root, '');
  }
  return paths;
}
