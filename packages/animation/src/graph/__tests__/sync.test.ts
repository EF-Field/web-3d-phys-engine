import { describe, expect, it } from 'vitest';
import { animatorHash } from '../../clip/parameters';
import type { AnimationClip } from '../../clip/types';
import type { AnimGraphDef } from '../graph';
import { AnimGraphInstance, compileAnimGraph } from '../program';
import { clipTimeAtPhase, firstTimeAtPhase } from '../sync';

const PHASE = animatorHash('SG_TimeRef');

// A clip whose phase curve is keyed at `times` with `values`; no curve when `values` is absent
function clipOf(
  name: string,
  duration: number,
  times?: number[],
  values?: number[],
): AnimationClip {
  return {
    name,
    duration,
    channels: [],
    samplers: [],
    parameters: values
      ? [
          {
            name: 'SG_TimeRef',
            hash: PHASE,
            sampler: {
              input: Float32Array.from(times!),
              output: Float32Array.from(values),
              interpolation: 'LINEAR',
            },
          },
        ]
      : [],
    objects: { activation: [], blendShapes: [] },
    events: [],
  };
}

describe('animatorHash', () => {
  it('is Animator.StringToHash', () => {
    expect(animatorHash('WeaponHide')).toBe(2765131272);
    expect(animatorHash('AnimEmotionWeight')).toBe(3159867934);
  });
});

describe('clipTimeAtPhase', () => {
  // A cycle that spends its first half-second on the first quarter of its phase
  const eased = clipOf('eased', 1, [0, 0.5, 1], [0, 0.25, 1]);

  it('inverts the phase curve on its keys', () => {
    expect(clipTimeAtPhase(eased, PHASE, 0.25, true)).toBeCloseTo(0.5, 6);
    expect(clipTimeAtPhase(eased, PHASE, 0.5, true)).toBeCloseTo(0.5 + (0.25 / 0.75) * 0.5, 6);
    expect(clipTimeAtPhase(eased, PHASE, 1.5, true)).toBeCloseTo(0.5 + (0.25 / 0.75) * 0.5, 6);
    expect(clipTimeAtPhase(eased, PHASE, 1.5, false)).toBe(1);
  });

  it('takes the phase share of a clip without the curve', () => {
    expect(clipTimeAtPhase(clipOf('plain', 2), PHASE, 0.75, true)).toBeCloseTo(1.5, 6);
  });
});

describe('a synced blend', () => {
  const library = new Map(
    [
      clipOf('walk', 1, [0, 1], [0, 1]),
      clipOf('run', 0.5, [0, 0.5], [0, 1]),
      clipOf('idle', 2),
    ].map((c) => [c.name, c]),
  );
  const clips = (name: string) => library.get(name);
  const gait: AnimGraphDef = {
    name: 'gait',
    params: { speed: { type: 'float' } },
    root: {
      kind: 'stateMachine',
      entry: 'move',
      states: {
        move: {
          kind: 'blend1d',
          param: 'speed',
          sync: 'SG_TimeRef',
          children: [
            { at: 1, node: { kind: 'clip', clip: 'walk' } },
            { at: 3, node: { kind: 'clip', clip: 'run' } },
          ],
        },
        still: { kind: 'clip', clip: 'idle' },
      },
      transitions: [
        { from: 'move', to: 'still', when: [{ param: 'speed', op: '<', value: 0 }], duration: 0 },
      ],
    },
  };
  const phases = (instance: AnimGraphInstance) =>
    instance.evaluate(clips).map((c) => +(c.time / c.clip.duration).toFixed(6));

  it('plays its clips at one phase, at the pace of the weighted cycle length', () => {
    const instance = new AnimGraphInstance(compileAnimGraph(gait));
    instance.set('speed', 2);
    // Half walk, half run: a cycle is 0.75 s
    instance.advance(0.3, clips);
    expect(phases(instance)).toEqual([0.4, 0.4]);
  });

  it('keeps its phase when the weights move', () => {
    const instance = new AnimGraphInstance(compileAnimGraph(gait));
    instance.set('speed', 1);
    instance.advance(0.25, clips);
    expect(phases(instance)).toEqual([0.25]);
    // All run from here: 0.1 s more is 0.2 of its 0.5 s cycle, on top of the quarter played
    instance.set('speed', 3);
    instance.advance(0.1, clips);
    expect(phases(instance)).toEqual([0.45]);
  });

  it('plays the clips of a nested blend at its phase, weighted through both blends', () => {
    const instance = new AnimGraphInstance(
      compileAnimGraph({
        name: 'lean',
        params: { speed: { type: 'float' }, lean: { type: 'float' } },
        root: {
          kind: 'blend1d',
          param: 'speed',
          sync: 'SG_TimeRef',
          children: [
            { at: 1, node: { kind: 'clip', clip: 'walk' } },
            {
              at: 3,
              node: {
                kind: 'blend1d',
                param: 'lean',
                children: [
                  { at: 0, node: { kind: 'clip', clip: 'run' } },
                  { at: 1, node: { kind: 'clip', clip: 'walk' } },
                ],
              },
            },
          ],
        },
      }),
    );
    instance.set('speed', 3);
    instance.set('lean', 0.5);
    // Half run (0.5 s), half walk (1 s): a cycle is 0.75 s
    instance.advance(0.3, clips);
    const played = instance.evaluate(clips);
    expect(played.map((c) => c.weight)).toEqual([0.5, 0.5]);
    expect(phases(instance)).toEqual([0.4, 0.4]);
  });

  it('rejects syncing anything but clips', () => {
    expect(() =>
      compileAnimGraph({
        name: 'nested',
        params: { speed: { type: 'float' } },
        root: {
          kind: 'blend1d',
          param: 'speed',
          sync: 'SG_TimeRef',
          children: [{ at: 0, node: gait.root }],
        },
      }),
    ).toThrow(/syncs children that are not clips or unsynced blends of clips/);
  });
});

