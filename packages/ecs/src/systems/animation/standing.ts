import { solveTwoBone } from '@animation/ik/twoBone';
import type { RigNode } from '@animation/rig';
import type { GLTFSkin } from '@renderer/assets/GltfModel';
import { mat3, mat4, quat, vec3 } from 'gl-matrix';
import type { WardrobeStance } from '../../wardrobe/outfit';
import { modelMatrixOf, nodeParents } from './modelPose';
import type { LocalPose } from './poseFromSource';

// Where a sole touches the ground, as shares of the way from under the ankle to under the ball of
// a foot that lies flat: the heel behind the ankle, the toes' tips before the ball
const HEEL_BEHIND = 0.2;
const TOES_BEFORE = 0.45;
// The share of the leg's length a shoe is off the ground at which its foot is in the air, and
// only goes with the hips
const IN_AIR = 0.15;
// How far a foot points (radians from the line of the shin to the line from the ankle to the ball):
// from the first on it gives way, and it never quite comes to the second
const POINTED = [20 * (Math.PI / 180), 0] as const;

interface Turn {
  node: number;
  turn: quat;
  // Of a joint on one that is turned too, the toes on a foot: its rotation at rest, and back
  hinge?: { rest: quat; unrest: quat };
}

// Points of a sole, the heel and then the ball and the tips of the toes, each in the frame of the
// joint it goes with
type Sole = readonly { node: number; point: vec3 }[];

interface Foot {
  upper: number;
  lower: number;
  foot: number;
  toes: number;
  leg: number;
  // The sole of the shoes the clips were made in, and of what is on the foot in this stance
  shod: Sole;
  stood: Sole;
}

/** A foot and the ball of it, by node. */
export interface FootJoints {
  foot: number;
  ball: number;
}

// An ankle, and the axis in the foot's own frame it bends about: its toes up is the positive turn
interface Ankle extends FootJoints {
  side: vec3;
}

/** A stance on a skeleton: the nodes its joints are, and the feet it stands on. */
export interface Standing {
  root: number;
  drop: number;
  turns: readonly Turn[];
  feet: readonly Foot[];
  ankles: readonly Ankle[];
  parents: Int32Array;
}

/** The part of `rotation` about the axis `turn` is about; all of it where `turn` is about none. */
function twistAbout(out: quat, rotation: quat, turn: quat): quat {
  const length = Math.hypot(turn[0], turn[1], turn[2]);
  if (length < 1e-6) return quat.copy(out, rotation);
  const along =
    (rotation[0] * turn[0] + rotation[1] * turn[1] + rotation[2] * turn[2]) / (length * length);
  quat.set(out, turn[0] * along, turn[1] * along, turn[2] * along, rotation[3]);
  return quat.normalize(out, out);
}

const rotation = quat.create();

function turnJoints(pose: LocalPose, turns: readonly Turn[]): void {
  const { rotations } = pose;
  for (const { node, turn, hinge } of turns) {
    const at = node * 4;
    quat.set(rotation, rotations[at], rotations[at + 1], rotations[at + 2], rotations[at + 3]);
    if (hinge) {
      quat.multiply(rotation, hinge.unrest, rotation);
      twistAbout(rotation, rotation, turn);
      quat.multiply(rotation, hinge.rest, rotation);
    }
    rotations.set(quat.multiply(rotation, rotation, turn), at);
  }
}

/**
 * The pose a model's skins are bound in. Its nodes can rest in another: a file keeps whatever
 * pose its character was exported in.
 */
