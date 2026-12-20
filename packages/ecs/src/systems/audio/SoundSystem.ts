import { mat4, vec3 } from 'gl-matrix';
import { SoundPlayer } from '../../audio/SoundPlayer';
import {
  type SoundHold,
  SoundEmitterComponent,
} from '../../components/audio/SoundEmitterComponent';
import { SkillCastComponent } from '../../components/combat/SkillCastComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { ActiveCameraTag } from '../../components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '../../components/rendering/camera/Camera3DComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';

/**
 * Makes what the entities are asked to sound (SoundEmitterComponent) heard from where each is, by
 * the active camera: posts the events asked for this frame, stops those whose stretch of a cast is
 * over as their hold has it, and takes away the entities that were there for one sound only. Time
 * stopped, the sounds stand with it; a driven world (ReplaySession.driven) is silent, what it asks for
 * answered as sounding nothing.
 */
export class SoundSystem extends System {
  private player: SoundPlayer | undefined;
  private readonly matrix = mat4.create();
  private readonly position = vec3.create();
  private readonly forward = vec3.create();
  private readonly up = vec3.create();

  constructor() {
    super('SoundSystem', SystemPriorities.SOUNDS, 'render', { clock: 'presentation' });
  }

  update(frameTime: number): void {
    const player = (this.player ??= new SoundPlayer());
    const stopped = this.world.isTimeStopped();
    const { driven } = this.world.replay;
    player.hold(stopped || driven);
    if (stopped) return;
    if (driven) return this.drop();
    const deltaTime = this.world.simulationStep(frameTime);
    this.listen(player);
    for (const entity of this.world.getEntitiesWithComponents([
      SoundEmitterComponent,
      Transform3DComponent,
    ])) {
      const sounds = entity.getComponent<SoundEmitterComponent>(
        SoundEmitterComponent.componentName,
      );
      const { requests } = sounds;
      if (requests.length > 0 || sounds.emitter?.sounding) {
        entity
          .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
          .getWorldMatrix(this.matrix);
        const unit = Math.hypot(this.matrix[0], this.matrix[1], this.matrix[2]);
        sounds.emitter ??= player.emitter();
        sounds.emitter.move(mat4.getTranslation(this.position, this.matrix), unit);
        let kept = 0;
        for (const request of requests) {
          if (!request.posted) {
            request.posted = true;
            request.age = request.late;
            request.posting = sounds.emitter.post(request);
          } else request.age += deltaTime;
          const { hold, posting } = request;
          if (!posting || posting.done) continue;
          if (hold && this.over(hold, request.age)) {
            if (hold.interrupt > 0 && request.age <= hold.interrupt) {
              posting.stop(hold.interruptFade);
            } else if (hold.stopFade !== null) posting.stop(hold.stopFade);
            continue;
          }
          requests[kept++] = request;
        }
        requests.length = kept;
      }
      if (sounds.once && requests.length === 0 && !sounds.emitter?.sounding) {
        this.world.removeEntity(entity);
      }
    }
  }

  private drop(): void {
    for (const entity of this.world.getEntitiesWithComponents([SoundEmitterComponent])) {
      const { requests, once } = entity.getComponent<SoundEmitterComponent>(
        SoundEmitterComponent.componentName,
      );
      for (const request of requests) request.posted = true;
      requests.length = 0;
      if (once) this.world.removeEntity(entity);
    }
  }

  private over({ cast: held, end }: SoundHold, age: number): boolean {
    if (!held) return age >= end;
    const cast = this.world.getEntityById(held.host)?.tryGetComponent(SkillCastComponent);
    return !cast || cast.cast !== held.number || cast.skill === undefined || cast.elapsed >= end;
  }

  private listen(player: SoundPlayer): void {
    const [camera] = this.world.getEntitiesWithComponents([
      Camera3DComponent,
      Transform3DComponent,
      ActiveCameraTag,
    ]);
    if (!camera) return;
    // The rows of a view matrix are the camera's axes, which looks along its -z
    const view = camera
      .getComponent<Camera3DComponent>(Camera3DComponent.componentName)
      .getViewMatrix();
    player.listen(
      camera.getComponent<Transform3DComponent>(Transform3DComponent.componentName).getPosition(),
      vec3.set(this.forward, -view[2], -view[6], -view[10]),
      vec3.set(this.up, view[1], view[5], view[9]),
    );
  }

  destroy(): void {
    this.player?.dispose();
    this.player = undefined;
  }
}
