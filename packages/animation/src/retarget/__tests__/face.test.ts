import { describe, expect, it } from 'vitest';
import type { AnimationClip } from '../../clip/types';
import { ANIM_EMOTION_WEIGHT_HASH, attachFacialRig } from '../../facial/facial';
import type { AnimatedModel, RigNode } from '../../rig';
import { refitClipFace } from '../face';

const SHUT = 'eye_shut_L_ctrl';

// A head with one upper lid, which `shut` metres down closes the eye
function model(lidHeight: number, shut: number): AnimatedModel {
  const node = (name: string, y: number, children: number[]): RigNode => ({
    name,
    translation: [0, y, 0],
    rotation: [0, 0, 0, 1],
    scale: [1, 1, 1],
    children,
  });
  const built: AnimatedModel = {
    meshes: [],
    instances: [],
    roots: [0],
    nodes: [node('root', 0, [1]), node('head', 1, [2]), node('lid', lidHeight, [])],
  };
  attachFacialRig(built, {
    rig: 'rig',
    disableBlink: false,
    bones: [{ node: 'lid', t: [0, lidHeight, 0], e: [0, 0, 0], s: [1, 1, 1] }],
    ctrls: { [SHUT]: { region: 'eyeL', bones: [[0, 0, -shut, 0, 0, 0, 0, 0, 0, 0]] } },
    emotion: {
      name: 'rest',
      pose: {},
      blink: {
        interval: 3,
        intervalRandomRange: 1,
        speed: 1,
        duration: 0.5,
        sampleRate: 2,
        curves: { [SHUT]: [0, 1] },
      },
    },
  });
  return built;
}

// The source's lid open, half way and shut
function blinkClip(emotionWeight: number): AnimationClip {
  const at = (...values: number[]) => Float32Array.from(values);
  return {
    name: 'blink',
    duration: 2,
    channels: [{ node: 2, path: 'translation', sampler: 0 }],
    samplers: [
      {
        input: at(0, 1, 2),
        output: at(0, 0.05, 0, 0, 0.04, 0, 0, 0.03, 0),
        interpolation: 'LINEAR',
      },
    ],
    parameters: [
      {
        hash: ANIM_EMOTION_WEIGHT_HASH,
        sampler: { input: at(0), output: at(emotionWeight), interpolation: 'LINEAR' },
      },
    ],
    objects: {} as AnimationClip['objects'],
    events: [],
  };
}

function lidHeights(clip: AnimationClip): number[] {
  const { sampler } = clip.channels.find(({ path }) => path === 'translation')!;
  return [...clip.samplers[sampler].output].filter((_, i) => i % 3 === 1);
}

describe('refitClipFace', () => {
  it("shuts the eye where the target's own shuts, by as much as the source's does", () => {
    const clip = blinkClip(1);
    refitClipFace(clip, model(0.05, 0.02), model(0.06, 0.03), 'head');
    const heights = lidHeights(clip);
    expect(heights[0]).toBeCloseTo(0.06, 6);
    expect(heights[1]).toBeCloseTo(0.045, 6);
    expect(heights[2]).toBeCloseTo(0.03, 6);
  });

  it('only carries the motion over where the clip leaves the face to the rig', () => {
    const clip = blinkClip(0);
    refitClipFace(clip, model(0.05, 0.02), model(0.06, 0.03), 'head');
    expect(lidHeights(clip)[2]).toBeCloseTo(0.04, 6);
  });
});
