import { mat4, quat, vec3 } from 'gl-matrix';
import { beforeEach, describe, expect, it } from 'vitest';
import { SkillCastComponent } from '../../../components/combat/SkillCastComponent';
import { StateSkillsComponent } from '../../../components/combat/StateSkillsComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { AnimGraphComponent } from '../../../components/rendering/AnimGraphComponent';
import { ActiveCameraTag } from '../../../components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '../../../components/rendering/camera/Camera3DComponent';
import { ParticleEffectComponent } from '../../../components/rendering/ParticleEffectComponent';
import { SkeletonComponent } from '../../../components/rendering/SkeletonComponent';
import {
  type SkillEffectAction,
  type SkillEffectPlacement,
  SkillEffectsComponent,
} from '../../../components/rendering/SkillEffectsComponent';
import { Entity } from '../../../core/ecs/Entity';
import { World } from '../../../core/ecs/World';
import { StateSkillSystem } from '../../combat/StateSkillSystem';
import { ParticleSimulationSystem } from '../../rendering/ParticleSimulationSystem';
import { effect, resources, system } from '../../rendering/particles/__tests__/fixtures';
import { lookRotation, SkillEffectSystem } from '../SkillEffectSystem';
import type { AnimGraphInstance, AnimMachineView } from '@animation/graph/program';

const STEP = 1 / 30;
// Node 1, the hand: a metre up and turned a quarter about y; its mount half a metre along it
const HAND_POSE = mat4.fromRotationTranslation(
  mat4.create(),
  quat.setAxisAngle(quat.create(), [0, 1, 0], Math.PI / 2),
  [0, 1, 0],
);
const HAND_MOUNT = { node: 1, local: mat4.fromTranslation(mat4.create(), [0, 0, 0.5]) };
const ROOT_MOUNT = { node: 0, local: mat4.create() };

function placement(overrides: Partial<SkillEffectPlacement> = {}): SkillEffectPlacement {
  return {
    follow: true,
    mount: HAND_MOUNT,
    unpackPointAfter: 0,
    unpackRotationAfter: 0,
    offset: [0, 0, 0],
    offsetAlong: { kind: 'direction' },
    offsetReversed: false,
    grounded: false,
    rotation: 'mount',
    rotationMount: HAND_MOUNT,
    direction: 'rotationMount',
    directionReversed: false,
    selfRotation: quat.create(),
    scale: [1, 1, 1],
    ...overrides,
  };
}

function action(overrides: Partial<SkillEffectAction> = {}): SkillEffectAction {
  return {
    effect: 'slash',
    start: 2 * STEP,
    end: 6 * STEP,
    placement: placement(),
    release: { byAction: false, interruptTime: 0, unpackPosition: false, unpackRotation: false },
    wornBy: 'host',
    ...overrides,
  };
}

const slash = effect(system({ duration: 1, looping: true }));