function bindPose(
  nodes: readonly RigNode[],
  skins: readonly GLTFSkin[],
  parents: Int32Array,
): LocalPose {
  const pose: LocalPose = {
    translations: Float32Array.from(nodes.flatMap((node) => node.translation)),
    rotations: Float32Array.from(nodes.flatMap((node) => node.rotation)),
    scales: Float32Array.from(nodes.flatMap((node) => node.scale)),
  };
  const bound = new Map<number, mat4>();
  for (const { joints, inverseBindMatrices } of skins) {
    joints.forEach((joint, i) => {
      const world = mat4.create();
      const inverse = inverseBindMatrices.subarray(i * 16, i * 16 + 16);
      if (!bound.has(joint) && mat4.invert(world, inverse)) bound.set(joint, world);
    });
  }
  const place = (node: number, parent: mat4) => {
    const world = bound.get(node) ?? mat4.create();
    if (bound.has(node)) {
      const local = mat4.create();
      mat4.multiply(local, mat4.invert(local, parent) ?? mat4.create(), world);
      const turned = mat4.getRotation(quat.create(), local);
      pose.translations.set(mat4.getTranslation(vec3.create(), local), node * 3);
      pose.rotations.set(quat.normalize(turned, turned), node * 4);
      pose.scales.set(mat4.getScaling(vec3.create(), local), node * 3);
    } else {
      const { rotation, translation, scale } = nodes[node];
      mat4.fromRotationTranslationScale(world, rotation, translation, scale);
      mat4.multiply(world, parent, world);
    }
    for (const child of nodes[node].children) place(child, world);
  };
  parents.forEach((parent, node) => parent < 0 && place(node, mat4.create()));
  return pose;
}

/** `feet`: the model's, whose ankles standPose can keep to what an ankle does. */
export function bindStance(
  nodes: readonly RigNode[],
  skins: readonly GLTFSkin[],
  stance: WardrobeStance,
  feet: readonly FootJoints[] = [],
): Standing {
  const index = (name: string) => nodes.findIndex((node) => node.name === name);
  const parents = nodeParents(nodes);
  const shod = bindPose(nodes, skins, parents);
  const turned = Object.entries(stance.turns)
    .map(([name, turn]) => ({ node: index(name), turn: quat.fromValues(...turn) }))
    .filter(({ node }) => node >= 0);
  const joints = new Set(turned.map(({ node }) => node));
  const turns = turned.map(({ node, turn }): Turn => {
    if (!joints.has(parents[node])) return { node, turn };
    const rest = quat.clone(shod.rotations.subarray(node * 4, node * 4 + 4));
    return { node, turn, hinge: { rest, unrest: quat.conjugate(quat.create(), rest) } };
  });

  const stood = { ...shod, rotations: shod.rotations.slice() };
  turnJoints(stood, turns);
  const place = (pose: LocalPose, node: number) =>
    mat4.getTranslation(vec3.create(), modelMatrixOf(mat4.create(), pose, parents, node));
  const ankles = feet.map(({ foot, ball }): Ankle => {
    const shin = vec3.clone(shod.translations.subarray(foot * 3, foot * 3 + 3));
    const rest = quat.clone(shod.rotations.subarray(foot * 4, foot * 4 + 4));
    vec3.transformQuat(shin, shin, quat.conjugate(rest, rest));
    const side = vec3.cross(shin, shin, shod.translations.subarray(ball * 3, ball * 3 + 3));
    return { foot, ball, side: vec3.normalize(side, side) };
  });
  const soles = turns
    .filter(({ hinge, node }) => hinge && parents[parents[parents[node]]] >= 0)
    .map(({ node: toes }): Foot => {
      const foot = parents[toes];
      const lower = parents[foot];
      const upper = parents[lower];
      const flat = vec3.subtract(vec3.create(), place(stood, toes), place(stood, foot));
      const reach = Math.hypot(flat[0], flat[2]);
      const sole = (pose: LocalPose, ground: number): Sole => {
        const [ankle, ball] = [place(pose, foot), place(pose, toes)];
        const ahead = vec3.subtract(vec3.create(), ball, ankle);
        ahead[1] = 0;
        vec3.scale(ahead, vec3.normalize(ahead, ahead), reach);
        const under = (node: number, from: vec3, share: number) => {
          const point = vec3.scaleAndAdd(vec3.create(), from, ahead, share);
          point[1] = ground;
          const toJoint = mat4.create();
          mat4.invert(toJoint, modelMatrixOf(toJoint, pose, parents, node));
          return { node, point: vec3.transformMat4(point, point, toJoint) };
        };
        return [
          under(foot, ankle, -HEEL_BEHIND),
          under(toes, ball, 0),
          under(toes, ball, TOES_BEFORE),
        ];
      };
      const knee = place(shod, lower);
      return {
        upper,
        lower,
        foot,
        toes,
        leg: vec3.distance(place(shod, upper), knee) + vec3.distance(knee, place(shod, foot)),
        shod: sole(shod, 0),
        stood: sole(stood, stance.drop),
      };
    });
  return { root: index(stance.root), drop: stance.drop, turns, feet: soles, ankles, parents };
}

