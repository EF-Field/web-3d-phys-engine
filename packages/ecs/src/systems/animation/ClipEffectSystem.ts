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
import {
  EntityRenderVfxComponent,
  stopRendererVfx,
} from '../../components/rendering/EntityRenderVfxComponent';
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
 * the clip changes, the effects whose trigger finishes on exit go with it, and the others stay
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
      const animGraph = host.tryGetComponent(AnimGraphComponent);
      const playing = animGraph?.current;
      const fadingFrom = animGraph?.graph?.machine?.fading?.from;
      const clip = playing?.clip.name;
      const elapsed = playing?.elapsed ?? 0;
      const vfx = host.tryGetComponent(EntityRenderVfxComponent);

      if (clips.restart) {
        clips.restart = false;
        for (const { entity } of [...clips.spawned, ...clips.exiting, ...clips.leftovers]) {
          this.remove(entity);
        }
        clips.spawned = [];
        clips.exiting = [];
        clips.leftovers = [];
        clips.clip = undefined;
        clips.state = undefined;
        if (vfx) {
          vfx.timeline = vfx.timeline.filter((e) => !isClipOwnedVfx(e.owner));
        }
      }
      if (clip !== clips.clip) {
        this.changeClip(clips, model, playing, fadingFrom, vfx);
      }
      this.retireExiting(clips, fadingFrom, elapsed, vfx);
      this.retireLeftovers(clips, elapsed, vfx);
      this.spawnReady(host, model, clips, playing, fadingFrom, vfx);
      clips.state = playing?.state;
      clips.lastElapsed = elapsed;
    }
  }

  private carryEffect(
    model: GLTFModel,
    playing: AnimPlayback | undefined,
    elapsed: number,
    entity: string,
  ): boolean {
    const fx = this.effectOf(entity);
    if (!fx) return false;
    // The effect's own time carries on from where it stands, on the new clip's playhead
    fx.startTime = elapsed - fx.time;
    if (playing) fx.emitter?.segments.push(segmentOf(model, playing, fx.time));
    return true;
  }

  private changeClip(
    clips: ClipEffectsComponent,
    model: GLTFModel,
    playing: AnimPlayback | undefined,
    fadingFrom: string | undefined,
    vfx: EntityRenderVfxComponent | undefined,
  ): void {
    const elapsed = playing?.elapsed ?? 0;
    const prevState = clips.state;
    const stillFadingFromPrev = prevState !== undefined && fadingFrom === prevState;
    // finishOnTransition stops immediately on transition start; finishOnExit waits until a
    // crossfade out of `prevState` finishes; triggers with neither play out as leftovers.
    const carriedLeftovers: string[] = [...clips.leftovers.map(({ entity }) => entity)];
    const carriedExiting = [...clips.exiting];
    for (const { entity, trigger } of clips.spawned) {
      if (trigger.finishOnTransition) {
        this.remove(entity);
        if (vfx) stopRendererVfx(vfx, entity, clips.lastElapsed);
      } else if (trigger.finishOnExit) {
        if (stillFadingFromPrev && prevState !== undefined && this.carryEffect(model, playing, elapsed, entity)) {
          carriedExiting.push({ entity, state: prevState, handoff: elapsed });
        } else {
          this.remove(entity);
          if (vfx) stopRendererVfx(vfx, entity, clips.lastElapsed);
        }
      } else {
        carriedLeftovers.push(entity);
      }
    }
    if (vfx) {
      // The calls move onto the new clip's clock with the effects that made them, ending
      // effects included: their end curves play on (leave skill:* / playVfx entries to their own systems).
      const shift = elapsed - clips.lastElapsed;
      vfx.timeline = vfx.timeline.map((event) =>
        isClipOwnedVfx(event.owner)
          ? {
              ...event,
              at: event.at + shift,
              carriedAt: elapsed,
            }
          : event,
      );
    }
    for (const entry of carriedExiting) {
      if (!clips.exiting.includes(entry)) continue;
      this.carryEffect(model, playing, elapsed, entry.entity);
      entry.handoff = elapsed;
    }
    clips.exiting = carriedExiting.filter(({ entity }) => Boolean(this.effectOf(entity)));
    clips.leftovers = carriedLeftovers.flatMap((entity) =>
      this.carryEffect(model, playing, elapsed, entity) ? [{ entity, handoff: elapsed }] : [],
    );
    clips.spawned = [];
    clips.clip = playing?.clip.name;
  }

  private retireExiting(
    clips: ClipEffectsComponent,
    fadingFrom: string | undefined,
    elapsed: number,
    vfx: EntityRenderVfxComponent | undefined,
  ): void {
    clips.exiting = clips.exiting.filter(({ entity, state, handoff }) => {
      const fx = this.effectOf(entity);
      if (fx && !fx.finished && elapsed >= handoff && fadingFrom === state) return true;
      this.remove(entity);
      if (vfx) stopRendererVfx(vfx, entity, elapsed);
      return false;
    });
  }

  private retireLeftovers(
    clips: ClipEffectsComponent,
    elapsed: number,
    vfx: EntityRenderVfxComponent | undefined,
  ): void {
    clips.leftovers = clips.leftovers.filter(({ entity, handoff }) => {
      const fx = this.effectOf(entity);
      if (fx && !fx.finished && elapsed >= handoff) return true;
      this.remove(entity);
      return false;
    });
    if (vfx) {
      vfx.timeline = vfx.timeline.filter(
        ({ owner, carriedAt }) =>
          !isClipOwnedVfx(owner) || carriedAt === undefined || elapsed >= carriedAt,
      );
    }
  }

  private spawnReady(
    host: Entity,
    model: GLTFModel,
    clips: ClipEffectsComponent,
    playing: AnimPlayback | undefined,
    fadingFrom: string | undefined,
    vfx: EntityRenderVfxComponent | undefined,
  ) {
    const triggers =
      clips.clip === undefined || !playing ? [] : clips.triggersOf(clips.clip, playing.state);
    const prevState = clips.state;
    const elapsed = playing?.elapsed ?? 0;
    const stillFadingFromPrev = prevState !== undefined && fadingFrom === prevState;
    // The spawned effects are the played state's: another state's go with no play-out, the
    // clip now stands for an entry that never fired them — except when an active crossfade is
    // still leaving `prevState`, in which case finishOnExit (without finishOnTransition) waits
    // for the transition to complete.
    clips.spawned = clips.spawned.filter(({ entity, trigger }) => {
      if (triggers.includes(trigger)) return true;
      if (
        stillFadingFromPrev &&
        prevState !== undefined &&
        !trigger.finishOnTransition &&
        trigger.finishOnExit &&
        this.carryEffect(model, playing, elapsed, entity)
      ) {
        clips.exiting.push({ entity, state: prevState, handoff: elapsed });
        return false;
      }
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

// Clip-owned EntityRenderVfx entries can be safely shifted or cleared on clip transitions/restarts,
// whereas `skill:*` and `*:playVfx:*` entries belong to SkillEffectSystem / ParticleSimulationSystem.
function isClipOwnedVfx(owner: string): boolean {
  return !owner.startsWith('skill:') && !owner.includes(':playVfx:');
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
