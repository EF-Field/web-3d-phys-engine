import type { AnimationClip } from '@animation/clip/types';
import { AnimGraphInstance, compileAnimGraph } from '@animation/graph/program';
import { singleClipGraph } from '@animation/graph/singleClip';
import type { AnimatedModel } from '@animation/rig';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AnimGraphComponent } from '../../../components/rendering/AnimGraphComponent';
import { ClipFollowComponent } from '../../../components/rendering/ClipFollowComponent';
import type { Entity } from '../../../core/ecs/Entity';
import { World } from '../../../core/ecs/World';
import { playClip } from '../../../entities/clipPlayback';
import { ClipFollowSystem, segmentAt } from '../ClipFollowSystem';

const clip = (name: string, duration: number) => ({ name, duration }) as AnimationClip;
const BODY = { animations: [clip('Stand', 4), clip('Attack', 2)] } as unknown as AnimatedModel;
const PROP = [clip('Idle', 3), clip('Swing', 6)];
const propClips = (name: string) => PROP.find((candidate) => candidate.name === name);

vi.mock('../skeletonModel', () => ({ resolveGLTFModel: () => BODY }));

const segment = (name: string, clipEnd: number) => ({
  clip: name,
  start: 0,
  clipStart: 0,
  clipEnd,
  rate: 1,
  loops: 1,
});

describe('ClipFollowSystem', () => {
  let world: World;
  let host: Entity;
  let body: AnimGraphComponent;
  let prop: AnimGraphComponent;
  let follow: ClipFollowComponent;
  let rest: AnimGraphInstance;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new ClipFollowSystem());
    host = world.createEntity('object');
    body = world.createComponent(AnimGraphComponent, {}) as AnimGraphComponent;
    host.addComponent(body);
    world.addEntity(host);
    rest = new AnimGraphInstance(
      compileAnimGraph({
        ...singleClipGraph('Idle', { loop: true }),
        params: { attacking: { type: 'bool' } },
      }),
    );
    const entity = world.createEntity('object');
    prop = world.createComponent(AnimGraphComponent, {}) as AnimGraphComponent;
    follow = world.createComponent(ClipFollowComponent, {
      driver: host.id,
      rest,
    }) as ClipFollowComponent;
    entity.addComponent(prop);
    entity.addComponent(follow);
    world.addEntity(entity);
  });

  const play = (name: string, loop: boolean, elapsed = 0) =>
    playClip(
      host,
      singleClipGraph(name, { loop }),
      { clip: name, state: undefined, loop },
      elapsed,
    );
  async function shown() {
    await world.updateRender(1 / 60);
    const playing = prop.posing?.current(propClips);
    return playing && [playing.clip.name, Number(playing.time.toFixed(3))];
  }

  it('rests on its own clock, and takes the track of the clip the driver plays', async () => {
    follow.tracks = new Map([['Attack', { segments: [segment('Swing', 6)] }]]);
    rest.seek(1);
    play('Stand', true);
    expect(await shown()).toEqual(['Idle', 1]);
    play('Attack', true, 0.5);
    expect(await shown()).toEqual(['Swing', 0.5]);
    // Longer than the driver's clip, it runs on over the loop
    play('Attack', true, 3);
    expect(await shown()).toEqual(['Swing', 3]);
    // Held with a clip held on its last frame
    play('Attack', false, 3);
    expect(await shown()).toEqual(['Swing', 2]);
    play('Stand', true);
    expect(await shown()).toEqual(['Idle', 1]);
  });

  it('starts a track at its own time in the clip, again on every loop', async () => {
    follow.tracks = new Map([['Stand', { from: 1, segments: [segment('Swing', 6)] }]]);
    play('Stand', true, 0.5);
    expect(await shown()).toEqual(['Swing', 0]);
    play('Stand', true, 2.25);
    expect(await shown()).toEqual(['Swing', 1.25]);
    play('Stand', true, 5.5);
    expect(await shown()).toEqual(['Swing', 0.5]);
  });

  it('stands in the bind pose for a track that moves nothing', async () => {
    const { clip: _clip, ...still } = segment('', 1);
    follow.tracks = new Map([['Stand', { segments: [still] }]]);
    play('Stand', true);
    expect(await shown()).toBeUndefined();
    expect(prop.graph).toBeUndefined();
  });

  it('raises a flag while its clip plays, not once it is held at its end', async () => {
    follow.flags = [{ param: 'attacking', clips: new Set(['Attack']) }];
    play('Stand', true);
    await shown();
    expect(rest.get('attacking')).toBe(0);
    play('Attack', false, 1);
    await shown();
    expect(rest.get('attacking')).toBe(1);
    play('Attack', false, 2);
    await shown();
    expect(rest.get('attacking')).toBe(0);
  });

  it('pauses and slows with the driver', async () => {
    body.playing = false;
    body.speed = 0.5;
    play('Stand', true);
    await shown();
    expect([prop.playing, prop.speed]).toEqual([false, 0.5]);
  });
});

it('finds the segment of a composite, its part, rate and loops', () => {
  const segments = [
    { clip: 'A', start: 0, clipStart: 1, clipEnd: 3, rate: 2, loops: 2 },
    { clip: 'B', start: 2, clipStart: 0, clipEnd: 1, rate: 1, loops: 1 },
  ];
  expect(segmentAt(segments, 0.5)).toEqual({ clip: 'A', rate: 2, time: 2 });
  expect(segmentAt(segments, 1.25)).toEqual({ clip: 'A', rate: 2, time: 1.5 });
  expect(segmentAt(segments, 2.5)).toEqual({ clip: 'B', rate: 1, time: 0.5 });
  expect(segmentAt(segments, 3.5)).toEqual({ clip: 'A', rate: 2, time: 2 });
  expect(segmentAt([], 1)).toBeUndefined();
});
