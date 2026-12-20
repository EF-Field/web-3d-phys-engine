import { NodeIO } from '@gltf-transform/core';
import { quat, vec3 } from 'gl-matrix';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  bindPoseOf,
  blendLocalPoses,
  type LocalPose,
  sampleClipPose,
  sampleClipTransition,
} from '@animation/clip/pose';
import type { AnimationClip, AnimationSampler } from '@animation/clip/types';
import type { GLTFModel } from '../GltfModel';
import { attachGLTFClips, extractGLTFRig } from '../gltfAnimations';
import { withGLTFCodecs } from '../gltfIO';
import { attachHumanoidRig } from '@animation/humanoid/binding';
import { type AnimPoseTarget, PoseAccumulator } from '@animation/graph/accumulator';

// root -> arm -> hand, the hand carrying a mesh with two morph targets
function fixtureModel(): GLTFModel {
  const node = (name: string, children: number[], translation: number[]) => ({
    name,
    children,
    translation,
    rotation: [0, 0, 0, 1],
    scale: [1, 1, 1],
  });
  return {
    nodes: [node('root', [1], [1, 0, 0]), node('arm', [2], [0, 1, 0]), node('hand', [], [1, 0, 0])],
    roots: [0],
    instances: [{ node: 2, meshIndex: 0 }],
    meshes: [{ weights: [0.2, 0.4] }],
  } as unknown as GLTFModel;
}

const linear = (input: number[], output: number[]): AnimationSampler => ({
  input: Float32Array.from(input),
  output: Float32Array.from(output),
  interpolation: 'LINEAR',
});
const s = Math.SQRT1_2;

function clip(name: string, extra: Partial<AnimationClip>): AnimationClip {
  return {
    name,
    duration: 2,
    channels: [],
    samplers: [],
    parameters: [],
    objects: { activation: [], blendShapes: [] },
    events: [],
    ...extra,
  };
}

// The arm turns 90° about z over 2 s
const wave = clip('wave', {
  channels: [{ node: 1, path: 'rotation', sampler: 0 }],
  samplers: [linear([0, 2], [0, 0, 0, 1, 0, 0, s, s])],
  parameters: [{ hash: 7, sampler: linear([0, 2], [1, 1]) }],
});
// The arm turns 90° about x, the hand moves up; the hand's object is off and its first morph at 1
const lift = clip('lift', {
  channels: [
    { node: 1, path: 'rotation', sampler: 0 },
    { node: 2, path: 'translation', sampler: 1 },
  ],
  samplers: [linear([0, 2], [0, 0, 0, 1, s, 0, 0, s]), linear([0, 2], [1, 0, 0, 1, 2, 0])],
  parameters: [{ hash: 9, sampler: linear([0, 2], [4, 4]) }],
  objects: {
    activation: [{ node: 2, sampler: linear([0, 2], [0, 0]) }],
    blendShapes: [{ node: 2, target: 0, sampler: linear([0, 2], [1, 1]) }],
  },
});

function targetOf(model: GLTFModel): AnimPoseTarget {
  const n = model.nodes!.length;
  return {
    pose: {
      translations: new Float32Array(n * 3),
      rotations: new Float32Array(n * 4),
      scales: new Float32Array(n * 3),
    },
    active: new Uint8Array(n),
    weights: [new Float32Array(2)],
    curves: new Map([[123, 5]]),
  };
}

function posed(model: GLTFModel, fill: (pose: LocalPose) => void): LocalPose {
  const bind = bindPoseOf(model);
  const pose = {
    translations: Float32Array.from(bind.translations),
    rotations: Float32Array.from(bind.rotations),
    scales: Float32Array.from(bind.scales),
  };
  fill(pose);
  return pose;
}

function expectPoseClose(actual: LocalPose, expected: LocalPose, digits = 6) {
  actual.translations.forEach((v, i) => expect(v).toBeCloseTo(expected.translations[i], digits));
  actual.scales.forEach((v, i) => expect(v).toBeCloseTo(expected.scales[i], digits));
  // q and −q are one rotation
  for (let q = 0; q < actual.rotations.length; q += 4) {
    let dot = 0;
    for (let k = 0; k < 4; k++) dot += actual.rotations[q + k] * expected.rotations[q + k];
    const sign = dot < 0 ? -1 : 1;
    for (let k = 0; k < 4; k++) {
      expect(actual.rotations[q + k] * sign).toBeCloseTo(expected.rotations[q + k], digits);
    }
  }
}

