import { ClipSoundsComponent } from '../../components/audio/ClipSoundsComponent';
import { SpeakerComponent } from '../../components/audio/SpeakerComponent';
import { AnimEventsComponent } from '../../components/rendering/AnimEventsComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SequenceComponent } from '../../components/rendering/SequenceComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';
import { requestSound } from '../../entities/sound';

/**
 * Has an entity sound what its clips name as they play: its steps, its cloth, a voice. A timeline
 * posing it brings its own sounds, and one not drawn makes none.
 */
export class ClipSoundSystem extends System {
  constructor() {
    super('ClipSoundSystem', SystemPriorities.CLIP_SOUNDS, 'render');
  }

  update(): void {
    for (const entity of this.world.getEntitiesWithComponents([
      ClipSoundsComponent,
      AnimEventsComponent,
    ])) {
      const { fired } = entity.getComponent<AnimEventsComponent>(AnimEventsComponent.componentName);
      if (fired.length === 0) continue;
      if (entity.tryGetComponent(SequenceComponent)?.run) continue;
      if (entity.tryGetComponent(MeshRenderComponent)?.visible === false) continue;
      const { bank, functions } = entity.getComponent<ClipSoundsComponent>(
        ClipSoundsComponent.componentName,
      );
      const speaker = entity.tryGetComponent(SpeakerComponent);
      for (const { functionName, stringParameter } of fired) {
        if (!functions.includes(functionName)) continue;
        // The clips spell the names with and without capitals
        const event = stringParameter.toLowerCase();
        if (speaker?.voices.triggers[event]) speaker.cues.push({ trigger: event, late: 0 });
        else if (bank.events[event]) {
          requestSound(this.world, entity, { bank, event, kind: 'effect', late: 0 });
        }
      }
    }
  }
}
