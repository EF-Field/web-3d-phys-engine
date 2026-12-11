import { clipTimeAt } from '@animation/clip/pose';
import { AnimGraphInstance, compileAnimGraph, type AnimPlayback } from '@animation/graph/program';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { PARTICLE_INSTANCE, PARTICLE_INSTANCE_FLOATS } from '@renderer/frame/types';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import { mat4 } from 'gl-matrix';
import { beforeEach, describe, expect, it } from 'vitest';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { Mesh3DComponent } from '../../../components/physics/mesh/Mesh3DComponent';
import { AnimGraphComponent } from '../../../components/rendering/AnimGraphComponent';
import {
  ClipEffectsComponent,
  type ClipEffectTrigger,
} from '../../../components/rendering/ClipEffectsComponent';
import { EntityRenderVfxComponent } from '../../../components/rendering/EntityRenderVfxComponent';
import { ParticleEffectComponent } from '../../../components/rendering/ParticleEffectComponent';
import { ParticleRenderComponent } from '../../../components/rendering/ParticleRenderComponent';
import { SkeletonComponent } from '../../../components/rendering/SkeletonComponent';
import { SocketComponent } from '../../../components/rendering/SocketComponent';
import { MeshRenderComponent } from '../../../components/rendering/render/MeshRenderComponent';
import { Entity } from '../../../core/ecs/Entity';
import { World } from '../../../core/ecs/World';
import { ParticleSimulationSystem } from '../../rendering/ParticleSimulationSystem';
import { effect, resources, system } from '../../rendering/particles/__tests__/fixtures';
import { ClipEffectSystem } from '../ClipEffectSystem';
import { isDrawn } from '../../rendering/visibility';

const ASSET = 'clip_effect_host';
const STEP = 1 / 60;

// Ten particles a second for one second, each living a second
const burning = effect(
  system({
    duration: 1,
    startLifetime: { kind: 'const', value: 1 },
    emission: {
      rateOverTime: { kind: 'const', value: 10 },
      rateOverDistance: { kind: 'const', value: 0 },
      bursts: [],
    },
  }),
);
// Emits until told to stop
const looping = effect(
  system({
    duration: 1,
    looping: true,
    startLifetime: { kind: 'const', value: 1 },
    emission: {
      rateOverTime: { kind: 'const', value: 10 },
      rateOverDistance: { kind: 'const', value: 0 },
      bursts: [],
    },
  }),
);

const NODE_LOCAL = mat4.fromTranslation(mat4.create(), [0, 0, 1]);

function trigger(overrides: Partial<ClipEffectTrigger> = {}): ClipEffectTrigger {
  return {
    effect: 'burning',
    node: 1,
    local: NODE_LOCAL,
    follow: { rotation: true, scale: false, offset: [0, 0, 0] },
    stationary: false,
    animatorScale: [1, 1, 1],
    finishOnExit: true,
    ...overrides,
  };
}

