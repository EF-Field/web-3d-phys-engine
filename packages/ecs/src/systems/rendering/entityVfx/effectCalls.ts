import type { VfxEffect } from '@renderer/assets/vfx/types';
import { AnimGraphComponent } from '../../../components/rendering/AnimGraphComponent';
import type { EntityRenderVfxComponent } from '../../../components/rendering/EntityRenderVfxComponent';
import type { World } from '../../../core/ecs/World';
import { effectEnd } from '../particles/ParticleEffectSimulation';

/**
 * A spawned effect's entity render VFX on its helper, in the helper's clock, where the effect's
 * time 0 is `from`: played when the effect starts, past its delay (OnEffectStart), and stopped
 * at its end, when it has one.
 */
export function playRendererVfx(
  vfx: EntityRenderVfxComponent,
  owner: string,
  helper: number,
  effect: VfxEffect,
  from = 0,
): void {
  const start = from + Math.max(0, effect.logic?.delay ?? 0);
  const end = from + effectEnd(effect);
  for (const name of effect.entityVfx) {
    vfx.timeline.push({ kind: 'play', name, at: start, helper, force: false, owner });
    if (Number.isFinite(end)) {
      vfx.timeline.push({ kind: 'stop', name, at: end, helper, force: false, owner });
    }
  }
}

// An effect removed at `at`: its calls after then never happen, and what it still plays stops
export function stopRendererVfx(vfx: EntityRenderVfxComponent, owner: string, at: number): void {
  const own = vfx.timeline.filter((event) => event.owner === owner && event.at <= at);
  vfx.timeline = vfx.timeline.filter((event) => event.owner !== owner || event.at <= at);
  for (const play of own) {
    if (play.kind !== 'play') continue;
    if (own.some((e) => e.kind === 'stop' && e.name === play.name && e.at >= play.at)) continue;
    vfx.timeline.push({ ...play, kind: 'stop', at });
  }
}

/**
 * The helper's clock as it stands for a call written this frame: `time` is the frame
 * EntityRenderVfxSystem last evaluated, and a clip clock has left it behind as soon as its
 * host plays another clip.
 */
export function rendererVfxNow(world: World, vfx: EntityRenderVfxComponent): number {
  if (vfx.clock.kind === 'free') return vfx.time;
  const host = world.getEntityById(vfx.clock.host);
  return host?.tryGetComponent(AnimGraphComponent)?.current?.elapsed ?? vfx.time;
}