const matrix = mat4.create();
const toParent = mat3.create();
const point = vec3.create();

// How high the lowest of a sole's points is
function lowest(pose: LocalPose, parents: Int32Array, sole: Sole): number {
  let low = Infinity;
  for (const { node, point: at } of sole) {
    vec3.transformMat4(point, at, modelMatrixOf(matrix, pose, parents, node));
    low = Math.min(low, point[1]);
  }
  return low;
}

// Raises a joint, what hangs on it with it, by `by` in the model's space
function raise(pose: LocalPose, { parents }: Standing, node: number, by: number): void {
  vec3.set(point, 0, by, 0);
  if (parents[node] >= 0) {
    mat3.fromMat4(toParent, modelMatrixOf(matrix, pose, parents, parents[node]));
    mat3.invert(toParent, toParent);
    vec3.transformMat3(point, point, toParent);
  }
  for (let axis = 0; axis < 3; axis++) pose.translations[node * 3 + axis] += point[axis];
}

const shin = vec3.create();
const along = vec3.create();
const bend = quat.create();

/**
 * Keeps the ankles from pointing the feet farther than a foot goes. A clip made for boots that
 * cover the ankle does, and what a higher heel turns the foot by comes on top.
 */
function limitAnkles({ translations, rotations }: LocalPose, ankles: readonly Ankle[]): void {
  const [gives, never] = POINTED;
  for (const { foot, ball, side } of ankles) {
    const turned = rotations.subarray(foot * 4, foot * 4 + 4);
    quat.copy(bend, turned as unknown as quat);
    vec3.copy(shin, translations.subarray(foot * 3, foot * 3 + 3) as unknown as vec3);
    vec3.transformQuat(shin, shin, quat.conjugate(bend, bend));
    vec3.copy(along, translations.subarray(ball * 3, ball * 3 + 3) as unknown as vec3);
    // Both seen from the foot's side
    vec3.scaleAndAdd(shin, shin, side, -vec3.dot(shin, side));
    vec3.scaleAndAdd(along, along, side, -vec3.dot(along, side));
    vec3.cross(point, shin, along);
    const angle = Math.atan2(vec3.dot(point, side), vec3.dot(shin, along));
    if (angle >= gives) continue;
    const range = gives - never;
    const kept = never + range * Math.exp((angle - gives) / range);
    quat.setAxisAngle(bend, side, kept - angle);
    quat.multiply(bend, turned as unknown as quat, bend);
    rotations.set(quat.normalize(bend, bend), foot * 4);
  }
}

const hip = vec3.create();
const knee = vec3.create();
const ankle = vec3.create();
const target = vec3.create();
const pole = vec3.create();
const hipTurn = quat.create();
const kneeTurn = quat.create();
const above = quat.create();
const upperRotation = quat.create();
const lowerRotation = quat.create();
const footRotation = quat.create();
const local = quat.create();

function setLocal(pose: LocalPose, node: number, parent: quat, to: quat): void {
  quat.multiply(local, quat.conjugate(local, parent), to);
  pose.rotations.set(quat.normalize(local, local), node * 4);
}

const heel = vec3.create();
const front = vec3.create();
const level = quat.create();

