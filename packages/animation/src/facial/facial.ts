import { mat3, quat, vec3 } from 'gl-matrix';
import type { AnimationSampler } from '../clip/types';
import type { AnimatedModel } from '../rig';
import { sampleAnimationSampler } from '../clip/sampler';
import { copyAt, quatAt } from '../math';

/**
 * The data's facial layer (kb learnings animation-pipeline「脸部层数据：格式与求值规则」): face bones driven by
 * controller (ctrl) weights. A ctrl is a set of per-bone offsets from the rig's rest pose; a face
 * pose is the rest pose plus the weighted sum of the active ctrls' offsets — position and scale
 * add, the rotation adds in Euler space and is composed X first. The weights come from the
 * character's resting emotion, the face clip that accompanies the playing body clip, and the
 * auto-blink.
 */

export type FacialRegion = 'eyeR' | 'eyeL' | 'browR' | 'browL' | 'mouth' | 'other' | 'shader';

// facial.json, written by the converter beside the model (hgrp-cook facial)
interface FacialJson {
  rig: string;
  disableBlink: boolean;
  // frame / parentFrame: the bone's and its parent's FBX -> glb frame change,
  // [qx, qy, qz, qw, tx, ty, tz]; absent = the identity
  bones: {
    node: string;
    t: number[];
    e: number[];
    s: number[];
    frame?: number[];
    parentFrame?: number[];
  }[];
  ctrls: Record<
    string,
    {
      region: FacialRegion;
      bones: number[][];
      blendShapes?: { target: string; maxWeight: number }[];
    }
  >;
  emotion: {
    name: string;
    pose: Record<string, number>;
    blink?: FacialBlinkData;
  };
}

export interface FacialBlink {
  interval: number; // shortest gap between blinks, in seconds
  intervalRandomRange: number; // the gap is drawn uniformly from [interval, interval + range]
  speed: number; // playback rate of the blink clip
  duration: number;
  sampleRate: number;
  // Eye and brow curves only, in clip order. The first curve of each region carries `region`: the
  // ctrls of that region, which its value fades out
  curves: { ctrl: number; values: Float32Array; region?: Int32Array }[];
}

// The regions the blink evaluates: L/R eye, L/R brow
const BLINK_REGIONS: ReadonlySet<FacialRegion> = new Set(['eyeR', 'eyeL', 'browR', 'browL']);

export interface FacialRig {
  name: string;
  disableBlink: boolean;
  nodes: Int32Array; // face bone -> model node index
  rest: Float32Array; // 9 per bone: translation, Euler XYZ degrees, scale (FBX local terms)
  // Per bone whose glb frame is not the FBX's (framed = 1), the change a pose is written through:
  // parentFrame⁻¹ as rotation (4) + translation (3), frame as rotation (4) + translation (3), and
  // the scale's mapping into the frame (3×3, squared rotation entries). See applyFacialPose
  framed: Uint8Array;
  preQ: Float32Array;
  preT: Float32Array;
  postQ: Float32Array;
  postT: Float32Array;
  postS: Float32Array;
  ctrlNames: readonly string[];
  ctrlIndex: ReadonlyMap<string, number>;
  ctrlRegion: readonly FacialRegion[];
  // Per ctrl: the bones it moves and 9 offsets per bone (translation, Euler, scale)
  ctrlBones: Int32Array[];
  ctrlOffsets: Float32Array[];
  // The bones the mouth's ctrls move. No other region's ctrl moves one of them
  mouthBones: Int32Array;
  // The morph targets the ctrls drive, resolved to the model's mesh instances (a target name
  // may live on several meshes: pelica's two brows carry the same four)
  blendShapes: FacialBlendShape[];
  // The emotion the converter wrote beside the rig: what the face rests in unless told otherwise
  resting: FacialEmotion;
}

/** A face the character rests in: a weight per ctrl of its rig, and the blink it schedules. */
export interface FacialEmotion {
  name: string;
  pose: Float32Array;
  blink?: FacialBlink;
  speye?: FacialSpeye;
}

/** The eye darting an emotion plays: a face animation looped under the pose, added to it. */
export interface FacialSpeye {
  speed: number;
  duration: number;
  sampleRate: number;
  curves: { ctrl: number; values: Float32Array }[];
}

/** A face animation as the data gives it: dense weights per ctrl name. */
export interface FacialAnimData {
  duration: number;
  sampleRate: number;
  curves: Record<string, ArrayLike<number>>;
}

