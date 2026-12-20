import {
  itemsGoingRound,
  lightPositionAt,
  lightShareAt,
  runsAt,
  seenAt,
} from '@animation/cutscene/evaluate';
import { runningItem, trackItems } from '@animation/sequence/types';
import {
  CutsceneComponent,
  type CutscenePlayer,
} from '../../components/cutscene/CutsceneComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { ClothComponent } from '../../components/rendering/ClothComponent';
import { EntityRenderVfxComponent } from '../../components/rendering/EntityRenderVfxComponent';
import { LightSource3DComponent } from '../../components/rendering/LightSource3DComponent';
import { ParticleEffectComponent } from '../../components/rendering/ParticleEffectComponent';
import { SequenceComponent } from '../../components/rendering/SequenceComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { endCutscene, setShown } from '../../entities/cutscene';

/**
 * Moves each cutscene's time on (CutsceneComponent), by its soundtrack's clock while that tells
 * one, and has everything on the timeline follow: the actors' tracks (their SequenceRuns read the
 * time), whether they are seen, their effects, and the cutscene's own lights. The end takes the cutscene away (endCutscene),
 * a frame after its last was shown; one with a loop goes round in it instead, the time going back
 * to its start.
 *
 * It runs on the presentation clock, to stop the sound while the world's time is stopped.
 */
export class CutsceneSystem extends System {
  constructor() {
    super('CutsceneSystem', SystemPriorities.CUTSCENE, 'render', { clock: 'presentation' });
  }

  update(frameDelta: number): void {
    for (const entity of this.world.getEntitiesWithComponents([CutsceneComponent])) {
      const scene = entity.getComponent<CutsceneComponent>(CutsceneComponent.componentName);
      const step = this.world.simulationStep(frameDelta);
      if (scene.playing && !scene.jumped && step > 0) {
        if (scene.time < scene.cutscene.duration || goesRound(scene)) {
          this.advance(scene, step);
        } else if (scene.hold) {
          scene.playing = false;
          scene.onHold?.();
        } else {
          endCutscene(this.world, entity);
          continue;
        }
      }
      this.sound(scene);
      const shot = runningItem(scene.shots, scene.time);
      if (shot && shot !== scene.shot) {
        scene.shot = shot;
        scene.onShot?.(shot);
      }
      scene.onTime?.(scene.time);
      for (const player of scene.players) {
        const actor = this.world.getEntityById(player.entity);
        if (actor) this.follow(scene, player, actor);
      }
      for (const { light, entity: lamp } of scene.lamps) {
        const shining = this.world.getEntityById(lamp);
        const source = shining?.tryGetComponent(LightSource3DComponent);
        if (source) source.weight = lightShareAt(light, scene.time);
        if (light.path) {
          shining
            ?.tryGetComponent(Transform3DComponent)
            ?.setPosition(lightPositionAt(light.path, scene.time));
        }
      }
      scene.jumped = false;
    }
  }

  private advance(scene: CutsceneComponent, step: number): void {
    const heard = scene.heardAt > 0 ? scene.soundtrack?.now() : undefined;
    const time = heard ?? runOn(scene) + step * scene.speed;
    const { loop, duration } = scene.cutscene;
    if (loop && goesRound(scene)) {
      scene.rounds = Math.max(scene.rounds, Math.floor((time - loop.start) / loop.duration));
      scene.time = time - scene.rounds * loop.duration;
    } else {
      scene.time = Math.min(time, duration);
    }
  }

  // Has the soundtrack play as the timeline does
  private sound(scene: CutsceneComponent): void {
    const runs = scene.playing && !this.world.isTimeStopped();
    const speed = runs ? scene.speed * this.world.getTimeScale() : 0;
    if (speed === scene.heardAt && !(scene.jumped && speed > 0)) return;
    scene.heardAt = speed;
    if (speed > 0) scene.soundtrack?.play(scene.cutscene, runOn(scene), speed, goesRound(scene));
    else scene.soundtrack?.stop();
  }

  // A voice from before the loop is spoken once, however often the time goes back over it
  private layOutVoices({ cutscene: { loop }, rounds }: CutsceneComponent, player: CutscenePlayer) {
    if (!loop || (player.rounds ?? 0) === rounds) return;
    player.rounds = rounds;
    const { run } = player;
    const back = rounds * loop.duration;
    run.lipItems =
      rounds === 0
        ? undefined
        : itemsGoingRound(trackItems(run.sequence, 'lip'), loop, rounds, back + loop.start).map(
            (item) => ({ ...item, start: item.start - back }),
          );
  }

  private follow(scene: CutsceneComponent, player: CutscenePlayer, entity: Entity): void {
    const { actor, run } = player;
    const { time, jumped } = scene;
    setShown(entity, seenAt(actor.visible, time));
    this.layOutVoices(scene, player);
    const sequence = entity.tryGetComponent(SequenceComponent);
    if (sequence) sequence.playing = scene.playing && !jumped;
    if (jumped) {
      run.seek(time);
      // The cloth was never in between: it starts again from the pose
      const cloth = entity.tryGetComponent(ClothComponent);
      if (cloth) cloth.hasPrevious = false;
    }
    const effect = entity.tryGetComponent(ParticleEffectComponent);
    if (effect) {
      // Waiting at its start it was elsewhere (the cutscene may take it over mid-frame, not yet
      // placed): it emits from where it is now, not on the way from there
      if (jumped && effect.time === 0) effect.simulation = undefined;
      // An effect plays from where it comes into view; out of it, it waits
      const span = actor.visible?.find((candidate) => runsAt(candidate, time));
      if (span) effect.elapsed = (time - span.start) * (span.speed ?? 1) + (span.in ?? 0);
      else if (!actor.visible) effect.elapsed = time;
    }
    const looks = actor.looks && entity.tryGetComponent(EntityRenderVfxComponent);
    if (looks) looks.elapsed = time;
  }
}

// The time run since the start, which a loop does not set back
function runOn({ cutscene: { loop }, time, rounds }: CutsceneComponent): number {
  return loop ? time + rounds * loop.duration : time;
}

// Whether the time is one the loop is entered from: past its end, sought there, the rest plays out
function goesRound({ cutscene: { loop }, time }: CutsceneComponent): boolean {
  return !!loop && time <= loop.start + loop.duration;
}
