import { posingModelOf } from '@animation/rig';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import type { EffectEmitterSegment } from '../../components/rendering/ParticleEffectComponent';
import {
  ClipEffectsComponent,
  type ClipEffectTrigger,
  type LoadedClipEffect,
} from '../../components/rendering/ClipEffectsComponent';
import { ParticleEffectComponent } from '../../components/rendering/ParticleEffectComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import { SocketComponent } from '../../components/rendering/SocketComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { EntityRenderVfxComponent } from '../../components/rendering/EntityRenderVfxComponent';
import { effectEnd } from '../rendering/particles/ParticleEffectSimulation';
import { ClipPoseSampler } from '@animation/clip/pose';
import type { AnimPlayback } from '@animation/graph/program';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import type { VfxEffect } from '@renderer/assets/vfx/types';
import { mat4, vec3 } from 'gl-matrix';
import { resolveGLTFModel } from './skeletonModel';
import { addEffectEntity } from './effectEntity';
import { placeOnSocket } from './socketPlacement';

// A stationary effect is created at its mount's world point and rotation
const STATIONARY_PLACEMENT = { rotation: true, scale: false, offset: [0, 0, 0] } as const;

/**
 * Spawns the effects a host's playing clip brings (ClipEffectsComponent) and retires the
 * previous clip's. Of the states that share a clip, the effects of the state the host's graph
 * plays it as (AnimGraphComponent.current) play; another state — picked, or entered by an
 * exit-time transition — swaps its effects in on the clip clock, so they stand where that
 * entry would have them.
 *
 * The effects on stage are a function of the clip each host plays, however it came to play it
 * (a pick, an entrance handing over to its idle): the system compares the playing clip with
 * the one whose effects it spawned. A clip's effects run on the host's clip clock from the
 * clip's start, so a paused, scrubbed or restarted clip re-simulates them to its playhead. The
 * clock is the time the clip has played (its state's clock, AnimPlayback.elapsed), not its
 * wrapping playhead:
 * an Animator state fires its effects when it is entered, and a looping motion does not
 * re-enter it, so a looping clip's effects run on through its loops on their own timing. When
 * the clip changes, the effects whose trigger finishes on a transition go with it, those that
 * finish on exit stay until the crossfade out of their state ends, and the others stay
 * on as leftovers the way the client lets them outlive the state that fired them: rebased onto
 * the new clip's playhead so their own time runs on (again at every later change), removed
 * once they are done or when the playhead goes back before the latest change.
 *
 * A stationary effect is placed where its node is when its state is entered — the clip's start
 * — evaluated from the clip, not taken from the live pose: an effect can spawn late (its file
 * arriving after the clip started, a seek into the middle of the clip) and must stand where it
 * would have been placed.
 *
 * An effect hung on one of the host's EntityRenderHelpers (ClipEffectTrigger.rendererHelper)
 * plays its entity render VFX on that helper from its start and stops them at its end, or when
 * it is removed before (EffectInstance.PlayRenderVfx / OnStopRendererVfx): the system writes
 * both onto the host's EntityRenderVfxComponent timeline when it spawns the effect, in the
 * same clip clock, and carries them over a clip change the way it carries the leftovers.
 *
 * Runs after the pose is composed and before SocketSystem places the frame's carried entities,
 * so an effect is emitted from its node the frame it spawns.
 */
export class ClipEffectSystem extends System {
  private readonly parent = mat4.create();
  private readonly node = mat4.create();
  private readonly placed = mat4.create();
  private readonly hostWorld = mat4.create();
  private readonly poses = new ClipPoseSampler();

  constructor() {
    super('ClipEffectSystem', SystemPriorities.CLIP_EFFECTS, 'render');
  }

