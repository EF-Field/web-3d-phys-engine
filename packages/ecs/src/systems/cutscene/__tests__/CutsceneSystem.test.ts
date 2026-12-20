import { mat4, quat } from 'gl-matrix';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CutsceneSources } from '@animation/cutscene/sources';
import type { Cutscene, CutsceneActor } from '@animation/cutscene/types';
import { AnimGraphInstance, compileAnimGraph } from '@animation/graph/program';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import {
  CutsceneComponent,
  type CutsceneSoundtrack,
} from '../../../components/cutscene/CutsceneComponent';
import { CharacterMovementComponent } from '../../../components/movement/CharacterMovementComponent';
import { Mesh3DComponent } from '../../../components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { ActiveCameraTag } from '../../../components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '../../../components/rendering/camera/Camera3DComponent';
import { AnimGraphComponent } from '../../../components/rendering/AnimGraphComponent';
import { LightSource3DComponent } from '../../../components/rendering/LightSource3DComponent';
import { EntityRenderVfxComponent } from '../../../components/rendering/EntityRenderVfxComponent';
import { ParticleEffectComponent } from '../../../components/rendering/ParticleEffectComponent';
import { ParticleRenderComponent } from '../../../components/rendering/ParticleRenderComponent';
import { ClipEffectsComponent } from '../../../components/rendering/ClipEffectsComponent';
import { RootFrameComponent } from '../../../components/rendering/RootFrameComponent';
import { SequenceComponent } from '../../../components/rendering/SequenceComponent';
import { SkeletonComponent } from '../../../components/rendering/SkeletonComponent';
import { SocketComponent } from '../../../components/rendering/SocketComponent';
import { MeshRenderComponent } from '../../../components/rendering/render/MeshRenderComponent';
import { SystemPriorities } from '../../../constants/systemPriorities';
import type { Entity } from '../../../core/ecs/Entity';
import { System } from '../../../core/ecs/System';
import { World } from '../../../core/ecs/World';
import { endCutscene, playCutscene, type PlayCutsceneProps } from '../../../entities/cutscene';
import { SkeletalAnimationSystem } from '../../animation/SkeletalAnimationSystem';
import { SkeletonPoseSystem } from '../../animation/SkeletonPoseSystem';
import { SocketSystem } from '../../animation/SocketSystem';
import { RootFrameSystem } from '../../movement/RootFrameSystem';
import { SequenceCameraSystem } from '../../rendering/SequenceCameraSystem';
import { ParticleSimulationSystem } from '../../rendering/ParticleSimulationSystem';
import { effect, resources, system } from '../../rendering/particles/__tests__/fixtures';
import { CutsceneSystem } from '../CutsceneSystem';

const ASSET = 'cutscene_actor';
const none = { kind: 'const' as const, value: 0 };
const one = { time: 0, count: { kind: 'const' as const, value: 1 }, cycles: 1 };
const burst = {
  rateOverTime: none,
  rateOverDistance: none,
  bursts: [{ ...one, interval: 0.1, probability: 1 }],
};
const STEP = 0.125;

const ramp = (from: number, to: number) => ({
  input: Float32Array.of(0, 4),
  output: Float32Array.of(from, 0, 0, to, 0, 0),
  interpolation: 'LINEAR' as const,
});

// Moves the hand from x = 0 by 1 a second, and, where `carried`, the body from 2 on as fast
function moving(name: string, carried: boolean) {
  return {
    name,
    duration: 4,
    channels: [{ node: 1, path: 'translation', sampler: 0 }],
    samplers: [ramp(0, 4)],
    parameters: [],
    objects: { activation: [], blendShapes: [] },
    events: [],
    ...(carried && {
      frame: {
        translation: ramp(2, 6),
        rotation: {
          input: Float32Array.of(0),
          output: Float32Array.of(0, 0, 0, 1),
          interpolation: 'LINEAR' as const,
        },
      },
    }),
  };
}