// Lets the front of a foot that is under its heel up by `need`, the heel coming down as it does,
// until the sole is level
function levelFoot(pose: LocalPose, { parents }: Standing, leg: Foot, need: number): void {
  const [behind, ...before] = leg.stood;
  const at = (out: vec3, { node, point: of }: Sole[number]) =>
    vec3.transformMat4(out, of, modelMatrixOf(matrix, pose, parents, node));
  at(heel, behind);
  front[1] = Infinity;
  for (const one of before) if (at(point, one)[1] < front[1]) vec3.copy(front, point);
  if (need <= 0 || front[1] >= heel[1]) return;
  modelMatrixOf(matrix, pose, parents, leg.foot);
  mat4.getTranslation(ankle, matrix);
  quat.normalize(footRotation, mat4.getRotation(footRotation, matrix));
  const tilt = Math.atan2(heel[1] - front[1], Math.hypot(front[0] - heel[0], front[2] - heel[2]));
  const reach = Math.hypot(front[0] - ankle[0], front[2] - ankle[2]);
  // About the foot's side, from the way it points toward up
  vec3.set(point, heel[2] - front[2], 0, front[0] - heel[0]);
  vec3.normalize(point, point);
  quat.setAxisAngle(level, point, Math.min(tilt, Math.atan2(need, reach)));
  quat.multiply(footRotation, level, footRotation);
  modelMatrixOf(matrix, pose, parents, leg.lower);
  quat.normalize(lowerRotation, mat4.getRotation(lowerRotation, matrix));
  setLocal(pose, leg.foot, lowerRotation, footRotation);
}

// Bends a leg so its foot is `by` higher, turned as it was
function raiseFoot(pose: LocalPose, { parents }: Standing, leg: Foot, by: number): void {
  const read = (node: number, at: vec3 | undefined, turned: quat) => {
    modelMatrixOf(matrix, pose, parents, node);
    if (at) mat4.getTranslation(at, matrix);
    quat.normalize(turned, mat4.getRotation(turned, matrix));
  };
  quat.identity(above);
  if (parents[leg.upper] >= 0) read(parents[leg.upper], undefined, above);
  read(leg.upper, hip, upperRotation);
  read(leg.lower, knee, lowerRotation);
  read(leg.foot, ankle, footRotation);
  vec3.set(target, ankle[0], ankle[1] + by, ankle[2]);
  // A straight knee bends the way the foot points
  mat4.getTranslation(pole, modelMatrixOf(matrix, pose, parents, leg.toes));
  vec3.subtract(pole, pole, ankle);
  vec3.add(pole, pole, knee);
  solveTwoBone(hip, knee, ankle, target, pole, hipTurn, kneeTurn);
  quat.multiply(upperRotation, hipTurn, upperRotation);
  quat.multiply(kneeTurn, hipTurn, kneeTurn);
  quat.multiply(lowerRotation, kneeTurn, lowerRotation);
  setLocal(pose, leg.upper, above, upperRotation);
  setLocal(pose, leg.lower, upperRotation, lowerRotation);
  setLocal(pose, leg.foot, lowerRotation, footRotation);
}

/**
 * Stands a pose made for a character's own shoes in a stance: the named joints turned, the root
 * lowered, and each foot as high over the ground as the clip has its shoe.
 *
 * The drop alone holds for the stance at rest. A foot that lies flat reaches further forward than
 * one on a heel, so where the clip tilts or lowers it, its toes go under the ground by more than
 * the shoe's did. The ankle gives first, until the sole is level; of what is left the hips take
 * up what both feet need, and the leg of the one that needs more bends. A foot in the air is
 * left to the clip, but for how far its ankle bends where that shows (`anklesShow`).
 */
export function standPose(pose: LocalPose, standing: Standing, anklesShow = false): void {
  const { root, drop, turns, feet, ankles, parents } = standing;
  const shod = feet.map((foot) => lowest(pose, parents, foot.shod));
  turnJoints(pose, turns);
  if (anklesShow) limitAnkles(pose, ankles);
  if (root < 0) return;
  if (drop !== 0) raise(pose, standing, root, -drop);
  if (feet.length === 0) return;
  const lifts = feet.map((foot, i) => {
    const clear = Math.max(0, shod[i]);
    const off = Math.min(1, clear / (foot.leg * IN_AIR));
    const held = 1 - off * off * (3 - 2 * off);
    levelFoot(pose, standing, foot, (clear - lowest(pose, parents, foot.stood)) * held);
    return (clear - lowest(pose, parents, foot.stood)) * held;
  });
  const both = Math.min(...lifts);
  raise(pose, standing, root, both);
  feet.forEach((foot, i) => {
    if (lifts[i] - both > 1e-5) raiseFoot(pose, standing, foot, lifts[i] - both);
  });
}
