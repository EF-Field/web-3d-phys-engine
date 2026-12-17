import { quat, vec3 } from 'gl-matrix';
import { sampleAnimationSampler } from './sampler';
import type { AnimationClip, AnimationSampler } from './types';

/**
 * Where a generic clip takes the body that plays it (`extras.HGRP_motion`): a transform in the
 * model's space by time, of which only the way from one time to another counts. A humanoid clip's
 * is its own (HumanoidClip.motion).
 */
export interface ClipMotion {
  translation?: AnimationSampler;
  rotation?: AnimationSampler;
}

interface MotionExtrasJson {
  translation?: number;
  rotation?: number;
}

/** Read `extras.HGRP_motion` of an animation; undefined for a clip that takes the body nowhere. */
export function readClipMotionExtras(
  extras: unknown,
  samplers: readonly AnimationSampler[],
): ClipMotion | undefined {
  const json = (extras as { HGRP_motion?: MotionExtrasJson } | undefined)?.HGRP_motion;
  if (!json) return undefined;
  const at = (index: number | undefined) => {
    if (index === undefined) return undefined;
    const sampler = samplers[index];
    if (!sampler) throw new Error(`HGRP_motion names sampler ${index}, which does not exist`);
    return sampler;
  };
  return { translation: at(json.translation), rotation: at(json.rotation) };
}

const sampled = new Float32Array(4);

export function sampleClipMotion(
  motion: ClipMotion,
  time: number,
  out: { translation: vec3; rotation: quat },
): void {
  vec3.set(out.translation, 0, 0, 0);
  quat.identity(out.rotation);
  if (motion.translation) {
    sampleAnimationSampler(motion.translation, time, 3, false, sampled, 0);
    vec3.set(out.translation, sampled[0], sampled[1], sampled[2]);
  }
  if (motion.rotation) {
    sampleAnimationSampler(motion.rotation, time, 4, true, sampled, 0);
    quat.set(out.rotation, sampled[0], sampled[1], sampled[2], sampled[3]);
    quat.normalize(out.rotation, out.rotation);
  }
}

/** Where the clip takes the body from its start to its end, in the model's space. */
export function clipMotionWay({ motion, duration }: AnimationClip): vec3 {
  const way = vec3.create();
  if (!motion) return way;
  const at = { translation: vec3.create(), rotation: quat.create() };
  sampleClipMotion(motion, duration, at);
  vec3.copy(way, at.translation);
  sampleClipMotion(motion, 0, at);
  return vec3.subtract(way, way, at.translation);
}
