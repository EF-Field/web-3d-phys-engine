import { describe, expect, it } from 'vitest';
import { clipCloses } from '../closure';
import type { AnimationClip } from '../types';

// A clip turning one joint `turn` degrees about z and moving another `shift` along x
function clip(turn: number, shift: number): AnimationClip {
  const half = (turn * Math.PI) / 360;
  return {
    name: 'clip',
    duration: 1,
    channels: [
      { node: 0, path: 'rotation', sampler: 0 },
      { node: 1, path: 'translation', sampler: 1 },
      { node: 1, path: 'scale', sampler: 2 },
    ],
    samplers: [
      {
        input: new Float32Array([0, 1]),
        output: new Float32Array([0, 0, 0, 1, 0, 0, Math.sin(half), Math.cos(half)]),
        interpolation: 'LINEAR',
      },
      {
        input: new Float32Array([0, 1]),
        output: new Float32Array([0, 0, 0, shift, 0, 0]),
        interpolation: 'LINEAR',
      },
      {
        input: new Float32Array([0, 1]),
        output: new Float32Array([1, 1, 1, 2, 2, 2]),
        interpolation: 'LINEAR',
      },
    ],
  } as unknown as AnimationClip;
}

describe('clipCloses', () => {
  it('closes within 3 degrees and 1 cm, scale aside', () => {
    expect(clipCloses(clip(2, 0.005))).toBe(true);
    expect(clipCloses(clip(5, 0))).toBe(false);
    expect(clipCloses(clip(0, 0.02))).toBe(false);
  });

  it('takes a tolerance of its own', () => {
    expect(clipCloses(clip(5, 0.02), { rotation: Math.PI / 18, translation: 0.05 })).toBe(true);
  });
});