describe('firstTimeAtPhase', () => {
  // Two half cycles from phase 0.5, then a plateau: 0.5 → 1 | 0 → 0.5, held
  const start = clipOf('start', 2, [0, 0.5, 0.5001, 1, 2], [0.5, 1, 0, 0.5, 0.5]);

  it('finds the first rise through the phase, past a wrap', () => {
    expect(firstTimeAtPhase(start, PHASE, 0.75)).toBeCloseTo(0.25, 6);
    expect(firstTimeAtPhase(start, PHASE, 0.25)).toBeCloseTo(0.75, 3);
    expect(firstTimeAtPhase(start, PHASE, 1.25)).toBeCloseTo(0.75, 3);
  });

  it('passes the phases a wrap between two keys jumps over', () => {
    const coarse = clipOf('coarse', 1, [0, 0.5, 1], [0.8, 0.2, 0.6]);
    // 0.8 → 1.2 across the first segment: 0.9 is a quarter of the way, 0.1 three quarters
    expect(firstTimeAtPhase(coarse, PHASE, 0.9)).toBeCloseTo(0.125, 6);
    expect(firstTimeAtPhase(coarse, PHASE, 0.1)).toBeCloseTo(0.375, 6);
  });

  it('does not find a phase the clip never reaches, nor any in a clip without the curve', () => {
    const stop = clipOf('stop', 1, [0, 0.25, 1], [0.4, 0.9, 0.9]);
    expect(firstTimeAtPhase(stop, PHASE, 0.95)).toBeUndefined();
    expect(firstTimeAtPhase(clipOf('plain', 1), PHASE, 0.5)).toBeUndefined();
  });
});