  update(): void {
    for (const host of this.world.getEntitiesWithComponents([
      ClipEffectsComponent,
      SkeletonComponent,
    ])) {
      const clips = host.getComponent<ClipEffectsComponent>(ClipEffectsComponent.componentName);
      const skeleton = host.getComponent<SkeletonComponent>(SkeletonComponent.componentName);
      // The pose places the effects: nothing spawns before the host's first one
      const model = resolveGLTFModel(host);
      if (!skeleton.initialized || !model) continue;
      const graph = host.tryGetComponent(AnimGraphComponent);
      const playing = graph?.current;
      // The state the host's graph still fades out of, while a crossfade runs
      const fadingFrom = graph?.graph?.machine?.fading?.from;
      const clip = playing?.clip.name;
      const elapsed = playing?.elapsed ?? 0;
      const vfx = host.tryGetComponent(EntityRenderVfxComponent);

      if (clips.restart) {
        clips.restart = false;
        for (const { entity } of [...clips.spawned, ...clips.leftovers]) this.remove(entity);
        clips.spawned = [];
        clips.leftovers = [];
        clips.clip = undefined;
        clips.state = undefined;
        if (vfx) {
          vfx.timeline = vfx.timeline.filter((e) => e.owner.includes(':playVfx:'));
        }
      }
      if (clip !== clips.clip) this.changeClip(clips, model, playing, fadingFrom, vfx);
      this.retireLeftovers(clips, elapsed, fadingFrom, vfx);
      this.spawnReady(host, model, clips, playing, vfx);
      clips.state = playing?.state;
      clips.lastElapsed = elapsed;
    }
  }

  private changeClip(
    clips: ClipEffectsComponent,
    model: GLTFModel,
    playing: AnimPlayback | undefined,
    fadingFrom: string | undefined,
    vfx: EntityRenderVfxComponent | undefined,
  ): void {
    const elapsed = playing?.elapsed ?? 0;
    // A trigger that finishes on a transition is destroyed as its state is left; one that
    // finishes on exit stays while the graph still fades out of its state; the rest outlive it
    const exiting =
      clips.state !== undefined && fadingFrom === clips.state ? clips.state : undefined;
    const carried: { entity: string; exitsWith?: string }[] = [...clips.leftovers];
    for (const { entity, trigger } of clips.spawned) {
      if (!trigger.finishOnExit && !trigger.finishOnTransition) {
        carried.push({ entity });
      } else if (!trigger.finishOnTransition && exiting !== undefined) {
        carried.push({ entity, exitsWith: exiting });
      } else {
        this.remove(entity);
        if (vfx) stopRendererVfx(vfx, entity, clips.lastElapsed);
      }
    }
    if (vfx) {
      // The calls move onto the new clip's clock with the effects that made them, ending
      // effects included: their end curves play on
      const shift = elapsed - clips.lastElapsed;
      vfx.timeline = vfx.timeline.map((event) =>
        event.owner.includes(':playVfx:')
          ? event
          : {
              ...event,
              at: event.at + shift,
              carriedAt: elapsed,
            },
      );
    }
    clips.leftovers = carried.flatMap(({ entity, exitsWith }) => {
      const fx = this.effectOf(entity);
      if (!fx) return [];
      // The effect's own time carries on from where it stands, on the new clip's playhead
      fx.startTime = elapsed - fx.time;
      if (playing) fx.emitter?.segments.push(segmentOf(model, playing, fx.time));
      return [{ entity, handoff: elapsed, exitsWith }];
    });
    clips.spawned = [];
    clips.clip = playing?.clip.name;
  }

  private retireLeftovers(
    clips: ClipEffectsComponent,
    elapsed: number,
    fadingFrom: string | undefined,
    vfx: EntityRenderVfxComponent | undefined,
  ): void {
    clips.leftovers = clips.leftovers.filter(({ entity, handoff, exitsWith }) => {
      const fx = this.effectOf(entity);
      const exited = exitsWith !== undefined && fadingFrom !== exitsWith;
      if (fx && !fx.finished && elapsed >= handoff && !exited) return true;
      this.remove(entity);
      if (exited && vfx) stopRendererVfx(vfx, entity, elapsed);
      return false;
    });
    if (vfx) {
      vfx.timeline = vfx.timeline.filter(
        ({ owner, carriedAt }) =>
          owner.includes(':playVfx:') || carriedAt === undefined || elapsed >= carriedAt,
      );
    }
  }

  private spawnReady(
    host: Entity,
    model: GLTFModel,
    clips: ClipEffectsComponent,
    playing: AnimPlayback | undefined,
    vfx: EntityRenderVfxComponent | undefined,
  ) {
    const triggers =
      clips.clip === undefined || !playing ? [] : clips.triggersOf(clips.clip, playing.state);
    // The spawned effects are the played state's: another state's go with no play-out, the
    // clip now stands for an entry that never fired them
    clips.spawned = clips.spawned.filter(({ entity, trigger }) => {
      if (triggers.includes(trigger)) return true;
      this.remove(entity);
      if (vfx) vfx.timeline = vfx.timeline.filter(({ owner }) => owner !== entity);
      return false;
    });
    for (const trigger of triggers) {
      if (clips.spawned.some((spawned) => spawned.trigger === trigger)) continue;
      const loaded = clips.effects.get(trigger.effect);
      if (!loaded) continue;
      const entity = this.spawn(host, model, playing!, trigger, loaded);
      clips.spawned.push({ entity, trigger });
      if (vfx && trigger.rendererHelper !== undefined) {
        playRendererVfx(vfx, entity, trigger.rendererHelper, loaded.effect);
      }
    }
  }

