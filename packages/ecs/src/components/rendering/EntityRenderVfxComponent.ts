import type { EntityRenderVfxAsset } from '@renderer/assets/vfx/resources';
import type { RenderMaterialOverride, RenderOverlay } from '@renderer/frame/types';
import { Component } from '../../core/ecs/Component';
import type { EntityVfxEvent } from '../../systems/rendering/entityVfx/playback';
import type { ParticleEffectClock } from './ParticleEffectComponent';

/** The entity's own EntityRenderHelper: the one on its root object. */
export const ENTITY_ROOT_HELPER = -1;

/** One effect's contribution this frame, to every draw of its helper its mask selects. */
export interface EntityRenderVfxContribution {
  name: string;
  helper: number;
  rendererMask: number;
  // Suppress shadow casting while an entity dissolve effect with stopShadowCasting is active.
  suppressShadow?: boolean;
  override?: RenderMaterialOverride;
  overlay?: RenderOverlay;
}

/** A call on the timeline, with the source that placed it. */
export interface EntityVfxTimelineEvent extends EntityVfxEvent {
  owner: string;
  // Placed before the host's latest clip change and carried over at that change, at this
  // played time of the new clip: a seek back before it leaves that clip's past
  carriedAt?: number;
}

export interface EntityRenderVfxProps {
  clock?: ParticleEffectClock;
  timeScale?: number;
}

/**
 * The entity render VFX an entity can play on its own renderers (EntityRenderHelper.Play /
 * Stop). Play and stop calls are kept as a log in clock time and EntityRenderVfxSystem folds
 * them into this frame's state, so the state at any time is a function of the calls up to
 * it; writing a call drops the logged calls later than it (a future the clock ran back from).
 * `timeline` holds calls a system places at times it knows ahead (ClipEffectSystem: its
 * effects' plays and stops): it owns that list, and other writes leave it alone.
 * WebGPURenderSystem puts `contributions` on the entity's draws.
 *
 * An entity can carry several helpers, one per separately instantiated prefab it is assembled
 * from (a character and its deco props): each owns its prefab's renderers and runs its own
 * effects, so a call names the helper it goes to and an effect applies to that helper's
 * renderers alone. `instanceHelpers` assigns the glTF mesh instances to helpers.
 */
export class EntityRenderVfxComponent extends Component {
  static componentName = 'EntityRenderVfx';

  clock: ParticleEffectClock = { kind: 'free' };
  // Host/entity time-scale multiplier applied to effects with useScaledTime: true
  timeScale = 1;
  // Free clock: seconds elapsed (scaled and unscaled)
  elapsed = 0;
  unscaledElapsed = 0;
  // The clock's time this frame, set by EntityRenderVfxSystem
  time = 0;
  unscaledTime = 0;
  readonly effects = new Map<string, EntityRenderVfxAsset>();
  events: EntityVfxEvent[] = [];
  timeline: EntityVfxTimelineEvent[] = [];
  // EntityVFXPriorityType below which an effect is hidden; 0 shows every effect
  priorityFilter = 0;
  // EntityVFXRendererType of each glTF mesh instance, by instance index; unlisted: Normal
  rendererTypes: number[] = [];
  // The helper of each glTF mesh instance, by instance index; unlisted: ENTITY_ROOT_HELPER
  instanceHelpers: number[] = [];
  // Written by EntityRenderVfxSystem
  contributions: EntityRenderVfxContribution[] = [];

  constructor(props: EntityRenderVfxProps = {}) {
    super(EntityRenderVfxComponent.componentName);
    if (props.clock) this.clock = props.clock;
    if (props.timeScale !== undefined) this.timeScale = props.timeScale;
  }

  register(asset: EntityRenderVfxAsset): void {
    this.effects.set(asset.effect.name, asset);
  }

  play(name: string, at = this.time, helper = ENTITY_ROOT_HELPER): void {
    this.log({ kind: 'play', name, at, helper, force: false });
  }

  stop(name: string, at = this.time, force = false, helper = ENTITY_ROOT_HELPER): void {
    this.log({ kind: 'stop', name, at, helper, force });
  }

  clear(): void {
    this.events = [];
  }

  helperOf(instance: number): number {
    return this.instanceHelpers[instance] ?? ENTITY_ROOT_HELPER;
  }

  private log(event: EntityVfxEvent): void {
    this.events = this.events.filter((e) => e.at <= event.at);
    this.events.push(event);
  }

  recreate(props: EntityRenderVfxProps = {}): void {
    this.reset();
    if (props.clock) this.clock = props.clock;
    if (props.timeScale !== undefined) this.timeScale = props.timeScale;
  }

  reset(): void {
    super.reset();
    this.clock = { kind: 'free' };
    this.timeScale = 1;
    this.elapsed = 0;
    this.unscaledElapsed = 0;
    this.time = 0;
    this.unscaledTime = 0;
    this.effects.clear();
    this.events = [];
    this.timeline = [];
    this.priorityFilter = 0;
    this.rendererTypes = [];
    this.instanceHelpers = [];
    this.contributions = [];
  }
}

// An effect removed/stopped at `at`: its future calls never run, and what it still plays stops softly.
export function stopRendererVfx(vfx: EntityRenderVfxComponent, owner: string, at: number): void {
  const own = vfx.timeline.filter((event) => event.owner === owner && event.at <= at);
  vfx.timeline = vfx.timeline.filter((event) => event.owner !== owner || event.at <= at);
  for (const play of own) {
    if (play.kind !== 'play') continue;
    if (own.some((e) => e.kind === 'stop' && e.name === play.name && e.at >= play.at)) continue;
    vfx.timeline.push({ ...play, kind: 'stop', at });
  }
}
