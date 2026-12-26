import { vec3 } from 'gl-matrix';
import { soundRandom } from '../../audio/random';
import { type IdleTalk, IdleTalkComponent } from '../../components/audio/IdleTalkComponent';
import { SpeakerComponent } from '../../components/audio/SpeakerComponent';
import { SkillCastComponent } from '../../components/combat/SkillCastComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SequenceComponent } from '../../components/rendering/SequenceComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';

interface Talker {
  entity: Entity;
  idle: IdleTalkComponent;
  speaker: SpeakerComponent;
}

/**
 * Has those standing about speak up (IdleTalkComponent): once nothing has been asked of any of them
 * for as long as they wait, one says its line, not the one who spoke last where there is another, or
 * opens a talk with others there, whose lines follow one another. Anything asked of one breaks the
 * talk off.
 */
export class IdleTalkSystem extends System {
  private elapsed = 0;
  // Seconds nothing has been asked of anyone
  private quiet = 0;
  // When anyone may speak up again
  private open = 0;
  private last: string | undefined;
  private readonly had = new Map<IdleTalk, number>();
  private talking: { talk: IdleTalk; next: number } | undefined;

  constructor() {
    super('IdleTalkSystem', SystemPriorities.IDLE_TALK, 'render');
  }

  update(deltaTime: number): void {
    this.elapsed += deltaTime;
    this.quiet += deltaTime;
    const there = new Map<string, Talker>();
    for (const entity of this.world.getEntitiesWithComponents([
      IdleTalkComponent,
      SpeakerComponent,
      Transform3DComponent,
    ])) {
      if (entity.tryGetComponent(MeshRenderComponent)?.visible === false) continue;
      const idle = entity.getComponent<IdleTalkComponent>(IdleTalkComponent.componentName);
      if (!this.atRest(entity, idle)) {
        this.quiet = 0;
        this.talking = undefined;
      }
      const speaker = entity.getComponent<SpeakerComponent>(SpeakerComponent.componentName);
      there.set(idle.talk.name, { entity, idle, speaker });
    }
    for (const { speaker } of there.values()) {
      if (speaker.speaking || speaker.cues.length > 0 || speaker.waiting.length > 0) return;
    }
    if (this.talking) return this.goOn(there);
    if (this.elapsed < this.open) return;
    const waited = [...there.values()].filter(({ idle }) => this.quiet >= idle.talk.after);
    if (waited.length > 0) this.speakUp(waited, there);
  }

  // Whether nothing has been asked of it since the last frame
  private atRest(entity: Entity, idle: IdleTalkComponent): boolean {
    const { position } = entity.getComponent<Transform3DComponent>(
      Transform3DComponent.componentName,
    );
    const pick = entity.tryGetComponent(AnimGraphComponent)?.pick;
    const still =
      idle.stood !== undefined && vec3.equals(idle.stood, position) && idle.pick === pick;
    idle.stood = vec3.copy(idle.stood ?? vec3.create(), position);
    idle.pick = pick;
    return (
      still &&
      entity.tryGetComponent(SkillCastComponent)?.skill === undefined &&
      !entity.tryGetComponent(SequenceComponent)?.run
    );
  }

  private speakUp(waited: readonly Talker[], there: ReadonlyMap<string, Talker>): void {
    const others = waited.filter(({ idle }) => idle.talk.name !== this.last);
    const from = others.length > 0 ? others : waited;
    const { idle, speaker } = from[Math.floor(soundRandom() * from.length)];
    this.quiet = 0;
    this.open = this.elapsed + idle.talk.pause;

    const { alone, talk: together } = idle.talk.chances;
    const talks = waited
      .flatMap((one) => one.idle.talk.talks)
      .filter(
        (talk) =>
          this.elapsed >= (this.had.get(talk) ?? 0) &&
          talk.lines.every((line) => there.has(line.speaker)),
      );
    if (talks.length > 0 && soundRandom() * (alone + together) >= alone) {
      const talk = talks[Math.floor(soundRandom() * talks.length)];
      this.had.set(talk, this.elapsed + talk.cooldown);
      this.talking = { talk, next: 0 };
      this.goOn(there);
      return;
    }
    this.last = idle.talk.name;
    speaker.cues.push({ trigger: idle.talk.trigger, late: 0 });
  }

  private goOn(there: ReadonlyMap<string, Talker>): void {
    const { talk, next } = this.talking!;
    const line = talk.lines[next];
    const talker = line && there.get(line.speaker);
    if (!talker) {
      this.talking = undefined;
      return;
    }
    const { idle, speaker } = talker;
    speaker.cues.push({ trigger: idle.talk.trigger, line: line.event, late: 0 });
    this.last = line.speaker;
    this.open = this.elapsed + idle.talk.pause;
    this.talking!.next++;
  }
}
