import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AnimGraphInstance, compileAnimGraph } from '@animation/graph/program';
import { SkillCastComponent } from '../../../components/combat/SkillCastComponent';
import {
  SkillWeaponComponent,
  type SkillWeaponTimeline,
} from '../../../components/combat/SkillWeaponComponent';
import { AnimGraphComponent } from '../../../components/rendering/AnimGraphComponent';
import { SkeletonComponent } from '../../../components/rendering/SkeletonComponent';
import { SocketComponent } from '../../../components/rendering/SocketComponent';
import { MeshRenderComponent } from '../../../components/rendering/render/MeshRenderComponent';
import { Entity } from '../../../core/ecs/Entity';
import { World } from '../../../core/ecs/World';
import { SkillWeaponSystem } from '../SkillWeaponSystem';

import type { AnimationClip } from '@animation/clip/types';

function clipOf(name: string): AnimationClip {
  return {
    name,
    duration: 5,
    channels: [],
    samplers: [],
    parameters: [],
    objects: { activation: [], blendShapes: [] },
    events: [],
  };
}

// The graph enters a state only once its clip is attached
const library = new Map(['idle', 'ride', 'leave'].map((name) => [name, clipOf(name)]));
const clips = (name: string) => library.get(name);

// A mount's Animator: a trigger per state, from any state
function mountGraph(): AnimGraphInstance {
  return new AnimGraphInstance(
    compileAnimGraph({
      name: 'mount',
      params: {
        tIdle: { type: 'trigger' },
        tRide: { type: 'trigger' },
        tLeave: { type: 'trigger' },
      },
      root: {
        kind: 'stateMachine',
        entry: 'idle',
        states: {
          idle: { kind: 'clip', clip: 'idle' },
          ride: { kind: 'clip', clip: 'ride' },
          leave: { kind: 'clip', clip: 'leave' },
        },
        transitions: [
          { from: '*', to: 'idle', when: [{ trigger: 'tIdle' }], duration: 0 },
          { from: '*', to: 'ride', when: [{ trigger: 'tRide' }], duration: 0 },
          { from: '*', to: 'leave', when: [{ trigger: 'tLeave' }], duration: 0 },
        ],
      },
    }),
  );
}

describe('SkillWeaponSystem', () => {
  let world: World;
  let cast: SkillCastComponent;
  let render: MeshRenderComponent;
  let graph: AnimGraphInstance;
  let socket: SocketComponent;
  let skillWeapon: SkillWeaponComponent;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new SkillWeaponSystem());
    const host: Entity = world.createEntity('object');
    cast = world.createComponent(SkillCastComponent, {}) as SkillCastComponent;
    host.addComponent(cast);
    const skeleton = world.createComponent(SkeletonComponent, {}) as SkeletonComponent;
    skeleton.worldMatrices = new Float32Array(16);
    host.addComponent(skeleton);
    world.addEntity(host);

    const weapon = world.createEntity('object');
    render = world.createComponent(MeshRenderComponent, {
      visible: true,
    }) as MeshRenderComponent;
    weapon.addComponent(render);
    graph = mountGraph();
    weapon.addComponent(world.createComponent(AnimGraphComponent, { graph }));
    socket = world.createComponent(SocketComponent, {
      host: host.id,
      node: 0,
      local: new Float32Array(16),
    }) as SocketComponent;
    weapon.addComponent(socket);
    skillWeapon = world.createComponent(SkillWeaponComponent, {
      host: host.id,
      index: 10,
      mounts: {
        idle: { node: 0, local: new Float32Array(16) },
        fight: { node: 5, local: new Float32Array(16) },
      },
      bySkill: new Map<string, SkillWeaponTimeline>([
        [
          'ultimate',
          {
            visibility: [
              { start: 0, visible: true },
              { start: 4, visible: false },
            ],
            animations: [
              { start: 0, end: 2, set: { kind: 'trigger', param: 'tRide' } },
              {
                start: 2,
                end: 10,
                set: { kind: 'trigger', param: 'tLeave' },
                onInterrupt: { kind: 'trigger', param: 'tIdle' },
              },
            ],
            mounts: [{ start: 1, end: 3, idle: { node: 7, local: new Float32Array(16) } }],
          },
        ],
      ]),
      shown: { idle: false, fight: false },
      fightTags: ['battle'],
    }) as SkillWeaponComponent;
    weapon.addComponent(skillWeapon);
    world.addEntity(weapon);
  });

  const step = async (elapsed: number) => {
    cast.elapsed = elapsed;
    await world.updateRender(1 / 60);
    graph.advance(1 / 60, clips);
  };

  it('hides the weapon outside a cast where its idle / fight rule does', async () => {
    await world.updateRender(1 / 60);
    expect(render.visible).toBe(false);
  });

  it('keeps it out of the clips it is absent in, whatever its rule', async () => {
    skillWeapon.shown = { idle: true, fight: true };
    skillWeapon.absentIn = ['cutscene'];
    const playing = world.createComponent(AnimGraphComponent, {}) as AnimGraphComponent;
    world.getEntityById(skillWeapon.host)!.addComponent(playing);
    for (const tag of ['cutscene', 'world']) {
      playing.current = { clip: { tags: new Set([tag]) } } as never;
      await world.updateRender(1 / 60);
      expect(render.visible).toBe(tag === 'world');
    }
  });

  it('shows it and plays its triggers as the cast passes their frames', async () => {
    cast.begin('ultimate');
    await step(0);
    expect(render.visible).toBe(true);
    expect(graph.state).toBe('ride');
    await step(1);
    expect(graph.state).toBe('ride');
    await step(2.5);
    expect(graph.state).toBe('leave');
    await step(4);
    expect(render.visible).toBe(false);
  });

  it('sends the interruption write when the cast stops before an animation ends', async () => {
    cast.begin('ultimate');
    await step(0);
    await step(3);
    expect(graph.state).toBe('leave');
    cast.end();
    await world.updateRender(1 / 60);
    graph.advance(1 / 60, clips);
    expect(graph.state).toBe('idle');
    expect(render.visible).toBe(false);
  });

  it('carries it where the cast moves it, until that action ends', async () => {
    cast.begin('ultimate');
    await step(0);
    expect(socket.node).toBe(0);
    await step(1.5);
    expect(socket.node).toBe(7);
    await step(3);
    expect(socket.node).toBe(0);
  });

  it('restarts its Animator each time it is shown, keeping the trigger of that frame', async () => {
    const restart = vi.spyOn(graph, 'restart');
    cast.begin('ultimate');
    await step(0);
    await step(4);
    expect(restart).toHaveBeenCalledTimes(1);
    cast.begin('ultimate');
    await step(0);
    expect(restart).toHaveBeenCalledTimes(2);
    expect(graph.state).toBe('ride');
  });

  it("carries it on the mount of the host's weapon state", async () => {
    skillWeapon.shown = { idle: true, fight: true };
    await world.updateRender(1 / 60);
    expect(render.visible).toBe(true);
    expect(socket.node).toBe(0);
  });

  it('keeps it hidden in a state it has no mount in', async () => {
    skillWeapon.shown = { idle: true, fight: true };
    skillWeapon.mounts = { fight: skillWeapon.mounts.fight };
    await world.updateRender(1 / 60);
    expect(render.visible).toBe(false);
  });
});
