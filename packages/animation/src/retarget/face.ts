import { quat, vec3 } from 'gl-matrix';
import { sampleAnimationSampler } from '../clip/sampler';
import type { AnimationClip, AnimationSampler } from '../clip/types';
import {
  ANIM_EMOTION_WEIGHT_HASH,
  type FaceBonePose,
  type FacialRegion,
  type FacialRig,
  facialPoseOf,
} from '../facial/facial';
import { quatAt, vec3At } from '../math';
import { nodePaths } from '../rig';
import {
  type BranchModel,
  branchRefit,
  neutralPose,
  refitClipBranch,
  refitRotation,
  refitTranslation,
} from './branch';

const EYES: readonly FacialRegion[] = ['eyeL', 'eyeR'];

// A bone's motion is six numbers: metres it goes, and its turn as a rotation vector times this
// lever, so that both weigh as the distance the skin around the joint moves
const SIZE = 6;
const LEVER = 0.01;

/**
 * Carries what `clip` does below the node named `head` from the model it was baked on to the one
 * it plays on, in place: refitClipBranch, then each eye made to shut as the target's own does.
 *
 * Lids have to meet, and how far each goes to get there is the shape of the eye: the source's way
 * taken in millimetres shuts the target's eye beside its own shut eye. Both rigs hold a shut eye,
 * the one they blink with, so as far as the clip shuts the source's eye, the target's is given
 * what its own shut eye has over the source's.
 */
export function refitClipFace(
  clip: AnimationClip,
  source: BranchModel,
  target: BranchModel,
  head: string,
): void {
  refitClipBranch(clip, source, target, head);
  // Where the clip leaves the face to the target's rig, its channels are never seen
  if (!source.facial || !target.facial || !playsFaceItself(clip)) return;
  for (const region of EYES) {
    const eye = matchShutEye(source, target, region);
    if (eye) shutAsOwn(clip, eye);
  }
}

function playsFaceItself(clip: AnimationClip): boolean {
  const weight = clip.parameters.find(({ hash }) => hash === ANIM_EMOTION_WEIGHT_HASH);
  return weight !== undefined && weight.sampler.output.some((value) => value > 0);
}

interface ShutEye {
  // The target's nodes the shut eye moves on either model, and their neutral transforms
  nodes: number[];
  neutral: Placed[];
  // Over the nodes (SIZE each): the source's shut eye as refitClipBranch carries it over, and what
  // the target's own has over it
  carried: Float64Array;
  missing: Float64Array;
}

function matchShutEye(
  source: BranchModel,
  target: BranchModel,
  region: FacialRegion,
): ShutEye | undefined {
  const from = source.facial!;
  const to = target.facial!;
  const ctrl = shutCtrl(from, region);
  if (ctrl === undefined || !to.ctrlIndex.has(ctrl)) return undefined;
  const sourcePose = posedBy(from, ctrl);
  const targetPose = posedBy(to, ctrl);
  const targetPaths = nodePaths(target.nodes ?? [], target.roots ?? []);
  const sourceOf = new Map<number, number>();
  for (const [path, node] of nodePaths(source.nodes ?? [], source.roots ?? [])) {
    const on = targetPaths.get(path);
    if (on !== undefined && sourcePose.has(node)) sourceOf.set(on, node);
  }
  // Without a bone in common the clip says nothing about the eye
  if (sourceOf.size === 0) return undefined;

  const sourceNeutral = neutralPose(source);
  const targetNeutral = neutralPose(target);
  const nodes = [...new Set([...targetPose.keys(), ...sourceOf.keys()])];
  const neutral = nodes.map((node) => targetNeutral[node]);
  const carried = new Float64Array(nodes.length * SIZE);
  const missing = new Float64Array(nodes.length * SIZE);
  nodes.forEach((node, i) => {
    const on = sourceOf.get(node);
    if (on !== undefined) {
      const bone = sourcePose.get(on)!;
      const refit = branchRefit(sourceNeutral[on], targetNeutral[node]);
      refitTranslation(refit, bone.translation, true);
      refitRotation(refit, bone.rotation);
      writeMotion(carried, i, bone, neutral[i]);
    }
    const own = targetPose.get(node);
    if (own) writeMotion(missing, i, own, neutral[i]);
  });
  for (let k = 0; k < missing.length; k++) missing[k] -= carried[k];
  return { nodes, neutral, carried, missing };
}

/** The ctrl that shuts an eye: what the rig's blink fades the region's other ctrls out for. */
function shutCtrl(rig: FacialRig, region: FacialRegion): string | undefined {
  const shut = rig.resting.blink?.curves.find(
    (curve) => curve.region && rig.ctrlRegion[curve.ctrl] === region,
  );
  return shut && rig.ctrlNames[shut.ctrl];
}

