import { quat, vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import type { RigNode } from '@animation/rig';
import { framesFromSource, nodesByName, poseFromSource } from '../poseFromSource';

const node = (
  name: string,
  rotation: [number, number, number, number] = [0, 0, 0, 1],
): RigNode => ({
  name,
  translation: [0, 1, 0],
  rotation,
  scale: [1, 1, 1],
  children: [],
});

const pose = (count: number) => ({
  translations: new Float32Array(count * 3),
  rotations: new Float32Array(count * 4),
  scales: new Float32Array(count * 3).fill(1),
});

describe('poseFromSource', () => {
  const turn = quat.setAxisAngle(quat.create(), [0, 0, 1], Math.PI / 3);
  const roll = quat.setAxisAngle(quat.create(), [1, 0, 0], Math.PI / 2);
  const source = [node('spine'), node('helper')];
  const target = [
    node('ribbon'),
    node('helper', [roll[0], roll[1], roll[2], roll[3]]),
    node('spine'),
  ];

  it('maps nodes by name', () => {
    expect([...nodesByName(target, source)]).toEqual([-1, 1, 0]);
  });

  it("gives a node of the same rest the source's pose, another rest the same motion", () => {
    const from = pose(2);
    from.translations.set([0, 1.5, 0, 0, 1, 0]);
    from.rotations.set([...turn, ...turn]);
    const out = pose(3);
    out.rotations.set([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
    const map = nodesByName(target, source);
    poseFromSource(out, target, from, source, map, framesFromSource(target, source, map));
    expect([...out.translations.subarray(6, 9)]).toEqual([0, 1.5, 0]);
    expect([...out.rotations.subarray(8, 12)].map((v) => +v.toFixed(5))).toEqual(
      [...turn].map((v) => +v.toFixed(5)),
    );
    const expected = quat.multiply(quat.create(), turn, roll);
    expect([...out.rotations.subarray(4, 8)].map((v) => +v.toFixed(5))).toEqual(
      [...expected].map((v) => +v.toFixed(5)),
    );
    expect([...out.rotations.subarray(0, 4)]).toEqual([0, 0, 0, 1]);
  });

  it('turns the motion into the frame of a parent that rests another way up', () => {
    const up = (name: string, rotation: [number, number, number, number]): RigNode[] => [
      { ...node('Root', rotation), translation: [0, 0, 0], children: [1] },
      { ...node(name), translation: [0, 0, 0] },
    ];
    const zUp = up('hips', [roll[0], roll[1], roll[2], roll[3]]);
    const yUp = up('hips', [0, 0, 0, 1]);
    const from = pose(2);
    // Up by 1 and forward by 2 in the model's space, turned about its vertical
    from.translations.set([0, 0, 0, 0, 1, 2]);
    const yaw = quat.setAxisAngle(quat.create(), [0, 1, 0], Math.PI / 3);
    from.rotations.set([0, 0, 0, 1, ...yaw]);
    const out = pose(2);
    const map = nodesByName(zUp, yUp);
    poseFromSource(out, zUp, from, yUp, map, framesFromSource(zUp, yUp, map));
    const inModel = vec3.transformQuat(vec3.create(), out.translations.subarray(3, 6), roll);
    expect([...inModel].map((v) => +v.toFixed(5))).toEqual([0, 1, 2]);
    const turned = quat.multiply(quat.create(), roll, out.rotations.subarray(4, 8));
    const expected = quat.multiply(quat.create(), yaw, roll);
    expect(Math.abs(quat.dot(turned, expected))).toBeCloseTo(1, 5);
  });
});
