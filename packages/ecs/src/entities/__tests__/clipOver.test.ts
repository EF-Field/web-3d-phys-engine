import { AnimGraphInstance, compileAnimGraph } from '@animation/graph/program';
import { singleClipGraph } from '@animation/graph/singleClip';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import { beforeEach, describe, expect, it } from 'vitest';
import { SkillCastComponent } from '../../components/combat/SkillCastComponent';
import { StateSkillsComponent } from '../../components/combat/StateSkillsComponent';
import { CharacterMovementComponent } from '../../components/movement/CharacterMovementComponent';
import { LocomotionAnimComponent } from '../../components/movement/LocomotionAnimComponent';
import { MoveIntentComponent } from '../../components/movement/MoveIntentComponent';
import { Mesh3DComponent } from '../../components/physics/mesh/Mesh3DComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import type { Entity } from '../../core/ecs/Entity';
import { World } from '../../core/ecs/World';
import { SkeletalAnimationSystem } from '../../systems/animation/SkeletalAnimationSystem';
import { StateSkillSystem } from '../../systems/combat/StateSkillSystem';
import { LocomotionAnimSystem } from '../../systems/movement/LocomotionAnimSystem';
import { testTuning } from '../../systems/movement/__tests__/tuning';
import { playClipOver } from '../clipPlayback';

const ASSET = 'clip_over_host';
const STEP = 0.25;

// A clip of one second holding the node at `x`
const holding = (name: string, x: number) => ({
  name,
  duration: 1,
  channels: [{ node: 0, path: 'translation', sampler: 0 }],
  samplers: [
    {
      input: new Float32Array([0, 1]),
      output: new Float32Array([x, 0, 0, x, 0, 0]),
      interpolation: 'LINEAR',
    },
  ],
  parameters: [],
  objects: { activation: [], blendShapes: [] },
  events: [],
});

describe('a clip played over a character’s locomotion', () => {
  let world: World;
  let host: Entity;
  let anim: AnimGraphComponent;
  let intent: MoveIntentComponent;
  let cast: SkillCastComponent;
  let skeleton: SkeletonComponent;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new LocomotionAnimSystem());
    world.addSystem(new SkeletalAnimationSystem());
    world.addSystem(new StateSkillSystem());
    const model = {
      nodes: [
        {
          name: 'root',
          children: [],
          translation: [0, 0, 0],
          rotation: [0, 0, 0, 1],
          scale: [1, 1, 1],
        },
      ],
      roots: [0],
      instances: [],
      meshes: [],
      skins: [],
      animations: [holding('idle', 0), holding('run', 5), holding('wave', 10)],
    } as unknown as GLTFModel;
    assetRegistry.register<'gltf'>(ASSET, model as never, {
      type: 'gltf',
      memorySize: 1,
      dependencies: [],
    });
    anim = world.createComponent(AnimGraphComponent, {}) as AnimGraphComponent;
    anim.graph = new AnimGraphInstance(
      compileAnimGraph({
        name: 'locomotion',
        params: { moving: { type: 'bool' } },
        root: {
          kind: 'stateMachine',
          entry: 'idle',
          states: {
            idle: { kind: 'clip', clip: 'idle', loop: true },
            run: { kind: 'clip', clip: 'run', loop: true },
          },
          transitions: [
            {
              from: 'idle',
              to: 'run',
              duration: 0,
              when: [{ param: 'moving', op: '==', value: true }],
            },
          ],
        },
      }),
    );
    intent = world.createComponent(MoveIntentComponent, {}) as MoveIntentComponent;
    cast = world.createComponent(SkillCastComponent, {}) as SkillCastComponent;
    skeleton = world.createComponent(SkeletonComponent, {}) as SkeletonComponent;
    const skills = world.createComponent(StateSkillsComponent, {
      byState: {},
      byClip: { wave: [{ from: 0, to: 1, speed: 1, offset: 0, skill: 'greet' }] },
    });
    host = world.createEntity('object');
    for (const component of [
      anim,
      intent,
      cast,
      skeleton,
      skills,
      world.createComponent(Mesh3DComponent, {
        descriptor: { type: 'gltf', primitiveType: 'triangle-list', assetId: ASSET },
      }),
      world.createComponent(CharacterMovementComponent, { tuning: testTuning() }),
      world.createComponent(LocomotionAnimComponent, { params: { moving: 'moving' } }),
    ]) {
      host.addComponent(component);
    }
    world.addEntity(host);
  });

  const wave = (loop: boolean) =>
    playClipOver(host, singleClipGraph('wave', { loop }), { clip: 'wave', state: undefined, loop });
  const frames = async (count: number) => {
    for (let i = 0; i < count; i++) await world.updateRender(STEP);
  };
  const x = () => skeleton.translations![0];

  it('eases in, plays once and gives the pose back to the locomotion', async () => {
    await frames(1);
    expect(wave(false)).toBe(true);
    await world.updateRender(0.01);
    expect(x()).toBeLessThan(5);
    await frames(3);
    expect(x()).toBeCloseTo(10, 4);
    await frames(4);
    expect(anim.over).toBeUndefined();
    expect(anim.pick).toBeUndefined();
    expect(anim.graph!.state).toBe('idle');
    expect(x()).toBeCloseTo(0, 4);
  });

  it('loops until the character is asked to move, which the locomotion takes that frame', async () => {
    wave(true);
    await frames(12);
    expect(anim.over).toBeDefined();
    intent.direction[1] = 1;
    await frames(1);
    expect(anim.over).toBeUndefined();
    expect(anim.graph!.state).toBe('run');
    expect(wave(true)).toBe(false);
  });

  it('shows the clip’s skill without the character acting on it', async () => {
    wave(false);
    await frames(1);
    expect(cast.skill).toBe('greet');
    expect(cast.acting).toBeUndefined();
    cast.begin('greet');
    expect(cast.acting).toBe('greet');
  });
});
