import type { VfxEffect } from '@renderer/assets/vfx/types';
import type { ParticleEffectResources } from '@renderer/assets/vfx/resources';
import { ClipEffectsComponent } from '../../components/rendering/ClipEffectsComponent';
import { ParticleEffectComponent } from '../../components/rendering/ParticleEffectComponent';
import type { Entity } from '../../core/ecs/Entity';
import { effectRenderPreload } from './particles/ParticleEffectSimulation';
import { type RenderPreload, WebGPURenderSystem } from './WebGPURenderSystem';

export interface PreloadEffect {
  effect: VfxEffect;
  resources: ParticleEffectResources;
}

/**
 * Builds the GPU resources of `entities` and of what they will draw (WebGPURenderSystem.preload)
 * before they show: their models, the effects they play or their clips bring, and `effects` and
 * the registered glTF assets `models` no entity shows yet, and those in the render VFX they will
 * wear (`worn`).
 */
export function preloadEntities(
  entities: readonly Entity[],
  effects: readonly PreloadEffect[] = [],
  models: readonly string[] = [],
  worn: RenderPreload['worn'] = [],
): Promise<void> {
  const drawn = [
    ...entities.flatMap((entity) => {
      const playing = entity.tryGetComponent(ParticleEffectComponent);
      return [
        ...(entity.tryGetComponent(ClipEffectsComponent)?.effects.values() ?? []),
        ...(playing ? [playing] : []),
      ];
    }),
    ...effects,
  ].map(({ effect, resources }) => effectRenderPreload(effect, resources));
  return WebGPURenderSystem.getInstance().preload({
    entities: [...entities],
    worn,
    models: [...models, ...drawn.flatMap((preload) => preload.models)],
    particles: drawn.flatMap(({ particles }) => particles),
  });
}