describe('ClipEffectSystem', () => {
  let world: World;
  let host: Entity;
  let skeleton: SkeletonComponent;
  let playback: AnimGraphComponent;
  let clips: ClipEffectsComponent;
  let model: GLTFModel;
  // What the host's graph plays, as SkeletalAnimationSystem would report it
  let clipIndex = 0;
  let state: string | undefined;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new ClipEffectSystem());
    world.addSystem(new ParticleSimulationSystem());
    clipIndex = 0;
    state = undefined;
    model = {
      nodes: [
        {
          name: 'root',
          children: [1],
          translation: [0, 0, 0],
          rotation: [0, 0, 0, 1],
          scale: [1, 1, 1],
        },
        {
          name: 'hand',
          children: [],
          translation: [0, 1, 0],
          rotation: [0, 0, 0, 1],
          scale: [1, 1, 1],
        },
      ],
      roots: [0],
      instances: [],
      meshes: [],
      animations: [
        { name: 'entrance', duration: 3, channels: [], samplers: [] },
        // The hand rises from 1 m to 4 m over the clip
        {
          name: 'idle',
          duration: 3,
          channels: [{ node: 1, path: 'translation', sampler: 0 }],
          samplers: [
            {
              input: new Float32Array([0, 3]),
              output: new Float32Array([0, 1, 0, 0, 4, 0]),
              interpolation: 'LINEAR',
            },
          ],
          parameters: [],
          objects: { activation: [], blendShapes: [] },
          events: [],
        },
      ],
    } as unknown as GLTFModel;
    assetRegistry.register<'gltf'>(ASSET, model as never, {
      type: 'gltf',
      memorySize: 1,
      dependencies: [],
    });

    host = world.createEntity('object');
    host.addComponent(
      world.createComponent(Mesh3DComponent, {
        descriptor: { type: 'gltf', primitiveType: 'triangle-list', assetId: ASSET },
      }),
    );
    host.addComponent(world.createComponent(Transform3DComponent, { position: [5, 0, 0] }));
    skeleton = world.createComponent(SkeletonComponent, {}) as SkeletonComponent;
    playback = world.createComponent(AnimGraphComponent, {}) as AnimGraphComponent;
    host.addComponent(playback);
    // A composed pose: the hand one metre up
    skeleton.worldMatrices = new Float32Array(32);
    skeleton.worldMatrices.set(mat4.create(), 0);
    skeleton.worldMatrices.set(mat4.fromTranslation(mat4.create(), [0, 1, 0]), 16);
    host.addComponent(skeleton);
    clips = world.createComponent(ClipEffectsComponent, {
      byClip: new Map([
        [
          'entrance',
          [
            {
              name: 'Base Layer.Overview.Start',
              triggers: [trigger(), trigger({ effect: 'looping', finishOnExit: false })],
            },
            {
              name: 'Base Layer.Overview.FromEquip',
              triggers: [trigger({ node: 0, finishOnExit: false })],
            },
          ],
        ],
        ['idle', [{ name: 'Base Layer.Overview.Idle', triggers: [trigger({ stationary: true })] }]],
      ]),
    }) as ClipEffectsComponent;
    clips.effects.set('burning', { effect: burning, resources });
    host.addComponent(clips);
    world.addEntity(host);
  });

  // The playing state's clock at `elapsed`
  function play(elapsed: number) {
    const clip = model.animations![clipIndex];
    playback.current = {
      clip,
      time: clipTimeAt(clip, elapsed, true),
      elapsed,
      loop: true,
      speed: 1,
      state,
    };
  }

  // One frame: the state's clock moves (or is sought) the way SkeletalAnimationSystem moves it
  async function frame(elapsed: number) {
    play(elapsed);
    await world.updateRender(STEP);
  }

  function effects(): ParticleEffectComponent[] {
    return world
      .getEntitiesWithComponents([ParticleEffectComponent])
      .map((entity) =>
        entity.getComponent<ParticleEffectComponent>(ParticleEffectComponent.componentName),
      );
  }

  function liveCount(fx: ParticleEffectComponent): number {
    return fx.simulation!.systems[0].simulation.count;
  }

  it("spawns the playing clip's loaded effects on its clip clock, mounted on their node", async () => {
    await frame(0);
    const [fx] = effects();
    expect(effects()).toHaveLength(1);
    expect(fx.clock).toEqual({ kind: 'clip', host: host.id });
    expect(fx.startTime).toBe(0);
    const entity = world.getEntityById(clips.spawned[0].entity)!;
    const socket = entity.getComponent<SocketComponent>(SocketComponent.componentName);
    expect(socket.host).toBe(host.id);
    expect(socket.node).toBe(1);
    expect([...socket.local]).toEqual([...NODE_LOCAL]);

    // The effect follows the playhead: a pause holds it, a scrub re-simulates it
    await frame(0.55);
    expect(liveCount(fx)).toBe(5);
    await frame(0.55);
    expect(liveCount(fx)).toBe(5);
    await frame(0.25);
    expect(liveCount(fx)).toBe(2);
  });

  it('spawns a trigger whose effect arrives later where the clip clock has got to', async () => {
    await frame(0);
    await frame(0.3);
    clips.effects.set('looping', { effect: looping, resources });
    await frame(0.6);
    expect(effects()).toHaveLength(2);
    const late = effects().find((fx) => fx.effect === looping)!;
    expect(late.startTime).toBe(0);
    expect(liveCount(late)).toBe(6);
  });

  it("removes the previous clip's finishing effects and lets the others play out", async () => {
    clips.effects.set('looping', { effect: looping, resources });
    await frame(0);
    await frame(0.5);
    const [first, second] = effects();
    const finishing = clips.spawned[0].entity;
    clipIndex = 1;
    await frame(0.1);
    // finishOnExit goes with its clip, live particles and all
    expect(world.getEntityById(finishing)).toBeUndefined();
    // The other is rebased: its own time carries on from 0.5 instead of jumping back to the new
    // playhead, still emitting
    expect(second.startTime).toBeCloseTo(0.1 - 0.5, 6);
    expect(second.time).toBeCloseTo(0.5, 6);
    expect(second.stopEmittingAt).toBeUndefined();
    expect(clips.leftovers).toHaveLength(1);
    // The new clip's own effect is stationary: placed where the node is, not socketed
    const spawned = world.getEntityById(clips.spawned[0].entity)!;
    expect(spawned.hasComponent(SocketComponent.componentName)).toBe(false);
    const parent = spawned.getComponent<Transform3DComponent>(
      Transform3DComponent.componentName,
    ).parentMatrix!;
    expect([parent[12], parent[13], parent[14]]).toEqual([5, 1, 1]);

    // It outlives a later change too, rebased again; the stationary one finishes on exit
    for (let t = 0.2; t <= 1.3; t += 0.1) await frame(t);
    const survivor = clips.leftovers[0].entity;
    const time = second.time;
    clipIndex = 0;
    await frame(0.1);
    expect(clips.leftovers.map(({ entity }) => entity)).toEqual([survivor]);
    expect(second.time).toBeCloseTo(time, 6);
    // A playhead back before the latest change leaves that clip's past: the leftovers go
    await frame(0.05);
    expect(clips.leftovers).toHaveLength(0);
  });

  it("plays an effect's entity render VFX on its helper from its start to its end", async () => {
    const vfx = world.createComponent(EntityRenderVfxComponent, {
      clock: { kind: 'clip', host: host.id },
    }) as EntityRenderVfxComponent;
    host.addComponent(vfx);
    clips.effects.set('burning', {
      effect: {
        ...burning,
        entityVfx: ['glow'],
        logic: { duration: 1, loop: false, delay: 0, fadeOut: 0.5 },
      },
      resources,
    });
    clips.byClip = new Map([
      [
        'entrance',
        [{ name: 'Base Layer.Overview.Start', triggers: [trigger({ rendererHelper: 3 })] }],
      ],
      ['idle', []],
    ]);
    const calls = () =>
      vfx.timeline.map(({ kind, at, helper, carriedAt }) => [kind, at, helper, carriedAt]);

    await frame(0);
    expect(calls()).toEqual([
      ['play', 0, 3, undefined],
      ['stop', 1.5, 3, undefined],
    ]);
    // Leaving the clip removes the effect at the old clip's time; the calls move onto the new
    // clip's clock
    await frame(0.5);
    clipIndex = 1;
    await frame(0.1);
    expect(
      calls().map(([kind, at, , carriedAt]) => [kind, Number(at).toFixed(6), carriedAt]),
    ).toEqual([
      ['play', (-0.4).toFixed(6), 0.1],
      ['stop', (0.1).toFixed(6), 0.1],
    ]);
    // A playhead back before the change leaves them behind with that clip's past
    await frame(0.05);
    expect(vfx.timeline).toEqual([]);
  });

  it("plays a shared clip as its Animator's state, swapping a playing clip's effects", async () => {
    state = 'Base Layer.Overview.Start';
    clips.effects.set('looping', { effect: looping, resources });
    await frame(0);
    await frame(0.5);
    expect(effects()).toHaveLength(2);

    state = 'Base Layer.Overview.FromEquip';
    await frame(0.55);
    // The first state's effects are gone at once; the second's stands at the playhead
    expect(clips.leftovers).toHaveLength(0);
    expect(effects()).toHaveLength(1);
    expect(clips.spawned[0].trigger.node).toBe(0);
    expect(effects()[0].startTime).toBe(0);
    expect(liveCount(effects()[0])).toBe(5);

    // A state that fires no effects plays the clip with none
    state = 'Base Layer.Overview.FromDoc';
    await frame(0.6);
    expect(clips.spawned).toHaveLength(0);
  });

  it("runs a looping clip's effects on through its wraps, as a state entered once", async () => {
    clips.effects.set('looping', { effect: looping, resources });
    await frame(0);
    const fx = effects().find((effect) => effect.effect === looping)!;
    // Playback crosses the 3 s clip's end: the playhead wraps, the played time runs on
    let t = 0;
    while (t + STEP <= 3.5) await frame((t += STEP));
    expect(playback.current!.time).toBeLessThan(0.6);
    expect(effects()).toContain(fx);
    expect(fx.time).toBeCloseTo(t, 2);
    // Still emitting at its steady rate, not restarted at the wrap
    expect(liveCount(fx)).toBe(10);

    // A seek is a fresh start of the clip: the effects re-simulate from there
    await frame(0.25);
    expect(liveCount(fx)).toBe(2);
  });

  it("places a stationary effect at its clip's start pose, however late it spawns", async () => {
    clips.effects.delete('burning');
    clipIndex = 1;
    await frame(0);
    // The effect arrives two seconds in, the live hand 3 m up by then
    skeleton.worldMatrices!.set(mat4.fromTranslation(mat4.create(), [0, 3, 0]), 16);
    clips.effects.set('burning', { effect: burning, resources });
    await frame(2);
    const spawned = world.getEntityById(clips.spawned[0].entity)!;
    const parent = spawned.getComponent<Transform3DComponent>(
      Transform3DComponent.componentName,
    ).parentMatrix!;
    expect([parent[12], parent[13], parent[14]]).toEqual([5, 1, 1]);
  });

  it('emits world particles along the past path of a carried effect that spawns late', async () => {
    const trail = effect(
      system({
        simulationSpace: 'world',
        duration: 5,
        startLifetime: { kind: 'const', value: 5 },
        emission: {
          rateOverTime: { kind: 'const', value: 10 },
          rateOverDistance: { kind: 'const', value: 0 },
          bursts: [],
        },
      }),
    );
    clips.effects.delete('burning');
    clips.byClip = new Map([
      [
        'idle',
        [
          {
            name: 'Base Layer.Overview.Idle',
            triggers: [trigger({ effect: 'trail', finishOnExit: false })],
          },
        ],
      ],
    ]);
    clipIndex = 1;
    await frame(0);
    clips.effects.set('trail', { effect: trail, resources });
    await frame(2);
    const [fx] = effects();
    expect(fx.emitter!.segments).toEqual([{ from: 0, clip: 1, played: 0, loop: true, speed: 1 }]);
    const batch = world
      .getEntityById(clips.spawned[0].entity)!
      .getComponent<ParticleRenderComponent>(ParticleRenderComponent.componentName).batches[0];
    const ys = Array.from(
      { length: batch.count },
      (_, i) => batch.instances[i * PARTICLE_INSTANCE_FLOATS + PARTICLE_INSTANCE.position + 1],
    );
    // The hand rose 1 m a second from 1 m: born between 1 m and 3 m, not all at 3 m
    expect(batch.count).toBeGreaterThanOrEqual(19);
    expect(Math.min(...ys)).toBeLessThan(1.2);
    expect(Math.max(...ys)).toBeGreaterThan(2.8);

    // Handed over to another clip, its path goes on through that clip's poses
    clipIndex = 0;
    await frame(0);
    expect(fx.emitter!.segments[1]).toEqual({
      from: fx.time,
      clip: 0,
      played: 0,
      loop: true,
      speed: 1,
    });
  });

  it('restarts from nothing on request, and hides with its host', async () => {
    clips.effects.set('looping', { effect: looping, resources });
    await frame(0);
    clipIndex = 1;
    await frame(0.1);
    // The looping leftover and the new clip's effect; the finishing one went with its clip
    expect(effects()).toHaveLength(2);
    clips.restart = true;
    await frame(0.1);
    expect(clips.leftovers).toHaveLength(0);
    expect(effects()).toHaveLength(1);

    const hostRender = world.createComponent(MeshRenderComponent, {
      visible: false,
    }) as MeshRenderComponent;
    host.addComponent(hostRender);
    await frame(0.2);
    const effect = world.getEntityById(clips.spawned[0].entity)!;
    expect(isDrawn(world, effect)).toBe(false);
    hostRender.visible = true;
    await frame(0.3);
    expect(isDrawn(world, effect)).toBe(true);
  });

  it('distinguishes finishOnTransition (stops on fade start) from finishOnExit (waits for exit)', async () => {
    const program = compileAnimGraph({
      name: 'ui_transitions',
      params: { go: { type: 'trigger', default: false } },
      root: {
        kind: 'stateMachine',
        entry: 'Overview',
        states: {
          Overview: { kind: 'clip', clip: 'entrance', loop: true },
          Idle: { kind: 'clip', clip: 'idle', loop: true },
        },
        transitions: [
          { from: 'Overview', to: 'Idle', when: [{ trigger: 'go' }], duration: 0.4 },
        ],
      },
    });
    const graph = new AnimGraphInstance(program);
    playback.graph = graph;
    clips.effects.set('looping', { effect: looping, resources });
    clips.byClip = new Map([
      [
        'entrance',
        [
          {
            name: 'Overview',
            triggers: [
              trigger({ effect: 'burning', finishOnExit: false, finishOnTransition: true }),
              trigger({ effect: 'looping', finishOnExit: true, finishOnTransition: false }),
            ],
          },
        ],
      ],
      ['idle', []],
    ]);

    const clipByName = (name: string) => model.animations!.find((a) => a.name === name);

    // Frame 0: in Overview state, both effects spawn
    graph.advance(0, clipByName);
    playback.current = graph.current(clipByName);
    await world.updateRender(STEP);
    expect(effects()).toHaveLength(2);
    const transEntity = clips.spawned[0].entity;
    const exitEntity = clips.spawned[1].entity;

    // Trigger crossfade from Overview -> Idle (duration = 0.4s)
    graph.trigger('go');
    graph.advance(0.1, clipByName);
    playback.current = graph.current(clipByName);
    await world.updateRender(STEP);
    // finishOnTransition stops immediately when transition begins; finishOnExit survives the crossfade
    expect(world.getEntityById(transEntity)).toBeUndefined();
    expect(world.getEntityById(exitEntity)).toBeDefined();
    expect(clips.exiting).toHaveLength(1);

    // Advance past transition duration (0.4s): Overview has finished exiting
    graph.advance(0.45, clipByName);
    playback.current = graph.current(clipByName);
    await world.updateRender(STEP);
    expect(world.getEntityById(exitEntity)).toBeUndefined();
    expect(clips.exiting).toHaveLength(0);
  });

  it('preserves skill:* and *:playVfx:* entity VFX timeline events across restart, clip change, and rewind', async () => {
    const vfx = world.createComponent(EntityRenderVfxComponent, {
      clock: { kind: 'clip', host: host.id },
    }) as EntityRenderVfxComponent;
    host.addComponent(vfx);
    world.addEntity(host);

    vfx.timeline.push(
      { kind: 'play', name: 'skill_dissolve', at: 0.2, helper: -1, force: false, owner: 'skill:ult' },
      { kind: 'play', name: 'particle_vfx', at: 0.3, helper: -1, force: false, owner: '99:playVfx:0' },
      { kind: 'play', name: 'clip_dissolve', at: 0.1, helper: -1, force: false, owner: 'clip_owned' },
    );

    const entranceClip = model.animations![0] as unknown as AnimPlayback['clip'];
    const idleClip = model.animations![1] as unknown as AnimPlayback['clip'];

    // 1. Restart
    playback.current = { clip: entranceClip, time: 0.5, elapsed: 0.5, loop: true, speed: 1, state: 'Overview' };
    clips.restart = true;
    await world.updateRender(STEP);
    expect(vfx.timeline.some((e) => e.owner === 'skill:ult' && e.at === 0.2)).toBe(true);
    expect(vfx.timeline.some((e) => e.owner === '99:playVfx:0' && e.at === 0.3)).toBe(true);
    expect(vfx.timeline.some((e) => e.owner === 'clip_owned')).toBe(false);

    // 2. Clip change (entrance -> idle)
    playback.current = { clip: idleClip, time: 0.4, elapsed: 0.4, loop: true, speed: 1, state: 'Idle' };
    await world.updateRender(STEP);
    expect(vfx.timeline.some((e) => e.owner === 'skill:ult' && e.carriedAt === undefined)).toBe(true);
    expect(vfx.timeline.some((e) => e.owner === '99:playVfx:0' && e.carriedAt === undefined)).toBe(true);

    // 3. Rewind (elapsed jumps backward 0.4 -> 0.1)
    playback.current = { clip: idleClip, time: 0.1, elapsed: 0.1, loop: true, speed: 1, state: 'Idle' };
    await world.updateRender(STEP);
    expect(vfx.timeline.some((e) => e.owner === 'skill:ult')).toBe(true);
    expect(vfx.timeline.some((e) => e.owner === '99:playVfx:0')).toBe(true);
  });
});
