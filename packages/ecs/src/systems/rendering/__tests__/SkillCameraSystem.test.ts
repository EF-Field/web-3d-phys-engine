import type { GLTFModel } from '@renderer/assets/GltfModel';
import type { FrameData } from '@renderer/frame/types';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import type { IWebGPURenderer } from '@renderer/webGPU/renderer/types/IWebGPURenderer';
import { mat4 } from 'gl-matrix';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// WebGPURenderSystem imports renderer layouts that read WebGPU stage flags at module load.
vi.hoisted(() => {
  Object.assign(globalThis, { GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 } });
});
import { SkillCastComponent } from '../../../components/combat/SkillCastComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { Mesh3DComponent } from '../../../components/physics/mesh/Mesh3DComponent';
import { AnimGraphComponent } from '../../../components/rendering/AnimGraphComponent';
import { EntityRenderVfxComponent } from '../../../components/rendering/EntityRenderVfxComponent';
import { ActiveCameraTag } from '../../../components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '../../../components/rendering/camera/Camera3DComponent';
import { CameraControlComponent } from '../../../components/rendering/camera/CameraControlComponent';
import {
  SkillCameraComponent,
  type SkillCameraAction,
  type SkillCameraImpulseAction,
  type SkillCameraTrack,
  type SkillTimeScaleAction,
} from '../../../components/rendering/camera/SkillCameraComponent';
import { MeshRenderComponent } from '../../../components/rendering/render/MeshRenderComponent';
import { Entity } from '../../../core/ecs/Entity';
import { World } from '../../../core/ecs/World';
import { FollowCameraSystem } from '../FollowCameraSystem';
import { SkillCameraSystem } from '../SkillCameraSystem';
import { WebGPURenderSystem } from '../WebGPURenderSystem';
import { EntityRenderVfxSystem } from '../EntityRenderVfxSystem';
import { dissolve } from '../entityVfx/__tests__/fixtures';

const ASSET = 'skill_camera_test_mesh';

function makeTrack(posEnd: [number, number, number] = [0, 3, 6]): SkillCameraTrack {
  // 2 frames at 1 Hz (0s -> 1s), camera looking along +Z
  return {
    sampleRate: 1,
    frameCount: 2,
    position: Float32Array.from([0, 2, 4, ...posEnd]),
    // Identity (looking +Z) on frame 0; rotated slightly down (-15 deg around X -> +sin/cos) on frame 1
    rotation: Float32Array.from([0, 0, 0, 1, 0.258819, 0, 0, 0.9659258]),
    fov: Float32Array.from([40, 30]),
  };
}