const node = (name: string, children: number[]) => ({
  name,
  children,
  translation: [0, 0, 0],
  rotation: [0, 0, 0, 1],
  scale: [1, 1, 1],
});

// Stands in for the viewer's camera controller, which places the camera every frame
class ViewerCamera extends System {
  constructor() {
    super('ViewerCamera', SystemPriorities.FOLLOW_CAMERA, 'render');
  }
  update(): void {
    for (const entity of this.world.getEntitiesWithComponents([ActiveCameraTag])) {
      entity.tryGetComponent(Transform3DComponent)!.setPosition([0, 0, -10]);
      entity.tryGetComponent(Camera3DComponent)!.setTarget([0, 0, 0]);
    }
  }
}

const actor = (id: string, patch: Partial<CutsceneActor> = {}): CutsceneActor => ({
  id,
  kind: 'character',
  asset: id,
  place: { position: [0, 0, 0], yaw: 0 },
  placement: 'staged',
  body: [{ source: 'act', start: 0, in: 0, out: 4 }],
  face: [],
  lip: [],
  ...patch,
});

const scene = (patch: Partial<Cutscene> = {}): Cutscene => ({
  format: 1,
  id: 'test',
  name: 'Test',
  duration: 3,
  origin: { position: [10, 0, 0], yaw: 0 },
  actors: [
    actor('a'),
    actor('b', {
      place: { position: [0, 0, 5], yaw: 90 },
      visible: [{ start: 1, duration: 1 }],
    }),
  ],
  shots: [
    { source: 'near', start: 0, in: 0, out: 1 },
    { source: 'far', start: 1, in: 0, out: 1, blendIn: 0.5 },
  ],
  sounds: [],
  lines: [],
  screen: [{ kind: 'fade', start: 0, duration: 2, color: [0, 0, 0], from: 1, to: 0 }],
  ...patch,
});

const sources: CutsceneSources = {
  clip: (_, source) => source,
  camera: (source) => (time, out) => {
    out.position[0] = time;
    out.position[1] = source === 'near' ? 1 : 2;
    out.position[2] = 0;
    quat.identity(out.rotation);
    out.fov = source === 'near' ? 20 : 40;
    if (source === 'near') out.focus = { distance: 3, aperture: 2, focalLength: 50 };
  },
  facial: () => undefined,
  sound: () => undefined,
};

