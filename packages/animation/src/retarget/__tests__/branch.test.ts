import { quat, vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import type { AnimationClip } from '../../clip/types';
import type { RigNode } from '../../rig';
import { refitClipBranch } from '../branch';

type Vec3 = [number, number, number];
type Quat = [number, number, number, number];

const turn = (axis: Vec3, degrees: number): Quat =>
  [...(quat.setAxisAngle(quat.create(), axis, (degrees * Math.PI) / 180) as Float32Array)] as Quat;

// root > head > jaw, and root > hand outside the branch
function skeleton(jaw: { t: Vec3; r: Quat }) {
  const node = (name: string, t: Vec3, r: Quat, children: number[]): RigNode => ({
    name,
    translation: t,
    rotation: r,
    scale: [1, 1, 1],
    children,
  });
  return {
    roots: [0],
    nodes: [
      node('root', [0, 0, 0], [0, 0, 0, 1], [1, 3]),
      node('head', [0, 1, 0], [0, 0, 0, 1], [2]),
      node('jaw', jaw.t, jaw.r, []),
      node('hand', [1, 0, 0], [0, 0, 0, 1], []),
    ],
  };
}

function clipOf(node: number, translation: number[], rotation: number[]): AnimationClip {
  const input = Float32Array.from({ length: translation.length / 3 }, (_, i) => i);
  return {
    name: 'clip',
    duration: 1,
    channels: [
      { node, path: 'translation', sampler: 0 },
      { node, path: 'rotation', sampler: 1 },
    ],
    samplers: [
      { input, output: Float32Array.from(translation), interpolation: 'LINEAR' },
      { input, output: Float32Array.from(rotation), interpolation: 'LINEAR' },
    ],
    parameters: [],
    objects: {} as AnimationClip['objects'],
    events: [],
  };
}

const sourceJaw = { t: [0, 0.02, 0.05] as Vec3, r: turn([0, 0, 1], 94) };
const targetJaw = { t: [0, 0.04, 0.06] as Vec3, r: turn([1, 0, 0], 30) };

function outputOf(clip: AnimationClip, path: string): Float32Array {
  return clip.samplers[clip.channels.find((channel) => channel.path === path)!.sampler].output;
}

describe('refitClipBranch', () => {
  it('rests the target where its own build has it when the source rests', () => {
    const clip = clipOf(2, sourceJaw.t, sourceJaw.r);
    refitClipBranch(clip, skeleton(sourceJaw), skeleton(targetJaw), 'head');
    outputOf(clip, 'translation').forEach((v, i) => expect(v).toBeCloseTo(targetJaw.t[i], 5));
    const r = outputOf(clip, 'rotation') as unknown as quat;
    expect(Math.abs(quat.dot(r, targetJaw.r))).toBeCloseTo(1, 5);
  });

  it('carries the motion over along the model axes, whatever the joint frames', () => {
    const opening = turn([1, 0, 0], 20);
    const opened = quat.multiply(quat.create(), opening, sourceJaw.r);
    const dropped = vec3.add(vec3.create(), sourceJaw.t, [0, -0.01, 0]);
    const clip = clipOf(2, [...dropped], [...opened]);
    refitClipBranch(clip, skeleton(sourceJaw), skeleton(targetJaw), 'head');
    const t = outputOf(clip, 'translation');
    expect(t[1]).toBeCloseTo(targetJaw.t[1] - 0.01, 5);
    const expected = quat.multiply(quat.create(), opening, targetJaw.r);
    expect(Math.abs(quat.dot(outputOf(clip, 'rotation') as unknown as quat, expected))).toBeCloseTo(
      1,
      5,
    );
  });

  it('leaves the channels outside the branch alone', () => {
    const clip = clipOf(3, [1, 2, 3], [0, 0, 0, 1]);
    refitClipBranch(clip, skeleton(sourceJaw), skeleton(targetJaw), 'head');
    expect(clip.channels.map(({ sampler }) => sampler)).toEqual([0, 1]);
    expect([...outputOf(clip, 'translation')]).toEqual([1, 2, 3]);
  });
});