/** A blink as the data gives it: a face animation (dense per-ctrl weights) and its schedule. */
export interface FacialBlinkData {
  interval: number;
  intervalRandomRange: number;
  speed: number;
  duration: number;
  sampleRate: number;
  curves: Record<string, ArrayLike<number>>;
}

export interface FacialBlendShape {
  ctrl: number;
  instance: number; // AnimatedModel.instances index
  target: number; // morph target index on that instance's mesh
  maxWeight: number;
}

/**
 * A face animation built for one rig (a motion file's expressions mapped onto its ctrls): its
 * ctrl weights at a time, added into the rig's weights.
 */
export interface FacialSampler {
  // The regions it keys, whose resting pose gives way while it plays
  regions: ReadonlySet<FacialRegion>;
  pausesBlink: boolean;
  add(time: number, out: Float32Array): void;
}

/** A face clip as it ships in a body clip's glb (`extras.HGRP_facial`). */
export interface FacialClip {
  clip: string;
  duration: number;
  additive: boolean;
  override: boolean;
  pauseAutoBlink: boolean;
  curves: { ctrl: string; sampler: AnimationSampler }[];
}

interface FacialExtrasJson {
  clip: string;
  duration: number;
  additive?: boolean;
  override?: boolean;
  pauseAutoBlink?: boolean;
  curves: Record<string, number>;
}

/** Read `extras.HGRP_facial` of an animation; undefined for a clip without a face clip. */
export function readFacialClipExtras(
  extras: unknown,
  samplers: readonly AnimationSampler[],
): FacialClip | undefined {
  const json = (extras as { HGRP_facial?: FacialExtrasJson } | undefined)?.HGRP_facial;
  if (!json) return undefined;
  return {
    clip: json.clip,
    duration: json.duration,
    additive: Boolean(json.additive),
    override: Boolean(json.override),
    pauseAutoBlink: Boolean(json.pauseAutoBlink),
    curves: Object.entries(json.curves).map(([ctrl, index]) => {
      const sampler = samplers[index];
      if (!sampler)
        throw new Error(`HGRP_facial: ${ctrl} names sampler ${index}, which does not exist`);
      return { ctrl, sampler };
    }),
  };
}

const AXES: readonly [number, number, number][] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];
const axisScratch = quat.create();

// Euler XYZ in degrees, X applied first: q = qZ · qY · qX
function eulerXYZ(out: quat, x: number, y: number, z: number): quat {
  quat.setAxisAngle(out, AXES[2], (z * Math.PI) / 180);
  quat.multiply(out, out, quat.setAxisAngle(axisScratch, AXES[1], (y * Math.PI) / 180));
  quat.multiply(out, out, quat.setAxisAngle(axisScratch, AXES[0], (x * Math.PI) / 180));
  return out;
}

/**
 * Bind the converter's facial.json to the model's node hierarchy (by node name) and keep it on
 * the model. Throws when a face bone is not a node of the model — the converter checks it, so a
 * mismatch means facial.json is not from this model's conversion.
 */
