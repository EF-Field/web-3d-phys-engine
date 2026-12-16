import { quat, vec3 } from 'gl-matrix';
import type { AnimatedModel } from '../rig';
import { sampleAnimationSampler } from '../clip/sampler';
import type { AnimationClip, ClipFrame } from '../clip/types';
import { unityToModelSpace } from '../humanoid/binding';
import { sampleHumanoidMotion, type HumanoidClip } from '../humanoid/clip';
import type { HumanoidRoot } from '../humanoid/humanoid';
import type { AnimContribution } from '../graph/program';

const from: HumanoidRoot = { translation: vec3.create(), rotation: quat.create() };
const to: HumanoidRoot = { translation: vec3.create(), rotation: quat.create() };
const step: HumanoidRoot = { translation: vec3.create(), rotation: quat.create() };
const wrap: HumanoidRoot = { translation: vec3.create(), rotation: quat.create() };
const sum = vec3.create();
const sampled = new Float32Array(4);
const carried = quat.create();
const moved = vec3.create();

/**
 * How far the frame's clips moved the character over the last advance (AnimContribution's
 * `previous` → `time`), the way Mecanim blends root motion: each humanoid clip's motion delta
 * by its weight, translations averaged and rotations slerped in, over the humanoid weight —
 * the domain the body is blended in, so a generic clip moves nothing and dilutes nothing.
 *
 * The delta is a transform of the character's own frame where it stood before the advance, in
 * the model's space and units (the clips' normalized units × the Avatar's human scale). Zero
 * for a model without an Avatar or a frame without humanoid clips.
 */
export function rootMotionOf(
  model: AnimatedModel,
  contributions: readonly AnimContribution[],
  out: HumanoidRoot,
): HumanoidRoot {
  vec3.set(sum, 0, 0, 0);
  quat.identity(out.rotation);
  const rig = model.humanoid?.rig;
  let total = 0;
  if (rig) {
    for (const contribution of contributions) {
      const clip = contribution.clip.humanoid;
      if (!clip) continue;
      total += contribution.weight;
      motionDelta(clip, contribution.previous, contribution.time, contribution.clip.duration);
      vec3.scaleAndAdd(sum, sum, step.translation, contribution.weight);
      quat.slerp(out.rotation, out.rotation, step.rotation, contribution.weight / total);
    }
  }
  if (total > 0) vec3.scale(out.translation, sum, rig!.scale / total);
  else vec3.set(out.translation, 0, 0, 0);
  return unityToModelSpace(out);
}

// `step` = motion(previous)⁻¹ · motion(time); across the clip's end once when time < previous
// (only a looping clip goes back)
function motionDelta(clip: HumanoidClip, previous: number, time: number, end: number): void {
  if (!clip.motion || previous === time) {
    vec3.set(step.translation, 0, 0, 0);
    quat.identity(step.rotation);
    return;
  }
  if (time >= previous) {
    sampleHumanoidMotion(clip, previous, from);
    sampleHumanoidMotion(clip, time, to);
    relative(step, from, to);
    return;
  }
  sampleHumanoidMotion(clip, previous, from);
  sampleHumanoidMotion(clip, end, to);
  relative(wrap, from, to);
  sampleHumanoidMotion(clip, 0, from);
  sampleHumanoidMotion(clip, time, to);
  relative(step, from, to);
  // step = wrap · step
  vec3.transformQuat(step.translation, step.translation, wrap.rotation);
  vec3.add(step.translation, step.translation, wrap.translation);
  quat.multiply(step.rotation, wrap.rotation, step.rotation);
}

// out = a⁻¹ · b
function relative(out: HumanoidRoot, a: HumanoidRoot, b: HumanoidRoot): void {
  quat.conjugate(out.rotation, a.rotation);
  vec3.subtract(out.translation, b.translation, a.translation);
  vec3.transformQuat(out.translation, out.translation, out.rotation);
  quat.multiply(out.rotation, out.rotation, b.rotation);
}

/**
 * How far a clip's root motion raises the character from its start to its end, in the clip's
 * normalized units: negative where it brings the character down, 0 for a clip that moves nothing.
 */
export function rootRiseOf(clip: AnimationClip): number {
  if (!clip.humanoid) return 0;
  sampleHumanoidMotion(clip.humanoid, 0, from);
  sampleHumanoidMotion(clip.humanoid, clip.duration, to);
  return to.translation[1] - from.translation[1];
}

/**
 * Where the frame's clips carry the character's own frame (AnimationClip.frame), blended by
 * weight: a clip without one stands the character where the entity is (identity), so a
 * transition into or out of a carried clip carries it back gradually. Identity for a frame of
 * no clips. A contribution's `origin` places where its clip's frame starts.
 */
export function rootFrameOf(
  contributions: readonly AnimContribution[],
  out: HumanoidRoot,
): HumanoidRoot {
  vec3.set(out.translation, 0, 0, 0);
  quat.identity(out.rotation);
  let total = 0;
  for (const { clip, time, weight, origin } of contributions) {
    if (weight <= 0) continue;
    total += weight;
    sampleCarriedFrame(clip.frame, time, moved, carried);
    if (origin) {
      vec3.transformQuat(moved, moved, origin.rotation);
      vec3.add(moved, moved, origin.translation);
      quat.multiply(carried, origin.rotation, carried);
    }
    vec3.scaleAndAdd(out.translation, out.translation, moved, weight);
    quat.slerp(out.rotation, out.rotation, carried, weight / total);
  }
  if (total > 0) vec3.scale(out.translation, out.translation, 1 / total);
  return out;
}

/** Where a clip's carried frame stands at `time` (identity for a clip that carries none). */
export function sampleCarriedFrame(
  frame: ClipFrame | undefined,
  time: number,
  translation: vec3,
  rotation: quat,
): void {
  if (!frame) {
    vec3.set(translation, 0, 0, 0);
    quat.identity(rotation);
    return;
  }
  sampleAnimationSampler(frame.translation, time, 3, false, sampled, 0);
  vec3.set(translation, sampled[0], sampled[1], sampled[2]);
  sampleAnimationSampler(frame.rotation, time, 4, true, sampled, 0);
  quat.set(rotation, sampled[0], sampled[1], sampled[2], sampled[3]);
  quat.normalize(rotation, rotation);
}