describe('SkillEffectSystem', () => {
  let world: World;
  let host: Entity;
  let cast: SkillCastComponent;
  let skills: SkillEffectsComponent;
  let skeleton: SkeletonComponent;

  function setUp(actions: SkillEffectAction[]) {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new SkillEffectSystem());
    world.addSystem(new ParticleSimulationSystem());
    host = world.createEntity('object');
    host.addComponent(world.createComponent(Transform3DComponent, { position: [5, 0, 0] }));
    skeleton = world.createComponent(SkeletonComponent, {}) as SkeletonComponent;
    skeleton.worldMatrices = new Float32Array(32);
    skeleton.worldMatrices.set(mat4.create(), 0);
    skeleton.worldMatrices.set(HAND_POSE, 16);
    host.addComponent(skeleton);
    cast = world.createComponent(SkillCastComponent, {}) as SkillCastComponent;
    host.addComponent(cast);
    skills = world.createComponent(SkillEffectsComponent, {
      bySkill: new Map([['attack', actions]]),
    }) as SkillEffectsComponent;
    skills.effects.set('slash', { effect: slash, resources });
    host.addComponent(skills);
    world.addEntity(host);
  }

  // The cast at `elapsed`, one frame of STEP
  async function at(elapsed: number) {
    cast.elapsed = elapsed;
    await world.updateRender(STEP);
  }

  const effects = () => world.getEntitiesWithComponents([ParticleEffectComponent]);
  const pointOf = (entity: Entity) =>
    mat4.getTranslation(
      vec3.create(),
      entity.getComponent<Transform3DComponent>(Transform3DComponent.componentName).parentMatrix!,
    );

  beforeEach(() => setUp([action()]));

  it('spawns an action’s effect on the frame the cast reaches its start', async () => {
    cast.begin('attack');
    await at(STEP);
    expect(effects()).toHaveLength(0);
    await at(2 * STEP);
    expect(effects()).toHaveLength(1);
    await at(3 * STEP);
    expect(effects()).toHaveLength(1);
  });

  it('places the effect on its mount, offset in the mount’s frame, and follows it', async () => {
    setUp([action({ placement: placement({ offset: [0, 0, 1] }) })]);
    cast.begin('attack');
    await at(2 * STEP);
    const [fx] = effects();
    // The hand turned a quarter about y: its +z is world +x; host at x = 5
    expect([...pointOf(fx)].map((v) => +v.toFixed(5))).toEqual([6.5, 1, 0]);
    skeleton.worldMatrices!.set(mat4.fromTranslation(mat4.create(), [0, 2, 0]), 16);
    await at(3 * STEP);
    expect([...pointOf(fx)].map((v) => +v.toFixed(5))).toEqual([5, 2, 1.5]);
  });

  it('follows the active camera, offset in its view', async () => {
    setUp([
      action({
        placement: placement({ mount: 'camera', rotationMount: 'camera', offset: [0, 0, 1] }),
      }),
    ]);
    const camera = world.createEntity('camera');
    camera.addComponent(world.createComponent(ActiveCameraTag, {}));
    const lens = world.createComponent(Camera3DComponent, {}) as Camera3DComponent;
    lens.setTarget([0, 2, 10]);
    camera.addComponent(lens);
    const transform = world.createComponent(Transform3DComponent, {
      position: [0, 2, 0],
    }) as Transform3DComponent;
    camera.addComponent(transform);
    world.addEntity(camera);
    cast.begin('attack');
    await at(2 * STEP);
    const [fx] = effects();
    // Host units are world units: a metre along the view
    expect([...pointOf(fx)].map((v) => +v.toFixed(5))).toEqual([0, 2, 1]);
    transform.setPosition([3, 2, 0]);
    lens.setTarget([-7, 2, 0]);
    await at(3 * STEP);
    expect([...pointOf(fx)].map((v) => +v.toFixed(5))).toEqual([2, 2, 0]);
  });

  it('keeps a stationary effect where it was spawned', async () => {
    setUp([action({ placement: placement({ follow: false, rotation: 'spawn' }) })]);
    cast.begin('attack');
    await at(2 * STEP);
    const [fx] = effects();
    skeleton.worldMatrices!.set(mat4.fromTranslation(mat4.create(), [0, 2, 0]), 16);
    await at(3 * STEP);
    expect([...pointOf(fx)].map((v) => +v.toFixed(5))).toEqual([5.5, 1, 0]);
  });

  it('lets go of the mount after the unpack delay', async () => {
    setUp([action({ placement: placement({ unpackPointAfter: 1.5 * STEP }) })]);
    cast.begin('attack');
    await at(2 * STEP);
    const [fx] = effects();
    await at(3 * STEP);
    await at(4 * STEP);
    skeleton.worldMatrices!.set(mat4.fromTranslation(mat4.create(), [0, 2, 0]), 16);
    await at(5 * STEP);
    expect([...pointOf(fx)].map((v) => +v.toFixed(5))).toEqual([5.5, 1, 0]);
  });

  it('removes an effect its action releases when the action ends', async () => {
    setUp([action({ release: { ...action().release, byAction: true } })]);
    cast.begin('attack');
    await at(2 * STEP);
    await at(5 * STEP);
    expect(effects()).toHaveLength(1);
    await at(6 * STEP);
    expect(effects()).toHaveLength(0);
  });

  it('lets an effect play on past its action’s end unless released', async () => {
    cast.begin('attack');
    await at(2 * STEP);
    await at(7 * STEP);
    cast.end();
    await at(0);
    expect(effects()).toHaveLength(1);
  });

  it('removes an effect cut short within its interrupt time, keeps one cut later', async () => {
    const release = { ...action().release, interruptTime: 2 * STEP };
    setUp([action({ release })]);
    cast.begin('attack');
    await at(2 * STEP);
    await at(3 * STEP);
    // A new cast interrupts: the action ran 1 frame, within its interrupt time
    cast.begin('attack');
    await at(0);
    expect(effects()).toHaveLength(0);

    await at(2 * STEP);
    await at(5 * STEP);
    cast.end();
    await at(0);
    expect(effects()).toHaveLength(1);
  });

  it('does not spawn an effect that has not loaded', async () => {
    skills.effects.clear();
    cast.begin('attack');
    await at(2 * STEP);
    expect(effects()).toHaveLength(0);
  });

  it('rotates a stationary effect to look along its rotation mount, then its own rotation', async () => {
    const self = quat.setAxisAngle(quat.create(), [0, 0, 1], Math.PI / 2);
    setUp([
      action({
        placement: placement({
          follow: false,
          rotation: 'spawn',
          rotationMount: ROOT_MOUNT,
          selfRotation: self,
        }),
      }),
    ]);
    cast.begin('attack');
    await at(2 * STEP);
    const [fx] = effects();
    const rotation = mat4.getRotation(
      quat.create(),
      fx.getComponent<Transform3DComponent>(Transform3DComponent.componentName).parentMatrix!,
    );
    expect(quat.getAngle(rotation, self)).toBeLessThan(1e-3);
  });
});

