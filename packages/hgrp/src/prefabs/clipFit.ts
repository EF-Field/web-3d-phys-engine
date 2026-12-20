import type { AnimationClip } from '@animation/clip/types';
import { attachFacialRig } from '@animation/facial/facial';
import type { ClipSkeleton } from '@animation/retarget/branch';
import { refitClipFace } from '@animation/retarget/face';
import type { AnimatedModel } from '@animation/rig';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { readJson } from '@renderer/assets/download';
import type { HGRPClipSource } from '../assets/sources';
import type { HGRPContent } from '../content';

const HEAD = 'Bip001_Head';

// A character's prefab root, which a clip baked on its rig keeps (`chr_0024_deepfin_uimodel`)
const PREFAB_ROOT = /^chr_\d+_([a-z0-9]+)_/;

/**
 * What fits `clip` to `model` when it comes from another character or a body type's set: its face,
 * ears and hair, which no Avatar retargets, are carried over from the build it was baked on.
 * Undefined for the character's own clips.
 */
export function hgrpClipFit(
  content: HGRPContent,
  model: GLTFModel,
  clip: HGRPClipSource,
): ((animation: AnimationClip, skeleton: ClipSkeleton) => Promise<void>) | undefined {
  if (clip.own) return undefined;
  return async (animation, skeleton) => {
    const source: AnimatedModel = { ...skeleton, meshes: [], instances: [] };
    // A shared set's folder names no character: its clips were baked on one all the same
    const actor = clip.folder.startsWith('_')
      ? PREFAB_ROOT.exec(skeleton.nodes[skeleton.roots[0]]?.name ?? '')?.[1]
      : clip.folder;
    const facial = actor && content.assets.file(`${actor}/facial.json`);
    if (facial) attachFacialRig(source, await readJson(facial));
    refitClipFace(animation, source, model, HEAD);
  };
}
