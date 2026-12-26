import type { AnimationClip } from '@animation/clip/types';
import { AnimGraphInstance, compileAnimGraph } from '@animation/graph/program';
import { describe, expect, it } from 'vitest';
import { wuwaClipGraph, type WuwaClipFile } from '../clips';

// A clip turning one joint about z, `turn` degrees further at its end than at its start
function clip(name: string, duration: number, turn: number): AnimationClip {
  const half = (turn * Math.PI) / 360;
  return {
    name,
    duration,
    channels: [{ node: 0, path: 'rotation', sampler: 0 }],
    samplers: [
      {
        input: new Float32Array([0, duration]),
        output: new Float32Array([0, 0, 0, 1, 0, 0, Math.sin(half), Math.cos(half)]),
        interpolation: 'LINEAR',
      },
    ],
    events: [],
    parameters: new Map(),
    objects: { activation: [], blendShapes: [] },
  } as unknown as AnimationClip;
}

const rows: WuwaClipFile[] = [
  { name: 'Stand2', file: 'Stand2.glb' },
  { name: 'Action', file: 'Action.glb', ribbons: ['Rib_Action'] },
  { name: 'Rib_Action', file: 'Rib_Action.glb' },
];

function play(name: string, loop: boolean, ribbon = 1.5) {
  const attached = [clip('Stand2', 2, 0), clip('Action', 2, 90), clip('Rib_Action', ribbon, 40)];
  const source = (wanted: string) => attached.find((candidate) => candidate.name === wanted);
  const graph = new AnimGraphInstance(compileAnimGraph(wuwaClipGraph(rows, name, loop, source)));
  return {
    graph,
    step: (delta: number) => {
      graph.advance(delta, source);
      const blend = graph.takeInertialization();
      const body = graph.evaluate(source)[0].time;
      const added = graph.layers(source)[0]?.contributions[0].time;
      return { body, added, blend };
    },
  };
}

describe('wuwaClipGraph', () => {
  it('runs a closed clip on across its end with no blend', () => {
    const { step } = play('Stand2', true);
    step(1.9);
    const { body, blend } = step(0.2);
    expect(body).toBeCloseTo(0.1);
    expect(blend).toBeUndefined();
  });

  it('eases a clip whose ends differ into its start, losing no time', () => {
    const { step } = play('Action', true);
    expect(step(1.9).blend).toBeUndefined();
    const { body, blend } = step(0.2);
    expect(body).toBeCloseTo(0.1);
    expect(blend).toBeCloseTo(0.25);
  });

  it.each([1.5, 2, 2.5])('starts a %s s ribbon over with its 2 s body, every time', (ribbon) => {
    const { step } = play('Action', true, ribbon);
    expect(step(1.9).added).toBeCloseTo(Math.min(1.9, ribbon));
    for (let round = 0; round < 3; round++) {
      const { body, added } = step(0.2);
      expect(body).toBeCloseTo(0.1);
      expect(added).toBeCloseTo(0.1);
      step(1.8);
    }
  });

  it('holds a clip at its end when it does not loop', () => {
    const { step } = play('Action', false);
    const { body, blend } = step(3);
    expect(body).toBe(2);
    expect(blend).toBeUndefined();
  });

  // The graphs as the stage has played them: a closed clip plain, any other entered again
  it('builds the graph each kind of clip has played as', () => {
    const attached = [clip('Stand2', 2, 0), clip('Action', 2, 90), clip('Rib_Action', 1.5, 40)];
    const source = (wanted: string) => attached.find((candidate) => candidate.name === wanted);
    expect(wuwaClipGraph(rows, 'Stand2', true, source)).toStrictEqual({
      name: 'Stand2',
      root: { kind: 'clip', clip: 'Stand2', loop: true },
      layers: [],
    });
    expect(wuwaClipGraph(rows, 'Action', false, source)).toStrictEqual({
      name: 'Action',
      root: { kind: 'clip', clip: 'Action', loop: false },
      layers: [
        {
          name: 'Rib_Action',
          blending: 'additive',
          root: { kind: 'clip', clip: 'Rib_Action', loop: false },
        },
      ],
    });
    expect(wuwaClipGraph(rows, 'Action', true, source)).toStrictEqual({
      name: 'Action',
      root: {
        kind: 'stateMachine',
        entry: 'Action',
        states: { Action: { kind: 'clip', clip: 'Action', loop: false } },
        transitions: [
          { from: 'Action', to: 'Action', exitTime: 1, duration: 0.25, inertial: true },
        ],
      },
      layers: [
        {
          name: 'Rib_Action',
          blending: 'additive',
          root: {
            kind: 'stateMachine',
            entry: 'Rib_Action',
            states: { Rib_Action: { kind: 'clip', clip: 'Rib_Action', loop: false } },
            transitions: [
              {
                from: 'Rib_Action',
                to: 'Rib_Action',
                exitTime: 2 / 1.5,
                duration: 0,
                inertial: false,
              },
            ],
          },
        },
      ],
    });
    const unsized = (wanted: string) =>
      wanted === 'Rib_Action' ? clip('Rib_Action', 0, 40) : source(wanted);
    expect(wuwaClipGraph(rows, 'Action', true, unsized).layers).toStrictEqual([
      {
        name: 'Rib_Action',
        blending: 'additive',
        root: { kind: 'clip', clip: 'Rib_Action', loop: true },
      },
    ]);
  });
});
