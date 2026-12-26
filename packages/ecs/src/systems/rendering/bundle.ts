import { systemBundle, type SystemBundle } from '../../core/ecs/SystemBundle';
import type { GPUFailure } from '@renderer/webGPU/core/GPUFailure';
import type { RendererExtensions } from '@renderer/webGPU/core/materialFamily';
import { CameraShakeSystem } from './CameraShakeSystem';
import { EffectMeshSystem } from './EffectMeshSystem';
import { EntityRenderVfxSystem } from './EntityRenderVfxSystem';
import { FollowCameraSystem } from './FollowCameraSystem';
import { LightGroupSystem } from './LightGroupSystem';
import { OrbitCameraControlSystem } from './OrbitCameraControlSystem';
import { EffectWindSystem } from './EffectWindSystem';
import { ParticleSimulationSystem } from './ParticleSimulationSystem';
import { SequenceCameraSystem } from './SequenceCameraSystem';
import { SkillCameraSystem } from './SkillCameraSystem';
import { WebGPURenderSystem } from './WebGPURenderSystem';

export function cameraSystems({ targetIndicator }: { targetIndicator: boolean }): SystemBundle {
  return systemBundle('camera', [
    new OrbitCameraControlSystem({ targetIndicator }),
    new FollowCameraSystem(),
    new SkillCameraSystem(),
    new SequenceCameraSystem(),
    new CameraShakeSystem(),
  ]);
}

export interface RenderSystemsOptions {
  rootElement: HTMLElement;
  rendererExtensions?: RendererExtensions;
  // The renderer draws nothing from then on
  onDeviceLost?: (failure: GPUFailure) => void;
}

// The renderer and what feeds its frame beyond the meshes: particles, effect meshes, per-entity
// effects, light groups
export function renderSystems({
  rootElement,
  rendererExtensions,
  onDeviceLost,
}: RenderSystemsOptions): SystemBundle {
  return systemBundle('render', [
    new ParticleSimulationSystem(),
    new EffectWindSystem(),
    new EffectMeshSystem(),
    new EntityRenderVfxSystem(),
    new LightGroupSystem(),
    new WebGPURenderSystem(rootElement, rendererExtensions, onDeviceLost),
  ]);
}