describe('SkillCameraSystem & WebGPURenderSystem integration', () => {
  let world: World;
  let host: Entity;
  let cameraEntity: Entity;
  let skillCameraSystem: SkillCameraSystem;
  let capturedFrame: FrameData | undefined;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    capturedFrame = undefined;

    if (typeof globalThis.ResizeObserver === 'undefined') {
      vi.stubGlobal(
        'ResizeObserver',
        class {
          observe() {}
          disconnect() {}
        },
      );
    }

    const model = {
      meshes: [
        {
          name: 'S_chr',
          primitives: [
            {
              geometry: { bounds: { min: [-0.5, 0, -0.5], max: [0.5, 2, 0.5] } },
              material: { materialType: 'gltf', materialKey: 'mat_chr', customShaderId: 'gltf' },
            },
          ],
        },
      ],
      instances: [{ meshIndex: 0, node: 0, worldMatrix: mat4.create() }],
      nodes: [],
      animations: [],
    } as unknown as GLTFModel;
    assetRegistry.register<'gltf'>(ASSET, model as never, {
      type: 'gltf',
      memorySize: 1,
      dependencies: [],
    });

    skillCameraSystem = new SkillCameraSystem();
    world.addSystem(new EntityRenderVfxSystem());
    world.addSystem(new FollowCameraSystem());
    world.addSystem(skillCameraSystem);

    const rootEl = document.createElement('div');
    Object.defineProperty(rootEl, 'clientWidth', { value: 800 });
    Object.defineProperty(rootEl, 'clientHeight', { value: 600 });
    const renderSystem = new WebGPURenderSystem(rootEl);
    renderSystem.setRenderer({
      render: (_dt: number, frameData: FrameData) => {
        capturedFrame = frameData;
      },
      releaseEntity: () => {},
      destroy: () => {},
      onResize: () => {},
    } as unknown as IWebGPURenderer);
    world.addSystem(renderSystem);

    host = world.createEntity('player');
    host.addComponent(world.createComponent(Transform3DComponent, { position: [0, 0, 0] }));
    host.addComponent(
      world.createComponent(Mesh3DComponent, {
        descriptor: { type: 'gltf', primitiveType: 'triangle-list', assetId: ASSET },
      }),
    );
    host.addComponent(world.createComponent(MeshRenderComponent, { visible: true, castShadow: true }));
    host.addComponent(world.createComponent(SkillCastComponent, {}));
    world.addEntity(host);

    cameraEntity = world.createEntity('camera');
    cameraEntity.addComponent(world.createComponent(ActiveCameraTag, {}));
    cameraEntity.addComponent(world.createComponent(Camera3DComponent, { fov: 60 }));
    cameraEntity.addComponent(world.createComponent(Transform3DComponent, { position: [0, 2, 5] }));
    cameraEntity.addComponent(
      world.createComponent(CameraControlComponent, {
        mode: 'follow',
        config: {
          follow: {
            target: host.id,
            offset: [0, 1.4, 0],
            distance: 4,
            minDistance: 1,
            maxDistance: 8,
            minPitch: -0.6,
            maxPitch: 1.5,
          },
        },
      }),
    );
    world.addEntity(cameraEntity);
  });

  it('eases in smoothly, suppresses entity VFX when hideAllRendererEffect is true, and inherits pitch & zoom', async () => {
    const vfx = world.createComponent(EntityRenderVfxComponent, {}) as EntityRenderVfxComponent;
    vfx.register({ effect: dissolve({ name: 'stealth', stopShadowCasting: true }) });
    host.addComponent(vfx);
    vfx.play('stealth', 0);

    const action: SkillCameraAction = {
      start: 0,
      duration: 1,
      easeIn: 0.5,
      easeOut: 0,
      followPosition: true,
      followRotation: true,
      hideAllRendererEffect: true,
      yaw: { kind: 'previous' },
      pitch: { kind: 'custom', value: 0.5 },
      zoom: { kind: 'custom', scale: 0.5 },
      track: makeTrack([0, 2, 4]),
    };

    host.addComponent(
      world.createComponent(SkillCameraComponent, {
        bySkill: new Map([['ult', [action]]]),
        mount: { node: 0, local: mat4.create() },
      }),
    );

    const cast = host.getComponent<SkillCastComponent>(SkillCastComponent.componentName);
    cast.begin('ult', 0);

    // At t = 0: easeIn smoothstep weight = 0, so camera starts at the follow pose (fov 60)
    await world.updateRender(0);
    const cam = cameraEntity.getComponent<Camera3DComponent>(Camera3DComponent.componentName);
    expect(cam.fov).toBeCloseTo(60);
    expect(skillCameraSystem.isHidingRendererEffects()).toBe(true);
    // hideAllRendererEffect suppresses entity VFX on WebGPURenderSystem output
    expect(capturedFrame?.renderables[0].vfx).toBeUndefined();

    // Advance halfway through easeIn (0.25s -> w = 0.5 -> fov between 60 and ~37.5)
    cast.elapsed = 0.25;
    await world.updateRender(0.25);
    expect(cam.fov).toBeLessThan(60);
    expect(cam.fov).toBeGreaterThan(38);

    // Finish duration -> hands back to follow camera with inherited pitch and zoom (0.5 * 4 = 2)
    cast.elapsed = 1;
    await world.updateRender(0.75);
    const followState = cameraEntity
      .getComponent<CameraControlComponent>(CameraControlComponent.componentName)
      .getFollowState()!;
    expect(followState.distance).toBeCloseTo(2);
    expect(followState.pitch).toBeCloseTo(-0.6 + 0.5 * (1.5 - -0.6));
    expect(skillCameraSystem.isHidingRendererEffects()).toBe(false);
    // Entity VFX resumes with stopShadowCasting -> castShadow: false
    expect(capturedFrame?.renderables[0].vfx?.suppressShadow).toBe(true);
    expect(capturedFrame?.renderables[0].castShadow).toBe(false);
  });

  it('applies damped CameraImpulseAction shake and decays back to zero', async () => {
    host.addComponent(
      world.createComponent(SkillCameraComponent, {
        bySkill: new Map(),
        mount: { node: 0, local: mat4.create() },
        impulses: new Map<string, SkillCameraImpulseAction[]>([
          [
            'slam',
            [
              {
                start: 0,
                duration: 0.4,
                amplitude: 2,
                frequency: 1,
                radius: 50,
                offset: [0, 0, 0],
              },
            ],
          ],
        ]),
      }),
    );

    await world.updateRender(0.016);
    const camTransform = cameraEntity.getComponent<Transform3DComponent>(
      Transform3DComponent.componentName,
    );
    const baselinePos = [...camTransform.getPosition()];

    const cast = host.getComponent<SkillCastComponent>(SkillCastComponent.componentName);
    cast.begin('slam', 0);
    await world.updateRender(0.03);
    const shakenPos = camTransform.getPosition();
    const delta = Math.hypot(
      shakenPos[0] - baselinePos[0],
      shakenPos[1] - baselinePos[1],
      shakenPos[2] - baselinePos[2],
    );
    expect(delta).toBeGreaterThan(1e-3);

    // After impulse duration expires, camera settles back to follow baseline
    cast.elapsed = 0.5;
    await world.updateRender(0.5);
    const settledPos = camTransform.getPosition();
    expect(settledPos[0]).toBeCloseTo(baselinePos[0], 4);
    expect(settledPos[1]).toBeCloseTo(baselinePos[1], 4);
  });

  it('modulates time scale for HitStop/UltimateTime and restores visibility on ShowHideActorAction', async () => {
    const anim = world.createComponent(AnimGraphComponent, { speed: 1 }) as AnimGraphComponent;
    const vfx = world.createComponent(EntityRenderVfxComponent, {
      timeScale: 1,
    }) as EntityRenderVfxComponent;
    host.addComponent(anim);
    host.addComponent(vfx);

    host.addComponent(
      world.createComponent(SkillCameraComponent, {
        bySkill: new Map(),
        mount: { node: 0, local: mat4.create() },
        timeScales: new Map<string, SkillTimeScaleAction[]>([
          [
            'dash_ult',
            [
              { kind: 'hitStop', start: 0, end: 0.2, timeScale: 0.05, scope: 'host' },
              {
                kind: 'ultimateTime',
                start: 0.2,
                end: 0.5,
                timeScale: 0.25,
                scope: 'world',
                affectSelf: false,
              },
            ],
          ],
        ]),
        actorVisibilities: new Map([['dash_ult', [{ start: 0.1, end: 0.4, visible: false }]]]),
      }),
    );

    const render = host.getComponent<MeshRenderComponent>(MeshRenderComponent.componentName);
    const cast = host.getComponent<SkillCastComponent>(SkillCastComponent.componentName);
    cast.begin('dash_ult', 0);

    // 1. HitStop active on host
    await world.updateRender(0.05);
    expect(anim.speed).toBeCloseTo(0.05);
    expect(vfx.timeScale).toBeCloseTo(0.05);
    expect(render.visible).toBe(true);

    // 2. ShowHideActorAction hides actor at 0.1s while HitStop is still active
    cast.elapsed = 0.12;
    await world.updateRender(0.07);
    expect(render.visible).toBe(false);

    // 3. HitStop expires (elapsed >= 0.2), UltimateTime slows world while caster compensates to 1x
    cast.elapsed = 0.25;
    await world.updateRender(0.13);
    expect(world.getTimeScale()).toBeCloseTo(0.25);
    expect(anim.speed).toBeCloseTo(4); // 1 / 0.25 keeps caster at 1x real-time speed

    // 4. Cast ends prematurely -> restores both visibility and world/host time scales immediately
    cast.end('interrupted');
    await world.updateRender(0.016);
    expect(render.visible).toBe(true);
    expect(world.getTimeScale()).toBeCloseTo(1);
    expect(anim.speed).toBeCloseTo(1);
    expect(vfx.timeScale).toBeCloseTo(1);
  });

  it('preserves mount transform on easeOut entry with animated zoom and scales with viewer playback speed', async () => {
    const mountLocal = mat4.fromTranslation(mat4.create(), [0, 10, 0]);
    const action: SkillCameraAction = {
      start: 0,
      duration: 1,
      easeOut: 0.5,
      followPosition: true,
      followRotation: true,
      affectedByTimeScale: false,
      yaw: { kind: 'previous' },
      zoom: { kind: 'animated' },
      track: makeTrack([0, 2, 4]),
    };

    host.addComponent(
      world.createComponent(SkillCameraComponent, {
        bySkill: new Map([['slow_ult', [action]]]),
        mount: { node: 0, local: mountLocal },
      }),
    );

    world.setTimeScale(0.5);
    const cast = host.getComponent<SkillCastComponent>(SkillCastComponent.componentName);
    cast.begin('slow_ult', 0);

    // First tick of 0.5s with global timeScale=0.5 advances unscaled-from-skill camera at 0.25s.
    await world.updateRender(0.5);
    const skills = host.getComponent<SkillCameraComponent>(SkillCameraComponent.componentName);
    expect(skills.playing?.time).toBeCloseTo(0.25);

    // Reach end of duration (1.5s * 0.5 = 0.75s -> total 1.0s) so easeOut starts (`blend = 0`).
    cast.elapsed = 1.0;
    await world.updateRender(1.5);
    const camPos = cameraEntity
      .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
      .getPosition();
    // On the first easeOut frame (`w = 0`), pose must still include `mountLocal` (+10 Y -> 12, not 2).
    expect(camPos[1]).toBeCloseTo(12, 4);
  });
});
