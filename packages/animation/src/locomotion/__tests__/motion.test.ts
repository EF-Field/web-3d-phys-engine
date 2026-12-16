import { quat, vec3 } from 'gl-matrix';
import { expect, it } from 'vitest';
import { clipMotionWay, readClipMotionExtras } from '../../clip/motion';
import type { AnimationClip, AnimationSampler } from '../../clip/types';
import type { AnimatedModel } from '../../rig';
import { rootMotionOf } from '../rootMotion';

const sampler = (input: number[], output: number[]): AnimationSampler => ({
  input: new Float32Array(input),
  output: new Float32Array(output),
  interpolation: 'LINEAR',
});
const still: AnimationClip = {
  name: 'still',
  channels: [],
  samplers: [],
  duration: 1,
  parameters: [],
  objects: {} as AnimationClip['objects'],
  events: [],
};
const half = Math.SQRT1_2;
// Two metres ahead from where it starts, then a quarter turn to the left
const samplers = [
  sampler([0, 1, 2], [5, 0, 1, 5, 0, 3, 5, 0, 3]),
  sampler([0, 1, 2], [0, 0, 0, 1, 0, 0, 0, 1, 0, half, 0, half]),
];
const pounce: AnimationClip = {
  ...still,
  name: 'pounce',
  duration: 2,
  motion: readClipMotionExtras({ HGRP_motion: { translation: 0, rotation: 1 } }, samplers),
};
const model = {} as AnimatedModel;
const out = () => ({ translation: vec3.create(), rotation: quat.create() });
const play = (clip: AnimationClip, previous: number, time: number, weight = 1) => ({
  clip,
  previous,
  time,
  weight,
  overlays: [],
  state: undefined,
  elapsed: time,
});

it('moves the body by the motion of a clip that is not humanoid', () => {
  const ahead = rootMotionOf(model, [play(pounce, 0, 0.5)], out());
  expect([...ahead.translation]).toEqual([0, 0, 1]);
  const turn = rootMotionOf(model, [play(pounce, 1, 2)], out());
  expect(turn.rotation[1]).toBeCloseTo(half);
  expect(vec3.length(turn.translation)).toBeCloseTo(0);
  expect([...clipMotionWay(pounce)]).toEqual([0, 0, 2]);
});

it('is not diluted by a clip that has none', () => {
  const both = [play(still, 0, 0.5, 0.75), play(pounce, 0, 0.5, 0.25)];
  expect(rootMotionOf(model, both, out()).translation[2]).toBeCloseTo(1);
  expect(clipMotionWay(still)[2]).toBe(0);
  expect(readClipMotionExtras({}, samplers)).toBeUndefined();
});