describe('a transition in step', () => {
  const library = new Map(
    [
      clipOf('walk', 1, [0, 1], [0, 1]),
      // Stops planting either foot: one from phase 0.4 to 0.9, the other from 0.9 round to 0.4
      clipOf('stop_l', 1, [0, 0.25, 1], [0.4, 0.9, 0.9]),
      clipOf('stop_r', 1, [0, 0.05, 0.0501, 0.25, 1], [0.9, 1, 0, 0.4, 0.4]),
      // A start that ends at phase 0.5
      clipOf('start', 1, [0, 0.5, 0.5001, 1], [0, 1, 0, 0.5]),
      clipOf('idle', 2),
    ].map((c) => [c.name, c]),
  );
  const clips = (name: string) => library.get(name);
  const locomotion: AnimGraphDef = {
    name: 'locomotion',
    params: { moving: { type: 'bool' }, speed: { type: 'float' } },
    root: {
      kind: 'stateMachine',
      entry: 'idle',
      states: {
        idle: { kind: 'clip', clip: 'idle' },
        start: { kind: 'clip', clip: 'start', loop: false },
        move: {
          kind: 'blend1d',
          param: 'speed',
          sync: 'SG_TimeRef',
          children: [{ at: 0, node: { kind: 'clip', clip: 'walk' } }],
        },
        stop: {
          kind: 'select',
          children: [
            { kind: 'clip', clip: 'stop_l', loop: false },
            { kind: 'clip', clip: 'stop_r', loop: false },
          ],
        },
      },
      transitions: [
        {
          from: 'idle',
          to: 'start',
          when: [{ param: 'moving', op: '==', value: true }],
          duration: 0,
        },
        { from: 'start', to: 'move', exitTime: 1, duration: 0, sync: 'SG_TimeRef' },
        {
          from: 'move',
          to: 'stop',
          when: [{ param: 'moving', op: '==', value: false }],
          duration: 0,
          sync: 'SG_TimeRef',
        },
      ],
    },
  };
  const playing = (instance: AnimGraphInstance) => {
    const [only] = instance.evaluate(clips);
    return { clip: only.clip.name, time: +only.time.toFixed(4) };
  };

  it('hands a start over to the cycle at the phase the start ends on', () => {
    const instance = new AnimGraphInstance(compileAnimGraph(locomotion));
    instance.set('moving', true);
    instance.advance(0.1, clips);
    expect(instance.state).toBe('start');
    // Past the start's end by 0.1 s: the walk carries on from phase 0.5
    instance.advance(1.1, clips);
    expect(instance.state).toBe('move');
    expect(playing(instance)).toEqual({ clip: 'walk', time: 0.6 });
  });

  it('stops on the foot the cycle stands on, from that point of the stop', () => {
    const at = (seconds: number) => {
      const instance = new AnimGraphInstance(compileAnimGraph(locomotion));
      instance.enter('move');
      instance.set('moving', true);
      instance.advance(seconds, clips);
      instance.set('moving', false);
      instance.advance(0, clips);
      return playing(instance);
    };
    expect(at(0.65)).toEqual({ clip: 'stop_l', time: 0.125 });
    expect(at(0.95)).toEqual({ clip: 'stop_r', time: 0.025 });
    expect(at(0.2)).toEqual({ clip: 'stop_r', time: 0.15 });
  });

  it('keeps a select out of blends', () => {
    expect(() =>
      compileAnimGraph({
        name: 'nested select',
        params: { speed: { type: 'float' } },
        root: {
          kind: 'blend1d',
          param: 'speed',
          children: [
            { at: 0, node: { kind: 'select', children: [{ kind: 'clip', clip: 'walk' }] } },
          ],
        },
      }),
    ).toThrow(/selects outside a state/);
  });
});

describe('a curve condition', () => {
  const BLOCK = 'BlockTransition';
  const land: AnimationClip = {
    ...clipOf('land', 1),
    parameters: [
      {
        name: BLOCK,
        hash: animatorHash(BLOCK),
        sampler: {
          input: Float32Array.from([0, 1]),
          output: Float32Array.from([1, 0]),
          interpolation: 'LINEAR',
        },
      },
    ],
  };
  const library = new Map([land, clipOf('bare', 1), clipOf('run', 1)].map((c) => [c.name, c]));
  const clips = (name: string) => library.get(name);
  const graph = (from: string): AnimGraphDef => ({
    name: 'landing',
    params: {},
    root: {
      kind: 'stateMachine',
      entry: 'land',
      states: {
        land: { kind: 'clip', clip: from, loop: false },
        run: { kind: 'clip', clip: 'run' },
      },
      transitions: [
        { from: 'land', to: 'run', when: [{ curve: BLOCK, op: '<', value: 0.5 }], duration: 0 },
      ],
    },
  });

  it('holds once the source state plays the curve past the value', () => {
    const instance = new AnimGraphInstance(compileAnimGraph(graph('land')));
    instance.advance(0.4, clips);
    expect(instance.state).toBe('land');
    instance.advance(0.2, clips);
    expect(instance.state).toBe('run');
  });

  it('never holds on a clip without the curve', () => {
    const instance = new AnimGraphInstance(compileAnimGraph(graph('bare')));
    instance.advance(0.9, clips);
    instance.advance(0.5, clips);
    expect(instance.state).toBe('land');
  });
});
