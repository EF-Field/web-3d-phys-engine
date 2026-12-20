import type { Animation, Document, Node } from '@gltf-transform/core';
import type { AnimationClip, AnimationChannel, AnimationSampler } from '@animation/clip/types';
import type { GLTFModel, GLTFSkin } from './GltfModel';
import type { RigNode } from '@animation/rig';
import { nodePaths } from '@animation/rig';
import type { ClipSkeleton } from '@animation/retarget/branch';
import { readAccessorFloats } from './accessor';
import { readAdditiveReferenceExtras } from '@animation/clip/additive';
import { readClipMotionExtras } from '@animation/clip/motion';
import { readClipObjectExtras } from '@animation/clip/objects';
import { readClipEventExtras } from '@animation/clip/events';
import { readClipParameterExtras } from '@animation/clip/parameters';
import { readFacialClipExtras } from '@animation/facial/facial';
import { readHumanoidClipExtras } from '@animation/humanoid/clip';

// glTF animation channels address nodes by index inside their own document, so a clip that
// ships in its own file — hgrp-cook anim-convert writes one glb per clip holding the
// character's node hierarchy, no meshes, and one animation — is joined onto a model by node
// PATH: the node names from the scene root down, the root itself excluded so a clip exported
// under another prefab name still matches. It is the key the baker matched the Unity curves on.
// A scene root is joined by its own name, `/<name>` (no path below a root starts with `/`): a
// document whose scene holds several roots (a UE skeleton's root bone beside the mesh nodes
// whose morph weights a clip drives) has no prefab name to strip.

export function convertGLTFAnimations(
  animations: readonly Animation[],
  nodeIndexOf: (node: Node) => number | undefined,
  nodeAt: (path: string) => number | undefined,
): { animations: AnimationClip[]; droppedChannels: number } {
  let droppedChannels = 0;
  const converted = animations.map((animation) => {
    const sourceSamplers = animation.listSamplers();
    const samplerIndices = new Map(sourceSamplers.map((sampler, i) => [sampler, i]));
    let duration = 0;

    const samplers: AnimationSampler[] = sourceSamplers.map((sampler) => {
      const inputAccessor = sampler.getInput();
      const outputAccessor = sampler.getOutput();
      const input = inputAccessor ? readAccessorFloats(inputAccessor) : new Float32Array();
      duration = Math.max(duration, input[input.length - 1] ?? 0);
      return {
        input,
        output: outputAccessor ? readAccessorFloats(outputAccessor) : new Float32Array(),
        interpolation: (sampler.getInterpolation() ??
          'LINEAR') as AnimationSampler['interpolation'],
      };
    });

    // A channel with no target node or sampler is legal-but-inert glTF; one whose node the
    // model does not have belongs to another rig. Both are dropped here so the sampling loop
    // stays free of null checks.
    const channels = animation.listChannels().flatMap((channel): AnimationChannel[] => {
      const target = channel.getTargetNode();
      const sampler = channel.getSampler();
      const path = channel.getTargetPath();
      const node = target ? nodeIndexOf(target) : undefined;
      if (node === undefined || !sampler || !path) {
        droppedChannels++;
        return [];
      }
      return [
        {
          node,
          path: path as AnimationChannel['path'],
          sampler: samplerIndices.get(sampler)!,
        },
      ];
    });

    const { objects, dropped } = readClipObjectExtras(animation.getExtras(), samplers, nodeAt);
    droppedChannels += dropped;
    return {
      name: animation.getName(),
      channels,
      samplers,
      duration,
      humanoid: readHumanoidClipExtras(animation.getExtras(), samplers),
      motion: readClipMotionExtras(animation.getExtras(), samplers),
      facial: readFacialClipExtras(animation.getExtras(), samplers),
      parameters: readClipParameterExtras(animation.getExtras(), samplers),
      objects,
      events: readClipEventExtras(animation.getExtras()),
      additiveReference: readAdditiveReferenceExtras(animation.getExtras(), nodeAt),
    };
  });
  return { animations: converted, droppedChannels };
}