describe('PoseAccumulator', () => {
  it('holds the bind pose and every default with nothing added', () => {
    const model = fixtureModel();
    const accumulator = new PoseAccumulator(model);
    const target = targetOf(model);
    accumulator.begin();
    accumulator.finalize(target);
    expectPoseClose(target.pose, bindPoseOf(model));
    expect([...target.active]).toEqual([1, 1, 1]);
    expect([...target.weights[0]!]).toEqual([0.2, 0.4].map(Math.fround));
    expect(target.curves.size).toBe(0);
  });

  it('reproduces one clip as sampling it over the bind pose', () => {
    const model = fixtureModel();
    const accumulator = new PoseAccumulator(model);
    const target = targetOf(model);
    accumulator.begin();
    accumulator.add(lift, 0.6, 1);
    accumulator.finalize(target);
    expectPoseClose(
      target.pose,
      posed(model, (pose) => sampleClipPose(model, lift, 0.6, pose)),
    );
    expect([...target.active]).toEqual([1, 1, 0]);
    expect([...target.weights[0]!]).toEqual([1, 0.4].map(Math.fround));
    expect([...target.curves]).toEqual([[9, 4]]);
  });

  it('crossfades two clips as a slerp of their poses', () => {
    const model = fixtureModel();
    for (const weight of [0.25, 0.7]) {
      const accumulator = new PoseAccumulator(model);
      const target = targetOf(model);
      accumulator.begin();
      accumulator.add(wave, 1.2, 1 - weight);
      accumulator.add(lift, 0.4, weight);
      accumulator.finalize(target);
      const from = posed(model, (pose) => sampleClipPose(model, wave, 1.2, pose));
      const to = posed(model, (pose) => sampleClipPose(model, lift, 0.4, pose));
      blendLocalPoses(from, to, weight);
      expectPoseClose(target.pose, to);
      // Active where the blended activity is above 0.5; a curve one clip lacks counts as 0
      expect(target.active[2]).toBe(weight > 0.5 ? 0 : 1);
      expect(target.weights[0]![0]).toBeCloseTo(0.2 + 0.8 * weight, 6);
      expect(target.curves.get(7)).toBeCloseTo(1 - weight, 9);
      expect(target.curves.get(9)).toBeCloseTo(4 * weight, 9);
    }
  });

  it('samples the morph weights a clip keys, blended with the defaults of one that does not', () => {
    const model = fixtureModel();
    const accumulator = new PoseAccumulator(model);
    const target = targetOf(model);
    const smile = clip('smile', {
      channels: [{ node: 2, path: 'weights', sampler: 0 }],
      samplers: [linear([0, 2], [0, 1, 1, -0.5])],
    });
    const weightsAre = (expected: number[]) =>
      expected.forEach((w, k) => expect(target.weights[0]![k]).toBeCloseTo(w, 6));

    accumulator.begin();
    accumulator.add(smile, 1, 1);
    accumulator.finalize(target);
    weightsAre([0.5, 0.25]);
    expect([...target.active]).toEqual([1, 1, 1]);

    accumulator.begin();
    accumulator.add(smile, 1, 0.5);
    accumulator.add(wave, 1, 0.5);
    accumulator.finalize(target);
    weightsAre([0.35, 0.325]);

    // A layer authored over a body clip may carry that clip's own face curves: not added again
    accumulator.begin();
    accumulator.add(smile, 1, 1);
    accumulator.addAdditive({ ...smile, additiveReference: { nodes: new Map() } }, 1, 1);
    accumulator.finalize(target);
    weightsAre([0.5, 0.25]);
  });

  it('lets an overlay override what it keys within its contribution', () => {
    const model = fixtureModel();
    const accumulator = new PoseAccumulator(model);
    const target = targetOf(model);
    accumulator.begin();
    accumulator.add(wave, 2, 1, [{ clip: lift, time: 2 }]);
    accumulator.finalize(target);
    const expected = posed(model, (pose) => {
      sampleClipPose(model, wave, 2, pose);
      sampleClipPose(model, lift, 2, pose);
    });
    expectPoseClose(target.pose, expected);
    expect(target.active[2]).toBe(0);
    // The overlay's own Animator curves are its prop's
    expect([...target.curves]).toEqual([[7, 1]]);
  });

  it('adds an additive clip as its difference from its reference pose', () => {
    const model = fixtureModel();
    const accumulator = new PoseAccumulator(model);
    const target = targetOf(model);
    // Reference: the arm turned 90° about z, the hand at (1, 0, 0), scale 1. The clip holds
    // the arm turned 90° about z then 90° about x, the hand 1 higher and twice as wide in x
    const zx = [0.5, 0.5, 0.5, 0.5];
    const added = clip('added', {
      channels: [
        { node: 1, path: 'rotation', sampler: 0 },
        { node: 2, path: 'translation', sampler: 1 },
        { node: 2, path: 'scale', sampler: 2 },
      ],
      samplers: [
        linear([0, 2], [...zx, ...zx]),
        linear([0, 2], [1, 1, 0, 1, 1, 0]),
        linear([0, 2], [2, 1, 1, 2, 1, 1]),
      ],
      additiveReference: {
        nodes: new Map([
          [
            1,
            {
              translation: vec3.fromValues(0, 1, 0),
              rotation: quat.fromValues(0, 0, s, s),
              scale: vec3.fromValues(1, 1, 1),
            },
          ],
          [
            2,
            {
              translation: vec3.fromValues(1, 0, 0),
              rotation: quat.create(),
              scale: vec3.fromValues(1, 1, 1),
            },
          ],
        ]),
      },
    });

    accumulator.begin();
    accumulator.add(lift, 2, 1);
    expect(accumulator.addAdditive(added, 1, 1)).toBe(true);
    accumulator.finalize(target);
    // The arm: lift's 90° about x, then the clip's own 90° about x on top: 180° about x
    expectPoseClose(
      target.pose,
      posed(model, (pose) => {
        pose.rotations.set([1, 0, 0, 0], 4);
        pose.translations.set([1, 3, 0], 6);
        pose.scales.set([2, 1, 1], 6);
      }),
      5,
    );

    accumulator.begin();
    accumulator.add(lift, 2, 1);
    accumulator.addAdditive(added, 1, 0.5);
    accumulator.finalize(target);
    expectPoseClose(
      target.pose,
      posed(model, (pose) => {
        // 135° about x
        pose.rotations.set([Math.sin((3 * Math.PI) / 8), 0, 0, Math.cos((3 * Math.PI) / 8)], 4);
        pose.translations.set([1, 2.5, 0], 6);
        pose.scales.set([1.5, 1, 1], 6);
      }),
      5,
    );
  });

  it('adds nothing for a clip without a reference pose', () => {
    const model = fixtureModel();
    const accumulator = new PoseAccumulator(model);
    const target = targetOf(model);
    accumulator.begin();
    accumulator.add(lift, 2, 1);
    expect(accumulator.addAdditive(wave, 1, 1)).toBe(false);
    accumulator.finalize(target);
    expectPoseClose(
      target.pose,
      posed(model, (pose) => {
        pose.rotations.set([s, 0, 0, s], 4);
        pose.translations.set([1, 2, 0], 6);
      }),
    );
  });
});

