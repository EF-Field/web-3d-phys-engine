import type { AnimationClip } from '@animation/clip/types';
import { ANIM_EMOTION_WEIGHT_HASH, type FacialRig } from '@animation/facial/facial';
import type { HGRPClipTag } from '../formats/clips';

// What part of the face's bones a clip keys where it acts with the face itself
const ACTS_FACE = 0.5;

/**
 * `clip` as a cutscene plays it: its props seen and the weapon not (`cutscene`),
 * and the face left to the clip where it keys the face's bones without
 * naming an expression to play — the resting face would cover it.
 */
export function hgrpPerformedClip(
  clip: AnimationClip,
  name: string,
  rig: Pick<FacialRig, 'nodes'> | undefined,
): AnimationClip {
  const tag: HGRPClipTag = 'cutscene';
  const keyed = new Set(clip.channels.map(({ node }) => node));
  const face = rig ? [...rig.nodes] : [];
  const actsFace =
    !clip.facial &&
    !clip.parameters.some(({ hash }) => hash === ANIM_EMOTION_WEIGHT_HASH) &&
    face.length > 0 &&
    face.filter((node) => keyed.has(node)).length >= face.length * ACTS_FACE;
  const parameters = actsFace
    ? [
        ...clip.parameters,
        {
          name: 'AnimEmotionWeight',
          hash: ANIM_EMOTION_WEIGHT_HASH,
          sampler: {
            input: new Float32Array([0]),
            output: new Float32Array([1]),
            interpolation: 'STEP' as const,
          },
        },
      ]
    : clip.parameters;
  return { ...clip, name, parameters, tags: new Set([...(clip.tags ?? []), tag]) };
}