/** A document's node hierarchy at rest, and each node's index in it. */
function documentSkeleton(doc: Document): ClipSkeleton & { nodeIndices: Map<Node, number> } {
  const root = doc.getRoot();
  const sourceNodes = root.listNodes();
  const nodeIndices = new Map<Node, number>(sourceNodes.map((node, i) => [node, i]));
  const nodes: RigNode[] = sourceNodes.map((node) => ({
    name: node.getName(),
    translation: [...node.getTranslation()] as [number, number, number],
    rotation: [...node.getRotation()] as [number, number, number, number],
    scale: [...node.getScale()] as [number, number, number],
    children: node.listChildren().map((child) => nodeIndices.get(child)!),
  }));
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  const roots = (scene?.listChildren() ?? []).map((node) => nodeIndices.get(node)!);
  return { nodes, roots, nodeIndices };
}

/** The skeleton a clip document was baked on. */
export function clipDocumentSkeleton(doc: Document): ClipSkeleton {
  const { nodes, roots } = documentSkeleton(doc);
  return { nodes, roots };
}

/**
 * Extract the posing data a static load throws away: the node hierarchy (kept as local TRS
 * so animation channels can drive t/r/s independently), the skins' joint lists and inverse
 * bind matrices, and the animation clips. Returns nothing for a document with neither a
 * skin nor an animation, so static models keep their flattened-instance representation —
 * unless `posed`: a model whose clips are attached afterwards (attachGLTFClips) needs its
 * hierarchy whatever its own document carries.
 */
export function extractGLTFRig(doc: Document, posed = false): Partial<GLTFModel> {
  const root = doc.getRoot();
  const sourceSkins = root.listSkins();
  const sourceAnimations = root.listAnimations();
  if (!posed && sourceSkins.length === 0 && sourceAnimations.length === 0) {
    return {};
  }

  const { nodes, roots, nodeIndices } = documentSkeleton(doc);

  const skins: GLTFSkin[] = sourceSkins.map((skin) => ({
    joints: skin.listJoints().map((joint) => nodeIndices.get(joint)!),
    inverseBindMatrices: new Float32Array(
      (skin.getInverseBindMatrices()?.getArray() as ArrayLike<number>) ?? [],
    ),
  }));

  const paths = nodePaths(nodes, roots);
  const { animations } = convertGLTFAnimations(
    sourceAnimations,
    (node) => nodeIndices.get(node),
    (path) => paths.get(path),
  );

  return { nodes, roots, skins, animations };
}

function documentNodePaths(doc: Document): Map<Node, string> {
  const paths = new Map<Node, string>();
  const visit = (node: Node, prefix: string) => {
    for (const child of node.listChildren()) {
      const path = prefix ? `${prefix}/${child.getName()}` : child.getName();
      paths.set(child, path);
      visit(child, path);
    }
  };
  const root = doc.getRoot();
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  for (const node of scene?.listChildren() ?? []) {
    paths.set(node, `/${node.getName()}`);
    visit(node, '');
  }
  return paths;
}

/**
 * A clip document's animations, channels re-addressed by node path to the model whose paths
 * are given (nodePaths of its hierarchy). Reports how many channels named a node it lacks.
 */
export function convertGLTFClipDocument(
  clipDoc: Document,
  modelPaths: ReadonlyMap<string, number>,
): { animations: AnimationClip[]; droppedChannels: number } {
  const clipPaths = documentNodePaths(clipDoc);
  return convertGLTFAnimations(
    clipDoc.getRoot().listAnimations(),
    (node) => {
      const path = clipPaths.get(node);
      return path === undefined ? undefined : modelPaths.get(path);
    },
    (path) => modelPaths.get(path),
  );
}

/** The node paths a clip document is joined onto the model by. */
export function modelNodePaths(model: GLTFModel): Map<string, number> {
  if (!model.nodes || !model.roots) {
    throw new Error('the model carries no node hierarchy to join clips onto');
  }
  const paths = nodePaths(model.nodes, model.roots);
  for (const root of model.roots) paths.set(`/${model.nodes[root].name}`, root);
  return paths;
}

// Append a clip document's animations to a rigged model, channels re-addressed to the model's
// nodes by path. Returns what was attached and how many channels named a node the model lacks.
export function attachGLTFClips(
  model: GLTFModel,
  clipDoc: Document,
): { attached: AnimationClip[]; droppedChannels: number } {
  const { animations, droppedChannels } = convertGLTFClipDocument(clipDoc, modelNodePaths(model));
  model.animations = [...(model.animations ?? []), ...animations];
  return { attached: animations, droppedChannels };
}