describe('lookRotation', () => {
  it('turns +z onto the direction, keeping +x level', () => {
    const q = lookRotation(quat.create(), [1, 0, 0]);
    const z = vec3.transformQuat(vec3.create(), [0, 0, 1], q);
    const x = vec3.transformQuat(vec3.create(), [1, 0, 0], q);
    expect(vec3.equals(z, [1, 0, 0])).toBe(true);
    expect(vec3.equals(x, [0, 0, -1])).toBe(true);
  });
});

describe('StateSkillSystem', () => {
  let world: World;
  let cast: SkillCastComponent;
  let machine: AnimMachineView;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new StateSkillSystem());
    const character = world.createEntity('object');
    const anim = world.createComponent(AnimGraphComponent, {}) as AnimGraphComponent;
    machine = { states: [], current: 'idle', elapsed: 0, fading: undefined, playedOut: false };
    anim.graph = {
      get machine() {
        return machine;
      },
    } as AnimGraphInstance;
    cast = world.createComponent(SkillCastComponent, {}) as SkillCastComponent;
    character.addComponent(anim);
    character.addComponent(cast);
    character.addComponent(
      world.createComponent(StateSkillsComponent, {
        byState: {
          attack_1: { skill: 'attack1', cast: 'attack_1', offset: 0 },
          attack_2: { skill: 'attack2', cast: 'attack_2', offset: 0 },
          skill: { skill: 'normal', cast: 'skill', offset: 0 },
          skill_2: { skill: 'normal', cast: 'skill', offset: 2.5 },
          dash_l: { skill: 'dodge', cast: 'dash_l', offset: 0 },
          dash_r: { skill: 'dodge', cast: 'dash_r', offset: 0 },
        },
      }),
    );
    world.addEntity(character);
  });

  const frame = (current: string, elapsed: number) => {
    machine = { ...machine, current, elapsed };
    return world.updateRender(STEP);
  };

  it('begins a cast on entering a state that casts a skill, on the state’s clock', async () => {
    await frame('idle', 1);
    expect(cast.skill).toBeUndefined();
    await frame('attack_1', 0.02);
    expect(cast).toMatchObject({ skill: 'attack1', cast: 1, elapsed: 0.02 });
    await frame('attack_1', 0.3);
    expect(cast).toMatchObject({ skill: 'attack1', cast: 1, elapsed: 0.3 });
  });

  it('begins a new cast on every state change, the same skill or not, and ends on leaving', async () => {
    await frame('attack_1', 0);
    await frame('attack_2', 0);
    expect(cast).toMatchObject({ skill: 'attack2', cast: 2 });
    await frame('dash_l', 0);
    await frame('dash_r', 0);
    expect(cast).toMatchObject({ skill: 'dodge', cast: 4 });
    await frame('move', 0.1);
    expect(cast.skill).toBeUndefined();
  });

  it('goes on with the cast when a part hands over to the next, on the skill’s timeline', async () => {
    await frame('skill', 0);
    await frame('skill', 2.4);
    await frame('skill_2', 0.1);
    expect(cast).toMatchObject({ skill: 'normal', cast: 1 });
    expect(cast.elapsed).toBeCloseTo(2.6);
    await frame('idle', 0);
    expect(cast.skill).toBeUndefined();
  });
});