export function attachFacialRig(model: AnimatedModel, facialJson: unknown): FacialRig {
  if (!model.nodes) throw new Error('attachFacialRig: the model carries no node hierarchy');
  const json = facialJson as FacialJson;
  const nodeByName = new Map(model.nodes.map((node, i) => [node.name, i]));
  const boneCount = json.bones.length;
  const nodes = new Int32Array(boneCount);
  const rest = new Float32Array(boneCount * 9);
  const framed = new Uint8Array(boneCount);
  const preQ = new Float32Array(boneCount * 4);
  const preT = new Float32Array(boneCount * 3);
  const postQ = new Float32Array(boneCount * 4);
  const postT = new Float32Array(boneCount * 3);
  const postS = new Float32Array(boneCount * 9);
  const q = quat.create();
  const t = vec3.create();
  const m = mat3.create();
  json.bones.forEach((bone, b) => {
    const node = nodeByName.get(bone.node);
    if (node === undefined) throw new Error(`attachFacialRig: no node ${bone.node} on the model`);
    nodes[b] = node;
    rest.set([...bone.t, ...bone.e, ...bone.s], b * 9);
    const parent = bone.parentFrame ?? IDENTITY_FRAME;
    const own = bone.frame ?? IDENTITY_FRAME;
    framed[b] = bone.frame || bone.parentFrame ? 1 : 0;
    quat.invert(q, parent.slice(0, 4));
    preQ.set(q as Float32Array, b * 4);
    vec3.transformQuat(t, parent.slice(4, 7), q);
    preT.set(vec3.negate(t, t) as Float32Array, b * 3);
    postQ.set(own.slice(0, 4), b * 4);
    postT.set(own.slice(4, 7), b * 3);
    mat3.fromQuat(m, own.slice(0, 4));
    for (let k = 0; k < 9; k++) postS[b * 9 + k] = m[k] * m[k];
  });
  const ctrlNames = Object.keys(json.ctrls);
  const ctrlIndex = new Map(ctrlNames.map((name, i) => [name, i]));
  const ctrlRegion = ctrlNames.map((name) => json.ctrls[name].region);
  const ctrlBones = ctrlNames.map((name) => Int32Array.from(json.ctrls[name].bones, (o) => o[0]));
  const ctrlOffsets = ctrlNames.map((name) => {
    const rows = json.ctrls[name].bones;
    const out = new Float32Array(rows.length * 9);
    rows.forEach((row, i) => out.set(row.slice(1, 10), i * 9));
    return out;
  });
  const mouthBones = Int32Array.from(
    new Set(ctrlBones.flatMap((bones, c) => (ctrlRegion[c] === 'mouth' ? [...bones] : []))),
  );
  const blendShapes: FacialBlendShape[] = [];
  ctrlNames.forEach((name, ctrl) => {
    for (const shape of json.ctrls[name].blendShapes ?? []) {
      model.instances.forEach((instance, i) => {
        const target = model.meshes[instance.meshIndex].targetNames?.indexOf(shape.target) ?? -1;
        if (target >= 0)
          blendShapes.push({ ctrl, instance: i, target, maxWeight: shape.maxWeight });
      });
    }
  });
  const rig: FacialRig = {
    name: json.rig,
    disableBlink: json.disableBlink,
    nodes,
    rest,
    framed,
    preQ,
    preT,
    postQ,
    postT,
    postS,
    ctrlNames,
    ctrlIndex,
    ctrlRegion,
    ctrlBones,
    ctrlOffsets,
    mouthBones,
    blendShapes,
    resting: { name: json.emotion.name, pose: new Float32Array(ctrlNames.length) },
  };
  rig.resting = facialEmotion(rig, json.emotion.name, json.emotion.pose, json.emotion.blink);
  model.facial = rig;
  return rig;
}

/** An emotion's pose and blink on `rig`; ctrls the rig lacks are left out. */
export function facialEmotion(
  rig: Pick<FacialRig, 'ctrlNames' | 'ctrlIndex' | 'ctrlRegion'>,
  name: string,
  weights: Readonly<Record<string, number>>,
  blinkData?: FacialBlinkData,
  speyeData?: FacialAnimData & { speed: number },
): FacialEmotion {
  const { ctrlNames, ctrlIndex, ctrlRegion } = rig;
  const pose = new Float32Array(ctrlNames.length);
  for (const [ctrl, weight] of Object.entries(weights)) {
    const c = ctrlIndex.get(ctrl);
    if (c !== undefined) pose[c] = weight;
  }
  const blinkRegions = new Set<FacialRegion>();
  const blink: FacialBlink | undefined = blinkData && {
    interval: blinkData.interval,
    intervalRandomRange: blinkData.intervalRandomRange,
    speed: blinkData.speed,
    duration: blinkData.duration,
    sampleRate: blinkData.sampleRate,
    curves: Object.entries(blinkData.curves).flatMap(([ctrl, values]) => {
      const c = ctrlIndex.get(ctrl);
      if (c === undefined || !BLINK_REGIONS.has(ctrlRegion[c])) return [];
      const curve: FacialBlink['curves'][number] = { ctrl: c, values: Float32Array.from(values) };
      if (!blinkRegions.has(ctrlRegion[c])) {
        blinkRegions.add(ctrlRegion[c]);
        curve.region = Int32Array.from(
          ctrlNames.flatMap((_, i) => (ctrlRegion[i] === ctrlRegion[c] ? [i] : [])),
        );
      }
      return [curve];
    }),
  };
  const speye: FacialSpeye | undefined = speyeData && {
    speed: speyeData.speed,
    duration: speyeData.duration,
    sampleRate: speyeData.sampleRate,
    curves: Object.entries(speyeData.curves).flatMap(([ctrl, values]) => {
      const c = ctrlIndex.get(ctrl);
      return c === undefined ? [] : [{ ctrl: c, values: Float32Array.from(values) }];
    }),
  };
  return { name, pose, blink, speye };
}