// A converted character (machine-local assets, as in humanoid/__tests__/binding.test.ts)
const assets = resolve(__dirname, '../../../../web-client/assets/hgrp/yvonne');
const files = {
  model: resolve(assets, 'yvonne.glb'),
  avatar: resolve(assets, 'avatar.json'),
  binding: resolve(assets, 'avatar.binding.json'),
  clip: resolve(assets, 'clips/A_actor_yvonne_interact_camera_01.glb'),
};
const present = Object.values(files).every((file) => existsSync(file));

describe.skipIf(!present)('PoseAccumulator on a humanoid character', () => {
  it('blends two humanoid motions as a Mecanim transition: muscle space, one solve', async () => {
    const io = await withGLTFCodecs(new NodeIO());
    // The rig alone: no mesh instances
    const model = {
      ...extractGLTFRig(await io.read(files.model)),
      instances: [],
      meshes: [],
    } as unknown as GLTFModel;
    attachHumanoidRig(
      model,
      JSON.parse(readFileSync(files.avatar, 'utf8')),
      JSON.parse(readFileSync(files.binding, 'utf8')),
    );
    attachGLTFClips(model, await io.read(files.clip));
    const motion = model.animations![0];
    const accumulator = new PoseAccumulator(model);
    const target: AnimPoseTarget = {
      pose: posed(model, () => {}),
      active: new Uint8Array(model.nodes!.length),
      weights: model.instances.map(() => undefined),
      curves: new Map(),
    };
    const [a, b, weight] = [0.5, 2.5, 0.3];

    accumulator.begin();
    expect(accumulator.add(motion, a, 1)).toBe(true);
    accumulator.finalize(target);
    expectPoseClose(
      target.pose,
      posed(model, (pose) => sampleClipPose(model, motion, a, pose)),
      5,
    );

    accumulator.begin();
    accumulator.add(motion, a, 1 - weight);
    accumulator.add(motion, b, weight);
    accumulator.finalize(target);
    const from = posed(model, () => {});
    const to = posed(model, (pose) =>
      sampleClipTransition(model, motion, a, motion, b, weight, from, pose),
    );
    blendLocalPoses(from, to, weight);
    expectPoseClose(target.pose, to, 5);
  });
});