describe('a cutscene', () => {
  let world: World;
  let cast: Map<string, Entity>;
  let camera: Entity;

  const character = (): Entity => {
    const entity = world.createEntity('object');
    entity.addComponent(
      world.createComponent(Mesh3DComponent, {
        descriptor: { type: 'gltf', primitiveType: 'triangle-list', assetId: ASSET },
      }),
    );
    entity.addComponent(
      world.createComponent(Transform3DComponent, { position: [7, 0, 0], scale: [3, 3, 3] }),
    );
    entity.addComponent(world.createComponent(SkeletonComponent, {}));
    entity.addComponent(world.createComponent(MeshRenderComponent, {}));
    entity.addComponent(
      world.createComponent(AnimGraphComponent, {
        graph: new AnimGraphInstance(
          compileAnimGraph({ name: 'idle', root: { kind: 'clip', clip: 'idle' } }),
        ),
      }),
    );
    world.addEntity(entity);
    return entity;
  };

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    for (const system of [
      new CutsceneSystem(),
      new SkeletalAnimationSystem(),
      new RootFrameSystem(),
      new SkeletonPoseSystem(),
      new ViewerCamera(),
      new SequenceCameraSystem(),
      new SocketSystem(),
    ]) {
      world.addSystem(system);
    }
    assetRegistry.register<'gltf'>(
      ASSET,
      {
        nodes: [node('root', [1]), node('hand', [])],
        roots: [0],
        instances: [],
        meshes: [],
        skins: [],
        animations: [moving('act', true), moving('idle', false)],
      } as never,
      { type: 'gltf', memorySize: 1, dependencies: [] },
    );
    cast = new Map([
      ['a', character()],
      ['b', character()],
    ]);
    camera = world.createEntity('camera');
    camera.addComponent(world.createComponent(Transform3DComponent, { position: [0, 0, -10] }));
    camera.addComponent(world.createComponent(Camera3DComponent, { fov: 50 }));
    camera.addComponent(world.createComponent(ActiveCameraTag, {}));
    world.addEntity(camera);
  });

  const play = (patch: Partial<PlayCutsceneProps> = {}) =>
    playCutscene(world, { cutscene: scene(), sources, cast, ...patch });
  const clock = (entity: Entity) => entity.tryGetComponent(CutsceneComponent)!;
  const frames = async (count: number) => {
    for (let k = 0; k < count; k++) await world.updateRender(STEP);
  };
  const worldOf = (entity: Entity) =>
    Array.from(entity.tryGetComponent(Transform3DComponent)!.getWorldMatrix(mat4.create()));

  // Everything the cutscene has a say in
  const picture = () => {
    const lens = camera.tryGetComponent(Camera3DComponent)!;
    return {
      actors: [...cast.values()].map((entity) => ({
        world: worldOf(entity),
        pose: Array.from(entity.tryGetComponent(SkeletonComponent)!.worldMatrices!),
        seen: entity.tryGetComponent(MeshRenderComponent)!.visible,
        components: [...entity.components.keys()].sort(),
      })),
      view: [...camera.tryGetComponent(Transform3DComponent)!.position],
      target: [...lens.target],
      up: [...lens.up],
      fov: lens.fov,
      focus: lens.focus,
      cover: lens.cover,
    };
  };

  it('stands two actors where their clips say, sees them in their spans, and starts at 0', async () => {
    const playing = play();
    await frames(1);
    expect(clock(playing).time).toBe(0);
    const [a, b] = [...cast.values()];
    expect(worldOf(a).slice(12, 15)).toEqual([12, 0, 0]);
    expect(b.tryGetComponent(MeshRenderComponent)!.visible).toBe(false);
    await frames(8);
    expect(clock(playing).time).toBe(1);
    expect(worldOf(a)[12]).toBeCloseTo(13);
    // Turned a quarter about +y, its x goes along -z
    expect(worldOf(b)[12]).toBeCloseTo(10);
    expect(worldOf(b)[14]).toBeCloseTo(2);
    expect(b.tryGetComponent(MeshRenderComponent)!.visible).toBe(true);
    expect(a.tryGetComponent(SkeletonComponent)!.translations![3]).toBeCloseTo(1);
  });

  it('gives one picture for one time, however it came to it', async () => {
    const playing = play({ hold: true });
    const seen: ReturnType<typeof picture>[] = [];
    for (let k = 0; k <= 24; k++) {
      await frames(1);
      seen.push(picture());
    }
    clock(playing).playing = false;
    for (const k of [20, 3, 9, 9, 24, 0, 12]) {
      clock(playing).seek(k * STEP);
      await frames(1);
      expect(picture()).toEqual(seen[k]);
      await frames(1);
      expect(picture()).toEqual(seen[k]);
    }
    // And plays on from a seek as it would have
    clock(playing).seek(5 * STEP);
    clock(playing).playing = true;
    await frames(4);
    expect(picture()).toEqual(seen[8]);
  });

  it('shows its shots, blended, with their focus, and gives a gap back', async () => {
    const shots = [...scene().shots, { source: 'near', start: 2.5, in: 0, out: 0.5 }];
    const playing = play({ cutscene: scene({ shots }), playing: false, unitsPerMetre: 2 });
    const lens = camera.tryGetComponent(Camera3DComponent)!;
    const at = async (t: number) => {
      clock(playing).seek(t);
      await frames(1);
      return [...camera.tryGetComponent(Transform3DComponent)!.position];
    };
    expect(await at(0.5)).toEqual([21, 2, 0]);
    expect(lens.fov).toBe(20);
    expect(lens.focus?.distance).toBe(6);
    expect(lens.cover?.fade).toBeCloseTo(0.75);
    // Halfway from the near shot, held at its end, to the far one
    expect(await at(1.25)).toEqual([expect.closeTo(21.25), expect.closeTo(3), expect.closeTo(0)]);
    expect(lens.fov).toBeCloseTo(30);
    expect(lens.focus).toBeUndefined();
    expect(await at(2.25)).toEqual([0, 0, -10]);
    expect(lens.fov).toBe(50);
    expect(await at(2.5)).toEqual([20, 2, 0]);
  });

  it.each(['its end', 'a skip'])('puts everything back at %s', async (how) => {
    const bystander = character();
    for (const entity of [...cast.values(), bystander]) {
      entity.tryGetComponent(AnimGraphComponent)!.playing = false;
    }
    cast.get('b')!.tryGetComponent(MeshRenderComponent)!.visible = false;
    const home = world.createComponent(RootFrameComponent, {}) as RootFrameComponent;
    home.home.position[0] = -4;
    cast.get('a')!.addComponent(home);
    await frames(1);
    const before = picture();
    const graph = cast.get('a')!.tryGetComponent(AnimGraphComponent)!.graph;

    const playing = play({ hidden: [bystander] });
    await frames(3);
    expect(picture()).not.toEqual(before);
    expect(bystander.tryGetComponent(MeshRenderComponent)!.visible).toBe(false);
    if (how === 'a skip') {
      endCutscene(world, playing);
      await frames(1);
    } else {
      await frames(23);
    }
    expect(world.getEntitiesWithComponents([CutsceneComponent])).toHaveLength(0);
    expect(picture()).toEqual(before);
    expect(bystander.tryGetComponent(MeshRenderComponent)!.visible).toBe(true);
    expect(cast.get('a')!.tryGetComponent(AnimGraphComponent)!.graph).toBe(graph);
    expect(cast.get('a')!.tryGetComponent(RootFrameComponent)).toBe(home);
  });

  it('carries an actor on a node of another, and lets it go', async () => {
    const carried = actor('b', { carriedBy: { actor: 'a', node: 'hand' }, body: [] });
    const playing = play({ cutscene: scene({ actors: [actor('a'), carried] }), unitsPerMetre: 2 });
    await frames(9);
    // Origin 10, body carried to 3 and hand out to 1, in metres
    expect(worldOf(cast.get('b')!).slice(12, 15)).toEqual([expect.closeTo(28), 0, 0]);
    endCutscene(world, playing);
    expect(cast.get('b')!.tryGetComponent(SocketComponent)).toBeUndefined();
    expect(worldOf(cast.get('b')!)[12]).toBe(7);
  });

  it("carries a prop off its node, by the node's own axes", async () => {
    const offset = { position: [0, 1, 0], rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2] };
    const prop = actor('b', {
      kind: 'prop',
      carriedBy: { actor: 'a', node: 'hand', offset } as CutsceneActor['carriedBy'],
      body: [],
    });
    play({ cutscene: scene({ actors: [actor('a'), prop] }), unitsPerMetre: 2 });
    await frames(9);
    const at = worldOf(cast.get('b')!);
    expect(at.slice(12, 15)).toEqual([expect.closeTo(28), expect.closeTo(2), 0]);
    // Its x axis along the node's y
    expect(at.slice(0, 3)).toEqual([expect.closeTo(0), expect.closeTo(2), 0]);
  });

  it('shines its own lights in their spans, by their dimmers, in its own frame', async () => {
    const lamp = world.createEntity('object');
    lamp.addComponent(world.createComponent(Transform3DComponent, { position: [1, 0, 0] }));
    lamp.addComponent(world.createComponent(LightSource3DComponent, {}));
    world.addEntity(lamp);
    const light = {
      source: 'key',
      visible: [{ start: 1, duration: 1 }],
      dimmer: { start: 1, sampleRate: 2, values: [1, 0] },
    };
    const lights = new Map([['key', lamp]]);
    const playing = play({ cutscene: scene({ lights: [light] }), lights, unitsPerMetre: 2 });
    const weightAt = async (time: number) => {
      clock(playing).seek(time);
      await frames(1);
      return lamp.tryGetComponent(LightSource3DComponent)!.weight;
    };
    expect(await weightAt(0.5)).toBe(0);
    expect(await weightAt(1)).toBe(1);
    expect(await weightAt(1.25)).toBe(0.5);
    expect(worldOf(lamp)[12]).toBe(22);
    expect(await weightAt(2.5)).toBe(0);
  });

  it('moves a light along its path, and puts it back', async () => {
    const lamp = world.createEntity('object');
    lamp.addComponent(world.createComponent(Transform3DComponent, { position: [1, 0, 0] }));
    lamp.addComponent(world.createComponent(LightSource3DComponent, {}));
    world.addEntity(lamp);
    const path = { start: 1, sampleRate: 2, positions: [0, 1, 2, 4, 1, 0] };
    const lights = new Map([['key', lamp]]);
    const playing = play({ cutscene: scene({ lights: [{ source: 'key', path }] }), lights });
    const placeAt = async (time: number) => {
      clock(playing).seek(time);
      await frames(1);
      return [...lamp.tryGetComponent(Transform3DComponent)!.position];
    };
    expect(await placeAt(0)).toEqual([0, 1, 2]);
    expect(await placeAt(1.25)).toEqual([2, 1, 1]);
    expect(await placeAt(3)).toEqual([4, 1, 0]);
    endCutscene(world, playing);
    expect([...lamp.tryGetComponent(Transform3DComponent)!.position]).toEqual([1, 0, 0]);
  });

  it('drops the effects left from before it, and its own at its end', () => {
    const actorA = cast.get('a')!;
    actorA.addComponent(world.createComponent(ClipEffectsComponent, { byClip: new Map() }));
    const effects = actorA.tryGetComponent(ClipEffectsComponent)!;
    const playing = play();
    expect(effects.restart).toBe(true);
    effects.restart = false;
    endCutscene(world, playing);
    expect(effects.restart).toBe(true);
  });

  it('speaks a voice from before the loop once, one in it every round', async () => {
    const voice = (source: string, start: number) => ({
      source,
      start,
      in: 0,
      out: 1,
      bus: 'voice' as const,
      actor: 'a',
    });
    const playing = play({
      cutscene: scene({
        loop: { start: 1, duration: 2 },
        sounds: [voice('said', 0.5), voice('again', 2)],
      }),
    });
    const { run } = clock(playing).players.find(({ actor }) => actor.id === 'a')!;
    const spoken = () => run.lipItems?.map(({ source, start }) => [source, start]);
    await frames(20);
    expect(spoken()).toBeUndefined();
    await frames(10);
    expect(clock(playing).rounds).toBe(1);
    expect(spoken()).toEqual([['again', 2]]);
    clock(playing).seek(1.2);
    await frames(1);
    expect(spoken()).toBeUndefined();
  });

  it('sees as far as its shots do, and gives the camera its own reach back', async () => {
    const playing = play({ cutscene: scene({ farPlane: 1000 }) });
    const camera = world
      .getEntitiesWithComponents([Camera3DComponent])[0]
      .tryGetComponent(Camera3DComponent)!;
    const own = camera.far;
    await frames(2);
    expect(camera.far).toBe(1000 * clock(playing).unitsPerMetre);
    endCutscene(world, playing);
    await frames(1);
    expect(camera.far).toBe(own);
  });

  it('goes round in its loop, as a seek there would show it, until it is skipped', async () => {
    const cutscene = scene({ loop: { start: 1, duration: 2 } });
    const soundtrack = {
      play: vi.fn<CutsceneSoundtrack['play']>(),
      stop: vi.fn(),
      now: () => undefined,
    };
    const playing = play({ cutscene, soundtrack });
    const seen: ReturnType<typeof picture>[] = [];
    for (let k = 0; k < 24; k++) {
      await frames(1);
      seen.push(picture());
    }
    expect(soundtrack.play).toHaveBeenCalledTimes(1);
    for (let k = 0; k < 40; k++) {
      await frames(1);
      expect(clock(playing).time).toBe(1 + (k % 16) * STEP);
      expect(picture()).toEqual(seen[8 + (k % 16)]);
    }
    // The soundtrack goes round by itself, what rings on not cut off
    expect(soundtrack.play).toHaveBeenCalledTimes(1);
    expect(soundtrack.play.mock.lastCall!.slice(1)).toEqual([0, 1, true]);
    // Paused in a later round, it is told to go on from there, the rounds counted
    clock(playing).playing = false;
    await frames(1);
    clock(playing).playing = true;
    await frames(1);
    expect(soundtrack.play.mock.lastCall![1]).toBe(clock(playing).time + clock(playing).rounds * 2);
    // Sought to its very end, it goes round from there too
    clock(playing).seek(3);
    await frames(2);
    expect(clock(playing).time).toBe(1 + STEP);
  });

  it('plays an effect from where it comes into view, on the place of its node', async () => {
    const effect = world.createEntity('effect');
    effect.addComponent(world.createComponent(Transform3DComponent, { position: [0, 0, 0] }));
    effect.addComponent(
      world.createComponent(ParticleEffectComponent, {
        effect: {} as never,
        resources: {} as never,
        clock: { kind: 'free' },
      }),
    );
    world.addEntity(effect);
    cast.set('sparks', effect);
    const sparks = actor('sparks', {
      kind: 'effect',
      body: [],
      carriedBy: { actor: 'a', node: 'hand', rotation: false },
      visible: [
        { start: 0.5, duration: 1, in: 0.25 },
        { start: 2, duration: 1, speed: 0.5 },
      ],
    });
    const playing = play({
      cutscene: scene({
        actors: [actor('a', { place: { position: [0, 0, 0], yaw: 90 } }), sparks],
      }),
      playing: false,
    });
    const at = async (t: number) => {
      clock(playing).seek(t);
      await frames(1);
      return effect.tryGetComponent(ParticleEffectComponent)!.elapsed;
    };
    expect(await at(1)).toBe(0.75);
    expect(await at(1.75)).toBe(0.75);
    expect(await at(2.5)).toBe(0.25);
    expect(effect.tryGetComponent(SocketComponent)!.follow).toEqual({
      rotation: false,
      scale: false,
      offset: [0, 0, 0],
    });
  });

  it('starts an effect on its place, wherever it was simulated waiting', async () => {
    const fx = effect(system({ simulationSpace: 'world', emission: burst }));
    const sparks = world.createEntity('effect');
    sparks.addComponent(world.createComponent(Transform3DComponent, { position: [0, 0, 0] }));
    sparks.addComponent(world.createComponent(ParticleRenderComponent, undefined as never));
    sparks.addComponent(
      world.createComponent(ParticleEffectComponent, {
        effect: fx,
        resources,
        clock: { kind: 'free', paused: true },
      }),
    );
    world.addEntity(sparks);
    const particles = new ParticleSimulationSystem();
    world.addSystem(particles);
    cast.set('sparks', sparks);
    const place = { position: [1, 0, 0] as [number, number, number], yaw: 0 };
    const playing = play({
      cutscene: scene({ actors: [actor('sparks', { kind: 'effect', body: [], place })] }),
      playing: false,
    });
    // The rest of the frame it was taken over in
    particles.update(STEP);
    clock(playing).seek(1);
    await frames(1);
    const { instances } = sparks.tryGetComponent(ParticleRenderComponent)!.batches[0];
    expect(instances[0]).toBeCloseTo(11, 4);
  });

  it('puts its looks on an actor by its own time, and takes them off', async () => {
    const worn = cast.get('a')!;
    const vfx = world.createComponent(EntityRenderVfxComponent, {
      clock: { kind: 'clip', host: worn.id },
    }) as EntityRenderVfxComponent;
    vfx.play('before', 0);
    worn.addComponent(vfx);
    const looks = [
      { effect: 'dissolve', start: 0.5, duration: 1 },
      { effect: 'tint', on: 'hand', start: 1, duration: 0.5 },
    ];
    const playing = play({ cutscene: scene({ actors: [actor('a', { looks })] }), playing: false });
    clock(playing).seek(1.25);
    await frames(1);
    expect(vfx.elapsed).toBe(1.25);
    expect(vfx.clock).toEqual({ kind: 'free', paused: true });
    expect(vfx.events.map(({ name, kind, at, helper }) => [name, kind, at, helper])).toEqual([
      ['dissolve', 'play', 0.5, -1],
      ['dissolve', 'stop', 1.5, -1],
      ['tint', 'play', 1, 1],
      ['tint', 'stop', 1.5, 1],
    ]);
    endCutscene(world, playing);
    expect(vfx.events.map(({ name }) => name)).toEqual(['before']);
    expect(vfx.clock).toEqual({ kind: 'clip', host: worn.id });
  });

  it('refuses what it cannot play, touching nothing', () => {
    const lost = actor('b', { carriedBy: { actor: 'a', node: 'tail' } });
    expect(() => play({ cutscene: scene({ actors: [actor('a'), lost] }) })).toThrow('tail of a');
    cast.get('b')!.addComponent(world.createComponent(CharacterMovementComponent, {} as never));
    expect(() => play()).toThrow('b is under control');
    expect(cast.get('a')!.tryGetComponent(SequenceComponent)).toBeUndefined();
  });

  it('leaves out an actor removed while it plays, and ends another cutscene for its own', async () => {
    play();
    await frames(2);
    world.removeEntity(cast.get('b')!);
    cast.delete('b');
    await frames(2);
    const second = play();
    expect(world.getEntitiesWithComponents([CutsceneComponent])).toEqual([second]);
    endCutscene(world, second);
    expect(worldOf(cast.get('a')!)[12]).toBe(7);
  });

  it('runs by its soundtrack, told of every start, seek, stop and change of speed', async () => {
    let heard: number | undefined;
    const soundtrack = {
      play: vi.fn<CutsceneSoundtrack['play']>(),
      stop: vi.fn(),
      now: () => heard,
    };
    const playing = play({ soundtrack });
    const told = () => soundtrack.play.mock.lastCall!.slice(1, 3);
    await frames(1);
    expect(told()).toEqual([0, 1]);
    heard = 0.3;
    await frames(1);
    expect(clock(playing).time).toBe(0.3);
    heard = undefined;
    await frames(1);
    expect(clock(playing).time).toBeCloseTo(0.3 + STEP);
    clock(playing).seek(2);
    await frames(1);
    expect(told()).toEqual([2, 1]);
    world.setTimeScale(0.5);
    await frames(1);
    expect(told()[1]).toBe(0.5);
    expect(soundtrack.play).toHaveBeenCalledTimes(3);
    world.setTimeStopped(true);
    await frames(2);
    expect(soundtrack.stop).toHaveBeenCalledTimes(1);
    world.setTimeStopped(false);
    await frames(1);
    expect(soundtrack.play).toHaveBeenCalledTimes(4);
    endCutscene(world, playing);
    expect(soundtrack.stop).toHaveBeenCalledTimes(2);
  });
});
