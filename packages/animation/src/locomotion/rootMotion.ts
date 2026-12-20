import { quat, vec3 } from 'gl-matrix';
import type { AnimatedModel } from '../rig';
import { sampleAnimationSampler } from '../clip/sampler';
import { sampleClipMotion } from '../clip/motion';
import type { AnimationClip, ClipFrame } from '../clip/types';
import { unityToModelSpace } from '../humanoid/binding';
import { sampleHumanoidMotion } from '../humanoid/clip';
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
 * `previous` → `time`), the way Mecanim blends root motion: the motion delta of each clip that has
 * one — a humanoid clip always, a generic one that says where it takes the body
 * (AnimationClip.motion) — by its weight, translations averaged and rotations slerped in, over
 * those clips' weight: a generic clip without motion moves nothing and dilutes nothing.
 *
 * The delta is a transform of the character's own frame where it stood before the advance, in
 * the model's space and units (a humanoid clip's normalized units × the Avatar's human scale).
 * Zero for a frame without such clips; a humanoid clip is one only on a model with an Avatar.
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
  for (const { clip, previous, time, weight } of contributions) {
    const { humanoid, motion } = clip;
    if (humanoid) {
      if (!rig) continue;
      const sample =
        humanoid.motion &&
        ((at: number, to: HumanoidRoot) => sampleHumanoidMotion(humanoid, at, to));
      motionDelta(sample, previous, time, clip.duration);
      vec3.scale(step.translation, step.translation, rig.scale);
      unityToModelSpace(step);
    } else if (motion) {
      motionDelta((at, to) => sampleClipMotion(motion, at, to), previous, time, clip.duration);
    } else {
      continue;
    }
    total += weight;
    vec3.scaleAndAdd(sum, sum, step.translation, weight);
    if (total > 0) quat.slerp(out.rotation, out.rotation, step.rotation, weight / total);
  }
  if (total > 0) vec3.scale(out.translation, sum, 1 / total);
  else vec3.set(out.translation, 0, 0, 0);
  return out;
}

// `step` = motion(previous)⁻¹ · motion(time); across the clip's end once when time < previous
// (only a looping clip goes back)
function motionDelta(
  sample: ((time: number, out: HumanoidRoot) => void) | undefined,
  previous: number,
  time: number,
  end: number,
): void {
  if (!sample || previous === time) {
    vec3.set(step.translation, 0, 0, 0);
    quat.identity(step.rotation);
    return;
  }
  if (time >= previous) {
    sample(previous, from);
    sample(time, to);
    relative(step, from, to);
    return;
  }
  sample(previous, from);
  sample(end, to);
  relative(wrap, from, to);
  sample(0, from);
  sample(time, to);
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
 * no clips. A contribution that says where its clip stands the character (`stance`) is taken at
 * its word.
 */
export function rootFrameOf(
  contributions: readonly AnimContribution[],
  out: HumanoidRoot,
): HumanoidRoot {
  vec3.set(out.translation, 0, 0, 0);
  quat.identity(out.rotation);
  let total = 0;
  for (const { clip, time, weight, stance } of contributions) {
    if (weight <= 0) continue;
    total += weight;
    if (stance) {
      vec3.copy(moved, stance.translation);
      quat.copy(carried, stance.rotation);
    } else {
      sampleCarriedFrame(clip.frame, time, moved, carried);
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

/**
 * Where a clip stands the character at `time`, in the model's space: its carried frame, else the
 * root motion its pose leaves out — a humanoid clip's as it was authored, in its scene, in units
 * of `humanScale` (the Avatar's); a generic clip's, of which only the way counts, from its start.
 */
export function sampleClipStance(
  { frame, humanoid, motion }: AnimationClip,
  time: number,
  humanScale: number,
  out: HumanoidRoot,
): void {
  if (!frame && humanoid) {
    sampleHumanoidMotion(humanoid, time, out);
    vec3.scale(out.translation, out.translation, humanScale);
    unityToModelSpace(out);
  } else if (!frame && motion) {
    sampleClipMotion(motion, 0, from);
    sampleClipMotion(motion, time, to);
    relative(out, from, to);
  } else {
    sampleCarriedFrame(frame, time, out.translation, out.rotation);
  }
}