/** Add the eye darting at `time` (seconds of play, looped) to `weights`. */
export function applySpeyeWeights(speye: FacialSpeye, time: number, weights: Float32Array): void {
  const length = speye.duration * speye.sampleRate;
  if (!(length > 0)) return;
  const frame = (time * speye.sampleRate) % length;
  const f0 = Math.floor(frame);
  const u = frame - f0;
  for (const { ctrl, values } of speye.curves) {
    const a = values[Math.min(f0, values.length - 1)];
    const b = values[Math.min(f0 + 1, values.length - 1)];
    weights[ctrl] += a + (b - a) * u;
  }
}

const sampleScratch = new Float32Array(1);

/**
 * The ctrl weights at `clipTime` of the playing body clip: the resting emotion's `pose`, with the regions
 * the face clip keys replaced by its curves. A face clip is authored per region (its eye curves
 * fade `normal` out while another eye ctrl fades in), so a region it keys is entirely its own.
 * Curves for ctrls this rig lacks (a clip of another character) are skipped.
 */
export function facialClipWeights(
  rig: FacialRig,
  pose: Float32Array,
  clip: FacialClip | undefined,
  clipTime: number,
  out: Float32Array,
): void {
  out.set(pose);
  if (!clip) return;
  const keyed = new Set<FacialRegion>();
  for (const curve of clip.curves) {
    const c = rig.ctrlIndex.get(curve.ctrl);
    if (c !== undefined) keyed.add(rig.ctrlRegion[c]);
  }
  for (let c = 0; c < out.length; c++) if (keyed.has(rig.ctrlRegion[c])) out[c] = 0;
  const time = Math.min(Math.max(clipTime, 0), clip.duration);
  for (const curve of clip.curves) {
    const c = rig.ctrlIndex.get(curve.ctrl);
    if (c === undefined) continue;
    sampleAnimationSampler(curve.sampler, time, 1, false, sampleScratch, 0);
    out[c] = sampleScratch[0];
  }
}

const clamp01 = (x: number) => Math.min(Math.max(x, 0), 1);

/**
 * Lay the blink clip at `blinkTime` (seconds into the blink) over `weights`, per region and
 * non-additively: the region's first curve fades every ctrl of the region out by its value, then
 * each curve sets its ctrl. A closing eye thus takes over from whatever eye shape the emotion or
 * the face clip holds instead of adding to it.
 */
export function applyBlinkWeights(
  blink: FacialBlink,
  blinkTime: number,
  weights: Float32Array,
): void {
  const frame = Math.min(blinkTime, blink.duration) * blink.sampleRate;
  const f0 = Math.floor(frame);
  const u = frame - f0;
  const sample = (values: Float32Array) => {
    const a = values[Math.min(f0, values.length - 1)];
    const b = values[Math.min(f0 + 1, values.length - 1)];
    return clamp01(a + (b - a) * u);
  };
  for (const { values, region } of blink.curves) {
    if (!region) continue;
    const keep = 1 - sample(values);
    for (let i = 0; i < region.length; i++) weights[region[i]] *= keep;
  }
  for (const { ctrl, values } of blink.curves) weights[ctrl] = sample(values);
}

/**
 * Clamp the ctrl weights to [0, 1] before they pose anything, every ctrl but the shader ones
 * (EMorphPartType.Other in the rig data): a face clip and the emotion can otherwise push a ctrl
 * past its authored extreme.
 */
export function clampFacialWeights(rig: FacialRig, weights: Float32Array): void {
  for (let c = 0; c < weights.length; c++)
    if (rig.ctrlRegion[c] !== 'shader') weights[c] = clamp01(weights[c]);
}

const IDENTITY_FRAME = [0, 0, 0, 1, 0, 0, 0];

/** Animator.StringToHash('AnimEmotionWeight'): the body clip's claim on the face, see facialApplyWeight. */
export const ANIM_EMOTION_WEIGHT_HASH = 3159867934;

/**
 * How much of the face rig's pose replaces the body clip's face channels, from the clip's
 * `AnimEmotionWeight` curve (0 where no playing clip drives it): the rig's apply weight is
 * clamp01(1 − it). Clips that act with the face themselves — laevat's `relax_sp_01` eats a cherry
 * with the mouth its own curves open, and has no face clip — key it at 1 and switch the rig off.
 */
