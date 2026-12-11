import type { AnimGraphInstance, AnimMachineView, AnimPlayback } from '@animation/graph/program';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import { mat4, quat, vec3 } from 'gl-matrix';
import { beforeEach, describe, expect, it } from 'vitest';
import { SkillCastComponent } from '../../../components/combat/SkillCastComponent';
import { SkillSpawnsComponent } from '../../../components/combat/SkillSpawnsComponent';
import { StateSkillsComponent } from '../../../components/combat/StateSkillsComponent';
import { Mesh3DComponent } from '../../../components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { AnimGraphComponent } from '../../../components/rendering/AnimGraphComponent';
import { EntityRenderVfxComponent } from '../../../components/rendering/EntityRenderVfxComponent';
import { ParticleEffectComponent } from '../../../components/rendering/ParticleEffectComponent';
import { SkeletonComponent } from '../../../components/rendering/SkeletonComponent';
import {
  type SkillEffectAction,
  type SkillEffectPlacement,
  SkillEffectsComponent,
} from '../../../components/rendering/SkillEffectsComponent';
import { SocketComponent } from '../../../components/rendering/SocketComponent';
import { ActiveCameraTag } from '../../../components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '../../../components/rendering/camera/Camera3DComponent';
import { CameraControlComponent } from '../../../components/rendering/camera/CameraControlComponent';
import {
  type SkillCameraAction,
  SkillCameraComponent,
  type SkillCameraTrack,
} from '../../../components/rendering/camera/SkillCameraComponent';
import { Entity } from '../../../core/ecs/Entity';
import { World } from '../../../core/ecs/World';
import { StateSkillSystem } from '../../combat/StateSkillSystem';
import { FollowCameraSystem } from '../../rendering/FollowCameraSystem';
import { ParticleSimulationSystem } from '../../rendering/ParticleSimulationSystem';
import { SkillCameraSystem } from '../../rendering/SkillCameraSystem';
import { dissolve } from '../../rendering/entityVfx/__tests__/fixtures';
import { effect, resources, system } from '../../rendering/particles/__tests__/fixtures';
import { lookRotation, SkillEffectSystem } from '../SkillEffectSystem';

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

  it('soft-releases particles on byAction and interruptTime so tail fades play out before removal', async () => {
    const fading = {
      ...effect(
        system({
          duration: 1,
          looping: true,
          scalingMode: 'local',
          emission: {
            rateOverTime: { kind: 'const', value: 30 },
            rateOverDistance: { kind: 'const', value: 0 },
            bursts: [],
          },
          startLifetime: { kind: 'const', value: 2 * STEP },
        }),
      ),
      logic: {
        duration: 1,
        loop: false,
        delay: 0,
        fadeOut: 2 * STEP,
        autoFade: { fadeIn: 0, fadeOut: 2 * STEP },
      },
      entityVfx: ['appear'],
    };

    setUp([
      action({
        effect: 'fading',
        start: 0,
        end: 3 * STEP,
        release: {
          byAction: true,
          interruptTime: 0,
          unpackPosition: false,
          unpackRotation: false,
        },
      }),
    ]);
    skills.effects.set('fading', { effect: fading, resources });
    const vfxComp = world.createComponent(EntityRenderVfxComponent, {}) as EntityRenderVfxComponent;
    vfxComp.register({ effect: dissolve({ name: 'appear' }) });
    host.addComponent(vfxComp);

    cast.begin('attack');
    await at(0);
    await at(STEP);
    expect(effects()).toHaveLength(1);
    expect(effects()[0].getComponent<ParticleEffectComponent>(ParticleEffectComponent.componentName).stopEmittingAt).toBeUndefined();
    expect(vfxComp.timeline.some((e) => e.kind === 'play' && e.name === 'appear')).toBe(true);

    // Action ends at 3 * STEP: soft-stop triggers instead of instant entity removal
    await at(3 * STEP);
    expect(effects()).toHaveLength(1);
    const fx = effects()[0].getComponent<ParticleEffectComponent>(ParticleEffectComponent.componentName);
    expect(fx.stopEmittingAt).toBeDefined();
    expect(vfxComp.timeline.some((e) => e.kind === 'stop' && e.name === 'appear')).toBe(true);

    // Advance past fadeOut + particle lifetimes -> ParticleSimulationSystem removes finished entity
    for (let i = 4; i <= 10; i++) await at(i * STEP);
    expect(effects()).toHaveLength(0);
  });

  it('soft-releases instead of cutting when cast is interrupted within interruptTime', async () => {
    const tail = effect(
      system({
        duration: 1,
        looping: true,
        scalingMode: 'local',
        emission: {
          rateOverTime: { kind: 'const', value: 30 },
          rateOverDistance: { kind: 'const', value: 0 },
          bursts: [],
        },
        startLifetime: { kind: 'const', value: 2 * STEP },
      }),
    );
    setUp([
      action({
        effect: 'tail',
        start: 0,
        end: 10 * STEP,
        release: {
          byAction: false,
          interruptTime: 0.5,
          unpackPosition: false,
          unpackRotation: false,
        },
      }),
    ]);
    skills.effects.set('tail', { effect: tail, resources });

    cast.begin('attack');
    await at(0);
    await at(2 * STEP);
    expect(effects()).toHaveLength(1);

    cast.end();
    await world.updateRender(STEP);
    // Still alive while tail fades, with stopEmittingAt stamped
    expect(effects()).toHaveLength(1);
    expect(
      effects()[0].getComponent<ParticleEffectComponent>(ParticleEffectComponent.componentName)
        .stopEmittingAt,
    ).toBeDefined();

    for (let i = 0; i < 6; i++) await world.updateRender(STEP);
    expect(effects()).toHaveLength(0);
  });

  it('mounts FollowCamera effects using active camera frame converted from WebGPU -Z to Unity +Z forward', async () => {
    setUp([
      action({
        start: 0,
        end: 5 * STEP,
        placement: placement({
          follow: true,
          mount: ROOT_MOUNT,
          mountRef: { kind: 'camera', fallback: ROOT_MOUNT },
          rotation: 'mount',
          rotationMount: ROOT_MOUNT,
          rotationMountRef: { kind: 'camera', fallback: ROOT_MOUNT },
          direction: 'camera',
          offset: [0, 0, 2],
          offsetAlong: { kind: 'direction' },
        }),
      }),
    ]);

    const cam = world.createEntity('camera');
    const camTransform = world.createComponent(Transform3DComponent, {
      position: [10, 2, 5],
    }) as Transform3DComponent;
    cam.addComponent(camTransform);
    const camComp = world.createComponent(Camera3DComponent, {}) as Camera3DComponent;
    camComp.setTarget([10, 2, 0]);
    cam.addComponent(camComp);
    cam.addComponent(world.createComponent(ActiveCameraTag, {}));
    world.addEntity(cam);

    cast.begin('attack');
    await at(0);
    expect(effects()).toHaveLength(1);
    // Active camera faces WebGPU -Z: 2m forward in Unity +Z camera space sits at z = 5 - 2 = 3
    let pos = pointOf(effects()[0]);
    expect(pos[0]).toBeCloseTo(10, 4);
    expect(pos[1]).toBeCloseTo(2, 4);
    expect(pos[2]).toBeCloseTo(3, 4);

    // Moving the camera updates the following effect
    camTransform.setPosition([12, 2, 7]);
    camComp.setTarget([12, 2, 2]);
    await at(STEP);
    pos = pointOf(effects()[0]);
    expect(pos[0]).toBeCloseTo(12, 4);
    expect(pos[1]).toBeCloseTo(2, 4);
    expect(pos[2]).toBeCloseTo(5, 4);
  });

  it('scales FollowCamera offset and root by host unit and reads same-frame SkillCameraSystem pose', async () => {
    setUp([
      action({
        start: 0,
        end: 5 * STEP,
        placement: placement({
          follow: true,
          mount: ROOT_MOUNT,
          mountRef: { kind: 'camera', fallback: ROOT_MOUNT },
          rotation: 'mount',
          rotationMount: ROOT_MOUNT,
          rotationMountRef: { kind: 'camera', fallback: ROOT_MOUNT },
          direction: 'camera',
          offset: [0, 0, 2],
          offsetAlong: { kind: 'direction' },
          scale: [1, 1, 1],
        }),
      }),
    ]);

    // Scale host by 4 (matching hgrpStage.globalScale) -> at.unit = 4.
    host
      .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
      .setScale([4, 4, 4]);

    // SkillCamera track places camera at host-local [0, 2, 10] looking toward +Z (rotation = 0) ->
    // world pos [5, 8, 40], world target along +Z ([5, 8, 41]).
    const track: SkillCameraTrack = {
      sampleRate: 1,
      frameCount: 2,
      position: Float32Array.from([0, 2, 10, 0, 2, 10]),
      rotation: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1]),
      fov: Float32Array.from([40, 40]),
    };
    host.addComponent(
      world.createComponent(SkillCameraComponent, {
        bySkill: new Map<string, readonly SkillCameraAction[]>([
          [
            'attack',
            [
              {
                start: 0,
                duration: 1,
                easeOut: 0,
                followPosition: true,
                followRotation: true,
                yaw: { kind: 'previous' },
                track,
              },
            ],
          ],
        ]),
        mount: ROOT_MOUNT,
      }),
    );

    world.addSystem(new FollowCameraSystem());
    world.addSystem(new SkillCameraSystem());

    const cam = world.createEntity('camera');
    // Stale pre-cast camera pose sits far away at [99, 99, 99].
    cam.addComponent(world.createComponent(Transform3DComponent, { position: [99, 99, 99] }));
    const camComp = world.createComponent(Camera3DComponent, {}) as Camera3DComponent;
    camComp.setTarget([99, 99, 98]);
    cam.addComponent(camComp);
    cam.addComponent(
      world.createComponent(CameraControlComponent, {
        mode: 'follow',
        config: { follow: { target: host.id, offset: [0, 1.4, 0], distance: 4 } },
      }),
    );
    cam.addComponent(world.createComponent(ActiveCameraTag, {}));
    world.addEntity(cam);

    cast.begin('attack');
    await at(0);
    expect(effects()).toHaveLength(1);
    const parent = effects()[0].getComponent<Transform3DComponent>(
      Transform3DComponent.componentName,
    ).parentMatrix!;
    const pos = mat4.getTranslation(vec3.create(), parent);
    const scl = mat4.getScaling(vec3.create(), parent);
    // Offset [0, 0, 2] * at.unit(4) = 8 ahead of SkillCamera world pos [5, 8, 40] -> [5, 8, 48] (not stale [99,99,99]).
    expect(pos[0]).toBeCloseTo(5, 4);
    expect(pos[1]).toBeCloseTo(8, 4);
    expect(pos[2]).toBeCloseTo(48, 4);
    expect(scl[0]).toBeCloseTo(4, 4);
    expect(scl[1]).toBeCloseTo(4, 4);
    expect(scl[2]).toBeCloseTo(4, 4);
  });

  it('falls back to host mount when FollowCamera runs with no active camera', async () => {
    setUp([
      action({
        start: 0,
        end: 4 * STEP,
        placement: placement({
          mount: ROOT_MOUNT,
          mountRef: { kind: 'camera', fallback: ROOT_MOUNT },
          rotation: 'mount',
          rotationMount: ROOT_MOUNT,
          rotationMountRef: { kind: 'camera', fallback: ROOT_MOUNT },
          direction: 'camera',
        }),
      }),
    ]);

    cast.begin('attack');
    await at(0);
    expect(effects()).toHaveLength(1);
    const pos = pointOf(effects()[0]);
    expect(pos[0]).toBeCloseTo(5, 4);
    expect(pos[1]).toBeCloseTo(0, 4);
    expect(pos[2]).toBeCloseTo(0, 4);
  });

  it('resolves weapon mount points on socketed weapon skeletons and falls back cleanly when missing', async () => {
    const assetId = 'test_skill_weapon_mounts';
    assetRegistry.register<'gltf'>(
      assetId,
      {
        nodes: [
          { name: 'mp0', translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], children: [1] },
          { name: 'Muzzle', translation: [0, 0, 0.75], rotation: [0, 0, 0, 1], scale: [1, 1, 1], children: [] },
        ],
        roots: [0],
        instances: [],
        meshes: [],
        skins: [],
      } as unknown as GLTFModel as never,
      { type: 'gltf', memorySize: 1, dependencies: [] },
    );

    setUp([
      action({
        start: 0,
        end: 4 * STEP,
        placement: placement({
          mount: ROOT_MOUNT,
          mountRef: { kind: 'weapon', weaponIndex: 0, mountPoint: 1, fallback: ROOT_MOUNT },
          rotation: 'mount',
          rotationMount: ROOT_MOUNT,
          rotationMountRef: { kind: 'weapon', weaponIndex: 0, mountPoint: 1, fallback: ROOT_MOUNT },
        }),
      }),
      action({
        start: 0,
        end: 4 * STEP,
        placement: placement({
          mount: ROOT_MOUNT,
          mountRef: { kind: 'weapon', weaponIndex: 99, mountPoint: 1, fallback: ROOT_MOUNT },
        }),
      }),
    ]);

    const weapon = world.createEntity('object');
    weapon.addComponent(
      world.createComponent(Mesh3DComponent, {
        descriptor: { type: 'gltf', primitiveType: 'triangle-list', assetId },
      }),
    );
    weapon.addComponent(
      world.createComponent(SocketComponent, {
        host: host.id,
        node: 1,
        local: mat4.create(),
      }),
    );
    const wpnSkel = world.createComponent(SkeletonComponent, {}) as SkeletonComponent;
    wpnSkel.worldMatrices = new Float32Array(32);
    wpnSkel.worldMatrices.set(mat4.create(), 0);
    wpnSkel.worldMatrices.set(mat4.fromTranslation(mat4.create(), [0, 0, 1.5]), 16);
    weapon.addComponent(wpnSkel);
    world.addEntity(weapon);
    skills.weapons.set(0, weapon.id);

    cast.begin('attack');
    await at(0);
    expect(effects()).toHaveLength(2);
    // Host at [5, 0, 0] + HAND_POSE ([0, 1, 0], +90° Y so weapon +Z points along +X) * Muzzle [0, 0, 1.5]
    const muzzlePos = pointOf(effects()[0]);
    expect(muzzlePos[0]).toBeCloseTo(6.5, 4);
    expect(muzzlePos[1]).toBeCloseTo(1, 4);
    expect(muzzlePos[2]).toBeCloseTo(0, 4);
    // Missing weaponIndex 99 falls back gracefully to host ROOT_MOUNT at [5, 0, 0]
    const fallbackPos = pointOf(effects()[1]);
    expect(fallbackPos[0]).toBeCloseTo(5, 4);
    expect(fallbackPos[1]).toBeCloseTo(0, 4);
    expect(fallbackPos[2]).toBeCloseTo(0, 4);
  });

  it('plays and stops entityVfxAction on host EntityRenderVfxComponent, rebasing across clip changes', async () => {
    setUp([
      {
        kind: 'entityVfx',
        effect: 'battle_glow',
        start: 0,
        end: 6 * STEP,
        release: { byAction: true, interruptTime: 0, unpackPosition: false, unpackRotation: false },
      },
      {
        kind: 'entityVfx',
        effect: 'battle_glow',
        start: 0,
        end: 6 * STEP,
        release: { byAction: true, interruptTime: 0, unpackPosition: false, unpackRotation: false },
        target: 'target',
      },
    ]);
    const hostVfx = world.createComponent(EntityRenderVfxComponent, {}) as EntityRenderVfxComponent;
    hostVfx.register({ effect: dissolve({ name: 'battle_glow' }) });
    hostVfx.clock = { kind: 'clip', host: host.id };
    host.addComponent(hostVfx);
    const hostAnim = world.createComponent(AnimGraphComponent, {}) as AnimGraphComponent;
    hostAnim.current = {
      clip: { name: 'attack_1', duration: 1, channels: [], tags: new Set() } as unknown as AnimPlayback['clip'],
      time: 0.4,
      elapsed: 0.4,
      loop: false,
      speed: 1,
      state: 'attack_1',
    };
    host.addComponent(hostAnim);

    cast.begin('attack');
    await at(0);
    // Self entityVfx queued at clipElapsed = 0.4; target='target' was skipped cleanly
    const plays = hostVfx.timeline.filter((e) => e.kind === 'play');
    expect(plays).toHaveLength(1);
    expect(plays[0].at).toBeCloseTo(0.4, 5);
    expect(plays[0].name).toBe('battle_glow');

    // Clip transitions to attack_2 (elapsed jumps backwards to 0.02): timeline event rebased
    hostAnim.current.state = 'attack_2';
    hostAnim.current.elapsed = 0.02;
    await at(2 * STEP);
    const rebasedPlay = hostVfx.timeline.find((e) => e.kind === 'play')!;
    expect(rebasedPlay.at).toBeCloseTo(0.02 - STEP, 4);

    // End of action schedules a soft stop at current clip clock
    hostAnim.current.elapsed = 0.1;
    await at(6 * STEP);
    const stops = hostVfx.timeline.filter((e) => e.kind === 'stop');
    expect(stops).toHaveLength(1);
    expect(stops[0].force).toBe(false);
    expect(stops[0].at).toBeCloseTo(0.1, 5);
  });

  it('places Target, Context, and default forward targets cleanly', async () => {
    setUp([
      // 1. Target entity at [5, 0, 10]
      action({
        start: 0,
        end: 4 * STEP,
        placement: placement({
          mount: ROOT_MOUNT,
          mountRef: { kind: 'target', anchor: 'target', fallback: ROOT_MOUNT },
          rotation: 'spawn',
          direction: 'sourceToTarget',
        }),
      }),
      // 2. Context point at [2, 3, 4]
      action({
        start: 0,
        end: 4 * STEP,
        placement: placement({
          mount: ROOT_MOUNT,
          mountRef: { kind: 'target', anchor: { context: 'HitTarget' }, fallback: ROOT_MOUNT },
        }),
      }),
      // 3. With targetEntity cleared and missing context, falls back to host + 4m forward ([5, 0, 4])
      action({
        start: 2 * STEP,
        end: 4 * STEP,
        placement: placement({
          mount: ROOT_MOUNT,
          mountRef: { kind: 'target', anchor: { context: 'MissingCtx' }, fallback: ROOT_MOUNT },
        }),
      }),
    ]);

    const enemy = world.createEntity('object');
    enemy.addComponent(world.createComponent(Transform3DComponent, { position: [5, 0, 10] }));
    world.addEntity(enemy);

    const spawns = world.createComponent(SkillSpawnsComponent, {
      bySkill: new Map(),
      library: {
        spawns: new Map(),
        effects: new Map(),
        loaded: new Map(),
        models: new Map(),
        durations: new Map(),
      },
    }) as SkillSpawnsComponent;
    spawns.context.set('HitTarget', [{ point: [2, 3, 4] }]);
    host.addComponent(spawns);
    skills.targetEntity = enemy.id;

    cast.begin('attack');
    await at(0);
    expect(effects()).toHaveLength(2);
    expect(Array.from(pointOf(effects()[0]))).toEqual([5, 0, 10]);
    expect(Array.from(pointOf(effects()[1]))).toEqual([2, 3, 4]);

    skills.targetEntity = undefined;
    await at(2 * STEP);
    expect(effects()).toHaveLength(3);
    expect(Array.from(pointOf(effects()[2]))).toEqual([5, 0, 4]);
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
