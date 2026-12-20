import { describe, expect, it } from 'vitest';
import type { AnimationClip } from '../../clip/types';
import type { AnimatedModel } from '../../rig';
import { shotGrounds } from '../ground';
import type { Cutscene } from '../types';

// One foot, its node 0.1 over the sole, carried by its clip's own curve
const foot = (name: string, keys: [time: number, height: number][]): AnimatedModel => ({
  nodes: [
    {
      name: 'foot',
      children: [],
      translation: [0, 0.1, 0],
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
    },
  ] as unknown as AnimatedModel['nodes'],
  roots: [0],
  meshes: [],
  instances: [],
  animations: [
    {
      name,
      duration: keys.at(-1)![0],
      samplers: [
        {
          input: new Float32Array(keys.map(([time]) => time)),
          output: new Float32Array(keys.flatMap(([, height]) => [0, height + 0.1, 0])),
          interpolation: 'LINEAR',
        },
      ],
      channels: [{ node: 0, path: 'translation', sampler: 0 }],
      objects: { activations: [], blendShapes: [] },
      parameters: [],
      events: [],
    } as unknown as AnimationClip,
  ],
});

const shot = (start: number, end: number) => ({
  source: `cam${start}`,
  start,
  in: 0,
  out: end - start,
});

const cutscene = (shots: Cutscene['shots'], y: number): Cutscene => ({
  format: 1,
  id: 'test',
  name: 'Test',
  duration: 6,
  origin: { position: [0, 0, 0], yaw: 0 },
  actors: [
    {
      id: 'a',
      kind: 'character',
      asset: 'a',
      place: { position: [0, y, 0], yaw: 0 },
      placement: 'staged',
      body: [{ source: 'clip', start: 0, in: 0, out: 6 }],
      face: [],
      lip: [],
    },
  ],
  shots,
  sounds: [],
  lines: [],
  screen: [],
});

const groundsOf = (shots: Cutscene['shots'], keys: [number, number][], y = 0) => {
  const grounds = shotGrounds(
    cutscene(shots, y),
    { clip: (_, source) => source },
    new Map([['a', { model: foot('clip', keys), feet: [0] }]]),
  );
  return shots.map((item) => grounds.get(item));
};

describe('shotGrounds', () => {
  it('is under the foot that stands, where the actor is placed', () => {
    const [ground] = groundsOf(
      [shot(0, 6)],
      [
        [0, 0.5],
        [6, 0.5],
      ],
      -2,
    );
    expect(ground).toBeCloseTo(-1.5, 5);
  });

  it('gives a shot of a fall the ground fallen to, and one after the last the last', () => {
    const shots = [shot(0, 2), shot(2, 4), shot(4, 6)];
    const grounds = groundsOf(shots, [
      [0, 20],
      [2, 1],
      [4, 1],
      [6, 20],
    ]);
    for (const ground of grounds) expect(ground).toBeCloseTo(1, 5);
  });

  it('is nothing where nobody ever stands', () => {
    expect(
      groundsOf(
        [shot(0, 6)],
        [
          [0, 0],
          [6, 60],
        ],
      ),
    ).toEqual([undefined]);
  });
});