/** Adds to the eye's motion, at every key any of its bones has, what it misses when shut. */
function shutAsOwn(clip: AnimationClip, eye: ShutEye): void {
  const { nodes, neutral, carried, missing } = eye;
  const row = new Map(nodes.map((node, i) => [node, i]));
  const keyed = clip.channels.flatMap(({ node, path, sampler }) => {
    const i = row.get(node);
    if (i === undefined || (path !== 'translation' && path !== 'rotation')) return [];
    return [{ i, path, sampler: clip.samplers[sampler] }];
  });
  const whole = dot(carried, carried);
  if (keyed.length === 0 || whole === 0) return;
  const times = Float32Array.from(
    new Set(keyed.flatMap(({ sampler }) => [...sampler.input])),
  ).sort();
  const translations = nodes.map(() => new Float32Array(times.length * 3));
  const rotations = nodes.map(() => new Float32Array(times.length * 4));

  const pose = neutral.map(({ translation, rotation }) => ({
    translation: vec3.clone(translation),
    rotation: quat.clone(rotation),
  }));
  const motion = new Float64Array(nodes.length * SIZE);
  times.forEach((time, t) => {
    for (const { i, path, sampler } of keyed) {
      const isRotation = path === 'rotation';
      const out = pose[i][path] as Float32Array;
      sampleAnimationSampler(sampler, time, isRotation ? 4 : 3, isRotation, out, 0);
    }
    pose.forEach((bone, i) => writeMotion(motion, i, bone, neutral[i]));
    const shut = Math.min(Math.max(dot(motion, carried) / whole, 0), 1);
    for (let k = 0; k < motion.length; k++) motion[k] += shut * missing[k];
    nodes.forEach((_, i) => {
      readMotion(motion, i, neutral[i], translations[i], rotations[i], t);
    });
  });

  clip.channels = clip.channels.filter(
    ({ node, path }) => !row.has(node) || (path !== 'translation' && path !== 'rotation'),
  );
  const push = (node: number, path: 'translation' | 'rotation', output: Float32Array) => {
    const sampler: AnimationSampler = { input: times, output, interpolation: 'LINEAR' };
    clip.channels.push({ node, path, sampler: clip.samplers.push(sampler) - 1 });
  };
  nodes.forEach((node, i) => {
    push(node, 'translation', translations[i]);
    push(node, 'rotation', rotations[i]);
  });
}

// The bones `ctrl` moves, by node, as it poses them at full weight
function posedBy(rig: FacialRig, ctrl: string): Map<number, FaceBonePose> {
  const c = rig.ctrlIndex.get(ctrl)!;
  const weights = new Float32Array(rig.ctrlNames.length);
  weights[c] = 1;
  const moved = new Set([...rig.ctrlBones[c]].map((bone) => rig.nodes[bone]));
  return new Map([...facialPoseOf(rig, weights)].filter(([node]) => moved.has(node)));
}

interface Placed {
  translation: vec3;
  rotation: quat;
}

const turn = quat.create();
const turnAxis = vec3.create();

function writeMotion(out: Float64Array, i: number, bone: Placed, neutral: Placed): void {
  const at = i * SIZE;
  for (let k = 0; k < 3; k++) out[at + k] = bone.translation[k] - neutral.translation[k];
  quat.multiply(turn, bone.rotation, quat.conjugate(turn, neutral.rotation));
  // The shorter way round
  if (turn[3] < 0) quat.scale(turn, turn, -1);
  const angle = quat.getAxisAngle(turnAxis, quat.normalize(turn, turn));
  for (let k = 0; k < 3; k++) out[at + 3 + k] = turnAxis[k] * angle * LEVER;
}

function readMotion(
  motion: Float64Array,
  i: number,
  neutral: Placed,
  translations: Float32Array,
  rotations: Float32Array,
  key: number,
): void {
  const at = i * SIZE;
  for (let k = 0; k < 3; k++) translations[key * 3 + k] = neutral.translation[k] + motion[at + k];
  vec3At(turnAxis, motion, at + 3);
  const angle = vec3.length(turnAxis) / LEVER;
  quat.setAxisAngle(turn, vec3.normalize(turnAxis, turnAxis), angle);
  quat.multiply(turn, turn, neutral.rotation);
  // Keys are interpolated the way their signs agree
  if (key > 0 && quat.dot(turn, quatAt(previous, rotations, (key - 1) * 4)) < 0) {
    quat.scale(turn, turn, -1);
  }
  rotations.set(turn, key * 4);
}

const previous = quat.create();

function dot(a: Float64Array, b: Float64Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}
