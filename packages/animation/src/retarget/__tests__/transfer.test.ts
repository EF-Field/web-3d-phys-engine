import { quat, vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import type { LocalPose } from '../../clip/pose';
import type { AnimatedModel, RigNode } from '../../rig';
import { PoseTransfer } from '../transfer';

type Node = [name: string, parent: number, translation: [number, number, number]];

function model(nodes: Node[]): AnimatedModel {
  const rig: RigNode[] = nodes.map(([name, , translation]) => ({
    name,
    translation,
    rotation: [0, 0, 0, 1],
    scale: [1, 1, 1],
    children: [],
  }));
  nodes.forEach(([, parent], i) => parent >= 0 && rig[parent].children.push(i));
  return { nodes: rig, roots: [0], meshes: [], instances: [] };
}

// An arm `degrees` below horizontal, a leg of `leg` metres, a hip at `hipY`
function body(degrees: number, leg: number, hipY: number, extra: Node[] = []): AnimatedModel {
  const a = (degrees * Math.PI) / 180;
  return model([
    ['root', -1, [0, hipY, 0]],
    ['arm', 0, [0.2, 0.4, 0]],
    ['hand', 1, [0.3 * Math.cos(a), -0.3 * Math.sin(a), 0]],
    ['thigh', 0, [0.1, -0.05, 0]],
    ['foot', 3, [0, -leg, 0]],
    ...extra,
  ]);
}

function restPose(m: AnimatedModel): LocalPose {
  const n = m.nodes!.length;
  const pose = {
    translations: new Float32Array(n * 3),
    rotations: new Float32Array(n * 4),
    scales: new Float32Array(n * 3),
  };
  m.nodes!.forEach((node, i) => {
    pose.translations.set(node.translation, i * 3);
    pose.rotations.set(node.rotation, i * 4);
    pose.scales.set(node.scale, i * 3);
  });
  return pose;
}

// World positions and rotations of a local pose
function compose(m: AnimatedModel, pose: LocalPose) {
  const n = m.nodes!.length;
  const position = Array.from({ length: n }, () => vec3.create());
  const rotation = Array.from({ length: n }, () => quat.create());
  const visit = (i: number, parent: number) => {
    const t = vec3.fromValues(
      pose.translations[i * 3],
      pose.translations[i * 3 + 1],
      pose.translations[i * 3 + 2],
    );
    const r = quat.fromValues(
      ...(Array.from(pose.rotations.subarray(i * 4, i * 4 + 4)) as [
        number,
        number,
        number,
        number,
      ]),
    );
    if (parent >= 0) {
      vec3.add(position[i], position[parent], vec3.transformQuat(t, t, rotation[parent]));
      quat.multiply(rotation[i], rotation[parent], r);
    } else {
      vec3.copy(position[i], t);
      quat.copy(rotation[i], r);
    }
    m.nodes![i].children.forEach((child) => visit(child, i));
  };
  visit(0, -1);
  return { position, rotation };
}

function direction(world: ReturnType<typeof compose>, from: number, to: number): vec3 {
  return vec3.normalize(
    vec3.create(),
    vec3.subtract(vec3.create(), world.position[to], world.position[from]),
  );
}

const angleOf = (q: ArrayLike<number>) => 2 * Math.acos(Math.min(1, Math.abs(q[3])));

describe('PoseTransfer', () => {
  const source = body(48, 0.9, 1);
  // A twist carrier halfway down the arm, and a bone taking half the arm's rotation
  const target = body(39, 1, 1.1, [
    [
      'armTwist',
      1,
      [0.15 * Math.cos((39 * Math.PI) / 180), -0.15 * Math.sin((39 * Math.PI) / 180), 0],
    ],
    ['armHalf', 0, [0.2, 0.4, 0]],
  ]);
  const transfer = new PoseTransfer(source, target, {
    bones: [
      { source: 0, target: 0 },
      { source: 1, target: 1, aim: { source: 2, target: 2 } },
      { source: 3, target: 3, aim: { source: 4, target: 4 } },
    ],
    root: { source: 0, target: 0 },
    legs: { source: [3, 4], target: [3, 4] },
    rolls: [{ node: 5, from: 1, to: 2 }],
    appends: [{ node: 6, source: 1, ratio: 0.5 }],
  });
  const out = restPose(target);

  it('scales travel by the ratio of leg heights', () => {
    expect(transfer.scale).toBeCloseTo(1 / 0.9, 6);
  });

  it('stands the target as the source stands at rest: its own arm angle gives way', () => {
    const pose = restPose(source);
    transfer.apply(pose, out);
    const want = direction(compose(source, pose), 1, 2);
    expect(vec3.dot(want, direction(compose(target, out), 1, 2))).toBeCloseTo(1, 5);
    // The arm turns by the difference of the rest angles; the trunk and legs, aligned, stay
    expect(angleOf(out.rotations.subarray(4, 8))).toBeCloseTo((9 * Math.PI) / 180, 5);
    for (const node of [0, 2, 3, 4]) {
      expect(angleOf(out.rotations.subarray(node * 4, node * 4 + 4))).toBeCloseTo(0, 5);
    }
    expect(Array.from(out.translations.subarray(0, 3))).toEqual([0, expect.closeTo(1.1, 6), 0]);
  });

  it('points a limb where the source limb points, whatever its rest angle', () => {
    const pose = restPose(source);
    // Raise the arm 70° about the facing axis
    pose.rotations.set(quat.setAxisAngle(quat.create(), [0, 0, 1], (70 * Math.PI) / 180), 4);
    transfer.apply(pose, out);
    const want = direction(compose(source, pose), 1, 2);
    const got = direction(compose(target, out), 1, 2);
    expect(vec3.dot(want, got)).toBeCloseTo(1, 5);
  });

  it('hands the roll about the limb to its twist carrier', () => {
    const pose = restPose(source);
    const axis = direction(compose(source, pose), 1, 2);
    pose.rotations.set(quat.setAxisAngle(quat.create(), axis, (60 * Math.PI) / 180), 4);
    transfer.apply(pose, out);
    // The arm keeps only its rest alignment
    expect(angleOf(out.rotations.subarray(4, 8))).toBeCloseTo((9 * Math.PI) / 180, 4);
    expect(angleOf(out.rotations.subarray(20, 24))).toBeCloseTo((60 * Math.PI) / 180, 4);
    // The carrier is turned by the roll past the arm
    const world = compose(target, out);
    const twisted = quat.multiply(
      quat.create(),
      world.rotation[5],
      quat.invert(quat.create(), world.rotation[1]),
    );
    expect(angleOf(twisted)).toBeCloseTo((60 * Math.PI) / 180, 4);
  });

  it('gives an append bone its share of the source bone', () => {
    const pose = restPose(source);
    pose.rotations.set(quat.setAxisAngle(quat.create(), [0, 0, 1], 0.8), 4);
    transfer.apply(pose, out);
    // Raised 0.8 from the source's rest, which is 9° below the target's
    const arm = angleOf(out.rotations.subarray(4, 8));
    expect(arm).toBeCloseTo(0.8 - (9 * Math.PI) / 180, 5);
    expect(angleOf(out.rotations.subarray(24, 28))).toBeCloseTo(arm / 2, 5);
  });

  it('moves the root as the source root moved, scaled', () => {
    const pose = restPose(source);
    pose.translations.set([0.9, 1, 0], 0);
    transfer.apply(pose, out);
    expect(out.translations[0]).toBeCloseTo(1, 5);
    expect(out.translations[1]).toBeCloseTo(1.1, 5);
  });
});