export function facialApplyWeight(animEmotionWeight: number): number {
  return clamp01(1 - animEmotionWeight);
}

const faceQ = quat.create();
const faceT = vec3.create();
const faceS = vec3.create();
const baseQ = quat.create();
const baseT = vec3.create();
const baseS = vec3.create();
const clipQ = quat.create();
const frameT = vec3.create();
const framePreQ = quat.create();
const framePostQ = quat.create();
let accum = new Float32Array(0);
const NO_WEIGHTS = new Float32Array(0);

/**
 * One face bone's local transform in the glb's terms, from 9 FBX-local floats (translation,
 * Euler XYZ degrees, scale) at `src[a..a+9)`.
 *
 * The rig's pose (rest plus the ctrls' offsets) is a local transform in the FBX's terms — at rest,
 * the prefab's own pose, which the body clips key on the bones the rig leaves alone too — and is
 * written into the glb's as parentFrame⁻¹ · pose · frame, the change every clip channel went
 * through (hgrp-cook clip-glb bindFrame). The glb rest is no stand-in for it: it is the
 * meshes' bind, which dapan's head bones hold 20° and 4 cm off the prefab pose that his glasses'
 * joint keeps, and Blender re-frames some nodes (zhuangfy's eyes sit 2 cm off their FBX frame).
 * The scale goes through the frame's rotation exactly when that rotation permutes axes, the only
 * kind the face rigs have.
 */
function rigBoneLocal(
  rig: FacialRig,
  b: number,
  src: Float32Array,
  a: number,
  outT: vec3,
  outQ: quat,
  outS: vec3,
): void {
  eulerXYZ(outQ, src[a + 3], src[a + 4], src[a + 5]);
  if (!rig.framed[b]) {
    vec3.set(outT, src[a], src[a + 1], src[a + 2]);
    vec3.set(outS, src[a + 6], src[a + 7], src[a + 8]);
    return;
  }
  // t' = preT + preQ · (t + q · (s ∘ postT)), q' = preQ · q · postQ
  const postT = b * 3;
  vec3.set(
    frameT,
    src[a + 6] * rig.postT[postT],
    src[a + 7] * rig.postT[postT + 1],
    src[a + 8] * rig.postT[postT + 2],
  );
  vec3.transformQuat(frameT, frameT, outQ);
  vec3.set(outT, src[a], src[a + 1], src[a + 2]);
  vec3.add(outT, outT, frameT);
  const preQ = quatAt(framePreQ, rig.preQ, b * 4);
  vec3.transformQuat(outT, outT, preQ);
  for (let k = 0; k < 3; k++) outT[k] += rig.preT[b * 3 + k];
  quat.multiply(outQ, preQ, outQ);
  quat.multiply(outQ, outQ, quatAt(framePostQ, rig.postQ, b * 4));
  // The scale in the frame's axes: diag(Rᵀ · S · R), R the frame's rotation
  const postS = b * 9;
  for (let i = 0; i < 3; i++) {
    outS[i] =
      rig.postS[postS + i * 3] * src[a + 6] +
      rig.postS[postS + i * 3 + 1] * src[a + 7] +
      rig.postS[postS + i * 3 + 2] * src[a + 8];
  }
}

// accum <- the rig's rest plus the weighted offsets of its ctrls
function accumulateCtrls(rig: FacialRig, weights: Float32Array): void {
  const size = rig.nodes.length * 9;
  if (accum.length < size) accum = new Float32Array(size);
  copyAt(accum, 0, rig.rest, 0, size);
  for (let c = 0; c < weights.length; c++) {
    const w = weights[c];
    if (w === 0) continue;
    const bones = rig.ctrlBones[c];
    const offsets = rig.ctrlOffsets[c];
    for (let i = 0; i < bones.length; i++) {
      const base = bones[i] * 9;
      for (let k = 0; k < 9; k++) accum[base + k] += w * offsets[i * 9 + k];
    }
  }
}

export interface FaceBonePose {
  translation: vec3;
  rotation: quat;
  scale: vec3;
}

/** The face bones' local transforms under ctrl `weights` (none: the rig's own rest), by model node. */
export function facialPoseOf(rig: FacialRig, weights?: Float32Array): Map<number, FaceBonePose> {
  accumulateCtrls(rig, weights ?? NO_WEIGHTS);
  const pose = new Map<number, FaceBonePose>();
  rig.nodes.forEach((node, b) => {
    const bone = { translation: vec3.create(), rotation: quat.create(), scale: vec3.create() };
    rigBoneLocal(rig, b, accum, b * 9, bone.translation, bone.rotation, bone.scale);
    pose.set(node, bone);
  });
  return pose;
}