  private spawn(
    host: Entity,
    model: GLTFModel,
    playing: AnimPlayback,
    trigger: ClipEffectTrigger,
    loaded: LoadedClipEffect,
  ): string {
    const stationaryOn = trigger.stationary ? playing.clip : undefined;
    let parentMatrix: Float32Array | undefined;
    if (stationaryOn) {
      // The mount at the clip's start, kept: its point and rotation at the Animator's scale
      const hostTransform = host.getComponent<Transform3DComponent>(
        Transform3DComponent.componentName,
      );
      this.poses.nodeMatrix(model, stationaryOn, 0, trigger.node, this.node);
      placeOnSocket(this.placed, this.node, trigger.local, STATIONARY_PLACEMENT);
      mat4.scale(this.placed, this.placed, trigger.animatorScale);
      mat4.multiply(
        this.parent,
        hostTransform?.getWorldMatrix(this.hostWorld) ?? mat4.identity(this.hostWorld),
        this.placed,
      );
      parentMatrix = Float32Array.from(this.parent);
    }
    return addEffectEntity(this.world, {
      label: `${host.getLabel() || host.id}/${trigger.effect}`,
      parentMatrix,
      visibilityParent: host.id,
      socket: stationaryOn
        ? undefined
        : { host: host.id, node: trigger.node, local: trigger.local, follow: trigger.follow },
      effect: {
        effect: loaded.effect,
        resources: loaded.resources,
        clock: { kind: 'clip', host: host.id },
        startTime: 0,
        // A carried effect's past poses come from the clip it started on (and any it is
        // handed over to): its effect time 0 is that clip's start
        emitter: !stationaryOn
          ? {
              host: host.id,
              node: trigger.node,
              local: Float32Array.from(trigger.local),
              follow: trigger.follow,
              segments: [{ ...segmentOf(model, playing, 0), played: 0 }],
            }
          : undefined,
      },
    });
  }

  private effectOf(id: string): ParticleEffectComponent | undefined {
    const entity = this.world.getEntityById(id);
    return entity?.tryGetComponent(ParticleEffectComponent);
  }

  private remove(id: string): void {
    const entity = this.world.getEntityById(id);
    if (entity) this.world.removeEntity(entity);
  }
}

// Where an effect carried from effect time `from` on stands: on the playing clip, from its played time
function segmentOf(model: GLTFModel, playing: AnimPlayback, from: number): EffectEmitterSegment {
  return {
    from,
    clip: posingModelOf(model).animations!.indexOf(playing.clip),
    played: playing.elapsed,
    loop: playing.loop,
    speed: playing.speed,
  };
}

/**
 * A spawned effect's entity render VFX on its helper, on the clip clock (effect time 0 is the
 * clip's start): played when the effect starts, past its delay (OnEffectStart), and stopped at
 * its end, when it has one.
 */
function playRendererVfx(
  vfx: EntityRenderVfxComponent,
  owner: string,
  helper: number,
  effect: VfxEffect,
): void {
  const start = Math.max(0, effect.logic?.delay ?? 0);
  const end = effectEnd(effect);
  for (const name of effect.entityVfx) {
    vfx.timeline.push({ kind: 'play', name, at: start, helper, force: false, owner });
    if (Number.isFinite(end)) {
      vfx.timeline.push({ kind: 'stop', name, at: end, helper, force: false, owner });
    }
  }
}

// An effect removed at `at`: its calls after then never happen, and what it still plays stops
function stopRendererVfx(vfx: EntityRenderVfxComponent, owner: string, at: number): void {
  const own = vfx.timeline.filter((event) => event.owner === owner && event.at <= at);
  vfx.timeline = vfx.timeline.filter((event) => event.owner !== owner || event.at <= at);
  for (const play of own) {
    if (play.kind !== 'play') continue;
    if (own.some((e) => e.kind === 'stop' && e.name === play.name && e.at >= play.at)) continue;
    vfx.timeline.push({ ...play, kind: 'stop', at });
  }
}
