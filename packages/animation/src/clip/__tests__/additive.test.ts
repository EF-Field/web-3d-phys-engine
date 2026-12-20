import { describe, expect, it } from 'vitest';
import type { RigNode } from '../../rig';
import { restPoseReference } from '../additive';
import type { AnimationClip } from '../types';

const node = (name: string, translation: [number, number, number]): RigNode => ({
  name,
  translation,
  rotation: [0, 0, 0.6, 0.8],
  scale: [1, 2, 1],
  children: [],
});

describe('rest pose additive reference', () => {
  it('takes the rest transform of each node the clip keys, and only those', () => {
    const nodes = [node('Root', [0, 0, 0]), node('Hair', [0, 1.5, 0]), node('Skirt', [0, 1, 0])];
    const clip: Pick<AnimationClip, 'channels'> = {
      channels: [
        { node: 1, path: 'rotation', sampler: 0 },
        { node: 1, path: 'translation', sampler: 1 },
        { node: 2, path: 'scale', sampler: 2 },
      ],
    };
    const reference = restPoseReference(nodes, clip);
    expect([...reference.nodes.keys()]).toEqual([1, 2]);
    const hair = reference.nodes.get(1)!;
    expect([...hair.translation]).toEqual([0, 1.5, 0]);
    expect([...hair.rotation].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([0, 0, 0.6, 0.8]);
    expect([...reference.nodes.get(2)!.scale]).toEqual([1, 2, 1]);
  });
});