// Turns a node's rotation toward faceQ by `weight`, as Quaternion.Lerp: the shorter way round,
// then normalized
function turnToFace(rotations: Float32Array, node: number, weight: number): void {
  quatAt(clipQ, rotations, node * 4);
  if (quat.dot(clipQ, faceQ) < 0) quat.scale(faceQ, faceQ, -1);
  quat.lerp(faceQ, clipQ, faceQ, weight);
  quat.normalize(faceQ, faceQ);
  rotations.set(faceQ as Float32Array, node * 4);
}

/**
 * Pose the face bones from `weights` in the local TRS buffers, over what the body clip keyed on
 * them, with the rig's apply weight w (facialApplyWeight): at w = 1 the rig's pose replaces the
 * clip's outright, at w = 0 the clip keeps the face, between them the rotation is lerped
 * (Quaternion.Lerp) toward the rig's pose and translation and scale get w times the rig's offset
 * from its rest.
 *
 * Every face bone is written, not only those a weighted ctrl moves: the whole rig starts from its
 * basePose before the ctrls' offsets are added, so a ctrl that falls to zero leaves no stale offset
 * behind.
 */
export function applyFacialPose(
  rig: FacialRig,
  weights: Float32Array,
  applyWeight: number,
  translations: Float32Array,
  rotations: Float32Array,
  scales: Float32Array,
): void {
  if (applyWeight <= 0) return;
  const boneCount = rig.nodes.length;
  accumulateCtrls(rig, weights);
  const full = applyWeight >= 1;
  for (let b = 0; b < boneCount; b++) {
    const node = rig.nodes[b];
    rigBoneLocal(rig, b, accum, b * 9, faceT, faceQ, faceS);
    if (full) {
      translations.set(faceT as Float32Array, node * 3);
      rotations.set(faceQ as Float32Array, node * 4);
      scales.set(faceS as Float32Array, node * 3);
      continue;
    }
    rigBoneLocal(rig, b, rig.rest, b * 9, baseT, baseQ, baseS);
    for (let k = 0; k < 3; k++) {
      translations[node * 3 + k] += applyWeight * (faceT[k] - baseT[k]);
      scales[node * 3 + k] += applyWeight * (faceS[k] - baseS[k]);
    }
    turnToFace(rotations, node, applyWeight);
  }
}

/**
 * Takes the mouth's bones by `weight` from where they are to the pose `weights` give them, every
 * other bone left alone: lips over a face the body clip drives on the bones itself. The mouth
 * gives way entirely (translation and scale are lerped, unlike applyFacialPose's), as a spoken
 * vowel replaces the mouth the clip holds and does not add to it.
 */
export function applyFacialMouth(
  rig: FacialRig,
  weights: Float32Array,
  weight: number,
  translations: Float32Array,
  rotations: Float32Array,
  scales: Float32Array,
): void {
  if (weight <= 0) return;
  accumulateCtrls(rig, weights);
  for (const b of rig.mouthBones) {
    const node = rig.nodes[b];
    rigBoneLocal(rig, b, accum, b * 9, faceT, faceQ, faceS);
    for (let k = 0; k < 3; k++) {
      translations[node * 3 + k] += weight * (faceT[k] - translations[node * 3 + k]);
      scales[node * 3 + k] += weight * (faceS[k] - scales[node * 3 + k]);
    }
    turnToFace(rotations, node, weight);
  }
}

/**
 * Adds the ctrl-driven blendshapes to the instances' morph weights, which the sampling stage reset
 * to the meshes' defaults this frame. Each ctrl contributes weight × maxWeight; ctrls driving one
 * target add up, the same linear rule as the bone offsets (an assumption: the rig data does not say
 * how Unity combines them), scaled by the rig's apply weight, which governs the eyebrow blendshapes
 * as it governs the bones.
 */
export function applyFacialBlendShapes(
  rig: FacialRig,
  weights: Float32Array,
  applyWeight: number,
  morphWeights: readonly (Float32Array | undefined)[],
): void {
  if (applyWeight <= 0) return;
  for (const shape of rig.blendShapes) {
    const w = weights[shape.ctrl] * applyWeight;
    const target = morphWeights[shape.instance];
    if (w !== 0 && target) target[shape.target] += w * shape.maxWeight;
  }
}
